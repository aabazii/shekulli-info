import { describe, it, expect, vi } from 'vitest';
import { adsConfig, handleAdsTxt, injectAds, GOOGLE_TAG_ID } from '../../src/lib/ads.js';
import { CSP, CSP_WITH_ADS } from '../../src/lib/headers.js';
import worker from '../../src/worker.js';

const CLIENT = 'ca-pub-1234567890123456';
const PAGE = `<!doctype html><html><head><title>t</title></head><body>
<aside class="ad-slot" style="min-height:250px;">
  <span class="ad-slot__label">REKLAMË</span>
  <span class="ad-slot__placeholder">300 × 250</span>
</aside></body></html>`;

const assets = () => ({
  fetch: vi.fn(async () => new Response(PAGE, { headers: { 'Content-Type': 'text/html', ETag: '"abc"' } })),
});
const ctx = { waitUntil() {} };
const get = (path) => new Request(`https://shekulli.info${path}`);

describe('AdSense configuration', () => {
  it('is off unless ADSENSE_CLIENT is a valid publisher id', () => {
    expect(adsConfig({})).toBeNull();
    expect(adsConfig({ ADSENSE_CLIENT: '' })).toBeNull();
    expect(adsConfig({ ADSENSE_CLIENT: 'pub-1234567890123456' })).toBeNull();
    expect(adsConfig({ ADSENSE_CLIENT: 'ca-pub-123"><script>alert(1)</script>' })).toBeNull();
    expect(adsConfig({ ADSENSE_CLIENT: ` ${CLIENT} ` })).toEqual({ client: CLIENT, pub: 'pub-1234567890123456', slot: '' });
    expect(adsConfig({ ADSENSE_CLIENT: CLIENT, ADSENSE_SLOT_SIDEBAR: '12345"x' }).slot).toBe('');
    expect(adsConfig({ ADSENSE_CLIENT: CLIENT, ADSENSE_SLOT_SIDEBAR: '9876543210' }).slot).toBe('9876543210');
  });

  it('/ads.txt: 404 when off, the Google line when on', async () => {
    expect(handleAdsTxt(get('/ads.txt'), {}).status).toBe(404);
    const res = handleAdsTxt(get('/ads.txt'), { ADSENSE_CLIENT: CLIENT });
    expect(await res.text()).toBe(`google.com, pub-1234567890123456, DIRECT, ${GOOGLE_TAG_ID}\n`);
  });

  it('adds the account meta tag and script to <head>; fills sidebar boxes only with a slot id', () => {
    const noSlot = injectAds(PAGE, adsConfig({ ADSENSE_CLIENT: CLIENT }));
    expect(noSlot).toContain(`<meta name="google-adsense-account" content="${CLIENT}">`);
    expect(noSlot).toContain(`adsbygoogle.js?client=${CLIENT}`);
    expect(noSlot).toContain('<aside class="ad-slot" style'); // unchanged → hidden by CSS
    expect(noSlot).not.toContain('<ins');

    const withSlot = injectAds(PAGE, adsConfig({ ADSENSE_CLIENT: CLIENT, ADSENSE_SLOT_SIDEBAR: '9876543210' }));
    expect(withSlot).toContain('<aside class="ad-slot is-filled" style="min-height:250px;">');
    expect(withSlot).toContain('data-ad-slot="9876543210"');
    expect(withSlot).not.toContain('300 × 250');
  });
});

describe('AdSense through the Worker', () => {
  it('off by default: no Google script, strict CSP', async () => {
    const res = await worker.fetch(get('/'), { ASSETS: assets() }, ctx);
    expect(await res.text()).not.toContain('googlesyndication');
    expect(res.headers.get('Content-Security-Policy')).toBe(CSP);
  });

  it('on: public pages get the script and the ads CSP, without stale validators', async () => {
    const res = await worker.fetch(get('/'), { ASSETS: assets(), ADSENSE_CLIENT: CLIENT }, ctx);
    expect(await res.text()).toContain(`adsbygoogle.js?client=${CLIENT}`);
    expect(res.headers.get('Content-Security-Policy')).toBe(CSP_WITH_ADS);
    expect(res.headers.has('ETag')).toBe(false);
  });

  it('on: the admin panel and login page never get ads', async () => {
    for (const path of ['/admin', '/login', '/admin.html']) {
      const res = await worker.fetch(get(path), { ASSETS: assets(), ADSENSE_CLIENT: CLIENT }, ctx);
      expect(await res.text(), path).not.toContain('googlesyndication');
    }
  });

  it('ads CSP still forbids inline script and framing of our pages', () => {
    const d = Object.fromEntries(CSP_WITH_ADS.split(';').map(s => s.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
    expect(d['script-src']).not.toContain("'unsafe-inline'");
    expect(d['frame-ancestors']).toEqual(["'none'"]);
    expect(d['object-src']).toEqual(["'none'"]);
  });
});

describe('Sport scraper is gone', () => {
  it('/api/scrape-sport no longer exists', async () => {
    const res = await worker.fetch(new Request('https://shekulli.info/api/scrape-sport', { method: 'POST' }), { ASSETS: { fetch: async () => new Response('nf', { status: 404 }) } }, ctx);
    expect(res.status).toBe(404);
  });
});
