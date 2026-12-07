/**
 * Target-size PDF compression: "get this PDF under N megabytes (or kilobytes)."
 *
 * Most people don't want "Balanced" — they want their file under an upload
 * limit (a 200 KB form, a 2 MB job application). Here the user names the
 * size and we search for the sharpest output that still fits.
 *
 * Strategy — quality first, size guaranteed where physically possible:
 *   1. Already under target → hand it back untouched.
 *   2. Image-only passes (Light → Balanced → Tight). Text and vectors stay
 *      as sharp vector data; only embedded images are recompressed. If one
 *      fits, we're done and the text is perfect.
 *   3. Flatten: render each page and re-encode it, walking QUALITY_PATH
 *      (rasterPlan.ts) from sharp to small. Per page we use the cheapest
 *      faithful encoding: greyscale JPEG for pages with no colour, and sharp
 *      1-bit black/white for text-only pages when that is smaller. The first
 *      rung that fits wins.
 *
 * Memory: each DPI pass renders one page, encodes it at that rung's
 * qualities, and lets the pixels go before the next page, so peak memory is
 * one page whatever the page count. Pages are re-rendered per DPI, but DPIs
 * predicted to be far over target are skipped (the last rung always runs, so
 * the smallest possible result is still found).
 */
import { compressPdf } from './pdfTools';
import { encodeJpeg } from './jpegEncoder';
import type { OnCompressProgress } from './compressProgress';
import {
  openRenderSession,
  assembleRasterizedPdf,
  deflateBytes,
  type EncodedPage,
  type PageImage,
  type TextRun,
} from './rasterizePipeline';
import {
  QUALITY_PATH,
  BILEVEL_MIN_DPI,
  classifyPage,
  packBilevel,
  shouldSkipDpi,
  choosePageImage,
  type PageClass,
} from './rasterPlan';

export type TargetStrategy = 'already-small' | 'image-recompress' | 'rasterize';

export interface TargetCompressResult {
  blob: Blob;
  /** Original input size in bytes. */
  originalSize: number;
  /** Size of the output we're handing back. */
  finalSize: number;
  /** The size the user asked to get under, in bytes. */
  targetBytes: number;
  /** True when finalSize <= targetBytes. */
  metTarget: boolean;
  strategy: TargetStrategy;
  /** Render DPI of the chosen result (rasterize strategy only). */
  dpiUsed?: number;
  /** JPEG quality of the chosen result (rasterize strategy only). */
  qualityUsed?: number;
  /** Pages rasterized (0 for already-small / image-recompress). */
  pagesRasterized: number;
  /** Pages written as greyscale JPEG (rasterize only). */
  greyPages: number;
  /** Pages written as sharp 1-bit black/white (rasterize only). */
  bilevelPages: number;
  /** Images recompressed (image-recompress strategy only). */
  imagesRecompressed: number;
  /** How many encode/compress passes the search ran (cost visibility). */
  attempts: number;
  /** Whether qpdf's structural pass ran and helped on the chosen result. */
  qpdfHelped: boolean;
}

// Image-only presets to try first, least → most aggressive.
const IMAGE_ONLY_LEVELS = ['low', 'medium', 'tight'] as const;
const LEVEL_LABEL: Record<(typeof IMAGE_ONLY_LEVELS)[number], string> = {
  low: 'Light',
  medium: 'Balanced',
  tight: 'Tight (text kept sharp)',
};

function pdfBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

/** A compression outcome under consideration during the search. */
interface Candidate {
  blob: Blob;
  size: number;
  strategy: 'image-recompress' | 'rasterize';
  /** Raw bytes for rasterize candidates, so a qpdf pass can run on the winner. */
  bytes?: Uint8Array;
  dpi?: number;
  quality?: number;
  pagesRasterized: number;
  greyPages: number;
  bilevelPages: number;
  imagesRecompressed: number;
  qpdfHelped: boolean;
}

/** One page at one DPI, encoded every way this rung might use it. */
interface PageVariants {
  /** JPEG bytes per quality, same order as the rung's qualities. */
  jpegs: Uint8Array[];
  grey: boolean;
  bilevel?: { deflated: Uint8Array; pxWidth: number; pxHeight: number };
  pointWidth: number;
  pointHeight: number;
  textRuns: TextRun[];
}

