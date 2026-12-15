import { NextResponse } from 'next/server';
import { GroqWhisperProvider } from '@/core/providers/stt/groq-whisper-provider';
import { SarvamSTTProvider } from '@/core/providers/stt/sarvam-stt-provider';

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

    const stt = process.env.SARVAM_API_KEY ? new SarvamSTTProvider() : new GroqWhisperProvider();
    const result = await stt.transcribeAudioChunk(buffer, {
      encoding: 'webm',
      sampleRate: 16000,
      languageCode,
    });

    return NextResponse.json({
      text: result.text,
      isFinal: result.isFinal,
      durationMs: result.durationMs,
      languageCode: result.detectedLanguage,
      provider: stt.name,
    });
  } catch (error: any) {
    console.error('[Transcribe API] Error:', error.message);
    return NextResponse.json(
      { error: error.message || 'Speech-to-text failed' },
      { status: 500 }
    );
  }
}
