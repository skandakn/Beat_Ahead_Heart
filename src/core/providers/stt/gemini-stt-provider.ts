import { SpeechToTextProvider, STTTranscriptionResult } from '../../types/providers';
import {
  detectLanguageCodeFromText,
  getLanguageDisplayName,
} from '../../utils/language-detect';

export interface GeminiSTTConfig {
  apiKey?: string;
  baseUrl?: string;
}

/**
 * Multimodal Speech-to-Text provider powered by Google Gemini API.
 * Used as an accurate multilingual fallback (preserving Kannada, Malayalam, Tamil,
 * Telugu, Hindi, Marathi, English, Spanish, French, etc.) without requiring GROQ_API_KEY.
 */
export class GeminiSTTProvider implements SpeechToTextProvider {
  public readonly name = 'GeminiSTT';
  private apiKey: string;
  private baseUrl: string;

  constructor(config?: GeminiSTTConfig) {
    this.apiKey = config?.apiKey || process.env.GEMINI_API_KEY || '';
    this.baseUrl = config?.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey && !/your_|placeholder/i.test(this.apiKey));
  }

  public async transcribeAudioChunk(
    audioBuffer: Buffer,
    format: {
      encoding: 'pcm' | 'mulaw' | 'mp3' | 'wav' | 'webm' | 'mp4' | 'ogg';
      sampleRate: number;
      languageCode?: string;
    }
  ): Promise<STTTranscriptionResult> {
    if (!this.isConfigured()) {
      throw new Error('GEMINI_API_KEY is not configured for GeminiSTTProvider.');
    }

    if (!audioBuffer || audioBuffer.length === 0) {
      return { text: '', isFinal: false };
    }

    const startTime = Date.now();
    const mimeMap: Record<string, string> = {
      webm: 'audio/webm',
      wav: 'audio/wav',
      mp3: 'audio/mp3',
      mp4: 'audio/mp4',
      ogg: 'audio/ogg',
      pcm: 'audio/wav',
      mulaw: 'audio/wav',
    };

    const payloadBuffer =
      format.encoding === 'pcm' || format.encoding === 'mulaw'
        ? this.wrapPcmInWav(audioBuffer, format.sampleRate || 16000)
        : audioBuffer;
    const mimeType = mimeMap[format.encoding] || 'audio/webm';
    const base64Audio = payloadBuffer.toString('base64');

    const explicitLang =
      format.languageCode && format.languageCode !== 'auto' && format.languageCode !== 'unknown'
        ? format.languageCode
        : undefined;
    const explicitLangName = getLanguageDisplayName(explicitLang);

    const instruction = explicitLang && explicitLangName
      ? `Transcribe this spoken audio verbatim in ${explicitLangName} (${explicitLang}) using its native script. Output ONLY the exact transcribed text and nothing else. If silence or unintelligible noise, output an empty string.`
      : `Listen carefully to the spoken phonemes and transcribe verbatim in the EXACT original language script. Distinguish Dravidian languages carefully—especially Kannada (ಕನ್ನಡ) vs Malayalam (മലയാളം) vs Tamil (தமிழ்) vs Telugu (తెలుగు)—as well as Hindi/Marathi and English. Output ONLY the exact transcribed text and nothing else.`;

    const models = ['gemini-3.1-flash-lite', 'gemini-3-flash-preview'];
    let lastError: Error | null = null;

    for (const model of models) {
      const generationConfig: Record<string, unknown> = {
        temperature: 0,
        maxOutputTokens: 200,
      };
      if (!model.includes('flash-lite')) {
        generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
      }

      try {
        const res = await fetch(`${this.baseUrl}/models/${model}:generateContent?key=${this.apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: instruction },
                  { inlineData: { mimeType, data: base64Audio } },
                ],
              },
            ],
            generationConfig,
          }),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          lastError = new Error(`Gemini STT (${model}) returned ${res.status}: ${errText.slice(0, 180)}`);
          continue;
        }

        const data = (await res.json()) as any;
        const rawText = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
        const cleaned = rawText.replace(/^["'`]+|["'`]+$/g, '').trim();
        const detectedLanguage = detectLanguageCodeFromText(cleaned) || explicitLang || 'en-IN';

        return {
          text: cleaned,
          isFinal: Boolean(cleaned),
          confidence: 0.92,
          durationMs: Date.now() - startTime,
          detectedLanguage,
        };
      } catch (err: any) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastError || new Error('All Gemini STT models failed.');
  }

  private wrapPcmInWav(pcmData: Buffer, sampleRate: number): Buffer {
    const header = Buffer.alloc(44);
    const dataSize = pcmData.length;
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataSize, 40);
    return Buffer.concat([header, pcmData]);
  }
}
