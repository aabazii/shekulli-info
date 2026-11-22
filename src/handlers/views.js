import { json, publicJson } from '../lib/response.js';
import { readJson } from '../lib/body.js';
import { recordView, mostRead, viewTotals } from '../lib/posts.js';
import { edgeCached, edgeKey, publicLimited } from '../lib/cache.js';
import { isValidId, isCategory } from '../lib/categories.js';

const PUBLIC_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const TTL = 300;
const clampInt = (v, lo, hi, dflt) => {
  const n = parseInt(v ?? '', 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/**
 * POST /api/views {id}          count one view (no cookies, no IP stored)
 * GET  /api/views?limit=5[&category=Sport][&days=7]
 *                               most-read posts → { ids, posts }
 * GET  /api/views?all=true      id → views over the last 30 days (admin list)
 */
export async function handleViews(request, env, ctx) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: PUBLIC_CORS });

  if (request.method === 'POST') {
    // Over the per-client limit: accept silently but don't count (stops one client inflating numbers)
    if (await publicLimited(request, env)) return json({ ok: true });
    const { data, error, status } = await readJson(request, 1024);
    if (error) return json({ ok: false, error }, status);
    const id = typeof data?.id === 'string' ? data.id : String(data?.id ?? '');
    if (!isValidId(id)) return json({ ok: false, error: 'Invalid id' }, 400);
    const write = recordView(env, id).catch(e => console.error('View count failed:', e));
    if (ctx?.waitUntil) ctx.waitUntil(write); else await write;
    return json({ ok: true }, 202);
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);

  const sp = new URL(request.url).searchParams;
  if (sp.get('all') === 'true') {
    return edgeCached(request, env, ctx, edgeKey(request, '/api/views', { all: 'true' }),
      async () => publicJson({ views: await viewTotals(env) }, TTL));
  }

  const limit = clampInt(sp.get('limit'), 1, 20, 5);
  const days = clampInt(sp.get('days'), 1, 30, 7);
  const category = sp.get('category') || '';
  if (category && !isCategory(category)) return publicJson({ ids: [], posts: [] }, TTL);

  return edgeCached(request, env, ctx, edgeKey(request, '/api/views', { limit, days, category }), async () => {
    const posts = await mostRead(env, { limit, days, category });
    return publicJson({ ids: posts.map(p => p.id), posts }, TTL);
  }, { onLimited: () => json({ error: 'Too many requests' }, 429) });
}
