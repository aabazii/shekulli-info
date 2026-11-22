import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  savePosts, getPost, listPosts, countPosts, deletePost, searchPosts, ftsQuery,
  relatedPosts, recordView, mostRead, viewTotals, DAY_MS,
} from '../../src/lib/posts.js';
import { dailyBackup, BACKUP_CRON } from '../../src/lib/backup.js';
import { migrateFromKv, _resetArchiveMemo } from '../../src/lib/migrate.js';
import { handleUtils } from '../../src/handlers/admin/utils.js';
import { handleArticles } from '../../src/handlers/articles.js';
import { handleViews } from '../../src/handlers/views.js';
import { handleSearch } from '../../src/handlers/search.js';
import { handleRelated } from '../../src/handlers/related.js';
import { handleBreaking, handleAdminBreaking, normaliseBreaking } from '../../src/handlers/breaking.js';
import { handleRss, handleNewsSitemap, xmlEsc } from '../../src/handlers/feeds.js';
import { runScrape } from '../../src/handlers/scrape.js';
import { restoreCacheControl } from '../../src/lib/cache.js';
import { createSessionToken, SESSION_COOKIE } from '../../src/lib/session.js';
import worker from '../../src/worker.js';
import { makeD1, seed, post, archiveEnv } from './helpers/d1.mjs';

function memKV(initial = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    data,
    get: vi.fn(async (k, o) => {
      const v = data.get(k); if (v == null) return null;
      return (o?.type === 'json') ? JSON.parse(v) : v;
    }),
    put: vi.fn(async (k, v) => { data.set(k, v); }),
    delete: vi.fn(async (k) => { data.delete(k); }),
  };
}

function memR2() {
  const objs = new Map();
  return {
    objs,
    put: vi.fn(async (key, body, opts) => { objs.set(key, { key, body, uploaded: new Date(), ...opts }); }),
    list: vi.fn(async ({ prefix }) => ({ objects: [...objs.values()].filter(o => o.key.startsWith(prefix)), truncated: false })),
    delete: vi.fn(async (keys) => { for (const k of [].concat(keys)) objs.delete(k); }),
    get: vi.fn(async (key) => objs.has(key) ? { body: objs.get(key).body, httpMetadata: objs.get(key).httpMetadata } : null),
    head: vi.fn(async (key) => objs.has(key) ? { key } : null),
  };
}

