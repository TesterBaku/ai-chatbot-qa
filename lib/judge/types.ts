import type { Criterion } from './rubric.js';

export interface GradeInput {
  question: string;
  /** The chatbot's answer being graded. */
  answer: string;
  /** A known-good answer to compare against. */
  reference: string;
  /** The documents the answer cites, with their full text. */
  sources: { id: string; text: string }[];
  /** True when the chatbot said it does not know. */
  refused: boolean;
}

export interface CriterionGrade {
  score: number; // 1 to 5
  reason: string;
}

export interface Grade {
  judge: string;
  rubricVersion: string;
  scores: Record<Criterion, CriterionGrade>;
}

export interface Judge {
  name: string;
  grade(input: GradeInput): Promise<Grade>;
}
