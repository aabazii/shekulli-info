import { kvGet, kvSet } from '../../lib/kv.js';
import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { guessCategory } from '../../lib/category.js';
import { readJson } from '../../lib/body.js';
import { normaliseArticle } from '../../lib/validate.js';

const MAX_BODY  = 5 * 1024 * 1024;
const MAX_POSTS = 500;

function clean(text) {
  return (text || '')
    .replace(/\s*(\.{3}|…)\s*(see\s*more|shiko\s*më\s*shumë)\s*/gi, '')
    .replace(/\s*(see\s*more|shiko\s*më\s*shumë)\s*/gi, '')
    .trim();
}

export async function handleImport(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'POST') return adminJson({ ok: false, message: 'Method not allowed' }, 405);
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const { data, error, status } = await readJson(request, MAX_BODY);
  if (error) return adminJson({ ok: false, message: error }, status);
  const posts = data?.posts;
  if (!Array.isArray(posts)) return adminJson({ ok: false, message: 'posts must be an array' }, 400);
  if (posts.length > MAX_POSTS) return adminJson({ ok: false, message: `At most ${MAX_POSTS} posts per import` }, 400);

  // M4: map the legacy import shape, then validate every post; reject the batch on any error
  const validated = [];
  for (let i = 0; i < posts.length; i++) {
    const p = posts[i];
    if (!p || typeof p !== 'object') return adminJson({ ok: false, message: `posts[${i}]: must be an object` }, 400);
    const text = typeof (p.text || p.title) === 'string' ? (p.text || p.title) : '';
    const cat  = p.category || guessCategory(text);
    const { article, errors } = normaliseArticle({
      id:         p.id,
      fb_post_id: String(p.id),
      category:   cat,
      kicker:     String(cat).toUpperCase(),
      title:      clean(p.title || text.slice(0, 140)),
      standfirst: clean(p.standfirst || String(p.body || text).slice(0, 300)),
      body:       clean(p.body || text),
      photo:      p.photo || p.image || '',
      hasVideo:   p.hasVideo === true,
      postUrl:    p.postUrl || '',
      author:     p.author || 'Shekulli.info',
      published:  p.published || Date.now(),
    });
    if (errors.length) return adminJson({ ok: false, message: `posts[${i}]: ${errors.join('; ')}` }, 400);
    validated.push(article);
  }

  try {
    const existing  = await kvGet(env, 'posts') || [];
    const blocklist = new Set(await kvGet(env, 'deleted_ids') || []);
    const existingMap = new Map(existing.map(p => [String(p.id), p]));

    const quality = validated.filter(p => {
      const bodyLen  = (p.body || '').length;
      const hasMedia = !!(p.photo || p.hasVideo);
      return (hasMedia && bodyLen >= 60) || bodyLen >= 200;
    });

    let addedCount = 0, updatedCount = 0;
    const toAdd = [];

    for (const p of quality) {
      if (blocklist.has(p.id)) continue;
      const prev = existingMap.get(p.id);
      if (!prev) { toAdd.push(p); addedCount++; }
      else {
        const hadSeeMore = /see\s*more|shiko\s*më\s*shumë/i.test(prev.title + ' ' + prev.standfirst);
        if ((p.body || '').length > (prev.body || '').length + 20 || hadSeeMore) {
          existingMap.set(p.id, { ...prev, ...p });
          updatedCount++;
        }
      }
    }

    if (addedCount === 0 && updatedCount === 0) {
      return adminJson({ ok: true, message: 'No new posts (all duplicates)' });
    }

    const merged = [...toAdd, ...Array.from(existingMap.values())]
      .sort((a, b) => b.published - a.published)
      .slice(0, 500);

    await kvSet(env, 'posts', merged);
    purgePostCaches(request, ctx);

    const parts = [
      addedCount   > 0 ? `${addedCount} new` : '',
      updatedCount > 0 ? `${updatedCount} updated` : '',
    ].filter(Boolean).join(', ');
    return adminJson({ ok: true, message: `✅ ${parts} (${merged.length} total)` });
  } catch (e) {
    console.error('Import error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