const SECRET = 'test-only-session-secret-abcdefghijklmnop';
async function adminReq(path, method = 'POST', body) {
  const token = await createSessionToken({ SESSION_SECRET: SECRET });
  return new Request(`https://shekulli.info${path}`, {
    method,
    headers: { Cookie: `${SESSION_COOKIE}=${token}`, Origin: 'https://shekulli.info', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const get = (path) => new Request(`https://shekulli.info${path}`);
const ctx = { waitUntil: (p) => p };
afterEach(() => { delete globalThis.caches; vi.restoreAllMocks(); });

/* ── The archive itself ─────────────────────────────────────────────────── */

describe('Archive: D1 store', () => {
  it('keeps every post — no 500 cap, no 30-day cutoff', async () => {
    const env = { DB: makeD1() };
    const old = Date.now() - 400 * DAY_MS;
    await savePosts(env, Array.from({ length: 650 }, (_, i) => post(`p_${i}`, { published: old + i })));
    expect(await countPosts(env)).toBe(650);
    expect((await getPost(env, 'p_0')).published).toBe(old);
  });

  it('upserts: saving an existing id updates it instead of duplicating', async () => {
    const env = { DB: makeD1() };
    await savePosts(env, [post('a', { title: 'v1' })]);
    await savePosts(env, [post('a', { title: 'v2' })]);
    expect(await countPosts(env)).toBe(1);
    expect((await getPost(env, 'a')).title).toBe('v2');
  });

  it('a deleted id can never be written again, by any writer', async () => {
    const env = { DB: makeD1() };
    await savePosts(env, [post('gone'), post('kept')]);
    expect(await deletePost(env, 'gone')).toBe(true);
    await savePosts(env, [post('gone', { title: 'resurrected?' })]); // e.g. a scrape running right now
    expect(await getPost(env, 'gone')).toBeNull();
    expect(await countPosts(env)).toBe(1);
  });

  it('lists newest first with category filter and real paging past 500', async () => {
    const env = { DB: makeD1() };
    await savePosts(env, Array.from({ length: 620 }, (_, i) => post(`p_${i}`, { published: 1e12 + i, category: i % 2 ? 'Sport' : 'Botë' })));
    const page = await listPosts(env, { category: 'Sport', limit: 5, offset: 300 });
    expect(page).toHaveLength(5);
    expect(page.every(p => p.category === 'Sport')).toBe(true);
    const all = await listPosts(env, { limit: 100, offset: 600 });
    expect(all).toHaveLength(20);
    expect(all[0].published).toBeGreaterThan(all[19].published);
  });
});

/* ── One-time KV → D1 migration ─────────────────────────────────────────── */

describe('Archive: migration from the old KV blob', () => {
  it('copies posts and deleted ids once, without overwriting newer D1 rows', async () => {
    _resetArchiveMemo();
    const env = {
      DB: seed(makeD1(), [post('fb_1', { title: 'already in D1 (newer)' })]),
      KV: memKV({
        posts: [post('fb_1', { title: 'old KV copy' }), post('fb_2'), { id: 'bad id!', title: 'x', published: 1 }],
        deleted_ids: ['fb_9'],
      }),
    };
    const first = await migrateFromKv(env);
    expect(first).toMatchObject({ migrated: true, posts: 2, deleted: 1 });
    expect((await getPost(env, 'fb_1')).title).toBe('already in D1 (newer)');
    expect(await getPost(env, 'fb_2')).not.toBeNull();
    await savePosts(env, [post('fb_9')]);
    expect(await getPost(env, 'fb_9')).toBeNull();          // deleted ids carried over

    env.KV.data.set('posts', JSON.stringify([post('fb_3')]));
    const second = await migrateFromKv(env);
    expect(second.migrated).toBe(false);                    // marker set: never runs twice
    expect(await getPost(env, 'fb_3')).toBeNull();
  });

  it('runs automatically before the first archive request', async () => {
    _resetArchiveMemo();
    const env = {
      DB: makeD1(),
      KV: memKV({ posts: [post('fb_5')], deleted_ids: [] }),
      ASSETS: { fetch: vi.fn() },
    };
    const res = await worker.fetch(get('/api/articles?limit=5'), env, ctx);
    expect((await res.json()).map(p => p.id)).toEqual(['fb_5']);
    _resetArchiveMemo();
  });
});

/* ── Backups ────────────────────────────────────────────────────────────── */

describe('M3: backups', () => {
  it('daily backup exports D1 in parts and prunes copies older than 30 days', async () => {
    const env = { ...archiveEnv([post('a'), post('b')]), BUCKET: memR2() };
    env.BUCKET.objs.set('backups/posts-2026-09-01/part-0001.json', { key: 'backups/posts-2026-09-01/part-0001.json', uploaded: new Date('2026-09-01') });
    env.BUCKET.objs.set('backups/posts-2026-11-01/part-0001.json', { key: 'backups/posts-2026-11-01/part-0001.json', uploaded: new Date('2026-11-01') });
    const folder = await dailyBackup(env, new Date('2026-11-22T03:17:00Z'));
    expect(folder).toBe('backups/posts-2026-11-22/');
    const part = JSON.parse(env.BUCKET.objs.get('backups/posts-2026-11-22/part-0001.json').body);
    expect(part.map(p => p.id).sort()).toEqual(['a', 'b']);
    expect(part[0]).toHaveProperty('body');
    expect(env.BUCKET.objs.has('backups/posts-2026-09-01/part-0001.json')).toBe(false);
    expect(env.BUCKET.objs.has('backups/posts-2026-11-01/part-0001.json')).toBe(true);
  });

  it('the daily cron runs the backup, not the scrape', async () => {
    _resetArchiveMemo();
    const env = { ...archiveEnv([post('a')]), BUCKET: memR2(), KV: memKV() };
    await worker.scheduled({ cron: BACKUP_CRON }, env, { waitUntil() {} });
    expect([...env.BUCKET.objs.keys()].some(k => /^backups\/posts-\d{4}-\d{2}-\d{2}\/part-0001\.json$/.test(k))).toBe(true);
    _resetArchiveMemo();
  });

  it('/img/ never serves backups or other non-image objects', async () => {
    const env = { BUCKET: memR2(), ASSETS: { fetch: vi.fn() } };
    env.BUCKET.objs.set('backups/posts-2026-11-22/part-0001.json', { key: 'x', body: '[]', httpMetadata: { contentType: 'application/json' } });
    env.BUCKET.objs.set('notes.json', { key: 'notes.json', body: '{}', httpMetadata: { contentType: 'application/json' } });
    expect((await worker.fetch(get('/img/backups/posts-2026-11-22/part-0001.json'), env, ctx)).status).toBe(404);
    expect((await worker.fetch(get('/img/notes.json'), env, ctx)).status).toBe(404);
  });
});

describe('M3: clearing all posts', () => {
  it('refuses without confirm=DELETE-ALL', async () => {
    const env = { SESSION_SECRET: SECRET, ...archiveEnv([post('a')]), BUCKET: memR2() };
    const res = await handleUtils(await adminReq('/api/admin/utils?action=clear'), env, {});
    expect(res.status).toBe(400);
    expect(await countPosts(env)).toBe(1);
  });

  it('backs up to R2 before clearing', async () => {
    const env = { SESSION_SECRET: SECRET, ...archiveEnv([post('a')]), BUCKET: memR2() };
    const res = await handleUtils(await adminReq('/api/admin/utils?action=clear&confirm=DELETE-ALL'), env, {});
    expect(res.status).toBe(200);
    const backups = [...env.BUCKET.objs.keys()].filter(k => k.startsWith('backups/pre-clear-'));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(env.BUCKET.objs.get(backups[0]).body).map(p => p.id)).toEqual(['a']);
    expect(await countPosts(env)).toBe(0);
  });
});

/* ── Scraping into the archive ──────────────────────────────────────────── */

function fbFetch(pages) {
  // pages: array of { data, next } returned in order for /posts? requests
  let i = 0;
  return vi.fn(async (url) => {
    if (String(url).includes('/posts?')) {
      const page = pages[Math.min(i++, pages.length - 1)];
      return new Response(JSON.stringify({ data: page.data, paging: page.next ? { cursors: { after: page.next }, next: 'https://graph/next' } : {} }));
    }
    return new Response('{}');
  });
}
const fbPost = (id, message, ageMs = 1000) => ({ id, message, created_time: new Date(Date.now() - ageMs).toISOString(), permalink_url: `https://www.facebook.com/x/posts/${id}` });

describe('Scrape into the archive', () => {
  it('does not revert an edited post or resurrect a deleted one; keeps old posts', async () => {
    const now = Date.now();
    const env = {
      ...archiveEnv([
        post('fb_1', { fb_post_id: '1', title: 'Edited by editor', body: 'short', published: now - 1000, editedAt: now }),
        post('fb_old', { published: now - 90 * DAY_MS }),
      ]),
      KV: memKV({ fb_permanent_token: 'test-token' }),
      BUCKET: memR2(),
    };
    await deletePost(env, 'fb_2');
    vi.stubGlobal('fetch', fbFetch([{ data: [
      fbPost('1', 'Original FB title\n' + 'Long facebook body text. '.repeat(20)),
      fbPost('2', 'Deleted post\n' + 'x'.repeat(300)),
      fbPost('3', 'Brand new post\nbody'),
    ] }]));
    const result = await runScrape(env);
    vi.unstubAllGlobals();
    expect(result.ok).toBe(true);
    expect((await getPost(env, 'fb_1')).title).toBe('Edited by editor');
    expect(await getPost(env, 'fb_2')).toBeNull();
    expect((await getPost(env, 'fb_3')).title).toBe('Brand new post');
    expect(await getPost(env, 'fb_old')).not.toBeNull(); // no more 30-day cutoff
  });

  it('EXTRA-5: one bad Facebook timestamp does not abort the scrape', async () => {
    const env = { ...archiveEnv(), KV: memKV({ fb_permanent_token: 'test-token' }), BUCKET: memR2() };
    vi.stubGlobal('fetch', fbFetch([{ data: [
      { id: '9', full_picture: '', attachments: { data: [{ type: 'photo' }] }, created_time: 'not-a-date' },
      { id: '10', message: 'Good post\nbody', created_time: new Date().toISOString() },
    ] }]));
    expect((await runScrape(env)).ok).toBe(true);
    vi.unstubAllGlobals();
    expect((await listPosts(env, { limit: 10 })).map(p => p.id)).toEqual(['fb_10']);
  });

  it('keeps the whole post when the first paragraph is longer than a headline', async () => {
    const env = { ...archiveEnv(), KV: memKV({ fb_permanent_token: 'test-token' }), BUCKET: memR2() };
    const longFirst = 'Kryeministri deklaroi sot në një konferencë për media se qeveria do të miratojë paketën e re ekonomike për familjet në nevojë, e cila përfshin ndihmë të drejtpërdrejtë dhe ulje taksash.';
    const message = `${longFirst}\nParagrafi i dytë me detaje.\nParagrafi i tretë.`;
    vi.stubGlobal('fetch', fbFetch([{ data: [fbPost('20', message)] }]));
    await runScrape(env);
    vi.unstubAllGlobals();
    const p = await getPost(env, 'fb_20');
    expect(p.title.length).toBeLessThanOrEqual(141);
    expect(p.title.endsWith('…')).toBe(true);
    expect(p.body).toBe(`${longFirst}\n\nParagrafi i dytë me detaje.\n\nParagrafi i tretë.`); // nothing lost
  });

  it('a short first line is the headline and the rest is the article', async () => {
    const env = { ...archiveEnv(), KV: memKV({ fb_permanent_token: 'test-token' }), BUCKET: memR2() };
    vi.stubGlobal('fetch', fbFetch([{ data: [fbPost('21', 'Titulli i shkurtër\nTeksti i plotë.\nMë shumë tekst.')] }]));
    await runScrape(env);
    vi.unstubAllGlobals();
    const p = await getPost(env, 'fb_21');
    expect(p.title).toBe('Titulli i shkurtër');
    expect(p.body).toBe('Teksti i plotë.\n\nMë shumë tekst.');
  });

  it('keeps very long posts in full (Facebook allows ~63,000 characters)', async () => {
    const env = { ...archiveEnv(), KV: memKV({ fb_permanent_token: 'test-token' }), BUCKET: memR2() };
    const big = 'Fjali e gjatë me shumë tekst. '.repeat(2100); // ~63,000 characters
    vi.stubGlobal('fetch', fbFetch([{ data: [fbPost('22', `Titulli\n${big.trim()}`)] }]));
    await runScrape(env);
    vi.unstubAllGlobals();
    expect((await getPost(env, 'fb_22')).body).toBe(big.trim());
  });

  it('repairs a post that was stored cut short, unless an editor changed it', async () => {
    const longFirst = 'A'.repeat(100) + ' ' + 'B'.repeat(100);
    const env = {
      ...archiveEnv([post('fb_30', { fb_post_id: '30', title: longFirst.slice(0, 140), body: 'Pjesa tjetër.' }),
                     post('fb_31', { fb_post_id: '31', title: 'Edited', body: 'short', editedAt: Date.now() })]),
      KV: memKV({ fb_permanent_token: 'test-token' }), BUCKET: memR2(),
    };
    vi.stubGlobal('fetch', fbFetch([{ data: [fbPost('30', `${longFirst}\nPjesa tjetër.`), fbPost('31', `${longFirst}\nPjesa tjetër.`)] }]));
    await runScrape(env);
    vi.unstubAllGlobals();
    expect((await getPost(env, 'fb_30')).body).toBe(`${longFirst}\n\nPjesa tjetër.`);
    expect((await getPost(env, 'fb_31')).body).toBe('short');
  });

  it('one-time repair re-reads cut-off posts one by one, skips deleted ones, then stops', async () => {
    const longFirst = 'C'.repeat(100) + ' ' + 'D'.repeat(100);
    const old = Date.now() - 200 * DAY_MS;
    const env = {
      ...archiveEnv([
        post('fb_9_40', { fb_post_id: '9_40', title: longFirst.slice(0, 140), body: 'Rest.', published: old }),
        post('fb_9_41', { fb_post_id: '9_41', title: longFirst.slice(0, 140), body: 'Gone.', published: old - 1 }),
      ]),
      KV: memKV({ fb_permanent_token: 'test-token' }), BUCKET: memR2(),
    };
    const fetchMock = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes('ids=')) return new Response(JSON.stringify({ error: { message: 'The ids query parameter is deprecated in v26.0+.' } }));
      if (u.includes('/posts?')) return new Response(JSON.stringify({ data: [] }));
      if (u.includes('/9_40?')) return new Response(JSON.stringify({ id: '9_40', message: `${longFirst}\nRest.`, created_time: new Date(old).toISOString() }));
      if (u.includes('/9_41?')) return new Response(JSON.stringify({ error: { code: 100, message: 'Unsupported get request (deleted)' } }));
      return new Response('{}');
    });
    vi.stubGlobal('fetch', fetchMock);
    await runScrape(env);
    await runScrape(env);
    vi.unstubAllGlobals();
    expect((await getPost(env, 'fb_9_40')).body).toBe(`${longFirst}\n\nRest.`);
    expect((await getPost(env, 'fb_9_41')).body).toBe('Gone.');        // deleted on Facebook: left as is
    const perPost = fetchMock.mock.calls.map(c => String(c[0])).filter(u => /\/9_4[01]\?/.test(u));
    expect(perPost).toHaveLength(2);                                       // each read once, then done
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes('ids='))).toBe(false);
  });

  it('admin backfill pages through older Facebook posts and stops at the oldest', async () => {
    const env = { SESSION_SECRET: SECRET, ...archiveEnv(), KV: memKV({ fb_permanent_token: 'test-token' }), BUCKET: memR2() };
    vi.stubGlobal('fetch', fbFetch([
      { data: [fbPost('100', 'Old one\nbody', 200 * DAY_MS)], next: 'cursorA' },
      { data: [fbPost('101', 'Older one\nbody', 300 * DAY_MS)], next: '' },
    ]));
    const r1 = await (await handleUtils(await adminReq('/api/admin/utils?action=backfill'), env, {})).json();
    expect(r1).toMatchObject({ ok: true, done: false, added: 1 });
    const r2 = await (await handleUtils(await adminReq('/api/admin/utils?action=backfill'), env, {})).json();
    expect(r2).toMatchObject({ ok: true, done: true, added: 1 });
    const pageCalls = globalThis.fetch.mock.calls.map(c => String(c[0])).filter(u => u.includes('/posts?'));
    expect(pageCalls[1]).toContain('after=cursorA'); // resumed from the saved cursor
    vi.unstubAllGlobals();
    expect(await countPosts(env)).toBe(2);
    const r3 = await (await handleUtils(await adminReq('/api/admin/utils?action=backfill'), env, {})).json();
    expect(r3.done).toBe(true); // nothing more to do
  });
});

