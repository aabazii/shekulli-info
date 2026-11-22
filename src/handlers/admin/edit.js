import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { readJson } from '../../lib/body.js';
import { normaliseArticle } from '../../lib/validate.js';
import { updatePosts, MAX_POSTS } from '../../lib/posts.js';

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
    let result = null;
    await updatePosts(env, existing => {
      const idx = existing.findIndex(p => String(p.id) === String(input.id));
      // M4: validate the merged result; unknown fields are dropped, URLs cleaned
      const { article, errors } = normaliseArticle({ ...(idx >= 0 ? existing[idx] : {}), ...input, editedAt: Date.now() });
      result = { article, errors, created: idx < 0 };
      if (errors.length) return null;
      if (idx >= 0) {
        existing[idx] = article;
        return existing;
      }
      return [article, ...existing].sort((a, b) => b.published - a.published).slice(0, MAX_POSTS);
    });
    if (result.errors.length) return adminJson({ ok: false, message: result.errors.join('; ') }, 400);

    purgePostCaches(request, ctx, [result.article.id]);
    return adminJson({ ok: true, message: result.created ? 'created' : 'updated', article: result.article });
  } catch (e) {
    console.error('Edit error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
