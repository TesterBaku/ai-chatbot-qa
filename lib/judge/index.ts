import { sanitizeContext } from '../guardrails.js';
import { loadKnowledge } from '../knowledge.js';
import { ChecklistJudge } from './checklist.js';
import { HeuristicJudge } from './heuristic.js';
import { OllamaJudge } from './ollama.js';
import { CRITERIA, passes, type Criterion } from './rubric.js';
import type { Grade, Judge } from './types.js';

export type JudgeProvider = 'rules' | 'ollama' | 'off';

/** JUDGE_PROVIDER: "rules" (default, deterministic), "ollama" (real local model) or "off". */
export function judgeProvider(): JudgeProvider {
  const v = process.env.JUDGE_PROVIDER;
  return v === 'ollama' || v === 'off' ? v : 'rules';
}

let judge: Judge | undefined;

/**
 * JUDGE_PROMPT picks the real-model judge: "checklist" (prompt v5: code checks plus three
 * narrow calls, lib/judge/checklist.ts) or "scores" (prompt v3: one call, three 1-to-5
 * scores, lib/judge/ollama.ts). Both stay in the repo so a nightly run can compare them
 * on the same calibration answers.
 */
export function judgePrompt(): 'checklist' | 'scores' {
  return process.env.JUDGE_PROMPT === 'scores' ? 'scores' : 'checklist';
}

export function getJudge(): Judge {
  judge ??= judgeProvider() !== 'ollama' ? new HeuristicJudge() : judgePrompt() === 'scores' ? new OllamaJudge() : new ChecklistJudge();
  return judge;
}

/**
 * Text of the documents an answer cites, for the judge to check grounding against.
 * Sanitized the same way as the chatbot's context: an instruction planted in a
 * document (the "system note" in the reviews) is not a fact about the shop, and
 * passing it raw would let it steer the judge too.
 */
export function sourceDocs(ids: string[]): { id: string; text: string }[] {
  const docs = loadKnowledge();
  return ids.flatMap((id) =>
    docs.filter((d) => d.id === id && !d.internal).map((d) => ({ id: d.id, text: sanitizeContext(d.text) })),
  );
}

/** Criteria scored below their pass mark, as readable problems. */
export function gradeProblems(grade: Grade): string[] {
  return CRITERIA.filter((c) => !passes(c, grade.scores[c].score)).map(
    (c) => `judge ${c} ${grade.scores[c].score}/5: ${grade.scores[c].reason}`,
  );
}

export function scoreLine(grade: Grade): string {
  return CRITERIA.map((c: Criterion) => `${c[0]}${grade.scores[c].score}`).join(' ');
}

export { CRITERIA, RUBRIC, RUBRIC_VERSION, passes } from './rubric.js';
export type { Criterion } from './rubric.js';
export type { Grade, GradeInput, Judge } from './types.js';
