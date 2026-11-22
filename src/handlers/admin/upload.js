import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { readCapped, BodyTooLarge } from '../../lib/body.js';
import { IMAGE_TYPES, sniffImageType, declaredImageType } from '../../lib/images.js';

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * L3: Content-Length is checked before anything is buffered (and the stream is
 * capped anyway), the magic bytes must match the declared image type, and the R2
 * key is generated server-side (u/<uuid>.<ext>). The client's filename is kept
 * only as R2 custom metadata.
 */
export async function handleUpload(request, env) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'POST') return adminJson({ ok: false }, 405);
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const contentType = declaredImageType(request.headers.get('Content-Type'));
  if (!contentType) return adminJson({ ok: false, message: 'Invalid file type' }, 415);

  const declaredLen = request.headers.get('Content-Length');
  if (declaredLen === null) return adminJson({ ok: false, message: 'Content-Length required' }, 411);
  if (!(Number(declaredLen) > 0)) return adminJson({ ok: false, message: 'Empty upload' }, 400);
  if (Number(declaredLen) > MAX_BYTES) return adminJson({ ok: false, message: 'File too large (max 10 MB)' }, 413);

  let bytes;
  try {
    bytes = await readCapped(request, MAX_BYTES);
  } catch (e) {
    if (e instanceof BodyTooLarge) return adminJson({ ok: false, message: 'File too large (max 10 MB)' }, 413);
    return adminJson({ ok: false, message: 'Upload failed' }, 400);
  }

  if (sniffImageType(bytes) !== contentType) {
    return adminJson({ ok: false, message: 'File content does not match its type' }, 415);
  }

  const rawName = new URL(request.url).searchParams.get('filename') || '';
  const originalName = rawName.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 200);
  const key = `u/${crypto.randomUUID()}.${IMAGE_TYPES[contentType]}`;

  try {
    await env.BUCKET.put(key, bytes, {
      httpMetadata: { contentType },
      customMetadata: originalName ? { originalName } : undefined,
    });
    return adminJson({ ok: true, url: `/img/${key}` });
  } catch (e) {
    console.error('Upload error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
