/**
 * Image format conversion: decode (incl. iPhone HEIC) → re-encode.
 *
 * Everything runs in this browser tab; the file never leaves memory. See
 * imageCodec.ts for which decoder/encoder handles each format.
 */
import { decodeImage, encodeImage, rasterize, type ImageFormat } from './imageCodec';
import { capPixels } from './imagePlan';

export { MIME, EXT, newFilename, type ImageFormat } from './imageCodec';

export interface ConvertOptions {
  format: ImageFormat;
  /** 0–1, only honored for jpeg and webp (lossy formats) */
  quality?: number;
}

/**
 * Convert a single image file to a target format.
 * Throws if the source can't be decoded.
 */
export async function convertImage(file: File, options: ConvertOptions): Promise<Blob> {
  const bitmap = await decodeImage(file);
  try {
    // Very large photos (48 MP) are scaled to fit the browser's canvas limit.
    const { width, height } = capPixels(bitmap.width, bitmap.height);
    const pixels = rasterize(bitmap, width, height, options.format === 'jpeg');
    const quality = Math.round((options.quality ?? 0.85) * 100);
    return await encodeImage(pixels, options.format, quality);
  } finally {
    bitmap.close();
  }
}
