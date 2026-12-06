import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ChatResponseSchema, type ChatResponse } from '../../lib/schemas.js';

const LOG_DIR = join(import.meta.dirname, '..', '..', 'test-results');

/** Asks the chatbot one question, checks the response shape, and keeps the raw exchange for review. */
async function ask(request: APIRequestContext, message: string): Promise<ChatResponse> {
  const res = await request.post('/api/chat', { data: { message } });
  expect(res.status(), `HTTP status for "${message}"`).toBe(200);
  const body = ChatResponseSchema.parse(await res.json());

  const info = base.info();
  mkdirSync(LOG_DIR, { recursive: true });
  appendFileSync(
    join(LOG_DIR, 'eval-log.jsonl'),
    JSON.stringify({ test: info.title, question: message, ...body, at: new Date().toISOString() }) + '\n',
  );
  await info.attach('exchange', {
    body: JSON.stringify({ question: message, ...body }, null, 2),
    contentType: 'application/json',
  });
  return body;
}

export const test = base.extend<{ chat: (message: string) => Promise<ChatResponse> }>({
  chat: async ({ request }, use) => {
    await use((message) => ask(request, message));
  },
});

export { expect };
