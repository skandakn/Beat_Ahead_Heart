'use client';

import type { ClinicalTelemetryContext } from '@/core/types/providers';

export const VOICE_LANGUAGE_STORAGE_KEY = 'beatahead_voice_language';

export const VOICE_LANGUAGES = [
  { code: 'auto', label: 'Auto (All Languages)' },
  { code: 'en-IN', label: 'English' },
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
  { code: 'kn-IN', label: 'ಕನ್ನಡ (Kannada)' },
  { code: 'ta-IN', label: 'தமிழ் (Tamil)' },
  { code: 'te-IN', label: 'తెలుగు (Telugu)' },
  { code: 'ml-IN', label: 'മലയാളം (Malayalam)' },
  { code: 'bn-IN', label: 'বাংলা (Bengali)' },
  { code: 'mr-IN', label: 'मराठी (Marathi)' },
  { code: 'gu-IN', label: 'ગુજરાતી (Gujarati)' },
  { code: 'pa-IN', label: 'ਪੰਜਾਬੀ (Punjabi)' },
  { code: 'od-IN', label: 'ଓଡ଼ିଆ (Odia)' },
  { code: 'es-ES', label: 'Español (Spanish)' },
  { code: 'fr-FR', label: 'Français (French)' },
] as const;

const UI_LOCALE_TO_VOICE_LANG: Record<string, string> = {
  kn: 'kn-IN',
  hi: 'hi-IN',
  ta: 'ta-IN',
  te: 'te-IN',
};

export function resolveInitialVoiceLanguage(uiLocale?: string): string {
  let effectiveLocale = uiLocale;
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(VOICE_LANGUAGE_STORAGE_KEY);
      if (saved && saved.trim()) return saved.trim();
      if (!effectiveLocale) {
        effectiveLocale = window.localStorage.getItem('beatahead-language') || undefined;
      }
    } catch {}
  }
  if (effectiveLocale && UI_LOCALE_TO_VOICE_LANG[effectiveLocale]) {
    return UI_LOCALE_TO_VOICE_LANG[effectiveLocale];
  }
  return 'auto';
}

export function persistVoiceLanguage(code: string): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(VOICE_LANGUAGE_STORAGE_KEY, code);
    } catch {}
  }
}

export interface VoiceTurnLatencyMetrics {
  sttMs?: number;
  llmTtftMs?: number;
  llmTotalMs?: number;
  ttsTtfaMs?: number;
  ttsTotalMs?: number;
  totalMs?: number;
  modelUsed?: string;
}

export interface StreamAudioChunkEvent {
  index: number;
  text: string;
  audioBase64: string;
  languageCode: string;
  ttsMs: number;
}

export interface StreamDoneEvent {
  callId: string;
  responseText: string;
  detectedLanguage?: string;
  structuredData?: Record<string, any>;
  toolExecutions?: any[];
  metrics?: VoiceTurnLatencyMetrics;
}

export interface StreamVoiceTurnParams {
  callId: string;
  message: string;
  languageCode?: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  clinicalContext?: ClinicalTelemetryContext;
  signal?: AbortSignal;
  onToken?: (token: string, accumulatedText: string) => void;
  onAudio?: (chunk: StreamAudioChunkEvent) => void;
  onDone?: (done: StreamDoneEvent) => void;
  onError?: (err: Error) => void;
}

export function buildClinicalTelemetryContext(
  sim: {
    currentScore?: { score?: number; label?: string; baseline?: number; modelProbability?: number; modelAlert?: boolean };
    currentSample?: { heartRate?: number; hrv?: number; spo2?: number };
    baseline?: { isi?: number };
    modelProbability?: number | null;
    modelAlert?: boolean;
    scenario?: string;
  } | null | undefined,
  hw: {
    isConnected?: boolean;
    heartRate?: number;
    stDeviationMm?: number;
    isiScore?: number;
  } | null | undefined
): ClinicalTelemetryContext {
  const hwConnected = Boolean(hw?.isConnected);
  const simIsi = typeof sim?.currentScore?.score === 'number' ? sim.currentScore.score : undefined;
  const hwIsi = hwConnected && typeof hw?.isiScore === 'number' && hw.isiScore > 0 ? hw.isiScore : undefined;
  const simHr = typeof sim?.currentSample?.heartRate === 'number' ? sim.currentSample.heartRate : undefined;
  const hwHr = hwConnected && typeof hw?.heartRate === 'number' && hw.heartRate > 0 ? hw.heartRate : undefined;

  return {
    isiScore: hwIsi ?? simIsi,
    isiLabel: sim?.currentScore?.label,
    baselineIsi: sim?.baseline?.isi ?? sim?.currentScore?.baseline,
    heartRate: hwHr ?? simHr,
    hrv: typeof sim?.currentSample?.hrv === 'number' ? sim.currentSample.hrv : undefined,
    spo2: typeof sim?.currentSample?.spo2 === 'number' ? sim.currentSample.spo2 : undefined,
    stDeviationMm: hwConnected && typeof hw?.stDeviationMm === 'number' ? hw.stDeviationMm : undefined,
    modelProbability: sim?.modelProbability ?? sim?.currentScore?.modelProbability,
    modelAlert: sim?.modelAlert ?? sim?.currentScore?.modelAlert,
    hardwareConnected: hwConnected,
    scenario: sim?.scenario,
  };
}

/**
 * Streams a conversational turn from POST /api/voice/stream (NDJSON)
 * and invokes token, audio, and done callbacks progressively.
 */
export async function streamVoiceTurn(params: StreamVoiceTurnParams): Promise<StreamDoneEvent | null> {
  const response = await fetch('/api/voice/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify({
      callId: params.callId,
      message: params.message,
      languageCode: params.languageCode,
      history: params.history,
      clinicalContext: params.clinicalContext,
    }),
  });

  if (!response.ok || !response.body) {
    throw new Error(`Voice stream HTTP ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulatedText = '';
  let doneEvent: StreamDoneEvent | null = null;

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let event: any;
    try {
      event = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (event.type === 'token' && typeof event.text === 'string') {
      accumulatedText += event.text;
      params.onToken?.(event.text, accumulatedText);
    } else if (event.type === 'audio') {
      params.onAudio?.({
        index: Number(event.index ?? 0),
        text: String(event.text ?? ''),
        audioBase64: String(event.audioBase64 ?? ''),
        languageCode: String(event.languageCode ?? params.languageCode ?? 'en-IN'),
        ttsMs: Number(event.ttsMs ?? 0),
      });
    } else if (event.type === 'done') {
      doneEvent = {
        callId: String(event.callId ?? params.callId),
        responseText: String(event.responseText ?? accumulatedText),
        detectedLanguage: event.detectedLanguage,
        structuredData: event.structuredData,
        toolExecutions: event.toolExecutions,
        metrics: event.metrics,
      };
      params.onDone?.(doneEvent);
    } else if (event.type === 'error') {
      const err = new Error(event.error || 'Streaming voice turn failed');
      params.onError?.(err);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    }
    if (done) {
      if (buffer.trim()) {
        processLine(buffer);
      }
      break;
    }
  }

  return doneEvent;
}
