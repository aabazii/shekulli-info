import { json, publicJson } from '../lib/response.js';
import { getPost, relatedPosts } from '../lib/posts.js';
import { edgeCached, edgeKey } from '../lib/cache.js';
import { isValidId } from '../lib/categories.js';

const TTL = 600;

/** GET /api/related?id=…&limit=4 → [post summaries] from the same category, closest in time. */
export async function handleRelated(request, env, ctx) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
  const sp = new URL(request.url).searchParams;
  const id = sp.get('id') || '';
  const limit = Math.min(8, Math.max(1, parseInt(sp.get('limit') || '4', 10) || 4));
  if (!isValidId(id)) return publicJson([], TTL);

  return edgeCached(request, env, ctx, edgeKey(request, '/api/related', { id, limit }), async () => {
    const post = await getPost(env, id);
    return publicJson(post ? await relatedPosts(env, post, limit) : [], TTL);
  }, { onLimited: () => json({ error: 'Too many requests' }, 429) });
}
