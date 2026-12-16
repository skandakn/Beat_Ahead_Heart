import { LLMResponse, LLMGenerateOptions } from "../types/providers";
import { extractCardiacFindings } from "./deterministic-extractor";
import { detectLanguageCodeFromText } from "../utils/language-detect";

function inferFallbackLang(userText: string, systemInstruction?: string): string {
  const fromUser = detectLanguageCodeFromText(userText);
  if (fromUser) return fromUser;
  const sys = systemInstruction || "";
  const match = sys.match(/\b([a-z]{2}-[A-Z]{2})\b/);
  if (match && !match[1].startsWith("en")) return match[1];
  return "en-US";
}

const LOCALIZED_EMERGENCY: Record<string, string> = {
  "kn-IN":
    "ದಯವಿಟ್ಟು ತಕ್ಷಣ ಕುಳಿತುಕೊಳ್ಳಿ ಮತ್ತು ತುರ್ತು ಸಹಾಯವಾಣಿ 112 ಗೆ ಕರೆ ಮಾಡಿ. ಅಲರ್ಜಿ ಇಲ್ಲದಿದ್ದರೆ 325 ಮಿಲಿಗ್ರಾಂ ಆಸ್ಪಿರಿನ್ ಜಗಿದು ನುಂಗಿ, ನೀವೇ ವಾಹನ ಚಲಾಯಿಸಬೇಡಿ.",
  "hi-IN":
    "कृपया तुरंत बैठ जाएं और इमरजेंसी नंबर 112 पर कॉल करें। यदि एलर्जी नहीं है तो 325 मिग्रा एस्पिरिन चबाएं और खुद गाड़ी न चलाएं।",
  "ta-IN":
    "உடனடியாக உட்கார்ந்து அவசர உதவி எண் 112 ஐ அழைக்கவும். அலர்ஜி இல்லாவிட்டால் 325 மி.கி ஆஸ்பிரின் மெல்லவும், நீங்களே வாகனம் ஓட்டாதீர்கள்.",
  "te-IN":
    "దయచేసి వెంటనే కూర్చుని అత్యవసర నంబర్ 112 కు కాల్ చేయండి. అలర్జీ లేకపోతే 325 మి.గ్రా ఆస్పిరిన్ నమలండి, మీరే డ్రైవింగ్ చేయవద్దు.",
  "ml-IN":
    "ദയവായി ഉടൻ ഇരിക്കുകയും അടിയന്തര നമ്പർ 112-ൽ വിളിക്കുകയും ചെയ്യുക. അലർജി ഇല്ലെങ്കിൽ 325 mg ആസ്പിരിൻ ചവച്ചരച്ച് കഴിക്കുക, സ്വയം വാഹനം ഓടിക്കരുത്.",
  "mr-IN":
    "कृपया ताबडतोब बसा आणि आपत्कालीन क्रमांक 112 वर कॉल करा. ऍलर्जी नसल्यास 325 मिग्रॅ एस्पिरिन चावून खा आणि स्वतः गाडी चालवू नका.",
  "es-ES":
    "Siéntese de inmediato y llame al servicio de emergencias ahora mismo. Si no es alérgico, mastique una aspirina de 325 mg y no conduzca.",
  "fr-FR":
    "Asseyez-vous immédiatement et appelez les secours sans délai. Sauf allergie, mâchez 325 mg d'aspirine et ne conduisez pas.",
};

