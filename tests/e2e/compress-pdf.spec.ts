import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PDFDocument } from 'pdf-lib';

/**
 * E2E for the PDF compressor's small-target path, run against the production
 * build (real pdf.js, real mozjpeg WASM, real worker, production CSP).
 *
 * Fixture: a "scanned letter" — pages of black text on slightly noisy
 * off-white paper, photographed at 300 dpi and stored as high-quality JPEGs.
 * This is the file people most often fail to get under a form's upload
 * limit. The old search bottomed out at 72 dpi colour JPEG q28.
 */

const PAGES = 5;

/** Draw one scanned-looking text page in the browser and return JPEG bytes. */
async function scannedPageJpeg(page: Page, seed: number): Promise<Buffer> {
  const b64 = await page.evaluate(async (s) => {
    const W = 2550; // Letter at 300 dpi
    const H = 3300;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = 'rgb(250,249,245)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#111';
    ctx.font = '42px Georgia, serif';
    const words = 'the quick brown fox jumps over a lazy dog while letters wait'.split(' ');
    let rnd = s * 9301 + 49297;
    const next = () => (rnd = (rnd * 9301 + 49297) % 233280) / 233280;
    for (let y = 300; y < H - 300; y += 64) {
      let line = '';
      while (line.length < 70) line += words[Math.floor(next() * words.length)] + ' ';
      ctx.fillText(line, 250, y);
    }
    // Scanner noise: a light speckle so the paper isn't perfectly flat.
    const img = ctx.getImageData(0, 0, W, H);
    for (let i = 0; i < img.data.length; i += 4 * 7) {
      const n = (next() - 0.5) * 8;
      img.data[i] += n;
      img.data[i + 1] += n;
      img.data[i + 2] += n;
    }
    ctx.putImageData(img, 0, 0);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    return btoa(bin);
  }, seed);
  return Buffer.from(b64, 'base64');
}

async function makeScannedPdf(page: Page): Promise<string> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < PAGES; i++) {
    const jpg = await doc.embedJpg(await scannedPageJpeg(page, i + 1));
    const p = doc.addPage([612, 792]);
    p.drawImage(jpg, { x: 0, y: 0, width: 612, height: 792 });
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'atob-e2e-'));
  const file = path.join(dir, 'scanned-letter.pdf');
  writeFileSync(file, await doc.save());
  return file;
}

test.describe('compress PDF — small targets', () => {
  test.setTimeout(180_000);

  test('offers KB targets for form-upload limits', async ({ page }) => {
    await page.goto('/compress-pdf');
    const file = await makeScannedPdf(page);
    await page.locator('input[type="file"]').setInputFiles(file);
    for (const label of ['≤ 100 KB', '≤ 200 KB', '≤ 500 KB', '≤ 1 MB']) {
      await expect(page.getByRole('button', { name: label })).toBeVisible();
    }
  });

  test('gets a 5-page scanned letter under 200 KB and says what it traded', async ({ page }) => {
    await page.goto('/compress-pdf');
    const file = await makeScannedPdf(page);
    const inputSize = statSync(file).size;
    expect(inputSize).toBeGreaterThan(1_000_000); // a realistic multi-MB scan

    await page.locator('input[type="file"]').setInputFiles(file);
    await page.getByRole('button', { name: '≤ 200 KB' }).click();
    await page.getByRole('button', { name: /Compress PDF/ }).click();

    await expect(page.getByText(/ready to save/)).toBeVisible({ timeout: 150_000 });
    await expect(page.getByTestId('compress-tradeoff')).toContainText('black-and-white');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download' }).click(),
    ]);
    const out = await download.path();
    const size = statSync(out!).size;
    console.log(`[e2e] scanned letter ${inputSize} B → ${size} B`);
    expect(size).toBeLessThanOrEqual(200 * 1024);
  });
});
