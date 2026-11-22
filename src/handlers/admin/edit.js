import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { readJson } from '../../lib/body.js';
import { normaliseArticle } from '../../lib/validate.js';
import { getPost, savePosts, readDeletedIds } from '../../lib/posts.js';

const MAX_BODY = 512 * 1024; // a full 100,000-character post (Albanian letters are 2 bytes) fits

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
    const id = String(input.id);
    const prev = await getPost(env, id);
    // M4: validate the merged result; unknown fields are dropped, URLs cleaned
    const { article, errors } = normaliseArticle({ ...(prev || {}), ...input, editedAt: Date.now() });
    if (errors.length) return adminJson({ ok: false, message: errors.join('; ') }, 400);
    if (!prev && (await readDeletedIds(env, [article.id])).size) {
      return adminJson({ ok: false, message: 'This id belongs to a deleted post; publish it as a new article instead' }, 409);
    }

    await savePosts(env, [article]);
    purgePostCaches(request, ctx, [article.id]);
    return adminJson({ ok: true, message: prev ? 'updated' : 'created', article });
  } catch (e) {
    console.error('Edit error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
