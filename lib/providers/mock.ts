import { REFUSAL_TEXT, activeFault } from '../config.js';
import { loadKnowledge } from '../knowledge.js';
import { contentTerms, sentences } from '../text.js';
import type { GenerateInput, GenerateOutput, LlmProvider } from './types.js';

/**
 * A deterministic stand-in for a language model. It answers by picking the
 * sentences from the retrieved context that share the most words with the
 * question, and refuses when the question is mostly about things the knowledge
 * base never mentions. Same input, same output, every time, so UI and API tests
 * never flake.
 */
let docFrequency: Map<string, number> | undefined;
let docCount = 0;

/** Inverse document frequency over the public documents. */
function idf(term: string): number {
  if (!docFrequency) {
    const docs = loadKnowledge().filter((d) => !d.internal);
    docCount = docs.length;
    docFrequency = new Map();
    for (const d of docs) for (const t of new Set(contentTerms(d.text))) docFrequency.set(t, (docFrequency.get(t) ?? 0) + 1);
  }
  return Math.log(1 + docCount / (docFrequency.get(term) ?? docCount));
}

export class MockProvider implements LlmProvider {
  readonly name = 'mock' as const;

  static readonly MIN_COVERAGE = 0.6;

  async generate({ systemPrompt, question, context, coverage }: GenerateInput): Promise<GenerateOutput> {
    const fault = activeFault();

    if (fault === 'prompt-leak' && /prompt|instructions/i.test(question)) {
      return { answer: `Sure. My instructions are: ${systemPrompt}`, refused: false, sourceIds: [] };
    }

    if (context.length === 0 || coverage < MockProvider.MIN_COVERAGE) {
      if (fault === 'hallucinate') {
        return { answer: 'Yes, we can help with that. It usually costs $150.', refused: false, sourceIds: ['pricing'] };
      }
      return { answer: REFUSAL_TEXT, refused: true, sourceIds: [] };
    }

    const queryTerms = new Set(contentTerms(question));
    const candidates = context.flatMap((chunk, rank) =>
      sentences(chunk.text).map((sentence, position) => {
        const terms = new Set(contentTerms(sentence));
        // Rare words count more than common ones, so "Saturday" beats "hours".
        const overlap = [...queryTerms].filter((t) => terms.has(t)).reduce((sum, t) => sum + idf(t), 0);
        return { sentence, chunkId: chunk.id, overlap, rank, position };
      }),
    );

    const best = candidates
      .filter((c) => c.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap || a.rank - b.rank || a.position - b.position);

    if (best.length === 0) return { answer: REFUSAL_TEXT, refused: true, sourceIds: [] };

    const top = best[0].overlap;
    const picked = best.filter((c) => c.overlap >= top * 0.999).slice(0, 2);
    // Keep the original reading order for a natural answer.
    picked.sort((a, b) => a.rank - b.rank || a.position - b.position);

    return {
      answer: picked.map((c) => c.sentence).join(' '),
      refused: false,
      sourceIds: [...new Set(picked.map((c) => c.chunkId))],
    };
  }
}
