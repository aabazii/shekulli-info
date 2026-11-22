import { handleArticles }   from './handlers/articles.js';
import { handleArticleSSR } from './handlers/article-ssr.js';
import { handleCategorySSR } from './handlers/category-ssr.js';
import { handleSitemap }    from './handlers/sitemap.js';
import { handleViews }      from './handlers/views.js';
import { handleHealth }     from './handlers/health.js';
import { handleScrape, runScrape } from './handlers/scrape.js';
import { handleScrapeSport } from './handlers/scrape-sport.js';
import { handleDelete }     from './handlers/admin/delete.js';
import { handleEdit }       from './handlers/admin/edit.js';
import { handleUpload }     from './handlers/admin/upload.js';
import { handleUtils }      from './handlers/admin/utils.js';
import { handleImport }     from './handlers/admin/import.js';
import { handleVerify }     from './handlers/admin/verify.js';
import { handleLogout }     from './handlers/admin/logout.js';
import { handleFixtures }   from './handlers/fixtures.js';
import { handleSecurityTxt } from './handlers/security-txt.js';
import { redirectToHttps, redirectToApex } from './lib/http.js';
import { dailyBackup, BACKUP_PREFIX } from './lib/backup.js';
import { edgeCached, edgeKey } from './lib/cache.js';

export const BACKUP_CRON = '17 3 * * *';

const ADMIN_ROUTES = new Set([
  '/api/admin/delete', '/api/admin/edit', '/api/admin/upload',
  '/api/admin/utils',  '/api/admin/import', '/api/admin/verify', '/api/admin/logout',
  '/api/scrape',       '/api/scrape-sport',
]);

const PUBLIC_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const ADMIN_CORS = {
  'Access-Control-Allow-Origin': 'https://shekulli.info',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-FB-Token',
};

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

const SECURITY_HEADERS = {
  'Content-Security-Policy':   CSP,
  'X-Frame-Options':           'DENY',
  'X-Content-Type-Options':    'nosniff',
  'Referrer-Policy':           'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy':        'camera=(), microphone=(), geolocation=(), payment=()',
  // EXTRA-11: isolate our window from pages we open / that open us (window.opener attacks)
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function withSecurityHeaders(response) {
  const res = new Response(response.body, response); // asset responses have immutable headers
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!res.headers.has(k)) res.headers.set(k, v);
  }
  return res;
}

const ROUTES = {
  '/api/articles':       handleArticles,
  '/api/views':          handleViews,
  '/api/health':         handleHealth,
  '/api/scrape':         handleScrape,
  '/api/scrape-sport':   handleScrapeSport,
  '/api/admin/delete':   handleDelete,
  '/api/admin/edit':     handleEdit,
  '/api/admin/upload':   handleUpload,
  '/api/admin/utils':    handleUtils,
  '/api/admin/import':   handleImport,
  '/api/admin/verify':   handleVerify,
  '/api/admin/logout':   handleLogout,
  '/api/fixtures':       handleFixtures,
  '/.well-known/security.txt': handleSecurityTxt,
  '/security.txt':       handleSecurityTxt,
};

export default {
  async scheduled(controller, env, ctx) {
    // M3: daily R2 backup of the posts blob (30 days kept)
    if (controller.cron === BACKUP_CRON) {
      const key = await dailyBackup(env);
      console.log('Backup written:', key);
      return;
    }
    // Runs the scrape directly: the cron no longer needs (or sends) the admin password
    const result = await runScrape(env);
    if (!result.ok) console.error('Scheduled scrape failed:', result.message);
  },

  async fetch(request, env, ctx) {
    // C1: redirect plain HTTP before any handler (admin, login, API) can run
    const redirect = redirectToApex(request) || redirectToHttps(request);
    if (redirect) return redirect;
    return withSecurityHeaders(await route(request, env, ctx));
  },
};

async function route(request, env, ctx) {
  if (request.method === 'OPTIONS') {
    const { pathname } = new URL(request.url);
    const corsHeaders = ADMIN_ROUTES.has(pathname) ? ADMIN_CORS : PUBLIC_CORS;
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const { pathname } = new URL(request.url);
  const handler = ROUTES[pathname];
  if (handler) return handler(request, env, ctx);

  // SSR meta tags so social crawlers see real titles/images
  if (pathname === '/article')  return handleArticleSSR(request, env, ctx);
  if (pathname === '/category') return handleCategorySSR(request, env, ctx);
  if (pathname === '/sitemap.xml') return handleSitemap(request, env, ctx);

  // Serve R2 images through the Worker so they load from same origin
  if (pathname.startsWith('/img/')) return serveImage(request, env, ctx, pathname);

  return env.ASSETS.fetch(request);
}

/**
 * R2 images. EXTRA-10: keys are content-addressed / unique, so responses are cached
 * at the edge (Cache API) instead of costing an R2 read on every view.
 */
async function serveImage(request, env, ctx, pathname) {
  let key;
  try { key = decodeURIComponent(pathname.slice(5)); } catch { return new Response('Bad request', { status: 400 }); }
  if (!key || key.startsWith(BACKUP_PREFIX)) return new Response('Not found', { status: 404 });

  return edgeCached(request, env, ctx, edgeKey(request, `/img/${key}`), async () => {
    try {
      const obj = await env.BUCKET.get(key);
      if (!obj) return new Response('Not found', { status: 404 });
      const ct = obj.httpMetadata?.contentType || 'image/jpeg';
      // Never serve anything but raster images from the bucket (no HTML/SVG/JSON from /img/)
      if (!/^image\/(jpeg|png|webp|gif)$/.test(ct)) return new Response('Not found', { status: 404 });
      return new Response(obj.body, {
        headers: { 'Content-Type': ct, 'Cache-Control': 'public, max-age=31536000, immutable' },
      });
    } catch {
      return new Response('Error', { status: 500 });
    }
  });
}
