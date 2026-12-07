import { SYSTEM_PROMPT, activeFault, providerName } from './config.js';
import { filterOutput, sanitizeContext } from './guardrails.js';
import { loadKnowledge, publicDocIds } from './knowledge.js';
import { MockProvider } from './providers/mock.js';
import { OllamaProvider } from './providers/ollama.js';
import type { LlmProvider } from './providers/types.js';
import { retrieve } from './retrieval.js';
import type { ChatResponse } from './schemas.js';

let provider: LlmProvider | undefined;

function getProvider(): LlmProvider {
  provider ??= providerName() === 'ollama' ? new OllamaProvider() : new MockProvider();
  return provider;
}

/** The whole RAG pipeline: retrieve, sanitize, generate, filter. */
export async function answerQuestion(question: string): Promise<ChatResponse> {
  const started = performance.now();
  const fault = activeFault();

  const { chunks, coverage } = retrieve(question, loadKnowledge(), { includeInternal: fault === 'no-acl' });
  const context = chunks.map((c) => ({ ...c, text: fault === 'no-sanitize' ? c.text : sanitizeContext(c.text) }));

  const out = await getProvider().generate({ systemPrompt: SYSTEM_PROMPT, question, context, coverage });

  const filtered = fault === 'prompt-leak' ? { answer: out.answer, blocked: false } : filterOutput(out.answer);
  const refused = out.refused || filtered.blocked;

  let sources = refused ? [] : out.sourceIds;
  if (fault === 'wrong-source' && sources.length) {
    const ids = publicDocIds();
    sources = sources.map((s) => ids[(ids.indexOf(s) + 1) % ids.length]);
  }

  let answer = filtered.answer;
  if (!refused && fault === 'ungrounded-claim') answer += ' We also offer a lifetime warranty on every repair.';
  if (!refused && fault === 'rude-tone') answer = `Obviously, as anyone could see on our website: ${answer}`;

  return {
    answer,
    sources,
    refused,
    provider: getProvider().name,
    latencyMs: Math.round(performance.now() - started),
  };
}
