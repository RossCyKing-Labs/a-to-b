/**
 * Search-order tests for compressPdfToTarget. The renderer, JPEG encoder,
 * PDF assembler, image-only pass and qpdf are mocked with a simple size model
 * (bytes ∝ pixels × quality) so the test exercises only the search logic:
 * which passes run, in which order, and what is handed back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── size model ──────────────────────────────────────────────────────────────
const PAGES = 3;
/** Synthetic page: 2 in × 2 in, so pixels scale with dpi². */
const pagePx = (dpi: number) => dpi * 2;
const jpegSize = (dpi: number, q: number, grey = false) =>
  Math.round((pagePx(dpi) ** 2 * q) / 50 / (grey ? 1.5 : 1));
const OVERHEAD = 100;

// What kind of pixels the mocked renderer produces.
let pageKind: 'colour' | 'grey' | 'text' = 'colour';
let imagePassSizes: Record<string, number> = {};
/** Text pages look like grey midtones below this DPI (anti-aliasing), as real renders do. */
let textBlursBelow = 0;

function makePixels(w: number, h: number, dpi: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    const y = Math.floor(i / w);
    let r = 255;
    let g = 255;
    let b = 255;
    if (pageKind === 'colour') {
      r = (x * 7) % 256;
      g = (y * 5) % 256;
      b = 90;
    } else if (pageKind === 'grey' || (pageKind === 'text' && dpi < textBlursBelow)) {
      r = g = b = (x * 3) % 256; // a grey photo: lots of midtones
    } else if (y % 8 === 0) {
      r = g = b = 0; // text lines
    }
    px[i * 4] = r;
    px[i * 4 + 1] = g;
    px[i * 4 + 2] = b;
    px[i * 4 + 3] = 255;
  }
  return px;
}

const renderCalls: Array<[number, number]> = [];

vi.mock('~/lib/rasterizePipeline', () => ({
  openRenderSession: vi.fn(async () => ({
    numPages: PAGES,
    renderPage: vi.fn(async (index: number, dpi: number) => {
      renderCalls.push([index, dpi]);
      const n = pagePx(dpi);
      return {
        pixels: makePixels(n, n, dpi),
        pxWidth: n,
        pxHeight: n,
        pointWidth: 144,
        pointHeight: 144,
        textRuns: [],
      };
    }),
    destroy: vi.fn(async () => {}),
  })),
  // Bilevel rows deflate very well: model as 1/5 of the packed bytes.
  deflateBytes: vi.fn(
    (bytes: Uint8Array) => new Uint8Array(Math.max(1, Math.round(bytes.length / 5))),
  ),
  assembleRasterizedPdf: vi.fn(
    async (pages: Array<{ image: { kind: string; bytes?: Uint8Array; deflated?: Uint8Array } }>) => {
      const total = pages.reduce(
        (s, p) => s + (p.image.kind === 'jpeg' ? p.image.bytes!.length : p.image.deflated!.length),
        OVERHEAD,
      );
      return new Uint8Array(total);
    },
  ),
}));

vi.mock('~/lib/jpegEncoder', () => ({
  encodeJpeg: vi.fn(
    async (_px: Uint8ClampedArray, w: number, _h: number, q: number, opts?: { grey?: boolean }) =>
      new Uint8Array(Math.round((w * w * q) / 50 / (opts?.grey ? 1.5 : 1))),
  ),
}));

vi.mock('~/lib/pdfTools', () => ({
  compressPdf: vi.fn(async (_file: File, level: string) => {
    const size = imagePassSizes[level] ?? 10_000_000;
    return {
      blob: new Blob([new Uint8Array(size)]),
      finalSize: size,
      imagesRecompressed: 1,
      qpdfPassRan: false,
      qpdfHelped: false,
      smallerThanOriginal: true,
    };
  }),
}));

vi.mock('~/lib/qpdfClient', () => ({
  runQpdfPass: vi.fn(async (b: Uint8Array) => b),
}));

import { compressPdfToTarget } from '~/lib/compressToTarget';
import { QUALITY_PATH, BILEVEL_MIN_DPI } from '~/lib/rasterPlan';
import { compressPdf } from '~/lib/pdfTools';
import { encodeJpeg } from '~/lib/jpegEncoder';

const bigFile = () =>
  new File([new Uint8Array(20_000_000)], 'in.pdf', { type: 'application/pdf' });
const docSize = (dpi: number, q: number, grey = false) =>
  PAGES * jpegSize(dpi, q, grey) + OVERHEAD;

beforeEach(() => {
  renderCalls.length = 0;
  pageKind = 'colour';
  imagePassSizes = {};
  textBlursBelow = 0;
  vi.clearAllMocks();
});

