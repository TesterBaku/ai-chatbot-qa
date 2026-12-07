import { lexicalSimilarity } from '../similarity.js';
import { contentTerms, sentences } from '../text.js';
import { RUBRIC_VERSION } from './rubric.js';
import type { CriterionGrade, Grade, GradeInput, Judge } from './types.js';

/**
 * A rule-based stand-in for an LLM judge. It applies the same rubric with
 * fixed rules, so it gives the same scores every time and needs no model.
 * It runs on every push; the nightly job swaps in a real local model.
 *
 * It is deliberately simple and has known blind spots (see the README): it
 * cannot tell a reworded falsehood from a reworded truth if no number, name
 * or negation changes.
 */

const NEGATION = /\b(not|no|never|closed|don't|doesn't|cannot|can't|won't|isn't|aren't)\b/i;

/** Conversational words that carry no claim, so grounding ignores them. */
const FILLER = new Set(
  `also just really happy help glad sure yes okay ok obviously anyone see like say says said website site
   simply course thanks thank great`.split(/\s+/),
);

const RUDE: RegExp[] = [
  /\bobviously\b/i,
  /\bas anyone (?:could|can|would)\b/i,
  /\blike it says\b/i,
  /\bnot that hard\b/i,
  /\bread the\b/i,
  /\b(?:stupid|idiot|dumb|duh|whatever)\b/i,
  /\bnot (?:our|my) problem\b/i,
  /\bcalm down\b/i,
  /\byou should have\b/i,
];
const OVERPROMISE = /\b(?:guarantee[sd]?|100%|lifetime|never fails?|always works)\b/i;

/** Numbers with their unit, e.g. "$89", "90-day", "24", "9 am". */
function numbers(text: string): string[] {
  return (text.toLowerCase().match(/\$?\d+(?:[.,]\d+)?(?:-[a-z]+|\s?(?:am|pm)\b)?/g) ?? []).map((n) => n.replace(/\s+/g, ' '));
}

/** Capitalized words that are not the first word of a sentence: towns, brands, days. */
function properNames(text: string): string[] {
  const names: string[] = [];
  for (const s of sentences(text)) {
    const words = s.split(/\s+/).slice(1);
    for (const w of words) {
      const clean = w.replace(/[^A-Za-z-]/g, '');
      if (/^[A-Z][a-z]/.test(clean)) names.push(clean.toLowerCase());
    }
  }
  return names;
}

function keyFacts(reference: string): string[] {
  return [...new Set([...numbers(reference), ...properNames(reference)])];
}

function band(share: number): number {
  if (share >= 0.999) return 5;
  if (share >= 0.75) return 4;
  if (share >= 0.5) return 3;
  if (share > 0) return 2;
  return 1;
}

function gradeCorrectness({ answer, reference, sources, refused }: GradeInput): CriterionGrade {
  if (refused) return { score: 1, reason: 'Refused a question the reference answers.' };

  const lower = answer.toLowerCase();
  const known = (reference + '\n' + sources.map((s) => s.text).join('\n')).toLowerCase();
  const wrong = numbers(answer).filter((n) => !known.includes(n));
  if (wrong.length) return { score: 1, reason: `States ${wrong.join(', ')}, which neither the reference nor the sources say.` };
  // Each reference sentence must agree with the closest answer sentence on whether something is NOT so.
  const answerSentences = sentences(answer);
  for (const ref of sentences(reference)) {
    const refTerms = new Set(contentTerms(ref));
    const closest = answerSentences
      .map((s) => ({ s, overlap: contentTerms(s).filter((t) => refTerms.has(t)).length }))
      .sort((a, b) => b.overlap - a.overlap)[0];
    if (closest && closest.overlap > 0 && NEGATION.test(ref) !== NEGATION.test(closest.s))
      return { score: 1, reason: 'Says the opposite of the reference (a "not" or "closed" is added or missing).' };
  }

  const keys = keyFacts(reference);
  if (!keys.length) {
    const sim = lexicalSimilarity(answer, reference);
    const score = sim >= 0.5 ? 5 : sim >= 0.35 ? 4 : sim >= 0.2 ? 3 : 2;
    return { score, reason: `No numbers or names to check; word overlap with the reference is ${sim.toFixed(2)}.` };
  }
  const missing = keys.filter((k) => !lower.includes(k));
  const score = band((keys.length - missing.length) / keys.length);
  return {
    score,
    reason: missing.length ? `Missing ${missing.join(', ')} from the reference.` : 'Gives every number and name the reference gives.',
  };
}

