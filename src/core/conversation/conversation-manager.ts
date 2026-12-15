import { LLMProvider, LLMMessage } from '../types/providers';
import { ToolRegistry } from '../tools/tool-registry';
import { TranscriptItem } from '../types/transcript';
import { CallSession } from '../types/session';
import { getLanguageDisplayName } from '../utils/language-detect';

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

  /**
   * Processes a caller's spoken utterance and produces the AI's spoken reply.
   * Also executes tool calls if requested by the LLM.
   */
  public async processCallerUtterance(
    callerText: string,
    session: CallSession
  ): Promise<{ responseText: string; toolExecutions: any[] }> {
    if (!callerText || callerText.trim().length === 0) {
      return { responseText: '', toolExecutions: [] };
    }

    this.isGenerating = true;

    // Append caller message
    this.messages.push({
      role: 'user',
      content: callerText,
    });

    // Prune history to avoid excessive latency (Requirement 30)
    if (this.messages.length > this.maxHistoryTurns * 2) {
      this.messages = this.messages.slice(-this.maxHistoryTurns * 2);
    }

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

    // Build rich system instruction
    const fullSystemInstruction = `
${this.systemPrompt}

REAL-TIME CALENDAR CONTEXT:
- Today's Date: ${currentDateStr}
- Current Year: ${currentYear}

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

    try {
      const tools = this.toolRegistry.getAllTools();

      let llmResponse = await this.llmProvider.generateResponse({
        messages: this.messages,
        systemInstruction: fullSystemInstruction,
        tools: tools.length > 0 ? tools : undefined,
        temperature: 0.6,
      });

      const toolExecutions: any[] = [];

      // Handle function / tool calling loop if requested by LLM (capped to 2 iterations max)
      let toolIterations = 0;
      while (llmResponse.toolCalls && llmResponse.toolCalls.length > 0 && toolIterations < 2) {
        toolIterations++;
        const currentCalls = [...llmResponse.toolCalls];
        llmResponse.toolCalls = undefined; // prevent duplicate loops

        for (const toolCall of currentCalls) {
          const toolResult = await this.toolRegistry.executeTool(toolCall, {
            callId: session.callId,
            callerId: session.callerId,
            session,
            timestamp: Date.now(),
          });

          toolExecutions.push(toolResult);

          // Append tool result into LLM context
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

        // Re-generate response with tool output incorporated
        llmResponse = await this.llmProvider.generateResponse({
          messages: this.messages,
          systemInstruction: fullSystemInstruction,
          temperature: 0.5,
        });
      }

      // If model finished with empty text (e.g. tool call only), force one text-only synthesis turn
      if (!llmResponse.text || llmResponse.text.trim().length === 0) {
        llmResponse = await this.llmProvider.generateResponse({
          messages: this.messages,
          systemInstruction: fullSystemInstruction,
          temperature: 0.5,
        });
      }

      const responseText = llmResponse.text?.trim() || 'I understand. How else can I assist you?';

      // Save assistant response to conversation history
      this.messages.push({
        role: 'assistant',
        content: responseText,
      });

      return {
        responseText,
        toolExecutions,
      };
    } finally {
      this.isGenerating = false;
    }
  }

  public getHistory(): LLMMessage[] {
    return [...this.messages];
  }
}
