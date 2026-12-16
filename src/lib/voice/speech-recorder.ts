"use client";

import { unlockAudioContext } from "@/lib/voice/audio-player";

/**
 * Robust Cross-Browser Speech Recorder
 *
 * Uses MediaRecorder + Adaptive Noise-Floor RMS/Peak VAD + Sarvam AI STT
 * across Chrome, Brave, Edge, Firefox, and Safari for reliable multilingual capture.
 */

export interface SpeechRecorderCallbacks {
  onTranscript: (text: string, detectedLanguage?: string) => void;
  onListeningChange?: (isListening: boolean) => void;
  onTranscribingChange?: (isTranscribing: boolean) => void;
  onError?: (error: string) => void;
  onAudioLevel?: (level: number) => void; // 0.0 to 1.0
  languageCode?: string;
}

export class SpeechRecorder {
  private callbacks: SpeechRecorderCallbacks;
  private mediaRecorder: MediaRecorder | null = null;
  private audioStream: MediaStream | null = null;
  private audioChunks: Blob[] = [];
  private ownAudioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private animFrameId: number | null = null;

  private isRunning = false;
  private isStarting = false;
  private hasSpoken = false;
  private speechFrameCount = 0;
  private manualSubmit = false;
  private silenceTimer: NodeJS.Timeout | null = null;
  private maxDurationTimer: NodeJS.Timeout | null = null;
  private fallbackChunkTimer: NodeJS.Timeout | null = null;
  private browserRec: any = null;
  private languageCode: string = "auto";

  constructor(callbacks: SpeechRecorderCallbacks) {
    this.callbacks = callbacks;
    if (callbacks.languageCode) {
      this.languageCode = callbacks.languageCode;
    }
  }

  public setLanguageCode(code: string) {
    this.languageCode = code || "auto";
  }

  public getIsRunning(): boolean {
    return this.isRunning;
  }

  public async start(): Promise<boolean> {
    if (this.isStarting) {
      return false;
    }
    if (this.isRunning && this.mediaRecorder?.state === "recording") {
      return true;
    }
    this.stop();
    this.isRunning = true;
    this.isStarting = true;
    this.manualSubmit = false;
    try {
      return await this.startMediaRecorder();
    } finally {
      this.isStarting = false;
    }
  }

