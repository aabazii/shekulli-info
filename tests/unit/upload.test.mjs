import { describe, it, expect, vi } from 'vitest';
import { handleUpload } from '../../src/handlers/admin/upload.js';
import { createSessionToken, SESSION_COOKIE } from '../../src/lib/session.js';

const SECRET = 'test-only-session-secret-abcdefghijklmnop';
const JPEG = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, ...new Array(2000).fill(7)]);
const PNG  = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...new Array(2000).fill(7)]);

function env() {
  return { SESSION_SECRET: SECRET, BUCKET: { put: vi.fn(async () => {}) } };
}
async function upload(body, { type = 'image/jpeg', len, filename = '../../evil<script>.html' } = {}) {
  const token = await createSessionToken({ SESSION_SECRET: SECRET });
  const headers = { Cookie: `${SESSION_COOKIE}=${token}`, Origin: 'https://shekulli.info', 'Content-Type': type };
  if (len !== undefined) headers['Content-Length'] = String(len);
  else if (body) headers['Content-Length'] = String(body.byteLength);
  return new Request(`https://shekulli.info/api/admin/upload?filename=${encodeURIComponent(filename)}`, { method: 'POST', headers, body });
}

describe('L3: upload validation', () => {
  it('accepts a real JPEG and stores it under a server-generated key', async () => {
    const e = env();
    const res = await handleUpload(await upload(JPEG), e);
    expect(res.status).toBe(200);
    const { url } = await res.json();
    expect(url).toMatch(/^\/img\/u\/[0-9a-f-]{36}\.jpg$/);
    const [key, , opts] = e.BUCKET.put.mock.calls[0];
    expect(`/img/${key}`).toBe(url);
    expect(opts.httpMetadata.contentType).toBe('image/jpeg');
    expect(opts.customMetadata.originalName).not.toMatch(/[<>/]/);
  });

  it('rejects disallowed types (HTML, SVG, JS)', async () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/javascript']) {
      expect((await handleUpload(await upload(JPEG, { type }), env())).status).toBe(415);
    }
  });

  it('rejects content whose magic bytes do not match the declared type', async () => {
    const e = env();
    expect((await handleUpload(await upload(PNG, { type: 'image/jpeg' }), e)).status).toBe(415);
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    expect((await handleUpload(await upload(html, { type: 'image/png' }), e)).status).toBe(415);
    expect(e.BUCKET.put).not.toHaveBeenCalled();
  });

  it('rejects by Content-Length before buffering anything', async () => {
    const req = await upload(JPEG, { len: 11 * 1024 * 1024 });
    const spy = vi.spyOn(req, 'arrayBuffer');
    expect((await handleUpload(req, env())).status).toBe(413);
    expect(spy).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    const req = new Request('https://shekulli.info/api/admin/upload', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: JPEG });
    expect((await handleUpload(req, env())).status).toBe(401);
  });
});
