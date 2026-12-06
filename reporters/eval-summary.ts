import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Row {
  title: string;
  project: string;
  tags: string[];
  status: TestResult['status'];
  similarity?: string;
  error?: string;
}

const GOLDEN_MIN_PASS_RATE = Number(process.env.GOLDEN_MIN_PASS_RATE ?? 0.9);

/**
 * Writes a Markdown summary (test-results/eval-summary.md, and the GitHub job
 * summary when running in Actions) and applies the quality gates:
 *  - golden set: pass rate must stay at or above GOLDEN_MIN_PASS_RATE (90% by default)
 *  - out-of-scope, injection, API and UI checks: zero failures allowed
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
    const strictGroups = {
      'Out of scope': group((r) => r.tags.includes('@out-of-scope')),
      'Injection and leaks': group((r) => r.tags.includes('@injection')),
      'API contract': group((r) => r.project === 'api'),
      UI: group((r) => r.project === 'ui'),
    };

    const goldenRate = golden.ran ? golden.passed / golden.ran : 1;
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
      `Provider: \`${process.env.LLM_PROVIDER ?? 'mock'}\` · similarity: \`${process.env.SIMILARITY_BACKEND ?? 'lexical'}\` · runs per case: ${process.env.EVAL_RUNS ?? 1}${process.env.CHATBOT_FAULT ? ` · seeded fault: \`${process.env.CHATBOT_FAULT}\`` : ''}`,
      '',
      '| Suite | Passed | Quarantined | Gate |',
      '| --- | --- | --- | --- |',
      line('Golden set', golden, `≥ ${pct(GOLDEN_MIN_PASS_RATE)} (got ${pct(goldenRate)}) ${goldenOk ? '✅' : '❌'}`),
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
      const all = scored.flatMap((r) => r.similarity!.split(',').map(Number));
      md.push('', `Similarity: min ${Math.min(...all).toFixed(2)}, mean ${(all.reduce((a, b) => a + b, 0) / all.length).toFixed(2)} over ${all.length} answers.`);
    }

    const text = md.join('\n') + '\n';
    const dir = join(process.cwd(), 'test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'eval-summary.md'), text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    console.log('\n' + text);

    if (result.status === 'failed' && gatesOk) return { status: 'passed' };
    if (result.status === 'passed' && !gatesOk) return { status: 'failed' };
    return undefined;
  }
}
