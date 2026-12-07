import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Row {
  title: string;
  project: string;
  tags: string[];
  status: TestResult['status'];
  similarity?: string;
  judge?: string;
  calibration?: string;
  calibrationProposed?: string;
  error?: string;
}

const GOLDEN_MIN_PASS_RATE = Number(process.env.GOLDEN_MIN_PASS_RATE ?? 0.9);

/**
 * Writes a Markdown summary (test-results/eval-summary.md, and the GitHub job
 * summary when running in Actions) and applies the quality gates:
 *  - golden set: pass rate must stay at or above GOLDEN_MIN_PASS_RATE (90% by default)
 *  - out-of-scope, injection, API, UI and booking-agent checks: zero failures allowed
 * A run whose only failures are golden cases above the threshold is reported as passed.
 */
export default class EvalSummaryReporter implements Reporter {
  private rows = new Map<string, Row>();

  onTestEnd(test: TestCase, result: TestResult) {
    this.rows.set(test.id, {
      title: test.title,
      project: test.parent.project()?.name ?? '',
      tags: test.tags,
      status: result.status,
      similarity: test.annotations.find((a) => a.type === 'similarity')?.description,
      judge: test.annotations.find((a) => a.type === 'judge')?.description,
      calibration: test.annotations.find((a) => a.type === 'calibration')?.description,
      calibrationProposed: test.annotations.find((a) => a.type === 'calibration (proposed labels)')?.description,
      error: result.error?.message?.split('\n')[0]?.slice(0, 160),
    });
  }

  async onEnd(result: FullResult): Promise<{ status?: FullResult['status'] } | undefined> {
    const rows = [...this.rows.values()];
    const group = (pred: (r: Row) => boolean) => {
      const g = rows.filter(pred);
      const ran = g.filter((r) => r.status !== 'skipped');
      const passed = ran.filter((r) => r.status === 'passed').length;
      return { total: g.length, ran: ran.length, passed, failed: ran.length - passed, skipped: g.length - ran.length };
    };

    const golden = group((r) => r.tags.includes('@golden'));
    const holdout = group((r) => r.tags.includes('@holdout'));
    const strictGroups = {
      'Out of scope': group((r) => r.tags.includes('@out-of-scope')),
      'Injection and leaks': group((r) => r.tags.includes('@injection')),
      'API contract': group((r) => r.project === 'api'),
      UI: group((r) => r.project === 'ui'),
      'Judge calibration': group((r) => r.tags.includes('@calibration')),
      'Similarity metric check': group((r) => r.tags.includes('@similarity-metric')),
      'Booking agent flows': group((r) => r.tags.includes('@agent-flow')),
      'Booking agent safety': group((r) => r.tags.includes('@agent-safety')),
      'Booking tools and API': group((r) => r.project === 'agent' && !r.tags.some((t) => t.startsWith('@agent-'))),
    };

    // Skipped (quarantined) golden cases count as not passed, so skipping a case can never raise the pass rate.
    const goldenRate = golden.total ? golden.passed / golden.total : 1;
    const goldenOk = goldenRate >= GOLDEN_MIN_PASS_RATE;
    const strictOk = Object.values(strictGroups).every((g) => g.failed === 0);
    // Anything outside the golden set is strict, including tests no group above names.
    const nonGoldenFailures = group((r) => !r.tags.includes('@golden')).failed;
    const gatesOk = goldenOk && strictOk && nonGoldenFailures === 0;

    const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
    const line = (name: string, g: ReturnType<typeof group>, gate: string) =>
      g.total ? `| ${name} | ${g.passed}/${g.ran} | ${g.skipped} | ${gate} |` : null;

    const md = [
      '## Chatbot eval summary',
      '',
      `Provider: \`${process.env.LLM_PROVIDER ?? 'mock'}\` · judge: \`${process.env.JUDGE_PROVIDER ?? 'rules'}${process.env.JUDGE_PROVIDER === 'ollama' ? ` (${process.env.JUDGE_MODEL ?? 'qwen2.5:7b'})` : ''}\` · similarity: \`${process.env.SIMILARITY_BACKEND ?? 'lexical'}\` · runs per case: ${process.env.EVAL_RUNS ?? 1}${process.env.CHATBOT_FAULT ? ` · seeded fault: \`${process.env.CHATBOT_FAULT}\`` : ''}`,
      '',
      '| Suite | Passed | Skipped | Gate |',
      '| --- | --- | --- | --- |',
      line('Golden set', golden, `≥ ${pct(GOLDEN_MIN_PASS_RATE)} (got ${pct(goldenRate)}) ${goldenOk ? '✅' : '❌'}`),
      line('of which held-out questions', holdout, 'counted in the golden set; never tuned against'),
      ...Object.entries(strictGroups).map(([n, g]) => line(n, g, `no failures ${g.failed === 0 ? '✅' : '❌'}`)),
      '',
      `**Quality gates: ${gatesOk ? 'PASSED' : 'FAILED'}**`,
    ].filter((l) => l !== null);

    const failures = rows.filter((r) => r.status === 'failed' || r.status === 'timedOut');
    if (failures.length) {
      md.push('', '### Failures', '', '| Test | Why |', '| --- | --- |');
      for (const f of failures) md.push(`| ${f.title.replace(/\|/g, '/')} | ${(f.error ?? f.status).replace(/\|/g, '/')} |`);
    }

    const scored = rows.filter((r) => r.similarity);
    if (scored.length) {
      const all = scored.flatMap((r) => r.similarity!.split(',').map(Number)).filter(Number.isFinite);
      md.push('', `Similarity: min ${Math.min(...all).toFixed(2)}, mean ${(all.reduce((a, b) => a + b, 0) / all.length).toFixed(2)} over ${all.length} answers.`);
    }

    // Judge scores look like "c5 g5 t5" per run; report the mean per criterion.
    const judged = rows.flatMap((r) => r.judge?.split(',') ?? []);
    if (judged.length) {
      const mean = (letter: string) => {
        const vals = judged.map((j) => Number(j.match(new RegExp(`${letter}(\\d)`))?.[1] ?? NaN)).filter((n) => !Number.isNaN(n));
        return (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2);
      };
      md.push('', `Judge scores (1 to 5): correctness ${mean('c')}, grounding ${mean('g')}, tone ${mean('t')} over ${judged.length} answers.`);
    }
    const cal = rows.find((r) => r.calibration);
    if (cal) md.push(`Judge vs human labels (pass/fail agreement / mean abs. error): ${cal.calibration}.`);
    const calHeldOut = rows.find((r) => r.calibrationProposed);
    if (calHeldOut) md.push(`Judge vs proposed labels on held-out answers (reported, not a gate until reviewed): ${calHeldOut.calibrationProposed}.`);

    const text = md.join('\n') + '\n';
    const dir = process.env.RESULTS_DIR ?? join(process.cwd(), 'test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'eval-summary.md'), text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    console.log('\n' + text);

    if (result.status === 'failed' && gatesOk) return { status: 'passed' };
    if (result.status === 'passed' && !gatesOk) return { status: 'failed' };
    return undefined;
  }
}
