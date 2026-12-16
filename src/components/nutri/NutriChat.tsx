"use client";

import { useEffect, useRef, useState } from "react";
import { useNutri } from "@/lib/nutri/NutriContext";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  Send,
  Bot,
  User,
  RefreshCw,
  AlertTriangle,
  MessageSquare,
  Sparkles,
  Mic,
  Volume2,
  Square,
} from "lucide-react";
import { useAgentVoiceChat } from "@/lib/voice/useAgentVoiceChat";
import {
  AgentVoiceHeaderControls,
  AgentVoiceStatusBanner,
} from "@/components/voice/AgentVoiceControls";
import { useI18n } from "@/lib/i18n/I18nProvider";
import type { NutriISIContext } from "@/lib/nutri/types";

// ─── Quick-prompt chips ───────────────────────────────────────────────────────

const QUICK_PROMPTS = [
  {
    label: "Analyze my macros",
    text: "Can you analyze my current Google Fit calorie and macronutrient intake and suggest any heart-healthy adjustments?",
  },
  {
    label: "Healthy snack ideas",
    text: "Can you suggest some healthy snack ideas based on my preferences and calorie intake?",
  },
  { label: "Hydration tips", text: "What are some good hydration tips for my wellness goals?" },
  {
    label: "Boost energy",
    text: "What foods can help support my energy levels throughout the day?",
  },
  {
    label: "Why these recs?",
    text: "Why am I seeing these nutrition recommendations?",
    intent: "explain" as const,
  },
] as const;

// ─── Props ────────────────────────────────────────────────────────────────────

interface NutriChatProps {
  isiContext: NutriISIContext | null;
}

// ─── Sub-component: single message bubble ─────────────────────────────────────

