import { expect, test } from '@playwright/test';

/**
 * Search basics on every indexable tool page, against the production build:
 * one canonical URL, a unique title, valid WebApplication structured data and
 * links to related tools.
 */
const PAGES = [
  '/compress-pdf',
  '/compress-pdf-to-100kb',
  '/compress-pdf-to-200kb',
  '/compress-pdf-to-500kb',
  '/compress-pdf-to-1mb',
  '/compress-image',
  '/image',
  '/reorder-pdf',
  '/merge-pdf',
  '/split-pdf',
  '/rotate-pdf',
  '/jpg-to-pdf',
  '/pdf-to-jpg',
];

test('every tool page has a unique title, canonical and structured data', async ({ page }) => {
  const titles = new Set<string>();
  for (const path of PAGES) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    // The canonical URL itself must answer, not redirect (Search Console
    // reports "Page with redirect" and skips it otherwise).
    expect(res?.request().redirectedFrom(), `${path} redirected`).toBeNull();

    const title = await page.title();
    expect(titles.has(title), `duplicate title on ${path}`).toBe(false);
    titles.add(title);

    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `https://fromatob.app${path}`,
    );

    const ld = await page.locator('script[type="application/ld+json"]').first().textContent();
    const data = JSON.parse(ld ?? '{}');
    const types = (data['@graph'] ?? [data]).map((n: { '@type': string }) => n['@type']);
    expect(types, path).toContain('WebApplication');

    const related = page.locator('nav[aria-label="Related tools"] a');
    await expect(related.first()).toBeVisible();
    const hrefs = await related.evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    expect(hrefs, `${path} links to itself`).not.toContain(path);
  }
});

test('target-size landing pages preselect their limit', async ({ page }) => {
  await page.goto('/compress-pdf-to-200kb');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('200 KB');
});

test('sitemap lists the new pages', async ({ page }) => {
  const res = await page.goto('/sitemap-0.xml');
  const xml = (await res?.text()) ?? '';
  for (const path of ['/compress-image', '/reorder-pdf', '/compress-pdf-to-200kb']) {
    expect(xml).toContain(`https://fromatob.app${path}<`);
  }
});
