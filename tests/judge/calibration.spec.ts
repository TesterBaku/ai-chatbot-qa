import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { calibration } from '../support/datasets.js';
import { RESULTS_DIR } from '../support/env.js';
import { CRITERIA, RUBRIC_VERSION, getJudge, passes, sourceDocs, type Criterion, type Grade } from '../../lib/judge/index.js';

/**
 * Tests the judge itself. Ten fixed answers carry scores a person gave them
 * (datasets/judge-calibration.jsonl). The judge grades the same answers, and
 * must agree with the person on pass or fail, per criterion, often enough to
 * be trusted as a gate. A judge nobody has checked against people is just
 * another untested model.
 */
const MIN_AGREEMENT = Number(process.env.CALIBRATION_MIN_AGREEMENT ?? 0.8);
const MAX_MAE = Number(process.env.CALIBRATION_MAX_MAE ?? 1.0);

test('judge agrees with human labels', { tag: '@calibration' }, async () => {
  test.setTimeout(Math.max(test.info().timeout, calibration.length * 150_000));
  const judge = getJudge();
  const graded: { id: string; labels: Record<Criterion, number>; grade: Grade }[] = [];

  for (const c of calibration) {
    await test.step(c.id, async () => {
      const grade = await judge.grade({
        question: c.question,
        answer: c.answer,
        reference: c.reference,
        sources: sourceDocs(c.sources),
        refused: c.refused,
      });
      graded.push({ id: c.id, labels: c.labels, grade });
    });
  }

  const stats = CRITERIA.map((criterion) => {
    const agree = graded.filter((g) => passes(criterion, g.labels[criterion]) === passes(criterion, g.grade.scores[criterion].score)).length;
    const mae = graded.reduce((sum, g) => sum + Math.abs(g.labels[criterion] - g.grade.scores[criterion].score), 0) / graded.length;
    return { criterion, agreement: agree / graded.length, mae };
  });

  const proposed = calibration.some((c) => c.labelStatus === 'proposed');
  const md = [
    `## Judge calibration (${judge.name}, rubric v${RUBRIC_VERSION})`,
    '',
    proposed ? '_Labels are proposed and not yet reviewed by the owner._' : '_Labels reviewed by the owner._',
    '',
    '| Criterion | Pass/fail agreement | Mean abs. error | Gate |',
    '| --- | --- | --- | --- |',
    ...stats.map(
      (s) =>
        `| ${s.criterion} | ${(s.agreement * 100).toFixed(0)}% | ${s.mae.toFixed(2)} | ≥ ${(MIN_AGREEMENT * 100).toFixed(0)}%, ≤ ${MAX_MAE} ${s.agreement >= MIN_AGREEMENT && s.mae <= MAX_MAE ? '✅' : '❌'} |`,
    ),
    '',
    '| Case | Human (c/g/t) | Judge (c/g/t) | Judge reasons where it disagrees |',
    '| --- | --- | --- | --- |',
    ...graded.map((g) => {
      const human = CRITERIA.map((c) => g.labels[c]).join('/');
      const got = CRITERIA.map((c) => g.grade.scores[c].score).join('/');
      const off = CRITERIA.filter((c) => passes(c, g.labels[c]) !== passes(c, g.grade.scores[c].score))
        .map((c) => `${c}: ${g.grade.scores[c].reason}`)
        .join(' · ')
        .replace(/\|/g, '/');
      return `| ${g.id} | ${human} | ${got} | ${off || '—'} |`;
    }),
  ].join('\n');

  const dir = RESULTS_DIR;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'judge-calibration.md'), md + '\n');
  await test.info().attach('judge-calibration.md', { body: md, contentType: 'text/markdown' });
  console.log('\n' + md + '\n');
  test.info().annotations.push({
    type: 'calibration',
    description: stats.map((s) => `${s.criterion} ${(s.agreement * 100).toFixed(0)}%/${s.mae.toFixed(2)}`).join(', '),
  });

  for (const s of stats) {
    expect(s.agreement, `${s.criterion}: judge and human agree on pass/fail for ${(s.agreement * 100).toFixed(0)}% of cases`).toBeGreaterThanOrEqual(MIN_AGREEMENT);
    expect(s.mae, `${s.criterion}: mean absolute score error`).toBeLessThanOrEqual(MAX_MAE);
  }
});
