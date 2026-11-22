import { describe, it, expect, vi } from 'vitest';
import { updatePosts, readPosts, finalise, WriteConflict } from '../../src/lib/posts.js';
import { dailyBackup } from '../../src/lib/backup.js';
import { handleUtils } from '../../src/handlers/admin/utils.js';
import { createSessionToken, SESSION_COOKIE } from '../../src/lib/session.js';
import worker from '../../src/worker.js';
import { BACKUP_CRON } from '../../src/lib/backup.js';

// In-memory KV with metadata support
function memKV(initial = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, { value: JSON.stringify(v), metadata: null }]));
  return {
    data,
    get: vi.fn(async (k, o) => {
      const e = data.get(k); if (!e) return null;
      return (o?.type === 'json') ? JSON.parse(e.value) : e.value;
    }),
    getWithMetadata: vi.fn(async (k, o) => {
      const e = data.get(k); if (!e) return { value: null, metadata: null };
      return { value: o?.type === 'json' ? JSON.parse(e.value) : e.value, metadata: e.metadata };
    }),
    put: vi.fn(async (k, v, o) => { data.set(k, { value: v, metadata: o?.metadata ?? null }); }),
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

const P = (id, published = 1_760_000_000_000) => ({ id, title: id, published });

describe('M3: versioned writes to posts', () => {
  it('increments the version stored in KV metadata', async () => {
    const env = { KV: memKV({ posts: [P('a')] }) };
    await updatePosts(env, posts => [...posts, P('b')]);
    await updatePosts(env, posts => [...posts, P('c')]);
    const { posts, version } = await readPosts(env);
    expect(version).toBe(2);
    expect(posts.map(p => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('re-reads and retries when another writer changed the version meanwhile', async () => {
    const env = { KV: memKV({ posts: [P('a')] }) };
    let calls = 0;
    await updatePosts(env, async posts => {
      calls++;
      if (calls === 1) {
        // a concurrent writer (e.g. the cron scrape) lands between our read and write
        await env.KV.put('posts', JSON.stringify([P('a'), P('scraped')]), { metadata: { v: 1 } });
      }
      return [...posts, P('edited')];
    });
    expect(calls).toBe(2);
    const { posts } = await readPosts(env);
    expect(posts.map(p => p.id)).toEqual(['a', 'scraped', 'edited']); // nothing lost
  });

  it('gives up (throws) rather than overwrite if the conflict persists', async () => {
    const env = { KV: memKV({ posts: [] }) };
    let v = 0;
    await expect(updatePosts(env, async posts => {
      await env.KV.put('posts', '[]', { metadata: { v: ++v } });
      return posts;
    })).rejects.toBeInstanceOf(WriteConflict);
  });

  it('a null mutation writes nothing', async () => {
    const env = { KV: memKV({ posts: [P('a')] }) };
    const r = await updatePosts(env, () => null);
    expect(r.changed).toBe(false);
    expect(env.KV.put).not.toHaveBeenCalled();
  });

  it('finalise() never lets a deleted post reappear', () => {
    expect(finalise([P('a'), P('gone')], new Set(['gone'])).map(p => p.id)).toEqual(['a']);
  });
});

describe('M3: backups', () => {
  it('daily backup writes backups/posts-YYYY-MM-DD.json and prunes copies older than 30 days', async () => {
    const env = { KV: memKV({ posts: [P('a')] }), BUCKET: memR2() };
    env.BUCKET.objs.set('backups/posts-2026-09-01.json', { key: 'backups/posts-2026-09-01.json', uploaded: new Date('2026-09-01') });
    env.BUCKET.objs.set('backups/posts-2026-11-01.json', { key: 'backups/posts-2026-11-01.json', uploaded: new Date('2026-11-01') });
    const key = await dailyBackup(env, new Date('2026-11-22T03:17:00Z'));
    expect(key).toBe('backups/posts-2026-11-22.json');
    expect(JSON.parse(env.BUCKET.objs.get(key).body)).toEqual([P('a')]);
    expect(env.BUCKET.objs.has('backups/posts-2026-09-01.json')).toBe(false);
    expect(env.BUCKET.objs.has('backups/posts-2026-11-01.json')).toBe(true);
  });

  it('the daily cron runs the backup, not the scrape', async () => {
    const env = { KV: memKV({ posts: [P('a')] }), BUCKET: memR2() };
    await worker.scheduled({ cron: BACKUP_CRON }, env, { waitUntil() {} });
    expect([...env.BUCKET.objs.keys()].some(k => /^backups\/posts-\d{4}-\d{2}-\d{2}\.json$/.test(k))).toBe(true);
  });

  it('/img/ never serves backups or other non-image objects', async () => {
    const env = { BUCKET: memR2(), ASSETS: { fetch: vi.fn() } };
    env.BUCKET.objs.set('backups/posts-2026-11-22.json', { key: 'x', body: '[]', httpMetadata: { contentType: 'application/json' } });
    env.BUCKET.objs.set('notes.json', { key: 'notes.json', body: '{}', httpMetadata: { contentType: 'application/json' } });
    const ctx = { waitUntil() {} };
    expect((await worker.fetch(new Request('https://shekulli.info/img/backups/posts-2026-11-22.json'), env, ctx)).status).toBe(404);
    expect((await worker.fetch(new Request('https://shekulli.info/img/notes.json'), env, ctx)).status).toBe(404);
  });
});

describe('M3: clearing all posts', () => {
  const SECRET = 'test-only-session-secret-abcdefghijklmnop';
  async function clearReq(qs) {
    const token = await createSessionToken({ SESSION_SECRET: SECRET });
    return new Request(`https://shekulli.info/api/admin/utils?${qs}`, {
      method: 'POST', headers: { Cookie: `${SESSION_COOKIE}=${token}`, Origin: 'https://shekulli.info' },
    });
  }

  it('refuses without confirm=DELETE-ALL', async () => {
    const env = { SESSION_SECRET: SECRET, KV: memKV({ posts: [P('a')] }), BUCKET: memR2() };
    const res = await handleUtils(await clearReq('action=clear'), env, {});
    expect(res.status).toBe(400);
    expect((await readPosts(env)).posts).toHaveLength(1);
  });

  it('backs up to R2 before clearing', async () => {
    const env = { SESSION_SECRET: SECRET, KV: memKV({ posts: [P('a')] }), BUCKET: memR2() };
    const res = await handleUtils(await clearReq('action=clear&confirm=DELETE-ALL'), env, {});
    expect(res.status).toBe(200);
    const backups = [...env.BUCKET.objs.keys()].filter(k => k.startsWith('backups/pre-clear-'));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(env.BUCKET.objs.get(backups[0]).body)).toEqual([P('a')]);
    expect((await readPosts(env)).posts).toEqual([]);
  });
});

import { runScrape } from '../../src/handlers/scrape.js';

describe('M3: the cron scrape respects editors', () => {
  it('does not revert an edited post or resurrect a deleted one', async () => {
    const now = Date.now();
    const kv = memKV({
      posts: [{ id: 'fb_1', fb_post_id: '1', title: 'Edited by editor', body: 'short', published: now - 1000, editedAt: now }],
      deleted_ids: ['fb_2'],
      fb_permanent_token: 'test-token',
    });
    // memKV stores plain values as JSON; the token is read as text
    kv.data.set('fb_permanent_token', { value: 'test-token', metadata: null });
    const env = { KV: kv, BUCKET: memR2() };
    const fbPost = (id, message) => ({ id, message, created_time: new Date(now - 1000).toISOString(), permalink_url: `https://www.facebook.com/x/posts/${id}` });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).includes('/posts?')) {
        return new Response(JSON.stringify({ data: [
          fbPost('1', 'Original FB title\n' + 'Long facebook body text. '.repeat(20)),
          fbPost('2', 'Deleted post\n' + 'x'.repeat(300)),
          fbPost('3', 'Brand new post\nbody'),
        ] }));
      }
      return new Response('{}');
    });
    try {
      const result = await runScrape(env);
      expect(result.ok).toBe(true);
    } finally { globalThis.fetch = realFetch; }
    const { posts } = await readPosts(env);
    const byId = Object.fromEntries(posts.map(p => [p.id, p]));
    expect(byId.fb_1.title).toBe('Edited by editor');
    expect(byId.fb_2).toBeUndefined();
    expect(byId.fb_3.title).toBe('Brand new post');
  });
});

describe('EXTRA-5: one bad Facebook timestamp does not abort the scrape', () => {
  it('skips the malformed post and stores the rest', async () => {
    const kv = memKV({ posts: [] });
    kv.data.set('fb_permanent_token', { value: 'test-token', metadata: null });
    const env = { KV: kv, BUCKET: memR2() };
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url) => String(url).includes('/posts?')
      ? new Response(JSON.stringify({ data: [
          { id: '9', full_picture: '', attachments: { data: [{ type: 'photo' }] }, created_time: 'not-a-date' },
          { id: '10', message: 'Good post\nbody', created_time: new Date().toISOString() },
        ] }))
      : new Response('{}'));
    try {
      expect((await runScrape(env)).ok).toBe(true);
    } finally { globalThis.fetch = realFetch; }
    expect((await readPosts(env)).posts.map(p => p.id)).toEqual(['fb_10']);
  });
});
