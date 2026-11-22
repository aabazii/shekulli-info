import { describe, it, expect, vi } from 'vitest';
import worker from '../../src/worker.js';
import { redirectToHttps } from '../../src/lib/http.js';

describe('C1: HTTP → HTTPS redirect', () => {
  it('redirects plain HTTP with a 301 to the same URL on https', () => {
    const res = redirectToHttps(new Request('http://shekulli.info/login?next=admin'));
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://shekulli.info/login?next=admin');
  });

  it('leaves HTTPS requests alone', () => {
    expect(redirectToHttps(new Request('https://shekulli.info/'))).toBeNull();
  });

  it('allows plain HTTP only for local development hosts', () => {
    expect(redirectToHttps(new Request('http://localhost:8787/'))).toBeNull();
    expect(redirectToHttps(new Request('http://127.0.0.1:8787/'))).toBeNull();
  });

  it('never runs admin handlers over HTTP', async () => {
    const env = {
      ADMIN_PASSWORD: 'x'.repeat(32),
      KV: { get: vi.fn(), put: vi.fn() },
      ASSETS: { fetch: vi.fn() },
    };
    const req = new Request('http://shekulli.info/api/admin/verify', {
      method: 'POST', headers: { Authorization: 'Bearer ' + 'x'.repeat(32) },
    });
    const res = await worker.fetch(req, env, { waitUntil() {} });
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://shekulli.info/api/admin/verify');
    expect(env.KV.get).not.toHaveBeenCalled();
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });
});

import { redirectToApex } from '../../src/lib/http.js';

describe('L9: www → apex redirect', () => {
  it('redirects www (http or https) straight to the https apex', () => {
    for (const u of ['https://www.shekulli.info/article?id=a1', 'http://www.shekulli.info/article?id=a1']) {
      const res = redirectToApex(new Request(u));
      expect(res.status).toBe(301);
      expect(res.headers.get('Location')).toBe('https://shekulli.info/article?id=a1');
    }
  });
  it('ignores the apex', () => {
    expect(redirectToApex(new Request('https://shekulli.info/'))).toBeNull();
  });
});

describe('Security headers', () => {
  it('every response carries HSTS, CSP, nosniff, frame and opener protection', async () => {
    const env = { ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }) } };
    const res = await worker.fetch(new Request('https://shekulli.info/privacy'), env, { waitUntil() {} });
    expect(res.headers.get('Strict-Transport-Security')).toMatch(/max-age=31536000/);
    expect(res.headers.get('Content-Security-Policy')).toMatch(/frame-ancestors 'none'/);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  });
});

import * as workerModule from '../../src/worker.js';

describe('Worker module shape', () => {
  it('exports only the default handler (workerd rejects non-handler named exports)', () => {
    expect(Object.keys(workerModule)).toEqual(['default']);
  });
});
