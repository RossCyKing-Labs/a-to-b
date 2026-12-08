/**
 * Pure planning helpers for the flatten (rasterize) half of target-size
 * compression. No DOM, no WASM — everything here is unit-testable in Node.
 *
 * Three ideas make "smaller but still readable" possible:
 *
 *  1. A quality PATH, not a grid. Each DPI is rendered once and tried at a
 *     couple of moderate JPEG qualities before stepping down a DPI. A page at
 *     120 dpi / q62 reads better than one at 200 dpi / q28 for about the same
 *     bytes, so we never sit at max DPI with rock-bottom quality.
 *  2. Greyscale where the page is already grey. Black-and-white pages lose
 *     nothing visible when the colour channels are dropped.
 *  3. Sharp black-and-white (1-bit) for text-only pages. A 1-bit page at
 *     150 dpi keeps crisp letter edges and usually deflates smaller than any
 *     JPEG of the same page — the same trick scanners use for documents.
 */

export interface QualityRung {
  dpi: number;
  /** JPEG qualities to try at this DPI, high → low. */
  qualities: readonly number[];
}

/**
 * The search path. DPIs strictly descend (each is rendered once); qualities
 * stay moderate — below ~q24 JPEG blocking makes text worse than a lower DPI
 * would. 60 dpi is the floor: below it, ordinary body text stops being
 * legible at all.
 */
export const QUALITY_PATH: readonly QualityRung[] = [
  { dpi: 200, qualities: [80, 65] },
  { dpi: 150, qualities: [72, 58] },
  { dpi: 120, qualities: [62, 50] },
  { dpi: 100, qualities: [56, 44] },
  { dpi: 85, qualities: [50, 40] },
  { dpi: 72, qualities: [46, 36] },
  { dpi: 60, qualities: [40, 30] },
];

/**
 * Below this DPI 1-bit text breaks up, so bilevel is not offered. 100 dpi is
 * fax-class: blockier than a scan, but letters stay crisp and readable, which
 * beats a blurry 60 dpi greyscale page.
 */
export const BILEVEL_MIN_DPI = 100;

/** iOS Safari refuses canvases above ~16.7 M px; stay under it. */
export const MAX_PAGE_PIXELS = 16_000_000;

/** Channel spread above which a pixel counts as "coloured". */
const CHROMA_THRESHOLD = 48;
/** Share of coloured pixels a page may have and still be treated as grey. */
const MAX_COLOUR_FRACTION = 0.003;
/** Luma band treated as midtone (neither ink nor paper). */
const MID_LOW = 64;
const MID_HIGH = 192;
/** Share of midtone pixels a page may have and still be treated as text-only. */
const MAX_MIDTONE_FRACTION = 0.04;
/** Luma at or above which a pixel becomes white in 1-bit output. */
const BILEVEL_THRESHOLD = 160;

const luma = (r: number, g: number, b: number) => (r * 299 + g * 587 + b * 114) / 1000;

export interface PageClass {
  /** No meaningful colour — safe to encode as greyscale. */
  grey: boolean;
  /** Grey AND almost no midtones — safe to encode as 1-bit black/white. */
  bilevel: boolean;
}

/** Classify a rendered RGBA page. Samples large pages for speed. */
export function classifyPage(pixels: Uint8ClampedArray, width: number, height: number): PageClass {
  const total = width * height;
  // ~250k samples is plenty for a fraction estimate.
  const step = Math.max(1, Math.floor(total / 250_000));
  let sampled = 0;
  let coloured = 0;
  let midtone = 0;
  for (let p = 0; p < total; p += step) {
    const i = p * 4;
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    sampled++;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max - min > CHROMA_THRESHOLD) coloured++;
    const y = luma(r, g, b);
    if (y >= MID_LOW && y < MID_HIGH) midtone++;
  }
  const grey = coloured / sampled <= MAX_COLOUR_FRACTION;
  const bilevel = grey && midtone / sampled <= MAX_MIDTONE_FRACTION;
  return { grey, bilevel };
}

/**
 * Pack an RGBA page into 1-bit rows for a PDF /DeviceGray image with
 * /BitsPerComponent 1: MSB first, 1 = white, 0 = black, each row padded to a
 * whole byte.
 */
export function packBilevel(pixels: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const rowBytes = Math.ceil(width / 8);
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (luma(pixels[i], pixels[i + 1], pixels[i + 2]) >= BILEVEL_THRESHOLD) {
        out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return out;
}

/**
 * Should the search skip rendering `nextDpi`? Predicts the next DPI's size
 * from the last measured one by pixel area, with a generous 0.6 factor for
 * the lower qualities it will also try. Skipping only costs sharpness, never
 * correctness, but the factor keeps it from skipping a rung that could fit.
 */
export function shouldSkipDpi(
  lastMinBytes: number | undefined,
  lastDpi: number | undefined,
  nextDpi: number,
  targetBytes: number,
): boolean {
  if (lastMinBytes === undefined || lastDpi === undefined) return false;
  const predicted = lastMinBytes * (nextDpi / lastDpi) ** 2 * 0.6;
  return predicted > targetBytes;
}

/** For one page at one rung: JPEG or 1-bit? 1-bit only if eligible and smaller. */
export function choosePageImage(
  jpegBytes: number,
  bilevelBytes: number | undefined,
): 'jpeg' | 'bilevel' {
  return bilevelBytes !== undefined && bilevelBytes < jpegBytes ? 'bilevel' : 'jpeg';
}

/** Lower the render scale for a page whose pixel count would exceed MAX_PAGE_PIXELS. */
export function capRenderScale(pointWidth: number, pointHeight: number, scale: number): number {
  const px = pointWidth * scale * pointHeight * scale;
  if (px <= MAX_PAGE_PIXELS) return scale;
  // Shave a hair off so rounding up to whole pixels can't tip it over.
  return Math.sqrt(MAX_PAGE_PIXELS / (pointWidth * pointHeight)) * 0.999;
}
