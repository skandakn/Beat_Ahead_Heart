"use client";

/**
 * Robust Cross-Browser Audio Player
 * 
 * Solves autoplay restrictions across Chrome, Brave, Safari, Edge and Firefox:
 * 1. Web Audio API with pre-unlocked AudioContext (bypasses transient activation timeouts).
 * 2. HTML5 Audio fallback with Blob URLs.
 * 3. Browser SpeechSynthesis fallback when audio decoding/playback fails.
 */

let sharedAudioCtx: AudioContext | null = null;
let unlockedAudioEl: HTMLAudioElement | null = null;

/**
 * Must be called inside a user gesture (click, tap, keypress).
 * Unlocks both the Web Audio AudioContext and HTML5 Audio element.
 */
export function unlockAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;

  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
      const AudioCtxClass =
        window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtxClass) {
        sharedAudioCtx = new AudioCtxClass();
      }
    }

    if (sharedAudioCtx && sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume().catch(() => {});
    }

    // Warm up an HTMLAudioElement with an inaudible 10ms WAV
    if (!unlockedAudioEl) {
      unlockedAudioEl = new Audio(
        "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAA=="
      );
    }
    unlockedAudioEl.play().catch(() => {});

    // Resume SpeechSynthesis
    if (window.speechSynthesis && window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
  } catch (err) {
    console.warn("[AudioPlayer] unlockAudioContext warning:", err);
  }

  return sharedAudioCtx;
}

/**
 * Converts a Base64 string to an ArrayBuffer
 */
