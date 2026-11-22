import { describe, it, expect } from 'vitest';
import worker from '../../src/worker.js';
import { SECURITY_TXT_EXPIRES } from '../../src/handlers/security-txt.js';

describe('L11: /.well-known/security.txt', () => {
  it('is served as text/plain with Contact and Expires', async () => {
    const res = await worker.fetch(new Request('https://shekulli.info/.well-known/security.txt'), {}, { waitUntil() {} });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/^text\/plain/);
    const body = await res.text();
    expect(body).toMatch(/^Contact: https:\/\//m);
    expect(body).toMatch(/^Expires: \d{4}-\d{2}-\d{2}T/m);
  });
  it('Expires is more than 30 days in the future (renew it yearly)', () => {
    expect(new Date(SECURITY_TXT_EXPIRES).getTime() - Date.now()).toBeGreaterThan(30 * 86_400_000);
  });
});
