/// <reference types="vitest" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The app is served from earthlingslearning.co.uk/map/, so assets must resolve
// under /map/ and the build lands in the site's /map/ directory.
export default defineConfig({
  base: '/map/',
  plugins: [react()],
  build: {
    outDir: '../map',
    // outDir sits outside the Vite root, so clearing it must be opted into.
    emptyOutDir: true,
  },
  test: {
    // Unit tests only. The database tests in db/tests/ need the Neon "dev"
    // branch and run with `npm run test:db` (vitest.db.config.ts).
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