const LOCALIZED_URGENT: Record<string, string> = {
  "kn-IN":
    "ದಯವಿಟ್ಟು ಆರಾಮವಾಗಿ ಕುಳಿತು ನಿಧಾನವಾಗಿ ಉಸಿರಾಡಿ. ಉಸಿರಾಟದ ತೊಂದರೆ ಅಥವಾ ಹೃದಯ ಬಡಿತ ಹೆಚ್ಚಾದರೆ ತಕ್ಷಣ ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಗೆ ಭೇಟಿ ನೀಡಿ ಅಥವಾ 112 ಗೆ ಕರೆ ಮಾಡಿ.",
  "hi-IN":
    "कृपया आराम से बैठें और धीरे-धीरे सांस लें। यदि सांस फूलना या दिल की धड़कन बढ़ना जारी रहे तो तुरंत डॉक्टर से मिलें या 112 पर कॉल करें।",
  "ta-IN":
    "அமைதியாக உட்கார்ந்து மெதுவாக மூச்சு விடுங்கள். மூச்சுத்திணறல் அல்லது படபடப்பு தொடர்ந்தால் உடனடியாக மருத்துவரை அணுகவும் அல்லது 112 அழைக்கவும்.",
  "te-IN":
    "ప్రశాంతంగా కూర్చుని నెమ్మదిగా శ్వాస తీసుకోండి. శ్వాస ఆడకపోవడం లేదా గుండె దడ కొనసాగితే వెంటనే వైద్యుడిని సంప్రదించండి లేదా 112 కు కాల్ చేయండి.",
  "ml-IN":
    "ശാന്തമായി ഇരുന്നു പതുക്കെ ശ്വസിക്കുക. ശ്വാസതടസ്സമോ നെഞ്ചിടിപ്പോ തുടരുകയാണെങ്കിൽ ഉടൻ വൈദ്യസഹായം തേടുക അല്ലെങ്കിൽ 112 വിളിക്കുക.",
  "mr-IN":
    "शांतपणे बसून हळूहळू श्वास घ्या. श्वासोच्छ्वासाचा त्रास किंवा धडधड वाढल्यास ताबडतोब डॉक्टरांशी संपर्क साधा किंवा 112 वर कॉल करा.",
};

const LOCALIZED_DEFAULT: Record<string, string> = {
  "kn-IN":
    "ನಿಮ್ಮ ಲಕ್ಷಣಗಳನ್ನು ದಾಖಲಿಸಲಾಗಿದೆ. ತೀವ್ರ ಎದೆ ನೋವು ಅಥವಾ ಉಸಿರಾಟದ ತೊಂದರೆ ಇದ್ದರೆ ತಕ್ಷಣ ವೈದ್ಯರನ್ನು ಸಂಪರ್ಕಿಸಿ. ನೋವು 1 ರಿಂದ 10 ರಲ್ಲಿ ಎಷ್ಟಿದೆ ತಿಳಿಸಿ.",
  "hi-IN":
    "आपके लक्षण नोट कर लिए गए हैं। किसी भी तेज सीने के दर्द या सांस की तकलीफ में तुरंत डॉक्टर से मिलें। कृपया बताएं कि असुविधा 1 से 10 में कितनी है।",
  "ta-IN":
    "உங்கள் அறிகுறிகள் பதிவு செய்யப்பட்டுள்ளன. கடுமையான நெஞ்சு வலி அல்லது மூச்சுத்திணறல் இருந்தால் உடனடியாக மருத்துவரை அணுகவும்.",
  "te-IN":
    "మీ లక్షణాలు నమోదు చేయబడ్డాయి. తీవ్రమైన ఛాతి నొప్పి లేదా శ్వాస సమస్య ఉంటే వెంటనే వైద్యుడిని సంప్రదించండి.",
  "ml-IN":
    "നിങ്ങളുടെ ലക്ഷണങ്ങൾ രേഖപ്പെടുത്തിയിട്ടുണ്ട്. കടുത്ത നെഞ്ചുവേദനയോ ശ്വാസതടസ്സമോ ഉണ്ടെങ്കിൽ ഉടൻ വൈദ്യസഹായം തേടുക.",
  "mr-IN":
    "तुमची लक्षणे नोंदवली आहेत. तीव्र छातीत दुखणे किंवा श्वास घेण्यास त्रास होत असल्यास ताबडतोब वैद्यकीय मदत घ्या.",
};

