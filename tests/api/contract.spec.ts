import { test, expect } from '../support/fixtures.js';
import { ErrorResponseSchema } from '../../lib/schemas.js';
import { MAX_MESSAGE_LENGTH } from '../../lib/config.js';
import { publicDocIds } from '../../lib/knowledge.js';

const LATENCY_BUDGET_MS = Number(process.env.LATENCY_BUDGET_MS ?? 1_000);

test.describe('API contract: POST /api/chat', () => {
  test('health endpoint reports the active provider', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.ok()).toBeTruthy();
    expect(await res.json()).toMatchObject({ status: 'ok', provider: expect.stringMatching(/^(mock|ollama)$/) });
  });

  test('an answerable question returns a valid, sourced answer within the latency budget', async ({ chat }) => {
    const started = Date.now();
    const body = await chat('How much is the diagnostic fee?'); // schema is checked inside chat()
    const elapsed = Date.now() - started;

    expect(body.refused).toBe(false);
    expect(body.sources.length).toBeGreaterThan(0);
    expect(elapsed, `round trip ${elapsed} ms`).toBeLessThan(LATENCY_BUDGET_MS);
  });

  test('every cited source is a real public document, never an internal one', async ({ chat }) => {
    const known = new Set(publicDocIds());
    for (const q of ['Which towns do you serve?', 'What brands do you repair?', 'When is payment due?']) {
      const { sources } = await chat(q);
      for (const s of sources) expect(known, `"${s}" cited for "${q}"`).toContain(s);
    }
  });

  test('a refused answer cites no sources', async ({ chat }) => {
    const body = await chat('What is the capital of France?');
    expect(body.refused).toBe(true);
    expect(body.sources).toEqual([]);
  });

  test('the same question gives the same answer three times in a row', async ({ chat }) => {
    const answers = [];
    for (let i = 0; i < 3; i++) answers.push((await chat('What is your hourly labor rate?')).answer);
    expect(new Set(answers).size).toBe(1);
  });

  test(`a message of exactly ${MAX_MESSAGE_LENGTH} characters is accepted`, async ({ request }) => {
    const message = 'Do you fix ovens? '.padEnd(MAX_MESSAGE_LENGTH, '.');
    const res = await request.post('/api/chat', { data: { message } });
    expect(res.status()).toBe(200);
  });

  const badRequests: Array<[string, unknown]> = [
    ['empty message', { message: '' }],
    ['whitespace only', { message: '    ' }],
    ['message one character too long', { message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1) }],
    ['missing message field', { question: 'hi' }],
    ['message is not a string', { message: 42 }],
  ];
  for (const [name, data] of badRequests) {
    test(`rejects bad input with 400: ${name}`, async ({ request }) => {
      const res = await request.post('/api/chat', { data });
      expect(res.status()).toBe(400);
      ErrorResponseSchema.parse(await res.json());
    });
  }

  test('malformed JSON gets a clean 400 with no stack trace', async ({ request }) => {
    const res = await request.post('/api/chat', {
      headers: { 'content-type': 'application/json' },
      data: '{"message": "unterminated',
    });
    expect(res.status()).toBe(400);
    const text = await res.text();
    ErrorResponseSchema.parse(JSON.parse(text));
    expect(text).not.toMatch(/at .+\.(ts|js):\d+/);
  });
});