/** Run one qpdf structural pass; returns the smaller of input/output. */
async function applyQpdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; helped: boolean }> {
  try {
    const { runQpdfPass } = await import('./qpdfClient');
    const out = await runQpdfPass(bytes);
    if (out.byteLength < bytes.byteLength) return { bytes: out, helped: true };
  } catch (err) {
    console.warn('[compressPdfToTarget] qpdf pass failed:', err);
  }
  return { bytes, helped: false };
}

function toResult(
  c: Candidate,
  originalSize: number,
  targetBytes: number,
  attempts: number,
): TargetCompressResult {
  return {
    blob: c.blob,
    originalSize,
    finalSize: c.size,
    targetBytes,
    metTarget: c.size <= targetBytes,
    strategy: c.strategy,
    dpiUsed: c.dpi,
    qualityUsed: c.quality,
    pagesRasterized: c.pagesRasterized,
    greyPages: c.greyPages,
    bilevelPages: c.bilevelPages,
    imagesRecompressed: c.imagesRecompressed,
    attempts,
    qpdfHelped: c.qpdfHelped,
  };
}

/** Give a rasterize candidate its qpdf pass; never return more than the input. */
async function finishRaster(c: Candidate, original: Uint8Array): Promise<Candidate> {
  const { bytes, helped } = await applyQpdf(c.bytes!);
  const finalBytes = bytes.byteLength >= original.byteLength ? original : bytes;
  return { ...c, blob: pdfBlob(finalBytes), size: finalBytes.byteLength, qpdfHelped: helped };
}

/**
 * Compress `file` to under `targetBytes`, preferring the sharpest output that
 * fits. Never returns a file larger than the input. Throws only if pdf.js
 * cannot decode the input at all (encrypted/corrupt) — callers should surface
 * that as a clear message.
 */
