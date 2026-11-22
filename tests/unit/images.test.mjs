import { describe, it, expect, vi, afterEach } from 'vitest';
import { mirrorImage, MIRROR_MAX_BYTES } from '../../src/lib/r2.js';
import { sniffImageType } from '../../src/lib/images.js';

const JPEG = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, ...new Array(1000).fill(1)]);
const PNG  = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...new Array(1000).fill(1)]);
const GIF  = new Uint8Array([...'GIF89a'].map(c => c.charCodeAt(0)).concat(new Array(1000).fill(1)));
const WEBP = new Uint8Array([...'RIFF'].map(c => c.charCodeAt(0)).concat([0, 0, 0, 0], [...'WEBP'].map(c => c.charCodeAt(0)), new Array(1000).fill(1)));
const HTML = new TextEncoder().encode('<html><script>alert(1)</script>' + ' '.repeat(1000) + '</html>');

function bucket() {
  const objs = new Map();
  return {
    objs,
    head: vi.fn(async (k) => objs.has(k) ? { key: k } : null),
    put: vi.fn(async (k, body, opts) => { objs.set(k, { body, ...opts }); }),
  };
}

function serve(bytes, headers = {}) {
  return vi.fn(async () => new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/jpeg', ...headers } }));
}

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('L1: image type sniffing', () => {
  it('recognises jpeg, png, gif, webp by magic bytes', () => {
    expect(sniffImageType(JPEG)).toBe('image/jpeg');
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(GIF)).toBe('image/gif');
    expect(sniffImageType(WEBP)).toBe('image/webp');
    expect(sniffImageType(HTML)).toBeNull();
  });
});

describe('L1: mirrorImage', () => {
  it('stores with the real type, matching extension and a hash-of-URL key', async () => {
    globalThis.fetch = serve(PNG, { 'Content-Type': 'image/jpeg' }); // mislabelled PNG
    const env = { BUCKET: bucket() };
    const path = await mirrorImage('https://scontent.fbcdn.net/a/photo.jpg?x=1', env);
    expect(path).toMatch(/^\/img\/m\/[0-9a-f]{40}\.png$/);
    const [key, obj] = [...env.BUCKET.objs][0];
    expect(`/img/${key}`).toBe(path);
    expect(obj.httpMetadata.contentType).toBe('image/png');
  });

  it('different source URLs never share a key (no more fb-<timestamp> collisions)', async () => {
    globalThis.fetch = serve(JPEG);
    const env = { BUCKET: bucket() };
    const a = await mirrorImage('https://cdn.example/one.jpg', env);
    const b = await mirrorImage('https://cdn.example/two.jpg', env);
    expect(a).not.toBe(b);
    expect(env.BUCKET.objs.size).toBe(2);
  });

  it('skips the download when the image is already mirrored', async () => {
    globalThis.fetch = serve(JPEG);
    const env = { BUCKET: bucket() };
    const first = await mirrorImage('https://cdn.example/same.jpg', env);
    const second = await mirrorImage('https://cdn.example/same.jpg', env);
    expect(second).toBe(first);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a non-image Content-Type', async () => {
    globalThis.fetch = serve(JPEG, { 'Content-Type': 'text/html' });
    const env = { BUCKET: bucket() };
    expect(await mirrorImage('https://cdn.example/x.jpg', env)).toBe('https://cdn.example/x.jpg');
    expect(env.BUCKET.put).not.toHaveBeenCalled();
  });

  it('rejects bytes that are not really an image even if labelled image/jpeg', async () => {
    globalThis.fetch = serve(HTML);
    const env = { BUCKET: bucket() };
    expect(await mirrorImage('https://cdn.example/x.jpg', env)).toBe('https://cdn.example/x.jpg');
    expect(env.BUCKET.put).not.toHaveBeenCalled();
  });

  it('refuses files over 8 MB by Content-Length without reading them', async () => {
    globalThis.fetch = serve(JPEG, { 'Content-Length': String(MIRROR_MAX_BYTES + 1) });
    const env = { BUCKET: bucket() };
    expect(await mirrorImage('https://cdn.example/huge.jpg', env)).toBe('https://cdn.example/huge.jpg');
    expect(env.BUCKET.put).not.toHaveBeenCalled();
  });

  it('aborts while streaming once past 8 MB when Content-Length is missing', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024); chunk.set([0xFF, 0xD8, 0xFF]);
    const stream = new ReadableStream({
      pull(c) { pulled++; if (pulled > 50) c.close(); else c.enqueue(chunk); },
    });
    globalThis.fetch = vi.fn(async () => new Response(stream, { headers: { 'Content-Type': 'image/jpeg' } }));
    const env = { BUCKET: bucket() };
    expect(await mirrorImage('https://cdn.example/stream.jpg', env)).toBe('https://cdn.example/stream.jpg');
    expect(pulled).toBeLessThanOrEqual(10);
    expect(env.BUCKET.put).not.toHaveBeenCalled();
  });
});
