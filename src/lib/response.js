import { SITE_ORIGIN, clientKey, isSameOrigin } from './http.js';
import { SESSION_COOKIE, getCookie, verifySessionToken } from './session.js';

export const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
});

/** Public, cacheable JSON (H3). */
export const publicJson = (data, maxAge = 60, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': `public, max-age=${maxAge}`,
  },
});

export const adminJson = (data, status = 200, extraHeaders = {}) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': SITE_ORIGIN,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  },
});

export const cors = () => new Response(null, {
  status: 200,
  headers: {
    'Access-Control-Allow-Origin': SITE_ORIGIN,
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-FB-Token',
  },
});

// Constant-time string comparison so response timing doesn't leak the password
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(String(a));
  const y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] | 0) ^ (y[i] | 0);
  return diff === 0;
}

export const hasBearer = (request) => (request.headers.get('Authorization') || '').startsWith('Bearer ');

export const isAuthed = (request, env) => {
  if (!env.ADMIN_PASSWORD) return false;
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return false;
  return safeEqual(header.slice(7), env.ADMIN_PASSWORD);
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * H1: brute-force protection via the Workers Rate Limiting binding (AUTH_LIMITER,
 * 5 attempts / 60 s per client, IPv6 keyed by /64). Only requests that actually
 * carry `Authorization: Bearer …` are counted, and nothing is written to KV.
 * Fails closed if the binding is missing.
 */
async function bearerRateLimited(request, env) {
  if (!env.AUTH_LIMITER?.limit) {
    console.error('AUTH_LIMITER binding missing — refusing password auth');
    return adminJson({ ok: false, message: 'Service unavailable' }, 503);
  }
  try {
    const { success } = await env.AUTH_LIMITER.limit({ key: `auth:${clientKey(request)}` });
    if (success) return null;
  } catch (e) {
    console.error('AUTH_LIMITER error:', e);
    return adminJson({ ok: false, message: 'Service unavailable' }, 503);
  }
  return adminJson({ ok: false, message: 'Too many attempts — try again in a minute' }, 429, { 'Retry-After': '60' });
}

/** True when the request carries a valid admin session cookie. */
export async function hasValidSession(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  return !!token && verifySessionToken(env, token);
}

/**
 * Returns null when the request is authorised, otherwise a 401/403/429/503 Response.
 *
 * H2: accepts either
 *   - a valid session cookie (admin UI). State-changing methods must also carry
 *     an Origin header equal to https://shekulli.info (CSRF protection); or
 *   - the Bearer password, only where `allowBearer` is set (login and automation:
 *     /api/admin/verify, /api/scrape, /api/scrape-sport).
 */
export async function requireAdmin(request, env, { allowBearer = false } = {}) {
  if (await hasValidSession(request, env)) {
    if (!SAFE_METHODS.has(request.method.toUpperCase()) && !isSameOrigin(request)) {
      return adminJson({ ok: false, message: 'Cross-site request blocked' }, 403);
    }
    return null;
  }

  if (allowBearer && hasBearer(request)) {
    const limited = await bearerRateLimited(request, env);
    if (limited) return limited;
    if (isAuthed(request, env)) return null;
  }

  return adminJson({ ok: false, message: 'Unauthorized' }, 401);
}
