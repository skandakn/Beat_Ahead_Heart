import { extractCardiacFindings } from '../extraction/deterministic-extractor';
import { VoiceAgentConfig } from '../types/config';
import { CallSession, CallSummary, CallMode } from '../types/session';
import { TranscriptItem } from '../types/transcript';
import { ExtractedDataState, ExtractionSchema } from '../types/schema';
import { ToolDefinition } from '../types/tools';
import {
  SpeechToTextProvider,
  LLMProvider,
  TextToSpeechProvider,
  TelephonyProvider,
  CallStorageProvider,
  NotificationProvider,
  TelegramNotificationPayload,
  ClinicalTelemetryContext,
} from '../types/providers';

import { GroqWhisperProvider } from '../providers/stt/groq-whisper-provider';
import { SarvamSTTProvider } from '../providers/stt/sarvam-stt-provider';
import { GeminiSTTProvider } from '../providers/stt/gemini-stt-provider';
import { GeminiProvider } from '../providers/llm/gemini-provider';
import { ElevenLabsProvider } from '../providers/tts/elevenlabs-provider';
import { SarvamTTSProvider } from '../providers/tts/sarvam-tts-provider';
import { ExotelProvider } from '../providers/telephony/exotel-provider';
import { LocalStorageProvider } from '../providers/storage/local-storage';
import { TelegramProvider } from '../providers/notification/telegram-provider';

import { ToolRegistry } from '../tools/tool-registry';
import { EscalationManager, EscalationResult } from '../escalation/escalation-manager';
import { ParallelExtractor } from '../extraction/parallel-extractor';
import { ReconciliationEngine } from '../extraction/reconciliation-engine';
import { SummaryGenerator } from '../summary/summary-generator';
import { ConversationManager } from '../conversation/conversation-manager';
import { SessionManager } from './session-manager';
import { detectLanguageCodeFromText, resolveOutputLanguageCode } from '../utils/language-detect';
import { SentenceChunker } from '../utils/sentence-chunker';

export interface VoiceTurnMetrics {
  llmTtftMs?: number;
  llmTotalMs: number;
  ttsTtfaMs?: number;
  totalMs: number;
  modelUsed?: string;
}

export interface CallerTurnOutput {
  responseText: string;
  audioBuffer?: Buffer;
  detectedLanguage?: string;
  liveStructuredData: ExtractedDataState;
  escalation?: EscalationResult;
  toolExecutions: any[];
  metrics?: VoiceTurnMetrics;
}

export class VoiceAgent {
  public readonly config: VoiceAgentConfig;
  public readonly sttProvider: SpeechToTextProvider;
  public readonly llmProvider: LLMProvider;
  public readonly ttsProvider: TextToSpeechProvider;
  public readonly telephonyProvider: TelephonyProvider;
  public readonly storageProvider: CallStorageProvider;
  public readonly notificationProvider: NotificationProvider;

  public readonly toolRegistry: ToolRegistry;
  public readonly escalationManager: EscalationManager;
  public readonly sessionManager: SessionManager;
  public readonly reconciliationEngine: ReconciliationEngine;
  public readonly summaryGenerator: SummaryGenerator;

  // Active per-call parallel extractors and conversation managers
  public readonly activeExtractors: Map<string, ParallelExtractor> = new Map();
  public readonly activeConversations: Map<string, ConversationManager> = new Map();

