import { LLMProvider, LLMMessage, ClinicalTelemetryContext } from '../types/providers';
import { ToolRegistry } from '../tools/tool-registry';
import { TranscriptItem } from '../types/transcript';
import { CallSession } from '../types/session';
import { getLanguageDisplayName } from '../utils/language-detect';
import { extractCardiacFindings } from '../extraction/deterministic-extractor';

export interface ConversationManagerConfig {
  llmProvider: LLMProvider;
  toolRegistry: ToolRegistry;
  systemPrompt: string;
  businessContext?: string;
  greeting: string;
  language?: string;
  maxHistoryTurns?: number;
}

export class ConversationManager {
  private llmProvider: LLMProvider;
  private toolRegistry: ToolRegistry;
  private systemPrompt: string;
  private businessContext: string;
  private greeting: string;
  private language: string;
  private maxHistoryTurns: number;
  private messages: LLMMessage[] = [];
  private isGenerating = false;

  constructor(config: ConversationManagerConfig) {
    this.llmProvider = config.llmProvider;
    this.toolRegistry = config.toolRegistry;
    this.systemPrompt = config.systemPrompt;
    this.businessContext = config.businessContext || '';
    this.greeting = config.greeting;
    this.language = config.language || 'en';
    this.maxHistoryTurns = config.maxHistoryTurns || 10;
  }

  public setLanguage(language: string): void {
    if (language && language.trim().length > 0) {
      this.language = language.trim();
    }
  }