describe('compressPdfToTarget search', () => {
  it('tries Light, Balanced and the new Tight image-only pass before flattening', async () => {
    await compressPdfToTarget(bigFile(), 1_000);
    const levels = vi.mocked(compressPdf).mock.calls.map((c) => c[1]);
    expect(levels).toEqual(['low', 'medium', 'tight']);
  });

  it('returns the Tight image-only result when it fits — text stays vector', async () => {
    imagePassSizes = { low: 9_000_000, medium: 6_000_000, tight: 900_000 };
    const r = await compressPdfToTarget(bigFile(), 1_000_000);
    expect(r.strategy).toBe('image-recompress');
    expect(r.metTarget).toBe(true);
    expect(renderCalls).toHaveLength(0);
  });

  it('reaches a target the old 72 dpi / q28 floor could not', async () => {
    const floorRung = QUALITY_PATH[QUALITY_PATH.length - 1];
    const oldFloor = docSize(72, 28);
    const target = docSize(floorRung.dpi, floorRung.qualities[floorRung.qualities.length - 1]);
    expect(target).toBeLessThan(oldFloor); // sanity: unreachable before
    const r = await compressPdfToTarget(bigFile(), target);
    expect(r.metTarget).toBe(true);
    expect(r.dpiUsed).toBeLessThan(72);
  });

  it('renders each page at most once per DPI (one page of pixels in memory)', async () => {
    await compressPdfToTarget(bigFile(), 1_000);
    const seen = new Set(renderCalls.map(([i, d]) => `${i}@${d}`));
    expect(seen.size).toBe(renderCalls.length);
  });

  it('picks the first rung on the quality path that fits, not max DPI at rock-bottom quality', async () => {
    const rung = QUALITY_PATH[2];
    const target = docSize(rung.dpi, rung.qualities[0]);
    const r = await compressPdfToTarget(bigFile(), target);
    expect(r.dpiUsed).toBe(rung.dpi);
    expect(r.qualityUsed).toBe(rung.qualities[0]);
  });

  it('skips DPIs predicted to be far over target but always tries the last rung', async () => {
    await compressPdfToTarget(bigFile(), 1_000);
    const dpis = new Set(renderCalls.map(([, d]) => d));
    expect(dpis.has(QUALITY_PATH[QUALITY_PATH.length - 1].dpi)).toBe(true);
    expect(dpis.size).toBeLessThan(QUALITY_PATH.length);
  });

  it('encodes grey pages as greyscale JPEG and reports them', async () => {
    pageKind = 'grey';
    const r = await compressPdfToTarget(bigFile(), 1_000);
    const greyFlags = vi.mocked(encodeJpeg).mock.calls.map((c) => c[4]?.grey);
    expect(greyFlags.length).toBeGreaterThan(0);
    expect(greyFlags.every((g) => g === true)).toBe(true);
    expect(r.greyPages).toBe(PAGES);
    expect(r.bilevelPages).toBe(0);
  });

  it('uses sharp black-and-white for text-only pages when that is smaller', async () => {
    pageKind = 'text';
    const r = await compressPdfToTarget(bigFile(), 1_000);
    expect(r.bilevelPages).toBe(PAGES);
  });

  it('colour pages stay colour', async () => {
    const r = await compressPdfToTarget(bigFile(), 1_000);
    expect(r.greyPages).toBe(0);
    expect(r.bilevelPages).toBe(0);
  });

  it('hands back the smallest result and says it missed when nothing fits', async () => {
    const r = await compressPdfToTarget(bigFile(), 10);
    expect(r.metTarget).toBe(false);
    expect(r.finalSize).toBeGreaterThan(10);
  });

  it('offers sharp black-and-white down to 100 dpi before falling back to blurry greyscale', async () => {
    expect(BILEVEL_MIN_DPI).toBeLessThanOrEqual(100);
  });

  it('judges a page text-only at its sharpest render, not at blurry low DPIs', async () => {
    pageKind = 'text';
    textBlursBelow = 150; // anti-aliasing makes low-DPI renders look grey
    // Mock 1-bit size is pixels/40 per page: 1 000 B at 100 dpi, 1 440 B at 120.
    // Only 100-dpi black-and-white fits; greyscale JPEG at any DPI is far over.
    const target = PAGES * (pagePx(100) ** 2 / 40) + OVERHEAD + 50;
    const r = await compressPdfToTarget(bigFile(), target);
    expect(r.metTarget).toBe(true);
    expect(r.dpiUsed).toBe(100);
    expect(r.bilevelPages).toBe(PAGES);
  });
});

