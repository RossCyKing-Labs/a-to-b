import { expect, type Page } from '@playwright/test';

/**
 * Wait until every React island on the page has hydrated. The server-rendered
 * drop zone is visible before React attaches its handlers, so setInputFiles
 * can otherwise land on a dead input. Astro removes the `ssr` attribute from
 * each <astro-island> once it has hydrated.
 */
export async function waitForHydration(page: Page) {
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0, { timeout: 15_000 });
}
