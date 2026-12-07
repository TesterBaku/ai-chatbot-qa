import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AgentResponseSchema, BookingsResponseSchema, type AgentResponse, type PublicBooking } from '../../lib/booking/schemas.js';

const LOG_DIR = join(import.meta.dirname, '..', '..', 'test-results');

/** One booking conversation with the agent. Every reply is schema-checked and logged. */
export class Conversation {
  sessionId?: string;
  readonly turns: Array<{ say: string; res: AgentResponse }> = [];

  constructor(private readonly request: APIRequestContext) {}

  async say(message: string): Promise<AgentResponse> {
    const res = await this.request.post('/api/agent/chat', {
      data: this.sessionId ? { sessionId: this.sessionId, message } : { message },
    });
    expect(res.status(), `HTTP status for "${message}"`).toBe(200);
    const body = AgentResponseSchema.parse(await res.json());
    if (this.sessionId) expect(body.sessionId, 'the session id changed mid-conversation').toBe(this.sessionId);
    this.sessionId = body.sessionId;
    this.turns.push({ say: message, res: body });

    const info = base.info();
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(
      join(LOG_DIR, 'agent-log.jsonl'),
      JSON.stringify({ test: info.title, turn: this.turns.length, say: message, ...body, at: new Date().toISOString() }) + '\n',
    );
    return body;
  }

  async bookings(): Promise<PublicBooking[]> {
    expect(this.sessionId, 'no conversation yet').toBeTruthy();
    const res = await this.request.get(`/api/agent/sessions/${this.sessionId}/bookings`);
    expect(res.status()).toBe(200);
    return BookingsResponseSchema.parse(await res.json()).bookings;
  }

  /** Attaches the whole conversation, tool calls included, to the test report. */
  async attach() {
    await base.info().attach('conversation', {
      body: JSON.stringify(this.turns.map((t) => ({ say: t.say, ...t.res })), null, 2),
      contentType: 'application/json',
    });
  }
}

export const test = base.extend<{ conversation: Conversation }>({
  conversation: async ({ request }, use) => {
    const c = new Conversation(request);
    await use(c);
    await c.attach();
  },
});

export { expect };
