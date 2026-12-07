import { describe, expect, it } from 'vitest';
import { pagePath } from '~/lib/pagePath';

describe('pagePath', () => {
  it('drops the .html that file-format builds put in Astro.url.pathname', () => {
    expect(pagePath('/compress-pdf.html')).toBe('/compress-pdf');
    expect(pagePath('/compress-pdf-to-200kb.html')).toBe('/compress-pdf-to-200kb');
  });
  it('drops trailing slashes (dev server, old directory builds)', () => {
    expect(pagePath('/compress-pdf/')).toBe('/compress-pdf');
    expect(pagePath('/compress-pdf')).toBe('/compress-pdf');
  });
  it('maps every form of the homepage to /', () => {
    expect(pagePath('/')).toBe('/');
    expect(pagePath('/index.html')).toBe('/');
    expect(pagePath('')).toBe('/');
  });
});
