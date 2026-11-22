/**
 * M3: every write to the `posts` blob goes through updatePosts().
 *
 * The blob carries a version number in its KV metadata. updatePosts() reads
 * posts + version, applies the mutation, re-reads the version just before
 * writing and retries (up to 3 times) if another writer got in first.
 *
 * Limits: KV is eventually consistent across data centres (reads can be up to
 * ~60 s stale), so this catches concurrent writers in the same location but
 * cannot fully serialise writers in different ones. Moving posts to D1 or a
 * Durable Object is the complete fix (see README → Data).
 */
export const POSTS_KEY   = 'posts';
export const DELETED_KEY = 'deleted_ids';
export const MAX_POSTS   = 500;
const MAX_DELETED = 5000;

export async function readPosts(env) {
  const { value, metadata } = await env.KV.getWithMetadata(POSTS_KEY, { type: 'json' });
  return { posts: Array.isArray(value) ? value : [], version: Number(metadata?.v) || 0 };
}

export class WriteConflict extends Error {}

/**
 * @param {(posts: object[]) => object[]|null|Promise<object[]|null>} mutate
 *        returns the new list, or null/undefined for "no change"
 * @returns {Promise<{ changed: boolean, posts: object[], version: number }>}
 */
export async function updatePosts(env, mutate, { retries = 3 } = {}) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const { posts, version } = await readPosts(env);
    const next = await mutate(posts.map(p => ({ ...p })));
    if (!next) return { changed: false, posts, version };

    const { version: latest } = await readPosts(env);
    if (latest !== version) continue; // someone else wrote meanwhile — redo on fresh data

    const v = version + 1;
    await env.KV.put(POSTS_KEY, JSON.stringify(next), { metadata: { v, at: Date.now() } });
    return { changed: true, posts: next, version: v };
  }
  throw new WriteConflict('posts changed concurrently; gave up after retries');
}

export async function readDeletedIds(env) {
  const ids = await env.KV.get(DELETED_KEY, { type: 'json' });
  return new Set(Array.isArray(ids) ? ids.map(String) : []);
}

export async function addDeletedId(env, id) {
  const ids = await env.KV.get(DELETED_KEY, { type: 'json' }) || [];
  if (ids.map(String).includes(String(id))) return;
  ids.push(String(id));
  await env.KV.put(DELETED_KEY, JSON.stringify(ids.slice(-MAX_DELETED)));
}

/** Newest first, capped, and never re-adding posts an editor deleted. */
export function finalise(posts, blocklist = new Set()) {
  return posts
    .filter(p => !blocklist.has(String(p.id)))
    .sort((a, b) => (b.published || 0) - (a.published || 0))
    .slice(0, MAX_POSTS);
}
