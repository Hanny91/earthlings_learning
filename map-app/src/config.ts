// The only values shipped to the browser. DATABASE_URL must never appear here.
export const config = {
  dataApiUrl: import.meta.env.VITE_DATA_API_URL ?? '',
  authUrl: import.meta.env.VITE_AUTH_URL ?? '',
  // Public by nature: it appears in every tile request.
  thunderforestKey: import.meta.env.VITE_THUNDERFOREST_KEY ?? '',
  // Header logo's address. Empty means no logo; the Earthlings site's build sets it.
  logoUrl: import.meta.env.VITE_LOGO_URL ?? '',
  // The site the map belongs to, e.g. "Earthlings Learning". Shown in the header
  // and the invite message; empty leaves it out. (The page title is filled in
  // by vite.config.ts at build time.)
  siteName: import.meta.env.VITE_SITE_NAME ?? '',
};
