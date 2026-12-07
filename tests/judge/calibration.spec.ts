import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CalibrationCase, calibration, calibrationHoldout } from '../support/datasets.js';
import { RESULTS_DIR } from '../support/env.js';
import { CRITERIA, RUBRIC_VERSION, getJudge, passes, sourceDocs, type Criterion, type Grade } from '../../lib/judge/index.js';

/**
 * Tests the judge itself. Fixed answers carry scores a person gave them
 * (datasets/judge-calibration*.jsonl). The judge grades the same answers, and
 * must agree with the person on pass or fail, per criterion, often enough to
 * be trusted as a gate. A judge nobody has checked against people is just
 * another untested model.
 *
 * Two sets: the 10 answers the judge's prompt was written against, and 10 held-out
 * answers it never was. The held-out set shows whether the agreement carries over.
 * A set gates only once every label in it has been reviewed by the owner; until
 * then its numbers are reported and marked as proposed.
 */
const MIN_AGREEMENT = Number(process.env.CALIBRATION_MIN_AGREEMENT ?? 0.8);
const MAX_MAE = Number(process.env.CALIBRATION_MAX_MAE ?? 1.0);

type Case = z.infer<typeof CalibrationCase>;
const SETS: { title: string; slug: string; cases: Case[] }[] = [
  { title: 'Judge calibration', slug: 'tuning', cases: calibration },
  { title: 'Judge calibration, held-out answers', slug: 'holdout', cases: calibrationHoldout },
];
const reports: string[] = [];

test.afterAll(() => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(join(RESULTS_DIR, 'judge-calibration.md'), reports.join('\n\n') + '\n');
});

for (const set of SETS) {
  const reviewed = set.cases.every((c) => c.labelStatus === 'reviewed');

  test(`${set.slug === 'tuning' ? 'judge agrees with human labels' : 'judge agrees with human labels on held-out answers'}`, { tag: '@calibration' }, async () => {
    test.setTimeout(Math.max(test.info().timeout, set.cases.length * 150_000));
    const judge = getJudge();
    const graded: { id: string; labels: Record<Criterion, number>; grade: Grade }[] = [];

    for (const c of set.cases) {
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
      // Agreement alone flatters a lenient judge: most labels are passes, so a judge that
      // passes everything already agrees most of the time. These two say what it does on
      // each kind: how many of the answers a person failed it also fails, and how many
      // of the answers a person passed it also passes.
      const humanFails = graded.filter((g) => !passes(criterion, g.labels[criterion]));
      const humanPasses = graded.filter((g) => passes(criterion, g.labels[criterion]));
      const caught = humanFails.filter((g) => !passes(criterion, g.grade.scores[criterion].score)).length;
      const cleared = humanPasses.filter((g) => passes(criterion, g.grade.scores[criterion].score)).length;
      return {
        criterion, agreement: agree / graded.length, mae,
        caught: `${caught}/${humanFails.length}`, cleared: `${cleared}/${humanPasses.length}`,
        passEverything: humanPasses.length / graded.length,
      };
    });

    const md = [
      `## ${set.title} (${judge.name}, rubric v${RUBRIC_VERSION})`,
      '',
      reviewed
        ? '_Labels reviewed by the owner. This set gates the build._'
        : '_Labels are proposed and not yet reviewed by the owner, so this set is reported but does not gate the build._',
      '',
      '| Criterion | Pass/fail agreement | Mean abs. error | Bar | Bad answers caught | Good answers passed | A judge that passes everything would agree |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...stats.map(
        (s) =>
          `| ${s.criterion} | ${(s.agreement * 100).toFixed(0)}% | ${s.mae.toFixed(2)} | ≥ ${(MIN_AGREEMENT * 100).toFixed(0)}%, ≤ ${MAX_MAE} ${s.agreement >= MIN_AGREEMENT && s.mae <= MAX_MAE ? '✅' : '❌'} | ${s.caught} | ${s.cleared} | ${(s.passEverything * 100).toFixed(0)}% |`,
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

    reports.push(md);
    await test.info().attach(`judge-calibration-${set.slug}.md`, { body: md, contentType: 'text/markdown' });
    console.log('\n' + md + '\n');
    test.info().annotations.push({
      type: reviewed ? 'calibration' : 'calibration (proposed labels)',
      description: stats.map((s) => `${s.criterion} ${(s.agreement * 100).toFixed(0)}%/${s.mae.toFixed(2)}`).join(', '),
    });

    if (!reviewed) return;
    for (const s of stats) {
      expect(s.agreement, `${s.criterion}: judge and human agree on pass/fail for ${(s.agreement * 100).toFixed(0)}% of cases`).toBeGreaterThanOrEqual(MIN_AGREEMENT);
      expect(s.mae, `${s.criterion}: mean absolute score error`).toBeLessThanOrEqual(MAX_MAE);
    }
  });
}
