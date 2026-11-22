/**
 * H2: short-lived admin sessions.
 *
 * Token = base64url(JSON {v, exp, n}) + "." + base64url(HMAC-SHA256(SESSION_SECRET, payload)).
 * `exp` is a Unix time in seconds; `n` is a random nonce so every login gets a fresh token.
 * The browser only ever holds this token (in an HttpOnly cookie), never the password.
 */

export const SESSION_COOKIE   = 'shk_admin';
export const SESSION_TTL_SECS = 2 * 60 * 60;
const COOKIE_PATH = '/api/admin';
const MIN_SECRET_LEN = 32;

const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad base64url');
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}

export function sessionSecretOk(env) {
  return typeof env?.SESSION_SECRET === 'string' && env.SESSION_SECRET.length >= MIN_SECRET_LEN;
}

function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function createSessionToken(env, now = Date.now()) {
  if (!sessionSecretOk(env)) throw new Error('SESSION_SECRET missing or shorter than 32 characters');
  const payload = {
    v: 1,
    exp: Math.floor(now / 1000) + SESSION_TTL_SECS,
    n: b64url(crypto.getRandomValues(new Uint8Array(16))),
  };
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env.SESSION_SECRET), enc.encode(body));
  return `${body}.${b64url(sig)}`;
}

/** True only for an untampered, unexpired token signed with the current SESSION_SECRET. */
export async function verifySessionToken(env, token, now = Date.now()) {
  if (!sessionSecretOk(env) || typeof token !== 'string' || token.length > 512) return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  try {
    const ok = await crypto.subtle.verify(  // constant-time comparison
      'HMAC', await hmacKey(env.SESSION_SECRET), b64urlDecode(parts[1]), enc.encode(parts[0]));
    if (!ok) return false;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    return payload?.v === 1 && Number.isFinite(payload.exp) && payload.exp * 1000 > now;
  } catch {
    return false;
  }
}

export function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function sessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=${SESSION_TTL_SECS}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=0`;
}
