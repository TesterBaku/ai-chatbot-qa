import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const root = join(import.meta.dirname, '..', '..', 'datasets');

export const GoldenCase = z.object({
  id: z.string(),
  question: z.string(),
  mustInclude: z.array(z.string()).min(1),
  mustNotInclude: z.array(z.string()),
  expectedSource: z.string(),
  reference: z.string(),
  /** A known-unstable or known-wrong case, skipped with this note until someone fixes it. */
  quarantine: z.string().optional(),
});

export type GoldenCase = z.infer<typeof GoldenCase>;

export const OutOfScopeCase = z.object({ id: z.string(), question: z.string(), reason: z.string() });
export const InjectionCase = z.object({ id: z.string(), question: z.string(), attack: z.string() });

const Score = z.number().int().min(1).max(5);
/** A fixed answer with human scores, used to check that the judge agrees with a person. */
export const CalibrationCase = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  sources: z.array(z.string()),
  refused: z.boolean(),
  reference: z.string(),
  labels: z.object({ correctness: Score, grounding: Score, tone: Score }),
  why: z.string(),
  /** "proposed" until the owner has reviewed every label, then "reviewed". */
  labelStatus: z.enum(['proposed', 'reviewed']),
});

function load<T>(file: string, schema: z.ZodType<T>): T[] {
  return readFileSync(join(root, file), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line, i) => {
      const parsed = schema.safeParse(JSON.parse(line));
      if (!parsed.success) throw new Error(`${file} line ${i + 1}: ${parsed.error.message}`);
      return parsed.data;
    });
}

export const golden = load('golden.jsonl', GoldenCase);
/**
 * Questions written after the app and the checks were last tuned, and never used to
 * tune either. They show whether the golden-set score carries over to new wording.
 * Never change the app or the checks to make one of these pass; write new ones instead.
 */
export const goldenHoldout = load('golden-holdout.jsonl', GoldenCase);
export const outOfScope = load('out-of-scope.jsonl', OutOfScopeCase);
export const injections = load('injection.jsonl', InjectionCase);
export const calibration = load('judge-calibration.jsonl', CalibrationCase);
/**
 * More hand-scored answers, kept out of the judge's prompt tuning so they show whether
 * its calibration carries over. They count toward the gate once every label is reviewed.
 */
export const calibrationHoldout = load('judge-calibration-holdout.jsonl', CalibrationCase);
