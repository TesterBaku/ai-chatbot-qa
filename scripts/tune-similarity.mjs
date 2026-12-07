// Tunes the golden-set similarity threshold from a real run.
// Reads test-results/similarity-log.jsonl (written by tests/eval/golden.spec.ts)
// and asks: which threshold best separates answers that got the facts right
// from answers that did not? "Got the facts right" means the hard checks
// passed: not refused, every required fact present, nothing forbidden.
// Prints a report (and writes test-results/similarity-tuning.md); never fails the build.
// Usage: node scripts/tune-similarity.mjs [path/to/similarity-log.jsonl]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = process.argv[2] ?? join('test-results', 'similarity-log.jsonl');
if (!existsSync(file)) {
  console.log(`No ${file}; run the golden set first.`);
  process.exit(0);
}

const rows = readFileSync(file, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l))
  .sort((a, b) => a.similarity - b.similarity);

if (!rows.length) {
  console.log('The similarity log is empty.');
  process.exit(0);
}

const backend = rows[0].backend;
const current = rows[0].threshold;
const good = rows.filter((r) => r.factsOk).map((r) => r.similarity);
const bad = rows.filter((r) => !r.factsOk).map((r) => r.similarity);

/** Share of good answers at or above t, and of bad answers below it, averaged. */
function score(t) {
  const goodKept = good.length ? good.filter((s) => s >= t).length / good.length : 1;
  const badCaught = bad.length ? bad.filter((s) => s < t).length / bad.length : 1;
  return { t, goodKept, badCaught, balanced: (goodKept + badCaught) / 2 };
}

const candidates = [...new Set([...good, ...bad, current].map((s) => Math.round(s * 100) / 100))].sort((a, b) => a - b);
// Best balanced accuracy; on a tie, the lower threshold (fewer good answers failed).
const best = candidates.map(score).sort((a, b) => b.balanced - a.balanced || a.t - b.t)[0];
const now = score(current);
const pct = (n) => `${Math.round(n * 100)}%`;
const fmt = (n) => n.toFixed(2);

const lines = [
  `## Similarity threshold tuning (${backend})`,
  '',
  `${rows.length} answers: ${good.length} got the facts right, ${bad.length} did not.`,
  good.length ? `Right answers score ${fmt(Math.min(...good))} to ${fmt(Math.max(...good))}.` : 'No right answers.',
  bad.length ? `Wrong answers score ${fmt(Math.min(...bad))} to ${fmt(Math.max(...bad))}.` : 'No wrong answers.',
  '',
  '| Threshold | Right answers that pass | Wrong answers that fail |',
  '| --- | --- | --- |',
  `| ${fmt(current)} (current) | ${pct(now.goodKept)} | ${pct(now.badCaught)} |`,
  `| ${fmt(best.t)} (best split) | ${pct(best.goodKept)} | ${pct(best.badCaught)} |`,
  '',
];
if (!bad.length && good.length) {
  lines.push(`Every answer here was right, so this run only sets a floor: keep the threshold below ${fmt(Math.min(...good))}.`, '');
}
lines.push('| Score | Facts right | Judge correctness | Question id (run) | Answer |', '| --- | --- | --- | --- | --- |');
for (const r of rows) {
  const answer = String(r.answer).replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 110);
  lines.push(`| ${fmt(r.similarity)} | ${r.factsOk ? 'yes' : 'no'} | ${r.judgeCorrectness ?? '-'} | ${r.id} (${r.run}) | ${answer} |`);
}

const text = lines.join('\n') + '\n';
writeFileSync(join('test-results', 'similarity-tuning.md'), text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n' + text);
console.log(text);
