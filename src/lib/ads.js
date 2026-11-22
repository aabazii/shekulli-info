/**
 * Google AdSense, switched on by configuration only (wrangler.toml [vars]):
 *
 *   ADSENSE_CLIENT        your publisher id, e.g. "ca-pub-1234567890123456"
 *   ADSENSE_SLOT_SIDEBAR  optional ad-unit id (digits) for the 300×250 sidebar boxes
 *
 * With no valid ADSENSE_CLIENT nothing changes: no Google script, no /ads.txt,
 * strict CSP. With it set:
 *   - every public HTML page gets the AdSense account meta tag + the adsbygoogle
 *     script (needed for Google's site review and for Auto ads); admin/login never do
 *   - /ads.txt declares the publisher id (Google checks it before paying out)
 *   - the sidebar ad boxes are filled with a real ad unit when ADSENSE_SLOT_SIDEBAR
 *     is set; otherwise they stay hidden and Auto ads choose placements
 *
 * Both values are public (they appear in every page's HTML), so they are plain vars,
 * not secrets. They are validated strictly before going anywhere near HTML.
 */

// Google's certification-authority id, the 4th field of every Google ads.txt line
export const GOOGLE_TAG_ID = 'f08c47fec0942fa0';
const CLIENT_RE = /^ca-pub-\d{10,20}$/;
const SLOT_RE = /^\d{5,20}$/;
const NO_ADS_PATH = /^\/(admin|login)(\.html)?\/?$/;

export function adsConfig(env) {
  const client = String(env?.ADSENSE_CLIENT || '').trim();
  if (!CLIENT_RE.test(client)) return null;
  const slot = String(env?.ADSENSE_SLOT_SIDEBAR || '').trim();
  return { client, pub: client.slice(3), slot: SLOT_RE.test(slot) ? slot : '' };
}

/** GET /ads.txt */
export function handleAdsTxt(request, env) {
  const cfg = adsConfig(env);
  if (!cfg) return new Response('Not found\n', { status: 404, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } });
  return new Response(`google.com, ${cfg.pub}, DIRECT, ${GOOGLE_TAG_ID}\n`, {
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Cache-Control': 'public, max-age=3600' },
  });
}

const AD_SLOT_RE = /<aside class="ad-slot"([^>]*)>[\s\S]*?<\/aside>/g;

/** Pure HTML transform (testable without the Workers runtime). */
export function injectAds(html, cfg) {
  const head =
    `  <meta name="google-adsense-account" content="${cfg.client}">\n` +
    `  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${cfg.client}" crossorigin="anonymous"></script>\n`;
  let out = html.replace('</head>', `${head}</head>`);
  if (cfg.slot) {
    out = out.replace(AD_SLOT_RE, (_m, attrs) =>
      `<aside class="ad-slot is-filled"${attrs}>` +
      `<span class="ad-slot__label">REKLAMË</span>` +
      `<ins class="adsbygoogle" style="display:block;width:100%" data-ad-client="${cfg.client}" data-ad-slot="${cfg.slot}" data-ad-format="auto" data-full-width-responsive="true"></ins>` +
      `</aside>`);
  }
  return out;
}

/** Applies injectAds to public HTML pages when AdSense is configured. */
export async function withAds(response, request, env) {
  const cfg = adsConfig(env);
  if (!cfg || response.status !== 200 || request.method !== 'GET') return response;
  if (!(response.headers.get('Content-Type') || '').includes('text/html')) return response;
  if (NO_ADS_PATH.test(new URL(request.url).pathname)) return response;

  const html = injectAds(await response.text(), cfg);
  const res = new Response(html, response);
  // The body changed: drop validators so a browser never revalidates the old,
  // ad-free copy into a 304 (e.g. right after ads are switched on)
  res.headers.delete('Content-Length');
  res.headers.delete('ETag');
  res.headers.delete('Last-Modified');
  return res;
}
