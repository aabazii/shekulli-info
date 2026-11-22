// Security headers added to every response.
// M1: no 'unsafe-inline' for scripts — every page script lives in public/js/ and
// handlers are bound with addEventListener, so injected markup cannot run script.
// (Inline *styles* are still allowed; they are used throughout the pages.)
const BASE_DIRECTIVES = {
  'default-src':     ["'self'"],
  'script-src':      ["'self'", 'https://connect.facebook.net', 'https://static.cloudflareinsights.com'],
  'style-src':       ["'self'", "'unsafe-inline'"],
  'img-src':         ["'self'", 'data:', 'https:'],
  'font-src':        ["'self'", 'data:'],
  'connect-src':     ["'self'", 'https://*.facebook.com', 'https://cloudflareinsights.com'],
  'frame-src':       ['https://www.facebook.com', 'https://web.facebook.com'],
  'frame-ancestors': ["'none'"],
  'base-uri':        ["'self'"],
  'object-src':      ["'none'"],
  'form-action':     ["'self'"],
};

const build = (d) => Object.entries(d).map(([k, v]) => `${k} ${v.join(' ')}`).concat('upgrade-insecure-requests').join('; ');

export const CSP = build(BASE_DIRECTIVES);

/**
 * With AdSense switched on (see lib/ads.js). Google serves ads, its consent message
 * and measurement from many changing hosts and does not support host allowlists, so
 * script/frame/connect sources open to any https: origin (plus eval, which some ad
 * code uses). Still no 'unsafe-inline' scripts: injected inline script and on*=
 * handlers stay blocked, and output escaping remains the main XSS defence.
 */
export const CSP_WITH_ADS = build({
  ...BASE_DIRECTIVES,
  'script-src':  ["'self'", 'https:', "'unsafe-eval'"],
  'connect-src': ["'self'", 'https:'],
  'frame-src':   ['https:'],
});

export const SECURITY_HEADERS = {
  'Content-Security-Policy':   CSP,
  'X-Frame-Options':           'DENY',
  'X-Content-Type-Options':    'nosniff',
  'Referrer-Policy':           'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy':        'camera=(), microphone=(), geolocation=(), payment=()',
  // EXTRA-11: isolate our window from pages we open / that open us (window.opener attacks)
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/** Headers for this deployment: the stricter CSP unless AdSense is configured. */
export function securityHeaders(adsOn) {
  return adsOn ? { ...SECURITY_HEADERS, 'Content-Security-Policy': CSP_WITH_ADS } : SECURITY_HEADERS;
}
