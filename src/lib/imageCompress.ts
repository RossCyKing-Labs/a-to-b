/**
 * Image compression: make photos and screenshots smaller, in the browser.
 *
 * Levers, in order of how little they cost visually:
 *   1. Re-encode with a better encoder (mozjpeg / libwebp / oxipng) — often
 *      30–60% off a phone photo with no visible change.
 *   2. Cap the dimensions (a 4032 px phone photo is rarely needed at full size).
 *   3. With a size target: the highest quality that fits, shrinking the
 *      dimensions a step only when quality would otherwise drop below 40
 *      (see imagePlan.searchToTarget).
 * Never hands back a bigger file than it was given in the same format.
 */
import { decodeImage, encodeImage, rasterize, type ImageFormat } from './imageCodec';
import { detectImageType } from './fileTypes';
import { capPixels, fitWithin, searchToTarget, SCALE_STEPS } from './imagePlan';

export type CompressFormat = 'keep' | ImageFormat;

export interface ImageCompressOptions {
  /** Output format; 'keep' keeps the input's (HEIC/GIF become JPEG/PNG). */
  format: CompressFormat;
  /** Longest edge in pixels; undefined keeps the original size. */
  maxDim?: number;
  /** Get under this many bytes (lossy formats search quality, PNG shrinks). */
  targetBytes?: number;
  /** 0–100 for JPEG/WebP when there's no target. */
  quality?: number;
}

export interface ImageCompressResult {
  blob: Blob;
  format: ImageFormat;
  width: number;
  height: number;
  /** Quality used (JPEG/WebP only). */
  quality?: number;
  /** False when a size target was asked for and couldn't be reached. */
  metTarget: boolean;
  /** True when re-encoding didn't help and the original file was returned. */
  keptOriginal: boolean;
  /**
   * True when the format changed (e.g. HEIC → JPG) and the new file is not
   * smaller than the input — the UI must not present it as a saving.
   */
  largerThanInput: boolean;
}

/** Which format "keep" means for a given input. */
export async function resolveFormat(file: File, format: CompressFormat): Promise<ImageFormat> {
  if (format !== 'keep') return format;
  const t = await detectImageType(file);
  if (t === 'png' || t === 'gif') return 'png';
  if (t === 'webp') return 'webp';
  return 'jpeg'; // jpeg, heic (browsers can't write HEIC), anything else
}

export async function compressImage(
  file: File,
  opts: ImageCompressOptions,
): Promise<ImageCompressResult> {
  const format = await resolveFormat(file, opts.format);
  const inputType = await detectImageType(file);
  const sameFormat = format === inputType;

  const bitmap = await decodeImage(file);
  try {
    const fitted = fitWithin(bitmap.width, bitmap.height, opts.maxDim);
    const base = capPixels(fitted.width, fitted.height);
    const resized = base.width !== bitmap.width || base.height !== bitmap.height;

    // Keep one scale's pixels at a time so the quality search only re-encodes.
    let cached: { scale: number; img: ImageData } | null = null;
    const pixelsAt = (scale: number) => {
      if (!cached || cached.scale !== scale) {
        const w = Math.max(1, Math.round(base.width * scale));
        const h = Math.max(1, Math.round(base.height * scale));
        cached = { scale, img: rasterize(bitmap, w, h, format === 'jpeg') };
      }
      return cached.img;
    };

    let blob: Blob;
    let scale = 1;
    let quality: number | undefined;
    let metTarget = true;

    if (opts.targetBytes && format !== 'png') {
      // Hold on to one candidate, not every attempt. searchToTarget only ever
      // raises quality among fits, so the latest fit is the best fit; with no
      // fit, it returns the smallest miss.
      const target = opts.targetBytes;
      let kept: { key: string; blob: Blob; fits: boolean } | null = null;
      const r = await searchToTarget(async (s, q) => {
        const b = await encodeImage(pixelsAt(s), format, q);
        const fits = b.size <= target;
        if (!kept || fits || (!kept.fits && b.size < kept.blob.size)) {
          kept = { key: `${s}@${q}`, blob: b, fits };
        }
        return b.size;
      }, target);
      const chosen = kept as { key: string; blob: Blob } | null;
      blob =
        chosen && chosen.key === `${r.scale}@${r.quality}`
          ? chosen.blob
          : await encodeImage(pixelsAt(r.scale), format, r.quality); // defensive; not expected
      scale = r.scale;
      quality = r.quality;
      metTarget = r.met;
    } else if (opts.targetBytes) {
      // Lossless PNG: only dimensions can move. Step down until it fits.
      let best: { blob: Blob; scale: number } | null = null;
      for (const s of SCALE_STEPS) {
        const b = await encodeImage(pixelsAt(s), 'png', 100);
        if (!best || b.size < best.blob.size) best = { blob: b, scale: s };
        if (b.size <= opts.targetBytes) break;
      }
      blob = best!.blob;
      scale = best!.scale;
      metTarget = blob.size <= opts.targetBytes;
    } else {
      quality = format === 'png' ? undefined : (opts.quality ?? 75);
      blob = await encodeImage(pixelsAt(1), format, quality ?? 100);
    }

    const width = Math.max(1, Math.round(base.width * scale));
    const height = Math.max(1, Math.round(base.height * scale));

    // Never hand back something bigger than the input in the same format at
    // the same size — the original was already the better file.
    if (sameFormat && !resized && scale === 1 && blob.size >= file.size) {
      return {
        blob: file,
        format,
        width: bitmap.width,
        height: bitmap.height,
        metTarget: !opts.targetBytes || file.size <= opts.targetBytes,
        keptOriginal: true,
        largerThanInput: false,
      };
    }
    return {
      blob,
      format,
      width,
      height,
      quality,
      metTarget,
      keptOriginal: false,
      largerThanInput: blob.size >= file.size,
    };
  } finally {
    bitmap.close();
  }
}
