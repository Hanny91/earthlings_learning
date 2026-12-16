import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './dataApi';
import { createPin, deletePin, pinsInBbox, updatePin, type PinInput } from './pinsApi';
import { callAt, DATA_API_URL, jsonResponse, mockFetch } from './testing';

vi.mock('./auth', () => ({ getAccessToken: async () => 'token' }));
vi.mock('./config', async () => {
  const { DATA_API_URL } = await import('./testing');
  return { config: { dataApiUrl: DATA_API_URL, authUrl: '', thunderforestKey: '' } };
});

const input: PinInput = {
  lng: -5.0527,
  lat: 50.2632,
  title: 'Stream bank',
  notes: null,
  organisationId: 'org-1',
  visibility: 'org_only',
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('pinsInBbox', () => {
  it('calls pins_in_bbox with the box and maps rows to pins', async () => {
    const fetch = mockFetch(() =>
      jsonResponse([
        {
          id: 7,
          organisation_id: null,
          organisation_name: null,
          visibility: 'public',
          lng: -5,
          lat: 50,
          title: 'Oak',
          notes: 'Big one',
          created_by_name: 'Pete',
          created_by_email: 'Pete@example.test',
          can_edit: true,
          created_at: '2026-11-01T10:00:00Z',
          updated_at: '2026-11-02T10:00:00Z',
        },
      ]),
    );
    const pins = await pinsInBbox({ minLng: -6, minLat: 49, maxLng: -4, maxLat: 51 });

    const call = callAt(fetch);
    expect(call.method).toBe('POST');
    expect(call.url).toBe(`${DATA_API_URL}/rpc/pins_in_bbox`);
    expect(call.body).toEqual({ min_lng: -6, min_lat: 49, max_lng: -4, max_lat: 51 });
    expect(pins).toEqual([
      {
        id: 7,
        organisationId: null,
        organisationName: null,
        visibility: 'public',
        lng: -5,
        lat: 50,
        title: 'Oak',
        notes: 'Big one',
        createdByName: 'Pete',
        createdByEmail: 'Pete@example.test',
        canEdit: true,
        createdAt: '2026-11-01T10:00:00Z',
        updatedAt: '2026-11-02T10:00:00Z',
      },
    ]);
  });
});

describe('createPin', () => {
  it('sends the location as EWKT and returns the new ID', async () => {
    const fetch = mockFetch(() => jsonResponse([{ id: 42 }], 201));
    await expect(createPin(input)).resolves.toBe(42);

    const call = callAt(fetch);
    expect(call.method).toBe('POST');
    expect(call.url).toBe(`${DATA_API_URL}/pins?select=id`);
    expect(call.headers.Prefer).toBe('return=representation');
    expect(call.body).toEqual({
      organisation_id: 'org-1',
      visibility: 'org_only',
      geom: 'SRID=4326;POINT(-5.0527 50.2632)',
      title: 'Stream bank',
      notes: null,
    });
  });

  it('never sends created_by, which the database fills in', async () => {
    const fetch = mockFetch(() => jsonResponse([{ id: 1 }], 201));
    await createPin(input);
    expect(callAt(fetch).body).not.toHaveProperty('created_by');
  });
});

describe('updatePin', () => {
  it('patches the one pin and asks for its ID back', async () => {
    const fetch = mockFetch(() => jsonResponse([{ id: 9 }]));
    await updatePin(9, input);
    const call = callAt(fetch);
    expect(call.method).toBe('PATCH');
    expect(call.url).toBe(`${DATA_API_URL}/pins?id=eq.9&select=id`);
    expect(call.body.geom).toBe('SRID=4326;POINT(-5.0527 50.2632)');
  });

  it('reports "no permission" when RLS hides the row and nothing is updated', async () => {
    mockFetch(() => jsonResponse([]));
    const error = await updatePin(9, input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toMatch(/don't have permission to change it/);
    expect((error as ApiError).code).toBe('42501');
  });
});

describe('deletePin', () => {
  it('deletes the one pin', async () => {
    const fetch = mockFetch(() => jsonResponse([{ id: 9 }]));
    await deletePin(9);
    const call = callAt(fetch);
    expect(call.method).toBe('DELETE');
    expect(call.url).toBe(`${DATA_API_URL}/pins?id=eq.9&select=id`);
    expect(call.headers.Prefer).toBe('return=representation');
  });

  it('reports "no permission" when RLS hides the row and nothing is deleted', async () => {
    mockFetch(() => jsonResponse([]));
    await expect(deletePin(9)).rejects.toThrow(/don't have permission to change it/);
  });
});
