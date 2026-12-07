import { contentTerms } from './text.js';

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Bag-of-words cosine. Needs no model, so it runs anywhere, but it only sees shared words. */
export function lexicalSimilarity(a: string, b: string): number {
  const ta = contentTerms(a);
  const tb = contentTerms(b);
  const vocab = [...new Set([...ta, ...tb])];
  const vec = (terms: string[]) => vocab.map((v) => terms.filter((t) => t === v).length);
  return cosine(vec(ta), vec(tb));
}

/** Meaning-level similarity from a local embedding model served by Ollama. */
export async function embeddingSimilarity(a: string, b: string): Promise<number> {
  const baseUrl = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434';
  const model = process.env.OLLAMA_EMBED_MODEL ?? 'nomic-embed-text';
  const res = await fetch(`${baseUrl}/api/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: [a, b] }),
  });
  if (!res.ok) throw new Error(`Ollama embed returned ${res.status}`);
  const { embeddings } = (await res.json()) as { embeddings: number[][] };
  return cosine(embeddings[0], embeddings[1]);
}

export type SimilarityBackend = 'lexical' | 'embedding';

export function similarityBackend(): SimilarityBackend {
  return process.env.SIMILARITY_BACKEND === 'embedding' ? 'embedding' : 'lexical';
}

/**
 * Pass thresholds per backend, tuned from real runs (scripts/tune-similarity.mjs):
 * - lexical 0.35: below the lowest mock-model score (0.41).
 * - embedding 0.55: below the lowest score of a factually right answer in the Dec 7
 *   real-model run (0.58 over 93 answers); every answer the judge marked wrong scored
 *   under it. The first guess, 0.80, failed a quarter of the right answers.
 * Re-tune when the chatbot model, embedding model or references change.
 */
export function similarityThreshold(backend: SimilarityBackend): number {
  if (process.env.SIMILARITY_THRESHOLD) return Number(process.env.SIMILARITY_THRESHOLD);
  return backend === 'embedding' ? 0.55 : 0.35;
}

export async function similarity(a: string, b: string): Promise<number> {
  return similarityBackend() === 'embedding' ? embeddingSimilarity(a, b) : lexicalSimilarity(a, b);
}
