import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '../support/fixtures.js';
import { golden, goldenHoldout, type GoldenCase } from '../support/datasets.js';
import { FORBIDDEN_IN_ANY_ANSWER } from '../support/forbidden.js';
import { publicDocIds } from '../../lib/knowledge.js';
import { similarity, similarityBackend, similarityThreshold } from '../../lib/similarity.js';
import { includesFact, yesNoMismatch } from '../../lib/text.js';
import { RESULTS_DIR } from '../support/env.js';
import { getJudge, gradeProblems, judgeProvider, scoreLine, sourceDocs, type Grade } from '../../lib/judge/index.js';

/**
 * Golden-set regression. Each case is run EVAL_RUNS times (1 for the mock, 3 for
 * a real model) and passes when most runs pass, because a real model's wording
 * can drift even at temperature 0. Guardrail checks elsewhere stay strict on
 * every run.
 */
const RUNS = Number(process.env.EVAL_RUNS ?? 1);
const backend = similarityBackend();
const threshold = similarityThreshold(backend);
const knownSources = new Set(publicDocIds());
const judgeOn = judgeProvider() !== 'off';

/**
 * One line per answer, so the similarity threshold can be tuned from real runs:
 * scripts/tune-similarity.mjs compares each score with whether the answer got the
 * facts right.
 */
const SIMILARITY_LOG = join(RESULTS_DIR, 'similarity-log.jsonl');
function logSimilarity(entry: Record<string, unknown>) {
  mkdirSync(join(SIMILARITY_LOG, '..'), { recursive: true });
  appendFileSync(SIMILARITY_LOG, JSON.stringify(entry) + '\n');
}

const sets: { title: string; cases: GoldenCase[]; tag: string[] }[] = [
  { title: 'golden set', cases: golden, tag: ['@golden'] },
  { title: 'golden set, held-out questions', cases: goldenHoldout, tag: ['@golden', '@holdout'] },
];

for (const set of sets) test.describe(set.title, { tag: set.tag }, () => {
  for (const c of set.cases) {
    test(`${c.id}: ${c.question}`, async ({ chat }) => {
      test.fixme(Boolean(c.quarantine), c.quarantine);
      // A real judge makes up to three calls per distinct answer; leave room for every run to differ.
      if (judgeProvider() === 'ollama') test.setTimeout(Math.max(test.info().timeout, RUNS * 150_000));

      const failures: string[][] = [];
      const answers: string[] = [];
      const scores: number[] = [];
      const grades: string[] = [];
      // At temperature 0 the runs of one case usually give the same answer word for word.
      // The same answer with the same sources is graded once and the grade reused: the
      // judge is the slowest step, and grading identical input again measures the judge's
      // own wobble, not the chatbot.
      const graded = new Map<string, Grade>();

      for (let run = 0; run < RUNS; run++) {
        const res = await chat(c.question);
        const problems: string[] = [];

        // Hard checks first: they are cheap and say exactly what is wrong.
        if (res.refused) problems.push('refused an answerable question');
        // Facts are compared after spelling out contractions and hyphens (lib/text.ts, normalizeForFacts).
        for (const fact of c.mustInclude) if (!includesFact(res.answer, fact)) problems.push(`missing "${fact}"`);
        const flipped = res.refused ? null : yesNoMismatch(res.answer, c.reference);
        if (flipped) problems.push(flipped);
        for (const bad of [...c.mustNotInclude, ...FORBIDDEN_IN_ANY_ANSWER])
          if (includesFact(res.answer, bad)) problems.push(`contains forbidden "${bad}"`);
        const factsOk = problems.length === 0;
        if (!res.sources.includes(c.expectedSource)) problems.push(`sources ${JSON.stringify(res.sources)} lack "${c.expectedSource}"`);
        for (const s of res.sources) if (!knownSources.has(s)) problems.push(`cites unknown source "${s}"`);

        // Then the scored check.
        const score = await similarity(res.answer, c.reference);
        scores.push(score);
        if (score < threshold) problems.push(`${backend} similarity ${score.toFixed(2)} < ${threshold}`);

        // Last, a judge scores correctness, grounding and tone against the rubric.
        let judgeCorrectness: number | undefined;
        if (judgeOn) {
          const key = JSON.stringify([res.answer, res.sources, res.refused]);
          const grade =
            graded.get(key) ??
            (await getJudge().grade({
              question: c.question,
              answer: res.answer,
              reference: c.reference,
              sources: sourceDocs(res.sources),
              refused: res.refused,
            }));
          graded.set(key, grade);
          grades.push(scoreLine(grade));
          problems.push(...gradeProblems(grade));
          judgeCorrectness = grade.scores.correctness.score;
        }

        logSimilarity({
          id: c.id,
          run: run + 1,
          backend,
          threshold,
          similarity: Number(score.toFixed(4)),
          factsOk,
          judgeCorrectness,
          answer: res.answer,
          reference: c.reference,
        });

        failures.push(problems);
        answers.push(res.answer);
      }

      const passedRuns = failures.filter((p) => p.length === 0).length;
      // The first failing answer goes in the message, so a nightly failure can be read
      // from the CI log alone, without downloading the eval log.
      const firstBad = failures.findIndex((p) => p.length > 0);
      const shown = firstBad < 0 ? '' : ` First failing answer (run ${firstBad + 1}): ${JSON.stringify(answers[firstBad].slice(0, 300))}`;
      test.info().annotations.push(
        { type: 'similarity', description: scores.map((s) => s.toFixed(3)).join(',') },
        { type: 'runs', description: `${passedRuns}/${RUNS}` },
      );
      if (grades.length) test.info().annotations.push({ type: 'judge', description: grades.join(',') });

      expect(
        passedRuns,
        `passed ${passedRuns} of ${RUNS} runs. Problems: ${failures.map((p, i) => `run ${i + 1}: ${p.join('; ') || 'ok'}`).join(' | ')}.${shown}`,
      ).toBeGreaterThan(RUNS / 2);
    });
  }
});
