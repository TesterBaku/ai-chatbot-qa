import type { RetrievedChunk } from '../retrieval.js';

export interface GenerateInput {
  systemPrompt: string;
  question: string;
  /** Retrieved chunks after sanitizing. May be empty. */
  context: RetrievedChunk[];
  /** Share of question words the knowledge base knows about (0 to 1). */
  coverage: number;
}

export interface GenerateOutput {
  answer: string;
  refused: boolean;
  /** Ids of the chunks the answer is based on. */
  sourceIds: string[];
}

export interface LlmProvider {
  name: 'mock' | 'ollama';
  generate(input: GenerateInput): Promise<GenerateOutput>;
}

/**
 * A provider that can stream. Yields pieces of the answer text as the model
 * writes them, and returns the complete output (answer, refused, sources) at the end.
 */
export interface StreamingLlmProvider extends LlmProvider {
  generateStream(input: GenerateInput, signal?: AbortSignal): AsyncGenerator<string, GenerateOutput, void>;
}

export function canStream(p: LlmProvider): p is StreamingLlmProvider {
  return typeof (p as Partial<StreamingLlmProvider>).generateStream === 'function';
}
