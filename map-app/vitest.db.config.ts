// Database tests (db/tests/), run with `npm run test:db` against the Neon
// "dev" branch. Kept apart from the unit tests so `npm test` stays offline.
// See tests.md.

import { createRequire } from 'node:module';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);

// Only DEV_DATABASE_URL is read from .env.test; it isn't a VITE_ value, so it never reaches the app.
const databaseUrl = loadEnv('test', process.cwd(), 'DEV_').DEV_DATABASE_URL;
if (!databaseUrl) {
  // Asking for the database tests without a database is a mistake, not a reason to skip them.
  throw new Error(
    "DEV_DATABASE_URL isn't set. Put the dev branch's connection string in map-app/.env.test (see tests.md).",
  );
}

export default defineConfig({
  resolve: {
    // The tests live in db/, outside this package, so point them at its copy of pg.
    alias: { pg: require.resolve('pg') },
  },
  test: {
    include: ['../db/tests/**/*.test.ts'],
    env: { DEV_DATABASE_URL: databaseUrl },
    // Neon may need a moment to wake the branch's compute on the first query.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One file at a time, so tests that commit data don't overlap.
    fileParallelism: false,
  },
});
