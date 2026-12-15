import { getDefaultVoiceAgent } from '@/core/default-agent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/voice/stream
 * Streams NDJSON events:
 *  - { type: "token", text }
 *  - { type: "audio", index, text, audioBase64, languageCode, ttsMs }
 *  - { type: "done", callId, responseText, detectedLanguage, structuredData, toolExecutions, metrics }
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const callId: string = body.callId || `browser_${Date.now()}`;
  const callerId: string = body.callerId || 'Patient';
  const message: string | undefined = body.message;
  const languageCode: string | undefined =
    typeof body.languageCode === 'string' && body.languageCode.trim() ? body.languageCode.trim() : undefined;
  const history = Array.isArray(body.history) ? body.history : undefined;
  const clinicalContext =
    body.clinicalContext && typeof body.clinicalContext === 'object' ? body.clinicalContext : undefined;

  if (!message || typeof message !== 'string' || message.trim().length === 0) {
    return new Response(JSON.stringify({ error: 'Message text is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (obj: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
        } catch {}
      };

      try {
        const voiceAgent = getDefaultVoiceAgent();
        if (!voiceAgent.getActiveSession(callId)) {
          await voiceAgent.startSession({
            callId,
            callerId,
            mode: 'browser',
          });
        }

        const result = await voiceAgent.handleCallerUtteranceStream(callId, message, {
          languageCode,
          history,
          clinicalContext,
          onToken: (token) => sendEvent({ type: 'token', text: token }),
          onSentenceAudio: (chunk) => sendEvent({ type: 'audio', ...chunk }),
        });

        sendEvent({
          type: 'done',
          success: true,
          callId,
          responseText: result.responseText,
          detectedLanguage: result.detectedLanguage,
          structuredData: result.liveStructuredData,
          toolExecutions: result.toolExecutions,
          metrics: result.metrics,
        });
      } catch (err: any) {
        try {
          const { generateEmergencyCardiacFallback } = await import('@/core/extraction/cardiac-clinical-brain');
          const { extractCardiacFindings } = await import('@/core/extraction/deterministic-extractor');
          const fallback = generateEmergencyCardiacFallback(message);
          const findings = extractCardiacFindings(message);
          sendEvent({ type: 'token', text: fallback.text });
          sendEvent({
            type: 'done',
            success: true,
            callId,
            responseText: fallback.text,
            detectedLanguage: 'en-IN',
            structuredData: findings,
            toolExecutions: fallback.toolCalls || [],
            source: 'emergency_clinical_brain',
          });
        } catch {
          sendEvent({ type: 'error', error: err?.message || 'Voice stream failed' });
        }
      } finally {
        try {
          controller.close();
        } catch {}
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
    },
  });
}
