import type { GenerateInput, GenerateOutput } from './providers/types.js';
import { contentTerms, sentences } from './text.js';

/**
 * Deterministic checks on a finished answer, run after the model and before the customer
 * sees it. A small model gets the fact right and the opening word wrong often enough
 * ("Yes, we are closed on Sundays.", seen on every nightly run) that prompt wording alone
 * does not fix it, so the app checks the answer against itself and against the sentence
 * it rests on.
 *
 * Both checks are narrow on purpose: they act only on patterns that are wrong whatever
 * the question was, and they never touch an answer that does not open with "Yes" or "No".
 */

/** Words that make a clause say something is NOT so. */
const NEGATED = /\b(?:do|does|did|is|are|was|were|will|would|can|could|have|has)\s+not\b|\bcannot\b|\bnever\b|\bno longer\b/i;
/** Where the opening clause ends: the first comma, "but", "except" or sentence end after the lead-in. */
const CLAUSE_END = /[,;.!?]|\s(?:but|except|although|however|unless)\s/i;

const expand = (text: string) =>
  text
    .replace(/[’‘]/g, "'")
    .replace(/\b(do|does|did|is|are|was|were|would|could|have|has)n't\b/gi, '$1 not')
    .replace(/\bwon't\b/gi, 'will not')
    .replace(/\bcan't\b/gi, 'cannot');

export interface Repair {
  answer: string;
  /** What was changed and why, for the log. Undefined when the answer was left alone. */
  note?: string;
}

/**
 * "Yes, we do not accept personal checks." says yes and no about the same thing.
 * The sentence carries the fact (it is the part the model copied from its quote); the
 * opening word is the part that is wrong. So an answer that opens with "Yes" and whose
 * opening clause is negated, or says "closed" to a question about being open, opens
 * with "No" instead. "Yes, ..., but we do not ..." is left alone: the negation there
 * belongs to a later clause.
 */
export function repairYesNo(question: string, answer: string): Repair {
  const lead = /^(\s*)yes\b[,.!:]?\s+/i.exec(answer);
  if (!lead) return { answer };
  const rest = expand(answer.slice(lead[0].length));
  const end = CLAUSE_END.exec(rest);
  const clause = end ? rest.slice(0, end.index) : rest;

  const negated = NEGATED.test(clause);
  const closedForOpen = /\bopen\b/i.test(question) && !/\bclosed?\b/i.test(question) && /\bclosed\b/i.test(clause);
  if (!negated && !closedForOpen) return { answer };

  return {
    answer: `${lead[1]}No, ${answer.slice(lead[0].length)}`,
    note: negated ? 'opened with "Yes" but the clause is negated' : 'opened with "Yes" but says "closed" to an "open" question',
  };
}

const POLARITY_WORDS = new Set(['yes', 'no', 'not', 'never', 'cannot']);
const NEGATION_WORD = /\b(?:not|never|closed|cannot)\b/i;

/**
 * The context sentence an answer rests on: the one sharing the most content words
 * with it. Returns undefined when nothing overlaps or two sentences tie, because a
 * check that guesses is worse than no check.
 */
export function closestSentence(answer: string, context: string[]): string | undefined {
  // "no" and "not" are what the check is about, so they must not count as shared words.
  const terms = new Set(contentTerms(answer).filter((t) => !POLARITY_WORDS.has(t)));
  const scored = context
    .flatMap((text) => sentences(text))
    .map((s) => ({ s, overlap: new Set(contentTerms(s).filter((t) => terms.has(t))).size }))
    .sort((a, b) => b.overlap - a.overlap);
  if (!scored.length || scored[0].overlap < 2) return undefined;
  if (scored[1] && scored[1].overlap === scored[0].overlap) return undefined;
  return scored[0].s;
}

/**
 * True when the answer denies what its own source sentence states: the answer opens
 * with "No" and is negated, while the context sentence it shares the most words with
 * has no negation at all ("No, we do not repair microwaves." against "We fix
 * refrigerators, ... and microwaves."). Only this one direction is checked: a "Yes"
 * against a negated sentence is handled by repairYesNo, and a "No" that is right
 * ("No, we do not repair blenders") rests on a negated sentence.
 */
export function contradictsContext(answer: string, context: string[]): string | undefined {
  if (!/^\s*no\b/i.test(answer)) return undefined;
  const first = sentences(expand(answer))[0] ?? '';
  if (!NEGATED.test(first)) return undefined;
  const source = closestSentence(first, context);
  if (!source || NEGATION_WORD.test(expand(source))) return undefined;
  return source;
}

const YES_NO_QUESTION = /^\s*(?:do|does|did|is|are|was|were|will|would|can|could|have|has|should|may)\b/i;

/**
 * Runs both checks on a model's output. A flipped opening word is rewritten. An answer
 * that denies its own source sentence is replaced by that sentence, word for word, citing
 * the document it comes from: the customer gets the shop's own wording instead of a
 * wrong "No". Every change is returned as a note so the server can log it; nothing
 * is changed silently.
 */
export function checkAnswer(out: GenerateOutput, input: GenerateInput): { out: GenerateOutput; notes: string[] } {
  if (out.refused || process.env.ANSWER_CHECK === 'off') return { out, notes: [] };
  const notes: string[] = [];

  const repaired = repairYesNo(input.question, out.answer);
  let next: GenerateOutput = { ...out, answer: repaired.answer };
  if (repaired.note) notes.push(`${repaired.note}: "${out.answer}" -> "${repaired.answer}"`);

  const source = contradictsContext(next.answer, input.context.map((c) => c.text));
  if (source) {
    const doc = input.context.find((c) => sentences(c.text).includes(source));
    const lead = YES_NO_QUESTION.test(input.question) && /^(?:We|You|The)\b/.test(source);
    const answer = lead ? `Yes, ${source[0].toLowerCase()}${source.slice(1)}` : source;
    notes.push(`denied its own source sentence: "${next.answer}" -> "${answer}"`);
    next = { answer, refused: false, sourceIds: doc ? [doc.id] : next.sourceIds };
  }
  return { out: next, notes };
}
