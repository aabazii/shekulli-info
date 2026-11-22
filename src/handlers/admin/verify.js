import { adminJson, cors, requireAdmin, hasBearer, hasValidSession } from '../../lib/response.js';
import { createSessionToken, sessionCookie, sessionSecretOk } from '../../lib/session.js';

/**
 * GET  /api/admin/verify — session status for the admin UI: { ok, authenticated }.
 *                          Never counts toward the rate limit.
 * POST /api/admin/verify — login. Checks the Bearer password (rate-limited) and, on
 *                          success, sets a 2-hour HttpOnly session cookie.
 */
export async function handleVerify(request, env) {
  if (request.method === 'OPTIONS') return cors();

  if (request.method === 'GET') {
    return adminJson({ ok: true, authenticated: await hasValidSession(request, env) });
  }
  if (request.method !== 'POST') return adminJson({ ok: false, message: 'Method not allowed' }, 405);

  const denied = await requireAdmin(request, env, { allowBearer: true });
  if (denied) return denied;

  // Already signed in with a cookie: nothing to issue
  if (!hasBearer(request)) return adminJson({ ok: true });

  if (!sessionSecretOk(env)) {
    console.error('SESSION_SECRET is not set (or shorter than 32 characters)');
    return adminJson({ ok: false, message: 'Server not configured (SESSION_SECRET)' }, 500);
  }
  const token = await createSessionToken(env);
  return adminJson({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token) });
}
