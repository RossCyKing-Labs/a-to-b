/**
 * Pure planning helpers for image compression. No DOM, no WASM.
 *
 * "Get this photo under 200 KB" is solved as: keep the full size and find the
 * highest quality that fits; only if even a modest quality floor is too big,
 * shrink the dimensions a step and try again. A slightly smaller photo at
 * decent quality looks better than a full-size one full of JPEG blocks.
 */

export interface Size {
  width: number;
  height: number;
}

/** Scale so the long edge is at most `maxDim`. Never upscales. */
export function fitWithin(width: number, height: number, maxDim: number | undefined): Size {
  if (!maxDim) return { width, height };
  const longest = Math.max(width, height);
  if (longest <= maxDim) return { width, height };
  const s = maxDim / longest;
  return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)) };
}

/**
 * iOS Safari refuses canvases above ~16.7 M px — drawing a 48 MP iPhone photo
 * at full size silently yields blank pixels. Stay under it everywhere.
 */
export const MAX_IMAGE_PIXELS = 16_000_000;

/** Scale down (never up) so width × height ≤ maxPixels, keeping the aspect ratio. */
export function capPixels(width: number, height: number, maxPixels = MAX_IMAGE_PIXELS): Size {
  if (width * height <= maxPixels) return { width, height };
  const s = Math.sqrt(maxPixels / (width * height));
  return {
    width: Math.max(1, Math.floor(width * s)),
    height: Math.max(1, Math.floor(height * s)),
  };
}

/** Dimension steps, tried in order, as fractions of the starting size. */
export const SCALE_STEPS = [1, 0.85, 0.7, 0.55, 0.4, 0.3, 0.2] as const;

/** Lowest quality we'll accept before shrinking dimensions instead. */
export const MIN_QUALITY = 40;
export const MAX_QUALITY = 90;

export interface TargetSearchResult {
  scale: number;
  quality: number;
  size: number;
  met: boolean;
}

/**
 * Find the largest scale, then the highest quality at that scale, whose
 * encoded size is ≤ target. `encode(scale, quality)` returns the byte size.
 * At most ~7 encodes per scale step (one floor check plus a binary search).
 * If nothing fits, returns the smallest attempt with met = false.
 */
export async function searchToTarget(
  encode: (scale: number, quality: number) => Promise<number>,
  targetBytes: number,
): Promise<TargetSearchResult> {
  let smallest: TargetSearchResult | null = null;

  for (const scale of SCALE_STEPS) {
    const floorSize = await encode(scale, MIN_QUALITY);
    const floor: TargetSearchResult = {
      scale,
      quality: MIN_QUALITY,
      size: floorSize,
      met: floorSize <= targetBytes,
    };
    if (!smallest || floorSize < smallest.size) smallest = floor;
    if (!floor.met) continue;

    // Binary search the highest quality in [MIN_QUALITY, MAX_QUALITY] that fits.
    let best = floor;
    let lo = MIN_QUALITY + 1;
    let hi = MAX_QUALITY;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const size = await encode(scale, mid);
      if (size <= targetBytes) {
        best = { scale, quality: mid, size, met: true };
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  return smallest!;
}
