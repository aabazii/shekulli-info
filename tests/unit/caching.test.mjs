import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleArticles, parseArticleQuery } from '../../src/handlers/articles.js';
import { handleFixtures } from '../../src/handlers/fixtures.js';
import { handleSitemap } from '../../src/handlers/sitemap.js';
import { edgeKey } from '../../src/lib/cache.js';
import { readFileSync } from 'node:fs';
import { makeD1, seed } from './helpers/d1.mjs';

const posts = Array.from({ length: 150 }, (_, i) => ({
  id: `fb_${i}`, title: `T${i}`, category: i % 2 ? 'Sport' : 'Politikë', published: Date.now() - i * 60000,
}));

// Minimal in-memory Cache API
function installCache() {
  const store = new Map();
  globalThis.caches = {
    default: {
      match: vi.fn(async (req) => { const r = store.get(req.url); return r ? r.clone() : undefined; }),
      put: vi.fn(async (req, res) => { store.set(req.url, res.clone()); }),
      delete: vi.fn(async (req) => store.delete(req.url)),
    },
  };
  return store;
}

function env(extra = {}) {
  return {
    DB: seed(makeD1(), posts),
    PUBLIC_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    ...extra,
  };
}
const ctx = { waitUntil: (p) => p };
const get = (path) => new Request(`https://shekulli.info${path}`);

describe('H3: /api/articles limit/offset clamping', () => {
  const q = (s) => parseArticleQuery(new URL(`https://shekulli.info/api/articles${s}`));
  it('defaults to limit 100, offset 0', () => expect(q('')).toMatchObject({ limit: 100, offset: 0 }));
  it('clamps limit to 1–100', () => {
    expect(q('?limit=500').limit).toBe(100);
    expect(q('?limit=0').limit).toBe(1);
    expect(q('?limit=-5').limit).toBe(1);
    expect(q('?limit=abc').limit).toBe(100);
  });
  it('clamps offset to ≥ 0 (and to the archive maximum)', () => {
    expect(q('?offset=-10').offset).toBe(0);
    expect(q('?offset=99999').offset).toBe(99999);
    expect(q('?offset=999999999').offset).toBe(100000);
  });
  it('rejects unknown categories and malformed ids', () => {
    expect(q('?category=Nope')).toBeNull();
    expect(q('?id=../../etc')).toBeNull();
  });

  it('?limit=500 returns at most 100 posts', async () => {
    delete globalThis.caches;
    const res = await handleArticles(get('/api/articles?limit=500'), env(), ctx);
    expect((await res.json()).length).toBe(100);
  });
});

describe('H3: cache headers and edge caching', () => {
  let store;
  beforeEach(() => { store = installCache(); });
  afterEach(() => { delete globalThis.caches; });

  it('public article list is cacheable (public, max-age=60), not no-store', async () => {
    const res = await handleArticles(get('/api/articles?limit=10'), env(), ctx);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('second request is served from the edge cache without reading the database', async () => {
    const e = env();
    await handleArticles(get('/api/articles?limit=100'), e, ctx);
    const res = await handleArticles(get('/api/articles?limit=100'), e, ctx);
    expect(res.status).toBe(200);
    expect(e.DB.queries).toBe(1);
  });

  it('cache-busting / unknown params and param order map to the same key', async () => {
    const e = env();
    await handleArticles(get('/api/articles?limit=100&t=1'), e, ctx);
    await handleArticles(get('/api/articles?t=2&foo=bar&limit=100&offset=0'), e, ctx);
    await handleArticles(get('/api/articles'), e, ctx);
    expect(e.DB.queries).toBe(1);
    expect([...store.keys()]).toEqual([edgeKey(get('/'), '/api/articles', { limit: 100, offset: 0 })]);
  });

  it('applies the public limiter only on cache misses', async () => {
    const e = env();
    await handleArticles(get('/api/articles'), e, ctx);
    await handleArticles(get('/api/articles'), e, ctx);
    expect(e.PUBLIC_LIMITER.limit).toHaveBeenCalledTimes(1);
  });

  it('returns 429 on a cache miss when the client is over the public limit', async () => {
    const e = env({ PUBLIC_LIMITER: { limit: vi.fn(async () => ({ success: false })) } });
    const res = await handleArticles(get('/api/articles?category=Sport'), e, ctx);
    expect(res.status).toBe(429);
    expect(e.DB.queries).toBe(0);
  });

  it('fixtures: one upstream call serves many visitors; live matches get 30 s', async () => {
    const upstream = vi.fn(async () => new Response(JSON.stringify({ matches: [
      { id: 1, status: 'IN_PLAY', competition: { code: 'PL' }, homeTeam: { name: 'A' }, awayTeam: { name: 'B' }, score: {}, utcDate: new Date().toISOString() },
    ] }), { status: 200 }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = upstream;
    try {
      const e = env({ FOOTBALL_API_KEY: 'test-key' });
      const r1 = await handleFixtures(get('/api/fixtures'), e, ctx);
      await handleFixtures(get('/api/fixtures?x=1'), e, ctx);
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(r1.headers.get('Cache-Control')).toBe('public, max-age=30');
    } finally { globalThis.fetch = realFetch; }
  });

  it('fixtures: upstream errors are cached briefly instead of retried per request', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('slow down', { status: 429 }));
    try {
      const e = env({ FOOTBALL_API_KEY: 'test-key' });
      const r = await handleFixtures(get('/api/fixtures'), e, ctx);
      await handleFixtures(get('/api/fixtures'), e, ctx);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(r.headers.get('Cache-Control')).toBe('public, max-age=30');
    } finally { globalThis.fetch = realFetch; }
  });

  it('sitemap is cached for 1 hour', async () => {
    const e = env();
    const res = await handleSitemap(get('/sitemap.xml'), e, ctx);
    await handleSitemap(get('/sitemap.xml'), e, ctx);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(e.DB.queries).toBe(1);
  });
});

describe('H3: frontend no longer defeats caching', () => {
  it('articles.js has no ?t=Date.now() cache-buster', () => {
    const src = readFileSync(new URL('../../public/articles.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/[?&]t=' *\+ *Date\.now\(\)/);
  });
});

import worker from '../../src/worker.js';

describe('EXTRA-10: /img/ is edge-cached', () => {
  afterEach(() => { delete globalThis.caches; });
  it('serves repeat views from the cache without another R2 read', async () => {
    installCache();
    const JPEG = new Uint8Array([0xFF, 0xD8, 0xFF, 1, 2, 3]);
    const env = { BUCKET: { get: vi.fn(async () => ({ body: JPEG, httpMetadata: { contentType: 'image/jpeg' } })) } };
    const a = await worker.fetch(get('/img/m/abc.jpg'), env, ctx);
    const b = await worker.fetch(get('/img/m/abc.jpg'), env, ctx);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.headers.get('Content-Type')).toBe('image/jpeg');
    expect(env.BUCKET.get).toHaveBeenCalledTimes(1);
  });
});