function base64ToArrayBuffer(base64: string): ArrayBuffer {
  // Strip any data URI prefix if present
  const clean = base64.replace(/^data:audio\/[^;]+;base64,/, "");
  const binaryString = atob(clean);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

export interface PlayAudioOptions {
  onEnded?: () => void;
  onError?: (error: any) => void;
  onStarted?: () => void;
  fallbackText?: string;
  languageCode?: string;
}

/**
 * Plays Base64 MP3/WAV audio using Web Audio API first, then HTMLAudioElement,
 * and finally falls back to SpeechSynthesis if playback fails.
 * Returns a cancel/stop function.
 */
export function playVoiceAudio(
  base64Audio: string,
  options: PlayAudioOptions = {}
): () => void {
  if (typeof window === "undefined") return () => {};

  let isCancelled = false;
  let currentSourceNode: AudioBufferSourceNode | null = null;
  let currentAudioEl: HTMLAudioElement | null = null;
  let cancelSpeech: (() => void) | null = null;

  const stopAll = () => {
    isCancelled = true;
    if (currentSourceNode) {
      try {
        currentSourceNode.stop();
        currentSourceNode.disconnect();
      } catch {}
      currentSourceNode = null;
    }
    if (currentAudioEl) {
      try {
        currentAudioEl.pause();
        currentAudioEl.currentTime = 0;
      } catch {}
      currentAudioEl = null;
    }
    if (cancelSpeech) {
      cancelSpeech();
      cancelSpeech = null;
    }
  };

  const handleFallback = () => {
    if (isCancelled) return;
    if (options.fallbackText && typeof window !== "undefined" && window.speechSynthesis) {
      console.log("[AudioPlayer] Falling back to SpeechSynthesis");
      cancelSpeech = speakTextFallback(options.fallbackText, {
        onEnded: options.onEnded,
        onError: options.onError,
        onStarted: options.onStarted,
        languageCode: options.languageCode,
      });
    } else {
      options.onError?.(new Error("Audio playback failed and no fallback text provided"));
    }
  };

  if (!base64Audio || base64Audio.trim().length === 0) {
    handleFallback();
    return stopAll;
  }

  // Attempt 1: Web Audio API (Immune to transient gesture expiry if unlocked)
  try {
    const ctx = unlockAudioContext();
    if (ctx && ctx.state !== "closed") {
      const buffer = base64ToArrayBuffer(base64Audio);

      ctx.decodeAudioData(
        buffer.slice(0),
        (audioBuffer) => {
          if (isCancelled) return;
          try {
            if (ctx.state === "suspended") {
              ctx.resume().catch(() => {});
            }
            const source = ctx.createBufferSource();
            source.buffer = audioBuffer;
            source.connect(ctx.destination);

            source.onended = () => {
              if (!isCancelled) {
                options.onEnded?.();
              }
            };

            currentSourceNode = source;
            source.start(0);
            options.onStarted?.();
          } catch (playErr) {
            console.warn("[AudioPlayer] Web Audio start error:", playErr);
            playWithHtmlAudio();
          }
        },
        (decodeErr) => {
          console.warn("[AudioPlayer] Web Audio decode error:", decodeErr);
          playWithHtmlAudio();
        }
      );
      return stopAll;
    }
  } catch (err) {
    console.warn("[AudioPlayer] Web Audio context error:", err);
  }

  // Attempt 2: HTML5 Audio with Blob URL
  function playWithHtmlAudio() {
    if (isCancelled) return;
    try {
      const buffer = base64ToArrayBuffer(base64Audio);
      const blob = new Blob([buffer], { type: "audio/mpeg" });
      const blobUrl = URL.createObjectURL(blob);
      const audio = new Audio(blobUrl);
      currentAudioEl = audio;

      audio.onended = () => {
        URL.revokeObjectURL(blobUrl);
        if (!isCancelled) {
          options.onEnded?.();
        }
      };

      audio.onerror = (e) => {
        URL.revokeObjectURL(blobUrl);
        console.warn("[AudioPlayer] HTML5 Audio error:", e);
        handleFallback();
      };

      audio
        .play()
        .then(() => {
          if (!isCancelled) {
            options.onStarted?.();
          }
        })
        .catch((playErr) => {
          URL.revokeObjectURL(blobUrl);
          console.warn("[AudioPlayer] HTML5 Audio play() rejected:", playErr);
          handleFallback();
        });
    } catch (blobErr) {
      console.warn("[AudioPlayer] Blob creation error:", blobErr);
      handleFallback();
    }
  }

  playWithHtmlAudio();
  return stopAll;
}

/**
 * Robust SpeechSynthesis utterance speaker
 */
export function speakTextFallback(
  text: string,
  options: PlayAudioOptions = {}
): () => void {
  if (typeof window === "undefined" || !window.speechSynthesis) {
    options.onError?.(new Error("SpeechSynthesis not supported"));
    return () => {};
  }

  let isCancelled = false;

  try {
    window.speechSynthesis.resume();
  } catch {}

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1.0;
  utterance.pitch = 1.0;
  utterance.volume = 1.0;
  const targetLang =
    options.languageCode && options.languageCode !== "auto" && options.languageCode !== "unknown"
      ? options.languageCode
      : "en-IN";
  utterance.lang = targetLang;
  const langPrefix = targetLang.split("-")[0].toLowerCase();

  const voices = window.speechSynthesis.getVoices();
  const preferredVoice =
    voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix)) ||
    voices.find(
      (v) =>
        v.lang.startsWith("en") &&
        (v.name.includes("Google") ||
          v.name.includes("Natural") ||
          v.name.includes("Samantha") ||
          v.name.includes("Female"))
    ) ||
    voices.find((v) => v.lang.startsWith("en"));

  if (preferredVoice) {
    utterance.voice = preferredVoice;
  }

  const watchdogTimeout = setTimeout(() => {
    if (!isCancelled) {
      console.log("[AudioPlayer] SpeechSynthesis watchdog trigger");
      try {
        window.speechSynthesis.cancel();
      } catch {}
      isCancelled = true;
      options.onEnded?.();
    }
  }, Math.min(8000, Math.max(3500, text.length * 70)));

  utterance.onstart = () => {
    if (!isCancelled) {
      options.onStarted?.();
    }
  };

  utterance.onend = () => {
    clearTimeout(watchdogTimeout);
    if (!isCancelled) {
      options.onEnded?.();
    }
  };

  utterance.onerror = (err) => {
    clearTimeout(watchdogTimeout);
    console.warn("[AudioPlayer] SpeechSynthesis utterance error:", err);
    if (!isCancelled) {
      options.onEnded?.(); // Treat error as ended so UI never freezes
    }
  };

  try {
    window.speechSynthesis.speak(utterance);
  } catch (speakErr) {
    console.warn("[AudioPlayer] window.speechSynthesis.speak error:", speakErr);
    options.onError?.(speakErr);
  }

  return () => {
    isCancelled = true;
    clearTimeout(watchdogTimeout);
    try {
      window.speechSynthesis.cancel();
    } catch {}
  };
}

export interface StreamingAudioQueueOptions {
  languageCode?: string;
  onPlaybackStart?: () => void;
  onAllEnded?: () => void;
  onError?: (error: unknown) => void;
}

export interface StreamingAudioQueue {
  enqueueChunk: (audioBase64: string, fallbackText?: string, languageCode?: string) => Promise<void>;
  markStreamComplete: () => void;
  stopAll: () => void;
}

/**
 * Schedules sequential sentence-level PCM/WAV chunks onto a shared Web Audio timeline
 * for gapless low-latency playback, with instant stopAll() barge-in cancellation.
 */
