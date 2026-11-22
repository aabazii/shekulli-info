import { adminJson, cors } from '../../lib/response.js';
import { isSameOrigin } from '../../lib/http.js';
import { clearSessionCookie } from '../../lib/session.js';

/** POST /api/admin/logout — clears the session cookie. */
export async function handleLogout(request) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'POST') return adminJson({ ok: false, message: 'Method not allowed' }, 405);
  if (!isSameOrigin(request)) return adminJson({ ok: false, message: 'Cross-site request blocked' }, 403);
  return adminJson({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
}