/* ── Reader features ────────────────────────────────────────────────────── */

describe('Search', () => {
  it('builds a safe FTS query from any input', () => {
    expect(ftsQuery('Kosovë  "zgjedhje" OR x*')).toBe('"kosovë"* "zgjedhje"* "or"*');
    expect(ftsQuery('a ; DROP TABLE posts; --')).toBe('"drop"* "table"* "posts"*');
    expect(ftsQuery('   ')).toBe('');
  });

  it('finds archive posts by title/body, ignoring accents, title matches first', async () => {
    const env = archiveEnv([
      post('t1', { title: 'Zgjedhjet në Kosovë', body: 'tekst', published: 1 }),
      post('t2', { title: 'Ekonomia', body: 'Lajme nga Kosova dhe rajoni', published: 2 }),
      post('t3', { title: 'Sport', body: 'futboll', published: 3 }),
    ]);
    const res = await searchPosts(env, 'kosov');
    expect(res.map(p => p.id)).toEqual(['t1', 't2']);
    expect(res[0]).not.toHaveProperty('body'); // summaries only
  });

  it('/api/search returns results and handles junk input', async () => {
    const env = archiveEnv([post('t1', { title: 'Zgjedhjet në Kosovë' })]);
    const ok = await (await handleSearch(get('/api/search?q=zgjedhjet'), env, ctx)).json();
    expect(ok.results.map(p => p.id)).toEqual(['t1']);
    const junk = await (await handleSearch(get('/api/search?q=%22)(*'), env, ctx)).json();
    expect(junk.results).toEqual([]);
  });
});

