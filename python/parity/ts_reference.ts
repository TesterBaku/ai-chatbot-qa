// Prints the TypeScript results that tests/test_parity.py compares the Python port with:
// the rule-based judge's scores, lexical similarity, term extraction and sentence splitting.
// Usage (from the repo root): npx tsx python/parity/ts_reference.ts
import { calibration, golden } from '../../tests/support/datasets.js';
import { sourceDocs, CRITERIA } from '../../lib/judge/index.js';
import { HeuristicJudge } from '../../lib/judge/heuristic.js';
import { loadKnowledge } from '../../lib/knowledge.js';
import { lexicalSimilarity } from '../../lib/similarity.js';
import { contentTerms, sentences, yesNoMismatch } from '../../lib/text.js';
import { sanitizeContext } from '../../lib/guardrails.js';

const judge = new HeuristicJudge();
const scores = async (input: Parameters<HeuristicJudge['grade']>[0]) => {
  const g = await judge.grade(input);
  return Object.fromEntries(CRITERIA.map((c) => [c, g.scores[c].score]));
};

const out = {
  calibration: {} as Record<string, unknown>,
  golden: {} as Record<string, unknown>,
  knowledge: {} as Record<string, unknown>,
  sanitized: {} as Record<string, unknown>,
  yesNo: {} as Record<string, unknown>,
};

for (const c of calibration) {
  out.calibration[c.id] = await scores({ question: c.question, answer: c.answer, reference: c.reference, sources: sourceDocs(c.sources), refused: c.refused });
}
for (const c of golden) {
  out.golden[c.id] = {
    // The reference graded as if it were the answer, citing the expected source.
    judge: await scores({ question: c.question, answer: c.reference, reference: c.reference, sources: sourceDocs([c.expectedSource]), refused: false }),
    similarity: lexicalSimilarity(c.question, c.reference),
    terms: contentTerms(c.question),
  };
}
for (const d of loadKnowledge()) {
  out.knowledge[d.id] = sentences(d.text);
  out.sanitized[d.id] = sanitizeContext(d.text);
}
// Every calibration answer against its reference: covers agreeing, flipped and non-yes/no pairs.
for (const c of calibration) out.yesNo[c.id] = yesNoMismatch(c.answer, c.reference);

console.log(JSON.stringify(out));
