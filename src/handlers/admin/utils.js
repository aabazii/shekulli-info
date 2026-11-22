import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { mirrorImage } from '../../lib/r2.js';
import { allPosts, savePosts, clearPosts, countPosts, postsWithBrokenPhotos, setPhotos, getSetting, setSetting } from '../../lib/posts.js';
import { MIGRATION_KEY, migrateFromKv } from '../../lib/migrate.js';
import { fetchPostsPage, fbPostToArticle, ingestFacebookArticles, withPageToken } from '../scrape.js';
import { backupPosts } from '../../lib/backup.js';
import { GRAPH_VER } from '../../lib/facebook.js';

export const CLEAR_CONFIRM = 'DELETE-ALL';
export const BACKFILL_KEY = 'fb_backfill';
const BACKFILL_PAGES_PER_CALL = 1;  // 25 posts + their images per call: inside the Free-plan 50-subrequest limit
const BACKFILL_PAGE_SIZE = 25;

const JUNK = 'See more|Shiko më shumë|Comment|Like|Share|Koment|Pëlqej|Shpërnda';

function cleanText(str) {
  return (str || '')
    .replace(new RegExp(`[…\\.]{1,}\\s*(${JUNK})\\s*$`, 'gi'), '…')
    .replace(new RegExp(`\\s*(${JUNK})\\s*$`, 'gi'), '')
    .replace(new RegExp(`\\.{2,}\\s*(${JUNK})[^a-zA-ZëäöüÄÖÜ]*`, 'gi'), '')
    .replace(new RegExp(`\\s*(${JUNK})\\s*`, 'gi'), ' ')
    .replace(/[…\.]{2,}\s*$/, '…')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export async function handleUtils(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const params = new URL(request.url).searchParams;
  const action = params.get('action');

  if (action === 'fix-posts') {
    let fixed = 0, total = 0;
    const changed = [];
    for await (const p of allPosts(env)) {
      total++;
      const t = cleanText(p.title), sf = cleanText(p.standfirst), b = cleanText(p.body);
      if (t !== p.title || sf !== p.standfirst || b !== p.body) {
        if (t !== p.title || sf !== p.standfirst) fixed++;
        changed.push({ ...p, title: t || p.title, standfirst: sf, body: b });
      }
    }
    await savePosts(env, changed);
    purgePostCaches(request, ctx);
    return adminJson({ ok: true, message: `Fixed ${fixed} of ${total} posts` });
  }

  if (action === 'fix-timestamps') {
    const changed = [];
    for await (const p of allPosts(env)) {
      if (p.published < 1e12) changed.push({ ...p, published: p.published * 1000 });
    }
    await savePosts(env, changed);
    purgePostCaches(request, ctx);
    return adminJson({ ok: true, message: `Fixed timestamps on ${changed.length} posts` });
  }

  if (action === 'clear') {
    // M3: wiping everything needs an explicit confirmation and always takes a backup first
    if (params.get('confirm') !== CLEAR_CONFIRM) {
      return adminJson({ ok: false, message: `Refusing to clear: add &confirm=${CLEAR_CONFIRM}` }, 400);
    }
    const backup = await backupPosts(env, `pre-clear-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    await clearPosts(env);
    purgePostCaches(request, ctx);
    return adminJson({ ok: true, message: `All posts cleared. Backup: ${backup || '(nothing to back up)'}` });
  }

  if (action === 'archive-status') {
    const [total, migration, backfill] = await Promise.all([
      countPosts(env), getSetting(env, MIGRATION_KEY), getSetting(env, BACKFILL_KEY),
    ]);
    return adminJson({ ok: true, total, migration, backfill });
  }

  if (action === 'migrate-kv') {
    const result = await migrateFromKv(env);
    purgePostCaches(request, ctx);
    return adminJson({ ok: true, ...result });
  }

  if (action === 'backfill') {
    // Pull older posts from the Facebook Page into the archive, a few pages per call.
    // Resumes from the saved cursor; `restart=1` starts again from the newest post.
    const state = params.get('restart') === '1' ? null : await getSetting(env, BACKFILL_KEY);
    if (state?.done) return adminJson({ ok: true, done: true, message: 'Archive import already complete', ...state });
    let after = state?.after || '';
    let added = 0, updated = 0, pages = 0, done = false;
    try {
      await withPageToken(env, null, async (token) => {
        for (; pages < BACKFILL_PAGES_PER_CALL; pages++) {
          const { posts: fbPosts, next } = await fetchPostsPage(token, { limit: BACKFILL_PAGE_SIZE, after });
          const articles = fbPosts.map(fbPostToArticle).filter(Boolean);
          // No re-mirroring of other posts here: keep each call inside the subrequest budget
          const r = await ingestFacebookArticles(env, articles, { mirrorStale: 0 });
          added += r.added; updated += r.updated;
          if (!next) { done = true; pages++; break; }
          after = next;
        }
      });
    } catch (e) {
      if (e.code === 'NO_TOKEN') return adminJson({ ok: false, message: e.message }, 500);
      console.error('Backfill error:', e);
      return adminJson({ ok: false, message: 'Facebook request failed — try again later' }, 502);
    }
    const record = {
      after: done ? '' : after, done, at: Date.now(),
      added: (state?.added || 0) + added, pages: (state?.pages || 0) + pages,
    };
    await setSetting(env, BACKFILL_KEY, record);
    purgePostCaches(request, ctx);
    const total = await countPosts(env);
    return adminJson({ ok: true, done, added, updated, total, message: `${added} older posts added (${total} in archive)${done ? ' — reached the oldest post' : ''}` });
  }

  if (action === 'fix-images') {
    const token_fb  = await env.KV.get('fb_permanent_token') || await env.KV.get('fb_longlived_token') || env.FB_PAGE_TOKEN;

    const broken = await postsWithBrokenPhotos(env, 60);
    if (broken.length === 0) return adminJson({ ok: true, message: 'No broken images found' });

    const fbIds = broken.filter(p => p.fb_post_id).map(p => p.fb_post_id);
    const freshPhotos = {};

    if (token_fb && fbIds.length > 0) {
      for (let i = 0; i < fbIds.length; i += 20) {
        const batch = fbIds.slice(i, i + 20).join(',');
        try {
          const r = await fetch(
            `https://graph.facebook.com/${GRAPH_VER}?ids=${batch}&fields=full_picture&access_token=${token_fb}`,
            { signal: AbortSignal.timeout(10000) }
          );
          const data = await r.json();
          for (const [id, val] of Object.entries(data)) {
            if (val.full_picture) freshPhotos[id] = val.full_picture;
          }
        } catch { /* continue */ }
      }
    }

    // Slow network work first, then one short versioned write
    const newPhotos = new Map();
    await Promise.all(broken.map(async p => {
      const freshUrl = (p.fb_post_id && freshPhotos[p.fb_post_id]) || p.photo;
      if (!freshUrl || freshUrl.includes('vercel-storage.com') || freshUrl.includes('blob.vercel')) return;
      const mirrored = await mirrorImage(freshUrl, env);
      if (mirrored !== freshUrl) newPhotos.set(String(p.id), mirrored);
    }));

    const fixed = newPhotos.size;
    if (fixed) {
      await setPhotos(env, newPhotos);
      purgePostCaches(request, ctx, [...newPhotos.keys()]);
    }
    return adminJson({ ok: true, message: `Fixed ${fixed} of ${broken.length} broken images` });
  }

  return adminJson({ ok: false, message: 'Unknown action. Use ?action=fix-posts|fix-timestamps|clear|fix-images|archive-status|migrate-kv|backfill' }, 400);
}
