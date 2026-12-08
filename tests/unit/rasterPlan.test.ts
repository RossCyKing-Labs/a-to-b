import { describe, expect, it } from 'vitest';
import {
  QUALITY_PATH,
  classifyPage,
  packBilevel,
  shouldSkipDpi,
  choosePageImage,
  capRenderScale,
  MAX_PAGE_PIXELS,
} from '~/lib/rasterPlan';

/** Build an RGBA buffer filled by a per-pixel function. */
function rgba(w: number, h: number, fn: (x: number, y: number) => [number, number, number]) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 255;
    }
  }
  return px;
}

describe('QUALITY_PATH', () => {
  it('never re-renders a DPI: DPIs strictly descend', () => {
    for (let i = 1; i < QUALITY_PATH.length; i++) {
      expect(QUALITY_PATH[i].dpi).toBeLessThan(QUALITY_PATH[i - 1].dpi);
    }
  });

  it('goes below the old 72 dpi / q28 floor', () => {
    const last = QUALITY_PATH[QUALITY_PATH.length - 1];
    expect(last.dpi).toBeLessThan(72);
  });

  it('never drops JPEG quality below 24 (blocking artefacts ruin text)', () => {
    for (const rung of QUALITY_PATH) {
      for (const q of rung.qualities) expect(q).toBeGreaterThanOrEqual(24);
    }
  });

  it('lists qualities high → low within each DPI', () => {
    for (const rung of QUALITY_PATH) {
      const sorted = [...rung.qualities].sort((a, b) => b - a);
      expect(rung.qualities).toEqual(sorted);
    }
  });
});

describe('classifyPage', () => {
  it('a colourful page is neither grey nor bilevel', () => {
    const px = rgba(40, 40, (x, y) => [(x * 6) % 256, (y * 6) % 256, 128]);
    expect(classifyPage(px, 40, 40)).toEqual({ grey: false, bilevel: false });
  });

  it('black text on white is grey and bilevel', () => {
    const px = rgba(100, 100, (x, y) => {
      if (y % 10 === 0 && x > 10 && x < 90) return [0, 0, 0];
      if (y % 50 === 1 && x > 10 && x < 90) return [128, 128, 128]; // a few AA edge pixels
      return [255, 255, 255];
    });
    expect(classifyPage(px, 100, 100)).toEqual({ grey: true, bilevel: true });
  });

  it('a greyscale photo is grey but NOT bilevel (thresholding would destroy it)', () => {
    const px = rgba(64, 64, (x) => {
      const v = (x * 4) % 256;
      return [v, v, v];
    });
    expect(classifyPage(px, 64, 64)).toEqual({ grey: true, bilevel: false });
  });

  it('tolerates slight colour noise from scanned paper', () => {
    const px = rgba(50, 50, (x, y) => ((x + y) % 7 === 0 ? [250, 247, 240] : [255, 255, 255]));
    expect(classifyPage(px, 50, 50).grey).toBe(true);
  });

  it('a blue-ink signature makes the page colour', () => {
    const px = rgba(100, 100, (x, y) =>
      y > 40 && y < 60 && x > 20 && x < 80 ? [20, 40, 200] : [255, 255, 255],
    );
    expect(classifyPage(px, 100, 100).grey).toBe(false);
  });
});

describe('packBilevel', () => {
  it('packs rows MSB-first, 1 = white, 0 = black, rows padded to a byte', () => {
    // 10 px wide → 2 bytes per row. Row: B W B W W W W W | W B
    const pattern = [0, 255, 0, 255, 255, 255, 255, 255, 255, 0];
    const px = rgba(10, 1, (x) => [pattern[x], pattern[x], pattern[x]]);
    const out = packBilevel(px, 10, 1);
    expect(out.length).toBe(2);
    expect(out[0]).toBe(0b01011111);
    // second byte: bit7 = W(1), bit6 = B(0), padding bits = 0
    expect(out[1]).toBe(0b10000000);
  });

  it('thresholds anti-aliased grey: dark-grey → black, light-grey → white', () => {
    const px = rgba(2, 1, (x) => (x === 0 ? [100, 100, 100] : [210, 210, 210]));
    expect(packBilevel(px, 2, 1)[0]).toBe(0b01000000);
  });
});

describe('shouldSkipDpi', () => {
  const MB = 1024 * 1024;

  it('skips a DPI predicted to be far over target', () => {
    // 10 MB at 200 dpi → ~5.6 MB at 150 dpi by area: nowhere near 200 KB.
    expect(shouldSkipDpi(10 * MB, 200, 150, 200 * 1024)).toBe(true);
  });

  it('keeps a DPI that might fit', () => {
    // 1.2 MB at 150 dpi → ~0.77 MB at 120 dpi by area; target 1 MB.
    expect(shouldSkipDpi(1.2 * MB, 150, 120, 1 * MB)).toBe(false);
  });

  it('never skips when there is no previous measurement', () => {
    expect(shouldSkipDpi(undefined, undefined, 150, 1)).toBe(false);
  });
});

describe('choosePageImage', () => {
  it('uses bilevel when the page is eligible and bilevel is smaller', () => {
    expect(choosePageImage(50_000, 20_000)).toBe('bilevel');
  });
  it('keeps JPEG when it is smaller', () => {
    expect(choosePageImage(15_000, 20_000)).toBe('jpeg');
  });
  it('keeps JPEG when the page is not eligible', () => {
    expect(choosePageImage(50_000, undefined)).toBe('jpeg');
  });
});

describe('capRenderScale', () => {
  it('leaves normal pages alone', () => {
    // A4 at 200 dpi ≈ 3.9 M px — fine.
    expect(capRenderScale(595, 842, 200 / 72)).toBeCloseTo(200 / 72);
  });

  it('caps huge pages under the iOS canvas limit', () => {
    // A0 poster at 200 dpi would be ~140 M px.
    const s = capRenderScale(2384, 3370, 200 / 72);
    expect(2384 * s * 3370 * s).toBeLessThanOrEqual(MAX_PAGE_PIXELS);
    expect(s).toBeLessThan(200 / 72);
  });
});
