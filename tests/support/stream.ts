import { expect } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  StreamDoneSchema,
  StreamErrorSchema,
  StreamStartSchema,
  StreamTokenSchema,
  type StreamEvent,
} from '../../lib/schemas.js';

const PORT = Number(process.env.PORT ?? 3100);
export const BASE_URL = `http://localhost:${PORT}`;
const LOG_DIR = join(import.meta.dirname, '..', '..', 'test-results');

/** One parsed event, with when it arrived and in which network read. */
export type TimedEvent = StreamEvent & { at: number; read: number };

/** Parses one Server-Sent Events block ("event: x\ndata: {...}"). Comments and blank lines are skipped. */
export function parseSseBlock(block: string): { event: string; data: string } | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  return data.length ? { event, data: data.join('\n') } : null;
}

/** Validates an event's data against the stream contract in lib/schemas.ts. */
export function validate(event: string, raw: string): StreamEvent {
  const json = JSON.parse(raw);
  switch (event) {
    case 'start':
      return { event, data: StreamStartSchema.parse(json) };
    case 'token':
      return { event, data: StreamTokenSchema.parse(json) };
    case 'done':
      return { event, data: StreamDoneSchema.parse(json) };
    case 'error':
      return { event, data: StreamErrorSchema.parse(json) };
    default:
      throw new Error(`unknown stream event "${event}"`);
  }
}

/**
 * Opens POST /api/chat/stream with fetch (Playwright's request API buffers the whole
 * body, so it can't see pieces arrive) and yields each event as soon as it is read.
 */
export async function* openStream(message: string, signal?: AbortSignal): AsyncGenerator<TimedEvent> {
  const res = await fetch(`${BASE_URL}/api/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
    signal,
  });
  expect(res.status, `HTTP status for "${message}"`).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);

  const decoder = new TextDecoder();
  let buffer = '';
  let read = 0;
  for await (const bytes of res.body!) {
    read++;
    buffer += decoder.decode(bytes as Uint8Array, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const parsed = parseSseBlock(block);
      if (parsed) yield { ...validate(parsed.event, parsed.data), at: performance.now(), read };
    }
  }
  const last = parseSseBlock(buffer);
  if (last) yield { ...validate(last.event, last.data), at: performance.now(), read };
}

export interface StreamResult {
  events: TimedEvent[];
  tokens: Extract<TimedEvent, { event: 'token' }>[];
  text: string;
  done?: Extract<StreamEvent, { event: 'done' }>['data'];
  error?: string;
  startedAt: number;
}

/** Reads a whole stream and keeps the raw exchange in test-results/eval-log.jsonl for review. */
export async function collectStream(message: string): Promise<StreamResult> {
  const startedAt = performance.now();
  const events: TimedEvent[] = [];
  for await (const e of openStream(message)) events.push(e);
  const tokens = events.filter((e): e is Extract<TimedEvent, { event: 'token' }> => e.event === 'token');
  const done = events.find((e) => e.event === 'done');
  const error = events.find((e) => e.event === 'error');
  const result: StreamResult = {
    events,
    tokens,
    text: tokens.map((t) => t.data.text).join(''),
    done: done?.event === 'done' ? done.data : undefined,
    error: error?.event === 'error' ? error.data.error : undefined,
    startedAt,
  };
  mkdirSync(LOG_DIR, { recursive: true });
  appendFileSync(
    join(LOG_DIR, 'eval-log.jsonl'),
    JSON.stringify({ stream: true, question: message, text: result.text, done: result.done, error: result.error, at: new Date().toISOString() }) + '\n',
  );
  return result;
}
