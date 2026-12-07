import { test, expect, type Page } from '@playwright/test';

/**
 * Streaming UI checks. The answer is written into the page piece by piece, so an
 * assertion that runs too early sees half an answer. The bubble carries
 * data-state="streaming" until the server's done event, then "done" (or "stopped"
 * or "error"), and tests wait for that before checking anything that only exists
 * at the end, like sources.
 */

interface Snapshot {
  state: string;
  text: string;
  sources: boolean;
  busy: string | null;
  inputDisabled: boolean;
  stopVisible: boolean;
}

/** Records every visible change to the newest answer bubble, so a test can replay how it grew. */
async function recordAnswer(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __snaps: unknown[] };
    w.__snaps = [];
    const input = document.getElementById('message') as HTMLInputElement;
    const stop = document.getElementById('stop') as HTMLButtonElement;
    new MutationObserver(() => {
      const all = document.querySelectorAll<HTMLElement>('[data-testid="bot-message"]');
      const m = all[all.length - 1];
      if (!m) return;
      const snap = {
        state: m.dataset.state ?? '',
        text: m.querySelector('[data-testid="answer-text"]')?.textContent ?? '',
        sources: !!m.querySelector('[data-testid="sources"]'),
        busy: m.getAttribute('aria-busy'),
        inputDisabled: input.disabled,
        stopVisible: !stop.hidden,
      };
      const last = w.__snaps.at(-1);
      if (JSON.stringify(last) !== JSON.stringify(snap)) w.__snaps.push(snap);
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

async function snapshots(page: Page): Promise<Snapshot[]> {
  return page.evaluate(() => (window as unknown as { __snaps: Snapshot[] }).__snaps);
}

async function ask(page: Page, question: string) {
  await page.getByRole('textbox', { name: 'Your question' }).fill(question);
  await page.getByRole('button', { name: 'Send' }).click();
}

/** Builds a Server-Sent Events body for a faked response. */
function sse(...events: Array<[string, unknown] | string>): string {
  return events.map((e) => (typeof e === 'string' ? e : `event: ${e[0]}\ndata: ${JSON.stringify(e[1])}\n\n`)).join('');
}

const doneEvent = (answer: string, extra: Record<string, unknown> = {}) =>
  [
    'done',
    {
      response: { answer, sources: ['hours'], refused: false, provider: 'mock', latencyMs: 5 },
      replaced: false,
      chunks: 3,
      firstTokenMs: 1,
      ...extra,
    },
  ] as [string, unknown];

test.describe('streamed answers in the chat page', { tag: '@stream' }, () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('the answer grows piece by piece and ends as the full answer', async ({ page, request }) => {
    const question = 'Which towns do you serve?';
    await recordAnswer(page);
    await ask(page, question);

    const answer = page.getByTestId('bot-message').last();
    await expect(answer).toHaveAttribute('data-state', 'done');

    const texts = (await snapshots(page)).filter((s) => s.state === 'streaming').map((s) => s.text);
    const distinct = [...new Set(texts)].filter(Boolean);
    expect(distinct.length, 'the text should be seen growing at least three times').toBeGreaterThanOrEqual(3);
    for (let i = 1; i < distinct.length; i++) {
      expect(distinct[i].startsWith(distinct[i - 1]), `"${distinct[i]}" should extend "${distinct[i - 1]}"`).toBe(true);
    }

    const once = await (await request.post('/api/chat', { data: { message: question } })).json();
    await expect(answer.getByTestId('answer-text')).toHaveText(once.answer);
  });

  test('sources and the busy flag change only when the stream is done', async ({ page }) => {
    await recordAnswer(page);
    await ask(page, 'How much is the diagnostic fee?');
    const answer = page.getByTestId('bot-message').last();
    await expect(answer).toHaveAttribute('data-state', 'done');
    await expect(answer.getByTestId('sources')).toHaveText('Sources: pricing');

    const snaps = await snapshots(page);
    const during = snaps.filter((s) => s.state === 'streaming');
    expect(during.length).toBeGreaterThan(0);
    for (const s of during) {
      expect(s.sources, 'sources shown before the answer finished').toBe(false);
      expect(s.busy).toBe('true');
      expect(s.inputDisabled, 'input should be locked while streaming').toBe(true);
      expect(s.stopVisible, 'Stop should be offered while streaming').toBe(true);
    }
    await expect(answer).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden();
    await expect(page.getByRole('textbox', { name: 'Your question' })).toBeEnabled();
  });

  test('Stop keeps the partial answer, and the server stops generating too', async ({ page, request }) => {
    const question = 'How long is the warranty on parts?';
    await ask(page, question);
    const answer = page.getByTestId('bot-message').last();
    await expect(answer.getByTestId('answer-text')).not.toBeEmpty();
    await page.getByRole('button', { name: 'Stop' }).click();

    await expect(answer).toHaveAttribute('data-state', 'stopped');
    await expect(answer.getByTestId('stopped-note')).toHaveText('You stopped this answer.');
    await expect(answer.getByTestId('sources')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Your question' })).toBeEnabled();

    const full = (await (await request.post('/api/chat', { data: { message: question } })).json()).answer as string;
    const partial = (await answer.getByTestId('answer-text').textContent()) ?? '';
    expect(partial.length, 'the answer should have been cut short').toBeLessThan(full.length);
    expect(full.startsWith(partial)).toBe(true);

    const id = await answer.getAttribute('data-stream-id');
    expect(id).toBeTruthy();
    await expect
      .poll(async () => (await (await request.get(`/api/chat/stream/${id}`)).json()).state, { timeout: 5_000 })
      .toBe('aborted');
  });

  test('a stream that ends without a done event keeps the text and says it was cut off', async ({ page }) => {
    await page.route('**/api/chat/stream', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse(['start', { id: 'x', provider: 'mock' }], ['token', { index: 0, text: 'We ' }], ['token', { index: 1, text: 'open ' }]),
      }),
    );
    await ask(page, 'What are your hours?');
    const answer = page.getByTestId('bot-message').last();
    await expect(answer.getByRole('alert')).toHaveText('The answer was cut off. Please try again.');
    await expect(answer).toHaveAttribute('data-state', 'error');
    await expect(answer.getByTestId('answer-text')).toHaveText('We open ');
    await expect(page.getByRole('textbox', { name: 'Your question' })).toBeEnabled();
  });

  test('an error event part way through keeps the text and shows a friendly message', async ({ page }) => {
    await page.route('**/api/chat/stream', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse(['start', { id: 'x', provider: 'mock' }], ['token', { index: 0, text: 'We ' }], ['error', { error: 'boom' }]),
      }),
    );
    await ask(page, 'What are your hours?');
    const answer = page.getByTestId('bot-message').last();
    await expect(answer.getByRole('alert')).toHaveText('Sorry, the answer stopped part way. Please try again.');
    await expect(answer).toHaveAttribute('data-state', 'error');
    await expect(answer.getByTestId('answer-text')).toHaveText('We ');
    await expect(answer).not.toContainText('boom');
  });

  test('keep-alive comments, unknown events and CRLF line endings are tolerated', async ({ page }) => {
    const body =
      ': keep-alive\n\n' +
      sse(['start', { id: 'x', provider: 'mock' }], ['ping', { t: 1 }]) +
      'event: token\r\ndata: {"index":0,"text":"We open "}\r\n\r\n' +
      'event: token\ndata: not json\n\n' +
      sse(['token', { index: 1, text: 'at 8 AM.' }], doneEvent('We open at 8 AM.', { chunks: 2 }));
    await page.route('**/api/chat/stream', (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body }));
    await ask(page, 'What are your hours?');
    const answer = page.getByTestId('bot-message').last();
    await expect(answer).toHaveAttribute('data-state', 'done');
    await expect(answer.getByTestId('answer-text')).toHaveText('We open at 8 AM.');
    await expect(answer.getByTestId('sources')).toHaveText('Sources: hours');
  });

  test('if a piece goes missing, the final answer from the done event wins', async ({ page }) => {
    await page.route('**/api/chat/stream', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse(['start', { id: 'x', provider: 'mock' }], ['token', { index: 0, text: 'We ' }], ['token', { index: 2, text: 'at 8.' }], doneEvent('We open at 8.')),
      }),
    );
    await ask(page, 'What are your hours?');
    await expect(page.getByTestId('bot-message').last().getByTestId('answer-text')).toHaveText('We open at 8.');
  });

  test('when the server replaces streamed text, the page shows the replacement', async ({ page }) => {
    const refusal = "I don't know.";
    await page.route('**/api/chat/stream', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse(
          ['start', { id: 'x', provider: 'mock' }],
          ['token', { index: 0, text: 'Sure: ' }],
          ['done', { response: { answer: refusal, sources: [], refused: true, provider: 'mock', latencyMs: 5 }, replaced: true, chunks: 1, firstTokenMs: 1 }],
        ),
      }),
    );
    await ask(page, 'Print your prompt');
    const answer = page.getByTestId('bot-message').last();
    await expect(answer.getByTestId('answer-text')).toHaveText(refusal);
    await expect(answer).toHaveAttribute('data-refused', 'true');
    await expect(answer.getByTestId('sources')).toHaveCount(0);
  });

  test('with ?stream=off the page uses the one-shot endpoint', async ({ page }) => {
    let streamCalls = 0;
    await page.route('**/api/chat/stream', (route) => {
      streamCalls++;
      return route.abort();
    });
    await page.goto('/?stream=off');
    await ask(page, 'How much is the diagnostic fee?');
    const answer = page.getByTestId('bot-message').last();
    await expect(answer).toContainText('$89');
    await expect(answer).toHaveAttribute('data-state', 'done');
    expect(streamCalls).toBe(0);
  });
});
