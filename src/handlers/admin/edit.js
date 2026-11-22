import { kvGet, kvSet } from '../../lib/kv.js';
import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { readJson } from '../../lib/body.js';
import { normaliseArticle } from '../../lib/validate.js';

const MAX_BODY = 256 * 1024;

export async function handleEdit(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'PUT') return adminJson({ ok: false, message: 'Method not allowed' }, 405);
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const { data, error, status } = await readJson(request, MAX_BODY);
  if (error) return adminJson({ ok: false, message: error }, status);
  const input = data?.article;
  if (!input || typeof input !== 'object' || input.id === undefined || input.id === null || input.id === '') {
    return adminJson({ ok: false, message: 'Missing article or id' }, 400);
  }

  try {
    const existing = await kvGet(env, 'posts') || [];
    const idx      = existing.findIndex(p => String(p.id) === String(input.id));

    // M4: validate the merged result; unknown fields are dropped, URLs cleaned
    const { article, errors } = normaliseArticle(idx >= 0 ? { ...existing[idx], ...input } : input);
    if (errors.length) return adminJson({ ok: false, message: errors.join('; ') }, 400);

    let posts;
    if (idx >= 0) {
      posts = [...existing];
      posts[idx] = article;
    } else {
      posts = [article, ...existing].sort((a, b) => b.published - a.published).slice(0, 500);
    }

    await kvSet(env, 'posts', posts);
    purgePostCaches(request, ctx, [article.id]);
    return adminJson({ ok: true, message: idx >= 0 ? 'updated' : 'created', article });
  } catch (e) {
    console.error('Edit error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
