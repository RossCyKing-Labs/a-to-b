/**
 * HEIC/HEIF decoding for browsers without native support (everything but
 * Safari). Loaded on demand only when a HEIC file fails the native decoder.
 *
 * Uses libheif compiled to WebAssembly (libheif-js, LGPL-3.0). It is shipped
 * unmodified as its own lazily loaded chunk; see the notice on /about.
 */
import type { LibHeif } from 'libheif-js/libheif-wasm/libheif-bundle.mjs';

let libPromise: Promise<LibHeif> | null = null;

/** The wasm is inlined in the bundle, so the factory is ready synchronously. Build it once. */
function loadLibheif(): Promise<LibHeif> {
  libPromise ??= import('libheif-js/libheif-wasm/libheif-bundle.mjs')
    .then((mod) => mod.default())
    .catch((err) => {
      libPromise = null; // let a later file retry (e.g. after a flaky chunk load)
      throw err;
    });
  return libPromise;
}

export async function decodeHeic(buffer: ArrayBuffer): Promise<ImageData> {
  const libheif = await loadLibheif();
  const images = new libheif.HeifDecoder().decode(new Uint8Array(buffer));
  if (!images || images.length === 0) throw new Error('This HEIC file has no image in it.');
  const image = images.find((im) => im.is_primary()) ?? images[0];
  try {
    const width = image.get_width();
    const height = image.get_height();
    const target = new ImageData(width, height);
    await new Promise<void>((resolve, reject) => {
      image.display({ data: target.data, width, height }, (out) => {
        if (!out) reject(new Error('Could not decode this HEIC photo.'));
        else resolve();
      });
    });
    return target;
  } finally {
    for (const img of images) img.free();
  }
}
