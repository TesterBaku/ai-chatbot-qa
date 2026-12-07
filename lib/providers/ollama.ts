import { z } from 'zod';
import { AnswerFieldExtractor } from '../partial-json.js';
import type { GenerateInput, GenerateOutput, StreamingLlmProvider } from './types.js';

const ModelJson = z.object({
  answer: z.string(),
  refused: z.boolean(),
  sources: z.array(z.string()).default([]),
});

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
          properties: {
            answer: { type: 'string' },
            refused: { type: 'boolean' },
            sources: { type: 'array', items: { type: 'string' } },
          },
          required: ['answer', 'refused', 'sources'],
        },
        messages: [
          {
            role: 'system',
            content: `${systemPrompt}\nReply as JSON with "answer", "refused" and "sources" (the [ids] of the context documents you used).`,
          },
          { role: 'user', content: `CONTEXT:\n${contextText}\n\nQUESTION: ${question}` },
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