export function createStreamingAudioQueue(
  options: StreamingAudioQueueOptions = {}
): StreamingAudioQueue {
  const audioCtx = unlockAudioContext();
  let cancelled = false;
  let streamCompleted = false;
  let endedNotified = false;
  let startedNotified = false;
  let nextStartTime = audioCtx ? audioCtx.currentTime : 0;
  let pendingEncodeTasks = 0;
  let activePlaybackCount = 0;

  const activeSources = new Set<AudioBufferSourceNode>();
  const activeFallbackCancels = new Set<() => void>();
  let decodeChain: Promise<void> = Promise.resolve();

  const notifyStart = () => {
    if (!startedNotified && !cancelled) {
      startedNotified = true;
      options.onPlaybackStart?.();
    }
  };

  const maybeFinish = () => {
    if (
      !cancelled &&
      !endedNotified &&
      streamCompleted &&
      pendingEncodeTasks === 0 &&
      activePlaybackCount === 0
    ) {
      endedNotified = true;
      options.onAllEnded?.();
    }
  };

  const scheduleFallback = (text: string, lang?: string): Promise<void> => {
    return new Promise<void>((resolve) => {
      if (cancelled || !text.trim()) {
        resolve();
        return;
      }

      activePlaybackCount++;
      let finished = false;
      let cancelFn: () => void = () => {};

      const finalize = () => {
        if (finished) return;
        finished = true;
        activeFallbackCancels.delete(cancelFn);
        activePlaybackCount = Math.max(0, activePlaybackCount - 1);
        maybeFinish();
        resolve();
      };

      cancelFn = speakTextFallback(text, {
        languageCode: lang || options.languageCode,
        onStarted: notifyStart,
        onEnded: finalize,
        onError: () => finalize(),
      });

      if (cancelled) {
        cancelFn();
        finalize();
        return;
      }

      activeFallbackCancels.add(cancelFn);
    });
  };

  const enqueueChunk = (
    audioBase64: string,
    fallbackText?: string,
    languageCode?: string
  ): Promise<void> => {
    if (cancelled) return Promise.resolve();

    pendingEncodeTasks++;
    decodeChain = decodeChain
      .then(async () => {
        if (cancelled) return;

        if (audioBase64 && audioBase64.length >= 16 && audioCtx) {
          try {
            if (audioCtx.state === "suspended") {
              await audioCtx.resume();
            }
            if (cancelled) return;

            const arrayBuffer = base64ToArrayBuffer(audioBase64);
            const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
            if (cancelled) return;

            const source = audioCtx.createBufferSource();
            source.buffer = audioBuffer;
            source.connect(audioCtx.destination);

            const now = audioCtx.currentTime;
            const startAt = Math.max(now + 0.01, nextStartTime);
            nextStartTime = startAt + audioBuffer.duration;

            activeSources.add(source);
            activePlaybackCount++;
            notifyStart();

            source.onended = () => {
              activeSources.delete(source);
              activePlaybackCount = Math.max(0, activePlaybackCount - 1);
              maybeFinish();
            };

            source.start(startAt);
            return;
          } catch (err) {
            console.warn("[StreamingAudioQueue] Web Audio chunk decode failed, falling back:", err);
            options.onError?.(err);
          }
        }

        if (fallbackText && fallbackText.trim().length > 0 && !cancelled) {
          // Wait until any previously scheduled Web Audio finishes before native SpeechSynthesis speaks
          if (audioCtx && nextStartTime > audioCtx.currentTime + 0.05) {
            const waitMs = Math.min(12000, Math.round((nextStartTime - audioCtx.currentTime) * 1000));
            await new Promise<void>((r) => setTimeout(r, waitMs));
          }
          if (!cancelled) {
            await scheduleFallback(fallbackText, languageCode);
          }
        }
      })
      .finally(() => {
        pendingEncodeTasks = Math.max(0, pendingEncodeTasks - 1);
        maybeFinish();
      });

    return decodeChain;
  };

  const markStreamComplete = () => {
    decodeChain.then(() => {
      streamCompleted = true;
      maybeFinish();
    });
  };

  const stopAll = () => {
    cancelled = true;
    for (const source of activeSources) {
      try {
        source.onended = null;
        source.stop(0);
        source.disconnect();
      } catch {}
    }
    activeSources.clear();

    for (const cancelFallback of activeFallbackCancels) {
      try {
        cancelFallback();
      } catch {}
    }
    activeFallbackCancels.clear();

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    activePlaybackCount = 0;
  };

  return { enqueueChunk, markStreamComplete, stopAll };
}