  constructor(config: VoiceAgentConfig) {
    this.config = config;

    // Initialize or inject providers (Sarvam -> Gemini -> Groq fallback without requiring GROQ_API_KEY)
    this.sttProvider =
      config.providers?.stt ||
      (process.env.SARVAM_API_KEY
        ? new SarvamSTTProvider()
        : process.env.GEMINI_API_KEY
        ? new GeminiSTTProvider()
        : new GroqWhisperProvider());
    this.llmProvider = config.providers?.llm || new GeminiProvider();
    this.ttsProvider =
      config.providers?.tts ||
      (process.env.SARVAM_API_KEY ? new SarvamTTSProvider() : new ElevenLabsProvider());
    this.telephonyProvider = config.providers?.telephony || new ExotelProvider();
    this.storageProvider = config.providers?.storage || new LocalStorageProvider();
    this.notificationProvider = config.providers?.notification || new TelegramProvider();

    // Core managers
    this.toolRegistry = new ToolRegistry(config.tools || []);
    this.escalationManager = new EscalationManager(
      config.escalationRules || [],
      this.telephonyProvider,
      this.notificationProvider
    );
    this.sessionManager = new SessionManager(this.storageProvider, config.extractionSchema);
    this.reconciliationEngine = new ReconciliationEngine(config.extractionSchema, this.llmProvider);
    this.summaryGenerator = new SummaryGenerator(this.llmProvider);
  }

  /**
   * Registers an additional tool dynamically.
   */
  public registerTool(tool: ToolDefinition): void {
    this.toolRegistry.registerTool(tool);
  }

  /**
   * Retrieves an active in-memory session if available.
   */
  public getActiveSession(callId: string): CallSession | undefined {
    return this.sessionManager.getSession(callId);
  }

  /**
   * Starts a new call session and initializes conversation + parallel extraction.
   */
  public async startSession(options: {
    callId: string;
    callerId: string;
    mode: CallMode;
    applicationUserId?: string;
    metadata?: Record<string, any>;
  }): Promise<{ session: CallSession; greetingText: string; greetingAudio?: Buffer }> {
    const session = this.sessionManager.createSession({
      callId: options.callId,
      callerId: options.callerId,
      mode: options.mode,
      applicationUserId: options.applicationUserId,
      language: this.config.language || 'en',
      metadata: options.metadata,
    });

    this.sessionManager.updateStatus(session.callId, 'active');

    // Create Conversation Manager for this session
    const conversation = new ConversationManager({
      llmProvider: this.llmProvider,
      toolRegistry: this.toolRegistry,
      systemPrompt: this.config.systemPrompt,
      businessContext: this.config.businessContext,
      greeting: this.config.greeting,
      language: this.config.language || 'en',
    });

    const { greeting, initialItem } = conversation.initialize();
    this.sessionManager.addTranscriptItem(session.callId, initialItem);
    this.activeConversations.set(session.callId, conversation);

    // Create Parallel Extractor for this session
    const extractor = new ParallelExtractor(
      this.config.extractionSchema,
      this.llmProvider,
      session.structuredData
    );

    extractor.onUpdate((state) => {
      this.sessionManager.updateStructuredData(session.callId, state);
    });

    this.activeExtractors.set(session.callId, extractor);

    // Pre-synthesize greeting audio only for telephony mode where provider handles streaming
    let greetingAudio: Buffer | undefined;
    if (options.mode === 'phone') {
      try {
        greetingAudio = await this.ttsProvider.synthesizeSpeech(greeting, {
          voiceId: this.config.voiceId,
          model: this.config.ttsModel,
          format: { container: 'mulaw', sampleRate: 8000 },
          latencyOptimized: true,
        });
      } catch (e: any) {
        if (process.env.DEBUG_LOGGING === 'true') {
          console.warn('[VoiceAgent] Could not synthesize greeting audio for phone:', e.message);
        }
      }
    }

    return {
      session,
      greetingText: greeting,
      greetingAudio,
    };
  }