describe('Related articles', () => {
  it('same category, excludes the article, closest in time first', async () => {
    const env = archiveEnv([
      post('me', { category: 'Sport', published: 1000 }),
      post('near', { category: 'Sport', published: 1100 }),
      post('far', { category: 'Sport', published: 9000 }),
      post('other', { category: 'Botë', published: 1001 }),
    ]);
    const rel = await relatedPosts(env, await getPost(env, 'me'), 4);
    expect(rel.map(p => p.id)).toEqual(['near', 'far']);
    const api = await (await handleRelated(get('/api/related?id=me&limit=1'), env, ctx)).json();
    expect(api.map(p => p.id)).toEqual(['near']);
  });
});

describe('Most read', () => {
  it('counts views only for existing posts and ranks the last 7 days', async () => {
    const now = Date.now();
    const env = archiveEnv([post('a', { category: 'Sport' }), post('b'), post('c')]);
    for (let i = 0; i < 3; i++) await recordView(env, 'b', now);
    await recordView(env, 'a', now);
    await recordView(env, 'c', now - 20 * DAY_MS);  // too old for the 7-day list
    await recordView(env, 'ghost', now);            // not a post: ignored
    expect((await mostRead(env, { now })).map(p => [p.id, p.views])).toEqual([['b', 3], ['a', 1]]);
    expect((await mostRead(env, { now, category: 'Sport' })).map(p => p.id)).toEqual(['a']);
    expect(await viewTotals(env, { now })).toEqual({ b: 3, a: 1, c: 1 });
  });

  it('/api/views POST counts, GET returns posts', async () => {
    const env = { ...archiveEnv([post('a'), post('b')]), PUBLIC_LIMITER: { limit: async () => ({ success: true }) } };
    const send = (id) => handleViews(new Request('https://shekulli.info/api/views', { method: 'POST', body: JSON.stringify({ id }) }), env, ctx);
    expect((await send('a')).status).toBe(202);
    await send('a'); await send('b');
    expect((await send('../x')).status).toBe(400);
    const d = await (await handleViews(get('/api/views?limit=5'), env, ctx)).json();
    expect(d.ids).toEqual(['a', 'b']);
    expect(d.posts[0].title).toBe('Titulli a');
  });

  it('does not count views from a client over the public limit', async () => {
    const env = { ...archiveEnv([post('a')]), PUBLIC_LIMITER: { limit: async () => ({ success: false }) } };
    await handleViews(new Request('https://shekulli.info/api/views', { method: 'POST', body: JSON.stringify({ id: 'a' }) }), env, ctx);
    expect(await viewTotals(env)).toEqual({});
  });
});