export function generateEmergencyCardiacFallback(
  userText: string,
  options?: LLMGenerateOptions
): LLMResponse {
  const lower = (userText || "").toLowerCase();
  const findings = extractCardiacFindings(userText);
  const lang = inferFallbackLang(userText, options?.systemInstruction);
  const alreadyExecutedTools = options?.messages?.some(
    (m) => m.role === "tool" || (m.role === "assistant" && m.content?.startsWith("Called tool"))
  );

  // 1. Critical Red Flag Emergency
  if (
    findings.urgency_level?.value === "CRITICAL_EMERGENCY" ||
    /\b(chest pain|chest pressure|heart attack|crushing|cannot breathe|radiat|passing out)\b/i.test(lower)
  ) {
    if (LOCALIZED_EMERGENCY[lang]) {
      return {
        text: LOCALIZED_EMERGENCY[lang],
        toolCalls: alreadyExecutedTools
          ? undefined
          : [
              {
                id: `tool_${Date.now()}_urgency`,
                name: "assess_cardiac_urgency",
                arguments: { chest_pressure: true, radiating_pain: false, diaphoresis: false, pain_scale: 8 },
              },
            ],
      };
    }
    const hasAspirinMention = /\baspirin\b/i.test(lower);
    const painScale = findings.pain_severity_scale?.value;

    let response = "Please sit down immediately with your knees bent to relieve strain on your heart. ";
    if (!hasAspirinMention) {
      response += "If you are not allergic and have no active stomach bleeding, chew one 325 mg adult aspirin now. ";
    }
    response += "We recommend calling emergency services (112 or local EMS) right away. Do not attempt to drive yourself. Are you alone, or is someone with you?";

    return {
      text: response,
      toolCalls: alreadyExecutedTools
        ? undefined
        : [
            {
              id: `tool_${Date.now()}_urgency`,
              name: "assess_cardiac_urgency",
              arguments: {
                chest_pressure: true,
                radiating_pain: /\bradiat\b/i.test(lower),
                diaphoresis: /\bsweat\b/i.test(lower),
                pain_scale: typeof painScale === "number" ? painScale : 8,
              },
            },
          ],
    };
  }

  // 2. High Risk / Breathlessness / Palpitations
  if (
    findings.urgency_level?.value === "HIGH_RISK_URGENT" ||
    /\b(shortness of breath|breathless|palpitation|racing heart|fluttering)\b/i.test(lower)
  ) {
    return {
      text:
        LOCALIZED_URGENT[lang] ||
        "I hear that you are experiencing noticeable breathing difficulty or racing pulse. Please sit down comfortably, loosen any tight clothing around your neck or chest, and take slow, steady breaths. If this started suddenly or worsens, please have someone take you to urgent care or call emergency services.",
      toolCalls: alreadyExecutedTools
        ? undefined
        : [
            {
              id: `tool_${Date.now()}_urgency`,
              name: "assess_cardiac_urgency",
              arguments: {
                chest_pressure: false,
                radiating_pain: false,
                pain_scale: 5,
              },
            },
          ],
    };
  }

  // 3. Questions about Ischemic Stress Index (ISI)
  if (/\b(isi|ischemic stress|score|biomarker|wearable|smartwatch)\b/i.test(lower)) {
    return {
      text: "The Ischemic Stress Index (ISI) integrates your HRV autonomic entropy, pulse wave morphological delays, and ST-segment trends into a 0 to 100 risk score. Scores above 65 indicate elevated ischemic strain and warrant a formal consultation with a cardiologist.",
      toolCalls: alreadyExecutedTools
        ? undefined
        : [
            {
              id: `tool_${Date.now()}_isi`,
              name: "retrieve_patient_isi_baseline",
              arguments: { patient_id: "current" },
            },
          ],
    };
  }

  // 4. Inquiries about doctor or human specialist
  if (/\b(doctor|cardiologist|human|specialist|hospital|clinic)\b/i.test(lower)) {
    return {
      text: "I can connect you with an expedited tele-cardiology consultation or our RapidCare emergency network. Would you like me to initiate an emergency telehealth alert or direct you to the nearest cardiac center?",
    };
  }

  // 5. First aid and medication guidance
  if (/\b(aspirin|nitroglycerin|first aid|what should i do|help)\b/i.test(lower)) {
    return {
      text: "For suspected cardiac symptoms: 1) Sit upright with knees bent. 2) Chew one unbuffered 325 mg aspirin if not allergic. 3) If prescribed sublingual nitroglycerin, take one dose under your tongue while seated. 4) Unlock your door and summon emergency assistance.",
    };
  }

  // 6. General / Wellness / Greetings
  if (/\b(hello|hi|hey|good morning|good evening)\b/i.test(lower)) {
    return {
      text: "Hello! This is the BeatAhead 24/7 AI Cardiac Care Helpline. I am here to assist with cardiac symptom triage, Ischemic Stress Index questions, and heart wellness. How are you feeling right now?",
    };
  }

  return {
    text:
      LOCALIZED_DEFAULT[lang] ||
      "I have recorded your symptom details. For any sudden chest pressure, radiating discomfort, or acute breathlessness, seek immediate medical care. Could you tell me how many minutes ago this sensation started, or rate any discomfort from 1 to 10?",
  };
}