  private async prepareTurnContext(
    callId: string,
    callerText: string,
    languageCode?: string,
    history?: Array<{ role: 'user' | 'assistant'; content: string }>
  ) {
    const session = this.sessionManager.getSession(callId);
    if (!session) {
      throw new Error(`Session ${callId} not found.`);
    }

    const trimmedText = callerText.trim();

    this.sessionManager.addTranscriptItem(callId, {
      id: `item_${Date.now()}_caller`,
      speaker: 'caller',
      text: trimmedText,
      timestamp: Date.now(),
      final: true,
    });

    let escalationResult: EscalationResult | undefined;
    const matchedRule = this.escalationManager.evaluateUtterance(trimmedText);
    if (matchedRule) {
      escalationResult = await this.escalationManager.escalateCall({
        callId,
        reason: `Matched phrase: "${matchedRule.triggerPhraseOrIntent}"`,
        session,
        rule: matchedRule,
      });
    }

    const instantFindings = extractCardiacFindings(trimmedText, session.structuredData);
    if (Object.keys(instantFindings).length > 0) {
      this.sessionManager.updateStructuredData(callId, instantFindings as any);
      const activeExt = this.activeExtractors.get(callId);
      if (activeExt) {
        const extState = activeExt.getCurrentState();
        for (const [k, v] of Object.entries(instantFindings)) {
          extState[k] = v as any;
        }
      }
    }

    let extractor = this.activeExtractors.get(callId);
    if (!extractor) {
      extractor = new ParallelExtractor(
        this.config.extractionSchema,
        this.llmProvider,
        session.structuredData
      );
      this.activeExtractors.set(callId, extractor);
    }
    extractor.enqueueUtterance(trimmedText);

    const inferredInputLang =
      languageCode && languageCode !== 'auto' && languageCode !== 'unknown'
        ? languageCode
        : detectLanguageCodeFromText(trimmedText);

    let conversation = this.activeConversations.get(callId);
    if (!conversation) {
      conversation = new ConversationManager({
        llmProvider: this.llmProvider,
        toolRegistry: this.toolRegistry,
        systemPrompt: this.config.systemPrompt,
        businessContext: this.config.businessContext,
        greeting: this.config.greeting,
        language: inferredInputLang || 'auto',
      });
      conversation.initialize();
      if (history && history.length > 0) {
        conversation.seedHistory(history);
      }
      this.activeConversations.set(callId, conversation);
    } else if (inferredInputLang) {
      conversation.setLanguage(inferredInputLang);
    } else {
      conversation.setLanguage('auto');
    }

    return { session, trimmedText, escalationResult, instantFindings, extractor, inferredInputLang, conversation };
  }

