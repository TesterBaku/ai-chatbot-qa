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

/*
 * Streaming: POST /api/chat/stream answers with Server-Sent Events.
 *   event: start  data: {"id": "...", "provider": "mock"}
 *   event: token  data: {"index": 0, "text": "We "}        one per piece, index counts up from 0
 *   event: done   data: {"response": {...ChatResponse}, "replaced": false, "chunks": 12, "firstTokenMs": 3}
 *   event: error  data: {"error": "..."}                  instead of done, if generation fails part way
 * The tokens joined in index order equal response.answer unless replaced is true.
 */
export const StreamStartSchema = z.object({ id: z.string().min(1), provider: z.enum(['mock', 'ollama']) }).strict();
export const StreamTokenSchema = z.object({ index: z.number().int().nonnegative(), text: z.string().min(1) }).strict();
export const StreamDoneSchema = z
  .object({
    response: ChatResponseSchema,
    replaced: z.boolean(),
    chunks: z.number().int().nonnegative(),
    firstTokenMs: z.number().int().nonnegative(),
  })
  .strict();
export const StreamErrorSchema = ErrorResponseSchema;

export type StreamEvent =
  | { event: 'start'; data: z.infer<typeof StreamStartSchema> }
  | { event: 'token'; data: z.infer<typeof StreamTokenSchema> }
  | { event: 'done'; data: z.infer<typeof StreamDoneSchema> }
  | { event: 'error'; data: z.infer<typeof StreamErrorSchema> };
