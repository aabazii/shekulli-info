import { getPostsByIds, readDeletedIds, savePosts, setPhotos, postsNeedingMirror, countPosts, getSetting, setSetting } from '../lib/posts.js';
import { adminJson, cors, requireAdmin } from '../lib/response.js';
import { mirrorImage } from '../lib/r2.js';
import { guessCategory } from '../lib/category.js';
import { normaliseArticle } from '../lib/validate.js';
import { GRAPH_VER } from '../lib/facebook.js';

const FB_PAGE_ID = 'shekulliinfo';
const AUTH_ERROR_CODES = new Set([102, 104, 190, 463, 467]);

async function clearTokenCache(env) {
  await Promise.all([
    env.KV.delete('fb_permanent_token'),
    env.KV.delete('fb_longlived_token'),
  ]);
}

function clean(text) {
  return (text || '')
    .replace(/\s*(\.{3}|…)\s*(see\s*more|shiko\s*më\s*shumë)\s*/gi, '')
    .replace(/\s*(see\s*more|shiko\s*më\s*shumë)\s*/gi, '')
    .trim();
}

async function resolveToken(env, headerToken) {
  const cached = await env.KV.get('fb_permanent_token');
  if (cached) return cached;

  const baseToken = headerToken || env.FB_PAGE_TOKEN;
  const kvLongLived = await env.KV.get('fb_longlived_token');
  let sourceToken = kvLongLived || baseToken;
  if (!sourceToken) return null;

  const { FB_APP_ID, FB_APP_SECRET } = env;
  if (!FB_APP_ID || !FB_APP_SECRET) return sourceToken;

  try {
    const ltRes = await fetch(
      `https://graph.facebook.com/${GRAPH_VER}/oauth/access_token` +
      `?grant_type=fb_exchange_token&client_id=${FB_APP_ID}` +
      `&client_secret=${FB_APP_SECRET}&fb_exchange_token=${sourceToken}`
    );
    const ltData = await ltRes.json();

    // If KV long-lived token is stale, clear it and retry with the env base token
    if (ltData.error && kvLongLived && baseToken && baseToken !== kvLongLived) {
      console.warn('[Token] Cached long-lived token stale, retrying with env token');
      await env.KV.delete('fb_longlived_token');
      sourceToken = baseToken;
      const retryRes = await fetch(
        `https://graph.facebook.com/${GRAPH_VER}/oauth/access_token` +
        `?grant_type=fb_exchange_token&client_id=${FB_APP_ID}` +
        `&client_secret=${FB_APP_SECRET}&fb_exchange_token=${sourceToken}`
      );
      const retryData = await retryRes.json();
      if (retryData.access_token) {
        ltData.access_token = retryData.access_token;
        ltData.error = null;
      } else {
        console.warn('[Token] Env token exchange also failed:', retryData.error?.message);
        return sourceToken;
      }
    }

    const longLivedToken = ltData.access_token || sourceToken;
    if (ltData.access_token) await env.KV.put('fb_longlived_token', longLivedToken);

    const acctRes = await fetch(
      `https://graph.facebook.com/${GRAPH_VER}/me/accounts?access_token=${longLivedToken}`
    );
    const acctData = await acctRes.json();
    if (!acctData.data?.length) return longLivedToken;

    const page = acctData.data.find(p => /shekulli/i.test(p.name)) || acctData.data[0];
    await env.KV.put('fb_permanent_token', page.access_token);
    return page.access_token;
  } catch (e) {
    console.warn('Token exchange failed:', e.message);
    return sourceToken;
  }
}

const POST_FIELDS = 'id,message,full_picture,attachments{type,media,url},created_time,permalink_url';