describe('Breaking-news banner', () => {
  it('cleans input: trims text, drops unsafe links, inactive without text', () => {
    expect(normaliseBreaking({ text: '  Tërmet  i fortë ', url: 'javascript:alert(1)', active: true }).value)
      .toEqual({ active: true, text: 'Tërmet i fortë', url: '' });
    expect(normaliseBreaking({ text: '', active: true }).value.active).toBe(false);
    expect(normaliseBreaking({ text: 'x'.repeat(201) }).error).toMatch(/200/);
    expect(normaliseBreaking({ text: 'ok', url: '/article?id=fb_1', active: true }).value.url).toBe('/article?id=fb_1');
    expect(normaliseBreaking({ text: 'ok', url: '//evil.com', active: true }).value.url).toBe('');
  });

  it('editor turns it on and off; the public endpoint follows', async () => {
    const env = { SESSION_SECRET: SECRET, ...archiveEnv() };
    expect((await (await handleBreaking(get('/api/breaking'), env, ctx)).json()).active).toBe(false);
    const put = await handleAdminBreaking(await adminReq('/api/admin/breaking', 'PUT', { text: 'Lajm i rëndësishëm', active: true }), env, ctx);
    expect(put.status).toBe(200);
    expect(await (await handleBreaking(get('/api/breaking'), env, ctx)).json()).toMatchObject({ active: true, text: 'Lajm i rëndësishëm' });
    await handleAdminBreaking(await adminReq('/api/admin/breaking', 'DELETE'), env, ctx);
    expect((await (await handleBreaking(get('/api/breaking'), env, ctx)).json()).active).toBe(false);
  });

  it('cannot be changed without an admin session or from another site', async () => {
    const env = { SESSION_SECRET: SECRET, ...archiveEnv() };
    const anon = new Request('https://shekulli.info/api/admin/breaking', { method: 'PUT', body: '{"text":"x","active":true}' });
    expect((await handleAdminBreaking(anon, env, ctx)).status).toBe(401);
    const token = await createSessionToken({ SESSION_SECRET: SECRET });
    const csrf = new Request('https://shekulli.info/api/admin/breaking', {
      method: 'PUT', headers: { Cookie: `${SESSION_COOKIE}=${token}`, Origin: 'https://evil.example' }, body: '{"text":"x","active":true}',
    });
    expect((await handleAdminBreaking(csrf, env, ctx)).status).toBe(403);
  });
});

