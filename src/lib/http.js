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

/** Requests whose Origin is ours. Local dev origins count only on local hosts. */
export function isSameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  if (origin === SITE_ORIGIN) return true;
  const url = new URL(request.url);
  return isLocalHost(url.hostname) && origin === url.origin;
}

/**
 * Rate-limit key for the client. IPv6 clients are keyed by their /64 prefix
 * (one subscriber usually owns a whole /64, so per-address keys are free to rotate).
 */
export function clientKey(request) {
  const ip = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return `v4:${ip}`;
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) return `v4:${mapped[1]}`;
  return `v6:${ipv6Prefix64(ip)}`;
}

function ipv6Prefix64(ip) {
  const addr = ip.split('%')[0].toLowerCase();
  const [head, tail] = addr.split('::');
  const h = head ? head.split(':') : [];
  let groups = h;
  if (tail !== undefined) {
    const t = tail ? tail.split(':') : [];
    groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  }
  return groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}
