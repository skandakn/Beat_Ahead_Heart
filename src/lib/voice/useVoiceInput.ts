"use client";

import { useState, useRef, useCallback, useEffect } from "react";

export interface UseVoiceInputOptions {
  onTranscript?: (text: string, detectedLanguage?: string) => void;
  lang?: string;
  preferSarvam?: boolean;
}

const TRANSCRIBE_TIMEOUT_MS = 20000;

export function useVoiceInput(options: UseVoiceInputOptions = {}) {
  const { onTranscript, lang = "unknown", preferSarvam = true } = options;

  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const isListeningRef = useRef(false);
  const browserFallbackActiveRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
          mediaRecorderRef.current.stream.getTracks().forEach((t) => t.stop());
        } catch {}
      }
    };
  }, []);

  // Browser Web Speech API fallback (used if MediaRecorder is unavailable)
  const startWebSpeechFallback = useCallback(() => {
    if (typeof window === "undefined") return false;
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return false;

    try {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }

      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = !lang || lang === "unknown" || lang === "auto" ? "en-IN" : lang;

      recognition.onstart = () => {
        setIsListening(true);
        setErrorMessage(null);
      };

      recognition.onresult = (event: any) => {
        const last = event.results[event.results.length - 1];
        if (last.isFinal) {
          const text = last[0].transcript.trim();
          if (text.length > 0) {
            onTranscriptRef.current?.(text, recognition.lang);
          }
        }
      };

      recognition.onerror = (e: any) => {
        console.warn("Web Speech API error:", e.error);
        if (e.error === "not-allowed" || e.error === "service-not-allowed") {
          setErrorMessage("Microphone access was denied. Please allow microphone in your browser.");
        } else if (e.error !== "no-speech" && e.error !== "aborted") {
          setErrorMessage("Speech recognition encountered an issue. Try again.");
        }
        setIsListening(false);
      };

      recognition.onend = () => {
        setIsListening(false);
      };

      recognition.start();
      recognitionRef.current = recognition;
      return true;
    } catch (err) {
      console.warn("Error starting Web Speech API:", err);
      return false;
    }
  }, [lang]);

  // MediaRecorder + Sarvam AI STT (primary multilingual path)
  const startSarvamRecorder = useCallback(async () => {
    if (
      typeof window === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      if (!startWebSpeechFallback()) {
        setErrorMessage("Microphone is not supported in this browser.");
        setIsListening(false);
      }
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
        "audio/ogg",
      ];
      const supportedType = preferredTypes.find(
        (t) => MediaRecorder.isTypeSupported?.(t)
      );
      const recorder = supportedType
        ? new MediaRecorder(stream, { mimeType: supportedType })
        : new MediaRecorder(stream);
      const rawMime = recorder.mimeType || supportedType || "audio/webm";
      const cleanMime = rawMime.split(";")[0].trim() || "audio/webm";
      const ext = cleanMime.includes("mp4") ? "mp4" : cleanMime.includes("ogg") ? "ogg" : "webm";

      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        if (audioChunksRef.current.length > 0) {
          setIsTranscribing(true);
          const audioBlob = new Blob(audioChunksRef.current, { type: cleanMime });
          audioChunksRef.current = [];

          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS);

          try {
            const formData = new FormData();
            formData.append("file", audioBlob, `speech.${ext}`);
            if (lang) {
              formData.append("languageCode", lang);
            }
            const res = await fetch("/api/voice/transcribe", {
              method: "POST",
              body: formData,
              signal: controller.signal,
            });

            if (!res.ok) {
              throw new Error(`Transcription server error (${res.status})`);
            }

            const data = (await res.json()) as {
              text?: string;
              languageCode?: string;
              useBrowserFallback?: boolean;
              sarvamQuotaExhausted?: boolean;
            };
            if (data.text && data.text.trim().length > 0) {
              browserFallbackActiveRef.current = false;
              onTranscriptRef.current?.(data.text.trim(), data.languageCode);
              setErrorMessage(null);
            } else if (data.useBrowserFallback) {
              const hasBrowserSpeech =
                typeof window !== "undefined" &&
                Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
              if (hasBrowserSpeech) {
                browserFallbackActiveRef.current = true;
                setErrorMessage("Cloud speech busy — tap the mic again to use on-device voice input.");
              } else {
                setErrorMessage("Could not hear clear speech. Please try again or type your message.");
              }
            }
          } catch (err: any) {
            console.warn("Voice transcription failed:", err);
            setErrorMessage(
              err?.name === "AbortError"
                ? "Transcription timed out on a slow connection. Please try a shorter phrase."
                : "Could not transcribe speech. Please try again."
            );
          } finally {
            clearTimeout(timeoutId);
            setIsTranscribing(false);
          }
        }
      };

      recorder.start();
      setIsListening(true);
      setErrorMessage(null);
    } catch (err: any) {
      console.warn("MediaRecorder mic access error:", err);
      if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
        setErrorMessage("Microphone access was denied. Please allow microphone in your browser.");
        setIsListening(false);
      } else if (!startWebSpeechFallback()) {
        setErrorMessage("Microphone unavailable. Please check your audio input.");
        setIsListening(false);
      }
    }
  }, [lang, startWebSpeechFallback]);

  const startListening = useCallback(() => {
    setErrorMessage(null);
    if (typeof window === "undefined") return;

    if (preferSarvam && !browserFallbackActiveRef.current) {
      void startSarvamRecorder();
      return;
    }

    if (!startWebSpeechFallback()) {
      void startSarvamRecorder();
    }
  }, [preferSarvam, startSarvamRecorder, startWebSpeechFallback]);

  const stopListening = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    setIsListening(false);
  }, []);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  return {
    isListening,
    isTranscribing,
    errorMessage,
    clearError: () => setErrorMessage(null),
    startListening,
    stopListening,
    toggleListening,
  };
}
