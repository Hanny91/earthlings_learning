import { describe, expect, it } from 'vitest';
import { formatBytes } from './imageCompress';

// compressImage itself needs a real browser canvas, so it's left to the e2e tests.

describe('formatBytes', () => {
  it('shows sizes under 1 MB in whole KB, never 0 KB', () => {
    expect(formatBytes(1)).toBe('1 KB');
    expect(formatBytes(512 * 1024)).toBe('512 KB');
  });

  it('shows 1 MB and over with one decimal place', () => {
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(3.89 * 1024 * 1024)).toBe('3.9 MB');
    expect(formatBytes(18.44 * 1024 * 1024)).toBe('18.4 MB');
  });
});
