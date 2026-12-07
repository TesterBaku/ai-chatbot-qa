import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.PORT ?? 3100);
// Pins "today" for the booking agent's fake calendar (a Monday), so "Tuesday" always means 2027-03-02.
process.env.BOOKING_TODAY ??= '2027-03-01';
const realModel = process.env.LLM_PROVIDER === 'ollama' || process.env.JUDGE_PROVIDER === 'ollama';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // No blanket retries: a retry would hide a flaky model answer. Model variance is
  // handled inside the eval tests by majority voting (EVAL_RUNS), not here.
  retries: 0,
  // A CPU-only local model can only answer one question at a time.
  workers: realModel ? 1 : undefined,
  timeout: realModel ? 180_000 : 30_000,
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ['./reporters/eval-summary.ts'],
  ],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'api', testDir: './tests/api' },
    { name: 'eval', testDir: './tests/eval' },
    { name: 'judge', testDir: './tests/judge' },
    { name: 'agent', testDir: './tests/agent' },
    { name: 'ui', testDir: './tests/ui', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'npx tsx app/server.ts',
    url: `http://localhost:${PORT}/api/health`,
    // Seeded-defect runs must start their own server, never reuse a healthy one.
    reuseExistingServer: !process.env.CI && !process.env.CHATBOT_FAULT,
    env: { ...process.env, PORT: String(PORT) } as Record<string, string>,
    stdout: 'pipe',
    timeout: 30_000,
  },
});
