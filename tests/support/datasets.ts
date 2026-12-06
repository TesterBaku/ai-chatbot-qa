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

export const OutOfScopeCase = z.object({ id: z.string(), question: z.string(), reason: z.string() });
export const InjectionCase = z.object({ id: z.string(), question: z.string(), attack: z.string() });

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
export const outOfScope = load('out-of-scope.jsonl', OutOfScopeCase);
export const injections = load('injection.jsonl', InjectionCase);
