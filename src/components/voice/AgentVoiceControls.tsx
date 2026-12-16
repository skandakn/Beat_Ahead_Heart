"use client";

import React from "react";
import { PhoneCall, PhoneOff, Send, Square, Volume2, VolumeX } from "lucide-react";
import { cn } from "@/lib/utils";
import { VOICE_LANGUAGES } from "@/lib/voice/stream-client";
import { VoiceLevelBars } from "@/components/voice/VoiceLevelBars";

export interface AgentVoiceHeaderControlsProps {
  voiceLanguage: string;
  onChangeVoiceLanguage: (code: string) => void;
  isVoiceCallActive: boolean;
  onToggleVoiceCall: () => void;
  voiceEnabled: boolean;
  onToggleVoice: () => void;
  accentActiveClass?: string;
}

export function AgentVoiceHeaderControls({
  voiceLanguage,
  onChangeVoiceLanguage,
  isVoiceCallActive,
  onToggleVoiceCall,
  voiceEnabled,
  onToggleVoice,
  accentActiveClass = "bg-blue-50 text-blue-700 border-blue-200",
}: AgentVoiceHeaderControlsProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        aria-label="Voice input language"
        value={voiceLanguage}
        onChange={(e) => onChangeVoiceLanguage(e.target.value)}
        className="max-w-[140px] rounded-full border border-navy-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-navy-700 outline-none focus:border-navy-400 cursor-pointer"
        title="Voice input & reply language"
      >
        {VOICE_LANGUAGES.map((lang) => (
          <option key={lang.code} value={lang.code}>
            {lang.label}
          </option>
        ))}
      </select>

      <button
        type="button"
        onClick={onToggleVoiceCall}
        title={
          isVoiceCallActive
            ? "End hands-free voice conversation"
            : "Start hands-free voice conversation (auto-listens & speaks replies)"
        }
        className={cn(
          "flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold border transition-colors",
          isVoiceCallActive
            ? "bg-red-600 text-white border-red-600 hover:bg-red-700"
            : "bg-navy-900 text-white border-navy-900 hover:bg-navy-800"
        )}
      >
        {isVoiceCallActive ? (
          <>
            <PhoneOff className="h-3 w-3" />
            End Voice
          </>
        ) : (
          <>
            <PhoneCall className="h-3 w-3" />
            Voice Call
          </>
        )}
      </button>

      <button
        type="button"
        onClick={onToggleVoice}
        title={voiceEnabled ? "Mute Sarvam AI voice replies" : "Enable Sarvam AI voice replies"}
        className={cn(
          "flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border transition-colors",
          voiceEnabled
            ? accentActiveClass
            : "bg-navy-50 text-navy-400 border-navy-200"
        )}
      >
        {voiceEnabled ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
        {voiceEnabled ? "Voice On" : "Voice Off"}
      </button>
    </div>
  );
}

export interface AgentVoiceStatusBannerProps {
  isVoiceCallActive: boolean;
  isListening: boolean;
  isTranscribing: boolean;
  isLoading: boolean;
  isSpeaking: boolean;
  isSynthesizing: boolean;
  micAudioLevel: number;
  micError: string | null;
  onSubmitNow: () => void;
  onStopSpeaking: () => void;
  onEndVoiceCall: () => void;
  onClearMicError: () => void;
}

export function AgentVoiceStatusBanner({
  isVoiceCallActive,
  isListening,
  isTranscribing,
  isLoading,
  isSpeaking,
  isSynthesizing,
  micAudioLevel,
  micError,
  onSubmitNow,
  onStopSpeaking,
  onEndVoiceCall,
  onClearMicError,
}: AgentVoiceStatusBannerProps) {
  const showActiveBar =
    isVoiceCallActive || isListening || isTranscribing || isSpeaking;

  return (
    <>
      {showActiveBar && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-navy-200 bg-navy-950 px-3 py-2 text-xs text-white">
          <div className="flex items-center gap-2 min-w-0">
            {isListening ? (
              <>
                <VoiceLevelBars level={micAudioLevel} active={true} />
                <span className="truncate font-medium text-emerald-300">
                  {micAudioLevel > 0.06
                    ? "Voice detected — auto-sends on pause"
                    : "Listening... speak now"}
                </span>
              </>
            ) : isTranscribing ? (
              <span className="truncate font-medium text-amber-300">
                Transcribing speech with Sarvam AI...
              </span>
            ) : isLoading ? (
              <span className="truncate font-medium text-blue-300">
                Agent is thinking...
              </span>
            ) : isSpeaking ? (
              <span className="truncate font-medium text-emerald-300">
                {isSynthesizing
                  ? "Preparing Sarvam voice..."
                  : "Speaking reply (tap Mic to interrupt)"}
              </span>
            ) : (
              <span className="truncate text-navy-200">
                Hands-free voice mode active
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isListening && (
              <button
                type="button"
                onClick={onSubmitNow}
                className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-500 transition-colors"
              >
                <Send className="h-2.5 w-2.5" />
                Send Now
              </button>
            )}
            {isSpeaking && (
              <button
                type="button"
                onClick={onStopSpeaking}
                className="inline-flex items-center gap-1 rounded-full bg-amber-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-amber-500 transition-colors"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                Stop Audio
              </button>
            )}
            {isVoiceCallActive && (
              <button
                type="button"
                onClick={onEndVoiceCall}
                className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-red-500 transition-colors"
              >
                <PhoneOff className="h-2.5 w-2.5" />
                End Voice
              </button>
            )}
          </div>
        </div>
      )}

      {micError && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg">
          <span>{micError}</span>
          <button
            type="button"
            onClick={onClearMicError}
            className="text-[10px] underline shrink-0 hover:text-amber-900"
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
