import { NextResponse } from 'next/server';
import { GroqWhisperProvider } from '@/core/providers/stt/groq-whisper-provider';
import { SarvamSTTProvider } from '@/core/providers/stt/sarvam-stt-provider';
import { isSarvamSupportedLanguage } from '@/core/utils/language-detect';

function inferAudioEncoding(file: Blob): 'wav' | 'mp3' | 'mp4' | 'ogg' | 'webm' {
  const mime = (file.type || '').toLowerCase();
  const name = ((file as any).name || '').toLowerCase();
  if (mime.includes('wav') || name.endsWith('.wav')) return 'wav';
  if (mime.includes('mpeg') || mime.includes('mp3') || name.endsWith('.mp3')) return 'mp3';
  if (mime.includes('mp4') || mime.includes('m4a') || name.endsWith('.mp4') || name.endsWith('.m4a')) return 'mp4';
  if (mime.includes('ogg') || name.endsWith('.ogg')) return 'ogg';
  return 'webm';
}

export async function POST(request: Request) {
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

    const stt = process.env.SARVAM_API_KEY ? new SarvamSTTProvider() : null;

    let result;
    let providerName = stt ? stt.name : 'GroqWhisper';
    if (isExplicitNonSarvam && process.env.GROQ_API_KEY) {
      providerName = 'GroqWhisper';
      result = await new GroqWhisperProvider().transcribeAudioChunk(buffer, {
        encoding: encoding === 'mp4' || encoding === 'ogg' ? 'webm' : encoding,
        sampleRate: 16000,
        languageCode: normalizedHint,
      });
    } else if (stt) {
      try {
        result = await stt.transcribeAudioChunk(buffer, {
          encoding,
          sampleRate: 16000,
          languageCode: normalizedHint,
        });
      } catch (sarvamErr: any) {
        if (process.env.GROQ_API_KEY) {
          console.warn('[Transcribe API] Sarvam STT failed, falling back to GroqWhisper:', sarvamErr?.message);
          providerName = 'GroqWhisper';
          result = await new GroqWhisperProvider().transcribeAudioChunk(buffer, {
            encoding: encoding === 'mp4' || encoding === 'ogg' ? 'webm' : encoding,
            sampleRate: 16000,
            languageCode: normalizedHint,
          });
        } else {
          throw sarvamErr;
        }
      }
    } else {
      result = await new GroqWhisperProvider().transcribeAudioChunk(buffer, {
        encoding: encoding === 'mp4' || encoding === 'ogg' ? 'webm' : encoding,
        sampleRate: 16000,
        languageCode: normalizedHint,
      });
    }

    return NextResponse.json({
      text: result.text,
      isFinal: result.isFinal,
      durationMs: result.durationMs,
      languageCode: result.detectedLanguage,
      provider: providerName,
    });
  } catch (error: any) {
    console.error('[Transcribe API] Error:', error.message);
    return NextResponse.json(
      { error: error.message || 'Speech-to-text failed' },
      { status: 500 }
    );
  }
}
