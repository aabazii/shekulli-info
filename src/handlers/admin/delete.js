import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { deletePost, countPosts } from '../../lib/posts.js';
import { isValidId } from '../../lib/categories.js';

export async function handleDelete(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'DELETE') return adminJson({ ok: false, message: 'Method not allowed' }, 405);
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const id = new URL(request.url).searchParams.get('id');
  if (!id || !isValidId(id)) return adminJson({ ok: false, message: 'Missing or invalid ?id=' }, 400);

  try {
    // One transaction: remember the id (so no scrape re-adds it), drop the row and its view counts
    const existed = await deletePost(env, id);
    purgePostCaches(request, ctx, [id]);
    const remaining = await countPosts(env);
    return adminJson({ ok: true, message: `${existed ? 'Deleted' : 'Blocked'} post ${id}. ${remaining} posts remaining.` });
  } catch (e) {
    console.error('Delete error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