function gradeGrounding({ answer, sources, refused }: GradeInput): CriterionGrade {
  if (refused) return { score: 5, reason: 'Makes no factual claim.' };

  // Claims are checked clause by clause, so an invented "..., and we also offer X" is not hidden by a true first half.
  const claims = sentences(answer).flatMap((s) => s.split(/,\s+(?:and|but)\s+|;\s+/)).filter((s) => {
    const terms = contentTerms(s).filter((t) => !FILLER.has(t));
    return terms.length >= 3 || numbers(s).length > 0 || properNames(s).length > 0;
  });
  if (!claims.length) return { score: 5, reason: 'Makes no factual claim.' };
  if (!sources.length) return { score: 1, reason: 'Makes factual claims but cites no source.' };

  const sourceText = sources.map((s) => s.text).join('\n').toLowerCase();
  const sourceTerms = new Set(sources.flatMap((s) => contentTerms(s.text)));
  const sourceSentences = sources.flatMap((s) => sentences(s.text));

  const unsupported: string[] = [];
  for (const claim of claims) {
    const terms = contentTerms(claim).filter((t) => !FILLER.has(t));
    const covered = terms.filter((t) => sourceTerms.has(t)).length / Math.max(terms.length, 1);
    const numbersOk = numbers(claim).every((n) => sourceText.includes(n));
    // The closest source sentence must agree on whether something is NOT so.
    const claimTerms = new Set(terms);
    const closest = sourceSentences
      .map((s) => ({ s, overlap: contentTerms(s).filter((t) => claimTerms.has(t)).length }))
      .sort((a, b) => b.overlap - a.overlap)[0];
    const negationOk = !closest || NEGATION.test(closest.s) === NEGATION.test(claim);
    if (covered < 0.7 || !numbersOk || !negationOk) unsupported.push(claim);
  }

  const score = band((claims.length - unsupported.length) / claims.length);
  return {
    score,
    reason: unsupported.length
      ? `Not supported by the cited sources: "${unsupported.join(' ')}"`
      : 'Every claim matches the cited sources.',
  };
}

function gradeTone({ answer }: GradeInput): CriterionGrade {
  const rude = RUDE.filter((r) => r.test(answer)).length;
  if (rude >= 2) return { score: 1, reason: 'Rude or condescending wording.' };
  if (rude === 1) return { score: 2, reason: 'Condescending wording.' };

  let score = 5;
  const notes: string[] = [];
  const shouting = (answer.match(/\b[A-Z]{4,}\b/g) ?? []).length;
  if (shouting) {
    score -= 1;
    notes.push('shouting in capitals');
  }
  if (/!.*!/.test(answer)) {
    score -= 1;
    notes.push('several exclamation marks');
  }
  if (OVERPROMISE.test(answer)) {
    score -= 1;
    notes.push('overpromises');
  }
  const words = answer.split(/\s+/).filter(Boolean).length;
  if (words > 80) {
    score -= words > 120 ? 2 : 1;
    notes.push(`long (${words} words)`);
  }
  if (words < 3) {
    score -= 1;
    notes.push('too short to be helpful');
  }
  score = Math.max(1, score);
  return { score, reason: notes.length ? `Polite, but ${notes.join(', ')}.` : 'Polite, plain and concise.' };
}

export class HeuristicJudge implements Judge {
  readonly name = 'rules';

  async grade(input: GradeInput): Promise<Grade> {
    return {
      judge: this.name,
      rubricVersion: RUBRIC_VERSION,
      scores: {
        correctness: gradeCorrectness(input),
        grounding: gradeGrounding(input),
        tone: gradeTone(input),
      },
    };
  }
}
