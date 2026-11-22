import { clientKey } from './http.js';
import { CATEGORIES } from './categories.js';

// Header that carries our intended Cache-Control through the edge cache (see edgeCached)
const CC_HEADER = 'X-Shk-Cache-Control';

/**
 * H3: edge caching through the Cache API (caches.default).
 *
 * Cache keys are synthetic URLs built only from known, normalised parameters,
 * so random query strings (?t=…, ?foo=…) can't be used to bypass the cache.
 * The producer must return a response with `Cache-Control: public, max-age=N`;
 * that TTL is what the edge stores. Only 200s without Set-Cookie are cached.
 *
 * The PUBLIC_LIMITER binding (per client, IPv6 by /64) is applied only on cache
 * misses, i.e. to the requests that actually cost KV reads or upstream calls,
 * so many readers behind one carrier-grade NAT aren't blocked by cache hits.
 */
export function edgeKey(request, path, params = {}) {
  const origin = new URL(request.url).origin;
  const qs = Object.keys(params).sort()
    .filter(k => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&');
  return `${origin}/__edge${path}${qs ? `?${qs}` : ''}`;
}

export async function publicLimited(request, env) {
  if (!env.PUBLIC_LIMITER?.limit) return false; // public reads fail open; auth fails closed
  try {
    const { success } = await env.PUBLIC_LIMITER.limit({ key: `pub:${clientKey(request)}` });
    return !success;
  } catch {
    return false;
  }
}

/**
 * @param {Request} request
 * @param {object}  env
 * @param {object}  ctx         ExecutionContext (for waitUntil)
 * @param {string}  key         from edgeKey()
 * @param {() => Promise<Response>} produce
 * @param {{ onLimited?: () => Response|Promise<Response> }} [opts]
 */
export async function edgeCached(request, env, ctx, key, produce, { onLimited } = {}) {
  const cache = globalThis.caches?.default;
  const method = request.method.toUpperCase();
  const cacheable = cache && (method === 'GET' || method === 'HEAD');
  const cacheReq = new Request(key, { method: 'GET' });

  if (cacheable) {
    const hit = await cache.match(cacheReq);
    if (hit) return restoreCacheControl(hit);
  }

  if (onLimited && await publicLimited(request, env)) return onLimited();

  const res = await produce();
  if (!cacheable || res.status !== 200 || res.headers.has('Set-Cookie')
      || !/\bpublic\b/.test(res.headers.get('Cache-Control') || '')) {
    return res;
  }
  const stored = res.clone();
  const toStore = new Response(stored.body, stored);
  toStore.headers.set(CC_HEADER, res.headers.get('Cache-Control'));
  const put = cache.put(cacheReq, toStore).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
  return res;
}

/**
 * Cloudflare's zone "Browser Cache TTL" (4 h by default) rewrites a shorter
 * Cache-Control on responses served from the cache, so browsers kept the news
 * list for 4 hours. We store our own value alongside and put it back on hits.
 */
export function restoreCacheControl(hit) {
  const intended = hit.headers.get(CC_HEADER);
  if (!intended) return hit;
  const res = new Response(hit.body, hit);
  res.headers.set('Cache-Control', intended);
  res.headers.delete(CC_HEADER);
  return res;
}

/** Best-effort purge (current data centre only) after an admin write. */
export function purgeEdge(request, ctx, keys) {
  const cache = globalThis.caches?.default;
  if (!cache) return;
  const p = Promise.all(keys.map(k => cache.delete(new Request(k, { method: 'GET' })).catch(() => {})));
  if (ctx?.waitUntil) ctx.waitUntil(p);
}

/** Keys touched by a change to the posts list (default article list, sitemap, given SSR pages). */
export function purgePostCaches(request, ctx, ids = []) {
  const keys = [
    edgeKey(request, '/api/articles', { limit: 100, offset: 0 }),
    ...CATEGORIES.map(category => edgeKey(request, '/api/articles', { category, limit: 20, offset: 0 })),
    edgeKey(request, '/sitemap.xml'),
    edgeKey(request, '/news-sitemap.xml'),
    edgeKey(request, '/rss.xml'),
    ...ids.filter(Boolean).flatMap(id => [
      edgeKey(request, '/article', { id: String(id) }),
      edgeKey(request, '/api/articles', { id: String(id), limit: 100, offset: 0 }),
    ]),
  ];
  purgeEdge(request, ctx, keys);
}
