import { describe, it, expect, vi } from 'vitest';
import { handleSitemap } from '../../src/handlers/sitemap.js';

describe('L8: sitemap tolerates bad data', () => {
  it('skips/guards invalid dates and ids instead of returning 500', async () => {
    const posts = [
      { id: 'ok_1', published: 1_760_000_000_000 },
      { id: 'bad_date', published: 'garbage' },
      { id: 'no_date' },
      { id: 'inf', published: Infinity },
      { id: '<script>', published: 1_760_000_000_000 },
      null,
    ];
    const env = { KV: { get: vi.fn(async () => posts) } };
    const res = await handleSitemap(new Request('https://shekulli.info/sitemap.xml'), env, {});
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('article?id=ok_1</loc>\n    <lastmod>2025-10-09</lastmod>');
    expect(xml).toContain('article?id=bad_date</loc>\n    <changefreq>');
    expect(xml).not.toContain('script');
  });
});
