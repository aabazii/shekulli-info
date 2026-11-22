import { savePosts, addDeletedIds, getSetting, setSetting } from './posts.js';
import { normaliseArticle } from './validate.js';

/**
 * One-time copy of the old KV `posts` blob and `deleted_ids` list into D1.
 *
 * - Runs automatically the first time a Worker instance touches the archive
 *   (and from the cron), so the site never serves an empty D1 after deploy.
 * - Never overwrites rows already in D1 (INSERT … ON CONFLICT DO NOTHING) and
 *   leaves the KV data in place, so rolling back to the KV version stays possible.
 * - Marked done in settings.kv_migrated.
 */
export const MIGRATION_KEY = 'kv_migrated';

export async function migrateFromKv(env) {
  const done = await getSetting(env, MIGRATION_KEY);
  if (done) return { migrated: false, ...done };

  const [rawPosts, rawDeleted] = await Promise.all([
    env.KV.get('posts', { type: 'json' }),
    env.KV.get('deleted_ids', { type: 'json' }),
  ]);

  const deleted = Array.isArray(rawDeleted) ? rawDeleted.map(String) : [];
  if (deleted.length) await addDeletedIds(env, deleted);

  const posts = (Array.isArray(rawPosts) ? rawPosts : [])
    .map(p => normaliseArticle(p, { truncate: true }))
    .filter(r => r.errors.length === 0)
    .map(r => r.article);
  await savePosts(env, posts, { onlyNew: true });

  const record = { at: Date.now(), posts: posts.length, deleted: deleted.length };
  await setSetting(env, MIGRATION_KEY, record);
  console.log('KV → D1 migration done:', JSON.stringify(record));
  return { migrated: true, ...record };
}

let ready = null;

/** Memoised per Worker instance: one settings read per isolate once migrated. */
export function ensureArchive(env) {
  if (!ready) {
    ready = migrateFromKv(env).catch((e) => {
      ready = null; // retry on the next request
      throw e;
    });
  }
  return ready;
}

/** Test hook. */
export function _resetArchiveMemo() { ready = null; }