  public seedHistory(history: Array<{ role: 'user' | 'assistant'; content: string }>): void {
    if (!Array.isArray(history) || history.length === 0) return;
    const valid = history
      .filter((h) => (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string' && h.content.trim().length > 0)
      .slice(-this.maxHistoryTurns * 2)
      .map((h) => ({ role: h.role as 'user' | 'assistant', content: h.content.trim() }));
    if (valid.length > 0) {
      this.messages = valid;
    }
  }

  public getGreeting(): string {
    return this.greeting;
  }

  /**
   * Initializes conversation with system instructions and initial greeting.
   */
  public initialize(): { greeting: string; initialItem: TranscriptItem } {
    const greetingItem: TranscriptItem = {
      id: `item_${Date.now()}_greeting`,
      speaker: 'assistant',
      text: this.greeting,
      timestamp: Date.now(),
      final: true,
    };

    this.messages.push({
      role: 'assistant',
      content: this.greeting,
    });

    return {
      greeting: this.greeting,
      initialItem: greetingItem,
    };
  }

  private buildSystemInstruction(clinicalContext?: ClinicalTelemetryContext): string {
    const currentDateStr = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    const currentYear = new Date().getFullYear();

    const preferredLangName = getLanguageDisplayName(this.language);
    const languageRule =
      preferredLangName && this.language !== 'auto' && this.language !== 'unknown'
        ? `Reply in ${preferredLangName} (${this.language}) unless the user explicitly wrote or spoke in a different language, in which case match the user's language.`
        : `Automatically detect the language of the user's latest message (English, Hindi, Kannada, Tamil, Telugu, Malayalam, Bengali, Marathi, Gujarati, Punjabi, Odia, Spanish, French, etc.) and reply in that EXACT same language and script. Never ask the user to switch to English.`;

    const liveVitalsLines: string[] = [];
    if (clinicalContext) {
      if (typeof clinicalContext.isiScore === 'number') {
        liveVitalsLines.push(`Current Ischemic Stress Index (ISI): ${clinicalContext.isiScore}/100 (${clinicalContext.isiLabel || 'monitored'})`);
      }
      if (typeof clinicalContext.baselineIsi === 'number') {
        liveVitalsLines.push(`Personal Baseline ISI: ${clinicalContext.baselineIsi}/100`);
      }
      if (typeof clinicalContext.heartRate === 'number') {
        liveVitalsLines.push(`Heart Rate: ${Math.round(clinicalContext.heartRate)} BPM`);
      }
      if (typeof clinicalContext.hrv === 'number') {
        liveVitalsLines.push(`HRV (SDNN): ${Math.round(clinicalContext.hrv)} ms`);
      }
      if (typeof clinicalContext.spo2 === 'number') {
        liveVitalsLines.push(`SpO2: ${clinicalContext.spo2.toFixed(1)}%`);
      }
      if (typeof clinicalContext.stDeviationMm === 'number') {
        liveVitalsLines.push(`Lead II ST Deviation: ${clinicalContext.stDeviationMm.toFixed(2)} mm`);
      }
      if (typeof clinicalContext.modelProbability === 'number') {
        liveVitalsLines.push(
          `XGBoost Pre-Ischemic Probability: ${(clinicalContext.modelProbability * 100).toFixed(1)}% (Alert: ${clinicalContext.modelAlert ? 'YES' : 'NO'})`
        );
      }
      if (clinicalContext.hardwareConnected) {
        liveVitalsLines.push(`Hardware Sensor: Arduino UNO + AD8232 Live ECG Connected`);
      }
    }

    const telemetryBlock =
      liveVitalsLines.length > 0
        ? `\nLIVE PATIENT TELEMETRY (use when the user asks about their current heart rate, vitals, ECG, or ISI score):\n- ${liveVitalsLines.join('\n- ')}\n`
        : '';

    return `
${this.systemPrompt}

REAL-TIME CALENDAR CONTEXT:
- Today's Date: ${currentDateStr}
- Current Year: ${currentYear}
${telemetryBlock}
BUSINESS / DOMAIN CONTEXT:
${this.businessContext || 'No additional domain context provided.'}

SPOKEN VOICE CONVERSATION RULES:
1. You are a general-purpose multilingual AI assistant and BeatAhead 24/7 cardiac support companion.
2. ${languageRule}
3. Keep responses concise, accurate, and conversational (1 to 2 clear sentences, ~35 words max, so voice synthesis is fast).
4. Answer general questions, everyday knowledge, science/daily life, wellness/fitness/nutrition, and BeatAhead / Ischemic Stress Index (ISI) questions directly without calling tools.
5. Only invoke cardiac emergency tools if the user describes actual cardiac symptoms or asks to dispatch/schedule/fetch ISI data.
6. Do NOT output markdown, bullet points, asterisks, or formatting symbols since your text is read aloud by TTS.
`.trim();
  }

  private shouldAttachTools(callerText: string): boolean {
    if (this.toolRegistry.getAllTools().length === 0) return false;
    if (Object.keys(extractCardiacFindings(callerText)).length > 0) return true;
    return /(chest|pain|heart attack|crushing|breath|sweat|ambulance|ems|dispatch|cardiologist|appointment|telehealth|isi|baseline|दर्द|सीने|सांस|एम्बुलेंस|ಎದೆ|ಉಸಿರಾಟ|ఆసుపత్రి|గుండె|ನೆஞ்சு|மார்பு)/i.test(
      callerText
    );
  }

  /**
   * Processes a caller's spoken utterance and produces the AI's spoken reply.
   */
  public async processCallerUtterance(
    callerText: string,
    session: CallSession,
    clinicalContext?: ClinicalTelemetryContext
  ): Promise<{ responseText: string; toolExecutions: any[] }> {
    const res = await this.processCallerUtteranceStream(
      callerText,
      session,
      () => {},
      clinicalContext
    );
    return { responseText: res.responseText, toolExecutions: res.toolExecutions };
  }

  /**
   * Processes a caller's utterance while streaming response tokens for low-latency TTS.
   */
  public async processCallerUtteranceStream(
    callerText: string,
    session: CallSession,
    onToken: (token: string) => void,
    clinicalContext?: ClinicalTelemetryContext
  ): Promise<{
    responseText: string;
    toolExecutions: any[];
    llmTtftMs?: number;
    llmTotalMs: number;
    modelUsed?: string;
  }> {
    const startMs = Date.now();
    if (!callerText || callerText.trim().length === 0) {
      return { responseText: '', toolExecutions: [], llmTotalMs: 0 };
    }

    this.isGenerating = true;
    this.messages.push({ role: 'user', content: callerText });

    if (this.messages.length > this.maxHistoryTurns * 2) {
      this.messages = this.messages.slice(-this.maxHistoryTurns * 2);
    }

    const fullSystemInstruction = this.buildSystemInstruction(clinicalContext);
    const useTools = this.shouldAttachTools(callerText);
    const tools = useTools ? this.toolRegistry.getAllTools() : [];

    try {
      const toolExecutions: any[] = [];
      let llmTtftMs: number | undefined;
      let modelUsed: string | undefined;

      // Fast path: no tools needed -> stream directly on first pass for minimum TTFT
      if (tools.length === 0 && typeof this.llmProvider.generateResponseStream === 'function') {
        const streamed = await this.llmProvider.generateResponseStream(
          {
            messages: this.messages,
            systemInstruction: fullSystemInstruction,
            temperature: 0.6,
          },
          onToken
        );
        llmTtftMs = streamed.ttftMs;
        modelUsed = streamed.modelUsed;
        const responseText = streamed.text?.trim() || 'I understand. How else can I assist you?';
        this.messages.push({ role: 'assistant', content: responseText });
        return {
          responseText,
          toolExecutions,
          llmTtftMs,
          llmTotalMs: Date.now() - startMs,
          modelUsed,
        };
      }

      // Clinical / tool path: resolve any function calls first, then stream final reply
      let llmResponse = await this.llmProvider.generateResponse({
        messages: this.messages,
        systemInstruction: fullSystemInstruction,
        tools: tools.length > 0 ? tools : undefined,
        temperature: 0.5,
      });

      let toolIterations = 0;
      while (llmResponse.toolCalls && llmResponse.toolCalls.length > 0 && toolIterations < 2) {
        toolIterations++;
        const currentCalls = [...llmResponse.toolCalls];
        llmResponse.toolCalls = undefined;

        for (const toolCall of currentCalls) {
          const toolResult = await this.toolRegistry.executeTool(toolCall, {
            callId: session.callId,
            callerId: session.callerId,
            session,
            timestamp: Date.now(),
          });
          toolExecutions.push(toolResult);
          this.messages.push({
            role: 'assistant',
            content: `Called tool ${toolCall.name} with arguments: ${JSON.stringify(toolCall.arguments)}`,
          });
          this.messages.push({
            role: 'tool',
            name: toolCall.name,
            toolCallId: toolCall.id,
            content: JSON.stringify(toolResult.result || { error: toolResult.error }),
          });
        }

        if (typeof this.llmProvider.generateResponseStream === 'function') {
          const streamed = await this.llmProvider.generateResponseStream(
            {
              messages: this.messages,
              systemInstruction: fullSystemInstruction,
              temperature: 0.5,
            },
            onToken
          );
          llmTtftMs = streamed.ttftMs;
          modelUsed = streamed.modelUsed;
          llmResponse = streamed;
          break;
        }

        llmResponse = await this.llmProvider.generateResponse({
          messages: this.messages,
          systemInstruction: fullSystemInstruction,
          temperature: 0.5,
        });
      }

      if (!llmResponse.text || llmResponse.text.trim().length === 0) {
        if (typeof this.llmProvider.generateResponseStream === 'function') {
          const streamed = await this.llmProvider.generateResponseStream(
            {
              messages: this.messages,
              systemInstruction: fullSystemInstruction,
              temperature: 0.5,
            },
            onToken
          );
          llmTtftMs = streamed.ttftMs;
          modelUsed = streamed.modelUsed;
          llmResponse = streamed;
        } else {
          llmResponse = await this.llmProvider.generateResponse({
            messages: this.messages,
            systemInstruction: fullSystemInstruction,
            temperature: 0.5,
          });
        }
      } else if (toolIterations === 0 && llmResponse.text) {
        onToken(llmResponse.text);
        llmTtftMs = llmTtftMs ?? Date.now() - startMs;
      }

      const responseText = llmResponse.text?.trim() || 'I understand. How else can I assist you?';
      this.messages.push({ role: 'assistant', content: responseText });

      return {
        responseText,
        toolExecutions,
        llmTtftMs: llmTtftMs ?? Date.now() - startMs,
        llmTotalMs: Date.now() - startMs,
        modelUsed,
      };
    } finally {
      this.isGenerating = false;
    }
  }

  public getHistory(): LLMMessage[] {
    return [...this.messages];
  }
}
