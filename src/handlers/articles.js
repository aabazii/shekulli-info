import { listPosts, getPost } from '../lib/posts.js';
import { json, publicJson } from '../lib/response.js';
import { edgeCached, edgeKey } from '../lib/cache.js';
import { isCategory, isValidId } from '../lib/categories.js';

export const MAX_LIMIT  = 100;
export const MAX_OFFSET = 100_000; // the archive keeps every post
const TTL = 60;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * H3: only known parameters, clamped. Returns null when a parameter is
 * syntactically invalid (unknown category or malformed id) — the answer
 * is then always [] and needs no database read.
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
      if (q.id) {
        const post = await getPost(env, q.id);
        const match = post && (!q.category || post.category === q.category);
        return publicJson(match && q.offset === 0 ? [post] : [], TTL);
      }
      return publicJson(await listPosts(env, q), TTL);
    } catch (e) {
      console.error('Articles error:', e);
      return json({ error: 'Internal server error' }, 500);
    }
  }, { onLimited: () => json({ error: 'Too many requests' }, 429) });
}
