/**
 * Image decode/encode for the image tools. Browser-only (canvas + WASM).
 *
 * Decode: the browser's own decoder first (Safari reads iPhone HEIC photos
 * natively); if that fails on a HEIC file, a WebAssembly libheif build is
 * loaded on demand (~1.5 MB, only ever fetched for HEIC files).
 *
 * Encode: mozjpeg for JPEG and libwebp for WebP (both WASM, same output in
 * every browser — Safari's canvas can't write WebP at all), canvas + oxipng
 * for PNG. Re-encoding drops EXIF metadata, including GPS location.
 */
import { encodeJpeg } from './jpegEncoder';
import { detectImageType } from './fileTypes';

export type ImageFormat = 'png' | 'jpeg' | 'webp';

export const MIME: Record<ImageFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

export const EXT: Record<ImageFormat, string> = {
  png: 'png',
  jpeg: 'jpg',
  webp: 'webp',
};

/** Decode any supported image file (PNG, JPEG, WebP, GIF, HEIC) to a bitmap. */
export async function decodeImage(file: File): Promise<ImageBitmap> {
  try {
    // 'from-image' applies the EXIF orientation so phone photos stay upright.
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (err) {
    if ((await detectImageType(file)) !== 'heic') throw err;
    const { decodeHeic } = await import('./heicDecode');
    const imageData = await decodeHeic(await file.arrayBuffer());
    return createImageBitmap(imageData);
  }
}

type Canvas2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function makeContext(width: number, height: number): Canvas2D {
  if (typeof OffscreenCanvas !== 'undefined') {
    const ctx = new OffscreenCanvas(width, height).getContext('2d');
    if (ctx) return ctx;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not get a 2D rendering context.');
  return ctx;
}

/**
 * Draw a bitmap at the given size and read back its pixels. `opaque` paints
 * white behind transparency first (JPEG has no alpha channel; without this,
 * transparent areas turn black).
 */
export function rasterize(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  opaque: boolean,
): ImageData {
  const ctx = makeContext(width, height);
  if (opaque) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  const img = ctx.getImageData(0, 0, width, height);
  // A canvas over the browser's memory limit reads back as all-transparent
  // instead of throwing. Opaque output was painted white first, so alpha 0
  // means the canvas failed — say so rather than return a blank image.
  if (opaque && img.data[3] === 0 && img.data[img.data.length - 1] === 0) {
    throw new Error('This image is too large for this browser to process.');
  }
  return img;
}

async function encodePngCanvas(img: ImageData): Promise<ArrayBuffer> {
  const ctx = makeContext(img.width, img.height);
  ctx.putImageData(img, 0, 0);
  const canvas = ctx.canvas;
  const blob =
    typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas
      ? await canvas.convertToBlob({ type: 'image/png' })
      : await new Promise<Blob>((resolve, reject) =>
          (canvas as HTMLCanvasElement).toBlob(
            (b) => (b ? resolve(b) : reject(new Error('PNG encode failed.'))),
            'image/png',
          ),
        );
  return blob.arrayBuffer();
}

/**
 * Encode pixels. `quality` is 0–100 and applies to JPEG and WebP; PNG is
 * lossless and runs through oxipng for the smallest lossless file.
 */
export async function encodeImage(
  img: ImageData,
  format: ImageFormat,
  quality: number,
): Promise<Blob> {
  if (format === 'jpeg') {
    const bytes = await encodeJpeg(img.data, img.width, img.height, quality);
    return new Blob([bytes as BlobPart], { type: MIME.jpeg });
  }
  if (format === 'webp') {
    const { encode } = await import('@jsquash/webp');
    const buf = await encode(img, { quality, method: 4 });
    return new Blob([buf], { type: MIME.webp });
  }
  const png = await encodePngCanvas(img);
  try {
    const { optimise } = await import('@jsquash/oxipng');
    const smaller = await optimise(png, { level: 2, interlace: false });
    return new Blob([smaller.byteLength < png.byteLength ? smaller : png], { type: MIME.png });
  } catch {
    return new Blob([png], { type: MIME.png });
  }
}

/** Replace (or add) the file extension for a converted file. */
export function newFilename(originalName: string, format: ImageFormat, suffix = ''): string {
  const dotIdx = originalName.lastIndexOf('.');
  const stem = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  return `${stem}${suffix}.${EXT[format]}`;
}
