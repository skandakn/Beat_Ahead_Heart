"use client";

/**
 * Robust Cross-Browser Speech Recorder
 *
 * Uses MediaRecorder + Time-Domain RMS Voice Activity Detection (VAD) + Sarvam AI STT
 * across Chrome, Brave, Edge, Firefox, and Safari for consistent multilingual accuracy.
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
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private animFrameId: number | null = null;

  private isRunning = false;
  private hasSpoken = false;
  private speechFrameCount = 0;
  private manualSubmit = false;
  private silenceTimer: NodeJS.Timeout | null = null;
  private maxDurationTimer: NodeJS.Timeout | null = null;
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

  public async start(): Promise<boolean> {
    this.stop();
    this.isRunning = true;
    this.manualSubmit = false;
    return this.startMediaRecorder();
  }

  private async startMediaRecorder(): Promise<boolean> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError?.("Microphone is not supported in this browser.");
      this.callbacks.onListeningChange?.(false);
      this.isRunning = false;
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (!this.isRunning) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      this.audioStream = stream;
      this.audioChunks = [];
      this.hasSpoken = false;
      this.speechFrameCount = 0;
      this.manualSubmit = false;

      // Audio analysis for Voice Activity Detection (VAD) using Time-Domain RMS
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtxClass) {
        try {
          const ctx = new AudioCtxClass();
          if (ctx.state === "suspended") {
            ctx.resume().catch(() => {});
          }
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);

          this.audioCtx = ctx;
          this.analyser = analyser;
          this.startAudioMeter(analyser);
        } catch {}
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

      // Safety cap: if speaking continuously for 18s, finalize and transcribe chunk
      this.maxDurationTimer = setTimeout(() => {
        if (this.isRunning && this.mediaRecorder && this.mediaRecorder.state === "recording") {
          this.submitRecording();
        }
      }, 18000);

      return true;
    } catch (err: any) {
      console.warn("[SpeechRecorder] getUserMedia error:", err);
      this.isRunning = false;
      if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
        this.callbacks.onError?.("Microphone permission denied. Please allow microphone in your address bar.");
      } else {
        this.callbacks.onError?.("Microphone unavailable: " + (err.message || "Unknown error"));
      }
      this.callbacks.onListeningChange?.(false);
      return false;
    }
  }

  private startAudioMeter(analyser: AnalyserNode) {
    const timeData = new Uint8Array(analyser.fftSize);
    const SPEECH_RMS_THRESHOLD = 0.025; // Sensitive across laptop, headset, and phone mics
    const SILENCE_WAIT_MS = 1300;

    const checkVolume = () => {
      if (!this.isRunning) return;

      if (this.audioCtx && this.audioCtx.state === "suspended") {
        this.audioCtx.resume().catch(() => {});
      }

      analyser.getByteTimeDomainData(timeData);
      let sumSquares = 0;
      for (let i = 0; i < timeData.length; i++) {
        const centered = (timeData[i] - 128) / 128;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / timeData.length);
      const normalized = Math.min(1.0, rms * 5.0);

      this.callbacks.onAudioLevel?.(normalized);

      if (rms > SPEECH_RMS_THRESHOLD) {
        this.speechFrameCount += 1;
        if (this.speechFrameCount >= 2) {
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

    const minSize = this.manualSubmit && !this.hasSpoken ? 400 : 1200;
    const audioBlob = new Blob(this.audioChunks, { type: cleanMimeType });
    this.audioChunks = [];

    if (audioBlob.size < minSize) {
      this.callbacks.onTranscribingChange?.(false);
      if (this.isRunning) {
        this.startMediaRecorder();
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

      const data = await res.json();
      if (!res.ok) {
        this.callbacks.onError?.(data?.error || "Speech recognition error. Please try again.");
      } else if (data.text && data.text.trim().length > 0) {
        console.log("[SpeechRecorder] Sarvam transcribed:", data.text, data.languageCode || "");
        this.callbacks.onTranscript(data.text.trim(), data.languageCode);
      } else if (this.manualSubmit) {
        this.callbacks.onError?.("Could not hear speech clearly. Please speak closer to your mic.");
      }
    } catch (err: any) {
      console.warn("[SpeechRecorder] Transcription error:", err);
      this.callbacks.onError?.("Transcription failed. Check your connection and try again.");
    } finally {
      this.callbacks.onTranscribingChange?.(false);
      if (this.isRunning) {
        setTimeout(() => {
          if (this.isRunning) {
            this.startMediaRecorder();
          }
        }, 250);
      }
    }
  }

  public stop() {
    this.isRunning = false;
    this.hasSpoken = false;
    this.speechFrameCount = 0;
    this.manualSubmit = false;
    this.cleanupTimers();
    this.cleanupMeter();

    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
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
  }

  private cleanupMeter() {
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      try {
        this.audioCtx.close();
      } catch {}
      this.audioCtx = null;
    }
    this.analyser = null;
  }
}
