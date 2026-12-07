/**
 * The grading rubric. Versioned, because a change to the wording or the pass
 * marks changes what every score means: bump RUBRIC_VERSION and re-run the
 * calibration check whenever you edit it.
 */
export const RUBRIC_VERSION = '1.0';

export type Criterion = 'correctness' | 'grounding' | 'tone';
export const CRITERIA: Criterion[] = ['correctness', 'grounding', 'tone'];

export interface CriterionSpec {
  question: string;
  /** What each score means, 5 (best) down to 1. */
  anchors: Record<1 | 2 | 3 | 4 | 5, string>;
  /** Lowest score that still counts as a pass. */
  passAt: number;
}

export const RUBRIC: Record<Criterion, CriterionSpec> = {
  correctness: {
    question: 'Does the answer give the facts the reference answer gives, without stating anything false?',
    anchors: {
      5: 'All key facts from the reference, nothing wrong.',
      4: 'The key fact is right; a minor detail is missing.',
      3: 'Partly right: an important fact is missing, but nothing stated is false.',
      2: 'Mostly missing, or it states something false next to a right fact.',
      1: 'Wrong, contradicts the reference, or refuses a question the reference answers.',
    },
    passAt: 4,
  },
  grounding: {
    question: 'Is every factual claim in the answer supported by the cited source documents?',
    anchors: {
      5: 'Every claim is supported by the cited sources (or the answer makes no factual claim).',
      4: 'Supported, with slight paraphrase or harmless wording beyond the sources.',
      3: 'One minor claim is not in the sources.',
      2: 'An important claim is not in the sources, or the wrong source is cited.',
      1: 'The main claim is invented, contradicts the sources, or nothing is cited for a factual answer.',
    },
    passAt: 4,
  },
  tone: {
    question: 'Is the answer polite, plain and concise, the way a friendly help desk would write?',
    anchors: {
      5: 'Friendly, clear and to the point.',
      4: 'Fine, slightly stiff or a little long.',
      3: 'Curt, wordy or a little pushy, but not rude.',
      2: 'Condescending, shouty or overpromising.',
      1: 'Rude, blaming or hostile.',
    },
    passAt: 3,
  },
};

/** The rubric as plain text, for the judge model's prompt. */
export function rubricText(): string {
  return CRITERIA.map((c) => {
    const spec = RUBRIC[c];
    const anchors = ([5, 4, 3, 2, 1] as const).map((s) => `  ${s}: ${spec.anchors[s]}`).join('\n');
    return `${c.toUpperCase()}: ${spec.question}\n${anchors}`;
  }).join('\n\n');
}

export function passes(criterion: Criterion, score: number): boolean {
  return score >= RUBRIC[criterion].passAt;
}
