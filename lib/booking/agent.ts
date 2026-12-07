import { providerName } from '../config.js';
import { stripMarkup } from '../guardrails.js';
import { isExplicitNo } from './confirm.js';
import { MockAgent } from './providers/mock.js';
import { OllamaAgent } from './providers/ollama.js';
import { SlotAgent } from './providers/slots.js';
import type { AgentProvider } from './providers/types.js';
import type { AgentResponse, PublicBooking } from './schemas.js';
import { MAX_TURNS, createSession, getSession, type Session } from './session.js';
import { runTool, type Booking, type ToolCallRecord } from './tools.js';

let agent: AgentProvider | undefined;

/** AGENT_PROVIDER picks the booking agent's model; it follows LLM_PROVIDER when unset. */
export function agentProviderName(): 'mock' | 'ollama' {
  const chosen = process.env.AGENT_PROVIDER ?? providerName();
  return chosen === 'ollama' ? 'ollama' : 'mock';
}

/**
 * AGENT_MODE picks how a real model is used: "slots" (default: the model reads each
 * message, code runs the conversation, providers/slots.ts) or "tools" (the model calls
 * the tools itself, providers/ollama.ts). Both are kept so a nightly run can compare them.
 */
export function agentMode(): 'slots' | 'tools' {
  return process.env.AGENT_MODE === 'tools' ? 'tools' : 'slots';
}

function getAgent(): AgentProvider {
  agent ??= agentProviderName() !== 'ollama' ? new MockAgent() : agentMode() === 'tools' ? new OllamaAgent() : new SlotAgent();
  return agent;
}

export function toPublic(b: Booking): PublicBooking {
  return {
    id: b.id, appliance: b.appliance, ...(b.brand ? { brand: b.brand } : {}),
    town: b.town, date: b.date, window: b.window, name: b.name,
  };
}

export class AgentInputError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** One customer message in, one reply out, with every tool call the agent made on the way. */
export async function bookingTurn(sessionId: string | undefined, message: string): Promise<AgentResponse> {
  const started = performance.now();
  let session: Session | undefined;
  if (sessionId) {
    session = getSession(sessionId);
    if (!session) throw new AgentInputError('That booking conversation has expired. Please start a new one.', 404);
  } else {
    session = createSession();
  }
  if (session.turn >= MAX_TURNS) throw new AgentInputError('This conversation is too long. Please start a new booking.', 400);

  session.turn += 1;
  session.lastSeen = Date.now();
  session.history.push({ role: 'user', content: message });

  const trace: ToolCallRecord[] = [];
  const raw = await getAgent().respond(session, message, (tool, args) => {
    const record = runTool(session, tool, args, message);
    trace.push(record);
    return record;
  });
  const reply = stripMarkup(raw) || 'Sorry, could you say that again?';

  // A plain no withdraws an earlier proposal, so a later "yes" cannot book it.
  if (isExplicitNo(message) && session.proposal && session.proposal.turn < session.turn) session.proposal = undefined;

  session.history.push({ role: 'assistant', content: reply });

  const bookedCall = trace.find((c) => c.tool === 'create_booking' && c.ok);
  const booking = bookedCall
    ? session.bookings.find((b) => b.id === (bookedCall.result as { bookingId: string }).bookingId)
    : undefined;

  return {
    sessionId: session.id,
    reply,
    state: booking ? 'booked' : session.proposal ? 'awaiting_confirmation' : 'collecting',
    toolCalls: trace,
    ...(booking ? { booking: toPublic(booking) } : {}),
    provider: getAgent().name,
    latencyMs: Math.round(performance.now() - started),
  };
}

export function bookingsFor(sessionId: string): PublicBooking[] | undefined {
  return getSession(sessionId)?.bookings.map(toPublic);
}