  private async acquireMicrophoneStream(): Promise<MediaStream> {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err: any) {
      // Some virtual/Bluetooth microphones reject optional constraint dicts
      if (err?.name === "OverconstrainedError" || err?.name === "NotFoundError") {
        return navigator.mediaDevices.getUserMedia({ audio: true });
      }
      throw err;
    }
  }

  private async startMediaRecorder(): Promise<boolean> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError?.("Microphone is not supported in this browser.");
      this.callbacks.onListeningChange?.(false);
      this.isRunning = false;
      return false;
    }

    try {
      const stream = await this.acquireMicrophoneStream();

      if (!this.isRunning) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      this.audioStream = stream;
      this.audioChunks = [];
      this.hasSpoken = false;
      this.speechFrameCount = 0;
      this.manualSubmit = false;

      // Reuse shared unlocked AudioContext so Turn 2+ never gets suspended outside user gestures
      let ctx = unlockAudioContext();
      if (!ctx || ctx.state === "closed") {
        const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtxClass) {
          if (!this.ownAudioCtx || this.ownAudioCtx.state === "closed") {
            this.ownAudioCtx = new AudioCtxClass();
          }
          ctx = this.ownAudioCtx;
        }
      }

      if (ctx) {
        try {
          if (ctx.state === "suspended") {
            await ctx.resume().catch(() => {});
          }
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);

          this.sourceNode = source;
          this.analyser = analyser;
          this.startAudioMeter(ctx, analyser);
        } catch (meterErr) {
          console.warn("[SpeechRecorder] Analyser setup warning:", meterErr);
        }
      }

      const rawMimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")
        ? "audio/ogg;codecs=opus"
        : "";

      const recorder = rawMimeType
        ? new MediaRecorder(stream, { mimeType: rawMimeType })
        : new MediaRecorder(stream);
      this.mediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.audioChunks.push(e.data);
        }
      };

      recorder.onstop = async () => {
        this.cleanupTimers();
        this.cleanupMeter();
        if (this.audioStream) {
          this.audioStream.getTracks().forEach((track) => track.stop());
          this.audioStream = null;
        }
        const shouldTranscribe = this.audioChunks.length > 0 && (this.isRunning || this.manualSubmit);
        const cleanMime = (recorder.mimeType || rawMimeType || "audio/webm").split(";")[0];
        if (shouldTranscribe) {
          await this.transcribeAndEmit(cleanMime);
        } else {
          this.audioChunks = [];
        }
      };

      recorder.start(200);
      this.callbacks.onListeningChange?.(true);

      // Safety cap: submit continuous utterances at 14s
      this.maxDurationTimer = setTimeout(() => {
        if (this.isRunning && this.mediaRecorder?.state === "recording") {
          this.submitRecording();
        }
      }, 14000);

      return true;
    } catch (err: any) {
      console.warn("[SpeechRecorder] getUserMedia error:", err);
      this.isRunning = false;
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        this.callbacks.onError?.("Microphone permission denied. Please allow microphone access in your browser bar.");
      } else if (err?.name === "NotFoundError") {
        this.callbacks.onError?.("No microphone detected. Please connect or enable a microphone.");
      } else {
        this.callbacks.onError?.("Microphone unavailable: " + (err?.message || "Unknown error"));
      }
      this.callbacks.onListeningChange?.(false);
      return false;
    }
  }

  private startAudioMeter(ctx: AudioContext, analyser: AnalyserNode) {
    const timeData = new Uint8Array(analyser.fftSize);
    const SILENCE_WAIT_MS = 1150;

    let frameIdx = 0;
    let noiseFloor = 0.004;
    let nonZeroSignalSeen = false;
    const meterStartedAt = Date.now();

    // Failsafe if browser privacy shields zero AnalyserNode samples while MediaRecorder records bytes
    this.fallbackChunkTimer = setTimeout(() => {
      if (
        !nonZeroSignalSeen &&
        !this.hasSpoken &&
        this.isRunning &&
        this.mediaRecorder?.state === "recording"
      ) {
        const totalBytes = this.audioChunks.reduce((acc, c) => acc + c.size, 0);
        if (totalBytes > 4000 && Date.now() - meterStartedAt >= 4500) {
          this.submitRecording();
        }
      }
    }, 5500);

    const checkVolume = () => {
      if (!this.isRunning) return;

      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }

      analyser.getByteTimeDomainData(timeData);
      let sumSquares = 0;
      let peak = 0;
      for (let i = 0; i < timeData.length; i++) {
        const centered = (timeData[i] - 128) / 128;
        const abs = Math.abs(centered);
        if (abs > peak) peak = abs;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / timeData.length);
      if (rms > 0.0005 || peak > 0.002) {
        nonZeroSignalSeen = true;
      }

      frameIdx++;
      // Adapt ambient noise floor during non-speech frames so both quiet mics and noisy rooms trigger reliably
      const dynamicRmsThreshold = Math.max(0.0085, noiseFloor * 2.25);
      const dynamicPeakThreshold = Math.max(0.038, noiseFloor * 5.0);
      const isSpeechFrame = rms > dynamicRmsThreshold || peak > dynamicPeakThreshold;

      if (!isSpeechFrame) {
        const alpha = frameIdx <= 12 ? 0.25 : rms < noiseFloor ? 0.08 : 0.015;
        noiseFloor = Math.min(0.045, Math.max(0.002, noiseFloor * (1 - alpha) + rms * alpha));
      }

      const normalized = Math.min(1.0, Math.max(rms * 10.0, peak * 2.5));
      this.callbacks.onAudioLevel?.(normalized);

      if (isSpeechFrame) {
        this.speechFrameCount += 1;
        if (this.speechFrameCount >= 3) {
          this.hasSpoken = true;
        }
        if (this.silenceTimer) {
          clearTimeout(this.silenceTimer);
          this.silenceTimer = null;
        }
      } else if (this.hasSpoken) {
        if (!this.silenceTimer) {
          this.silenceTimer = setTimeout(() => {
            if (this.isRunning && this.mediaRecorder?.state === "recording") {
              this.submitRecording();
            }
          }, SILENCE_WAIT_MS);
        }
      }

      this.animFrameId = requestAnimationFrame(checkVolume);
    };

    this.animFrameId = requestAnimationFrame(checkVolume);
  }

  /**
   * Manually or automatically finishes recording and triggers Sarvam AI STT
   */
  public submitRecording() {
    this.cleanupTimers();
    this.manualSubmit = true;
    this.callbacks.onListeningChange?.(false);

    if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
      try {
        this.mediaRecorder.requestData();
      } catch {}
      try {
        this.mediaRecorder.stop();
      } catch {}
    }
  }

  private async transcribeAndEmit(cleanMimeType: string) {
    if (this.audioChunks.length === 0) return;

    const wasManualSubmit = this.manualSubmit;
    const minSize = wasManualSubmit ? 250 : 600;
    const audioBlob = new Blob(this.audioChunks, { type: cleanMimeType });
    this.audioChunks = [];

    if (audioBlob.size < minSize) {
      this.callbacks.onTranscribingChange?.(false);
      if (this.isRunning) {
        setTimeout(() => {
          if (this.isRunning) {
            this.startMediaRecorder();
          }
        }, 150);
      }
      return;
    }

    this.callbacks.onTranscribingChange?.(true);

    const ext = cleanMimeType.includes("mp4")
      ? "mp4"
      : cleanMimeType.includes("ogg")
      ? "ogg"
      : cleanMimeType.includes("wav")
      ? "wav"
      : "webm";

    let didEmitTranscript = false;

    try {
      const formData = new FormData();
      formData.append("file", audioBlob, `utterance.${ext}`);
      if (this.languageCode) {
        formData.append("languageCode", this.languageCode);
      }

      const res = await fetch("/api/voice/transcribe", {
        method: "POST",
        body: formData,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const rawErr = String(data?.error || "");
        if (/groq|quota|402|insufficient/i.test(rawErr)) {
          const startedBrowser = this.startBrowserSpeechFallback();
          if (!startedBrowser) {
            this.callbacks.onError?.("Voice service temporarily unavailable. Please select your language or type your message.");
          }
          return;
        }
        this.callbacks.onError?.(rawErr || "Speech recognition error. Please try again.");
      } else if (data.text && data.text.trim().length > 0) {
        console.log(`[SpeechRecorder] ${data.provider || "STT"} transcribed:`, data.text, data.languageCode || "");
        didEmitTranscript = true;
        // Pause passive mic capture while AI processes/speaks; caller re-enables on audio end (or user taps for barge-in)
        this.isRunning = false;
        this.callbacks.onTranscript(data.text.trim(), data.languageCode);
      } else if (data.useBrowserFallback) {
        const startedBrowser = this.startBrowserSpeechFallback();
        if (!startedBrowser && wasManualSubmit) {
          this.callbacks.onError?.("Speech service limit reached. Please type your message or use Chrome on-device voice.");
        }
        return;
      } else if (wasManualSubmit) {
        this.callbacks.onError?.("Could not hear speech clearly. Please speak closer to your mic.");
      }
    } catch (err: any) {
      console.warn("[SpeechRecorder] Transcription error:", err);
      const startedBrowser = this.startBrowserSpeechFallback();
      if (!startedBrowser) {
        this.callbacks.onError?.("Transcription failed. Check your connection and try again.");
      }
    } finally {
      this.callbacks.onTranscribingChange?.(false);
      // Only auto-restart listening when no transcript was emitted (e.g. silent/empty chunk),
      // so the mic doesn't race with the AI's thinking/playback phase.
      if (!didEmitTranscript && this.isRunning && !this.browserRec) {
        setTimeout(() => {
          if (this.isRunning && !this.browserRec) {
            this.startMediaRecorder();
          }
        }, 200);
      }
    }
  }

  private startBrowserSpeechFallback(): boolean {
    if (typeof window === "undefined") return false;
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return false;

    try {
      const rec = new SpeechRec();
      const targetLang =
        this.languageCode && this.languageCode !== "auto" && this.languageCode !== "unknown"
          ? this.languageCode
          : navigator.language || "en-IN";
      rec.lang = targetLang;
      rec.continuous = false;
      rec.interimResults = false;
      this.browserRec = rec;
      this.callbacks.onListeningChange?.(true);

      let emitted = false;
      rec.onresult = (event: any) => {
        const transcript = event?.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) {
          emitted = true;
          this.isRunning = false;
          this.browserRec = null;
          this.callbacks.onListeningChange?.(false);
          this.callbacks.onTranscript(transcript, targetLang);
        }
      };
      rec.onerror = (ev: any) => {
        this.browserRec = null;
        this.callbacks.onListeningChange?.(false);
        if (ev?.error === "not-allowed" || ev?.error === "service-not-allowed") {
          this.callbacks.onError?.("Microphone permission denied. Please allow microphone access.");
        }
      };
      rec.onend = () => {
        this.browserRec = null;
        this.callbacks.onListeningChange?.(false);
        if (!emitted && this.isRunning) {
          this.startMediaRecorder();
        }
      };
      rec.start();
      return true;
    } catch {
      this.browserRec = null;
      return false;
    }
  }

  public stop() {
    this.isRunning = false;
    this.hasSpoken = false;
    this.speechFrameCount = 0;
    this.manualSubmit = false;
    this.cleanupTimers();
    this.cleanupMeter();

    if (this.browserRec) {
      try {
        this.browserRec.abort();
      } catch {}
      this.browserRec = null;
    }

    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.onstop = null;
        this.mediaRecorder.stop();
      } catch {}
      this.mediaRecorder = null;
    }

    if (this.audioStream) {
      this.audioStream.getTracks().forEach((track) => track.stop());
      this.audioStream = null;
    }

    this.audioChunks = [];
    this.callbacks.onListeningChange?.(false);
    this.callbacks.onTranscribingChange?.(false);
    this.callbacks.onAudioLevel?.(0);
  }

  private cleanupTimers() {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    if (this.maxDurationTimer) {
      clearTimeout(this.maxDurationTimer);
      this.maxDurationTimer = null;
    }
    if (this.fallbackChunkTimer) {
      clearTimeout(this.fallbackChunkTimer);
      this.fallbackChunkTimer = null;
    }
  }

  private cleanupMeter() {
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {}
      this.analyser = null;
    }
  }
}
