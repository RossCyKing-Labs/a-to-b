import { describe, expect, it } from 'vitest';
import { SIZE_TARGETS, customTargetBytes, describeTradeoff } from '~/lib/compressCopy';

// Decimal units on purpose: a file under 100 000 bytes passes a "100 KB"
// form limit whether the form counts 1 KB as 1000 or 1024 bytes.
const KB = 1000;
const MB = 1000 * KB;

describe('SIZE_TARGETS', () => {
  it('offers the small form-upload limits people actually hit', () => {
    const bytes = SIZE_TARGETS.map((t) => t.bytes);
    for (const b of [100 * KB, 200 * KB, 500 * KB, 1 * MB, 2 * MB, 5 * MB]) {
      expect(bytes).toContain(b);
    }
  });

  it('is sorted smallest first', () => {
    const bytes = SIZE_TARGETS.map((t) => t.bytes);
    expect(bytes).toEqual([...bytes].sort((a, b) => a - b));
  });
});

describe('customTargetBytes', () => {
  it('converts KB and MB', () => {
    expect(customTargetBytes(300, 'KB')).toBe(300 * KB);
    expect(customTargetBytes(1.5, 'MB')).toBe(Math.round(1.5 * MB));
  });
  it('rejects zero, negatives, junk and targets below 10 KB', () => {
    expect(customTargetBytes(0.0001, 'KB')).toBeNull();
    expect(customTargetBytes(9, 'KB')).toBeNull();
    expect(customTargetBytes(10, 'KB')).toBe(10 * KB);
    expect(customTargetBytes(0, 'KB')).toBeNull();
    expect(customTargetBytes(-1, 'MB')).toBeNull();
    expect(customTargetBytes(Number.NaN, 'MB')).toBeNull();
  });
});

describe('describeTradeoff', () => {
  it('says nothing when the file was already small', () => {
    expect(describeTradeoff({ strategy: 'already-small' })).toBeNull();
  });

  it('says text is untouched for the image-only pass', () => {
    expect(describeTradeoff({ strategy: 'image-recompress' })).toMatch(/text.*untouched/i);
  });

  it('names the DPI and says text stays selectable when flattened', () => {
    const s = describeTradeoff({ strategy: 'rasterize', dpiUsed: 150, greyPages: 0, bilevelPages: 0 })!;
    expect(s).toMatch(/150 dpi/);
    expect(s).toMatch(/selectable/i);
    expect(s).not.toMatch(/small print/i);
  });

  it('mentions greyscale and black-and-white pages', () => {
    const s = describeTradeoff({ strategy: 'rasterize', dpiUsed: 150, greyPages: 2, bilevelPages: 1 })!;
    expect(s).toMatch(/2 pages in greyscale/);
    expect(s).toMatch(/1 page as sharp black-and-white/);
  });

  it('says what greyscale and black-and-white can lose, so nobody is surprised', () => {
    const bw = describeTradeoff({ strategy: 'rasterize', dpiUsed: 150, greyPages: 0, bilevelPages: 3 })!;
    expect(bw).toMatch(/light shading/i);
    expect(bw).toMatch(/colour/i);
    const grey = describeTradeoff({ strategy: 'rasterize', dpiUsed: 150, greyPages: 3, bilevelPages: 0 })!;
    expect(grey).toMatch(/colour/i);
    const colour = describeTradeoff({ strategy: 'rasterize', dpiUsed: 150, greyPages: 0, bilevelPages: 0 })!;
    expect(colour).not.toMatch(/shading|colour/i);
  });

  it('warns plainly when the DPI is low enough to blur small print', () => {
    const s = describeTradeoff({ strategy: 'rasterize', dpiUsed: 72, greyPages: 0, bilevelPages: 0 })!;
    expect(s).toMatch(/small print/i);
  });
});
