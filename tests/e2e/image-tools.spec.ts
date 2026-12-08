import { waitForHydration } from './hydrated';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

/**
 * E2E for the new tools against the production build: image compression to a
 * target size, HEIC decoding in a browser without native HEIC (Chrome), and
 * PDF page reordering. Everything runs in the page; the tests also check that
 * no request leaves the origin.
 */

const HEIC_FIXTURE = fileURLToPath(new URL('../fixtures/testsrc-640x480.heic', import.meta.url));

/** Fail the test if the page talks to anything but its own origin. */
function guardOrigin(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL ?? 'http://localhost').origin;
  const offOrigin: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (/^(data|blob):/.test(url)) return;
    if (new URL(url).origin !== origin) offOrigin.push(url);
  });
  return offOrigin;
}

/** A busy 2400×1600 photo-like JPEG (~1.5 MB+), drawn on a canvas in the page. */
async function makeBigPhoto(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const w = 2400;
    const h = 1600;
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const n = rnd() * 60;
        img.data[i] = (x / w) * 200 + n;
        img.data[i + 1] = (y / h) * 200 + n;
        img.data[i + 2] = 120 + n;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  });
  return Buffer.from(b64, 'base64');
}

test('compress image: a big photo comes out under the 200 KB goal', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const offOrigin = guardOrigin(page, baseURL);
  await page.goto('/compress-image');
  await waitForHydration(page);
  await expect(page.getByText('Drop images here')).toBeVisible();

  const photo = await makeBigPhoto(page);
  expect(photo.length).toBeGreaterThan(1_000_000);

  await page.getByRole('button', { name: 'Under 200 KB' }).click();
  await expect(page.getByRole('button', { name: 'Under 200 KB' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'holiday.jpg',
    mimeType: 'image/jpeg',
    buffer: photo,
  });
  await page.getByRole('button', { name: /^compress/i }).click();

  const download = page.getByRole('link', { name: /^download$/i }).first();
  await expect(download).toBeVisible({ timeout: 60_000 });
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(file.suggestedFilename()).toBe('holiday-compressed.jpg');
  const bytes = readFileSync((await file.path())!);
  expect(bytes.length).toBeLessThanOrEqual(200 * 1024);
  expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8'); // a real JPEG
  expect(offOrigin).toEqual([]);
});

test('image converter: decodes an iPhone HEIC in Chrome (no native HEIC) to JPG', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const offOrigin = guardOrigin(page, baseURL);
  const libheifLoads: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('libheif')) libheifLoads.push(r.url());
  });

  await page.goto('/image');
  await waitForHydration(page);
  await expect(page.getByText('Output format')).toBeVisible();
  expect(libheifLoads).toEqual([]); // the 2 MB decoder is not loaded up front


  await page.locator('input[type="file"]').first().setInputFiles(HEIC_FIXTURE);
  await page.getByRole('button', { name: /^convert file/i }).click();

  const download = page.getByRole('link', { name: /^download$/i }).first();
  await expect(download).toBeVisible({ timeout: 45_000 });
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(file.suggestedFilename()).toBe('testsrc-640x480.jpg');
  const bytes = readFileSync((await file.path())!);
  expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');

  // Decoded at full size, with the picture intact (not a blank frame).
  const check = await page.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: 'image/jpeg' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    let min = 255;
    let max = 0;
    for (let i = 0; i < px.length; i += 4 * 97) {
      min = Math.min(min, px[i]);
      max = Math.max(max, px[i]);
    }
    return { w: bmp.width, h: bmp.height, spread: max - min };
  }, bytes.toString('base64'));
  expect(check).toMatchObject({ w: 640, h: 480 });
  expect(check.spread).toBeGreaterThan(100);
  expect(libheifLoads.length).toBeGreaterThan(0); // the fallback really ran
  expect(offOrigin).toEqual([]);
});

test('reorder PDF: reverse three pages and save', async ({ page, baseURL }) => {
  const offOrigin = guardOrigin(page, baseURL);
  const doc = await PDFDocument.create();
  for (const w of [100, 200, 300]) doc.addPage([w, 400]);
  const input = Buffer.from(await doc.save());

  await page.goto('/reorder-pdf');
  await waitForHydration(page);
  await expect(page.getByText('Drop a PDF here')).toBeVisible();
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'three.pdf',
    mimeType: 'application/pdf',
    buffer: input,
  });
  await expect(page.getByTestId('reorder-tile')).toHaveCount(3);

  await page.getByRole('button', { name: 'Reverse' }).click();
  await expect(page.getByTestId('reorder-tile').first()).toHaveAttribute('data-source-page', '3') // 1-based;
  await page.getByRole('button', { name: 'Save new order' }).click();

  const link = page.getByRole('link', { name: /^download /i });
  await expect(link).toBeVisible({ timeout: 15_000 });
  const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const out = await PDFDocument.load(readFileSync((await file.path())!));
  expect(out.getPages().map((p) => p.getWidth())).toEqual([300, 200, 100]);
  expect(offOrigin).toEqual([]);
});
