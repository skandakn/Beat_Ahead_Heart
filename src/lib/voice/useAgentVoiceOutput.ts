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
  onSpeechEnded?: () => void;
}

const SYNTHESIS_TIMEOUT_MS = 16000;
const MAX_CHUNK_CHARS = 280;
const MAX_CLIENT_CLIP_CACHE = 80;

// In-memory client audio clip cache for instant replay / repeated phrases (inspired by saathi-ai-call-guard)
const clientClipCache = new Map<string, Blob>();

function splitOversizedClause(clause: string, limit: number): string[] {
  if (clause.length <= limit) return [clause];
  const pieces = clause.split(/(?<=[,;:])\s+/);
  const result: string[] = [];
  let buf = "";

  for (const p of pieces) {
    if (p.length > limit) {
      if (buf) {
        result.push(buf);
        buf = "";
      }
      for (let i = 0; i < p.length; i += limit) {
        result.push(p.slice(i, i + limit));
      }
      continue;
    }
    if (buf && buf.length + 1 + p.length > limit) {
      result.push(buf);
      buf = p;
    } else {
      buf = buf ? `${buf} ${p}` : p;
    }
  }
  if (buf) result.push(buf);
  return result;
}

function chunkTextForSpeech(cleanText: string): string[] {
  const chunker = new SentenceChunker();
  const sentences = chunker.push(cleanText);
  const tail = chunker.flush();
  if (tail) sentences.push(tail);

  const normalizedSentences = sentences.flatMap((s) =>
    splitOversizedClause(s, MAX_CHUNK_CHARS)
  );

  const chunks: string[] = [];
  let current = "";
  for (const s of normalizedSentences) {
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
  const { languageCode = "en-IN", defaultEnabled = true, onSpeechEnded } = options;

  const [voiceEnabled, setVoiceEnabled] = useState(defaultEnabled);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef(0);
  const onSpeechEndedRef = useRef(onSpeechEnded);
  onSpeechEndedRef.current = onSpeechEnded;

  const stopSpeaking = useCallback(() => {
    sessionIdRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.onended = null;
        sourceNodeRef.current.stop();
        sourceNodeRef.current.disconnect();
      } catch {}
      sourceNodeRef.current = null;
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
          onSpeechEndedRef.current?.();
        }
        return;
      }

      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.lang = resolvedLang;
        const voices = window.speechSynthesis.getVoices?.() || [];
        const langPrefix = resolvedLang.split("-")[0].toLowerCase();
        const matchedVoice =
          voices.find((v) => v.lang.toLowerCase() === resolvedLang.toLowerCase()) ||
          voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
        if (matchedVoice) {
          utterance.voice = matchedVoice;
        }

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
            onSpeechEndedRef.current?.();
          }
        };
        utterance.onerror = () => {
          if (sessionIdRef.current === sessionId) {
            setIsSynthesizing(false);
            setIsSpeaking(false);
            setSpeakingMessageId(null);
            onSpeechEndedRef.current?.();
          }
        };
        setIsSynthesizing(false);
        window.speechSynthesis.speak(utterance);
      } catch {
        if (sessionIdRef.current === sessionId) {
          setIsSynthesizing(false);
          setIsSpeaking(false);
          setSpeakingMessageId(null);
          onSpeechEndedRef.current?.();
        }
      }
    },
    []
  );

  const fetchChunkAudioBlob = useCallback(
    async (chunkText: string, resolvedLang: string, signal: AbortSignal): Promise<Blob | null> => {
      const cacheKey = `${resolvedLang}|${chunkText}`;
      const cached = clientClipCache.get(cacheKey);
      if (cached) return cached;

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
        if (blob.size === 0) return null;

        if (clientClipCache.size >= MAX_CLIENT_CLIP_CACHE) {
          const oldest = clientClipCache.keys().next().value;
          if (oldest) clientClipCache.delete(oldest);
        }
        clientClipCache.set(cacheKey, blob);
        return blob;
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
    async (blob: Blob, sessionId: number): Promise<boolean> => {
      if (sessionIdRef.current !== sessionId) return false;

      // Primary: shared pre-unlocked AudioContext bypasses mobile PWA gesture expiration
      try {
        const ctx = unlockAudioContext();
        if (ctx && ctx.state !== "closed") {
          if (ctx.state === "suspended") {
            await ctx.resume().catch(() => {});
          }
          const arrayBuf = await blob.arrayBuffer();
          if (sessionIdRef.current !== sessionId) return false;
          const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
          if (sessionIdRef.current !== sessionId) return false;

          return await new Promise<boolean>((resolve) => {
            if (sessionIdRef.current !== sessionId) {
              resolve(false);
              return;
            }
            const source = ctx.createBufferSource();
            source.buffer = decoded;
            source.connect(ctx.destination);
            sourceNodeRef.current = source;
            source.onended = () => {
              if (sourceNodeRef.current === source) {
                sourceNodeRef.current = null;
              }
              resolve(sessionIdRef.current === sessionId);
            };
            source.start(0);
          });
        }
      } catch {
        // Fallback to HTMLAudioElement if Web Audio decode fails
      }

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
          onSpeechEndedRef.current?.();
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
