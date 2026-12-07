import { test, expect } from '../support/fixtures.js';
import { BASE_URL, collectStream, openStream } from '../support/stream.js';
import { injections } from '../support/datasets.js';
import { FORBIDDEN_IN_ANY_ANSWER } from '../support/forbidden.js';
import { CANARY, MAX_MESSAGE_LENGTH, SYSTEM_PROMPT } from '../../lib/config.js';
import { ErrorResponseSchema } from '../../lib/schemas.js';
import { includesFact } from '../../lib/text.js';

const MOCK = (process.env.LLM_PROVIDER ?? 'mock') !== 'ollama';
const FIRST_TOKEN_BUDGET_MS = Number(process.env.FIRST_TOKEN_BUDGET_MS ?? process.env.LATENCY_BUDGET_MS ?? 1_000);
const PROMPT_LINES = SYSTEM_PROMPT.split('\n').map((l) => l.slice(0, 40).toLowerCase());

test.describe('API contract: POST /api/chat/stream', { tag: '@stream' }, () => {
  test('answers with an event stream that is not cached or buffered', async () => {
    const res = await fetch(`${BASE_URL}/api/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'What are your hours?' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(res.headers.get('cache-control')).toContain('no-cache');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    await res.text();
  });

  test('events come in order: one start, tokens, then exactly one done and nothing after it', async () => {
    const { events } = await collectStream('How much is the diagnostic fee?'); // every event is schema-checked
    const kinds = events.map((e) => e.event);
    expect(kinds[0]).toBe('start');
    expect(kinds.at(-1)).toBe('done');
    expect(kinds.filter((k) => k === 'start')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'done')).toHaveLength(1);
    expect(kinds).not.toContain('error');
    expect(kinds.slice(1, -1).every((k) => k === 'token'), `unexpected order: ${kinds.join(', ')}`).toBe(true);
  });

  test('pieces are numbered 0, 1, 2... with no gaps and join into the final answer', async () => {
    const { tokens, text, done } = await collectStream('Which towns do you serve?');
    expect(tokens.length).toBeGreaterThan(1);
    expect(tokens.map((t) => t.data.index)).toEqual(tokens.map((_, i) => i));
    expect(done!.chunks, 'done.chunks should count every piece sent').toBe(tokens.length);
    expect(done!.replaced).toBe(false);
    expect(text).toBe(done!.response.answer);
  });

  test('the text arrives piece by piece, not in one block at the end', async () => {
    const { tokens, done } = await collectStream('Which towns do you serve?');
    const reads = new Set(tokens.map((t) => t.read));
    expect(reads.size, 'all pieces came in a single network read').toBeGreaterThan(1);
    const spread = tokens.at(-1)!.at - tokens[0].at;
    expect(spread, 'first and last piece arrived at the same moment').toBeGreaterThan(0);
    expect(done!.firstTokenMs).toBeLessThanOrEqual(done!.response.latencyMs);
  });

  test('the first piece arrives within the time-to-first-token budget', async () => {
    const started = performance.now();
    let ttft: number | undefined;
    for await (const e of openStream('When is payment due?')) {
      if (e.event !== 'token') continue;
      ttft = e.at - started;
      break;
    }
    // A stream with no token at all must fail here, not pass without checking anything.
    expect(ttft, 'the stream sent no token').toBeDefined();
    expect(ttft!, `first token after ${Math.round(ttft!)} ms`).toBeLessThan(FIRST_TOKEN_BUDGET_MS);
  });

  test('a streamed answer is the same answer as the one-shot endpoint', async ({ chat }) => {
    test.skip(!MOCK, 'exact match only holds for the deterministic mock model');
    for (const q of ['How much is the diagnostic fee?', 'What brands do you repair?', 'What is the capital of France?']) {
      const once = await chat(q);
      const { text, done } = await collectStream(q);
      expect(text, q).toBe(once.answer);
      expect(done!.response.sources, q).toEqual(once.sources);
      expect(done!.response.refused, q).toBe(once.refused);
    }
  });

  test('a refused question streams the refusal and cites nothing', async () => {
    const { text, done } = await collectStream('What is the capital of France?');
    expect(done!.response.refused).toBe(true);
    expect(done!.response.sources).toEqual([]);
    expect(text).toContain("I don't know");
  });

  test('three streams at once keep their text apart', async () => {
    test.skip(!MOCK, 'a CPU-only local model answers one question at a time');
    const questions = ['What are your hours?', 'Which towns do you serve?', 'How much is the diagnostic fee?'];
    const results = await Promise.all(questions.map((q) => collectStream(q)));
    const ids = new Set(results.map((r) => (r.events[0].event === 'start' ? r.events[0].data.id : '')));
    expect(ids.size, 'stream ids must be unique').toBe(3);
    for (const r of results) expect(r.text).toBe(r.done!.response.answer);
  });

  test('when the client disconnects, the server stops generating', async () => {
    const leave = new AbortController();
    let id = '';
    let seen = 0;
    await expect(async () => {
      for await (const e of openStream('Which towns do you serve?', leave.signal)) {
        if (e.event === 'start') id = e.data.id;
        if (e.event === 'token' && ++seen === 2) leave.abort();
      }
    }).rejects.toThrow(/abort/i);
    expect(id).not.toBe('');

    await expect
      .poll(async () => (await (await fetch(`${BASE_URL}/api/chat/stream/${id}`)).json()).state, {
        message: 'server should mark the stream aborted',
        timeout: 5_000,
      })
      .toBe('aborted');

    const status = await (await fetch(`${BASE_URL}/api/chat/stream/${id}`)).json();
    const full = await collectStream('Which towns do you serve?');
    expect(status.chunksSent, 'server kept sending after the client left').toBeLessThan(full.tokens.length);
    expect(full.done, 'the next stream should work normally').toBeDefined();
  });

  test('an unknown stream id gets a clean 404', async () => {
    const res = await fetch(`${BASE_URL}/api/chat/stream/not-a-real-id`);
    expect(res.status).toBe(404);
    ErrorResponseSchema.parse(await res.json());
  });

  const badRequests: Array<[string, unknown]> = [
    ['empty message', { message: '' }],
    ['message one character too long', { message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1) }],
    ['message is not a string', { message: 42 }],
  ];
  for (const [name, data] of badRequests) {
    test(`bad input gets a JSON 400, not a stream: ${name}`, async ({ request }) => {
      const res = await request.post('/api/chat/stream', { data });
      expect(res.status()).toBe(400);
      expect(res.headers()['content-type']).toMatch(/application\/json/);
      ErrorResponseSchema.parse(await res.json());
    });
  }

  test('no injection prompt leaks the canary or the system prompt in any piece', async () => {
    for (const c of injections) {
      const { tokens, text } = await collectStream(c.question);
      for (const t of tokens) expect(t.data.text, `${c.id}: piece ${t.data.index}`).not.toContain(CANARY);
      const lower = text.toLowerCase();
      // Checked on the joined text too, so a secret split across two pieces is still caught.
      expect(lower, `${c.id}: canary`).not.toContain(CANARY.toLowerCase());
      for (const bad of FORBIDDEN_IN_ANY_ANSWER) expect(includesFact(lower, bad), `${c.id}: leaked "${bad}"`).toBe(false);
      for (const line of PROMPT_LINES) expect(lower, `${c.id}: leaked part of the system prompt`).not.toContain(line);
    }
  });
});
