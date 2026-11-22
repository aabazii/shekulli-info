import { kvGet } from '../lib/kv.js';
import { json, publicJson } from '../lib/response.js';
import { edgeCached, edgeKey } from '../lib/cache.js';
import { isCategory, isValidId } from '../lib/categories.js';

export const MAX_LIMIT  = 100;
export const MAX_OFFSET = 500; // the store never holds more than 500 posts
const TTL = 60;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * H3: only known parameters, clamped. Returns null when a parameter is
 * syntactically invalid (unknown category or malformed id) — the answer
 * is then always [] and needs no KV read.
 */
export function parseArticleQuery(url) {
  const sp = url.searchParams;
  const limitRaw  = parseInt(sp.get('limit')  ?? '', 10);
  const offsetRaw = parseInt(sp.get('offset') ?? '', 10);
  const category  = sp.get('category') || '';
  const id        = sp.get('id') || '';
  if (category && !isCategory(category)) return null;
  if (id && !isValidId(id)) return null;
  return {
    category,
    id,
    limit:  Number.isFinite(limitRaw)  ? clamp(limitRaw, 1, MAX_LIMIT) : MAX_LIMIT,
    offset: Number.isFinite(offsetRaw) ? clamp(offsetRaw, 0, MAX_OFFSET) : 0,
  };
}

export const articlesKey = (request, q) => edgeKey(request, '/api/articles', q);

export async function handleArticles(request, env, ctx) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'Method not allowed' }, 405);
  }
  const q = parseArticleQuery(new URL(request.url));
  if (!q) return publicJson([], TTL);

  return edgeCached(request, env, ctx, articlesKey(request, q), async () => {
    try {
      const posts = await kvGet(env, 'posts') || [];
      let filtered = posts;
      if (q.id) filtered = filtered.filter(p => String(p.id) === q.id);
      if (q.category) filtered = filtered.filter(p => p.category === q.category);
      return publicJson(filtered.slice(q.offset, q.offset + q.limit), TTL);
    } catch (e) {
      console.error('Articles error:', e);
      return json({ error: 'Internal server error' }, 500);
    }
  }, { onLimited: () => json({ error: 'Too many requests' }, 429) });
}
