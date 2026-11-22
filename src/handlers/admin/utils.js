import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { mirrorImage } from '../../lib/r2.js';
import { updatePosts, readPosts } from '../../lib/posts.js';
import { backupPosts } from '../../lib/backup.js';

export const CLEAR_CONFIRM = 'DELETE-ALL';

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
    await updatePosts(env, posts => {
      fixed = 0; total = posts.length;
      return posts.map(p => {
        const t = cleanText(p.title), s = cleanText(p.standfirst), b = cleanText(p.body);
        if (t !== p.title || s !== p.standfirst) fixed++;
        return { ...p, title: t, standfirst: s, body: b };
      });
    });
    purgePostCaches(request, ctx);
    return adminJson({ ok: true, message: `Fixed ${fixed} of ${total} posts` });
  }

  if (action === 'fix-timestamps') {
    const { posts } = await updatePosts(env, posts =>
      posts.map(p => ({ ...p, published: p.published < 1e12 ? p.published * 1000 : p.published })));
    purgePostCaches(request, ctx);
    return adminJson({ ok: true, message: `Fixed timestamps on ${posts.length} posts` });
  }

  if (action === 'clear') {
    // M3: wiping everything needs an explicit confirmation and always takes a backup first
    if (params.get('confirm') !== CLEAR_CONFIRM) {
      return adminJson({ ok: false, message: `Refusing to clear: add &confirm=${CLEAR_CONFIRM}` }, 400);
    }
    const backup = await backupPosts(env, `pre-clear-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    await updatePosts(env, () => []);
    purgePostCaches(request, ctx);
    return adminJson({ ok: true, message: `All posts cleared. Backup: ${backup || '(nothing to back up)'}` });
  }

  if (action === 'fix-images') {
    const GRAPH_VER = 'v21.0';
    const token_fb  = await env.KV.get('fb_permanent_token') || await env.KV.get('fb_longlived_token') || env.FB_PAGE_TOKEN;

    const { posts } = await readPosts(env);
    const broken = posts.filter(p => !p.photo || p.photo.includes('vercel-storage.com') || p.photo.includes('blob.vercel'));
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
      const mirrored = await mirrorImage(freshUrl, `fix-${p.published}`, env);
      if (mirrored !== freshUrl) newPhotos.set(String(p.id), mirrored);
    }));

    const fixed = newPhotos.size;
    if (fixed) {
      await updatePosts(env, current => current.map(p =>
        newPhotos.has(String(p.id)) ? { ...p, photo: newPhotos.get(String(p.id)) } : p));
      purgePostCaches(request, ctx);
    }
    return adminJson({ ok: true, message: `Fixed ${fixed} of ${broken.length} broken images` });
  }

  return adminJson({ ok: false, message: 'Unknown action. Use ?action=fix-posts|fix-timestamps|clear|fix-images' }, 400);
}
