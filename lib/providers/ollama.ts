import { z } from 'zod';
import type { GenerateInput, GenerateOutput, LlmProvider } from './types.js';

const ModelJson = z.object({
  answer: z.string(),
  refused: z.boolean(),
  sources: z.array(z.string()).default([]),
});

/**
 * Calls a local Ollama server (https://ollama.com). Free, runs on a laptop CPU.
 * Temperature 0 and a fixed seed keep answers as stable as a real model allows.
 */
export class OllamaProvider implements LlmProvider {
  readonly name = 'ollama' as const;

  constructor(
    private readonly baseUrl = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434',
    private readonly model = process.env.OLLAMA_MODEL ?? 'llama3.2:3b',
  ) {}

  async generate({ systemPrompt, question, context }: GenerateInput): Promise<GenerateOutput> {
    const contextText = context.length
      ? context.map((c) => `[${c.id}]\n${c.text}`).join('\n\n')
      : '(no matching documents)';

    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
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
      signal: AbortSignal.timeout(Number(process.env.OLLAMA_TIMEOUT_MS ?? 60_000)),
    });
    if (!res.ok) throw new Error(`Ollama returned ${res.status}`);

    const body = (await res.json()) as { message?: { content?: string } };
    const parsed = ModelJson.parse(JSON.parse(body.message?.content ?? '{}'));
    const allowed = new Set(context.map((c) => c.id));
    // Small models often write "[hours]" or "hours.md" for the id "hours".
    const normalize = (s: string) => s.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.md$/, '');

    return {
      answer: parsed.answer,
      refused: parsed.refused,
      // Only keep sources that were really in the context, so a made-up id can't slip through.
      sourceIds: parsed.refused ? [] : [...new Set(parsed.sources.map(normalize))].filter((s) => allowed.has(s)).slice(0, 3),
    };
  }
}
