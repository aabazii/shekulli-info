import { describe, it, expect, vi } from 'vitest';
import { normaliseArticle, cleanPhoto, cleanLink } from '../../src/lib/validate.js';
import { handleEdit } from '../../src/handlers/admin/edit.js';
import { handleImport } from '../../src/handlers/admin/import.js';
import { createSessionToken, SESSION_COOKIE } from '../../src/lib/session.js';

const good = { id: 'fb_123', title: 'Titulli', standfirst: 'Hyrja', body: 'Teksti', category: 'Sport', published: 1_760_000_000_000 };

describe('M4: normaliseArticle', () => {
  it('accepts a valid article', () => {
    const { article, errors } = normaliseArticle(good);
    expect(errors).toEqual([]);
    expect(article).toMatchObject({ id: 'fb_123', title: 'Titulli', category: 'Sport', published: 1_760_000_000_000 });
  });

  it('drops unknown fields', () => {
    const { article } = normaliseArticle({ ...good, isAdmin: true, __proto__x: 1, html: '<script>' });
    expect(Object.keys(article).sort()).toEqual(
      ['author', 'body', 'category', 'hasVideo', 'id', 'kicker', 'photo', 'postUrl', 'published', 'standfirst', 'title', 'videoUrl'].sort());
  });

  it('validates id format (numeric ids from the admin form become strings)', () => {
    expect(normaliseArticle({ ...good, id: 1760000000000 }).article.id).toBe('1760000000000');
    for (const id of ['', '../x', 'a b', 'x'.repeat(101), '<img>', null, {}]) {
      expect(normaliseArticle({ ...good, id }).errors.length, String(id)).toBeGreaterThan(0);
    }
  });

  it('enforces length limits (error for admin input, truncation for scrapers)', () => {
    expect(normaliseArticle({ ...good, title: 'x'.repeat(301) }).errors.join()).toMatch(/title/);
    expect(normaliseArticle({ ...good, standfirst: 'x'.repeat(601) }).errors.join()).toMatch(/standfirst/);
    expect(normaliseArticle({ ...good, body: 'x'.repeat(50_001) }).errors.join()).toMatch(/body/);
    const t = normaliseArticle({ ...good, body: 'x'.repeat(60_000) }, { truncate: true });
    expect(t.errors).toEqual([]);
    expect(t.article.body.length).toBe(50_000);
  });

  it('requires a title and string text fields', () => {
    expect(normaliseArticle({ ...good, title: '' }).errors.length).toBeGreaterThan(0);
    expect(normaliseArticle({ ...good, title: '   ' }).errors.length).toBeGreaterThan(0);
    expect(normaliseArticle({ ...good, body: { evil: 1 } }).errors.length).toBeGreaterThan(0);
  });

  it('strips control characters but keeps newlines', () => {
    const { article } = normaliseArticle({ ...good, body: 'a\u0000b‮c\r\n\r\nd\u0007' });
    expect(article.body).toBe('abc\n\nd');
  });

  it('unknown categories become Lajme', () => {
    expect(normaliseArticle({ ...good, category: 'Hacked' }).article.category).toBe('Lajme');
  });

  it('photo must be https:// or /img/', () => {
    expect(cleanPhoto('https://cdn.example/a.jpg')).toBe('https://cdn.example/a.jpg');
    expect(cleanPhoto('/img/m/abc.jpg')).toBe('/img/m/abc.jpg');
    for (const bad of ['http://x/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AA', '/img/../admin', '//evil/x.jpg', '/admin.html', 'https://u:p@x/a.jpg']) {
      expect(cleanPhoto(bad), bad).toBe('');
    }
  });

  it('postUrl/videoUrl must be https on facebook.com, fb.watch or the RSS source', () => {
    expect(cleanLink('https://www.facebook.com/shekulliinfo/posts/1')).toBe('https://www.facebook.com/shekulliinfo/posts/1');
    expect(cleanLink('https://fb.watch/abc/')).toBe('https://fb.watch/abc/');
    expect(cleanLink('https://www.gazetaexpress.com/sport/x/')).toBe('https://www.gazetaexpress.com/sport/x/');
    for (const bad of ['http://www.facebook.com/x', 'https://facebook.com.evil.example/x', 'https://evilfacebook.com/x', 'javascript:alert(1)']) {
      expect(cleanLink(bad), bad).toBe('');
    }
  });

  it('published must be a finite number of milliseconds', () => {
    for (const published of [NaN, Infinity, 'abc', null, undefined, -1, 0]) {
      expect(normaliseArticle({ ...good, published }).errors.length, String(published)).toBeGreaterThan(0);
    }
  });
});

// ── Admin handlers reject invalid input with 400 ─────────────────────────────

const SECRET = 'test-only-session-secret-abcdefghijklmnop';
async function adminReq(path, method, body) {
  const token = await createSessionToken({ SESSION_SECRET: SECRET });
  return new Request(`https://shekulli.info${path}`, {
    method,
    headers: { Cookie: `${SESSION_COOKIE}=${token}`, Origin: 'https://shekulli.info', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
function kvEnv(posts = []) {
  const store = new Map([['posts', JSON.stringify(posts)]]);
  return {
    SESSION_SECRET: SECRET,
    KV: {
      get: vi.fn(async (k, o) => { const v = store.get(k); return v == null ? null : (o?.type === 'json' || o === 'json' ? JSON.parse(v) : v); }),
      getWithMetadata: vi.fn(async (k) => { const v = store.get(k); return { value: v == null ? null : JSON.parse(v), metadata: store.get(`meta:${k}`) || null }; }),
      put: vi.fn(async (k, v, o) => { store.set(k, v); if (o?.metadata) store.set(`meta:${k}`, o.metadata); }),
    },
    _store: store,
  };
}

describe('M4: admin edit/import validation', () => {
  it('edit rejects an invalid article with 400 and writes nothing', async () => {
    const env = kvEnv();
    const res = await handleEdit(await adminReq('/api/admin/edit', 'PUT', { article: { ...good, id: '../../x' } }), env, {});
    expect(res.status).toBe(400);
    expect(env.KV.put).not.toHaveBeenCalled();
  });

  it('edit stores only the cleaned article', async () => {
    const env = kvEnv();
    const res = await handleEdit(await adminReq('/api/admin/edit', 'PUT', { article: { ...good, photo: 'javascript:alert(1)', role: 'admin' } }), env, {});
    expect(res.status).toBe(200);
    const stored = JSON.parse(env._store.get('posts'));
    expect(stored[0].photo).toBe('');
    expect(stored[0]).not.toHaveProperty('role');
  });

  it('edit rejects oversized request bodies with 413', async () => {
    const env = kvEnv();
    const res = await handleEdit(await adminReq('/api/admin/edit', 'PUT', { article: { ...good, body: 'x'.repeat(300_000) } }), env, {});
    expect(res.status).toBe(413);
  });

  it('import rejects the batch if any post is invalid', async () => {
    const env = kvEnv();
    const res = await handleImport(await adminReq('/api/admin/import', 'POST', { posts: [{ ...good, body: 'x'.repeat(300) }, { id: 'bad id!', title: 't', published: 1 }] }), env, {});
    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(/posts\[1\]/);
    expect(env.KV.put).not.toHaveBeenCalled();
  });
});
