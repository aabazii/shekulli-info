import { readCapped } from './body.js';
import { IMAGE_TYPES, sniffImageType, declaredImageType } from './images.js';

export const MIRROR_MAX_BYTES = 8 * 1024 * 1024;
const MIN_BYTES = 500;

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function extFromPath(pathname) {
  const m = pathname.toLowerCase().match(/\.(jpe?g|png|webp|gif)$/);
  if (!m) return 'jpg';
  return m[1] === 'jpeg' ? 'jpg' : m[1];
}

/**
 * L1: copy a remote image into R2 and return its /img/ path, or the original URL on failure.
 *
 * - Key = m/<sha256(source URL)>.<ext>: stable per source, so two posts with the same
 *   timestamp no longer overwrite each other's image, and re-runs reuse the copy
 *   (a HEAD check skips the download).
 * - Max 8 MB: Content-Length is checked first and the stream is aborted past the limit.
 * - The response Content-Type must be jpeg/png/webp/gif AND the magic bytes must be one
 *   of those; the object is stored with the sniffed (real) type and a matching extension.
 */
export async function mirrorImage(srcUrl, env) {
  if (!srcUrl) return '';
  let parsed;
  try { parsed = new URL(srcUrl); } catch { return srcUrl; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return srcUrl;

  try {
    const hash = (await sha256Hex(parsed.href)).slice(0, 40);
    const guessKey = `m/${hash}.${extFromPath(parsed.pathname)}`;
    if (await env.BUCKET.head(guessKey)) return `/img/${guessKey}`;

    const res = await fetch(parsed.href, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ShekulliBot/1.0)', Accept: 'image/*' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok || !declaredImageType(res.headers.get('Content-Type'))) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return srcUrl;
    }
    const bytes = await readCapped(res, MIRROR_MAX_BYTES);
    if (bytes.byteLength < MIN_BYTES) return srcUrl;
    const realType = sniffImageType(bytes);
    if (!realType) return srcUrl;

    const key = `m/${hash}.${IMAGE_TYPES[realType]}`;
    await env.BUCKET.put(key, bytes, {
      httpMetadata: { contentType: realType },
      customMetadata: { source: parsed.href.slice(0, 1024) },
    });
    return `/img/${key}`;
  } catch {
    return srcUrl; // network error, timeout, too large
  }
}
