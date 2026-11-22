import { describe, it, expect, vi } from 'vitest';
import { requireAdmin } from '../../src/lib/response.js';
import { clientKey } from '../../src/lib/http.js';
import {
  createSessionToken, verifySessionToken, sessionCookie, SESSION_COOKIE, SESSION_TTL_SECS,
} from '../../src/lib/session.js';
import { handleVerify } from '../../src/handlers/admin/verify.js';
import { handleLogout } from '../../src/handlers/admin/logout.js';
import { handleEdit } from '../../src/handlers/admin/edit.js';

// Test-only values, generated for this file; not real credentials.
const PASSWORD = 'test-only-admin-password-0123456789';
const SECRET   = 'test-only-session-secret-abcdefghijklmnop';

function makeEnv(overrides = {}) {
  const limiter = { limit: vi.fn(async () => ({ success: true })) };
  const kv = { get: vi.fn(async () => null), put: vi.fn(), getWithMetadata: vi.fn(async () => ({ value: null, metadata: null })) };
  return { ADMIN_PASSWORD: PASSWORD, SESSION_SECRET: SECRET, AUTH_LIMITER: limiter, KV: kv, ...overrides };
}

function req(path, { method = 'GET', headers = {}, body } = {}) {
  return new Request(`https://shekulli.info${path}`, { method, headers, body });
}

async function cookieFor(env) {
  return `${SESSION_COOKIE}=${await createSessionToken(env)}`;
}

// ── Session tokens ───────────────────────────────────────────────────────────

describe('H2: session tokens', () => {
  it('a freshly signed token verifies', async () => {
    const env = makeEnv();
    expect(await verifySessionToken(env, await createSessionToken(env))).toBe(true);
  });

  it('every login gets a different token (random nonce)', async () => {
    const env = makeEnv();
    expect(await createSessionToken(env)).not.toBe(await createSessionToken(env));
  });

  it('expires after 2 hours', async () => {
    const env = makeEnv();
    const now = Date.now();
    const token = await createSessionToken(env, now);
    expect(await verifySessionToken(env, token, now + (SESSION_TTL_SECS - 5) * 1000)).toBe(true);
    expect(await verifySessionToken(env, token, now + (SESSION_TTL_SECS + 1) * 1000)).toBe(false);
  });

  it('rejects a tampered payload (e.g. extended expiry)', async () => {
    const env = makeEnv();
    const [, sig] = (await createSessionToken(env)).split('.');
    const forged = btoa(JSON.stringify({ v: 1, exp: 9999999999, n: 'x' }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await verifySessionToken(env, `${forged}.${sig}`)).toBe(false);
  });

  it('rejects a tampered signature', async () => {
    const env = makeEnv();
    const token = await createSessionToken(env);
    const flipped = token.slice(0, -2) + (token.endsWith('AA') ? 'AB' : 'AA');
    expect(await verifySessionToken(env, flipped)).toBe(false);
  });

  it('rejects tokens signed with a different secret (rotating SESSION_SECRET revokes all)', async () => {
    const token = await createSessionToken(makeEnv());
    expect(await verifySessionToken(makeEnv({ SESSION_SECRET: SECRET + '-rotated' }), token)).toBe(false);
  });

  it('rejects garbage and fails closed without a (long enough) secret', async () => {
    const env = makeEnv();
    for (const t of ['', 'abc', 'a.b.c', '.', null, undefined, 'x'.repeat(1000)]) {
      expect(await verifySessionToken(env, t)).toBe(false);
    }
    const token = await createSessionToken(env);
    expect(await verifySessionToken(makeEnv({ SESSION_SECRET: undefined }), token)).toBe(false);
    expect(await verifySessionToken(makeEnv({ SESSION_SECRET: 'short' }), token)).toBe(false);
  });

  it('cookie is HttpOnly, Secure, SameSite=Strict, scoped to /api/admin, 2 h', () => {
    const c = sessionCookie('tok');
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=Strict/);
    expect(c).toMatch(/Path=\/api\/admin(;|$)/);
    expect(c).toMatch(/Max-Age=7200/);
  });
});

// ── requireAdmin ─────────────────────────────────────────────────────────────

describe('H2: requireAdmin with session cookies', () => {
  it('accepts a valid cookie on GET', async () => {
    const env = makeEnv();
    const r = req('/api/admin/verify', { headers: { Cookie: await cookieFor(env) } });
    expect(await requireAdmin(r, env)).toBeNull();
  });

  it('rejects an expired / forged cookie', async () => {
    const env = makeEnv();
    const r = req('/api/admin/edit', { method: 'PUT', headers: { Cookie: `${SESSION_COOKIE}=nope.nope`, Origin: 'https://shekulli.info' } });
    expect((await requireAdmin(r, env)).status).toBe(401);
  });

  it('CSRF: cookie + state-changing method needs Origin https://shekulli.info', async () => {
    const env = makeEnv();
    const cookie = await cookieFor(env);
    const noOrigin = req('/api/admin/delete?id=x', { method: 'DELETE', headers: { Cookie: cookie } });
    const evil     = req('/api/admin/delete?id=x', { method: 'DELETE', headers: { Cookie: cookie, Origin: 'https://evil.example' } });
    const good     = req('/api/admin/delete?id=x', { method: 'DELETE', headers: { Cookie: cookie, Origin: 'https://shekulli.info' } });
    expect((await requireAdmin(noOrigin, env)).status).toBe(403);
    expect((await requireAdmin(evil, env)).status).toBe(403);
    expect(await requireAdmin(good, env)).toBeNull();
  });

  it('content routes do not accept the Bearer password (automation-only)', async () => {
    const env = makeEnv();
    const r = req('/api/admin/edit', { method: 'PUT', headers: { Authorization: `Bearer ${PASSWORD}` } });
    expect((await requireAdmin(r, env)).status).toBe(401);
  });
});

