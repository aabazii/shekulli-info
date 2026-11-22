import { listPosts, listPostDates } from '../lib/posts.js';
import { edgeCached, edgeKey } from '../lib/cache.js';
import { isCategory } from '../lib/categories.js';
import { absoluteImageUrl } from './article-ssr.js';

const SITE = 'https://shekulli.info';
const RSS_ITEMS = 50;
const RSS_TTL = 300;
const NEWS_TTL = 300;
const NEWS_WINDOW_MS = 48 * 3600 * 1000; // Google News only reads articles from the last 2 days
const NEWS_MAX = 1000;                   // …and at most 1,000 URLs per news sitemap

/** Escape text for XML element content and attribute values; drops characters XML 1.0 forbids. */
export function xmlEsc(v) {
  return String(v ?? '')
    .replace(/[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const articleUrl = (id) => `${SITE}/article?id=${encodeURIComponent(id)}`;

function xmlResponse(xml, type, maxAge) {
  return new Response(xml, { headers: { 'Content-Type': `${type};charset=UTF-8`, 'Cache-Control': `public, max-age=${maxAge}` } });
}

/** GET /rss.xml[?cat=Sport] — RSS 2.0 feed of the latest 50 articles. */
export async function handleRss(request, env, ctx) {
  const catParam = new URL(request.url).searchParams.get('cat') || '';
  const cat = isCategory(catParam) ? catParam : '';
  return edgeCached(request, env, ctx, edgeKey(request, '/rss.xml', { cat }), async () => {
    const posts = await listPosts(env, { category: cat, limit: RSS_ITEMS, offset: 0, full: false });
    const selfUrl = `${SITE}/rss.xml${cat ? `?cat=${encodeURIComponent(cat)}` : ''}`;
    const title = cat ? `Shekulli.info — ${cat}` : 'Shekulli.info';
    const built = new Date(posts[0]?.published || Date.now()).toUTCString();

    const items = posts.map(p => `    <item>
      <title>${xmlEsc(p.title)}</title>
      <link>${xmlEsc(articleUrl(p.id))}</link>
      <guid isPermaLink="true">${xmlEsc(articleUrl(p.id))}</guid>
      <pubDate>${new Date(p.published).toUTCString()}</pubDate>
      <category>${xmlEsc(p.category)}</category>
      <description>${xmlEsc(p.standfirst)}</description>${p.photo ? `
      <media:content url="${xmlEsc(absoluteImageUrl(p.photo))}" medium="image"/>` : ''}
    </item>`).join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>${xmlEsc(title)}</title>
    <link>${SITE}/</link>
    <description>Lajme shqiptare — politikë, ekonomi, sport, kulturë</description>
    <language>sq</language>
    <lastBuildDate>${built}</lastBuildDate>
    <atom:link href="${xmlEsc(selfUrl)}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>`;
    return xmlResponse(xml, 'application/rss+xml', RSS_TTL);
  });
}

/** GET /news-sitemap.xml — Google News sitemap (articles from the last 48 hours). */
export async function handleNewsSitemap(request, env, ctx) {
  return edgeCached(request, env, ctx, edgeKey(request, '/news-sitemap.xml'), async () => {
    const posts = await listPostDates(env, { since: Date.now() - NEWS_WINDOW_MS, limit: NEWS_MAX });
    const urls = posts.map(p => `  <url>
    <loc>${xmlEsc(articleUrl(p.id))}</loc>
    <news:news>
      <news:publication>
        <news:name>Shekulli.info</news:name>
        <news:language>sq</news:language>
      </news:publication>
      <news:publication_date>${new Date(p.published).toISOString()}</news:publication_date>
      <news:title>${xmlEsc(p.title)}</news:title>
    </news:news>
  </url>`).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${urls}
</urlset>`;
    return xmlResponse(xml, 'application/xml', NEWS_TTL);
  });
}
