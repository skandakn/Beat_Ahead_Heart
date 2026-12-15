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
import { cardiacTools } from '../src/core/default-agent';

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
});
