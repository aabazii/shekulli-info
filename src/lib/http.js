export const SITE_ORIGIN = 'https://shekulli.info';
export const APEX_HOST   = 'shekulli.info';

/** Hosts used by `wrangler dev`; plain HTTP is allowed only there. */
export function isLocalHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
    || hostname.endsWith('.localhost');
}

/**
 * C1: never serve anything (least of all /login and /api/admin/*) over plain HTTP.
 * Returns a 301 to the https:// URL, or null when the request is already HTTPS
 * (or is local development).
 */
export function redirectToHttps(request) {
  const url = new URL(request.url);
  if (url.protocol !== 'http:' || isLocalHost(url.hostname)) return null;
  url.protocol = 'https:';
  return new Response(null, { status: 301, headers: { Location: url.toString() } });
}

/** L9: www.shekulli.info → https://shekulli.info (same path and query). */
export function redirectToApex(request) {
  const url = new URL(request.url);
  if (url.hostname !== `www.${APEX_HOST}`) return null;
  url.hostname = APEX_HOST;
  url.protocol = 'https:';
  return new Response(null, { status: 301, headers: { Location: url.toString() } });
}
