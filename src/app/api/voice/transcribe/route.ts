import { NextResponse } from 'next/server';
import { GroqWhisperProvider } from '@/core/providers/stt/groq-whisper-provider';
import { SarvamSTTProvider } from '@/core/providers/stt/sarvam-stt-provider';
import { GeminiSTTProvider } from '@/core/providers/stt/gemini-stt-provider';
import {
  detectLanguageCodeFromText,
  isSarvamSupportedLanguage,
} from '@/core/utils/language-detect';

function scriptGroupForLang(lang?: string): string | undefined {
  if (!lang) return undefined;
  const code = lang.toLowerCase();
  if (code.startsWith('kn')) return 'kannada';
  if (code.startsWith('ml')) return 'malayalam';
  if (code.startsWith('ta')) return 'tamil';
  if (code.startsWith('te')) return 'telugu';
  if (code.startsWith('hi') || code.startsWith('mr')) return 'devanagari';
  if (code.startsWith('bn')) return 'bengali';
  if (code.startsWith('gu')) return 'gujarati';
  if (code.startsWith('ur') || code.startsWith('ar')) return 'arabic';
  return undefined;
}

function isCorruptedGroqTranscript(text: string, hint?: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  // Whisper occasionally hallucinates Icelandic characters (þ/ð) or video subtitle boilerplate on Indic audio
  if (/[þðÞÐ]/.test(trimmed)) return true;
  if (/^(thank you for watching|thanks for watching|subtitles by|mbc\s+뉴스)/i.test(trimmed)) {
    return true;
  }
  const expectedGroup =
    hint && hint !== 'auto' && hint !== 'unknown' ? scriptGroupForLang(hint) : undefined;
  const detectedLang = detectLanguageCodeFromText(trimmed);
  const detectedGroup = scriptGroupForLang(detectedLang);
  if (expectedGroup && detectedGroup && expectedGroup !== detectedGroup) {
    return true;
  }
  return false;
}

function inferAudioEncoding(file: Blob): 'wav' | 'mp3' | 'mp4' | 'ogg' | 'webm' {
  const mime = (file.type || '').toLowerCase();
  const name = ((file as any).name || '').toLowerCase();
  if (mime.includes('wav') || name.endsWith('.wav')) return 'wav';
  if (mime.includes('mpeg') || mime.includes('mp3') || name.endsWith('.mp3')) return 'mp3';
  if (mime.includes('mp4') || mime.includes('m4a') || name.endsWith('.mp4') || name.endsWith('.m4a')) return 'mp4';
  if (mime.includes('ogg') || name.endsWith('.ogg')) return 'ogg';
  return 'webm';
}

function hasValidKey(val?: string): boolean {
  return Boolean(val && val.trim().length > 8 && !/your_|placeholder|changeme/i.test(val));
}

export async function POST(request: Request) {
  let sarvamQuotaExhausted = false;
  try {
    const formData = await request.formData();
    const file = formData.get('file') as Blob | null;
    const rawLang = formData.get('languageCode');
    const languageCode = typeof rawLang === 'string' && rawLang.trim() ? rawLang.trim() : undefined;

    if (!file) {
      return NextResponse.json({ error: 'No audio file provided' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length < 150) {
      return NextResponse.json({
        text: '',
        isFinal: false,
        durationMs: 0,
        languageCode,
        provider: 'none',
      });
    }

    const encoding = inferAudioEncoding(file);
    const normalizedHint = languageCode?.toLowerCase().startsWith('en-') ? 'en-IN' : languageCode;
    const isExplicitNonSarvam =
      Boolean(normalizedHint) &&
      normalizedHint !== 'auto' &&
      normalizedHint !== 'unknown' &&
      !isSarvamSupportedLanguage(normalizedHint);

    // 1. Primary: Sarvam AI STT (best accuracy for Indian languages when funded)
    if (!isExplicitNonSarvam && hasValidKey(process.env.SARVAM_API_KEY)) {
      try {
        const sarvam = new SarvamSTTProvider();
        const result = await sarvam.transcribeAudioChunk(buffer, {
          encoding,
          sampleRate: 16000,
          languageCode: normalizedHint,
        });
        return NextResponse.json({
          text: result.text,
          isFinal: result.isFinal,
          durationMs: result.durationMs,
          languageCode: result.detectedLanguage,
          provider: sarvam.name,
        });
      } catch (sarvamErr: any) {
        const msg = sarvamErr?.message || '';
        sarvamQuotaExhausted = msg.includes('SARVAM_QUOTA_EXCEEDED') || msg.includes('402');
        console.warn('[Transcribe API] Sarvam STT unavailable, routing to Gemini STT:', msg);
      }
    }

    // 2. Accurate Dravidian/Global Fallback: Gemini Multimodal STT (does NOT require GROQ_API_KEY)
    const geminiStt = new GeminiSTTProvider();
    if (geminiStt.isConfigured()) {
      try {
        const result = await geminiStt.transcribeAudioChunk(buffer, {
          encoding,
          sampleRate: 16000,
          languageCode: normalizedHint,
        });
        return NextResponse.json({
          text: result.text,
          isFinal: result.isFinal,
          durationMs: result.durationMs,
          languageCode: result.detectedLanguage,
          provider: geminiStt.name,
          sarvamQuotaExhausted,
        });
      } catch (geminiErr: any) {
        console.warn('[Transcribe API] Gemini STT fallback error:', geminiErr?.message);
      }
    }

    // 3. Optional Legacy Fallback: Groq Whisper ONLY when explicitly configured & non-corrupted
    if (hasValidKey(process.env.GROQ_API_KEY)) {
      try {
        const groq = new GroqWhisperProvider();
        const result = await groq.transcribeAudioChunk(buffer, {
          encoding: encoding === 'mp4' || encoding === 'ogg' ? 'webm' : encoding,
          sampleRate: 16000,
          languageCode: normalizedHint,
        });
        if (!isCorruptedGroqTranscript(result.text, normalizedHint)) {
          return NextResponse.json({
            text: result.text,
            isFinal: result.isFinal,
            durationMs: result.durationMs,
            languageCode: result.detectedLanguage || normalizedHint,
            provider: groq.name,
            sarvamQuotaExhausted,
          });
        }
        console.warn('[Transcribe API] Rejected mismatched/hallucinated Groq Whisper transcript for', normalizedHint || 'auto');
      } catch (groqErr: any) {
        console.warn('[Transcribe API] Groq Whisper fallback error:', groqErr?.message);
      }
    }

    // 4. Graceful client-side SpeechRecognition handoff instead of exposing missing third-party API keys
    return NextResponse.json({
      text: '',
      isFinal: false,
      durationMs: 0,
      languageCode: normalizedHint || 'auto',
      provider: 'browser_fallback',
      sarvamQuotaExhausted,
      useBrowserFallback: true,
    });
  } catch (error: any) {
    console.error('[Transcribe API] Unexpected error:', error?.message);
    return NextResponse.json({
      text: '',
      isFinal: false,
      provider: 'browser_fallback',
      sarvamQuotaExhausted,
      useBrowserFallback: true,
    });
  }
}
