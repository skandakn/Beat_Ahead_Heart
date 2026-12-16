import assert from "node:assert";
import test, { describe } from "node:test";
import {
  buildMultilingualInstruction,
  detectLanguageCodeFromText,
  isSarvamSupportedLanguage,
  localeToBcp47,
  resolveOutputLanguageCode,
} from "../src/core/utils/language-detect";
import { cleanTextForTTS, SentenceChunker } from "../src/core/utils/sentence-chunker";
import { SarvamTTSProvider } from "../src/core/providers/tts/sarvam-tts-provider";

describe("Multilingual Voice & Sarvam Routing Cross-Verification", () => {
  test("maps all supported app locales to BCP-47 language codes", () => {
    assert.strictEqual(localeToBcp47("en"), "en-IN");
    assert.strictEqual(localeToBcp47("hi"), "hi-IN");
    assert.strictEqual(localeToBcp47("kn"), "kn-IN");
    assert.strictEqual(localeToBcp47("ta"), "ta-IN");
    assert.strictEqual(localeToBcp47("te"), "te-IN");
    assert.strictEqual(localeToBcp47("ur"), "ur-IN");
    assert.strictEqual(localeToBcp47(undefined), "en-IN");
  });

  test("detects scripts across Sarvam-supported Indian languages and non-Sarvam languages", () => {
    assert.strictEqual(detectLanguageCodeFromText("मेरा हृदय स्वास्थ्य कैसा है?"), "hi-IN");
    assert.strictEqual(detectLanguageCodeFromText("माझ्या हृदयाची स्थिती कशी आहे?"), "mr-IN");
    assert.strictEqual(detectLanguageCodeFromText("ನನ್ನ ಹೃದಯದ ಆರೋಗ್ಯ ಹೇಗಿದೆ?"), "kn-IN");
    assert.strictEqual(detectLanguageCodeFromText("என் இதய ஆரோக்கியம் எப்படி உள்ளது?"), "ta-IN");
    assert.strictEqual(detectLanguageCodeFromText("నా గుండె ఆరోగ్యం ఎలా ఉంది?"), "te-IN");
    assert.strictEqual(detectLanguageCodeFromText("میری دل کی صحت کیسی ہے؟"), "ar-SA");
    assert.strictEqual(detectLanguageCodeFromText("How is my resting heart rate?"), undefined);
  });

  test("resolves output TTS language matching response script with Marathi/fallback preservation", () => {
    assert.strictEqual(resolveOutputLanguageCode("आज हल्की सैर करें।", "hi-IN"), "hi-IN");
    assert.strictEqual(resolveOutputLanguageCode("आज चालणे फायदेशीर आहे.", "mr-IN"), "mr-IN");
    assert.strictEqual(resolveOutputLanguageCode("Walk 30 minutes today.", "en-IN"), "en-IN");
    assert.strictEqual(resolveOutputLanguageCode("Walk 30 minutes today.", "kn-IN"), "kn-IN");
  });

  test("identifies Sarvam-supported languages vs browser-fallback languages", () => {
    assert.strictEqual(isSarvamSupportedLanguage("en-IN"), true);
    assert.strictEqual(isSarvamSupportedLanguage("hi-IN"), true);
    assert.strictEqual(isSarvamSupportedLanguage("kn-IN"), true);
    assert.strictEqual(isSarvamSupportedLanguage("ta-IN"), true);
    assert.strictEqual(isSarvamSupportedLanguage("te-IN"), true);
    assert.strictEqual(isSarvamSupportedLanguage("ur-IN"), false);
    assert.strictEqual(isSarvamSupportedLanguage("ar-SA"), false);
  });

  test("buildMultilingualInstruction enforces matching language for non-English inputs", () => {
    const hindiRule = buildMultilingualInstruction("मेरा खाना कैसा होना चाहिए?", "en-IN");
    assert.match(hindiRule, /Hindi \(hi-IN\)/);

    const kannadaRule = buildMultilingualInstruction("Workout tips please", "kn-IN");
    assert.match(kannadaRule, /Kannada \(kn-IN\)/);

    const englishRule = buildMultilingualInstruction("What should I eat today?", "en-IN");
    assert.match(englishRule, /English/);

    const voiceConciseRule = buildMultilingualInstruction("What exercise?", "kn-IN", true);
    assert.match(voiceConciseRule, /VOICE CONVERSATION RULE/);
    assert.match(voiceConciseRule, /Kannada \(kn-IN\)/);
  });

  test("SentenceChunker handles English and Indic delimiters cleanly for chunked TTS", () => {
    const chunker = new SentenceChunker();
    const out1 = chunker.push("**First:** Walk 30 minutes। **Second:** Drink water.");
    const tail = chunker.flush();
    const all = tail ? [...out1, tail] : out1;
    assert.strictEqual(all.length, 2);
    assert.strictEqual(all[0], "First: Walk 30 minutes।");
    assert.strictEqual(all[1], "Second: Drink water.");
    assert.strictEqual(cleanTextForTTS("**Heart Rate:** `72` BPM"), "Heart Rate: 72 BPM");
  });

  test("SarvamTTSProvider skips non-Sarvam language cleanly without throwing", async () => {
    const provider = new SarvamTTSProvider({ apiKey: "dummy-test-key" });
    const buf = await provider.synthesizeSpeech("میری دل کی صحت", {
      languageCode: "ur-IN",
    });
    assert.strictEqual(buf.length, 0);
  });
});
