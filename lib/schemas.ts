import { z } from 'zod';
import { MAX_MESSAGE_LENGTH } from './config.js';

export const ChatRequestSchema = z.object({
  message: z.string().trim().min(1, 'Message is empty.').max(MAX_MESSAGE_LENGTH, 'Message is too long.'),
});

export const ChatResponseSchema = z
  .object({
    answer: z.string().min(1),
    sources: z.array(z.string().regex(/^[a-z0-9-]+$/)).max(3),
    refused: z.boolean(),
    provider: z.enum(['mock', 'ollama']),
    latencyMs: z.number().int().nonnegative(),
  })
  .strict()
  .refine((r) => !r.refused || r.sources.length === 0, {
    message: 'A refused answer must not cite sources.',
  })
  .refine((r) => r.refused || r.sources.length > 0, {
    message: 'An answer that is not refused must cite at least one source.',
  });

export const ErrorResponseSchema = z.object({ error: z.string().min(1) }).strict();

export type ChatResponse = z.infer<typeof ChatResponseSchema>;
