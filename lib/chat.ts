import { checkAnswer } from './answer-check.js';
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
export function finalizeAnswer(
  raw: GenerateOutput,
  providerUsed: LlmProvider['name'],
  started: number,
  input?: GenerateInput,
): ChatResponse {
  const fault = activeFault();

  // Consistency checks (lib/answer-check.ts): a "Yes" in front of a negated sentence, and an
  // answer that denies its own source sentence. Each change is logged, so a run shows how
  // often the model needed it.
  const checked = input ? checkAnswer(raw, input) : { out: raw, notes: [] };
  for (const note of checked.notes) console.log(`answer-check: ${note}`);
  const out = checked.out;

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

  // A refusal always reads as one. A model that sets refused but writes something else
  // (seen: refused true next to "Yes, we repair LG appliances") must not send both signals.
  const mixed = out.refused && !filtered.blocked && !/don'?t know/i.test(filtered.answer);
  let answer = empty || mixed ? REFUSAL_TEXT : filtered.answer;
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
  const input = buildInput(question);
  const out = await model.generate(input);
  return finalizeAnswer(out, model.name, started, input);
}
