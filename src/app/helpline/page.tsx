'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  PhoneCall,
  PhoneOff,
  Mic,
  MicOff,
  Volume2,
  AlertTriangle,
  HeartPulse,
  Activity,
  CheckCircle2,
  ShieldAlert,
  Clock,
  Radio,
  Share2,
  Send,
  FileText,
  UserCheck,
  Stethoscope,
  Sparkles,
  X,
} from 'lucide-react';
import Link from 'next/link';

import { filterAcousticEcho } from '@/core/utils/echo-filter';
import { extractCardiacFindings } from '@/core/extraction/deterministic-extractor';
import { cn } from '@/lib/utils';
import {
  unlockAudioContext,
  playVoiceAudio,
  createStreamingAudioQueue,
  type StreamingAudioQueue,
} from '@/lib/voice/audio-player';
import { SpeechRecorder } from '@/lib/voice/speech-recorder';
import { useSimulation } from '@/lib/simulation/SimulationContext';
import { useHardwareSerial } from '@/lib/hardware/HardwareSerialContext';
import {
  streamVoiceTurn,
  buildClinicalTelemetryContext,
  resolveInitialVoiceLanguage,
  persistVoiceLanguage,
  type VoiceTurnLatencyMetrics,
} from '@/lib/voice/stream-client';
import type { ClinicalTelemetryContext } from '@/core/types/providers';
import { VoiceLevelBars } from '@/components/voice/VoiceLevelBars';

const HELPLINE_LANGUAGES = [
  { code: 'auto', label: 'Auto (All Languages)' },
  { code: 'en-IN', label: 'English' },
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
  { code: 'kn-IN', label: 'ಕನ್ನಡ (Kannada)' },
  { code: 'ta-IN', label: 'தமிழ் (Tamil)' },
  { code: 'te-IN', label: 'తెలుగు (Telugu)' },
  { code: 'ml-IN', label: 'മലയാളം (Malayalam)' },
  { code: 'bn-IN', label: 'বাংলা (Bengali)' },
  { code: 'mr-IN', label: 'मराठी (Marathi)' },
  { code: 'gu-IN', label: 'ગુજરાતી (Gujarati)' },
  { code: 'pa-IN', label: 'ਪੰਜਾਬੀ (Punjabi)' },
  { code: 'od-IN', label: 'ଓଡ଼ିଆ (Odia)' },
  { code: 'es-ES', label: 'Español (Spanish)' },
  { code: 'fr-FR', label: 'Français (French)' },
];

