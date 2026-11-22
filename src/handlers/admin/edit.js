import { kvGet, kvSet } from '../../lib/kv.js';
import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';

export async function handleEdit(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'PUT') return adminJson({ ok: false, message: 'Method not allowed' }, 405);
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  try {
    const { article } = await request.json();
    if (!article || !article.id) return adminJson({ ok: false, message: 'Missing article or id' }, 400);

    const existing = await kvGet(env, 'posts') || [];
    const idx      = existing.findIndex(p => String(p.id) === String(article.id));

    let posts;
    if (idx >= 0) {
      posts = [...existing];
      posts[idx] = { ...existing[idx], ...article };
    } else {
      posts = [article, ...existing].sort((a, b) => b.published - a.published).slice(0, 500);
    }

    await kvSet(env, 'posts', posts);
    purgePostCaches(request, ctx, [article.id]);
    return adminJson({ ok: true, message: idx >= 0 ? 'updated' : 'created' });
  } catch (e) {
    console.error('Edit error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
