/**
 * Size-target options and the plain-English "what did we trade away" line
 * for the PDF compressor. Pure, so it's unit-tested apart from the UI.
 */

/**
 * Decimal units, deliberately: a result under 100 000 bytes passes a "100 KB"
 * upload limit whether the form counts 1 KB as 1000 or 1024 bytes.
 */
export const KB = 1000;
export const MB = 1000 * KB;

/** Smallest custom target we accept; below this no real PDF page fits. */
export const MIN_TARGET_BYTES = 10 * KB;

export interface SizeTarget {
  label: string;
  bytes: number;
}

/**
 * Preset limits, smallest first. The KB rungs are the upload limits on
 * government, visa and job-application forms — the files people most often
 * can't get small enough elsewhere.
 */
export const SIZE_TARGETS: readonly SizeTarget[] = [
  { label: '100 KB', bytes: 100 * KB },
  { label: '200 KB', bytes: 200 * KB },
  { label: '500 KB', bytes: 500 * KB },
  { label: '1 MB', bytes: 1 * MB },
  { label: '2 MB', bytes: 2 * MB },
  { label: '5 MB', bytes: 5 * MB },
];

export type SizeUnit = 'KB' | 'MB';

/** Bytes for a custom target, or null if it isn't a number of at least 10 KB. */
export function customTargetBytes(value: number, unit: SizeUnit): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const bytes = Math.round(value * (unit === 'KB' ? KB : MB));
  return bytes >= MIN_TARGET_BYTES ? bytes : null;
}

export interface TradeoffInput {
  strategy: 'already-small' | 'image-recompress' | 'rasterize';
  dpiUsed?: number;
  greyPages?: number;
  bilevelPages?: number;
}

/** Below this DPI, 8–9 pt text gets soft enough to be worth a warning. */
const SMALL_PRINT_DPI = 96;

const pages = (n: number) => `${n} page${n === 1 ? '' : 's'}`;

/** One honest sentence about what the compression cost, or null if nothing. */
export function describeTradeoff(r: TradeoffInput): string | null {
  if (r.strategy === 'already-small') return null;
  if (r.strategy === 'image-recompress') {
    return 'Text and drawings are untouched; only photos and images were recompressed.';
  }
  const parts: string[] = [];
  if (r.greyPages) parts.push(`${pages(r.greyPages)} in greyscale`);
  if (r.bilevelPages) parts.push(`${pages(r.bilevelPages)} as sharp black-and-white`);
  const detail = parts.length ? ` (${parts.join(', ')})` : '';
  const dpi = r.dpiUsed ? ` at ${r.dpiUsed} dpi` : '';
  let s = `Pages were redrawn as images${dpi}${detail}. Text is still selectable and searchable.`;
  if (r.bilevelPages) {
    s += ' Black-and-white pages drop light shading and any small colour marks.';
  } else if (r.greyPages) {
    s += ' Greyscale pages lose any small colour marks.';
  }
  if (r.dpiUsed && r.dpiUsed < SMALL_PRINT_DPI) {
    s += ' Small print may be hard to read — zoom in to check before you send it.';
  }
  return s;
}
