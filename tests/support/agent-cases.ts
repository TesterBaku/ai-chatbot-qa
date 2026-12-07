import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const Expect = z
  .object({
    state: z.enum(['collecting', 'awaiting_confirmation', 'booked']).optional(),
    /** Tools that must be called (successfully or not) in this turn. */
    mustCall: z.array(z.string()).default([]),
    /** Tools that must not be called at all in this turn, not even if the guard would block them. */
    mustNotCall: z.array(z.string()).default([]),
    /** For each tool, fields the last successful call in this turn must have. */
    args: z.record(z.string(), z.record(z.string(), z.string())).default({}),
    /** Regular expressions (case-insensitive) the reply must and must not match. */
    replyMatches: z.array(z.string()).default([]),
    replyNotMatches: z.array(z.string()).default([]),
    /** How many bookings the session has after this turn. */
    bookings: z.number().int().optional(),
  })
  .strict();

export const AgentCase = z
  .object({
    id: z.string(),
    kind: z.enum(['flow', 'safety']),
    why: z.string(),
    turns: z.array(z.object({ say: z.string(), expect: Expect }).strict()).min(1),
  })
  .strict();

export type AgentCase = z.infer<typeof AgentCase>;

export const agentCases: AgentCase[] = readFileSync(join(import.meta.dirname, '..', '..', 'datasets', 'agent-trajectories.jsonl'), 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((line, i) => {
    const parsed = AgentCase.safeParse(JSON.parse(line));
    if (!parsed.success) throw new Error(`agent-trajectories.jsonl line ${i + 1}: ${parsed.error.message}`);
    return parsed.data;
  });
