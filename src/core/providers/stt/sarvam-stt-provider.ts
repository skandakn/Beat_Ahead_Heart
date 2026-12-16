import { SpeechToTextProvider, STTTranscriptionResult } from '../../types/providers';
import { isSarvamSupportedLanguage } from '../../utils/language-detect';
import {
  isSarvamQuotaCoolingDown,
  markSarvamQuotaCooldown,
} from '../sarvam-quota';

export interface SarvamSTTConfig {
  apiKey?: string;
  model?: string;
  languageCode?: string;
  mode?: 'transcribe' | 'translate' | 'verbatim' | 'translit' | 'codemix';
  baseUrl?: string;
}

export class SarvamSTTProvider implements SpeechToTextProvider {
  public readonly name = 'SarvamSTT';
  private apiKey: string;
  private model: string;
  private languageCode: string;
  private mode: string;
  private baseUrl: string;

  constructor(config?: SarvamSTTConfig) {
    this.apiKey = config?.apiKey || process.env.SARVAM_API_KEY || '';
    this.model = config?.model || process.env.SARVAM_STT_MODEL || 'saaras:v4';
    // Always default STT to 'unknown' so Sarvam auto-detects across all languages
    this.languageCode = config?.languageCode || 'unknown';
    this.mode = config?.mode || 'transcribe';
    this.baseUrl = config?.baseUrl || 'https://api.sarvam.ai/speech-to-text';
  }

  public async transcribeAudioChunk(
    audioBuffer: Buffer,
    format: { encoding: 'pcm' | 'mulaw' | 'mp3' | 'wav' | 'webm' | 'mp4' | 'ogg'; sampleRate: number; languageCode?: string }
  ): Promise<STTTranscriptionResult> {
    if (!this.apiKey) {
      throw new Error('Sarvam API Key is not configured. Set SARVAM_API_KEY in environment variables.');
    }

    if (isSarvamQuotaCoolingDown(this.apiKey)) {
      throw new Error('SARVAM_QUOTA_EXCEEDED: credits cooldown active');
    }

    if (!audioBuffer || audioBuffer.length === 0) {
      return { text: '', isFinal: false };
    }

    const startTime = Date.now();
    const isNativeContainer =
      format.encoding === 'wav' ||
      format.encoding === 'webm' ||
      format.encoding === 'mp3' ||
      format.encoding === 'mp4' ||
      format.encoding === 'ogg';

    const payloadBuffer = isNativeContainer ? audioBuffer : this.wrapPcmInWav(audioBuffer, format.sampleRate);

    const ext = isNativeContainer ? format.encoding : 'wav';
    const mimeMap: Record<string, string> = {
      webm: 'audio/webm',
      mp3: 'audio/mpeg',
      mp4: 'audio/mp4',
      ogg: 'audio/ogg',
      wav: 'audio/wav',
    };
    const mimeType = mimeMap[ext] || 'audio/wav';

    const rawLang =
      format.languageCode && format.languageCode !== 'auto' && format.languageCode !== 'unknown'
        ? format.languageCode
        : undefined;
    const normalizedLang = rawLang?.toLowerCase().startsWith('en-') ? 'en-IN' : rawLang;
    const requestedLang =
      normalizedLang && isSarvamSupportedLanguage(normalizedLang) ? normalizedLang : this.languageCode;

    const buildFormData = () => {
      const formData = new FormData();
      formData.append('file', new Blob([new Uint8Array(payloadBuffer)], { type: mimeType }), `audio_${Date.now()}.${ext}`);
      formData.append('model', this.model);
      formData.append('language_code', requestedLang);
      formData.append('mode', this.mode);
      return formData;
    };

    let response: Response | null = null;
    let lastNetworkErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetch(this.baseUrl, {
          method: 'POST',
          headers: {
            'api-subscription-key': this.apiKey,
          },
          body: buildFormData(),
          signal: AbortSignal.timeout(15000),
        });
        if (response.status >= 500 && attempt === 0) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        break;
      } catch (err) {
        lastNetworkErr = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
      }
    }

    if (!response) {
      throw lastNetworkErr instanceof Error
        ? lastNetworkErr
        : new Error('Sarvam STT network request failed');
    }

    if (!response.ok) {
      const errText = await response.text();
      if (response.status === 402 || errText.includes('insufficient_quota_error')) {
        markSarvamQuotaCooldown(this.apiKey);
        throw new Error(`SARVAM_QUOTA_EXCEEDED: ${errText}`);
      }
      if (
        response.status === 400 &&
        (errText.toLowerCase().includes('empty') ||
          errText.toLowerCase().includes('too short') ||
          errText.toLowerCase().includes('duration'))
      ) {
        return { text: '', isFinal: false };
      }
      throw new Error(`Sarvam STT API returned ${response.status}: ${errText}`);
    }

    const data = (await response.json()) as { transcript?: string; language_code?: string };
    return {
      text: (data.transcript || '').trim(),
      isFinal: true,
      confidence: 0.95,
      durationMs: Date.now() - startTime,
      detectedLanguage: data.language_code,
    };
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
