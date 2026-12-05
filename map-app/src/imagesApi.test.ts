import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteMapImage,
  forgetImageUrl,
  getImageAlignment,
  getImageUrl,
  listOrganisationImages,
  onImagesChange,
  saveAlignment,
  type ControlPoint,
  type Corners,
} from './imagesApi';
import { callAt, DATA_API_URL, jsonResponse, mockFetch } from './testing';

vi.mock('./auth', () => ({ getAccessToken: async () => 'token' }));
vi.mock('./config', async () => {
  const { DATA_API_URL } = await import('./testing');
  return { config: { dataApiUrl: DATA_API_URL, authUrl: '', thunderforestKey: '' } };
});

const points: ControlPoint[] = [
  { px: 0, py: 0, lng: -5, lat: 50 },
  { px: 100, py: 0, lng: -4.99, lat: 50 },
  { px: 100, py: 100, lng: -4.99, lat: 49.99 },
];
const corners: Corners = [
  { lng: -5, lat: 50 },
  { lng: -4.99, lat: 50 },
  { lng: -4.99, lat: 49.99 },
  { lng: -5, lat: 49.99 },
];

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('listOrganisationImages', () => {
  it('asks for the organisation’s photos, newest first, and marks which are aligned', async () => {
    const fetch = mockFetch(() =>
      jsonResponse([
        { id: 2, title: 'B', captured_on: null, byte_size: 10, width: 4, height: 3, corners, created_at: 't2' },
        { id: 1, title: 'A', captured_on: '2026-05-01', byte_size: 20, width: 4, height: 3, corners: null, created_at: 't1' },
      ]),
    );
    const photos = await listOrganisationImages('org-1');

    const url = new URL(callAt(fetch).url);
    expect(url.pathname).toBe('/rest/v1/map_images');
    expect(url.searchParams.get('organisation_id')).toBe('eq.org-1');
    expect(url.searchParams.get('order')).toBe('created_at.desc');
    expect(photos.map((p) => [p.id, p.aligned])).toEqual([
      [2, true],
      [1, false],
    ]);
    expect(photos[1]).toMatchObject({ capturedOn: '2026-05-01', byteSize: 20 });
  });
});

describe('getImageAlignment', () => {
  it('starts with no points for a photo that hasn’t been lined up', async () => {
    mockFetch(() => jsonResponse([{ width: 4000, height: 3000, control_points: null, corners: null }]));
    await expect(getImageAlignment(5)).resolves.toEqual({ width: 4000, height: 3000, controlPoints: [], corners: null });
  });

  it('returns the saved points for Re-align', async () => {
    mockFetch(() => jsonResponse([{ width: 4000, height: 3000, control_points: points, corners }]));
    const alignment = await getImageAlignment(5);
    expect(alignment.controlPoints).toEqual(points);
    expect(alignment.corners).toEqual(corners);
  });

  it('reports "no permission" when the photo is hidden', async () => {
    mockFetch(() => jsonResponse([]));
    await expect(getImageAlignment(5)).rejects.toThrow(/don't have permission to see it/);
  });
});

describe('saveAlignment', () => {
  it('patches the points and corners, then tells the map to redraw', async () => {
    const fetch = mockFetch(() => jsonResponse([{ id: 5 }]));
    const listener = vi.fn();
    const unsubscribe = onImagesChange(listener);
    await saveAlignment(5, points, corners);
    unsubscribe();

    const call = callAt(fetch);
    expect(call.method).toBe('PATCH');
    expect(call.url).toBe(`${DATA_API_URL}/map_images?id=eq.5&select=id`);
    expect(call.body).toEqual({ control_points: points, corners });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('explains a refused footprint (23514) as points that disagree', async () => {
    mockFetch(() => jsonResponse({ code: '23514', message: 'corners cross' }, 400));
    await expect(saveAlignment(5, points, corners)).rejects.toThrow(/points don't agree with each other/);
  });

  it('reports "no permission" and doesn’t redraw when nothing is updated', async () => {
    mockFetch(() => jsonResponse([]));
    const listener = vi.fn();
    const unsubscribe = onImagesChange(listener);
    await expect(saveAlignment(5, points, corners)).rejects.toThrow(/don't have permission to change it/);
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('deleteMapImage', () => {
  it('deletes the photo and tells the map to redraw', async () => {
    const fetch = mockFetch(() => jsonResponse([{ id: 5 }]));
    const listener = vi.fn();
    const unsubscribe = onImagesChange(listener);
    await deleteMapImage(5);
    unsubscribe();
    expect(callAt(fetch).method).toBe('DELETE');
    expect(listener).toHaveBeenCalledOnce();
  });

  it('reports "no permission" when nothing is deleted', async () => {
    mockFetch(() => jsonResponse([]));
    await expect(deleteMapImage(5)).rejects.toThrow(/don't have permission to delete it/);
  });
});

describe('getImageUrl', () => {
  // "hello" in base64; the bytes don't need to be a real JPEG here.
  const BASE64 = 'aGVsbG8=';

  it('downloads each photo once per page load and decodes the base64', async () => {
    const fetch = mockFetch(() => jsonResponse(BASE64));
    const createObjectURL = vi.spyOn(URL, 'createObjectURL');
    const [first, second] = await Promise.all([getImageUrl(11), getImageUrl(11)]);

    expect(first).toBe(second);
    expect(first).toMatch(/^blob:/);
    const apiCalls = fetch.mock.calls.filter(([input]) => !String(input).startsWith('data:'));
    expect(apiCalls).toHaveLength(1);
    expect(callAt(fetch).url).toBe(`${DATA_API_URL}/rpc/map_image_base64?image_id=11`);

    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('image/jpeg');
    expect(await blob.text()).toBe('hello');
    forgetImageUrl(11);
  });

  it('tries again after a failed download', async () => {
    let fail = true;
    mockFetch(() => (fail ? jsonResponse({ code: 'P0002', message: 'not found' }, 404) : jsonResponse(BASE64)));
    await expect(getImageUrl(12)).rejects.toThrow();
    fail = false;
    await expect(getImageUrl(12)).resolves.toMatch(/^blob:/);
    forgetImageUrl(12);
  });
});
