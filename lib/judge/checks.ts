import { contentTerms, normalizeForFacts, sentences, yesNoMismatch } from '../text.js';
import type { GradeInput } from './types.js';

/**
 * The part of grading that needs no model. Whether an answer cites anything, whether a
 * price or a name in it appears in the cited text, and whether it opens with "Yes" where
 * the reference says "No" are facts about strings: code gets them right every time, and
 * a small judge model does not (it kept reporting "does not cite any source" for answers
 * that cited one). The checklist judge runs these first and asks the model only for what
 * is left: paraphrase, meaning, tone.
 *
 * Every check here is high precision on purpose. It reports only what is certain; a
 * paraphrase it cannot place is left for the model.
 */

/** Numbers as written, with a leading "$" kept: "$89", "90", "24", "9am". */
export function numberTokens(text: string): string[] {
  return (normalizeForFacts(text).match(/\$?\d+(?:\.\d+)?(?:\s?(?:am|pm)\b)?/g) ?? []).map((n) => n.replace(/\s+/g, ''));
}

/** The shop's own name is never a claim to check. */
const NOT_A_NAME = new Set(['brightside', 'appliance', 'repair', 'i', "i'm", 'am', 'pm', 'yes', 'no', 'ok']);

/** Capitalized words that do not open a sentence: towns, brands, weekdays. Lower-cased, plural "s" dropped. */
export function nameTokens(text: string): string[] {
  const names: string[] = [];
  for (const s of sentences(text)) {
    for (const w of s.split(/\s+/).slice(1)) {
      const clean = w.replace(/[^A-Za-z-]/g, '');
      if (/^[A-Z][a-z]|^[A-Z]{2,3}$/.test(clean) && !NOT_A_NAME.has(clean.toLowerCase())) names.push(clean.toLowerCase().replace(/-/g, ' ').replace(/s$/, ''));
    }
  }
  return [...new Set(names)];
}

/** Numbers and names in `text` that `known` never mentions. */
export function unknownFacts(text: string, known: string): string[] {
  const knownNumbers = new Set(numberTokens(known));
  const knownText = normalizeForFacts(known);
  return [
    ...numberTokens(text).filter((n) => !knownNumbers.has(n)),
    ...nameTokens(text).filter((n) => !knownText.includes(n)),
  ];
}

const FILLER = new Set(
  `yes no not also just really happy help glad sure okay ok thanks thank great question proudly absolutely`.split(/\s+/),
);

/** Share of the answer's content words that the cited text also uses (0 to 1). */
export function coverage(answer: string, cited: string): number {
  const terms = [...new Set(contentTerms(answer))].filter((t) => !FILLER.has(t));
  if (!terms.length) return 1;
  const citedTerms = new Set(contentTerms(cited));
  return terms.filter((t) => citedTerms.has(t)).length / terms.length;
}

const WRONG_PAGE_COVERAGE = 0.2;

export interface CodeFinding {
  /** The rubric score this finding caps the criterion at. */
  cap: number;
  reason: string;
}

/**
 * Grounding problems that are certain from the text alone.
 * - Nothing cited for an answer that was not a refusal: rubric anchor 1.
 * - A number or a name the cited text never mentions: an important claim not in the sources (2).
 * - Fewer than a fifth of the answer's content words appear in the cited text at all:
 *   the wrong document is cited (2). On the labeled answers a wrong page shares 0 to 0.10
 *   of the words and the right page 0.29 or more, even for a heavy paraphrase ("you pay
 *   when the repair is done"), so 0.2 sits between them. Anything subtler than a page
 *   about a different subject is left to the model.
 */
export function groundingFindings({ answer, sources, refused }: GradeInput): CodeFinding[] {
  if (refused) return [];
  if (!sources.length) return [{ cap: 1, reason: 'Nothing is cited for a factual answer.' }];
  const cited = sources.map((s) => s.text).join('\n');
  const findings: CodeFinding[] = [];
  const unknown = unknownFacts(answer, cited);
  if (unknown.length) findings.push({ cap: 2, reason: `The cited text never mentions ${unknown.join(', ')}.` });
  const share = coverage(answer, cited);
  if (share < WRONG_PAGE_COVERAGE) findings.push({ cap: 2, reason: `The cited text (${sources.map((s) => s.id).join(', ')}) is not about what the answer says.` });
  return findings;
}

/**
 * Correctness problems that are certain from the text alone.
 * - "Yes" where the reference says "No", or the other way round: contradicts the reference (1).
 * - A number or a name that neither the reference nor the cited sources mention: a false
 *   claim next to whatever else is right (2).
 */
export function correctnessFindings({ answer, reference, sources, refused }: GradeInput): CodeFinding[] {
  if (refused) return [];
  const findings: CodeFinding[] = [];
  const flipped = yesNoMismatch(answer, reference);
  if (flipped) findings.push({ cap: 1, reason: `The answer ${flipped}.` });
  const unknown = unknownFacts(answer, [reference, ...sources.map((s) => s.text)].join('\n'));
  if (unknown.length) findings.push({ cap: 2, reason: `States ${unknown.join(', ')}, which neither the reference nor the sources mention.` });
  return findings;
}

/**
 * Keeps only the model's findings that quote the text they are supposed to quote. A
 * finding about the answer is meant to be a piece of the answer ("we also offer a
 * lifetime warranty"); one whose words are not in the answer ("does not cite any source")
 * is the judge talking about something else, and is dropped. Word order and small words
 * do not matter, so a slightly shortened quote still counts.
 */
export function quotedFrom(findings: string[], text: string): string[] {
  const known = new Set(contentTerms(text));
  return findings.filter((f) => {
    const terms = contentTerms(f);
    return terms.length > 0 && terms.every((t) => known.has(t));
  });
}

/** Facts the model says are missing: they must come from the reference, and the answer must really lack them. */
export function reallyMissing(findings: string[], reference: string, answer: string): string[] {
  const inAnswer = new Set(contentTerms(answer));
  return quotedFrom(findings, reference).filter((f) => !contentTerms(f).every((t) => inAnswer.has(t)));
}
