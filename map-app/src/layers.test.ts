import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBaseLayer } from './layers';

const config = vi.hoisted(() => ({ dataApiUrl: '', authUrl: '', thunderforestKey: '' }));
vi.mock('./config', () => ({ config }));

// Leaflet needs a browser to load, so tileLayer is replaced with one that records its arguments.
vi.mock('leaflet', () => ({
  default: { tileLayer: (url: string, options: Record<string, unknown>) => ({ url, options }) },
}));

type Recorded = { url: string; options: Record<string, unknown> };

beforeEach(() => {
  config.thunderforestKey = '';
});

describe('createBaseLayer', () => {
  it('uses Thunderforest Landscape, with the key as apikey, when a key is set', () => {
    config.thunderforestKey = 'tf-key';
    const layer = createBaseLayer() as unknown as Recorded;
    expect(layer.url).toBe('https://{s}.tile.thunderforest.com/landscape/{z}/{x}/{y}{r}.png?apikey={apikey}');
    expect(layer.options.apikey).toBe('tf-key');
    expect(layer.options.maxZoom).toBe(22);
    expect(layer.options.attribution).toMatch(/Thunderforest/);
  });

  it('falls back to OpenStreetMap, which stops at zoom 19, when there’s no key', () => {
    const layer = createBaseLayer() as unknown as Recorded;
    expect(layer.url).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(layer.options.maxZoom).toBe(19);
    expect(layer.options).not.toHaveProperty('apikey');
  });
});
