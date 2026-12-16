import { NextResponse } from 'next/server';
import { ElevenLabsProvider } from '@/core/providers/tts/elevenlabs-provider';
import { SarvamTTSProvider } from '@/core/providers/tts/sarvam-tts-provider';

const ttsCache = new Map<string, Buffer>();
const MAX_CACHE_ENTRIES = 150;
const MAX_CACHEABLE_TEXT_LEN = 400;

export async function POST(request: Request) {
  try {
    const { text, voiceId, languageCode } = await request.json();

    if (!text || typeof text !== 'string') {
      return NextResponse.json({ error: 'Missing text parameter' }, { status: 400 });
    }

    const lang = typeof languageCode === 'string' ? languageCode : '';
    const speaker = voiceId || process.env.SARVAM_TTS_SPEAKER || 'shubh';
    const cacheKey = `${lang}|${speaker}|${text}`;

    if (text.length <= MAX_CACHEABLE_TEXT_LEN && ttsCache.has(cacheKey)) {
      const cached = ttsCache.get(cacheKey)!;
      return new Response(new Uint8Array(cached), {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': cached.length.toString(),
          'Cache-Control': 'private, max-age=3600',
        },
      });
    }

    const tts = process.env.SARVAM_API_KEY
      ? new SarvamTTSProvider({
          defaultSpeaker: speaker,
          model: process.env.SARVAM_TTS_MODEL || 'bulbul:v3',
        })
      : new ElevenLabsProvider({
          defaultVoiceId: voiceId || process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb',
          model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
        });

    const audioBuffer = await tts.synthesizeSpeech(text, {
      languageCode: lang || undefined,
    });

    if (audioBuffer.length === 0) {
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'no-cache' },
      });
    }

    if (text.length <= MAX_CACHEABLE_TEXT_LEN) {
      if (ttsCache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = ttsCache.keys().next().value;
        if (firstKey) ttsCache.delete(firstKey);
      }
      ttsCache.set(cacheKey, audioBuffer);
    }

    return new Response(new Uint8Array(audioBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': audioBuffer.length.toString(),
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch (error: any) {
    console.error('[Synthesize API] Error:', error.message);
    return NextResponse.json(
      { error: error.message || 'Speech synthesis failed' },
      { status: 500 }
    );
  }
}
