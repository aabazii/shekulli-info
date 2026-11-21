const SITE_ORIGIN = 'https://shekulli.info';

export const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
});

export const adminJson = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': SITE_ORIGIN },
});

export const cors = () => new Response(null, {
  status: 200,
  headers: {
    'Access-Control-Allow-Origin': SITE_ORIGIN,
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-FB-Token,X-Vercel-Cron',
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

export const isAuthed = (request, env) => {
  if (!env.ADMIN_PASSWORD) return false;
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return false;
  return safeEqual(header.slice(7), env.ADMIN_PASSWORD);
};

// Brute-force protection: after MAX_AUTH_FAILS wrong passwords from one IP,
// that IP is locked out of every admin endpoint for AUTH_LOCK_SECS.
const MAX_AUTH_FAILS = 10;
const AUTH_LOCK_SECS = 15 * 60;

/** Returns null when the request is authorised, otherwise a 401/429 Response. */
export async function requireAdmin(request, env) {
  const ip  = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = `authfail:${ip}`;

  let fails = 0;
  try { fails = parseInt(await env.KV.get(key) || '0', 10) || 0; } catch { /* KV down — fall through */ }
  if (fails >= MAX_AUTH_FAILS) {
    return adminJson({ ok: false, message: 'Too many failed attempts — try again later' }, 429);
  }

  if (isAuthed(request, env)) return null;

  try { await env.KV.put(key, String(fails + 1), { expirationTtl: AUTH_LOCK_SECS }); } catch { /* ignore */ }
  return adminJson({ ok: false, message: 'Unauthorized' }, 401);
}
 