describe('H1: rate-limited Bearer auth', () => {
  it('accepts the correct password where Bearer is allowed', async () => {
    const env = makeEnv();
    const r = req('/api/scrape', { method: 'POST', headers: { Authorization: `Bearer ${PASSWORD}` } });
    expect(await requireAdmin(r, env, { allowBearer: true })).toBeNull();
  });

  it('calls the limiter before checking the password and returns 429 when exceeded', async () => {
    const env = makeEnv();
    env.AUTH_LIMITER.limit.mockResolvedValue({ success: false });
    const r = req('/api/scrape', { method: 'POST', headers: { Authorization: `Bearer ${PASSWORD}`, 'CF-Connecting-IP': '203.0.113.9' } });
    const res = await requireAdmin(r, env, { allowBearer: true });
    expect(res.status).toBe(429);
    expect(env.AUTH_LIMITER.limit).toHaveBeenCalledWith({ key: 'auth:v4:203.0.113.9' });
  });

  it('wrong password → 401, counted by the limiter, and no KV writes', async () => {
    const env = makeEnv();
    const r = req('/api/admin/verify', { method: 'POST', headers: { Authorization: 'Bearer wrong' } });
    expect((await requireAdmin(r, env, { allowBearer: true })).status).toBe(401);
    expect(env.AUTH_LIMITER.limit).toHaveBeenCalledTimes(1);
    expect(env.KV.put).not.toHaveBeenCalled();
  });

  it('requests without Authorization are not counted and write nothing', async () => {
    const env = makeEnv();
    const r = req('/api/admin/delete?id=1', { method: 'DELETE' });
    expect((await requireAdmin(r, env, { allowBearer: true })).status).toBe(401);
    expect(env.AUTH_LIMITER.limit).not.toHaveBeenCalled();
    expect(env.KV.put).not.toHaveBeenCalled();
    expect(env.KV.get).not.toHaveBeenCalled();
  });

  it('fails closed (503) if the limiter binding is missing', async () => {
    const env = makeEnv({ AUTH_LIMITER: undefined });
    const r = req('/api/scrape', { method: 'POST', headers: { Authorization: `Bearer ${PASSWORD}` } });
    expect((await requireAdmin(r, env, { allowBearer: true })).status).toBe(503);
  });

  it('keys IPv6 clients by /64 prefix', () => {
    const k = (ip) => clientKey(req('/', { headers: { 'CF-Connecting-IP': ip } }));
    expect(k('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('v6:2001:db8:1:2::/64');
    expect(k('2001:db8:1:2::1')).toBe('v6:2001:db8:1:2::/64');
    expect(k('2001:0db8:0001:0002:ffff::9')).toBe('v6:2001:db8:1:2::/64');
    expect(k('2001:db8::1')).toBe('v6:2001:db8:0:0::/64');
    expect(k('::ffff:192.0.2.1')).toBe('v4:192.0.2.1');
    expect(k('192.0.2.1')).toBe('v4:192.0.2.1');
  });
});

// ── Login / logout endpoints ─────────────────────────────────────────────────

describe('H2: /api/admin/verify and /api/admin/logout', () => {
  it('POST with the right password sets the session cookie and no password is echoed', async () => {
    const env = makeEnv();
    const res = await handleVerify(req('/api/admin/verify', { method: 'POST', headers: { Authorization: `Bearer ${PASSWORD}` } }), env);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('Set-Cookie');
    expect(setCookie).toMatch(new RegExp(`^${SESSION_COOKIE}=`));
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).not.toContain(PASSWORD);
    expect(await res.text()).not.toContain(PASSWORD);
  });

  it('POST with a wrong password → 401 and no cookie', async () => {
    const res = await handleVerify(req('/api/admin/verify', { method: 'POST', headers: { Authorization: 'Bearer wrong' } }), makeEnv());
    expect(res.status).toBe(401);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('refuses to issue sessions when SESSION_SECRET is not configured', async () => {
    const res = await handleVerify(req('/api/admin/verify', { method: 'POST', headers: { Authorization: `Bearer ${PASSWORD}` } }), makeEnv({ SESSION_SECRET: '' }));
    expect(res.status).toBe(500);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('GET reports session status without touching the limiter', async () => {
    const env = makeEnv();
    const anon = await (await handleVerify(req('/api/admin/verify'), env)).json();
    expect(anon.authenticated).toBe(false);
    const authed = await (await handleVerify(req('/api/admin/verify', { headers: { Cookie: await cookieFor(env) } }), env)).json();
    expect(authed.authenticated).toBe(true);
    expect(env.AUTH_LIMITER.limit).not.toHaveBeenCalled();
  });

  it('logout clears the cookie', async () => {
    const res = await handleLogout(req('/api/admin/logout', { method: 'POST', headers: { Origin: 'https://shekulli.info' } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Set-Cookie')).toMatch(/Max-Age=0/);
  });

  it('logout rejects cross-site requests', async () => {
    const res = await handleLogout(req('/api/admin/logout', { method: 'POST', headers: { Origin: 'https://evil.example' } }));
    expect(res.status).toBe(403);
  });

  it('edit endpoint rejects an unauthenticated request before reading KV', async () => {
    const env = makeEnv();
    const res = await handleEdit(req('/api/admin/edit', { method: 'PUT', body: '{}' }), env);
    expect(res.status).toBe(401);
    expect(env.KV.get).not.toHaveBeenCalled();
  });
});