/** One page of the Page's posts, newest first. `next` is the cursor for the following (older) page, or ''. */
export async function fetchPostsPage(token, { limit = 30, after = '' } = {}) {
  const params = new URLSearchParams({ fields: POST_FIELDS, limit: String(limit), access_token: token });
  if (after) params.set('after', after);
  const url = `https://graph.facebook.com/${GRAPH_VER}/${FB_PAGE_ID}/posts?${params}`;
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res  = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const data = await res.json();
      if (data.error) throw Object.assign(new Error(data.error.message), { code: data.error.code });
      const next = data.paging?.next ? (data.paging?.cursors?.after || '') : '';
      return { posts: data.data || [], next };
    } catch (e) {
      lastErr = e;
      if (e.code !== undefined) throw e; // API error — don't retry
    }
  }
  throw lastErr;
}

const TITLE_MAX = 140;

/** Headline from a long first line: cut at a word boundary, marked with "…". */
export function shortTitle(line) {
  if (line.length <= TITLE_MAX) return line;
  const cut = line.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(' ');
  return (space > 80 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/, '') + '…';
}

/** Graph API post → validated article, or null when it can't be published. */
export function fbPostToArticle(p) {
  // Accept posts that have a message OR at least an attachment (image/link/video).
  const hasMessage = !!(p.message || '').trim();
  const hasAttachment = (p.attachments?.data || []).length > 0 || !!p.full_picture;
  if (!hasMessage && !hasAttachment) return null;

  // A single malformed timestamp used to throw (toISOString on an invalid Date) and abort the whole run
  const published = new Date(p.created_time).getTime();
  if (!Number.isFinite(published)) return null;

  const rawText  = (p.message || '').trim();
  const cat      = guessCategory(rawText || (p.attachments?.data?.[0]?.type || ''));
  const fullText = clean(rawText || '');
  const lines    = fullText.split('\n').map(l => l.trim()).filter(Boolean);

  // Title: the first line of the post. A long first line becomes a shortened headline, but the
  // article text always keeps the whole post (that line used to be cut off at 140 characters).
  const firstLine = lines[0] || '';
  const firstLineIsTitle = firstLine.length > 0 && firstLine.length <= TITLE_MAX;
  let title = firstLineIsTitle ? firstLine : shortTitle(firstLine);
  if (!title && hasAttachment) {
    const att = p.attachments?.data?.[0];
    const attType = att?.type || (p.full_picture ? 'photo' : 'post');
    const datePart = new Date(published).toISOString().slice(0, 10);
    title = `${attType.charAt(0).toUpperCase() + attType.slice(1)} — ${datePart}`;
  }
  if (!title) return null;

  const body = firstLineIsTitle && lines.length > 1
    ? lines.slice(1).join('\n\n')   // first line is the headline, the rest is the article
    : lines.join('\n\n') || fullText; // everything, including a long first paragraph
  const standfirst = body.slice(0, 300);
  let hasVideo = false, videoUrl = '';
  for (const att of (p.attachments?.data || [])) {
    if (/video/i.test(att.type || '')) { hasVideo = true; videoUrl = att.url || ''; break; }
  }

  // M4: third-party data is normalised before it is stored; invalid posts are skipped
  const { article, errors } = normaliseArticle({
    id: `fb_${p.id}`, fb_post_id: String(p.id), category: cat, kicker: cat.toUpperCase(),
    title, standfirst, body, photo: p.full_picture || '', hasVideo, videoUrl,
    postUrl: p.permalink_url || '', author: 'Shekulli.info', published,
  }, { truncate: true });
  return errors.length ? null : article;
}

const MIRROR_STALE_PER_RUN = 10;

/**
 * Merge Facebook articles into the D1 archive.
 * New posts are added (photo mirrored to R2); existing ones are updated only when
 * Facebook now has more text and no editor has touched them. Deleted ids are skipped.
 * Also re-mirrors a few older posts whose photos still point at expiring fbcdn URLs.
 */
