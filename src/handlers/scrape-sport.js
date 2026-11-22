import { readPosts, updatePosts, readDeletedIds, finalise } from '../lib/posts.js';
import { adminJson, cors, requireAdmin } from '../lib/response.js';
import { mirrorImage } from '../lib/r2.js';
import { normaliseArticle } from '../lib/validate.js';

const RSS_FEED = 'https://www.gazetaexpress.com/category/sport/feed/';

function extractTag(xml, tag) {
  const re = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</${tag}>`, 'i');
  const m  = xml.match(re);
  if (!m) return '';
  return (m[1] !== undefined ? m[1] : m[2] || '').trim();
}

function extractItems(xml) {
  const items = [], re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) !== null) items.push(m[1]);
  return items;
}

function extractImageSrc(html) {
  const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return m ? m[1] : '';
}

function htmlToText(html) {
  return html
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(p|div|br|h[1-6])[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function handleScrapeSport(request, env) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'POST') return adminJson({ ok: false, message: 'Method not allowed' }, 405);

  const denied = await requireAdmin(request, env, { allowBearer: true });
  if (denied) return denied;

  const result = await runScrapeSport(env);
  return adminJson(result, result.ok ? 200 : 500);
}

export async function runScrapeSport(env) {
  const json = (data) => data; // results are plain objects; the caller wraps them
  try {
    const feedRes = await fetch(RSS_FEED, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!feedRes.ok) throw new Error(`RSS fetch failed: ${feedRes.status}`);
    const xml = await feedRes.text();

    const items = extractItems(xml);
    if (items.length === 0) return json({ ok: true, message: 'No items in RSS feed' });

    const raw = [];
    for (const item of items) {
      const title = htmlToText(extractTag(item, 'title')).slice(0, 140).trim();
      if (!title) continue;
      const link    = extractTag(item, 'link').trim();
      const pubDate = extractTag(item, 'pubDate').trim();
      const desc    = extractTag(item, 'description');
      const content = extractTag(item, 'content:encoded') || desc;
      const photo   = extractImageSrc(desc) || extractImageSrc(content);
      const bodyRaw = htmlToText(content);
      const body    = bodyRaw.replace(/\s*The post .+appeared first on .+$/s, '').trim();
      const published = pubDate ? new Date(pubDate).getTime() : Date.now();
      if (isNaN(published)) continue;
      const slug = (link.split('/').filter(Boolean).pop() || `item-${published}`).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80);
      raw.push({ id: `rss_sport_${slug}`, title, body, standfirst: body.slice(0, 300), photo, link, published });
    }

    if (raw.length === 0) return json({ ok: true, message: 'No processable items' });

    const blocklist = await readDeletedIds(env);
    const { posts: snapshot } = await readPosts(env);
    const known = new Set(snapshot.map(p => String(p.id)));

    // L1: only mirror images for items we don't already have (used to re-download every feed image every run)
    await Promise.all(raw.map(async item => {
      if (item.photo && !known.has(item.id) && !blocklist.has(item.id)) {
        item.photo = await mirrorImage(item.photo, item.id, env);
      }
    }));

    // M4: third-party data is normalised before it is stored; invalid items are skipped
    const posts = raw.map(item => normaliseArticle({
      id: item.id, category: 'Sport', kicker: 'SPORT', title: item.title,
      standfirst: item.standfirst, body: item.body, photo: item.photo,
      hasVideo: false, postUrl: item.link, author: 'Gazeta Express', published: item.published,
    }, { truncate: true })).filter(r => r.errors.length === 0).map(r => r.article);

    // M3: merge into the current posts with a versioned write
    let added = 0, updated = 0;
    const { changed, posts: merged } = await updatePosts(env, existing => {
      added = 0; updated = 0;
      const existingMap = new Map(existing.map(p => [String(p.id), p]));
      for (const p of posts) {
        if (blocklist.has(p.id)) continue;
        const prev = existingMap.get(p.id);
        if (!prev) { existingMap.set(p.id, p); added++; continue; }
        const bodyGrew = (p.body || '').length > (prev.body || '').length + 20;
        if (bodyGrew && !prev.editedAt) { existingMap.set(p.id, { ...prev, ...p, photo: prev.photo || p.photo }); updated++; }
      }
      if (added === 0 && updated === 0) return null;
      return finalise([...existingMap.values()], blocklist);
    });

    if (!changed) {
      return json({ ok: true, message: `No new sport posts (${posts.length} checked)` });
    }

    const parts = [];
    if (added)   parts.push(`${added} new`);
    if (updated) parts.push(`${updated} updated`);
    return json({ ok: true, message: `✅ Sport: ${parts.join(', ')} (${merged.length} total)` });
  } catch (e) {
    console.error('Sport scrape error:', e);
    return { ok: false, message: 'Internal server error' };
  }
}
