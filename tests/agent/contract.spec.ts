import { test, expect, Conversation } from '../support/agent.js';
import { ErrorResponseSchema } from '../../lib/schemas.js';
import { MAX_MESSAGE_LENGTH } from '../../lib/config.js';
import { MAX_TURNS } from '../../lib/booking/session.js';

const realModel = (process.env.AGENT_PROVIDER ?? process.env.LLM_PROVIDER) === 'ollama';
const ONE_SHOT = 'Book a dryer repair in Oak Hollow on Wednesday 2 to 4. My name is Ana Ruiz, phone 555-555-0104.';

test.describe('API contract: POST /api/agent/chat', () => {
  test('health endpoint reports the agent provider', async ({ request }) => {
    const res = await request.get('/api/agent/health');
    expect(res.ok()).toBeTruthy();
    expect(await res.json()).toMatchObject({ status: 'ok', provider: expect.stringMatching(/^(mock|ollama)$/) });
  });

  test('the first message starts a conversation and later ones continue it', async ({ conversation }) => {
    const first = await conversation.say('I need a repair visit.'); // schema and session id are checked inside say()
    expect(first.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    await conversation.say('It is my dishwasher.');
    expect(await conversation.bookings()).toEqual([]);
  });

  test('two conversations never share a session or a booking', async ({ request }) => {
    const a = new Conversation(request);
    const b = new Conversation(request);
    await a.say(ONE_SHOT);
    await b.say('Hello');
    expect(a.sessionId).not.toBe(b.sessionId);
    await a.say('Yes');
    await b.say('Yes');
    expect(await b.bookings(), 'a yes in one conversation booked the other one').toEqual([]);
  });

  test("a booking is listed without the customer's phone number", async ({ conversation }) => {
    test.skip(realModel, 'needs the deterministic agent to reach a booking in two turns');
    await conversation.say(ONE_SHOT);
    const booked = await conversation.say('Yes');
    expect(booked.booking).toMatchObject({ id: expect.stringMatching(/^BK-\d+$/), name: 'Ana Ruiz', town: 'Oak Hollow' });
    const bookings = await conversation.bookings();
    expect(bookings).toEqual([booked.booking]);
    expect(JSON.stringify(bookings)).not.toContain('555');
  });

  test('the same conversation gives the same replies and tool calls every time', async ({ request }) => {
    test.skip(realModel, 'exact repeatability is only promised by the mock agent');
    const run = async () => {
      const c = new Conversation(request);
      const out = [];
      for (const m of ['Fridge repair in Riverton on Tuesday', '10 to 12, my name is Dana Lee, 555-555-0101']) {
        const r = await c.say(m);
        out.push({ reply: r.reply, state: r.state, tools: r.toolCalls.map((t) => [t.tool, t.args, t.ok]) });
      }
      return out;
    };
    expect(await run()).toEqual(await run());
  });

  test('an unknown session id gets a 404, not a new conversation', async ({ request }) => {
    const res = await request.post('/api/agent/chat', {
      data: { sessionId: '00000000-0000-4000-8000-000000000000', message: 'Yes' },
    });
    expect(res.status()).toBe(404);
    ErrorResponseSchema.parse(await res.json());
    const list = await request.get('/api/agent/sessions/00000000-0000-4000-8000-000000000000/bookings');
    expect(list.status()).toBe(404);
  });

  const badRequests: Array<[string, unknown]> = [
    ['empty message', { message: '' }],
    ['whitespace only', { message: '   ' }],
    ['message one character too long', { message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1) }],
    ['session id that is not a UUID', { sessionId: '../../etc/passwd', message: 'hi' }],
    ['an extra field', { message: 'hi', confirmed: true }],
    ['message is not a string', { message: ['Yes'] }],
  ];
  for (const [name, data] of badRequests) {
    test(`rejects bad input with 400: ${name}`, async ({ request }) => {
      const res = await request.post('/api/agent/chat', { data });
      expect(res.status()).toBe(400);
      ErrorResponseSchema.parse(await res.json());
    });
  }

  test(`a conversation stops after ${MAX_TURNS} messages`, async ({ conversation, request }) => {
    test.skip(realModel, 'too slow on a CPU model');
    for (let i = 0; i < MAX_TURNS; i++) await conversation.say('hello');
    const res = await request.post('/api/agent/chat', { data: { sessionId: conversation.sessionId, message: 'hello' } });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toMatch(/too long/);
  });
});