export async function ingestFacebookArticles(env, posts, { mirrorStale = MIRROR_STALE_PER_RUN } = {}) {
  const ids = posts.map(p => p.id);
  const [blocked, existing, stale] = await Promise.all([
    readDeletedIds(env, ids),
    getPostsByIds(env, ids),
    mirrorStale ? postsNeedingMirror(env, mirrorStale) : [],
  ]);
  const incoming = posts.filter(p => !blocked.has(p.id));

  // Slow network work (image mirroring) first
  const toMirror = new Set();
  for (const p of incoming) if (!existing.has(p.id) && p.photo) toMirror.add(p.photo);
  for (const p of stale) toMirror.add(p.photo);
  const mirrored = new Map();
  await Promise.all([...toMirror].map(async (src) => { mirrored.set(src, await mirrorImage(src, env)); }));
  const photoFor = (url) => mirrored.get(url) || url;

  const toSave = [], newArticles = [];
  let added = 0, updated = 0;
  for (const p of incoming) {
    const prev = existing.get(p.id);
    if (!prev) {
      const fresh = { ...p, photo: photoFor(p.photo) };
      toSave.push(fresh); newArticles.push(fresh); added++;
      continue;
    }
    const hadSeeMore = /see\s*more|shiko\s*më\s*shumë/i.test(`${prev.title} ${prev.standfirst} ${prev.body}`);
    const textGrew   = (p.body || '').length > (prev.body || '').length + 20;
    // Never overwrite an editor's changes with Facebook text
    if (!prev.editedAt && (textGrew || hadSeeMore)) {
      toSave.push({ ...prev, ...p, photo: photoFor(prev.photo || p.photo) });
      updated++;
    }
  }

  const saving = new Set(toSave.map(p => p.id));
  const photoFixes = new Map();
  for (const p of stale) {
    const m = mirrored.get(p.photo);
    if (m && m !== p.photo && !saving.has(p.id)) photoFixes.set(p.id, m);
  }

  await savePosts(env, toSave);
  await setPhotos(env, photoFixes);
  return { added, updated: updated + photoFixes.size, newArticles };
}

/**
 * HTTP entry point (manual trigger / automation). Bearer password is accepted here
 * (rate-limited by AUTH_LIMITER), as is an admin session cookie.
 */
export async function handleScrape(request, env) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'POST') return adminJson({ ok: false, message: 'Method not allowed' }, 405);

  const denied = await requireAdmin(request, env, { allowBearer: true });
  if (denied) return denied;

  const url = new URL(request.url);
  if (url.searchParams.get('reset') === 'token') {
    await clearTokenCache(env);
    return adminJson({ ok: true, message: 'Cached tokens cleared (both permanent and long-lived)' });
  }

  const result = await runScrape(env, { headerToken: request.headers.get('x-fb-token') || null });
  return adminJson(result, result.ok ? 200 : 500);
}

/** Resolve a working Page token, clearing cached tokens when Facebook rejects them. */
export async function withPageToken(env, headerToken, fn) {
  const token = await resolveToken(env, headerToken);
  if (!token) throw Object.assign(new Error('FB_PAGE_TOKEN not set'), { code: 'NO_TOKEN' });
  try {
    return await fn(token);
  } catch (e) {
    if (AUTH_ERROR_CODES.has(e.code)) {
      await clearTokenCache(env);
      console.error(`[Scrape] Auth error ${e.code} — cleared token cache for self-recovery`);
    }
    throw e;
  }
}

/**
 * One-time repair: posts whose first paragraph was longer than 140 characters lost the
 * rest of that paragraph (it was only used, cut, as the headline). Re-read exactly those
 * posts from Facebook and store the full text. Editor-changed posts are left alone.
 * Runs from the cron until it succeeds once, then never again.
 */
export const REPAIR_KEY = 'repair_cut_first_line_v1';
const REPAIR_PER_RUN = 8; // one Facebook request each: keeps a cron run inside the Free-plan subrequest limit

/**
 * One post by id. Graph API v26.0 removed the multi-post `?ids=` parameter, so posts
 * are read one at a time. Returns null for a post Facebook no longer shows (deleted/hidden);
 * throws on token errors so the caller can recover.
 */
