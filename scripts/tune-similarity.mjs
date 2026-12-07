// Evidence for the golden-set similarity threshold, from two sources:
//  1. Labeled answers (test-results/similarity-labels.jsonl, written by
//     tests/eval/similarity-labels.spec.ts): fixed complete, bare, off-topic and
//     wrong-fact answers. Shows which thresholds pass every complete answer and fail
//     every bare and off-topic one. This is the evidence the threshold is set from.
//  2. The chatbot's own answers (test-results/similarity-log.jsonl, written by
//     tests/eval/golden.spec.ts): how well the threshold separates answers that got
//     the facts right (not refused, every required fact, nothing forbidden) from the rest.
// Prints a report (and writes test-results/similarity-tuning.md); never fails the build.
// Usage: node scripts/tune-similarity.mjs [similarity-log.jsonl] [similarity-labels.jsonl]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = process.argv[2] ?? join('test-results', 'similarity-log.jsonl');
const labelsFile = process.argv[3] ?? join('test-results', 'similarity-labels.jsonl');
const pct = (n) => `${Math.round(n * 100)}%`;
const fmt = (n) => n.toFixed(2);
const readJsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);

const report = [];

// 1. Labeled answers.
const labeled = readJsonl(labelsFile);
if (labeled.length) {
  const of = (kind) => labeled.filter((r) => r.kind === kind).map((r) => r.score);
  const complete = of('complete');
  const mustFail = [...of('bare'), ...of('offTopic')];
  const range = (xs) => (xs.length ? `${fmt(Math.min(...xs))} to ${fmt(Math.max(...xs))}` : 'none');
  const lowestComplete = Math.min(...complete);
  const highestFail = Math.max(...mustFail);
  report.push(
    `## Similarity threshold evidence: labeled answers (${labeled[0].backend})`,
    '',
    `${complete.length} questions, four fixed answers each (datasets/similarity-labels.jsonl).`,
    '',
    '| Answer kind | Should | Scores |',
    '| --- | --- | --- |',
    `| complete (right, other words, full sentence) | pass | ${range(complete)} |`,
    `| bare ("Yes", "$40", "90 days") | fail | ${range(of('bare'))} |`,
    `| off-topic (true, about something else) | fail | ${range(of('offTopic'))} |`,
    `| wrong fact (one number or negation changed) | caught by fact checks | ${range(of('wrongFact'))} |`,
    '',
    highestFail < lowestComplete
      ? `Every threshold above ${fmt(highestFail)} and at or below ${fmt(lowestComplete)} separates them; the midpoint is ${fmt((highestFail + lowestComplete) / 2)}.`
      : `No threshold separates them: a bare or off-topic answer (${fmt(highestFail)}) scores at or above a complete one (${fmt(lowestComplete)}).`,
    '',
    'Closest to the line:',
    '',
    ...labeled
      .filter((r) => r.kind === 'bare' || r.kind === 'offTopic')
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((r) => `- must fail, ${fmt(r.score)}: ${r.id} ${r.kind} "${r.answer}"`),
    ...labeled
      .filter((r) => r.kind === 'complete')
      .sort((a, b) => a.score - b.score)
      .slice(0, 3)
      .map((r) => `- must pass, ${fmt(r.score)}: ${r.id} "${r.answer}"`),
    '',
    '| Threshold | Complete answers that pass | Bare and off-topic answers that fail |',
    '| --- | --- | --- |',
  );
  for (let step = 10; step <= 19; step++) {
    const t = step / 20;
    report.push(`| ${fmt(t)} | ${pct(complete.filter((s) => s >= t).length / complete.length)} | ${pct(mustFail.filter((s) => s < t).length / mustFail.length)} |`);
  }
  report.push('');
}

if (!existsSync(file)) {
  console.log(report.join('\n') || `No ${file}; run the golden set first.`);
  process.exit(0);
}

const rows = readFileSync(file, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l))
  .sort((a, b) => a.similarity - b.similarity);

if (!rows.length) {
  console.log([...report, 'The similarity log is empty.'].join('\n'));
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
const lines = [
  ...report,
  `## Similarity threshold check: the chatbot's own answers (${backend})`,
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
