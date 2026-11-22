/** Raster image types we store and serve. */
export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

/** Detect the real image type from magic bytes (null if not jpeg/png/webp/gif). */
export function sniffImageType(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47
      && b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A) return 'image/png';
  if (b.length >= 6) {
    const sig = String.fromCharCode(...b.slice(0, 6));
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'image/gif';
  }
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF'
      && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** Normalised declared content type ('image/jpg' → 'image/jpeg'), or '' */
export function declaredImageType(contentType) {
  const t = String(contentType || '').split(';')[0].trim().toLowerCase();
  const n = t === 'image/jpg' || t === 'image/pjpeg' ? 'image/jpeg' : t;
  return IMAGE_TYPES[n] ? n : '';
}
