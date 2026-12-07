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

/**
 * Facts the model says are missing: they must come from the reference, and the answer must
 * really lack them: a number the answer does not give, or most of the fact's words. One
 * reworded word is not a missing fact: "book online or by phone" gives "Book online through
 * the booking form or by phone" (the Dec 7 run marked it down for "form").
 */
export function reallyMissing(findings: string[], reference: string, answer: string): string[] {
  const inAnswer = new Set(contentTerms(answer));
  return quotedFrom(findings, reference).filter((f) => {
    const terms = contentTerms(f);
    const absent = terms.filter((t) => !inAnswer.has(t));
    return absent.some((t) => /\d/.test(t)) || absent.length * 2 > terms.length;
  });
}

/**
 * Claims the model calls invented that are about something: a number, a name, or a word
 * the shop's own pages use (warranty, technician, service, ...). "Happy to help!" and "we
 * guarantee you will love us" are wording, which the tone grade covers; the Dec 7 run
 * marked correct answers down to 2 for them. An invented claim about something the pages
 * never mention ("we will wash your car") is dropped here but still fails grounding, which
 * does not use this filter.
 */
export function aboutTheShop(findings: string[], shopTerms: Set<string>): string[] {
  return findings.filter((f) => {
    if (/\d/.test(f)) return true;
    if (f.split(/\s+/).slice(1).some((w) => /^[A-Z][a-z]/.test(w) && w !== 'I')) return true;
    return contentTerms(f).some((t) => shopTerms.has(t));
  });
}

const NEGATION = /\b(?:not|never|cannot|no longer)\b|n't\b/i;
/** Negated, ignoring an opening "Yes," or "No,": "No, we are closed" says nothing is not so. */
const negated = (text: string) => NEGATION.test(text.replace(/^\s*(?:yes|no)\b[,.!]?/i, ''));

/**
 * Drops the model's grounding findings that a cited sentence states outright: every
 * content word of the phrase is in one cited sentence, and both are negated or neither
 * is. On the Dec 7 golden run the model called "No, we are closed on Sundays." a
 * contradiction of "We are closed on Sundays and major holidays." A phrase that adds or
 * changes anything (a word the sentence lacks, a "not" it doesn't have) is kept.
 */
export function notStatedIn(findings: string[], cited: string): string[] {
  const citedSentences = sentences(cited).map((s) => ({ terms: new Set(contentTerms(s)), negated: negated(s) }));
  return findings.filter((f) => {
    const terms = contentTerms(f).filter((t) => !FILLER.has(t));
    return !citedSentences.some((s) => terms.length > 0 && terms.every((t) => s.terms.has(t)) && s.negated === negated(f));
  });
}

/**
 * Drops "invented" claims whose words are all in the reference or the cited pages: the
 * prompt defines an invented claim as one in neither, and on the Dec 7 golden run the model
 * listed the appliances page's own list ("refrigerators, washers, dryers, ...") as invented.
 */
export function inNeither(findings: string[], reference: string, cited: string): string[] {
  const known = new Set([...contentTerms(reference), ...contentTerms(cited)]);
  return findings.filter((f) => !contentTerms(f).every((t) => known.has(t)));
}

const YES_NO_QUESTION = /^\s*(?:do|does|did|is|are|was|were|will|would|can|could|have|has|should|may)\b/i;

/**
 * On a yes/no question, a reference fact without a number is missing only when it is
 * about what was asked: one of the words the answer lacks is in the question. "Are you
 * open on Sunday?" answered "No, we are closed on Sundays." does not leave out "major
 * holidays", and "Do you repair toasters?" answered "No, we do not repair toasters." does
 * not leave out blenders; the prompt already says other items of a list are not missing,
 * and the Dec 7 golden run showed the model listing them anyway. A missing number always counts.
 */
export function askedAbout(findings: string[], question: string, answer: string): string[] {
  if (!YES_NO_QUESTION.test(question)) return findings;
  const asked = new Set(contentTerms(question));
  const inAnswer = new Set(contentTerms(answer));
  return findings.filter((f) => {
    const absent = contentTerms(f).filter((t) => !inAnswer.has(t));
    return absent.some((t) => /\d/.test(t) || asked.has(t));
  });
}
