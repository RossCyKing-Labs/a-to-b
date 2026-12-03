import { expect, test, type Request } from '@playwright/test';
import { makeImagePdf } from '../helpers/pdfFixtures';

/**
 * Privacy guard: every tool converts a synthetic file without sending it
 * anywhere.
 *
 * For each tool we record EVERY request the browser context makes from the
 * moment a file is selected (page, dedicated workers and wasm fetches all
 * surface on the context), then assert:
 *   - no request leaves our own origin,
 *   - no request is anything other than a GET,
 *   - no request carries a body,
 *   - the result is handed back as a local blob: URL download.
 *
 * Same-origin GETs ARE expected during a first conversion: code-split JS,
 * the pdf.js worker and the qpdf / mozjpeg .wasm binaries load lazily. They
 * download code to the browser; they never carry file data.
 *
 * All inputs are synthetic (generated here), never real documents.
 */

// 1×1 PNG and a tiny baseline JPEG, both synthetic.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

interface Tool {
  path: string;
  files: () => Promise<{ name: string; mimeType: string; buffer: Buffer }[]>;
  run: (page: import('@playwright/test').Page) => Promise<void>;
}

const pdf = async (name = 'synthetic.pdf') => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(await makeImagePdf(2)),
});

const clickAction = (label: RegExp) => async (page: import('@playwright/test').Page) => {
  await page.locator('main').getByRole('button', { name: label }).first().click();
};

const TOOLS: Tool[] = [
  {
    path: '/image',
    files: async () => [{ name: 'synthetic.png', mimeType: 'image/png', buffer: PNG }],
    run: clickAction(/^Convert/),
  },
  {
    path: '/merge-pdf',
    files: async () => [await pdf('a.pdf'), await pdf('b.pdf')],
    run: clickAction(/^Merge/),
  },
  { path: '/split-pdf', files: async () => [await pdf()], run: clickAction(/^Split/) },
  {
    path: '/jpg-to-pdf',
    files: async () => [{ name: 'synthetic.png', mimeType: 'image/png', buffer: PNG }],
    run: clickAction(/^Build PDF/),
  },
  { path: '/pdf-to-jpg', files: async () => [await pdf()], run: clickAction(/^Convert/) },
  { path: '/rotate-pdf', files: async () => [await pdf()], run: clickAction(/^Rotate/) },
  {
    path: '/compress-pdf',
    files: async () => [await pdf()],
    run: async (page) => {
      await page.getByRole('button', { name: 'By quality level' }).click();
      await page.getByRole('button', { name: 'Balanced', exact: true }).click();
      await page
        .locator('main')
        .getByRole('button', { name: /^Compress PDF/ })
        .click();
    },
  },
];

for (const tool of TOOLS) {
  test(`${tool.path}: file never leaves the device`, async ({ page, context, baseURL }) => {
    test.setTimeout(120_000);
    const origin = new URL(baseURL!).origin;

    await page.goto(tool.path);
    await page.waitForLoadState('networkidle');

    const seen: Request[] = [];
    context.on('request', (r) => seen.push(r));

    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles(await tool.files());
    await tool.run(page);

    // Every tool ends on a Download control (link or button).
    const download = page
      .locator('main')
      .getByRole('link', { name: /download/i })
      .or(page.locator('main').getByRole('button', { name: /^Download/ }))
      .first();
    await expect(download).toBeVisible({ timeout: 90_000 });
    const [dl] = await Promise.all([page.waitForEvent('download'), download.click()]);
    expect(dl.url().startsWith('blob:')).toBe(true);

    const offOrigin = seen
      .map((r) => r.url())
      .filter((u) => !u.startsWith(origin) && !u.startsWith('blob:') && !u.startsWith('data:'));
    expect(offOrigin, 'requests to other origins').toEqual([]);

    const withBodies = seen.filter(
      (r) => r.method() !== 'GET' || (r.postDataBuffer()?.length ?? 0) > 0,
    );
    expect(
      withBodies.map((r) => `${r.method()} ${r.url()}`),
      'non-GET or body-carrying requests',
    ).toEqual([]);
  });
}
