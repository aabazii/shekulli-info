import { describe, it, expect, vi } from 'vitest';
import { handleSitemap } from '../../src/handlers/sitemap.js';
import { makeD1, seed } from './helpers/d1.mjs';

describe('L8: sitemap tolerates bad data', () => {
  it('skips/guards invalid dates and ids instead of returning 500', async () => {
    // The archive's schema prevents most bad data; simulate legacy/odd rows written directly
    const DB = seed(makeD1(), [{ id: 'ok_1', published: 1_760_000_000_000 }]);
    const raw = DB._db.prepare("INSERT INTO posts (id, category, title, published, updated_at) VALUES (?, 'Lajme', 't', ?, 0)");
    raw.run('bad_date', 'garbage');
    raw.run('inf', 1e400);
    raw.run('<script>', 1_760_000_000_000);
    const env = { DB };
    const res = await handleSitemap(new Request('https://shekulli.info/sitemap.xml'), env, {});
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('article?id=ok_1</loc>\n    <lastmod>2025-10-09</lastmod>');
    expect(xml).toContain('article?id=bad_date</loc>\n    <changefreq>');
    expect(xml).not.toContain('script');
  });
});