export default function HelplinePage() {
  const sim = useSimulation();
  const hw = useHardwareSerial();
  const clinicalContextRef = useRef<ClinicalTelemetryContext | undefined>(undefined);
  useEffect(() => {
    clinicalContextRef.current = buildClinicalTelemetryContext(sim, hw);
  }, [
    sim.currentScore?.score,
    sim.currentScore?.label,
    sim.currentScore?.baseline,
    sim.currentSample?.heartRate,
    sim.currentSample?.hrv,
    sim.currentSample?.spo2,
    sim.baseline?.isi,
    sim.modelProbability,
    sim.modelAlert,
    sim.scenario,
    hw.isConnected,
    hw.heartRate,
    hw.stDeviationMm,
    hw.isiScore,
  ]);

  const [isConnected, setIsConnected] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [callId, setCallId] = useState('');
  const callIdRef = useRef('');
  const [callDuration, setCallDuration] = useState(0);
  const [languageCode, setLanguageCode] = useState('auto');
  const languageCodeRef = useRef('auto');
  useEffect(() => {
    const resolved = resolveInitialVoiceLanguage();
    setLanguageCode(resolved);
    languageCodeRef.current = resolved;
    speechRecorderRef.current?.setLanguageCode(resolved);
  }, []);
  const [transcripts, setTranscripts] = useState<
    { id?: string; speaker: 'patient' | 'assistant' | 'system'; text: string; time: string }[]
  >([]);
  const transcriptsRef = useRef<
    { id?: string; speaker: 'patient' | 'assistant' | 'system'; text: string; time: string }[]
  >([]);
  useEffect(() => {
    transcriptsRef.current = transcripts;
  }, [transcripts]);
  const [extractedData, setExtractedData] = useState<Record<string, any>>({});
  const [inputMessage, setInputMessage] = useState('');
  const [micAudioLevel, setMicAudioLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [turnMetrics, setTurnMetrics] = useState<VoiceTurnLatencyMetrics | null>(null);

  const speechRecorderRef = useRef<SpeechRecorder | null>(null);
  const cancelAudioRef = useRef<(() => void) | null>(null);
  const audioQueueRef = useRef<StreamingAudioQueue | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const sttStartRef = useRef<number>(0);
  const lastSttMsRef = useRef<number | undefined>(undefined);
  const isPlayingRef = useRef(false);
  const lastAudioEndTimeRef = useRef<number>(0);
  const recentAssistantTextsRef = useRef<string[]>([
    'Hello, this is the BeatAhead Cardiac Care Helpline. I am here with you.',
  ]);
  const isConnectedRef = useRef(false);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    isConnectedRef.current = isConnected;
  }, [isConnected]);

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60).toString().padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const stopCurrentAudio = () => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort();
      streamAbortRef.current = null;
    }
    if (audioQueueRef.current) {
      audioQueueRef.current.stopAll();
      audioQueueRef.current = null;
    }
    if (cancelAudioRef.current) {
      cancelAudioRef.current();
      cancelAudioRef.current = null;
    }
    isPlayingRef.current = false;
    setIsSpeaking(false);
  };

  const playAssistantAudio = (
    audioBase64: string | null | undefined,
    text: string,
    langCode?: string
  ) => {
    stopCurrentAudio();
    unlockAudioContext();

    isPlayingRef.current = true;
    setIsSpeaking(true);
    speechRecorderRef.current?.stop();

    const cancel = playVoiceAudio(audioBase64 || '', {
      fallbackText: text,
      languageCode: langCode || (languageCodeRef.current !== 'auto' ? languageCodeRef.current : undefined),
      onStarted: () => {
        isPlayingRef.current = true;
        setIsSpeaking(true);
      },
      onEnded: () => {
        isPlayingRef.current = false;
        setIsSpeaking(false);
        lastAudioEndTimeRef.current = Date.now();
        if (isConnectedRef.current) {
          setTimeout(() => {
            if (isConnectedRef.current && !isPlayingRef.current) {
              speechRecorderRef.current?.start();
            }
          }, 400);
        }
      },
      onError: () => {
        isPlayingRef.current = false;
        setIsSpeaking(false);
        if (isConnectedRef.current) {
          speechRecorderRef.current?.start();
        }
      },
    });

    cancelAudioRef.current = cancel;
  };

  // Start voice session
  const startSession = async (opts?: { startMic?: boolean }) => {
    const shouldStartMic = opts?.startMic !== false;
    try {
      unlockAudioContext();
      stopCurrentAudio();
      const newCallId = `browser_helpline_${Date.now()}`;
      callIdRef.current = newCallId;
      setCallId(newCallId);
      setIsConnected(true);
      isConnectedRef.current = true;

      const DEFAULT_GREETING = "Hello! I'm the BeatAhead 24/7 AI Assistant. Ask me anything or describe any symptoms in any language.";

      setTranscripts([
        {
          id: `greeting_${Date.now()}`,
          speaker: 'assistant',
          text: DEFAULT_GREETING,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);

      setMicError(null);
      if (!speechRecorderRef.current) {
        speechRecorderRef.current = new SpeechRecorder({
          languageCode: languageCodeRef.current,
          onTranscript: (userText, detectedLang) => {
            if (sttStartRef.current > 0) {
              lastSttMsRef.current = Math.round(performance.now() - sttStartRef.current);
              sttStartRef.current = 0;
            }
            handleSendUtterance(userText, callIdRef.current || newCallId, detectedLang);
          },
          onListeningChange: (listening) => {
            setIsListening(listening);
          },
          onTranscribingChange: (transcribing) => {
            setIsTranscribing(transcribing);
            if (transcribing) {
              sttStartRef.current = performance.now();
            } else {
              sttStartRef.current = 0;
            }
          },
          onError: (err) => {
            setMicError(err);
          },
          onAudioLevel: (lvl) => {
            setMicAudioLevel(lvl);
          },
        });
      }
      speechRecorderRef.current.setLanguageCode(languageCodeRef.current);
      if (shouldStartMic) {
        void speechRecorderRef.current.start();
      }

      fetch('/api/voice/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'start',
          callId: newCallId,
          callerId: 'Patient (Emergency Triage)',
        }),
      }).catch(() => {});

      return newCallId;
    } catch (e: any) {
      console.error('Failed to start helpline session:', e);
    }
  };

  const endSession = async () => {
    const activeCallId = callIdRef.current || callId;
    stopCurrentAudio();
    if (speechRecorderRef.current) {
      speechRecorderRef.current.stop();
    }
    setIsConnected(false);
    isConnectedRef.current = false;
    setIsListening(false);
    setIsSpeaking(false);
    if (activeCallId) {
      fetch('/api/voice/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'end', callId: activeCallId }),
      }).catch(() => {});
    }
  };

  const handleSendUtterance = async (
    text: string,
    currentCallId = callIdRef.current || callId,
    detectedLang?: string
  ) => {
    if (!text.trim()) return;
    const clean = text.trim();

    // Check acoustic echo
    const echoCheck = filterAcousticEcho(clean, recentAssistantTextsRef.current);
    if (echoCheck.isFullEcho) {
      console.log('[Helpline Echo Filter] Discarded assistant echo:', clean);
      if (isConnectedRef.current && !isPlayingRef.current) {
        speechRecorderRef.current?.start();
      }
      return;
    }

    const textToSend = echoCheck.isPartialEcho ? echoCheck.cleanedText : clean;
    if (!textToSend || textToSend.length < 1) return;

    // Instant barge-in: pause passive mic + abort active stream + stop queued audio immediately
    speechRecorderRef.current?.stop();
    unlockAudioContext();
    stopCurrentAudio();

    const activeCallId = currentCallId || callIdRef.current || `browser_helpline_${Date.now()}`;
    callIdRef.current = activeCallId;
    const abortController = new AbortController();
    streamAbortRef.current = abortController;
    const sttMsForTurn = lastSttMsRef.current;
    lastSttMsRef.current = undefined;

    const historyPayload = transcriptsRef.current
      .filter((item) => item.speaker === 'patient' || item.speaker === 'assistant')
      .slice(-6)
      .map((item) => ({
        role: item.speaker === 'patient' ? ('user' as const) : ('assistant' as const),
        content: item.text,
      }));

    // 0ms instant client-side deterministic symptom extraction
    const instant = extractCardiacFindings(textToSend, extractedData);
    if (Object.keys(instant).length > 0) {
      setExtractedData((prev) => ({ ...prev, ...instant }));
    }

    setTranscripts((prev) => [
      ...prev,
      {
        id: `patient_${Date.now()}`,
        speaker: 'patient',
        text: textToSend,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);

    setIsThinking(true);
    const activeLang =
      detectedLang || (languageCodeRef.current !== 'auto' ? languageCodeRef.current : undefined);
    const assistantMsgId = `assistant_${Date.now()}`;
    const turnStartedAt = Date.now();

    const queue = createStreamingAudioQueue({
      languageCode: activeLang,
      onPlaybackStart: () => {
        if (abortController.signal.aborted) return;
        isPlayingRef.current = true;
        setIsSpeaking(true);
        speechRecorderRef.current?.stop();
      },
      onAllEnded: () => {
        if (audioQueueRef.current !== queue) return;
        isPlayingRef.current = false;
        setIsSpeaking(false);
        lastAudioEndTimeRef.current = Date.now();
        if (isConnectedRef.current) {
          setTimeout(() => {
            if (isConnectedRef.current && !isPlayingRef.current) {
              speechRecorderRef.current?.start();
            }
          }, 350);
        }
      },
      onError: (err) => {
        console.warn('[Helpline StreamAudio] Chunk playback fallback error:', err);
      },
    });
    audioQueueRef.current = queue;

    try {
      const doneResult = await streamVoiceTurn({
        callId: activeCallId,
        message: textToSend,
        languageCode: activeLang,
        history: historyPayload,
        clinicalContext: clinicalContextRef.current,
        signal: abortController.signal,
        onToken: (_token, accumulated) => {
          if (abortController.signal.aborted) return;
          setIsThinking(false);
          setTranscripts((prev) => {
            const idx = prev.findIndex((m) => m.id === assistantMsgId);
            const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            if (idx === -1) {
              return [...prev, { id: assistantMsgId, speaker: 'assistant', text: accumulated, time: timeStr }];
            }
            const next = [...prev];
            next[idx] = { ...next[idx], text: accumulated };
            return next;
          });
        },
        onAudio: (chunk) => {
          if (abortController.signal.aborted) return;
          queue.enqueueChunk(chunk.audioBase64, chunk.text, chunk.languageCode);
        },
        onDone: (done) => {
          if (abortController.signal.aborted) return;
          setIsThinking(false);
          if (done.responseText) {
            recentAssistantTextsRef.current.push(done.responseText);
            setTranscripts((prev) => {
              const idx = prev.findIndex((m) => m.id === assistantMsgId);
              const entry = {
                id: assistantMsgId,
                speaker: 'assistant' as const,
                text: done.responseText,
                time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              };
              if (idx === -1) return [...prev, entry];
              const next = [...prev];
              next[idx] = entry;
              return next;
            });
          }

          if (done.metrics || sttMsForTurn !== undefined) {
            setTurnMetrics({
              ...(done.metrics || {}),
              sttMs: sttMsForTurn,
              totalMs: done.metrics?.totalMs ?? Date.now() - turnStartedAt,
            });
          }

          if (done.structuredData) {
            setExtractedData(done.structuredData);
          }

          queue.markStreamComplete();
        },
      });

      if (!doneResult && !abortController.signal.aborted) {
        setIsThinking(false);
        queue.markStreamComplete();
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || abortController.signal.aborted) {
        return;
      }
      queue.stopAll();
      setIsThinking(false);
      setMicError(err?.message || 'Error connecting to assistant stream');
      if (isConnectedRef.current && !isPlayingRef.current) {
        speechRecorderRef.current?.start();
      }
    } finally {
      if (streamAbortRef.current === abortController) {
        streamAbortRef.current = null;
      }
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      {/* Header */}
      <div className="mx-auto max-w-6xl mb-8 flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800/80 pb-6">
        <div>
          <div className="flex items-center gap-3 mb-2">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-600/20 border border-red-500/30 text-red-500 shadow-lg shadow-red-950/40">
              <HeartPulse className="h-6 w-6 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl md:text-2xl font-black tracking-tight text-white">
                  BeatAhead 24/7 AI Cardiac Care Helpline
                </h1>
                <span className="rounded-full bg-red-500/10 border border-red-500/30 px-2.5 py-0.5 text-xs font-bold text-red-400">
                  CRITICAL CARE
                </span>
              </div>
              <p className="text-xs md:text-sm text-slate-400">
                Low-Latency Real-Time Multilingual Assistant • Sarvam AI STT & TTS • Gemini LLM
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={languageCode}
            onChange={(e) => {
              const next = e.target.value;
              setLanguageCode(next);
              languageCodeRef.current = next;
              persistVoiceLanguage(next);
              speechRecorderRef.current?.setLanguageCode(next);
            }}
            title="Select language"
            className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 focus:border-red-500 focus:outline-none"
          >
            {HELPLINE_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
          <Link
            href="/calls"
            className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white transition-all shadow-sm"
          >
            <FileText className="h-4 w-4 text-slate-400" /> View Call Records & Logs
          </Link>
          <Link
            href="/dashboard"
            className="flex items-center gap-2 rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 transition-all shadow-sm"
          >
            ← Back to ISI Monitor
          </Link>
        </div>
      </div>

      {/* Main Grid */}
      <div className="mx-auto max-w-6xl grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Cols: Interactive Terminal */}
        <div className="lg:col-span-2 flex flex-col rounded-2xl border border-slate-800 bg-slate-900/60 backdrop-blur-md overflow-hidden shadow-xl h-[560px]">
          {/* Call Controls Bar */}
              {/* Call Controls Bar */}
              <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/90 px-5 py-3">
                <div className="flex items-center gap-3">
                  {isConnected ? (
                    <span className="flex items-center gap-2 rounded-full bg-emerald-500/10 border border-emerald-500/30 px-3 py-1 text-xs font-bold text-emerald-400">
                      <span className="h-2 w-2 rounded-full bg-emerald-400 animate-ping" />
                      LIVE CALL: {formatTime(callDuration)}
                    </span>
                  ) : (
                    <span className="flex items-center gap-2 text-xs font-medium text-slate-400">
                      <Radio className="h-3.5 w-3.5" /> Standby • Ready to connect
                    </span>
                  )}
                </div>

                <div>
                  {!isConnected ? (
                    <button
                      onClick={() => startSession()}
                      className="flex items-center gap-2 rounded-xl bg-red-600 hover:bg-red-500 px-5 py-2 text-xs font-bold text-white shadow-lg shadow-red-600/30 transition-all hover:scale-102"
                    >
                      <PhoneCall className="h-4 w-4" /> Start Voice Call
                    </button>
                  ) : (
                    <button
                      onClick={endSession}
                      className="flex items-center gap-2 rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 px-4 py-1.5 text-xs font-bold text-red-400 transition-all"
                    >
                      <PhoneOff className="h-4 w-4" /> End Call
                    </button>
                  )}
                </div>
              </div>

              {/* Transcript Display */}
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {transcripts.length === 0 && !isConnected && (
                  <div className="flex h-full flex-col items-center justify-center text-center px-4">
                    <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-red-600/10 border border-red-500/20 text-red-500 mb-4">
                      <HeartPulse className="h-8 w-8 animate-pulse" />
                    </div>
                    <h3 className="text-base font-bold text-white">Direct Vocal Cardiac Triage</h3>
                    <p className="mt-1 text-xs text-slate-400 max-w-sm leading-relaxed">
                      Click <strong>Start Voice Call</strong> to speak naturally into your microphone. Our clinical AI will listen to your symptoms, calculate urgency, and deliver immediate first-aid instructions.
                    </p>
                  </div>
                )}

                {transcripts.map((msg, i) => (
                  <div
                    key={i}
                    className={`flex flex-col ${
                      msg.speaker === 'patient' ? 'items-end' : 'items-start'
                    }`}
                  >
                    <span className="text-[10px] text-slate-500 mb-1 px-1">
                      {msg.speaker === 'patient' ? 'You' : 'BeatAhead Triage AI'} • {msg.time}
                    </span>
                    <div
                      className={`max-w-[80%] rounded-2xl px-4 py-3 text-xs leading-relaxed ${
                        msg.speaker === 'patient'
                          ? 'bg-red-600 text-white rounded-tr-none'
                          : 'bg-slate-800/90 border border-slate-700/60 text-slate-100 rounded-tl-none'
                      }`}
                    >
                      {msg.text}
                    </div>
                  </div>
                ))}

                {isThinking && (
                  <div className="flex items-center gap-2 text-xs text-red-400 bg-red-950/30 border border-red-900/40 rounded-xl px-4 py-2.5 w-fit">
                    <Sparkles className="h-3.5 w-3.5 animate-spin" />
                    <span>Analyzing clinical guidelines & executing cardiac tools...</span>
                  </div>
                )}
                <div ref={transcriptEndRef} />
              </div>

              {/* Status Bar */}
              {isConnected && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/60 px-5 py-2.5 text-xs text-slate-400">
                  <div className="flex items-center gap-2">
                    {isSpeaking ? (
                      <span className="flex items-center gap-1.5 text-emerald-400 font-semibold">
                        <Volume2 className="h-4 w-4 animate-bounce" /> Audio Responding (Sarvam AI Streaming)
                      </span>
                    ) : isTranscribing ? (
                      <span className="flex items-center gap-1.5 text-sky-400 font-semibold">
                        <Sparkles className="h-4 w-4 animate-spin" /> Transcribing with Sarvam AI...
                      </span>
                    ) : isListening ? (
                      <span className="flex items-center gap-1.5 text-amber-400 font-semibold">
                        <Mic className="h-4 w-4 animate-pulse text-red-400" />
                        <VoiceLevelBars level={micAudioLevel} />
                        <span>Microphone Active {micAudioLevel > 0.04 ? '(Voice detected)' : '(Speak now)'}</span>
                      </span>
                    ) : isThinking ? (
                      <span className="flex items-center gap-1.5 text-blue-400 font-semibold">
                        <HeartPulse className="h-4 w-4 animate-pulse" /> Streaming response...
                      </span>
                    ) : (
                      <span>Ready • ISI {Math.round(hw.isConnected && hw.isiScore > 0 ? hw.isiScore : sim.currentScore?.score ?? 0)}</span>
                    )}
                  </div>
                  {turnMetrics && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                      {turnMetrics.sttMs !== undefined && <span>STT {turnMetrics.sttMs}ms</span>}
                      {turnMetrics.llmTtftMs !== undefined && <span>TTFT {turnMetrics.llmTtftMs}ms</span>}
                      {turnMetrics.ttsTtfaMs !== undefined && <span>TTFA {turnMetrics.ttsTtfaMs}ms</span>}
                      {turnMetrics.totalMs !== undefined && <span>Total {turnMetrics.totalMs}ms</span>}
                      {turnMetrics.modelUsed && <span className="text-slate-500">({turnMetrics.modelUsed})</span>}
                    </div>
                  )}
                </div>
              )}

              {micError && (
                <div className="bg-amber-950/80 border-t border-amber-600/40 px-4 py-1.5 text-xs text-amber-300 flex items-center justify-between gap-2">
                  <span className="truncate">{micError}</span>
                  <button
                    type="button"
                    onClick={() => setMicError(null)}
                    className="text-amber-400 hover:text-white shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Text Input Fallback */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!inputMessage.trim()) return;
                  const text = inputMessage.trim();
                  setInputMessage('');
                  stopCurrentAudio();
                  if (!isConnectedRef.current) {
                    startSession({ startMic: false }).then((newId) => {
                      if (newId) handleSendUtterance(text, newId);
                    });
                  } else {
                    handleSendUtterance(text);
                  }
                }}
                className="border-t border-slate-800 bg-slate-950 p-3 flex items-center gap-2"
              >
                {/* Direct Microphone Button */}
                <button
                  type="button"
                  onClick={() => {
                    setMicError(null);
                    unlockAudioContext();
                    if (!isConnectedRef.current) {
                      startSession();
                    } else if (isListening) {
                      if (speechRecorderRef.current) {
                        speechRecorderRef.current.submitRecording();
                      }
                      setIsListening(false);
                    } else {
                      stopCurrentAudio();
                      if (speechRecorderRef.current) {
                        speechRecorderRef.current.setLanguageCode(languageCodeRef.current);
                        void speechRecorderRef.current.start();
                      }
                    }
                  }}
                  className={cn(
                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-all shadow-xs border",
                    isListening
                      ? "bg-red-600 text-white border-red-500 animate-pulse ring-2 ring-red-400"
                      : isTranscribing
                      ? "bg-sky-600 text-white border-sky-500 animate-pulse"
                      : isConnected
                      ? "bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700 hover:text-white"
                      : "bg-red-600/20 text-red-400 border-red-500/30 hover:bg-red-600 hover:text-white"
                  )}
                  title={
                    isListening
                      ? "Microphone is listening (click to send now)"
                      : isConnected
                      ? "Click to talk (Microphone)"
                      : "Click to start live voice call"
                  }
                >
                  {isListening ? (
                    <Mic className="h-4 w-4 text-white animate-pulse" />
                  ) : isTranscribing ? (
                    <Sparkles className="h-4 w-4 text-white animate-spin" />
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                </button>
                <input
                  type="text"
                  value={inputMessage}
                  onChange={(e) => setInputMessage(e.target.value)}
                  placeholder={
                    isConnected
                      ? (isListening ? '🎙️ Listening... speak now' : 'Speak into microphone or type symptoms...')
                      : (isListening ? '🎙️ Listening... speak now' : 'Click 🎙️ or type symptoms to start...')
                  }
                  className="flex-1 rounded-xl border border-slate-800 bg-slate-900 px-4 py-2.5 text-xs text-white placeholder-slate-500 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                />
                <button
                  type="submit"
                  disabled={!inputMessage.trim()}
                  className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-600 text-white hover:bg-red-500 disabled:opacity-40 transition-all"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </div>

        {/* Right Col: Extracted Findings & Protocols */}
        <div className="space-y-6">
          {/* Live Extracted Clinical Findings */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 backdrop-blur-md p-5 shadow-xl">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 flex items-center gap-2">
              <Activity className="h-4 w-4 text-red-500" /> Live Extracted Biomarkers
            </h3>

            {Object.keys(extractedData).length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                Spoken symptoms will appear here in real-time as extracted by Gemini.
              </p>
            ) : (
              <div className="space-y-3">
                {extractedData.urgency_level?.value && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                    <span className="text-xs text-slate-400">Urgency Level</span>
                    <span className="rounded-lg bg-red-600/20 border border-red-500/40 px-2.5 py-1 text-xs font-bold text-red-400">
                      {String(extractedData.urgency_level.value).replace(/_/g, ' ')}
                    </span>
                  </div>
                )}
                {extractedData.pain_severity_scale?.value && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                    <span className="text-xs text-slate-400">Pain Severity Scale</span>
                    <span className="text-xs font-bold text-rose-400">
                      {extractedData.pain_severity_scale.value} / 10
                    </span>
                  </div>
                )}
                {extractedData.primary_symptom?.value && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                    <span className="text-xs text-slate-400">Primary Symptom</span>
                    <span className="text-xs font-semibold text-amber-300">
                      {String(extractedData.primary_symptom.value).replace(/_/g, ' ')}
                    </span>
                  </div>
                )}
                {extractedData.symptom_onset_minutes?.value && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                    <span className="text-xs text-slate-400">Onset Duration</span>
                    <span className="text-xs font-semibold text-blue-300">
                      {extractedData.symptom_onset_minutes.value} minutes
                    </span>
                  </div>
                )}
                {extractedData.prior_cardiac_history?.value && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                    <span className="text-xs text-slate-400">Prior History</span>
                    <span className="text-xs font-semibold text-slate-200">
                      {String(extractedData.prior_cardiac_history.value)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* First Aid Protocol Guide */}
          <div className="rounded-2xl border border-red-500/20 bg-gradient-to-br from-red-950/30 to-slate-900/60 backdrop-blur-md p-5 shadow-xl">
            <h3 className="text-xs font-bold uppercase tracking-wider text-red-400 mb-3 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-red-500" /> Immediate Cardiac Protocol
            </h3>
            <ul className="space-y-2.5 text-xs text-slate-300 leading-relaxed">
              <li className="flex items-start gap-2">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-600 text-[10px] font-bold text-white mt-0.5">
                  1
                </span>
                <span>
                  <strong>Rest Upright:</strong> Sit upright with knees bent (Fowler position) to relieve pressure on the left ventricle.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-600 text-[10px] font-bold text-white mt-0.5">
                  2
                </span>
                <span>
                  <strong>Aspirin 325 mg:</strong> Chew one adult 325 mg non-enteric aspirin immediately unless allergic or active bleeding is present.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-600 text-[10px] font-bold text-white mt-0.5">
                  3
                </span>
                <span>
                  <strong>Unlock Door:</strong> Unlock front door so emergency responders can enter without delay.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-600 text-[10px] font-bold text-white mt-0.5">
                  4
                </span>
                <span>
                  <strong>Do NOT Drive:</strong> Never attempt to drive yourself to the emergency department.
                </span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
