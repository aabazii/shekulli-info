// Security headers added to every response.
// M1: no 'unsafe-inline' for scripts — every page script lives in public/js/ and
// handlers are bound with addEventListener, so injected markup cannot run script.
// (Inline *styles* are still allowed; they are used throughout the pages.)
export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://connect.facebook.net https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.facebook.com https://cloudflareinsights.com",
  "frame-src https://www.facebook.com https://web.facebook.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "upgrade-insecure-requests",
].join('; ');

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
