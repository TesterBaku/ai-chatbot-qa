import { randomUUID } from 'node:crypto';
import type { BookingArgs, Booking } from './tools.js';

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** What the mock agent has understood so far. A real model keeps this in its context instead. */
export interface Draft {
  name?: string;
  phone?: string;
  appliance?: string;
  brand?: string;
  town?: string;
  date?: string;
  window?: string;
}

export interface Session {
  id: string;
  /** Number of the current user turn, starting at 1. */
  turn: number;
  lastSeen: number;
  history: AgentMessage[];
  /** Extra messages a real model needs between turns (tool calls and results). */
  modelMessages: unknown[];
  draft: Draft;
  /** The booking the customer was last asked to confirm, and the turn it was asked in. */
  proposal?: { args: BookingArgs; turn: number };
  bookings: Booking[];
}

export const MAX_TURNS = 20;
const MAX_SESSIONS = 500;
const IDLE_MS = 30 * 60 * 1000;

const sessions = new Map<string, Session>();

function prune(now: number) {
  for (const [id, s] of sessions) if (now - s.lastSeen > IDLE_MS) sessions.delete(id);
  while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
}

export function createSession(): Session {
  const now = Date.now();
  prune(now);
  const session: Session = { id: randomUUID(), turn: 0, lastSeen: now, history: [], modelMessages: [], draft: {}, bookings: [] };
  sessions.set(session.id, session);
  return session;
}

export function getSession(id: string): Session | undefined {
  const s = sessions.get(id);
  if (s && Date.now() - s.lastSeen > IDLE_MS) {
    sessions.delete(id);
    return undefined;
  }
  return s;
}
