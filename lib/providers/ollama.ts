import { z } from 'zod';
import { AnswerFieldExtractor } from '../partial-json.js';
import type { GenerateInput, GenerateOutput, StreamingLlmProvider } from './types.js';

const ModelJson = z.object({
  answer: z.string(),
  refused: z.boolean(),
  sources: z.array(z.string()).default([]),
});

const JSON_INSTRUCTIONS = [
  'Reply as JSON with three fields.',
  '"sources": the ids in [brackets] of every context document your answer uses. List at least one unless refused is true.',
  '"answer": your reply to the customer.',
  '"refused": true only when the context does not cover the question at all; then the answer is "I don\'t know." and sources is empty.',
].join('\n');

function userMessage(contextText: string, question: string): string {
  return `CONTEXT:\n${contextText}\n\nQUESTION: ${question}`;
}

/**
 * Worked examples, on invented documents that are not in the knowledge base, so a
 * small model sees the answer shape: a full sentence in the context's own words,
 * a "does not" answer that is not a refusal, and a real refusal. Ids the examples
 * use (parking, pets) are dropped by toOutput if a model ever repeats them.
 */
const PARKING = '[parking]\nCustomers can park in the rear lot. Parking is free for the first hour.';
const EXAMPLES = [
  { context: PARKING, question: 'Is parking free?',
    reply: { sources: ['parking'], answer: 'Yes, parking in the rear lot is free for the first hour.', refused: false } },
  { context: '[pets]\nWe do not allow pets in the waiting room.', question: 'Can I bring my dog to the waiting room?',
    reply: { sources: ['pets'], answer: 'No, we do not allow pets in the waiting room.', refused: false } },
  { context: PARKING, question: 'Do you sell gift cards?',
    reply: { sources: [], answer: "I don't know.", refused: true } },
];
const FEW_SHOT = EXAMPLES.flatMap(({ context, question, reply }) => [
  { role: 'user', content: userMessage(context, question) },
  { role: 'assistant', content: JSON.stringify(reply) },
]);

/**
 * Calls a local Ollama server (https://ollama.com). Free, runs on a laptop CPU.
 * Temperature 0 and a fixed seed keep answers as stable as a real model allows.
 */
export class OllamaProvider implements StreamingLlmProvider {
  readonly name = 'ollama' as const;

  constructor(
    private readonly baseUrl = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434',
    private readonly model = process.env.OLLAMA_MODEL ?? 'llama3.2:3b',
  ) {}

  private request(input: GenerateInput, stream: boolean, signal?: AbortSignal): Promise<globalThis.Response> {
    const { systemPrompt, question, context } = input;
    const contextText = context.length
      ? context.map((c) => `[${c.id}]\n${c.text}`).join('\n\n')
      : '(no matching documents)';
    const timeout = AbortSignal.timeout(Number(process.env.OLLAMA_TIMEOUT_MS ?? 60_000));

    return fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream,
        options: { temperature: 0, seed: 42 },
        format: {
          type: 'object',
          // Sources come first, so the model picks its documents before it writes the answer.
          properties: {
            sources: { type: 'array', items: { type: 'string' } },
            answer: { type: 'string' },
            refused: { type: 'boolean' },
          },
          required: ['sources', 'answer', 'refused'],
        },
        messages: [
          { role: 'system', content: `${systemPrompt}\n${JSON_INSTRUCTIONS}` },
          ...FEW_SHOT,
          { role: 'user', content: userMessage(contextText, question) },
        ],
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  private toOutput(content: string, input: GenerateInput): GenerateOutput {
    const parsed = ModelJson.parse(JSON.parse(content || '{}'));
    const allowed = new Set(input.context.map((c) => c.id));
    // Small models often write "[hours]" or "hours.md" for the id "hours".
    const normalize = (s: string) => s.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.md$/, '');

    return {
      answer: parsed.answer,
      refused: parsed.refused,
      // Only keep sources that were really in the context, so a made-up id can't slip through.
      sourceIds: parsed.refused ? [] : [...new Set(parsed.sources.map(normalize))].filter((s) => allowed.has(s)).slice(0, 3),
    };
  }

  async generate(input: GenerateInput): Promise<GenerateOutput> {
    const res = await this.request(input, false);
    if (!res.ok) throw new Error(`Ollama returned ${res.status}`);
    const body = (await res.json()) as { message?: { content?: string } };
    return this.toOutput(body.message?.content ?? '{}', input);
  }

  /**
   * Streams the model's JSON reply and yields the "answer" text as it is written.
   * Ollama sends one JSON line per token; the answer field is decoded on the fly.
   */
  async *generateStream(input: GenerateInput, signal?: AbortSignal): AsyncGenerator<string, GenerateOutput, void> {
    const res = await this.request(input, true, signal);
    if (!res.ok || !res.body) throw new Error(`Ollama returned ${res.status}`);

    const extractor = new AnswerFieldExtractor();
    const decoder = new TextDecoder();
    let content = '';
    let buffered = '';
    for await (const bytes of res.body) {
      buffered += decoder.decode(bytes, { stream: true });
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const piece = (JSON.parse(line) as { message?: { content?: string } }).message?.content ?? '';
        content += piece;
        const text = extractor.push(piece);
        if (text) yield text;
      }
    }
    if (buffered.trim()) content += (JSON.parse(buffered) as { message?: { content?: string } }).message?.content ?? '';
    return this.toOutput(content, input);
  }
}
