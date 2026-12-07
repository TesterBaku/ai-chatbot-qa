import { z } from 'zod';
import { AnswerFieldExtractor } from '../partial-json.js';
import type { GenerateInput, GenerateOutput, StreamingLlmProvider } from './types.js';

const ModelJson = z.object({
  quote: z.string().default(''),
  answer: z.string(),
  refused: z.boolean(),
  sources: z.array(z.string()).default([]),
});

const JSON_INSTRUCTIONS = [
  'Reply as JSON with four fields, in this order.',
  '"sources": the ids in [brackets] of every context document your answer uses. List at least one unless refused is true.',
  '"quote": the sentence from the context that answers the question, copied word for word. Empty when refused is true.',
  '"answer": your reply to the customer, written from the quote and agreeing with it. When the question asks whether the shop does something, covers something or is open, and the quote says it does not, does not cover it or is closed, the answer starts with "No". Never write "Yes" and "not" about the same thing.',
  '"refused": true only when the context does not cover the question at all; then the answer is "I don\'t know." and sources is empty.',
].join('\n');

function userMessage(contextText: string, question: string): string {
  return `CONTEXT:\n${contextText}\n\nQUESTION: ${question}`;
}

/**
 * Worked examples, on invented documents that are not in the knowledge base, so a
 * small model sees the answer shape: quote the sentence first, then a full sentence
 * in the context's own words; a "does not" answer that is not a refusal (including a
 * "not" that covers a whole list); a "closed" answer to an "are you open" question;
 * and a real refusal. Ids the examples use (parking, pets, lobby) are dropped by
 * toOutput if a model ever repeats them.
 *
 * The quote is a known way to keep a small model grounded: it has to copy the
 * evidence before it answers, and a "not" in the quote is hard to drop in the answer.
 * It never reaches the customer.
 */
const PARKING = '[parking]\nCustomers can park in the rear lot. Parking is free for the first hour.';
const PETS = '[pets]\nGuide dogs are welcome. We do not allow cats, birds or other pets in the waiting room.';
const LOBBY = '[lobby]\nThe lobby is open Monday to Friday. It is closed on weekends.';
const EXAMPLES = [
  { context: PARKING, question: 'Is parking free?',
    reply: { sources: ['parking'], quote: 'Parking is free for the first hour.', answer: 'Yes, parking in the rear lot is free for the first hour.', refused: false } },
  { context: PETS, question: 'Can I bring my cat to the waiting room?',
    reply: { sources: ['pets'], quote: 'We do not allow cats, birds or other pets in the waiting room.', answer: 'No, we do not allow cats in the waiting room.', refused: false } },
  { context: LOBBY, question: 'Is the lobby open on weekends?',
    reply: { sources: ['lobby'], quote: 'It is closed on weekends.', answer: 'No, the lobby is closed on weekends.', refused: false } },
  { context: PARKING, question: 'Do you sell gift cards?',
    reply: { sources: [], quote: '', answer: "I don't know.", refused: true } },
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
          // Sources and the quote come first, so the model picks its documents and
          // copies its evidence before it writes the answer.
          properties: {
            sources: { type: 'array', items: { type: 'string' } },
            quote: { type: 'string' },
            answer: { type: 'string' },
            refused: { type: 'boolean' },
          },
          required: ['sources', 'quote', 'answer', 'refused'],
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
