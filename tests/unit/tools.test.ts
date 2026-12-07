import { describe, expect, it } from 'vitest';
import { TOOLS, relatedTools } from '~/data/tools';

describe('tool registry', () => {
  it('has unique hrefs', () => {
    expect(new Set(TOOLS.map((t) => t.href)).size).toBe(TOOLS.length);
  });

  it('lists the new tools', () => {
    const hrefs = TOOLS.map((t) => t.href);
    expect(hrefs).toEqual(expect.arrayContaining(['/compress-image', '/reorder-pdf']));
  });

  it('relatedTools never includes the page itself and prefers the same group', () => {
    const r = relatedTools('/compress-image', 3);
    expect(r.map((t) => t.href)).not.toContain('/compress-image');
    expect(r[0].group).toBe('image');
    expect(r).toHaveLength(3);
  });

  it('relatedTools works for pages outside the registry', () => {
    expect(relatedTools('/compress-pdf-to-200kb', 4)).toHaveLength(4);
  });
});