  /**
   * Processes caller's transcribed utterance (non-streaming).
   */
  public async handleCallerUtterance(
    callId: string,
    callerText: string,
    languageCode?: string,
    history?: Array<{ role: 'user' | 'assistant'; content: string }>,
    clinicalContext?: ClinicalTelemetryContext
  ): Promise<CallerTurnOutput> {
    const turnStart = Date.now();
    const {
      session,
      trimmedText,
      escalationResult,
      instantFindings,
      extractor,
      inferredInputLang,
      conversation,
    } = await this.prepareTurnContext(callId, callerText, languageCode, history);

    const conversationResult = await conversation.processCallerUtteranceStream(
      trimmedText,
      session,
      () => {},
      clinicalContext
    );
    const { responseText, toolExecutions, llmTtftMs, llmTotalMs, modelUsed } = conversationResult;
    const resolvedLanguage = resolveOutputLanguageCode(responseText, inferredInputLang);

    this.sessionManager.addTranscriptItem(callId, {
      id: `item_${Date.now()}_assistant`,
      speaker: 'assistant',
      text: responseText,
      timestamp: Date.now(),
      final: true,
    });

    let audioBuffer: Buffer | undefined;
    let ttsTtfaMs: number | undefined;
    const ttsStart = Date.now();
    try {
      const ttsPromise = this.ttsProvider.synthesizeSpeech(responseText, {
        voiceId: this.config.voiceId,
        model: this.config.ttsModel,
        format: session.mode === 'phone' ? { container: 'mulaw', sampleRate: 8000 } : { container: 'mp3', sampleRate: 44100 },
        latencyOptimized: true,
        languageCode: resolvedLanguage,
      });

      audioBuffer = await Promise.race([
        ttsPromise,
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 7500)),
      ]);
      if (audioBuffer && audioBuffer.length > 0) {
        ttsTtfaMs = Date.now() - ttsStart;
      }
    } catch (e: any) {
      if (process.env.DEBUG_LOGGING === 'true') {
        console.warn('[VoiceAgent] TTS synthesis error or timeout:', e.message);
      }
    }

    const liveStructuredData = {
      ...(session.structuredData || {}),
      ...(extractor ? extractor.getCurrentState() : {}),
      ...instantFindings,
    };

    return {
      responseText,
      audioBuffer,
      detectedLanguage: resolvedLanguage,
      liveStructuredData,
      escalation: escalationResult,
      toolExecutions,
      metrics: {
        llmTtftMs,
        llmTotalMs,
        ttsTtfaMs,
        totalMs: Date.now() - turnStart,
        modelUsed,
      },
    };
  }

  /**
   * Streaming voice pipeline: streams LLM tokens and synthesizes sentence-by-sentence TTS concurrently.
   */
  public async handleCallerUtteranceStream(
    callId: string,
    callerText: string,
    options: {
      languageCode?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      clinicalContext?: ClinicalTelemetryContext;
      onToken?: (token: string) => void;
      onSentenceAudio?: (chunk: {
        index: number;
        text: string;
        audioBase64: string;
        languageCode: string;
        ttsMs: number;
      }) => void;
    }
  ): Promise<CallerTurnOutput> {
    const turnStart = Date.now();
    const {
      session,
      trimmedText,
      escalationResult,
      instantFindings,
      extractor,
      inferredInputLang,
      conversation,
    } = await this.prepareTurnContext(callId, callerText, options.languageCode, options.history);

    const chunker = new SentenceChunker();
    let sentenceIndex = 0;
    let ttsTtfaMs: number | undefined;
    let ttsChain: Promise<void> = Promise.resolve();

    const enqueueSentenceTTS = (sentence: string, idx: number) => {
      const sentenceLang = resolveOutputLanguageCode(sentence, inferredInputLang);
      const tSynthStart = Date.now();
      const synthPromise = this.ttsProvider
        .synthesizeSpeech(sentence, {
          voiceId: this.config.voiceId,
          model: this.config.ttsModel,
          format: { container: 'mp3', sampleRate: 44100 },
          latencyOptimized: true,
          languageCode: sentenceLang,
        })
        .catch(() => Buffer.alloc(0));

      // Preserve strict playback order while synthesizing concurrently
      ttsChain = ttsChain.then(async () => {
        const audioBuf = await Promise.race([
          synthPromise,
          new Promise<Buffer>((resolve) => setTimeout(() => resolve(Buffer.alloc(0)), 7000)),
        ]);
        const ttsMs = Date.now() - tSynthStart;
        if (ttsTtfaMs === undefined && audioBuf.length > 0) {
          ttsTtfaMs = Date.now() - turnStart;
        }
        options.onSentenceAudio?.({
          index: idx,
          text: sentence,
          audioBase64: audioBuf.length > 0 ? audioBuf.toString('base64') : '',
          languageCode: sentenceLang,
          ttsMs,
        });
      });
    };

    const conversationResult = await conversation.processCallerUtteranceStream(
      trimmedText,
      session,
      (token) => {
        options.onToken?.(token);
        const completed = chunker.push(token);
        for (const sentence of completed) {
          enqueueSentenceTTS(sentence, sentenceIndex++);
        }
      },
      options.clinicalContext
    );

    const leftover = chunker.flush();
    if (leftover) {
      enqueueSentenceTTS(leftover, sentenceIndex++);
    }

    await ttsChain;

    const { responseText, toolExecutions, llmTtftMs, llmTotalMs, modelUsed } = conversationResult;
    const resolvedLanguage = resolveOutputLanguageCode(responseText, inferredInputLang);

    this.sessionManager.addTranscriptItem(callId, {
      id: `item_${Date.now()}_assistant`,
      speaker: 'assistant',
      text: responseText,
      timestamp: Date.now(),
      final: true,
    });

    const liveStructuredData = {
      ...(session.structuredData || {}),
      ...(extractor ? extractor.getCurrentState() : {}),
      ...instantFindings,
    };

    return {
      responseText,
      detectedLanguage: resolvedLanguage,
      liveStructuredData,
      escalation: escalationResult,
      toolExecutions,
      metrics: {
        llmTtftMs,
        llmTotalMs,
        ttsTtfaMs,
        totalMs: Date.now() - turnStart,
        modelUsed,
      },
    };
  }

  /**
   * Completes a call:
   * 1. Flushes parallel extraction queue.
   * 2. Runs final reconciliation pass with schema validation.
   * 3. Generates post-call summary.
   * 4. Persists call session to storage.
   * 5. Optionally dispatches Telegram notification.
   */
  public async endCall(callId: string, status: 'completed' | 'cancelled' | 'failed' = 'completed'): Promise<CallSession> {
    const session = this.sessionManager.getSession(callId);
    if (!session) {
      const stored = await this.storageProvider.getCall(callId);
      if (stored) return stored;
      throw new Error(`Session ${callId} not found.`);
    }

    // 1. Flush parallel extractor
    const extractor = this.activeExtractors.get(callId);
    let currentLiveState = session.structuredData;
    if (extractor) {
      currentLiveState = await extractor.flush();
      this.activeExtractors.delete(callId);
    }
    this.activeConversations.delete(callId);

    // 2. Final reconciliation pass
    const reconciliation = await this.reconciliationEngine.reconcile(
      session.transcript,
      currentLiveState
    );
    session.structuredData = reconciliation.data;

    // 3. Post-call summary generation
    const summary = await this.summaryGenerator.generateSummary(
      session.transcript,
      session.structuredData
    );
    session.summary = summary;

    // 4. Finalize and persist session
    const finalized = await this.sessionManager.finalizeSession(callId, status);

    // 5. Optional Telegram Notification
    if (this.config.telegramNotification?.enabled && this.notificationProvider) {
      try {
        await this.notificationProvider.sendMessage({
          chatId: this.config.telegramNotification.chatId,
          callSession: finalized || session,
          title: `Call Completed: ${session.callerId}`,
          message: summary.rawSummaryText,
          structuredData: summary.extractedStructuredData,
        });
      } catch (err: any) {
        console.error('[VoiceAgent] Failed to send Telegram alert:', err.message);
      }
    }

    return finalized || session;
  }

  // --- Convenience Query Methods ---

  public async getCall(callId: string): Promise<CallSession | null> {
    const active = this.sessionManager.getSession(callId);
    if (active) return active;
    return this.storageProvider.getCall(callId);
  }

  public async getStructuredData(callId: string): Promise<ExtractedDataState | null> {
    const call = await this.getCall(callId);
    return call ? call.structuredData : null;
  }

  public async getTranscript(callId: string): Promise<TranscriptItem[] | null> {
    const call = await this.getCall(callId);
    return call ? call.transcript : null;
  }

  public async getSummary(callId: string): Promise<CallSummary | null> {
    const call = await this.getCall(callId);
    return call?.summary || null;
  }

  public async listCalls(filter?: any): Promise<{ calls: CallSession[]; total: number }> {
    return this.storageProvider.listCalls(filter);
  }

  public async sendTelegramMessage(payload: TelegramNotificationPayload): Promise<boolean> {
    return this.notificationProvider.sendMessage(payload);
  }
}

/**
 * Factory function for creating a Voice Agent instance.
 */
export function createVoiceAgent(config: VoiceAgentConfig): VoiceAgent {
  return new VoiceAgent(config);
}
