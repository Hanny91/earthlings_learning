// Helpers shared by the unit tests. Not imported by the app.

import { vi } from 'vitest';

export const DATA_API_URL = 'https://data.example.test/rest/v1';

/** A JSON response like the Data API's. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Replaces fetch with a mock that answers Data API calls with `respond`. data:
 * URLs still go to the real fetch, because imagesApi decodes base64 with one.
 */
export function mockFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const realFetch = globalThis.fetch;
  const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    return url.startsWith('data:') ? realFetch(url) : Promise.resolve(respond(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** The URL, method, headers and parsed body of the nth Data API call. */
export function callAt(mock: ReturnType<typeof mockFetch>, n = 0) {
  const calls = mock.mock.calls.filter(([input]) => !String(input).startsWith('data:'));
  const [input, init = {}] = calls[n];
  return {
    url: String(input),
    method: init.method,
    headers: (init.headers ?? {}) as Record<string, string>,
    body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
  };
}