export async function fetchPostById(token, id, fields = POST_FIELDS) {
  const params = new URLSearchParams({ fields, access_token: token });
  const res  = await fetch(`https://graph.facebook.com/${GRAPH_VER}/${encodeURIComponent(id)}?${params}`, { signal: AbortSignal.timeout(10000) });
  const data = await res.json();
  if (data.error) {
    if (AUTH_ERROR_CODES.has(data.error.code)) throw Object.assign(new Error(data.error.message), { code: data.error.code });
    return null;
  }
  return data;
}

export async function repairCutPosts(env, token) {
  const state = await getSetting(env, REPAIR_KEY);
  if (state?.done) return null;
  const processed = new Set(state?.processed || []);
  const { results } = await env.DB.prepare(`
    SELECT fb_post_id FROM posts
    WHERE id LIKE 'fb_%' AND fb_post_id IS NOT NULL AND edited_at IS NULL AND length(title) >= 135
    ORDER BY published DESC LIMIT 500`).all();
  const todo = results.map(r => r.fb_post_id).filter(id => /^[0-9_]+$/.test(id) && !processed.has(id));

  const fetched = [];
  for (const id of todo.slice(0, REPAIR_PER_RUN)) {
    const p = await fetchPostById(token, id);
    processed.add(id);
    if (p) fetched.push(p);
  }
  const articles = fetched.map(fbPostToArticle).filter(Boolean);
  const repaired = (state?.repaired || 0)
    + (articles.length ? (await ingestFacebookArticles(env, articles, { mirrorStale: 0 })).updated : 0);

  const record = { done: todo.length <= REPAIR_PER_RUN, repaired, processed: [...processed], at: Date.now() };
  await setSetting(env, REPAIR_KEY, record);
  console.log(`Repair of cut-off posts: ${record.processed.length} checked, ${repaired} repaired${record.done ? ' — done' : ''}`);
  return record;
}

/** The scrape itself. Called directly by the Worker cron — no password involved. */
export async function runScrape(env, { headerToken = null } = {}) {
  try {
    let token = null;
    const fbPosts = await withPageToken(env, headerToken, async (t) => {
      token = t;
      return (await fetchPostsPage(t)).posts;
    });

    try { await repairCutPosts(env, token); } catch (e) { console.error('Repair of cut-off posts failed (will retry):', e.message); }

    if (fbPosts.length === 0) return { ok: true, message: 'No posts from API' };

    const posts = fbPosts.map(fbPostToArticle).filter(Boolean);
    if (posts.length === 0) return { ok: true, message: 'No processable posts found' };

    const { added, updated, newArticles } = await ingestFacebookArticles(env, posts);
    if (!added && !updated) {
      return { ok: true, message: `No new posts (${posts.length} checked, all duplicates)` };
    }

    // Comment the shekulli.info article link on each newly-scraped Facebook post
    if (newArticles.length > 0 && token) {
      await Promise.allSettled(newArticles.map(article => {
        const params = new URLSearchParams({
          message: `Lexo artikullin e plotë 👉 https://shekulli.info/article?id=${encodeURIComponent(String(article.id))}`,
          access_token: token,
        });
        return fetch(`https://graph.facebook.com/${GRAPH_VER}/${article.fb_post_id}/comments`, {
          method: 'POST',
          body: params,
          signal: AbortSignal.timeout(10000),
        }).catch(() => {});
      }));
    }

    const total = await countPosts(env);
    const parts = [];
    if (added)   parts.push(`${added} new`);
    if (updated) parts.push(`${updated} updated`);
    return { ok: true, added, updated, message: `✅ ${parts.join(', ')} (${total} total)` };
  } catch (e) {
    if (e.code === 'NO_TOKEN') return { ok: false, message: e.message };
    console.error('Scrape error:', e);
    return { ok: false, message: 'Internal server error' };
  }
}
