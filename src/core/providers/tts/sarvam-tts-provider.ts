import { TextToSpeechProvider, TTSAudioFormat } from '../../types/providers';
import { detectLanguageCodeFromText, isSarvamSupportedLanguage } from '../../utils/language-detect';
import { cleanTextForTTS } from '../../utils/sentence-chunker';
import {
  isSarvamQuotaCoolingDown,
  markSarvamQuotaCooldown,
} from '../sarvam-quota';

export interface SarvamTTSConfig {
  apiKey?: string;
  defaultSpeaker?: string;
  model?: string;
  languageCode?: string;
  baseUrl?: string;
}

export class SarvamTTSProvider implements TextToSpeechProvider {
  public readonly name = 'SarvamTTS';
  private apiKey: string;
  private defaultSpeaker: string;
  private model: string;
  private languageCode: string;
  private baseUrl: string;

  constructor(config?: SarvamTTSConfig) {
    this.apiKey = config?.apiKey || process.env.SARVAM_API_KEY || '';
    this.defaultSpeaker = config?.defaultSpeaker || process.env.SARVAM_TTS_SPEAKER || 'shubh';
    this.model = config?.model || process.env.SARVAM_TTS_MODEL || 'bulbul:v3';
    this.languageCode = config?.languageCode || process.env.SARVAM_LANGUAGE_CODE || 'en-IN';
    this.baseUrl = config?.baseUrl || 'https://api.sarvam.ai/text-to-speech';
  }

  public async synthesizeSpeech(
    text: string,
    options?: {
      voiceId?: string;
      model?: string;
      format?: TTSAudioFormat;
      latencyOptimized?: boolean;
      languageCode?: string;
    }
  ): Promise<Buffer> {
    if (!this.apiKey) {
      throw new Error('Sarvam API Key is not configured. Set SARVAM_API_KEY in environment variables.');
    }

    if (!text || text.trim().length === 0) {
      return Buffer.alloc(0);
    }

    if (isSarvamQuotaCoolingDown(this.apiKey)) {
      return Buffer.alloc(0);
    }

    const container = options?.format?.container || 'mp3';
    const codec =
      container === 'mulaw' ? 'mulaw' : container === 'pcm' ? 'linear16' : container === 'wav' ? 'wav' : 'mp3';

    const requestedLang =
      options?.languageCode && options.languageCode !== 'auto' && options.languageCode !== 'unknown'
        ? options.languageCode
        : undefined;

    // If a non-Sarvam language (e.g. Spanish/French/Arabic/Japanese) was requested/detected, skip Sarvam TTS so browser SpeechSynthesis handles it natively
    if (requestedLang && !isSarvamSupportedLanguage(requestedLang)) {
      return Buffer.alloc(0);
    }

    const inferredFromText = detectLanguageCodeFromText(text);
    if (inferredFromText && !isSarvamSupportedLanguage(inferredFromText)) {
      return Buffer.alloc(0);
    }

    const targetLanguage = inferredFromText || requestedLang || this.languageCode;

    const cleanedText = cleanTextForTTS(text).slice(0, 2500);
    if (!cleanedText) {
      return Buffer.alloc(0);
    }

    const requestBody: Record<string, unknown> = {
      text: cleanedText,
      target_language_code: targetLanguage,
      speaker: options?.voiceId || this.defaultSpeaker,
      model: options?.model || this.model,
      output_audio_codec: codec,
      enable_preprocessing: true,
      pace: 1.05,
    };

    if (options?.format?.sampleRate) {
      requestBody.speech_sample_rate = options.format.sampleRate;
    }

    let response: Response | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetch(this.baseUrl, {
          method: 'POST',
          headers: {
            'api-subscription-key': this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(15000),
        });
        if (response.status >= 500 && attempt === 0) {
          await new Promise((r) => setTimeout(r, 120));
          continue;
        }
        break;
      } catch (err) {
        lastError = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 120));
          continue;
        }
      }
    }

    if (!response) {
      throw lastError instanceof Error ? lastError : new Error('Sarvam TTS network failure');
    }

    if (!response.ok) {
      const errorText = await response.text();
      if (response.status === 402 || errorText.includes('insufficient_quota_error')) {
        markSarvamQuotaCooldown(this.apiKey);
        console.warn('[SarvamTTS] Credits exhausted (402); falling back to client browser speech synthesis.');
        return Buffer.alloc(0);
      }
      throw new Error(`Sarvam TTS error (${response.status}): ${errorText}`);
    }

    const data = (await response.json()) as { audios?: string[] };
    const audioBase64 = data.audios?.[0];
    if (!audioBase64) {
      return Buffer.alloc(0);
    }

    return Buffer.from(audioBase64, 'base64');
  }
}
