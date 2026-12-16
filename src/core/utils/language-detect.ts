/**
 * Multilingual script & language code utilities for Sarvam AI and LLM routing.
 */

const SARVAM_SUPPORTED_LANGUAGES = new Set([
  'en-IN',
  'hi-IN',
  'kn-IN',
  'ta-IN',
  'te-IN',
  'ml-IN',
  'bn-IN',
  'mr-IN',
  'gu-IN',
  'pa-IN',
  'od-IN',
]);

const LANGUAGE_LABELS: Record<string, string> = {
  'en-IN': 'English',
  'en-US': 'English',
  'hi-IN': 'Hindi',
  'kn-IN': 'Kannada',
  'ta-IN': 'Tamil',
  'te-IN': 'Telugu',
  'ml-IN': 'Malayalam',
  'bn-IN': 'Bengali',
  'mr-IN': 'Marathi',
  'gu-IN': 'Gujarati',
  'pa-IN': 'Punjabi',
  'od-IN': 'Odia',
  'es-ES': 'Spanish',
  'fr-FR': 'French',
  'de-DE': 'German',
  'ar-SA': 'Arabic',
  'ja-JP': 'Japanese',
};

const SCRIPT_RANGES: Array<{ code: string; regex: RegExp }> = [
  // Exclude shared Devanagari Danda/Double-Danda punctuation (\u0964-\u0965) used across Indic scripts
  { code: 'hi-IN', regex: /[\u0900-\u0963\u0966-\u097F]/g },
  { code: 'bn-IN', regex: /[\u0980-\u09FF]/g },
  { code: 'pa-IN', regex: /[\u0A00-\u0A7F]/g },
  { code: 'gu-IN', regex: /[\u0A80-\u0AFF]/g },
  { code: 'od-IN', regex: /[\u0B00-\u0B7F]/g },
  { code: 'ta-IN', regex: /[\u0B80-\u0BFF]/g },
  { code: 'te-IN', regex: /[\u0C00-\u0C7F]/g },
  { code: 'kn-IN', regex: /[\u0C80-\u0CFF]/g },
  { code: 'ml-IN', regex: /[\u0D00-\u0D7F]/g },
  { code: 'ar-SA', regex: /[\u0600-\u06FF]/g },
  { code: 'ja-JP', regex: /[\u3040-\u30FF\u31F0-\u31FF]/g },
];

// \u0933 (ळ) is uniquely Marathi (absent in Hindi), plus unmistakable Marathi function words.
// Do NOT match loanword vowel signs (\u0945/\u0949) since Hindi uses them heavily (e.g. डॉक्टर, कॉल, मेटाबॉलिज्म).
const MARATHI_MARKERS =
  /\u0933|(?:^|\s)(?:आहे|आहेत|नाही|तुम्ही|तुम्हाला|माझे|माझ्या|किती|कसे|काय|असते|सांगा|तुमच्या|याबद्दल|इतके|म्हणून)(?=\s|[.,?!।]|$)/u;

function detectEuropeanLatinLanguage(text: string): string | undefined {
  const lower = text.toLowerCase();
  if (/[¿¡ñ]/i.test(text)) return 'es-ES';
  if (
    /[çœàâêîôû]/i.test(text) ||
    /(?:^|\s)(?:qu'|d'une|l'|c'est|quels|quelles|symptômes|cardiaque|santé|avec|vous|pour|dans|sont|une|les|des|est-ce|cœur)(?=\s|[.,?!']|$)/i.test(
      lower
    )
  ) {
    return 'fr-FR';
  }
  if (
    /[ßäöü]/i.test(text) ||
    /(?:^|\s)(?:warum|für|muskeln|herzrhythmus|und|mit|einem|einen|sind|auch|sollten|können)(?=\s|[.,?!]|$)/i.test(
      lower
    )
  ) {
    return 'de-DE';
  }
  if (
    /(?:^|\s)(?:cuántos|cuándo|cómo|para|salud|corazón|ejercicio|minutos|síntomas|dolor|las|los|del|semanales?|puedes)(?=\s|[.,?!]|$)/i.test(
      lower
    )
  ) {
    return 'es-ES';
  }
  return undefined;
}

export function detectLanguageCodeFromText(text: string): string | undefined {
  if (!text || text.trim().length === 0) return undefined;

  let bestCode: string | undefined;
  let bestCount = 0;

  for (const { code, regex } of SCRIPT_RANGES) {
    const matches = text.match(regex);
    const count = matches ? matches.length : 0;
    if (count > bestCount) {
      bestCount = count;
      bestCode = code;
    }
  }

  if (bestCode === 'hi-IN' && MARATHI_MARKERS.test(text)) {
    return 'mr-IN';
  }

  if (bestCode) {
    return bestCode;
  }

  return detectEuropeanLatinLanguage(text);
}

export function resolveOutputLanguageCode(responseText: string, preferredOrInputLang?: string): string {
  const detectedFromResponse = detectLanguageCodeFromText(responseText);
  if (
    preferredOrInputLang === 'mr-IN' &&
    (!detectedFromResponse || detectedFromResponse === 'hi-IN')
  ) {
    return 'mr-IN';
  }
  return detectedFromResponse || preferredOrInputLang || 'en-IN';
}

export function isSarvamSupportedLanguage(code?: string): boolean {
  if (!code) return false;
  return SARVAM_SUPPORTED_LANGUAGES.has(code);
}

export function getLanguageDisplayName(code?: string): string | undefined {
  if (!code || code === 'auto' || code === 'unknown') return undefined;
  return LANGUAGE_LABELS[code] || code;
}

const APP_LOCALE_TO_BCP47: Record<string, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  kn: 'kn-IN',
  ta: 'ta-IN',
  te: 'te-IN',
  ur: 'ur-IN',
};

export function localeToBcp47(locale?: string): string {
  if (!locale) return 'en-IN';
  return APP_LOCALE_TO_BCP47[locale] || locale;
}

export function buildMultilingualInstruction(
  userMessage: string,
  requestedLang?: string,
  voiceMode?: boolean
): string {
  const detectedFromText = detectLanguageCodeFromText(userMessage);
  const effectiveLang =
    detectedFromText ||
    (requestedLang && requestedLang !== 'auto' && requestedLang !== 'unknown'
      ? requestedLang
      : undefined);

  const voiceRule = voiceMode
    ? ' VOICE CONVERSATION RULE: Keep your answer brief, natural, and direct for spoken voice playback (2 to 3 short sentences, under 45 words total). Avoid markdown bullets, asterisks, or long lists.'
    : '';

  if (!effectiveLang || effectiveLang.startsWith('en')) {
    return `LANGUAGE RULE: Respond in clear, natural English. If the user writes in another language in a follow-up turn, seamlessly match their language.${voiceRule}`;
  }

  const label = getLanguageDisplayName(effectiveLang) || effectiveLang;
  return `MULTILINGUAL RULE: The user is communicating in ${label} (${effectiveLang}). You MUST respond entirely in natural, conversational ${label} using its native script (avoid mixing English unless referring to standard units like BPM, mmHg, SpO2, or ISI). Keep sentences concise and clear for voice playback.${voiceRule}`;
}
