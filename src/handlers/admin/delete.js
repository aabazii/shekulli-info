import { adminJson, cors, requireAdmin } from '../../lib/response.js';
import { purgePostCaches } from '../../lib/cache.js';
import { updatePosts, addDeletedId } from '../../lib/posts.js';

export async function handleDelete(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();
  if (request.method !== 'DELETE') return adminJson({ ok: false, message: 'Method not allowed' }, 405);
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const id = new URL(request.url).searchParams.get('id');
  if (!id) return adminJson({ ok: false, message: 'Missing ?id=' }, 400);

  try {
    // Block it first, so a scrape running right now can't bring it back
    await addDeletedId(env, id);
    const { posts } = await updatePosts(env, posts => {
      const filtered = posts.filter(p => String(p.id) !== String(id));
      return filtered.length === posts.length ? null : filtered;
    });
    purgePostCaches(request, ctx, [id]);
    return adminJson({ ok: true, message: `Deleted post ${id}. ${posts.filter(p => String(p.id) !== String(id)).length} posts remaining.` });
  } catch (e) {
    console.error('Delete error:', e);
    return adminJson({ ok: false, message: 'Internal server error' }, 500);
  }
}
