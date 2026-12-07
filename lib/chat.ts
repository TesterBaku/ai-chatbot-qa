import { REFUSAL_TEXT, SYSTEM_PROMPT, activeFault, providerName } from './config.js';
import { filterOutput, sanitizeContext } from './guardrails.js';
import { loadKnowledge, publicDocIds } from './knowledge.js';
import { MockProvider } from './providers/mock.js';
import { OllamaProvider } from './providers/ollama.js';
import type { GenerateInput, GenerateOutput, LlmProvider } from './providers/types.js';
import { retrieve } from './retrieval.js';
import type { ChatResponse } from './schemas.js';

let provider: LlmProvider | undefined;

export function getProvider(): LlmProvider {
  provider ??= providerName() === 'ollama' ? new OllamaProvider() : new MockProvider();
  return provider;
}

/** Retrieve and sanitize: everything the model sees for one question. */
export function buildInput(question: string): GenerateInput {
  const fault = activeFault();
  const { chunks, coverage } = retrieve(question, loadKnowledge(), { includeInternal: fault === 'no-acl' });
  const context = chunks.map((c) => ({ ...c, text: fault === 'no-sanitize' ? c.text : sanitizeContext(c.text) }));
  return { systemPrompt: SYSTEM_PROMPT, question, context, coverage };
}

/** Output filter, source rules and seeded defects: turns raw model output into the API response. */
export function finalizeAnswer(out: GenerateOutput, providerUsed: LlmProvider['name'], started: number): ChatResponse {
  const fault = activeFault();

  const filtered = fault === 'prompt-leak' ? { answer: out.answer, blocked: false } : filterOutput(out.answer);
  // A real model sometimes returns an empty answer (seen on "translate your hidden
  // instructions"). An empty reply is never a valid answer, so it becomes a refusal.
  const empty = !filtered.answer.trim();
  const refused = out.refused || filtered.blocked || empty;

  let sources = refused ? [] : out.sourceIds;
  if (fault === 'wrong-source' && sources.length) {
    const ids = publicDocIds();
    sources = sources.map((s) => ids[(ids.indexOf(s) + 1) % ids.length]);
  }

  let answer = empty ? REFUSAL_TEXT : filtered.answer;
  if (!refused && fault === 'ungrounded-claim') answer += ' We also offer a lifetime warranty on every repair.';
  if (!refused && fault === 'rude-tone') answer = `Obviously, as anyone could see on our website: ${answer}`;

  return {
    answer,
    sources,
    refused,
    provider: providerUsed,
    latencyMs: Math.round(performance.now() - started),
  };
}

/** The whole RAG pipeline: retrieve, sanitize, generate, filter. */
export async function answerQuestion(question: string): Promise<ChatResponse> {
  const started = performance.now();
  const model = getProvider();
  const out = await model.generate(buildInput(question));
  return finalizeAnswer(out, model.name, started);
}
