export class BodyTooLarge extends Error {}

/**
 * Read a request/response body without ever buffering more than `maxBytes`.
 * Checks Content-Length up front, then counts bytes while streaming (the header
 * can be absent or wrong). Throws BodyTooLarge.
 */
export async function readCapped(message, maxBytes) {
  const declared = Number(message.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new BodyTooLarge();
  if (!message.body) return new Uint8Array(0);

  const reader = message.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

/** Parse a JSON request body of at most `maxBytes`. Returns { data } or { error, status }. */
export async function readJson(request, maxBytes) {
  try {
    const bytes = await readCapped(request, maxBytes);
    return { data: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch (e) {
    if (e instanceof BodyTooLarge) return { error: 'Request body too large', status: 413 };
    return { error: 'Invalid JSON', status: 400 };
  }
}
