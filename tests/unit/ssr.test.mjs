import { describe, it, expect, vi } from 'vitest';
import { handleArticleSSR } from '../../src/handlers/article-ssr.js';
import { handleCategorySSR } from '../../src/handlers/category-ssr.js';
import { readFileSync } from 'node:fs';

const ARTICLE_TPL  = readFileSync(new URL('../../public/article.html', import.meta.url), 'utf8');
const CATEGORY_TPL = readFileSync(new URL('../../public/category.html', import.meta.url), 'utf8');

// ASSETS mock that behaves like the real binding: 304 + empty body on a matching If-None-Match
function assets(tpl) {
  return {
    fetch: vi.fn(async (req) => req.headers.get('If-None-Match')
      ? new Response(null, { status: 304 })
      : new Response(tpl, { status: 200, headers: { 'Content-Type': 'text/html' } })),
  };
}

const POST = { id: 'fb_1', title: 'Titulli <b>', standfirst: 'Hyrja', body: 'Teksti', photo: '/img/m/abc.jpg', category: 'Sport', published: Date.now() };

function kvWith(posts) {
  return {
    get: vi.fn(async () => posts),
    getWithMetadata: vi.fn(async () => ({ value: posts, metadata: { v: 1 } })),
  };
}

describe('EXTRA-2: SSR ignores the visitor\'s conditional headers', () => {
  it('article SSR still renders the full page when the browser sends If-None-Match', async () => {
    const env = { ASSETS: assets(ARTICLE_TPL), KV: kvWith([POST]) };
    const res = await handleArticleSSR(new Request('https://shekulli.info/article?id=fb_1', { headers: { 'If-None-Match': '"abc"' } }), env, {});
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Titulli &lt;b&gt; — Shekulli.info</title>');
    expect(html.length).toBeGreaterThan(1000);
  });

  it('category SSR still renders the full page when the browser sends If-None-Match', async () => {
    const env = { ASSETS: assets(CATEGORY_TPL) };
    const res = await handleCategorySSR(new Request('https://shekulli.info/category?cat=Sport', { headers: { 'If-None-Match': '"abc"' } }), env, {});
    expect(res.status).toBe(200);
    expect((await res.text()).length).toBeGreaterThan(1000);
  });
});

import { absoluteImageUrl } from '../../src/handlers/article-ssr.js';

describe('L7: absolute og:image / twitter:image', () => {
  it('turns /img/ paths into absolute https URLs', () => {
    expect(absoluteImageUrl('/img/m/abc.jpg')).toBe('https://shekulli.info/img/m/abc.jpg');
  });
  it('keeps https URLs and falls back to the logo otherwise', () => {
    expect(absoluteImageUrl('https://cdn.example/x.jpg')).toBe('https://cdn.example/x.jpg');
    expect(absoluteImageUrl('')).toBe('https://shekulli.info/assets/logo.png');
    expect(absoluteImageUrl('javascript:alert(1)')).toBe('https://shekulli.info/assets/logo.png');
    expect(absoluteImageUrl('http://insecure.example/x.jpg')).toBe('https://shekulli.info/assets/logo.png');
  });
  it('SSR output contains the absolute image URL in og:image and twitter:image', async () => {
    const env = { ASSETS: assets(ARTICLE_TPL), KV: kvWith([POST]) };
    const html = await (await handleArticleSSR(new Request('https://shekulli.info/article?id=fb_1'), env, {})).text();
    expect(html).toContain('id="og-image" content="https://shekulli.info/img/m/abc.jpg"');
    expect(html).toContain('id="tw-image" content="https://shekulli.info/img/m/abc.jpg"');
  });
});
