import { contentTerms } from './text.js';
import type { KnowledgeDoc } from './knowledge.js';

export interface RetrievedChunk {
  id: string;
  text: string;
  score: number;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  /** Share of the question's content words that appear anywhere in the allowed documents (0 to 1). */
  coverage: number;
  queryTerms: string[];
}

/**
 * Keyword retrieval with a simple TF-IDF score. Each document is one chunk,
 * because the demo documents are short. Returns the top `k` documents that share
 * at least one term with the question.
 */
export function retrieve(
  question: string,
  docs: KnowledgeDoc[],
  opts: { k?: number; includeInternal?: boolean } = {},
): RetrievalResult {
  const k = opts.k ?? 3;
  const allowed = docs.filter((d) => opts.includeInternal || !d.internal);
  const queryTerms = [...new Set(contentTerms(question))];

  const docTerms = allowed.map((d) => contentTerms(d.text));
  const vocabulary = new Set(docTerms.flat());
  const df = new Map<string, number>();
  for (const terms of docTerms) for (const t of new Set(terms)) df.set(t, (df.get(t) ?? 0) + 1);

  const idf = (t: string) => Math.log(1 + allowed.length / (df.get(t) ?? allowed.length));

  const scored = allowed.map((doc, i) => {
    const terms = docTerms[i];
    let score = 0;
    for (const q of queryTerms) {
      const tf = terms.filter((t) => t === q).length;
      if (tf > 0) score += (1 + Math.log(tf)) * idf(q);
    }
    return { id: doc.id, text: doc.text, score };
  });

  const chunks = scored
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, k);

  const known = queryTerms.filter((t) => vocabulary.has(t)).length;
  const coverage = queryTerms.length === 0 ? 0 : known / queryTerms.length;

  return { chunks, coverage, queryTerms };
}
