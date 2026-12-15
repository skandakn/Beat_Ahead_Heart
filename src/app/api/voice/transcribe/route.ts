import { NextResponse } from 'next/server';
import { GroqWhisperProvider } from '@/core/providers/stt/groq-whisper-provider';
import { SarvamSTTProvider } from '@/core/providers/stt/sarvam-stt-provider';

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
    const encoding = inferAudioEncoding(file);

    const stt = process.env.SARVAM_API_KEY ? new SarvamSTTProvider() : null;
    const result = stt
      ? await stt.transcribeAudioChunk(buffer, {
          encoding,
          sampleRate: 16000,
          languageCode,
        })
      : await new GroqWhisperProvider().transcribeAudioChunk(buffer, {
          encoding: encoding === 'mp4' || encoding === 'ogg' ? 'webm' : encoding,
          sampleRate: 16000,
        });

    return NextResponse.json({
      text: result.text,
      isFinal: result.isFinal,
      durationMs: result.durationMs,
      languageCode: result.detectedLanguage,
      provider: stt ? stt.name : 'GroqWhisper',
    });
  } catch (error: any) {
    console.error('[Transcribe API] Error:', error.message);
    return NextResponse.json(
      { error: error.message || 'Speech-to-text failed' },
      { status: 500 }
    );
  }
}
