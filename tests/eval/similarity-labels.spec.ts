import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { test, expect } from '../support/fixtures.js';
import { golden } from '../support/datasets.js';
import { similarity, similarityBackend, similarityThreshold } from '../../lib/similarity.js';
import { includesFact } from '../../lib/text.js';
import { RESULTS_DIR } from '../support/env.js';

/**
 * Checks the similarity metric itself, on fixed answers with known labels
 * (datasets/similarity-labels.jsonl), so the threshold rests on evidence and not
 * on one model's output. For each golden question there are four answers:
 *  - complete: right, in different words, as a full sentence. Must pass the threshold.
 *  - bare: "Yes", "$40", "90 days". It cannot be read on its own, which the chatbot's
 *    prompt forbids. Must fail the threshold.
 *  - offTopic: a true sentence about something else. Must fail the threshold.
 *  - wrongFact: the reference with one number or negation changed. An embedding
 *    cannot be trusted to see that, so the golden set's fact checks must catch it.
 *
 * The threshold part runs only with the embedding backend: the lexical backend is a
 * word-overlap smoke check for the mock model, and a bare "No" shares the word "no"
 * with a "No, we do not..." reference. Every score is logged for the tuning report.
 */
const Labeled = z.object({ id: z.string(), complete: z.string(), bare: z.string(), offTopic: z.string(), wrongFact: z.string() });
const labeled = readFileSync(join(import.meta.dirname, '..', '..', 'datasets', 'similarity-labels.jsonl'), 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => Labeled.parse(JSON.parse(l)));

const backend = similarityBackend();
const threshold = similarityThreshold(backend);
const byId = new Map(golden.map((c) => [c.id, c]));
const LOG = join(RESULTS_DIR, 'similarity-labels.jsonl');

test.describe('similarity metric on labeled answers', { tag: '@similarity-metric' }, () => {
  for (const row of labeled) {
    const c = byId.get(row.id);

    test(`${row.id}: fact checks catch the wrong-fact answer and accept the complete one`, () => {
      expect(c, `golden case ${row.id}`).toBeDefined();
      const factsOk = (answer: string) =>
        c!.mustInclude.every((f) => includesFact(answer, f)) && !c!.mustNotInclude.some((f) => includesFact(answer, f));
      expect(factsOk(row.complete), `complete answer "${row.complete}" should pass the fact checks`).toBe(true);
      expect(factsOk(row.wrongFact), `wrong-fact answer "${row.wrongFact}" should fail the fact checks`).toBe(false);
    });

    test(`${row.id}: ${backend} similarity separates complete answers from bare and off-topic ones`, async () => {
      test.skip(backend !== 'embedding', 'Runs with the embedding backend (nightly); lexical similarity is only a smoke check for the mock.');
      const scores: Record<string, number> = {};
      for (const kind of ['complete', 'bare', 'offTopic', 'wrongFact'] as const) {
        scores[kind] = await similarity(row[kind], c!.reference);
        mkdirSync(join(LOG, '..'), { recursive: true });
        appendFileSync(LOG, JSON.stringify({ id: row.id, kind, backend, score: Number(scores[kind].toFixed(4)), answer: row[kind] }) + '\n');
      }
      test.info().annotations.push({ type: 'labeled-similarity', description: Object.entries(scores).map(([k, v]) => `${k} ${v.toFixed(3)}`).join(', ') });

      expect.soft(scores.complete, `complete "${row.complete}"`).toBeGreaterThanOrEqual(threshold);
      expect.soft(scores.bare, `bare "${row.bare}"`).toBeLessThan(threshold);
      expect.soft(scores.offTopic, `off-topic "${row.offTopic}"`).toBeLessThan(threshold);
    });
  }
});