describe('Feeds: RSS and Google News sitemap', () => {
  it('RSS lists the latest posts with escaped content', async () => {
    const env = archiveEnv([post('fb_1', { title: 'A & B <script>', category: 'Sport', photo: '/img/m/x.jpg', published: Date.now() })]);
    const res = await handleRss(get('/rss.xml'), env, ctx);
    expect(res.headers.get('Content-Type')).toMatch(/application\/rss\+xml/);
    const xml = await res.text();
    expect(xml).toContain('<title>A &amp; B &lt;script&gt;</title>');
    expect(xml).toContain('<link>https://shekulli.info/article?id=fb_1</link>');
    expect(xml).toContain('url="https://shekulli.info/img/m/x.jpg"');
    expect(xml).not.toContain('<script>');
  });

  it('news sitemap only lists the last 48 hours', async () => {
    const now = Date.now();
    const env = archiveEnv([post('new', { published: now - 3600_000 }), post('old', { published: now - 3 * DAY_MS })]);
    const xml = await (await handleNewsSitemap(get('/news-sitemap.xml'), env, ctx)).text();
    expect(xml).toContain('article?id=new</loc>');
    expect(xml).not.toContain('article?id=old');
    expect(xml).toContain('<news:language>sq</news:language>');
  });

  it('xmlEsc removes characters XML cannot contain', () => {
    expect(xmlEsc('a\u0001b\u0008c"\'')).toBe('abc&quot;&apos;');
  });
});

describe('Articles API on the archive', () => {
  it('pages beyond the newest 500 and fetches any single archive post by id', async () => {
    const env = { ...archiveEnv(Array.from({ length: 700 }, (_, i) => post(`p_${i}`, { published: 1e12 + i }))), PUBLIC_LIMITER: { limit: async () => ({ success: true }) } };
    const page = await (await handleArticles(get('/api/articles?limit=100&offset=600'), env, ctx)).json();
    expect(page).toHaveLength(100);
    expect(page[99].id).toBe('p_0');
    const one = await (await handleArticles(get('/api/articles?id=p_3'), env, ctx)).json();
    expect(one.map(p => p.id)).toEqual(['p_3']);
    expect(one[0].body).toBeTruthy();
  });
});

describe('Browser cache TTL', () => {
  it('cache hits get our Cache-Control back (Cloudflare raises it to 4 h on hits)', () => {
    const hit = new Response('x', { headers: { 'Cache-Control': 'public, max-age=14400', 'X-Shk-Cache-Control': 'public, max-age=60' } });
    const res = restoreCacheControl(hit);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(res.headers.has('X-Shk-Cache-Control')).toBe(false);
  });
});
