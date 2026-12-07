import { join } from 'node:path';

/**
 * Where the test server listens. Not 3100, the port `npm start` uses, so a run
 * never reuses a dev server that was started with another model, fault or date.
 */
export const TEST_PORT = Number(process.env.TEST_PORT ?? 3101);
export const BASE_URL = `http://localhost:${TEST_PORT}`;

/**
 * Where tests write their logs and reports. The seeded-defect check points each
 * run at its own folder, so it never overwrites the real run's reports.
 */
export const RESULTS_DIR = process.env.RESULTS_DIR ?? join(import.meta.dirname, '..', '..', 'test-results');
