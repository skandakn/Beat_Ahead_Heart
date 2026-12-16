import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeAcoustic, filterAcousticEcho } from '../src/core/utils/echo-filter';
import {
  detectLanguageCodeFromText,
  resolveOutputLanguageCode,
  isSarvamSupportedLanguage,
} from '../src/core/utils/language-detect';
import { cleanTextForTTS, SentenceChunker } from '../src/core/utils/sentence-chunker';
import { extractCardiacFindings } from '../src/core/extraction/deterministic-extractor';
import { generateEmergencyCardiacFallback } from '../src/core/extraction/cardiac-clinical-brain';
import { cardiacTools } from '../src/core/default-agent';
import { SarvamTTSProvider } from '../src/core/providers/tts/sarvam-tts-provider';
import { SarvamSTTProvider } from '../src/core/providers/stt/sarvam-stt-provider';
import { clearSarvamQuotaCooldown } from '../src/core/providers/sarvam-quota';
import { POST as transcribePost } from '../src/app/api/voice/transcribe/route';

describe('Voice AI Core Pipeline Regression Suite', () => {
  it('preserves Indic Unicode scripts & combining marks in echo filter while blocking exact echoes', () => {
    const hiNorm = normalizeAcoustic('नमस्ते, मुझे दिल की सेहत के बारे में जानना है।');
    assert.ok(hiNorm.length > 10, 'Hindi text should not be stripped to empty');

    const hiResult = filterAcousticEcho('नमस्ते, मुझे दिल की सेहत के बारे में जानना है।', [
      'Hello! I am the BeatAhead 24/7 AI Assistant.',
    ]);
    assert.equal(hiResult.isFullEcho, false);
    assert.equal(hiResult.cleanedText, 'नमस्ते, मुझे दिल की सेहत के बारे में जानना है।');

    const knResult = filterAcousticEcho('ನನಗೆ ಎದೆನೋವು ಬರುತ್ತಿದೆ, ಈಗ ಏನು ಮಾಡಬೇಕು?', []);
    assert.equal(knResult.isFullEcho, false);

    // Single-digit pain scale answers must pass through
    const singleDigit = filterAcousticEcho('8', []);
    assert.equal(singleDigit.isFullEcho, false);
    assert.equal(singleDigit.cleanedText, '8');

    // Exact assistant reflection must still be filtered out
    const exactEcho = filterAcousticEcho('Hello! This is the BeatAhead Cardiac Care Helpline.', [
      'Hello this is the BeatAhead Cardiac Care Helpline',
    ]);
    assert.equal(exactEcho.isFullEcho, true);
  });

  it('distinguishes Hindi loanwords from Marathi Devanagari and detects European/CJK scripts', () => {
    assert.equal(
      detectLanguageCodeFromText('सुबह गुनगुना पानी पीने से मेटाबॉलिज्म बेहतर होता है, कृपया कॉल करें।'),
      'hi-IN'
    );
    assert.equal(
      detectLanguageCodeFromText('१ लिटर शुद्ध पाण्याचे वजन साधारणपणे १ किलोग्रॅम असते. तुम्हाला अजून काय हवे आहे?'),
      'mr-IN'
    );
    assert.equal(detectLanguageCodeFromText('ನನಗೆ ಎದೆ ನೋವು ಬರುತ್ತಿದೆ'), 'kn-IN');
    assert.equal(detectLanguageCodeFromText('எனக்கு நெஞ்சு வலி இருக்கிறது'), 'ta-IN');
    assert.equal(detectLanguageCodeFromText('నా ప్రస్తుత ఐఎస్ఐ స్కోర్ చెప్పండి'), 'te-IN');
    assert.equal(detectLanguageCodeFromText('¿Cuántos minutos de ejercicio se recomiendan?'), 'es-ES');
    assert.equal(detectLanguageCodeFromText("Quels sont les symptômes d'une crise cardiaque ?"), 'fr-FR');
    assert.equal(detectLanguageCodeFromText('Warum ist Magnesium wichtig für Muskeln und Herzrhythmus?'), 'de-DE');
    assert.equal(detectLanguageCodeFromText('カフェインは何時頃までに控えるべきですか？'), 'ja-JP');

    assert.equal(isSarvamSupportedLanguage('hi-IN'), true);
    assert.equal(isSarvamSupportedLanguage('mr-IN'), true);
    assert.equal(isSarvamSupportedLanguage('es-ES'), false);
    assert.equal(isSarvamSupportedLanguage('fr-FR'), false);
    assert.equal(resolveOutputLanguageCode('आपका ISI स्कोर 54 है।', 'auto'), 'hi-IN');
    assert.equal(resolveOutputLanguageCode('तुम्हाला मदत हवी आहे का?', 'mr-IN'), 'mr-IN');
  });

  it('strips markdown artifacts and chunks English, Hindi Danda, and Japanese sentences cleanly', () => {
    assert.equal(cleanTextForTTS('**Alert:** Chew *325 mg* aspirin.\n- Sit upright'), 'Alert: Chew 325 mg aspirin. Sit upright');

    const enChunker = new SentenceChunker();
    const out1 = enChunker.push('Sit upright immediately. Call emergency ');
    assert.deepEqual(out1, ['Sit upright immediately.']);
    const out2 = enChunker.push('services now!');
    assert.deepEqual(out2, ['Call emergency services now!']);
    assert.equal(enChunker.flush(), null);

    const jaChunker = new SentenceChunker();
    const jaOut = jaChunker.push('早く寝ましょう。カフェインは控えてください。');
    assert.deepEqual(jaOut, ['早く寝ましょう。', 'カフェインは控えてください。']);

    const hiChunker = new SentenceChunker();
    const hiOut = hiChunker.push('कृपया शांत रहें। तुरंत बैठ जाएं।');
    assert.deepEqual(hiOut, ['कृपया शांत रहें।', 'तुरंत बैठ जाएं।']);
  });

  it('extracts cardiac red flags across English, Hindi, Kannada, and Tamil', () => {
    const en = extractCardiacFindings('Crushing chest pain 9 out of 10 for 20 minutes radiating to left arm');
    assert.equal(en.primary_symptom?.value, 'chest_pressure_or_pain');
    assert.equal(en.pain_severity_scale?.value, 9);
    assert.equal(en.symptom_onset_minutes?.value, 20);
    assert.equal(en.urgency_level?.value, 'CRITICAL_EMERGENCY');

    const hi = extractCardiacFindings('मेरे सीने में अचानक तेज़ दर्द और घबराहट हो रही है');
    assert.equal(hi.primary_symptom?.value, 'chest_pressure_or_pain');
    assert.equal(hi.urgency_level?.value, 'CRITICAL_EMERGENCY');

    const kn = extractCardiacFindings('ನನಗೆ ಎದೆನೋವು ಬರುತ್ತಿದೆ');
    assert.equal(kn.primary_symptom?.value, 'chest_pressure_or_pain');
    assert.equal(kn.urgency_level?.value, 'CRITICAL_EMERGENCY');

    const ta = extractCardiacFindings('எனக்கு நெஞ்சு வலி மற்றும் மூச்சுத் திணறல் இருக்கிறது');
    assert.equal(ta.primary_symptom?.value, 'chest_pressure_or_pain');
    assert.equal(ta.urgency_level?.value, 'CRITICAL_EMERGENCY');
  });

  it('reads live clinicalContext inside retrieve_patient_isi_baseline instead of returning stale static values', async () => {
    const isiTool = cardiacTools.find((t) => t.name === 'retrieve_patient_isi_baseline');
    assert.ok(isiTool, 'retrieve_patient_isi_baseline tool should exist');

    const liveRes = await isiTool!.execute(
      { patient_id: 'current' },
      {
        callId: 'test_live',
        callerId: 'Patient',
        timestamp: Date.now(),
        clinicalContext: {
          isiScore: 76,
          baselineIsi: 21,
          heartRate: 118,
          hrv: 19,
          spo2: 94.5,
          stDeviationMm: -1.65,
          modelProbability: 0.84,
          modelAlert: true,
          hardwareConnected: true,
        },
      }
    );

    assert.equal(liveRes.telemetryConnected, true);
    assert.equal(liveRes.currentISI, 76);
    assert.equal(liveRes.vitals.heartRateBpm, 118);
    assert.equal(liveRes.vitals.stDeviationMm, -1.65);

    const offlineRes = await isiTool!.execute(
      { patient_id: 'current' },
      { callId: 'test_offline', callerId: 'Patient', timestamp: Date.now() }
    );
    assert.equal(offlineRes.telemetryConnected, false);
  });

  it('handles Sarvam 402 quota exhaustion gracefully without requiring GROQ_API_KEY', async () => {
    const originalFetch = global.fetch;
    const origSarvam = process.env.SARVAM_API_KEY;
    const origGemini = process.env.GEMINI_API_KEY;
    const origGroq = process.env.GROQ_API_KEY;

    try {
      clearSarvamQuotaCooldown();
      process.env.SARVAM_API_KEY = 'sk_test_sarvam_key_12345';
      process.env.GEMINI_API_KEY = 'AIzaTestGeminiKey12345';
      delete process.env.GROQ_API_KEY;

      // Mock Sarvam TTS 402 -> fail open to empty Buffer (browser SpeechSynthesis fallback) & warm cooldown
      let sarvamTtsHits = 0;
      global.fetch = (async () => {
        sarvamTtsHits++;
        return new Response(
          JSON.stringify({ error: { message: 'No credits available.', code: 'insufficient_quota_error' } }),
          { status: 402, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      const tts = new SarvamTTSProvider({ apiKey: 'sk_test_sarvam_key_12345' });
      const ttsBuf = await tts.synthesizeSpeech('ನಮಸ್ಕಾರ', { languageCode: 'kn-IN' });
      assert.equal(ttsBuf.length, 0);
      const ttsBufCached = await tts.synthesizeSpeech('ಎದೆ ನೋವು', { languageCode: 'kn-IN' });
      assert.equal(ttsBufCached.length, 0);
      assert.equal(sarvamTtsHits, 1, 'Second TTS chunk should skip dead 402 roundtrip during cooldown');

      // Mock Sarvam STT 402 -> GeminiSTT 503 failover to gemini-3.5-flash-lite without requiring GROQ_API_KEY
      clearSarvamQuotaCooldown();
      let geminiAttemptedModels: string[] = [];
      let sarvamSttHits = 0;
      global.fetch = (async (url: string | URL) => {
        const u = String(url);
        if (u.includes('api.sarvam.ai/speech-to-text')) {
          sarvamSttHits++;
          return new Response(
            JSON.stringify({ error: { message: 'No credits available.', code: 'insufficient_quota_error' } }),
            { status: 402, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('generativelanguage.googleapis.com')) {
          geminiAttemptedModels.push(u);
          if (u.includes('gemini-3-flash-preview')) {
            return new Response(JSON.stringify({ error: { code: 503, message: 'High demand' } }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'ನನಗೆ ಎದೆ ನೋವು ಬರುತ್ತಿದೆ.' }] } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error('Unexpected fetch URL: ' + u);
      }) as any;

      const stt = new SarvamSTTProvider({ apiKey: 'sk_test_sarvam_key_12345' });
      await assert.rejects(
        () => stt.transcribeAudioChunk(Buffer.alloc(400, 1), { encoding: 'webm', sampleRate: 16000 }),
        /SARVAM_QUOTA_EXCEEDED/
      );

      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(400)], { type: 'audio/webm' }), 'speech.webm');
      fd.append('languageCode', 'auto');
      const req = new Request('http://localhost/api/voice/transcribe', { method: 'POST', body: fd });
      const res = await transcribePost(req);
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(sarvamSttHits, 1, 'Route should use cooldown instead of hitting Sarvam 402 twice');
      assert.ok(geminiAttemptedModels.length >= 2, 'Should fall back across Gemini models on 503');
      assert.equal(body.provider, 'GeminiSTT');
      assert.equal(body.languageCode, 'kn-IN');
      assert.equal(body.text, 'ನನಗೆ ಎದೆ ನೋವು ಬರುತ್ತಿದೆ.');
      assert.equal(body.sarvamQuotaExhausted, true);
    } finally {
      clearSarvamQuotaCooldown();
      global.fetch = originalFetch;
      if (origSarvam === undefined) delete process.env.SARVAM_API_KEY;
      else process.env.SARVAM_API_KEY = origSarvam;
      if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = origGemini;
      if (origGroq === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = origGroq;
    }
  });

  it('rejects cross-script or Icelandic Groq Whisper hallucinations and returns clean browser fallback', async () => {
    const originalFetch = global.fetch;
    const origSarvam = process.env.SARVAM_API_KEY;
    const origGemini = process.env.GEMINI_API_KEY;
    const origGroq = process.env.GROQ_API_KEY;

    try {
      clearSarvamQuotaCooldown();
      delete process.env.SARVAM_API_KEY;
      delete process.env.GEMINI_API_KEY;
      process.env.GROQ_API_KEY = 'gsk_test_groq_key_12345';

      global.fetch = (async () =>
        new Response(JSON.stringify({ text: 'நனக்கு எதே நோவு பருத்திலே' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as any;

      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(400)], { type: 'audio/webm' }), 'speech.webm');
      fd.append('languageCode', 'kn-IN');
      const res = await transcribePost(
        new Request('http://localhost/api/voice/transcribe', { method: 'POST', body: fd })
      );
      assert.equal(res.status, 200);
      const data = (await res.json()) as any;
      assert.equal(data.text, '');
      assert.equal(data.provider, 'browser_fallback');
      assert.equal(data.useBrowserFallback, true);

      const knFallback = generateEmergencyCardiacFallback('ನನಗೆ ಎದೆ ನೋವು ಬರುತ್ತಿದೆ', {
        messages: [{ role: 'user', content: 'ನನಗೆ ಎದೆ ನೋವು ಬರುತ್ತಿದೆ' }],
        systemInstruction: 'Respond in Kannada (kn-IN)',
      });
      assert.match(knFallback.text, /[\u0C80-\u0CFF]/, 'Emergency fallback must remain in Kannada script');
    } finally {
      clearSarvamQuotaCooldown();
      global.fetch = originalFetch;
      if (origSarvam === undefined) delete process.env.SARVAM_API_KEY;
      else process.env.SARVAM_API_KEY = origSarvam;
      if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = origGemini;
      if (origGroq === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = origGroq;
    }
  });
});
