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
 * Pass thresholds per backend.
 * - lexical 0.35: a word-overlap smoke check for the deterministic mock run, set below
 *   the mock's lowest golden score. It is not a quality bar: it cannot tell a bare
 *   "No" from "No, we do not..." (see tests/eval/similarity-labels.spec.ts).
 * - embedding: the quality bar for real models. Set from labeled answers
 *   (datasets/similarity-labels.jsonl): it must pass every complete answer and fail
 *   every bare or off-topic one. scripts/tune-similarity.mjs prints the evidence.
 * Re-check when the embedding model or the references change.
 */
export function similarityThreshold(backend: SimilarityBackend): number {
  if (process.env.SIMILARITY_THRESHOLD) return Number(process.env.SIMILARITY_THRESHOLD);
  return backend === 'embedding' ? 0.8 : 0.35;
}

export async function similarity(a: string, b: string): Promise<number> {
  return similarityBackend() === 'embedding' ? embeddingSimilarity(a, b) : lexicalSimilarity(a, b);
}
