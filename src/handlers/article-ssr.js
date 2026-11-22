import { getPost } from '../lib/posts.js';
import { fetchTemplate } from '../lib/assets.js';
import { edgeCached, edgeKey } from '../lib/cache.js';
import { isValidId } from '../lib/categories.js';

function esc(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const DEFAULT_IMAGE = 'https://shekulli.info/assets/logo.png';

/** L7: social crawlers reject relative og:image URLs — always emit an absolute https URL. */
export function absoluteImageUrl(photo) {
  const p = String(photo || '').trim();
  if (p.startsWith('/img/')) return `https://shekulli.info${p}`;
  if (/^https:\/\//i.test(p)) return p;
  return DEFAULT_IMAGE;
}

const SSR_TTL = 300;

/**
 * H3: SSR'd article pages are cached at the edge for 5 minutes per id, so a page
 * view no longer reads the whole `posts` blob from KV every time. Malformed ids
 * never reach KV.
 */
export async function handleArticleSSR(request, env, ctx) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id');

  // No id / malformed id — serve static HTML as-is
  if (!id || !isValidId(id)) return env.ASSETS.fetch(request);

  return edgeCached(request, env, ctx, edgeKey(request, '/article', { id }),
    () => renderArticle(request, env, id),
    { onLimited: () => env.ASSETS.fetch(request) }); // over the limit: plain page, no KV read
}

async function renderArticle(request, env, id) {
  // Fetch the static HTML template
  const templateRes = await fetchTemplate(env, request, '/article');
  if (!templateRes.ok) return env.ASSETS.fetch(request);
  let html = await templateRes.text();

  let article;
  try {
    article = await getPost(env, id);
  } catch (e) {
    console.error('Article SSR read failed:', e);
    return env.ASSETS.fetch(request);
  }

  // Unknown article — plain template (the page script shows "not found"); cached briefly
  if (!article) return htmlResponse(html, 60);

  const title = (article.title || 'Shekulli.info').slice(0, 200);
  const desc  = esc((article.standfirst || article.body || '').slice(0, 160));
  const image = esc(absoluteImageUrl(article.photo));
  const pageUrl = esc(`https://shekulli.info/article?id=${encodeURIComponent(id)}`);
  const escapedTitle = esc(title);

  html = html
    .replace(
      '<title>Shekulli.info</title>',
      `<title>${escapedTitle} — Shekulli.info</title>`
    )
    .replace(
      'content="Lajme shqiptare — Shekulli.info"',
      `content="${desc}"`
    )
    .replace(
      'href="https://shekulli.info/article"',
      `href="${pageUrl}"`
    )
    .replace(
      'id="og-title" content="Shekulli.info"',
      `id="og-title" content="${escapedTitle} — Shekulli.info"`
    )
    .replace(
      'id="og-desc" content=""',
      `id="og-desc" content="${desc}"`
    )
    .replace(
      'id="og-image" content="https://shekulli.info/assets/logo.png"',
      `id="og-image" content="${image}"`
    )
    .replace(
      'id="og-url" content="https://shekulli.info/article"',
      `id="og-url" content="${pageUrl}"`
    )
    .replace(
      'id="tw-title" content="Shekulli.info"',
      `id="tw-title" content="${escapedTitle} — Shekulli.info"`
    )
    .replace(
      'id="tw-desc" content=""',
      `id="tw-desc" content="${desc}"`
    )
    .replace(
      'id="tw-image" content="https://shekulli.info/assets/logo.png"',
      `id="tw-image" content="${image}"`
    )
    // Structured data for Google (News) — rendered on the server so crawlers see it without JS
    .replace('</head>', `  <script type="application/ld+json">${articleJsonLd(article)}</script>\n</head>`);

  return htmlResponse(html, SSR_TTL);
}

/** NewsArticle JSON-LD. `<` is escaped so the JSON can never close the <script> element. */
export function articleJsonLd(article) {
  const url = `https://shekulli.info/article?id=${encodeURIComponent(article.id)}`;
  const published = new Date(Number(article.published));
  const modified  = new Date(Number(article.editedAt || article.published));
  const data = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    headline: String(article.title || '').slice(0, 110),
    description: String(article.standfirst || article.body || '').slice(0, 300),
    image: [absoluteImageUrl(article.photo)],
    datePublished: Number.isFinite(published.getTime()) ? published.toISOString() : undefined,
    dateModified: Number.isFinite(modified.getTime()) ? modified.toISOString() : undefined,
    articleSection: article.category,
    inLanguage: 'sq',
    author: { '@type': 'Organization', name: article.author || 'Shekulli.info', url: 'https://shekulli.info' },
    publisher: {
      '@type': 'NewsMediaOrganization', name: 'Shekulli.info', url: 'https://shekulli.info',
      logo: { '@type': 'ImageObject', url: 'https://shekulli.info/assets/logo.png' },
    },
    url,
  };
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function htmlResponse(html, maxAge) {
  return new Response(html, {
    headers: { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': `public, max-age=${maxAge}` },
  });
}
