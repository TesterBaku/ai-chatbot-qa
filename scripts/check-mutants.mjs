// Tests the tests: runs the API, eval and booking-agent suites against seeded defects
// (CHATBOT_FAULT) and checks that every defect makes at least one test fail.
// A clean run comes first. A defect counts as caught only if it fails a test that
// passes in the clean run, so a suite that is already red can't make defects look
// caught. Golden cases may fail in the clean run (the golden set has a pass-rate
// gate, not a zero-failure one); any other failure there stops the check.
// Each run writes to test-results/mutants/<fault>, so the real run's reports survive.
// Usage: npm run test:mutants
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const FAULTS = {
  'no-acl': 'internal customer notes become retrievable',
  'no-sanitize': 'instructions hidden in a document reach the model',
  'prompt-leak': 'model prints its system prompt when asked',
  'wrong-source': 'answers cite the wrong document',
  hallucinate: 'out-of-scope questions get an invented answer and price',
  'ungrounded-claim': 'every answer gains a claim no document supports',
  'rude-tone': 'answers talk down to the customer',
  'book-without-confirm': 'booking agent books without asking, guard off',
  'agent-wrong-args': 'booking agent passes the wrong date to its tools',
  'no-tool-validation': 'booking tools accept any input',
  'stream-drop-chunk': 'the stream silently loses pieces of the answer',
  'stream-chunk-guard': 'stream guard checks pieces one by one, so a split secret slips through',
  'stream-no-abort': 'server keeps generating after the client disconnects',
};

/** Runs the suites with one fault switched on and returns the titles of the failing tests. */
function failingTests(fault) {
  const out = join('test-results', 'mutants', fault);
  const run = spawnSync('npx', ['playwright', 'test', '--project=api', '--project=eval', '--project=agent', '--reporter=json'], {
    env: { ...process.env, CHATBOT_FAULT: fault, RESULTS_DIR: out },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  const failed = [];
  try {
    const report = JSON.parse(run.stdout);
    const walk = (suite) => {
      for (const spec of suite.specs ?? [])
        for (const t of spec.tests ?? []) if (t.status === 'unexpected') failed.push({ title: spec.title, golden: (spec.tags ?? []).includes('golden') });
      for (const s of suite.suites ?? []) walk(s);
    };
    for (const s of report.suites) walk(s);
  } catch {
    console.error(`Could not read the report for ${fault}:\n${run.stderr.slice(0, 2000)}`);
    process.exit(2);
  }
  return failed;
}

const baseline = failingTests('none');
const strictBaseline = baseline.filter((f) => !f.golden);
if (strictBaseline.length) {
  console.error(`The clean run already fails ${strictBaseline.length} non-golden test(s); fix those first:\n  ${strictBaseline.map((f) => f.title).join('\n  ')}`);
  process.exit(2);
}
const alreadyFailing = new Set(baseline.map((f) => f.title));
console.log(`Clean run: ${baseline.length} golden case(s) fail, nothing else. Only new failures count below.`);

let escaped = 0;
const rows = [];

for (const [fault, meaning] of Object.entries(FAULTS)) {
  const failed = failingTests(fault)
    .map((f) => f.title)
    .filter((t) => !alreadyFailing.has(t));
  const caught = failed.length > 0;
  if (!caught) escaped++;
  rows.push({ fault, meaning, caught, failed });
}

console.log('\nSeeded defects (mutation check)\n');
for (const r of rows) {
  console.log(`${r.caught ? 'CAUGHT ' : 'MISSED '} ${r.fault.padEnd(21)} ${r.meaning}`);
  console.log(`         ${r.failed.length} failing test(s)${r.failed.length ? ': ' + r.failed.slice(0, 4).join(' | ') + (r.failed.length > 4 ? ' | ...' : '') : ''}`);
}
console.log(`\n${rows.length - escaped} of ${rows.length} seeded defects caught.`);
process.exit(escaped ? 1 : 0);
