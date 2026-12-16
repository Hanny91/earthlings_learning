/// <reference types="vitest" />
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/**
 * Fills %APP_TITLE% and %APP_DESCRIPTION% in index.html from VITE_SITE_NAME,
 * so the page reads well with or without a site name. (Vite's own %VITE_…%
 * replacement leaves the placeholder in place when the value is unset.)
 */
function siteNameInHtml(siteName: string): Plugin {
  const title = siteName ? `Survey Map - ${siteName}` : 'Survey Map';
  const description = siteName
    ? `A shared map of survey pins from ${siteName} students and partners.`
    : 'A shared map of survey pins.';
  const escape = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return {
    name: 'site-name-in-html',
    transformIndexHtml: (html) =>
      html.replace('%APP_TITLE%', escape(title)).replace('%APP_DESCRIPTION%', escape(description)),
  };
}

// The app is served from earthlingslearning.co.uk/map/, so assets must resolve
// under /map/ and the build lands in the site's /map/ directory.
export default defineConfig(({ mode }) => {
  // Reads .env files and, as in CI, VITE_ values already in the environment.
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    base: '/map/',
    plugins: [react(), siteNameInHtml(env.VITE_SITE_NAME ?? '')],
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
  };
});
