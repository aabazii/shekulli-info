import { handleArticles }   from './handlers/articles.js';
import { handleArticleSSR } from './handlers/article-ssr.js';
import { handleCategorySSR } from './handlers/category-ssr.js';
import { handleSitemap }    from './handlers/sitemap.js';
import { handleViews }      from './handlers/views.js';
import { handleHealth }     from './handlers/health.js';
import { handleScrape, runScrape } from './handlers/scrape.js';
import { handleDelete }     from './handlers/admin/delete.js';
import { handleEdit }       from './handlers/admin/edit.js';
import { handleUpload }     from './handlers/admin/upload.js';
import { handleUtils }      from './handlers/admin/utils.js';
import { handleImport }     from './handlers/admin/import.js';
import { handleVerify }     from './handlers/admin/verify.js';
import { handleLogout }     from './handlers/admin/logout.js';
import { handleFixtures }   from './handlers/fixtures.js';
import { handleSecurityTxt } from './handlers/security-txt.js';
import { handleSearch }     from './handlers/search.js';
import { handleRelated }    from './handlers/related.js';
import { handleBreaking, handleAdminBreaking } from './handlers/breaking.js';
import { handleRss, handleNewsSitemap } from './handlers/feeds.js';
import { ensureArchive }    from './lib/migrate.js';
import { redirectToHttps, redirectToApex } from './lib/http.js';
import { dailyBackup, BACKUP_PREFIX, BACKUP_CRON } from './lib/backup.js';
import { securityHeaders } from './lib/headers.js';
import { adsConfig, withAds, handleAdsTxt } from './lib/ads.js';
import { edgeCached, edgeKey } from './lib/cache.js';

const ADMIN_ROUTES = new Set([
  '/api/admin/delete', '/api/admin/edit', '/api/admin/upload',
  '/api/admin/utils',  '/api/admin/import', '/api/admin/verify', '/api/admin/logout',
  '/api/admin/breaking',
  '/api/scrape',
]);

// Routes that read or write the D1 archive: make sure the one-time KV → D1 copy has run first
const ARCHIVE_ROUTES = new Set([
  '/api/articles', '/api/views', '/api/search', '/api/related', '/api/scrape',
  '/api/admin/delete', '/api/admin/edit', '/api/admin/utils', '/api/admin/import',
  '/article', '/sitemap.xml', '/news-sitemap.xml', '/rss.xml',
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

function withSecurityHeaders(response, env) {
  const res = new Response(response.body, response); // asset responses have immutable headers
  for (const [k, v] of Object.entries(securityHeaders(!!adsConfig(env)))) {
    if (!res.headers.has(k)) res.headers.set(k, v);
  }
  return res;
}

const ROUTES = {
  '/api/articles':       handleArticles,
  '/api/views':          handleViews,
  '/api/health':         handleHealth,
  '/api/scrape':         handleScrape,
  '/api/admin/delete':   handleDelete,
  '/api/admin/edit':     handleEdit,
  '/api/admin/upload':   handleUpload,
  '/api/admin/utils':    handleUtils,
  '/api/admin/import':   handleImport,
  '/api/admin/verify':   handleVerify,
  '/api/admin/logout':   handleLogout,
  '/api/fixtures':       handleFixtures,
  '/api/search':         handleSearch,
  '/api/related':        handleRelated,
  '/api/breaking':       handleBreaking,
  '/api/admin/breaking': handleAdminBreaking,
  '/rss.xml':            handleRss,
  '/news-sitemap.xml':   handleNewsSitemap,
  '/.well-known/security.txt': handleSecurityTxt,
  '/security.txt':       handleSecurityTxt,
  '/ads.txt':            handleAdsTxt,
};

// NOTE: the main module must export only handlers — workerd treats every named
// export as an entrypoint and refuses to start on a plain value (e.g. a string).
export default {
  async scheduled(controller, env, ctx) {
    await ensureArchive(env);
    // M3: daily R2 backup of the posts archive (30 days kept)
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
    const res = await withAds(await route(request, env, ctx), request, env);
    return withSecurityHeaders(res, env);
  },
};

async function route(request, env, ctx) {
  if (request.method === 'OPTIONS') {
    const { pathname } = new URL(request.url);
    const corsHeaders = ADMIN_ROUTES.has(pathname) ? ADMIN_CORS : PUBLIC_CORS;
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const { pathname } = new URL(request.url);
  if (ARCHIVE_ROUTES.has(pathname)) {
    try { await ensureArchive(env); } catch (e) { console.error('Archive migration failed:', e); }
  }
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