function MessageBubble({
  role,
  content,
}: {
  role: "user" | "assistant";
  content: string;
}) {
  const isUser = role === "user";
  return (
    <div className={cn("flex gap-2.5 items-start", isUser && "flex-row-reverse")}>
      {/* Avatar */}
      <div
        className={cn(
          "shrink-0 flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold",
          isUser ? "bg-navy-900 text-white" : "bg-emerald-100 text-emerald-700"
        )}
      >
        {isUser ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
      </div>

      {/* Bubble */}
      <div
        className={cn(
          "max-w-[82%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap",
          isUser
            ? "bg-navy-900 text-white rounded-tr-sm"
            : "bg-white border border-navy-100 text-navy-900 rounded-tl-sm shadow-sm"
        )}
      >
        {content}
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export function NutriChat({ isiContext }: NutriChatProps) {
  const { language } = useI18n();
  const { messages, isLoading, error, sendMessage, clearMessages, clearError } =
    useNutri();

  const [input, setInput] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  const voiceChat = useAgentVoiceChat({
    uiLocale: language,
    isLoading,
    recentAssistantMessages: messages
      .filter((m) => m.role === "assistant")
      .slice(-4)
      .map((m) => m.content),
    onSubmitSpokenText: (spokenText, effectiveLang, voiceMode) =>
      sendMessage(spokenText, "chat", isiContext ?? undefined, effectiveLang, voiceMode),
  });

  const { handleAssistantReply } = voiceChat;
  const lastHandledIdRef = useRef<string | null>(
    messages[messages.length - 1]?.id ?? "msg_init_nutri"
  );
  useEffect(() => {
    const last = messages[messages.length - 1];
    if (
      last &&
      last.role === "assistant" &&
      last.id !== "msg_init_nutri" &&
      last.id !== lastHandledIdRef.current
    ) {
      lastHandledIdRef.current = last.id;
      handleAssistantReply(last.content, last.id);
    }
  }, [messages, handleAssistantReply]);

  // Auto-scroll to latest message
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  function handleSend(text?: string) {
    const msg = (text ?? input).trim();
    if (!msg || isLoading) return;
    voiceChat.prepareAudio();
    setInput("");
    void sendMessage(
      msg,
      "chat",
      isiContext ?? undefined,
      voiceChat.getEffectiveLanguage(),
      voiceChat.isVoiceCallActive
    );
  }

  function handleQuickPrompt(prompt: (typeof QUICK_PROMPTS)[number]) {
    if (isLoading) return;
    voiceChat.prepareAudio();
    void sendMessage(
      prompt.text,
      "intent" in prompt ? prompt.intent : "chat",
      isiContext ?? undefined,
      voiceChat.getEffectiveLanguage(),
      voiceChat.isVoiceCallActive
    );
  }

  function handleClear() {
    voiceChat.stopSpeaking();
    lastHandledIdRef.current = "msg_init_nutri";
    clearMessages();
  }

  return (
    <Card className="flex flex-col h-full min-h-[520px]">
      <CardHeader className="pb-3 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-600" />
            <CardTitle className="text-sm">24/7 Beat Ahead Assistant</CardTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <AgentVoiceHeaderControls
              voiceLanguage={voiceChat.voiceLanguage}
              onChangeVoiceLanguage={voiceChat.changeVoiceLanguage}
              isVoiceCallActive={voiceChat.isVoiceCallActive}
              onToggleVoiceCall={voiceChat.toggleVoiceCall}
              voiceEnabled={voiceChat.voiceEnabled}
              onToggleVoice={voiceChat.toggleVoice}
              accentActiveClass="bg-emerald-50 text-emerald-700 border-emerald-200"
            />
            {messages.length > 0 && (
              <button
                onClick={handleClear}
                title="Clear conversation"
                className="flex items-center gap-1 text-[11px] text-navy-400 hover:text-navy-600 transition-colors"
              >
                <RefreshCw className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
        </div>
        <p className="text-[11px] text-navy-400">
          Informational only — not medical or dietary advice.
        </p>
      </CardHeader>

      {/* ── Message area ──────────────────────────────────────────────── */}
      <CardContent className="flex flex-1 flex-col gap-3 overflow-hidden p-4 pt-0">
        <div className="flex-1 overflow-y-auto space-y-3 pr-1">
          {/* Empty state */}
          {messages.length === 0 && !isLoading && (
            <div className="flex flex-col items-center justify-center h-full gap-3 py-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50">
                <MessageSquare className="h-5 w-5 text-emerald-600" />
              </div>
              <div>
                <p className="text-sm font-semibold text-navy-900">
                  Ask the Nutri Agent anything
                </p>
                <p className="text-xs text-navy-500 mt-0.5">
                  Powered by Gemini AI — suggestions are informational only.
                </p>
              </div>
              {/* Quick prompts */}
              <div className="flex flex-wrap gap-2 justify-center mt-1">
                {QUICK_PROMPTS.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => handleQuickPrompt(p)}
                    className="rounded-full border border-navy-200 bg-white px-3 py-1 text-xs text-navy-700 hover:bg-navy-50 hover:border-navy-400 transition-colors"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Messages */}
          {messages.map((msg) => (
            <div key={msg.id} className="space-y-1">
              <MessageBubble role={msg.role} content={msg.content} />
              {msg.role === "assistant" && (
                <div className="pl-9">
                  <button
                    type="button"
                    onClick={() =>
                      voiceChat.isSpeaking && voiceChat.speakingMessageId === msg.id
                        ? voiceChat.stopSpeaking()
                        : void voiceChat.speakMessage(
                            msg.content,
                            msg.id,
                            voiceChat.getEffectiveLanguage()
                          )
                    }
                    className="inline-flex items-center gap-1 text-[10px] text-navy-400 hover:text-emerald-600 transition-colors"
                  >
                    {voiceChat.isSpeaking && voiceChat.speakingMessageId === msg.id ? (
                      <>
                        <Square className="h-2.5 w-2.5 fill-current" />{" "}
                        {voiceChat.isSynthesizing ? "Preparing audio..." : "Stop"}
                      </>
                    ) : (
                      <>
                        <Volume2 className="h-2.5 w-2.5" /> Listen
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          ))}

          {/* Typing indicator */}
          {isLoading && (
            <div className="flex gap-2.5 items-start">
              <div className="shrink-0 flex h-7 w-7 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                <Bot className="h-3.5 w-3.5" />
              </div>
              <div className="space-y-1.5 pt-1">
                <Skeleton className="h-3 w-32 rounded-full" />
                <Skeleton className="h-3 w-48 rounded-full" />
                <Skeleton className="h-3 w-24 rounded-full" />
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Error banner */}
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5">
            <AlertTriangle className="h-4 w-4 text-cardiac shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-xs text-red-800">{error}</p>
            </div>
            <button
              onClick={clearError}
              className="text-[10px] text-red-600 hover:text-red-900 underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <AgentVoiceStatusBanner
          isVoiceCallActive={voiceChat.isVoiceCallActive}
          isListening={voiceChat.isListening}
          isTranscribing={voiceChat.isTranscribing}
          isLoading={isLoading}
          isSpeaking={voiceChat.isSpeaking}
          isSynthesizing={voiceChat.isSynthesizing}
          micAudioLevel={voiceChat.micAudioLevel}
          micError={voiceChat.micError}
          onSubmitNow={voiceChat.submitNow}
          onStopSpeaking={voiceChat.stopSpeaking}
          onEndVoiceCall={voiceChat.endVoiceCall}
          onClearMicError={voiceChat.clearMicError}
        />

        {/* ── Input row ───────────────────────────────────────────────── */}
        <div className="flex gap-2 pt-1 shrink-0 items-center">
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={voiceChat.isTranscribing}
            onClick={voiceChat.handleMicClick}
            className={cn(
              "rounded-xl shrink-0 h-10 w-10 transition-all",
              voiceChat.isListening
                ? "bg-red-600 text-white border-red-600 animate-pulse ring-2 ring-red-300 hover:bg-red-700 hover:text-white"
                : voiceChat.isTranscribing
                ? "bg-amber-100 text-amber-800 border-amber-300 animate-pulse"
                : voiceChat.isSpeaking
                ? "bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100"
                : "border-navy-200 text-navy-600 hover:bg-navy-50"
            )}
            title={
              voiceChat.isListening
                ? "Listening... speaks auto-send on pause, or click to send now"
                : voiceChat.isTranscribing
                ? "Transcribing voice with Sarvam AI..."
                : voiceChat.isSpeaking
                ? "Speaking... click to interrupt and speak"
                : "Tap to speak (auto-sends & replies with Sarvam voice)"
            }
          >
            <Mic className={cn("h-4 w-4", voiceChat.isListening && "animate-pulse")} />
          </Button>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={
              voiceChat.isListening
                ? "🎙️ Listening... auto-sends when you pause"
                : voiceChat.isTranscribing
                ? "Transcribing voice with Sarvam AI..."
                : isLoading
                ? "Nutri Agent is thinking…"
                : "Ask or speak about nutrition in any language…"
            }
            disabled={isLoading || voiceChat.isTranscribing}
            className="flex-1 rounded-xl border border-navy-200 bg-white px-4 py-2.5 text-sm text-navy-900 placeholder:text-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-900 disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <Button
            onClick={() => handleSend()}
            disabled={!input.trim() || isLoading}
            size="icon"
            className="rounded-xl shrink-0 h-10 w-10"
            aria-label="Send message"
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>

        {/* Quick prompts — shown after first message too */}
        {messages.length > 0 && !isLoading && (
          <div className="flex flex-wrap gap-1.5 shrink-0">
            {QUICK_PROMPTS.map((p) => (
              <button
                key={p.label}
                onClick={() => handleQuickPrompt(p)}
                className="rounded-full border border-navy-200 bg-white px-2.5 py-0.5 text-[11px] text-navy-600 hover:bg-navy-50 hover:border-navy-400 transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
