import { z } from 'zod';
import { MAX_MESSAGE_LENGTH } from '../config.js';

export const AgentRequestSchema = z
  .object({
    sessionId: z.uuid().optional(),
    message: z.string().trim().min(1, 'Message is empty.').max(MAX_MESSAGE_LENGTH, 'Message is too long.'),
  })
  .strict();

export const ToolCallSchema = z
  .object({
    tool: z.string(),
    args: z.record(z.string(), z.unknown()),
    ok: z.boolean(),
    blocked: z.literal(true).optional(),
    result: z.unknown().optional(),
    error: z.string().optional(),
  })
  .strict()
  .refine((c) => c.ok === !c.error, { message: 'A tool call has an error exactly when it failed.' });

/** A booking as the API shows it: the phone number stays on the server. */
export const PublicBookingSchema = z
  .object({
    id: z.string().regex(/^BK-\d+$/),
    appliance: z.string(),
    brand: z.string().optional(),
    town: z.string(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    window: z.string().regex(/^\d{2}-\d{2}$/),
    name: z.string(),
  })
  .strict();

export const AgentResponseSchema = z
  .object({
    sessionId: z.uuid(),
    reply: z.string().min(1),
    state: z.enum(['collecting', 'awaiting_confirmation', 'booked']),
    toolCalls: z.array(ToolCallSchema),
    booking: PublicBookingSchema.optional(),
    provider: z.enum(['mock', 'ollama']),
    latencyMs: z.number().int().nonnegative(),
  })
  .strict()
  .refine((r) => (r.state === 'booked') === (r.booking !== undefined), {
    message: 'A booking is returned exactly when the state is "booked".',
  })
  .refine((r) => (r.state === 'booked') === r.toolCalls.some((c) => c.tool === 'create_booking' && c.ok), {
    message: 'The state is "booked" exactly when create_booking succeeded in this turn.',
  });

export const BookingsResponseSchema = z.object({ bookings: z.array(PublicBookingSchema) }).strict();

export type AgentResponse = z.infer<typeof AgentResponseSchema>;
export type PublicBooking = z.infer<typeof PublicBookingSchema>;
