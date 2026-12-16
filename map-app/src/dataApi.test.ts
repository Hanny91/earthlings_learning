import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, request } from './dataApi';
import { callAt, DATA_API_URL, jsonResponse, mockFetch } from './testing';

const token = vi.hoisted(() => ({ value: null as string | null }));

vi.mock('./auth', () => ({ getAccessToken: async () => token.value }));
vi.mock('./config', async () => {
  const { DATA_API_URL } = await import('./testing');
  return { config: { dataApiUrl: DATA_API_URL, authUrl: '', thunderforestKey: '' } };
});

beforeEach(() => {
  token.value = null;
  // toApiError logs the database's own wording for debugging.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('request', () => {
  it('appends the path straight onto the Data API URL', async () => {
    const fetch = mockFetch(() => jsonResponse([]));
    await request('POST', '/rpc/pins_in_bbox', { body: {} });
    expect(callAt(fetch).url).toBe(`${DATA_API_URL}/rpc/pins_in_bbox`);
  });

  it('sends no Authorization header when logged out, so the request runs as anonymous', async () => {
    const fetch = mockFetch(() => jsonResponse([]));
    await request('GET', '/pins');
    expect(callAt(fetch).headers).not.toHaveProperty('Authorization');
  });

  it('sends the access token as a bearer token when signed in', async () => {
    token.value = 'abc.def.ghi';
    const fetch = mockFetch(() => jsonResponse([]));
    await request('GET', '/pins');
    expect(callAt(fetch).headers.Authorization).toBe('Bearer abc.def.ghi');
  });

  it('asks for the written rows back only when told to', async () => {
    const fetch = mockFetch(() => jsonResponse([]));
    await request('POST', '/pins?select=id', { body: {}, returnRows: true });
    await request('POST', '/rpc/pins_in_bbox', { body: {} });
    expect(callAt(fetch, 0).headers.Prefer).toBe('return=representation');
    expect(callAt(fetch, 1).headers).not.toHaveProperty('Prefer');
  });

  it('sends a JSON body and Content-Type only when there is a body', async () => {
    const fetch = mockFetch(() => jsonResponse([]));
    await request('POST', '/rpc/x', { body: { a: 1 } });
    await request('GET', '/pins');
    expect(callAt(fetch, 0).headers['Content-Type']).toBe('application/json');
    expect(callAt(fetch, 0).body).toEqual({ a: 1 });
    expect(callAt(fetch, 1).headers).not.toHaveProperty('Content-Type');
    expect(callAt(fetch, 1).body).toBeUndefined();
  });

  it('treats 204 No Content as an empty list', async () => {
    mockFetch(() => jsonResponse(null, 204));
    await expect(request('DELETE', '/pins?id=eq.1')).resolves.toEqual([]);
  });

  it('gives a readable message when the server can’t be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(request('GET', '/pins')).rejects.toThrow("Couldn't reach the map server");
  });

  it('passes an abort through unchanged, so callers can ignore it', async () => {
    const abort = new DOMException('Aborted', 'AbortError');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abort));
    await expect(request('GET', '/pins')).rejects.toBe(abort);
  });
});

describe('request errors', () => {
  async function errorFor(status: number, body: unknown): Promise<ApiError> {
    mockFetch(() => (typeof body === 'string' ? new Response(body, { status }) : jsonResponse(body, status)));
    try {
      await request('GET', '/pins');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      return error as ApiError;
    }
    throw new Error('request did not fail');
  }

  it('turns the rate_limit hint into the "added a lot of pins" message', async () => {
    const error = await errorFor(400, { code: 'P0001', message: 'Rate limit reached…', hint: 'rate_limit' });
    expect(error.message).toMatch(/added a lot of pins recently/);
    expect(error.code).toBe('P0001');
  });

  it('turns the photo_limit hint into the "most photos allowed" message', async () => {
    const error = await errorFor(400, { code: 'P0001', message: '…', hint: 'photo_limit' });
    expect(error.message).toMatch(/most photos allowed/);
  });

  it('turns 42501 into a permission message', async () => {
    const error = await errorFor(403, { code: '42501', message: 'permission denied for table pins' });
    expect(error.message).toBe("You don't have permission to do that.");
    expect(error.code).toBe('42501');
  });

  it('turns 23514 (a check constraint) into an "invalid details" message', async () => {
    const error = await errorFor(400, { code: '23514', message: 'violates check constraint' });
    expect(error.message).toMatch(/details are invalid/);
  });

  it('turns 401 into a "session has expired" message', async () => {
    const error = await errorFor(401, { code: 'PGRST301', message: 'JWT expired' });
    expect(error.message).toMatch(/session has expired/);
  });

  it('turns 413 into a "file is too big" message', async () => {
    const error = await errorFor(413, 'Payload Too Large');
    expect(error.message).toMatch(/too big/);
  });

  it('falls back to the server’s own message for anything else', async () => {
    const error = await errorFor(400, { code: 'PGRST100', message: 'failed to parse filter' });
    expect(error.message).toBe('failed to parse filter');
    expect(error.code).toBe('PGRST100');
  });

  it('still fails readably when the error body isn’t JSON', async () => {
    const error = await errorFor(502, '<html>Bad Gateway</html>');
    expect(error.message).toBe('The map server returned an error (502).');
    expect(error.code).toBeUndefined();
  });
});
