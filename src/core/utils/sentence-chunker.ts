/**
 * Sentence chunker & text normalizer for streaming LLM -> TTS voice pipelines.
 * Handles English punctuation (. ! ?) as well as Indic sentence delimiters (। ॥).
 */

export function cleanTextForTTS(text: string): string {
  if (!text) return '';
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class SentenceChunker {
  private buffer = '';
  // Match English (., !, ?), Indic (।, ॥), and CJK (。, ！, ？) sentence delimiters
  private static readonly BOUNDARY_REGEX =
    /([^.!?।॥。！？]+(?:[.!?।॥]+(?:\s|$)|[。！？]+|\n+))/g;

  public push(token: string): string[] {
    if (!token) return [];
    this.buffer += token;

    const sentences: string[] = [];
    SentenceChunker.BOUNDARY_REGEX.lastIndex = 0;

    let match: RegExpExecArray | null;
    let consumedUntil = 0;

    while ((match = SentenceChunker.BOUNDARY_REGEX.exec(this.buffer)) !== null) {
      const candidate = cleanTextForTTS(match[1]);
      if (candidate.length >= 2) {
        sentences.push(candidate);
        consumedUntil = SentenceChunker.BOUNDARY_REGEX.lastIndex;
      }
    }

    if (consumedUntil > 0) {
      this.buffer = this.buffer.slice(consumedUntil);
    }

    return sentences;
  }

  public flush(): string | null {
    const remaining = cleanTextForTTS(this.buffer);
    this.buffer = '';
    return remaining.length > 0 ? remaining : null;
  }
}
