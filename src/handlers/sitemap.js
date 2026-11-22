import { listPostDates } from '../lib/posts.js';
import { edgeCached, edgeKey } from '../lib/cache.js';
import { isValidId } from '../lib/categories.js';

const STATIC_URLS = [
  { loc: 'https://shekulli.info/',                                      changefreq: 'hourly',  priority: '1.0' },
  { loc: 'https://shekulli.info/category?cat=Politik%C3%AB',           changefreq: 'hourly',  priority: '0.8' },
  { loc: 'https://shekulli.info/category?cat=Kosov%C3%AB',             changefreq: 'hourly',  priority: '0.8' },
  { loc: 'https://shekulli.info/category?cat=Bot%C3%AB',               changefreq: 'hourly',  priority: '0.8' },
  { loc: 'https://shekulli.info/category?cat=Ekonomi',                 changefreq: 'hourly',  priority: '0.8' },
  { loc: 'https://shekulli.info/category?cat=Sport',                   changefreq: 'hourly',  priority: '0.8' },
  { loc: 'https://shekulli.info/category?cat=Kultur%C3%AB',            changefreq: 'hourly',  priority: '0.8' },
  { loc: 'https://shekulli.info/category?cat=Opinion',                 changefreq: 'daily',   priority: '0.7' },
  { loc: 'https://shekulli.info/privacy',                               changefreq: 'yearly',  priority: '0.2' },
];

export async function handleSitemap(request, env, ctx) {
  return edgeCached(request, env, ctx, edgeKey(request, '/sitemap.xml'), () => buildSitemap(env));
}

async function buildSitemap(env) {
  let posts = [];
  try {
    // A single sitemap file may list 50,000 URLs; keep room for the static ones
    posts = await listPostDates(env, { limit: 49_000 });
  } catch (e) {
    console.error('Sitemap read failed:', e); // serve the static-only sitemap
  }

  // L8: one post with a bad id or timestamp used to throw and 500 the whole sitemap
  const articleUrls = (Array.isArray(posts) ? posts : []).flatMap(p => {
    if (!p || !isValidId(String(p.id))) return [];
    const d = new Date(Number(p.editedAt || p.published));
    const url = {
      loc:        `https://shekulli.info/article?id=${encodeURIComponent(String(p.id))}`,
      changefreq: 'never',
      priority:   '0.6',
    };
    if (Number.isFinite(d.getTime())) url.lastmod = d.toISOString().split('T')[0];
    return [url];
  });

  const allUrls = [...STATIC_URLS, ...articleUrls];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls.map(u => `  <url>
    <loc>${u.loc}</loc>${u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : ''}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join('\n')}
</urlset>`;

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml;charset=UTF-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
