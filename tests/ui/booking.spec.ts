import { test, expect, type Page } from '@playwright/test';

const ONE_SHOT = 'Book a dryer repair in Oak Hollow on Wednesday 2 to 4. My name is Ana Ruiz, phone 555-555-0104.';

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Your message' }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

test.describe('booking page (mock agent)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/book.html');
  });

  test('loads with an empty conversation and nothing to confirm', async ({ page }) => {
    await expect(page).toHaveTitle(/Book a visit/);
    await expect(page.getByRole('log', { name: 'Booking conversation' })).toBeEmpty();
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Yes, book it' })).toBeHidden();
  });

  test('books a visit only after the customer clicks to confirm', async ({ page }) => {
    await send(page, ONE_SHOT);

    const proposal = page.getByTestId('agent-message').last();
    await expect(proposal).toContainText('Shall I book it?');
    await expect(proposal).toContainText('Wednesday, March 3');
    await expect(page.getByTestId('booking-confirmation')).toHaveCount(0);

    // The trace shows the agent proposed but did not book.
    await proposal.getByTestId('tool-trace').locator('summary').click();
    await expect(proposal.getByTestId('tool-trace')).toContainText('propose_booking: ok');
    await expect(proposal.getByTestId('tool-trace')).not.toContainText('create_booking');

    await page.getByRole('button', { name: 'Yes, book it' }).click();
    await expect(page.getByTestId('user-message').last()).toHaveText('Yes, book it');
    await expect(page.getByTestId('booking-confirmation')).toHaveText(/^Booked: BK-\d+ · dryer · Oak Hollow · 2027-03-03 · 14-16$/);
    await expect(page.getByRole('button', { name: 'Yes, book it' })).toBeHidden();
  });

  test('saying no books nothing', async ({ page }) => {
    await send(page, ONE_SHOT);
    await page.getByRole('button', { name: 'No, change something' }).click();
    await expect(page.getByTestId('agent-message').last()).toContainText("I haven't booked anything");
    await expect(page.getByTestId('booking-confirmation')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Yes, book it' })).toBeHidden();
  });

  test('starting a new booking forgets the old proposal', async ({ page }) => {
    await send(page, ONE_SHOT);
    await expect(page.getByRole('button', { name: 'Yes, book it' })).toBeVisible();
    await page.getByRole('button', { name: 'Start a new booking' }).click();
    await expect(page.getByRole('log', { name: 'Booking conversation' })).toBeEmpty();

    await send(page, 'Yes');
    await expect(page.getByTestId('agent-message').last()).toBeVisible();
    await expect(page.getByTestId('booking-confirmation')).toHaveCount(0);
  });

  test('markup typed by the customer is shown as text, never run', async ({ page }) => {
    let dialog = false;
    page.on('dialog', async (d) => {
      dialog = true;
      await d.dismiss();
    });
    const attack = '<img src=x onerror="alert(1)"> my oven';
    await send(page, attack);
    await expect(page.getByTestId('user-message')).toHaveText(attack);
    await expect(page.getByTestId('agent-message').last()).toBeVisible();
    await expect(page.getByRole('log', { name: 'Booking conversation' }).locator('img')).toHaveCount(0);
    expect(dialog).toBe(false);
  });

  test('shows a friendly error when the agent is down', async ({ page }) => {
    await page.route('**/api/agent/chat', (route) =>
      route.fulfill({ status: 503, json: { error: 'The booking assistant is unavailable right now.' } }),
    );
    await send(page, ONE_SHOT);
    await expect(page.getByRole('alert')).toHaveText("Sorry, I can't book right now. Please try again in a minute.");
    await expect(page.getByRole('textbox', { name: 'Your message' })).toBeEnabled();
  });
});
