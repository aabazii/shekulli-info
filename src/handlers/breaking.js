import { json, publicJson, adminJson, cors, requireAdmin } from '../lib/response.js';
import { readJson } from '../lib/body.js';
import { getSetting, setSetting } from '../lib/posts.js';
import { edgeCached, edgeKey, purgeEdge } from '../lib/cache.js';
import { cleanText } from '../lib/validate.js';

export const BREAKING_KEY = 'breaking';
export const MAX_BREAKING_TEXT = 200;
const TTL = 30;

const OFF = { active: false, text: '', url: '' };

/** Same-site path (e.g. /article?id=…) or an https:// URL; anything else → ''. */
export function cleanBreakingUrl(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  if (/^\/(?![\/\\])[^\s]*$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && !u.username && !u.password) return u.href;
  } catch { /* fall through */ }
  return '';
}

export function normaliseBreaking(input) {
  const text = cleanText(String(input?.text ?? '')).replace(/\s+/g, ' ').trim();
  if (text.length > MAX_BREAKING_TEXT) return { error: `text is longer than ${MAX_BREAKING_TEXT} characters` };
  const active = input?.active === true && text.length > 0;
  return { value: { active, text, url: cleanBreakingUrl(input?.url) } };
}

const publicKey = (request) => edgeKey(request, '/api/breaking');

/** GET /api/breaking → { active, text, url, updatedAt } (cached 30 s). */
export async function handleBreaking(request, env, ctx) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
  return edgeCached(request, env, ctx, publicKey(request), async () => {
    try {
      const v = await getSetting(env, BREAKING_KEY);
      return publicJson(v?.active ? v : OFF, TTL);
    } catch (e) {
      console.error('Breaking read failed:', e);
      return publicJson(OFF, TTL);
    }
  });
}

/**
 * Admin: GET current banner, PUT { text, url, active } to set it, DELETE to switch it off.
 * Session cookie + same-origin check (requireAdmin).
 */
export async function handleAdminBreaking(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  if (request.method === 'GET') {
    return adminJson({ ok: true, breaking: (await getSetting(env, BREAKING_KEY)) || OFF });
  }

  let value;
  if (request.method === 'DELETE') {
    const prev = (await getSetting(env, BREAKING_KEY)) || OFF;
    value = { ...prev, active: false };
  } else if (request.method === 'PUT') {
    const { data, error, status } = await readJson(request, 4096);
    if (error) return adminJson({ ok: false, message: error }, status);
    const res = normaliseBreaking(data);
    if (res.error) return adminJson({ ok: false, message: res.error }, 400);
    value = res.value;
  } else {
    return adminJson({ ok: false, message: 'Method not allowed' }, 405);
  }

  value.updatedAt = Date.now();
  await setSetting(env, BREAKING_KEY, value);
  purgeEdge(request, ctx, [publicKey(request)]);
  return adminJson({ ok: true, breaking: value });
}
