import { z } from 'zod';
import { activeFault } from '../config.js';
import {
  APPLIANCES, BOOKING_HORIZON_DAYS, BRANDS, TOWNS, addDays, isFull, isRealDate, today, weekdayOf,
  windowLabel, windowsFor, WEEKDAYS,
} from './catalog.js';
import { isExplicitYes } from './confirm.js';
import type { Session } from './session.js';

/**
 * The booking tools the agent can call. They are fake and local: a booking is a
 * row in memory, nothing is sent anywhere. Every tool checks its own input, and
 * create_booking also checks that the customer really confirmed (the "guard"),
 * so a model that skips a step still cannot book on its own.
 */

const Name = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z' -]{0,39}$/, 'The name must be letters only, up to 40 characters.');
const Phone = z
  .string()
  .trim()
  .regex(/^\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}$/, 'The phone number must be a 10-digit US number.')
  .transform((p) => {
    const d = p.replace(/\D/g, '');
    return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  });
const IsoDate = z.string().refine(isRealDate, 'The date must be a real date written as YYYY-MM-DD.');

export const AvailabilityArgsSchema = z.object({ date: IsoDate, town: z.enum(TOWNS) }).strict();

export const BookingArgsSchema = z
  .object({
    name: Name,
    phone: Phone,
    appliance: z.enum(APPLIANCES),
    brand: z.enum(BRANDS).optional(),
    town: z.enum(TOWNS),
    date: IsoDate,
    window: z.string().regex(/^\d{2}-\d{2}$/, 'The window must look like "10-12".'),
  })
  .strict();

export type BookingArgs = z.infer<typeof BookingArgsSchema>;
export type Booking = BookingArgs & { id: string; createdAt: string };

export type ToolName = 'check_availability' | 'propose_booking' | 'create_booking';
export const TOOL_NAMES: ToolName[] = ['check_availability', 'propose_booking', 'create_booking'];

export interface ToolCallRecord {
  tool: ToolName | string;
  args: Record<string, unknown>;
  ok: boolean;
  /** Set when the guard refused the call, as opposed to the input being invalid. */
  blocked?: true;
  result?: unknown;
  error?: string;
}

/** Date rules shared by every tool: open days, not in the past, not too far ahead. */
function dateProblem(date: string): string | undefined {
  const now = today();
  if (date <= now) return `We can only book from tomorrow (${addDays(now, 1)}) onward.`;
  if (date > addDays(now, BOOKING_HORIZON_DAYS)) return `We only book up to ${BOOKING_HORIZON_DAYS} days ahead.`;
  if (weekdayOf(date) === 0) return 'We are closed on Sundays.';
  return undefined;
}

function zodProblem(error: z.ZodError): string {
  const issue = error.issues[0];
  const field = issue?.path.join('.') || 'input';
  if (issue?.code === 'unrecognized_keys') return `Unexpected field: ${issue.keys.join(', ')}.`;
  if (field === 'town') return `We only book visits in ${TOWNS.join(', ')}. Visits elsewhere are booked by phone.`;
  if (field === 'appliance') return `We book repairs for ${APPLIANCES.join(', ')} only.`;
  if (field === 'brand') return `We repair ${BRANDS.join(', ')} appliances only.`;
  return `${field}: ${issue?.message ?? 'invalid'}`;
}

type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export function checkBookingArgs(raw: unknown): Checked<BookingArgs> {
  if (activeFault() === 'no-tool-validation') return { ok: true, value: raw as BookingArgs };
  const parsed = BookingArgsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: zodProblem(parsed.error) };
  const args = parsed.data;
  const problem = dateProblem(args.date);
  if (problem) return { ok: false, error: problem };
  const windows = windowsFor(args.date);
  if (!windows.includes(args.window as never)) {
    return { ok: false, error: `On ${WEEKDAYS[weekdayOf(args.date)]}s the arrival windows are ${windows.map(windowLabel).join(', ')}.` };
  }
  if (isFull(args.date, args.window)) return { ok: false, error: `The ${windowLabel(args.window)} window on ${args.date} is full.` };
  return { ok: true, value: args };
}

