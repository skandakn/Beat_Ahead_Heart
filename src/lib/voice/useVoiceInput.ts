"use client";

import { useState, useRef, useCallback, useEffect } from "react";

export interface UseVoiceInputOptions {
  onTranscript?: (text: string, detectedLanguage?: string) => void;
  lang?: string;
  preferSarvam?: boolean;
}

const TRANSCRIBE_TIMEOUT_MS = 18000;
const MAX_RECORDING_MS = 25000; // Stay safely under Sarvam STT's 30s single-request limit

/**
 * Transcodes recorded browser audio (webm/mp4/ogg) into a clean 16 kHz mono PCM WAV
 * using OfflineAudioContext so Sarvam Saaras & fallback STT get uniform audio across all browsers.
 */
async function blobToWav16k(blob: Blob): Promise<{ blob: Blob; ext: string }> {
  if (
    typeof window === "undefined" ||
    typeof OfflineAudioContext === "undefined"
  ) {
    return { blob, ext: blob.type.includes("mp4") ? "mp4" : "webm" };
  }

  const AudioCtxClass =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtxClass) {
    return { blob, ext: blob.type.includes("mp4") ? "mp4" : "webm" };
  }

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtxClass();
    const audioBuffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    const targetRate = 16000;
    const frameCount = Math.max(1, Math.ceil(audioBuffer.duration * targetRate));
    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const source = offline.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    const pcm = rendered.getChannelData(0);

    const view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const writeAscii = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };
    writeAscii(0, "RIFF");
    view.setUint32(4, 36 + pcm.length * 2, true);
    writeAscii(8, "WAVE");
    writeAscii(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii(36, "data");
    view.setUint32(40, pcm.length * 2, true);

    for (let i = 0; i < pcm.length; i++) {
      const clamped = Math.max(-1, Math.min(1, pcm[i]));
      view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    }

    return {
      blob: new Blob([view.buffer], { type: "audio/wav" }),
      ext: "wav",
    };
  } catch {
    const cleanMime = (blob.type || "audio/webm").split(";")[0].trim();
    const ext = cleanMime.includes("mp4") ? "mp4" : cleanMime.includes("ogg") ? "ogg" : "webm";
    return { blob, ext };
  } finally {
    if (ctx) {
      ctx.close().catch(() => {});
    }
  }
}

export function useVoiceInput(options: UseVoiceInputOptions = {}) {
  const { onTranscript, lang = "unknown", preferSarvam = true } = options;

  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const isListeningRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (maxDurationTimerRef.current) {
        clearTimeout(maxDurationTimerRef.current);
      }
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

  // MediaRecorder + 16 kHz WAV + Sarvam AI STT (primary multilingual path)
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
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
      });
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

      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        if (maxDurationTimerRef.current) {
          clearTimeout(maxDurationTimerRef.current);
          maxDurationTimerRef.current = null;
        }
        stream.getTracks().forEach((track) => track.stop());
        if (audioChunksRef.current.length > 0) {
          setIsTranscribing(true);
          const rawBlob = new Blob(audioChunksRef.current, { type: cleanMime });
          audioChunksRef.current = [];

          const { blob: uploadBlob, ext } = await blobToWav16k(rawBlob);
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS);

          try {
            const formData = new FormData();
            formData.append("file", uploadBlob, `speech.${ext}`);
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
            };
            if (data.text && data.text.trim().length > 0) {
              onTranscriptRef.current?.(data.text.trim(), data.languageCode);
              setErrorMessage(null);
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

      recorder.start(250);
      setIsListening(true);
      setErrorMessage(null);

      // Guard against exceeding Sarvam STT's 30s single-clip limit
      maxDurationTimerRef.current = setTimeout(() => {
        if (recorder.state === "recording") {
          try {
            recorder.stop();
          } catch {}
          setIsListening(false);
        }
      }, MAX_RECORDING_MS);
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

    if (preferSarvam) {
      void startSarvamRecorder();
      return;
    }

    if (!startWebSpeechFallback()) {
      void startSarvamRecorder();
    }
  }, [preferSarvam, startSarvamRecorder, startWebSpeechFallback]);

  const stopListening = useCallback(() => {
    if (maxDurationTimerRef.current) {
      clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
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
