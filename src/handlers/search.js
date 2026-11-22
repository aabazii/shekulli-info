import { json, publicJson } from '../lib/response.js';
import { searchPosts, ftsQuery } from '../lib/posts.js';
import { edgeCached, edgeKey } from '../lib/cache.js';

const TTL = 120;
const MAX_Q = 100;

/**
 * GET /api/search?q=…&limit=20&offset=0 → { q, results: [post summaries] }
 * Full-text search over the whole archive (title weighs most, then standfirst, then body).
 * Accents are ignored, so "kosove" finds "Kosovë". Cached per normalised query.
 */
export async function handleSearch(request, env, ctx) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
  const sp = new URL(request.url).searchParams;
  const q = String(sp.get('q') || '').slice(0, MAX_Q);
  const limit = Math.min(50, Math.max(1, parseInt(sp.get('limit') || '20', 10) || 20));
  const offset = Math.min(1000, Math.max(0, parseInt(sp.get('offset') || '0', 10) || 0));

  const match = ftsQuery(q);
  if (!match) return publicJson({ q, results: [] }, TTL);

  return edgeCached(request, env, ctx, edgeKey(request, '/api/search', { q: match, limit, offset }), async () => {
    try {
      return publicJson({ q, results: await searchPosts(env, q, { limit, offset }) }, TTL);
    } catch (e) {
      console.error('Search error:', e);
      return json({ error: 'Search unavailable' }, 500);
    }
  }, { onLimited: () => json({ error: 'Too many requests' }, 429) });
}
