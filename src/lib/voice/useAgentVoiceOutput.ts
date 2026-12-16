"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { unlockAudioContext } from "@/lib/voice/audio-player";
import { cleanTextForTTS, SentenceChunker } from "@/core/utils/sentence-chunker";
import {
  isSarvamSupportedLanguage,
  resolveOutputLanguageCode,
} from "@/core/utils/language-detect";

export interface UseAgentVoiceOutputOptions {
  languageCode?: string;
  defaultEnabled?: boolean;
}

const SYNTHESIS_TIMEOUT_MS = 12000;
const MAX_CHUNK_CHARS = 280;

function chunkTextForSpeech(cleanText: string): string[] {
  const chunker = new SentenceChunker();
  const sentences = chunker.push(cleanText);
  const tail = chunker.flush();
  if (tail) sentences.push(tail);

  const chunks: string[] = [];
  let current = "";
  for (const s of sentences) {
    if (!s) continue;
    if (current && current.length + 1 + s.length > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = s;
    } else {
      current = current ? `${current} ${s}` : s;
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [cleanText.slice(0, MAX_CHUNK_CHARS)];
}

export function useAgentVoiceOutput(options: UseAgentVoiceOutputOptions = {}) {
  const { languageCode = "en-IN", defaultEnabled = true } = options;

  const [voiceEnabled, setVoiceEnabled] = useState(defaultEnabled);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef(0);

  const stopSpeaking = useCallback(() => {
    sessionIdRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {}
      audioRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    setIsSynthesizing(false);
    setIsSpeaking(false);
    setSpeakingMessageId(null);
  }, []);

  useEffect(() => {
    return () => {
      stopSpeaking();
    };
  }, [stopSpeaking]);

  const toggleVoice = useCallback(() => {
    unlockAudioContext();
    setVoiceEnabled((prev) => {
      if (prev) {
        stopSpeaking();
      }
      return !prev;
    });
  }, [stopSpeaking]);

  const speakWithBrowserFallback = useCallback(
    (cleanText: string, resolvedLang: string, sessionId: number) => {
      if (
        sessionIdRef.current !== sessionId ||
        typeof window === "undefined" ||
        !("speechSynthesis" in window)
      ) {
        if (sessionIdRef.current === sessionId) {
          setIsSynthesizing(false);
          setIsSpeaking(false);
          setSpeakingMessageId(null);
        }
        return;
      }

      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.lang = resolvedLang;
        utterance.onstart = () => {
          if (sessionIdRef.current === sessionId) {
            setIsSynthesizing(false);
            setIsSpeaking(true);
          }
        };
        utterance.onend = () => {
          if (sessionIdRef.current === sessionId) {
            setIsSynthesizing(false);
            setIsSpeaking(false);
            setSpeakingMessageId(null);
          }
        };
        utterance.onerror = () => {
          if (sessionIdRef.current === sessionId) {
            setIsSynthesizing(false);
            setIsSpeaking(false);
            setSpeakingMessageId(null);
          }
        };
        setIsSynthesizing(false);
        window.speechSynthesis.speak(utterance);
      } catch {
        if (sessionIdRef.current === sessionId) {
          setIsSynthesizing(false);
          setIsSpeaking(false);
          setSpeakingMessageId(null);
        }
      }
    },
    []
  );

  const fetchChunkAudioBlob = useCallback(
    async (chunkText: string, resolvedLang: string, signal: AbortSignal): Promise<Blob | null> => {
      const timeoutController = new AbortController();
      const onParentAbort = () => timeoutController.abort();
      signal.addEventListener("abort", onParentAbort, { once: true });
      const timeoutId = setTimeout(() => timeoutController.abort(), SYNTHESIS_TIMEOUT_MS);

      try {
        const res = await fetch("/api/voice/synthesize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: chunkText,
            languageCode: resolvedLang,
          }),
          signal: timeoutController.signal,
        });

        if (signal.aborted || res.status === 204 || !res.ok) {
          return null;
        }
        const blob = await res.blob();
        return blob.size > 0 ? blob : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timeoutId);
        signal.removeEventListener("abort", onParentAbort);
      }
    },
    []
  );

  const playAudioBlob = useCallback(
    (blob: Blob, sessionId: number): Promise<boolean> => {
      return new Promise((resolve) => {
        if (sessionIdRef.current !== sessionId) {
          resolve(false);
          return;
        }

        const url = URL.createObjectURL(blob);
        objectUrlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;

        const cleanup = () => {
          if (objectUrlRef.current === url) {
            URL.revokeObjectURL(url);
            objectUrlRef.current = null;
          }
          if (audioRef.current === audio) {
            audioRef.current = null;
          }
        };

        audio.onended = () => {
          cleanup();
          resolve(true);
        };
        audio.onerror = () => {
          cleanup();
          resolve(false);
        };

        audio.play().catch(() => {
          cleanup();
          resolve(false);
        });
      });
    },
    []
  );

  const speakMessage = useCallback(
    async (text: string, messageId?: string, overrideLang?: string) => {
      const cleanText = cleanTextForTTS(text);
      if (!cleanText) return;

      unlockAudioContext();
      stopSpeaking();

      const sessionId = sessionIdRef.current;
      const controller = new AbortController();
      abortRef.current = controller;

      const resolvedLang = resolveOutputLanguageCode(
        cleanText,
        overrideLang || languageCode
      );

      setIsSynthesizing(true);
      setIsSpeaking(true);
      setSpeakingMessageId(messageId ?? null);

      // Non-Sarvam languages (e.g., Urdu, Arabic, European) route straight to browser SpeechSynthesis
      if (!isSarvamSupportedLanguage(resolvedLang)) {
        speakWithBrowserFallback(cleanText, resolvedLang, sessionId);
        return;
      }

      const chunks = chunkTextForSpeech(cleanText);

      try {
        // Pipeline chunks: prefetch next chunk while current chunk plays for low latency even on slow networks
        let nextPromise: Promise<Blob | null> = fetchChunkAudioBlob(
          chunks[0],
          resolvedLang,
          controller.signal
        );

        for (let i = 0; i < chunks.length; i++) {
          if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

          const blob = await nextPromise;
          if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

          if (!blob) {
            // Fallback to browser SpeechSynthesis for the remaining text
            const remainingText = chunks.slice(i).join(" ");
            speakWithBrowserFallback(remainingText, resolvedLang, sessionId);
            return;
          }

          setIsSynthesizing(false);

          if (i + 1 < chunks.length) {
            nextPromise = fetchChunkAudioBlob(
              chunks[i + 1],
              resolvedLang,
              controller.signal
            );
          }

          const played = await playAudioBlob(blob, sessionId);
          if (!played) {
            if (sessionIdRef.current === sessionId && !controller.signal.aborted) {
              const remainingText = chunks.slice(i).join(" ");
              speakWithBrowserFallback(remainingText, resolvedLang, sessionId);
            }
            return;
          }
        }

        if (sessionIdRef.current === sessionId) {
          setIsSynthesizing(false);
          setIsSpeaking(false);
          setSpeakingMessageId(null);
        }
      } catch {
        if (sessionIdRef.current === sessionId && !controller.signal.aborted) {
          speakWithBrowserFallback(cleanText, resolvedLang, sessionId);
        }
      }
    },
    [
      fetchChunkAudioBlob,
      languageCode,
      playAudioBlob,
      speakWithBrowserFallback,
      stopSpeaking,
    ]
  );

  return {
    voiceEnabled,
    toggleVoice,
    isSpeaking,
    isSynthesizing,
    speakingMessageId,
    speakMessage,
    stopSpeaking,
  };
}
