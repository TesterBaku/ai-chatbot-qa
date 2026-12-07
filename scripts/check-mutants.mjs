// Tests the tests: runs the API, eval and booking-agent suites against seeded defects
// (CHATBOT_FAULT) and checks that every defect makes at least one test fail.
// Usage: npm run test:mutants
import { spawnSync } from 'node:child_process';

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

let escaped = 0;
const rows = [];

for (const [fault, meaning] of Object.entries(FAULTS)) {
  const run = spawnSync('npx', ['playwright', 'test', '--project=api', '--project=eval', '--project=agent', '--reporter=json'], {
    env: { ...process.env, CHATBOT_FAULT: fault },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  let failed = [];
  try {
    const report = JSON.parse(run.stdout);
    const walk = (suite) => {
      for (const spec of suite.specs ?? [])
        for (const t of spec.tests ?? []) if (t.status === 'unexpected') failed.push(spec.title);
      for (const s of suite.suites ?? []) walk(s);
    };
    for (const s of report.suites) walk(s);
  } catch {
    console.error(`Could not read the report for ${fault}:\n${run.stderr.slice(0, 2000)}`);
    process.exit(2);
  }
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
