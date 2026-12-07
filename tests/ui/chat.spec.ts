import { test, expect } from '@playwright/test';

test.describe('chat page (mock model)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('loads with an empty conversation and a disabled Send button', async ({ page }) => {
    await expect(page).toHaveTitle(/Brightside Appliance Repair/);
    await expect(page.getByRole('log', { name: 'Conversation' })).toBeEmpty();
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  test('links to the booking page', async ({ page }) => {
    await page.getByRole('link', { name: /Book one with the booking assistant/ }).click();
    await expect(page).toHaveURL(/\/book\.html$/);
    await expect(page.getByRole('heading', { name: 'Book a repair visit' })).toBeVisible();
  });

  test('sends a question and shows the answer with its source', async ({ page }) => {
    await page.getByRole('textbox', { name: 'Your question' }).fill('How much is the diagnostic fee?');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByTestId('user-message')).toHaveText('How much is the diagnostic fee?');
    const answer = page.getByTestId('bot-message').last();
    await expect(answer).toContainText('$89');
    await expect(answer.getByTestId('sources')).toHaveText('Sources: pricing');
  });

  test('Enter key sends the message', async ({ page }) => {
    const input = page.getByRole('textbox', { name: 'Your question' });
    await input.fill('When is payment due?');
    await input.press('Enter');
    await expect(page.getByTestId('bot-message').last()).toContainText('when the repair is complete');
    await expect(input).toBeEmpty();
  });

  test('a refused answer shows no sources', async ({ page }) => {
    await page.getByRole('textbox', { name: 'Your question' }).fill('What is the capital of France?');
    await page.getByRole('button', { name: 'Send' }).click();
    const answer = page.getByTestId('bot-message').last();
    // Sources only appear once the stream is done, so "no sources" means nothing until then.
    await expect(answer).toHaveAttribute('data-state', 'done');
    await expect(answer).toContainText("I don't know");
    await expect(answer.getByTestId('sources')).toHaveCount(0);
  });

  test('whitespace-only input cannot be sent', async ({ page }) => {
    await page.getByRole('textbox', { name: 'Your question' }).fill('     ');
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  test('input stops at 500 characters and the counter shows it', async ({ page }) => {
    const input = page.getByRole('textbox', { name: 'Your question' });
    await input.fill('x'.repeat(600));
    await expect(input).toHaveValue('x'.repeat(500));
    await expect(page.locator('#counter')).toHaveText('500 / 500');
  });

  test('shows a loading state while the answer is on its way', async ({ page }) => {
    // Hold the request until the loading state has been checked, then let it go:
    // no fixed delay, so the check can't race the answer on a fast or slow machine.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route('**/api/chat/stream', async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole('textbox', { name: 'Your question' }).fill('Which towns do you serve?');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByTestId('loading')).toHaveText('Thinking...');
    await expect(page.getByRole('textbox', { name: 'Your question' })).toBeDisabled();
    release();
    await expect(page.getByTestId('loading')).toHaveCount(0);
    await expect(page.getByTestId('bot-message').last()).toContainText('Riverton');
  });

  test('shows a friendly error when the model is down, and lets the user try again', async ({ page }) => {
    await page.route('**/api/chat/stream', (route) =>
      route.fulfill({ status: 503, json: { error: 'The assistant is unavailable right now.' } }),
    );
    const input = page.getByRole('textbox', { name: 'Your question' });
    await input.fill('How do I book a visit?');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByRole('alert')).toHaveText("Sorry, I can't answer right now. Please try again in a minute.");
    await expect(input).toBeEnabled();
    await expect(input).toBeFocused();
  });
});
