"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { unlockAudioContext } from "@/lib/voice/audio-player";
import { SpeechRecorder } from "@/lib/voice/speech-recorder";
import { useAgentVoiceOutput } from "@/lib/voice/useAgentVoiceOutput";
import { filterAcousticEcho } from "@/core/utils/echo-filter";
import { localeToBcp47 } from "@/core/utils/language-detect";
import {
  persistVoiceLanguage,
  resolveInitialVoiceLanguage,
} from "@/lib/voice/stream-client";

export interface UseAgentVoiceChatOptions {
  uiLocale?: string;
  isLoading: boolean;
  recentAssistantMessages: string[];
  onSubmitSpokenText: (
    text: string,
    effectiveLanguage: string,
    voiceMode: boolean
  ) => Promise<void> | void;
  defaultVoiceEnabled?: boolean;
}

export function useAgentVoiceChat(options: UseAgentVoiceChatOptions) {
  const {
    uiLocale,
    isLoading,
    recentAssistantMessages,
    onSubmitSpokenText,
    defaultVoiceEnabled = true,
  } = options;

  const appBcp47 = localeToBcp47(uiLocale);
  const [voiceLanguage, setVoiceLanguage] = useState<string>("auto");
  const [isVoiceCallActive, setIsVoiceCallActive] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [micAudioLevel, setMicAudioLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const recorderRef = useRef<SpeechRecorder | null>(null);
  const voiceLanguageRef = useRef<string>("auto");
  const detectedLangRef = useRef<string | undefined>(undefined);
  const isVoiceCallActiveRef = useRef(false);
  const isLoadingRef = useRef(isLoading);
  isLoadingRef.current = isLoading;
  const recentAssistantRef = useRef<string[]>(recentAssistantMessages);
  recentAssistantRef.current = recentAssistantMessages;
  const onSubmitRef = useRef(onSubmitSpokenText);
  onSubmitRef.current = onSubmitSpokenText;

  // Initialize persistent voice language from localStorage or UI locale
  useEffect(() => {
    const resolved = resolveInitialVoiceLanguage(uiLocale);
    setVoiceLanguage(resolved);
    voiceLanguageRef.current = resolved;
    recorderRef.current?.setLanguageCode(resolved);
  }, [uiLocale]);

  const {
    voiceEnabled,
    toggleVoice,
    isSpeaking,
    isSynthesizing,
    speakingMessageId,
    speakMessage,
    stopSpeaking,
  } = useAgentVoiceOutput({
    languageCode: voiceLanguage === "auto" ? appBcp47 : voiceLanguage,
    defaultEnabled: defaultVoiceEnabled,
    onSpeechEnded: () => {
      if (isVoiceCallActiveRef.current && !isLoadingRef.current) {
        setTimeout(() => {
          if (isVoiceCallActiveRef.current && !isLoadingRef.current) {
            void recorderRef.current?.start();
          }
        }, 350);
      }
    },
  });

  const voiceEnabledRef = useRef(voiceEnabled);
  voiceEnabledRef.current = voiceEnabled;
  const isSpeakingRef = useRef(isSpeaking);
  isSpeakingRef.current = isSpeaking;

  const getEffectiveLanguage = useCallback((): string => {
    const selected = voiceLanguageRef.current;
    if (selected && selected !== "auto" && selected !== "unknown") {
      return selected;
    }
    return detectedLangRef.current || appBcp47;
  }, [appBcp47]);

  const changeVoiceLanguage = useCallback((code: string) => {
    setVoiceLanguage(code);
    voiceLanguageRef.current = code;
    if (code !== "auto" && code !== "unknown") {
      detectedLangRef.current = code;
    } else {
      detectedLangRef.current = undefined;
    }
    persistVoiceLanguage(code);
    recorderRef.current?.setLanguageCode(code);
  }, []);

  // Create SpeechRecorder with noise-floor VAD + Sarvam STT + acoustic echo cancellation
  useEffect(() => {
    const recorder = new SpeechRecorder({
      languageCode: voiceLanguageRef.current,
      onListeningChange: (listening) => setIsListening(listening),
      onTranscribingChange: (transcribing) => setIsTranscribing(transcribing),
      onAudioLevel: (level) => setMicAudioLevel(level),
      onError: (err) => setMicError(err),
      onTranscript: (rawText, detectedLang) => {
        const clean = rawText.trim();
        if (!clean) return;

        const echoCheck = filterAcousticEcho(clean, recentAssistantRef.current);
        if (echoCheck.isFullEcho) {
          if (isVoiceCallActiveRef.current && !isSpeakingRef.current && !isLoadingRef.current) {
            setTimeout(() => {
              if (isVoiceCallActiveRef.current && !isSpeakingRef.current) {
                void recorderRef.current?.start();
              }
            }, 200);
          }
          return;
        }

        const finalUtterance = (echoCheck.isPartialEcho ? echoCheck.cleanedText : clean).trim();
        if (!finalUtterance) return;

        setMicError(null);
        if (detectedLang && detectedLang !== "unknown" && detectedLang !== "auto") {
          detectedLangRef.current = detectedLang;
        }

        const effectiveLang =
          voiceLanguageRef.current &&
          voiceLanguageRef.current !== "auto" &&
          voiceLanguageRef.current !== "unknown"
            ? voiceLanguageRef.current
            : detectedLangRef.current || appBcp47;

        void onSubmitRef.current(finalUtterance, effectiveLang, true);
      },
    });

    recorderRef.current = recorder;
    return () => {
      recorder.stop();
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
      }
    };
  }, [appBcp47]);

  // Safety recovery: if hands-free call is active and loading finishes without TTS starting (e.g. muted or error), resume listening
  const wasLoadingRef = useRef(false);
  useEffect(() => {
    const finishedTurn = wasLoadingRef.current && !isLoading;
    wasLoadingRef.current = isLoading;

    if (finishedTurn && isVoiceCallActiveRef.current && !voiceEnabledRef.current) {
      const timer = setTimeout(() => {
        if (
          isVoiceCallActiveRef.current &&
          !isLoadingRef.current &&
          !isSpeakingRef.current &&
          !recorderRef.current?.getIsRunning()
        ) {
          void recorderRef.current?.start();
        }
      }, 300);
      return () => clearTimeout(timer);
    }

    if (finishedTurn && isVoiceCallActiveRef.current && voiceEnabledRef.current) {
      const fallbackTimer = setTimeout(() => {
        if (
          isVoiceCallActiveRef.current &&
          !isLoadingRef.current &&
          !isSpeakingRef.current &&
          !recorderRef.current?.getIsRunning()
        ) {
          void recorderRef.current?.start();
        }
      }, 900);
      return () => clearTimeout(fallbackTimer);
    }
  }, [isLoading]);

  const prepareAudio = useCallback(() => {
    unlockAudioContext();
  }, []);

  const handleAssistantReply = useCallback(
    (content: string, messageId?: string) => {
      if (!voiceEnabledRef.current) {
        if (isVoiceCallActiveRef.current && !isLoadingRef.current) {
          setTimeout(() => {
            if (isVoiceCallActiveRef.current && !isLoadingRef.current && !isSpeakingRef.current) {
              void recorderRef.current?.start();
            }
          }, 300);
        }
        return;
      }

      // Pause mic cleanly while Sarvam speaks so speaker output doesn't re-trigger STT
      recorderRef.current?.stop();
      void speakMessage(content, messageId, getEffectiveLanguage());
    },
    [getEffectiveLanguage, speakMessage]
  );

  const startVoiceCall = useCallback(() => {
    unlockAudioContext();
    stopSpeaking();
    setMicError(null);
    isVoiceCallActiveRef.current = true;
    setIsVoiceCallActive(true);
    void recorderRef.current?.start();
  }, [stopSpeaking]);

  const endVoiceCall = useCallback(() => {
    isVoiceCallActiveRef.current = false;
    setIsVoiceCallActive(false);
    recorderRef.current?.stop();
    stopSpeaking();
    setMicError(null);
  }, [stopSpeaking]);

  const toggleVoiceCall = useCallback(() => {
    if (isVoiceCallActiveRef.current) {
      endVoiceCall();
    } else {
      startVoiceCall();
    }
  }, [endVoiceCall, startVoiceCall]);

  const handleMicClick = useCallback(() => {
    unlockAudioContext();
    setMicError(null);

    if (isSpeakingRef.current) {
      // Instant barge-in: interrupt AI voice and start listening immediately
      stopSpeaking();
      void recorderRef.current?.start();
      return;
    }

    if (isListening) {
      recorderRef.current?.submitRecording();
      return;
    }

    stopSpeaking();
    void recorderRef.current?.start();
  }, [isListening, stopSpeaking]);

  const submitNow = useCallback(() => {
    if (isListening) {
      recorderRef.current?.submitRecording();
    }
  }, [isListening]);

  return {
    voiceLanguage,
    changeVoiceLanguage,
    getEffectiveLanguage,
    isVoiceCallActive,
    startVoiceCall,
    endVoiceCall,
    toggleVoiceCall,
    isListening,
    isTranscribing,
    micAudioLevel,
    micError,
    clearMicError: () => setMicError(null),
    handleMicClick,
    submitNow,
    prepareAudio,
    handleAssistantReply,
    voiceEnabled,
    toggleVoice,
    isSpeaking,
    isSynthesizing,
    speakingMessageId,
    speakMessage,
    stopSpeaking,
  };
}