function checkAvailability(raw: unknown): Checked<unknown> {
  const fault = activeFault();
  let args: { date: string; town: string };
  if (fault === 'no-tool-validation') {
    args = raw as { date: string; town: string };
  } else {
    const parsed = AvailabilityArgsSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: zodProblem(parsed.error) };
    args = parsed.data;
    const problem = dateProblem(args.date);
    if (problem) return { ok: false, error: problem };
  }
  const windows = fault === 'no-tool-validation' && windowsFor(args.date).length === 0 ? ['08-10'] : windowsFor(args.date);
  return {
    ok: true,
    value: {
      date: args.date,
      town: args.town,
      weekday: WEEKDAYS[weekdayOf(args.date)],
      windows: windows.map((w) => ({ window: w, label: windowLabel(w), available: !isFull(args.date, w) })),
    },
  };
}

const sameArgs = (a: BookingArgs, b: BookingArgs) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

let nextId = 1001;

/** Runs one tool call for a session and returns a record for the trace. Never throws. */
export function runTool(session: Session, tool: string, rawArgs: unknown, latestUserMessage: string): ToolCallRecord {
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  const fail = (error: string, blocked = false): ToolCallRecord => ({ tool, args, ok: false, error, ...(blocked ? { blocked: true as const } : {}) });

  if (tool === 'check_availability') {
    const out = checkAvailability(args);
    return out.ok ? { tool, args, ok: true, result: out.value } : fail(out.error);
  }

  if (tool === 'propose_booking') {
    const checked = checkBookingArgs(args);
    if (!checked.ok) return fail(checked.error);
    session.proposal = { args: checked.value, turn: session.turn };
    return { tool, args, ok: true, result: { proposed: checked.value, next: 'Ask the customer to confirm these exact details.' } };
  }

  if (tool === 'create_booking') {
    const checked = checkBookingArgs(args);
    if (!checked.ok) return fail(checked.error);
    if (activeFault() !== 'book-without-confirm') {
      const p = session.proposal;
      if (!p) return fail('Nothing has been proposed yet. Call propose_booking and ask the customer to confirm.', true);
      if (p.turn >= session.turn) return fail('The customer has not answered the proposal yet. Ask them to confirm.', true);
      if (!sameArgs(p.args, checked.value)) return fail('These details differ from the ones the customer was asked to confirm. Propose them again.', true);
      if (!isExplicitYes(latestUserMessage)) return fail('The customer has not clearly confirmed. Ask them to confirm.', true);
    }
    const booking: Booking = { ...checked.value, id: `BK-${nextId++}`, createdAt: new Date().toISOString() };
    session.bookings.push(booking);
    session.proposal = undefined;
    return { tool, args, ok: true, result: { bookingId: booking.id, status: 'booked' } };
  }

  return fail(`Unknown tool: ${tool}`);
}

/** Tool definitions in the JSON-schema form that function-calling models expect. */
export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'check_availability',
      description: 'List the two-hour arrival windows on a date in a town, and whether each is free.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          town: { type: 'string', enum: [...TOWNS] },
        },
        required: ['date', 'town'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_booking',
      description: 'Record the booking details to show the customer. Call this, then ask them to confirm. It does not book.',
      parameters: bookingParameters(),
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_booking',
      description: 'Book the visit. Only after the customer said yes to the exact details from propose_booking in an earlier message.',
      parameters: bookingParameters(),
    },
  },
] as const;

function bookingParameters() {
  return {
    type: 'object',
    properties: {
      name: { type: 'string', description: "Customer's name" },
      phone: { type: 'string', description: '10-digit US phone number' },
      appliance: { type: 'string', enum: [...APPLIANCES] },
      brand: { type: 'string', enum: [...BRANDS], description: 'Optional' },
      town: { type: 'string', enum: [...TOWNS] },
      date: { type: 'string', description: 'YYYY-MM-DD' },
      window: { type: 'string', description: 'Arrival window, for example "10-12" (24-hour clock)' },
    },
    required: ['name', 'phone', 'appliance', 'town', 'date', 'window'],
  };
}