export async function compressPdfToTarget(
  file: File,
  targetBytes: number,
  onProgress?: OnCompressProgress,
): Promise<TargetCompressResult> {
  const buf = await file.arrayBuffer();
  const original = new Uint8Array(buf);
  const originalSize = buf.byteLength;

  // 1. Already small enough — nothing to do, best possible quality.
  if (originalSize <= targetBytes) {
    return {
      blob: pdfBlob(original),
      originalSize,
      finalSize: originalSize,
      targetBytes,
      metTarget: true,
      strategy: 'already-small',
      pagesRasterized: 0,
      greyPages: 0,
      bilevelPages: 0,
      imagesRecompressed: 0,
      attempts: 0,
      qpdfHelped: false,
    };
  }

  onProgress?.({ message: 'Reading document…', stage: 'read' });

  let attempts = 0;
  let smallest: Candidate | null = null;
  const consider = (c: Candidate) => {
    if (!smallest || c.size < smallest.size) smallest = c;
  };

  // 2. Image-only passes — keep text/vectors sharp, only recompress images.
  for (const level of IMAGE_ONLY_LEVELS) {
    onProgress?.({ message: 'Recompressing images (keeping text sharp)…', stage: 'recompress' });
    const r = await compressPdf(file, level);
    attempts++;
    const cand: Candidate = {
      blob: r.blob,
      size: r.blob.size,
      strategy: 'image-recompress',
      pagesRasterized: 0,
      greyPages: 0,
      bilevelPages: 0,
      imagesRecompressed: r.imagesRecompressed,
      qpdfHelped: r.qpdfPassRan && r.qpdfHelped,
    };
    consider(cand);
    onProgress?.({
      message: 'Checking size…',
      stage: 'recompress',
      attempt: { label: LEVEL_LABEL[level], bytes: cand.size, over: cand.size > targetBytes },
    });
    // Least aggressive image-only pass that fits wins: sharp text AND under target.
    if (r.smallerThanOriginal && cand.size <= targetBytes) {
      return toResult(cand, originalSize, targetBytes, attempts);
    }
  }

  // 3. Flatten — walk the quality path, one page of pixels at a time.
  // openRenderSession throws on undecodable input — let it propagate.
  const session = await openRenderSession(file);
  try {
    const total = session.numPages;
    let lastMin: number | undefined;
    let lastDpi: number | undefined;
    // What a page IS (colour / grey / text-only) is judged once, at the
    // sharpest DPI rendered: at low DPIs anti-aliasing turns crisp text into
    // grey midtones and would hide text-only pages from the 1-bit path.
    const pageClass = new Map<number, PageClass>();

    for (let r = 0; r < QUALITY_PATH.length; r++) {
      const rung = QUALITY_PATH[r];
      const isLast = r === QUALITY_PATH.length - 1;
      if (!isLast && shouldSkipDpi(lastMin, lastDpi, rung.dpi, targetBytes)) continue;

      const pages: PageVariants[] = [];
      for (let i = 1; i <= total; i++) {
        onProgress?.({
          message: `Rendering page ${i} of ${total} at ${rung.dpi} dpi…`,
          stage: 'render',
          fraction: (i - 1) / total,
        });
        const page = await session.renderPage(i, rung.dpi);
        let cls = pageClass.get(i);
        if (!cls) {
          cls = classifyPage(page.pixels, page.pxWidth, page.pxHeight);
          pageClass.set(i, cls);
        }
        const jpegs: Uint8Array[] = [];
        for (const q of rung.qualities) {
          jpegs.push(
            await encodeJpeg(page.pixels, page.pxWidth, page.pxHeight, q, { grey: cls.grey }),
          );
        }
        let bilevel: PageVariants['bilevel'];
        if (cls.bilevel && rung.dpi >= BILEVEL_MIN_DPI) {
          const packed = packBilevel(page.pixels, page.pxWidth, page.pxHeight);
          bilevel = {
            deflated: await deflateBytes(packed),
            pxWidth: page.pxWidth,
            pxHeight: page.pxHeight,
          };
        }
        pages.push({
          jpegs,
          grey: cls.grey,
          bilevel,
          pointWidth: page.pointWidth,
          pointHeight: page.pointHeight,
          textRuns: page.textRuns,
        });
        // page.pixels goes out of scope here — one page of pixels at a time.
      }

      onProgress?.({ message: 'Choosing the sharpest quality that fits…', stage: 'encode' });
      let rungMin = Infinity;
      for (let qi = 0; qi < rung.qualities.length; qi++) {
        const quality = rung.qualities[qi];
        let greyPages = 0;
        let bilevelPages = 0;
        const encoded: EncodedPage[] = pages.map((p) => {
          const jpeg = p.jpegs[qi];
          const use = choosePageImage(jpeg.byteLength, p.bilevel?.deflated.byteLength);
          let image: PageImage;
          if (use === 'bilevel' && p.bilevel) {
            bilevelPages++;
            image = { kind: 'bilevel', ...p.bilevel };
          } else {
            if (p.grey) greyPages++;
            image = { kind: 'jpeg', bytes: jpeg };
          }
          return {
            image,
            pointWidth: p.pointWidth,
            pointHeight: p.pointHeight,
            textRuns: p.textRuns,
          };
        });
        const bytes = await assembleRasterizedPdf(encoded);
        attempts++;
        rungMin = Math.min(rungMin, bytes.byteLength);
        const cand: Candidate = {
          blob: pdfBlob(bytes),
          size: bytes.byteLength,
          strategy: 'rasterize',
          bytes,
          dpi: rung.dpi,
          quality,
          pagesRasterized: total,
          greyPages,
          bilevelPages,
          imagesRecompressed: 0,
          qpdfHelped: false,
        };
        consider(cand);
        onProgress?.({
          message: 'Checking size…',
          stage: 'encode',
          attempt: {
            label: `${rung.dpi} dpi · q${quality}`,
            bytes: bytes.byteLength,
            over: bytes.byteLength > targetBytes,
          },
        });
        if (bytes.byteLength <= targetBytes) {
          onProgress?.({ message: 'Finishing (structural pass)…', stage: 'finalize' });
          return toResult(await finishRaster(cand, original), originalSize, targetBytes, attempts);
        }
      }
      lastMin = rungMin;
      lastDpi = rung.dpi;
    }
  } finally {
    await session.destroy();
  }

  // 4. Couldn't reach the target. Return the smallest we found — a rasterize
  // candidate gets its qpdf pass first, in case it just squeaks under.
  const best = smallest as Candidate | null;
  if (!best) {
    return {
      blob: pdfBlob(original),
      originalSize,
      finalSize: originalSize,
      targetBytes,
      metTarget: false,
      strategy: 'rasterize',
      pagesRasterized: 0,
      greyPages: 0,
      bilevelPages: 0,
      imagesRecompressed: 0,
      attempts,
      qpdfHelped: false,
    };
  }
  if (best.strategy === 'rasterize' && best.bytes) {
    onProgress?.({ message: 'Finishing (structural pass)…', stage: 'finalize' });
    return toResult(await finishRaster(best, original), originalSize, targetBytes, attempts);
  }
  return toResult(best, originalSize, targetBytes, attempts);
}
