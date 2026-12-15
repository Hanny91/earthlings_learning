// Database tests (db/tests/), run with `npm run test:db` against the Neon
// "dev" branch. Kept apart from the unit tests so `npm test` stays offline.
// See tests.md.

import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// Only DEV_DATABASE_URL is read from .env.test; it isn't a VITE_ value, so it never reaches the app.
const databaseUrl = loadEnv('test', process.cwd(), 'DEV_').DEV_DATABASE_URL;
if (!databaseUrl) {
  // Asking for the database tests without a database is a mistake, not a reason to skip them.
  throw new Error(
    "DEV_DATABASE_URL isn't set. Put the dev branch's connection string in map-app/.env.test (see tests.md).",
  );
}

export default defineConfig({
  test: {
    include: ['db/tests/**/*.test.ts'],
    env: { DEV_DATABASE_URL: databaseUrl },
    // Neon may need a moment to wake the branch's compute on the first query.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One file at a time, so tests that commit data don't overlap.
    fileParallelism: false,
  },
});
