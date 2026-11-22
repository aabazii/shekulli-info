import { POSTS_KEY } from './posts.js';

export const BACKUP_PREFIX = 'backups/';
/** Cron expression (wrangler.toml) that triggers the daily backup instead of the scrape. */
export const BACKUP_CRON = '17 3 * * *';
const KEEP_DAYS = 30;

/** Copy the raw `posts` value to R2 under backups/<name>.json. Returns the key (or null if empty). */
export async function backupPosts(env, name) {
  const raw = await env.KV.get(POSTS_KEY);
  if (raw == null) return null;
  const key = `${BACKUP_PREFIX}${name}.json`;
  await env.BUCKET.put(key, raw, { httpMetadata: { contentType: 'application/json' } });
  return key;
}

/** M3: daily snapshot backups/posts-YYYY-MM-DD.json, keeping 30 days. */
export async function dailyBackup(env, now = new Date()) {
  const key = await backupPosts(env, `posts-${now.toISOString().slice(0, 10)}`);
  const cutoff = now.getTime() - KEEP_DAYS * 86_400_000;
  let cursor;
  do {
    const page = await env.BUCKET.list({ prefix: BACKUP_PREFIX, cursor });
    const old = page.objects.filter(o => new Date(o.uploaded).getTime() < cutoff).map(o => o.key);
    if (old.length) await env.BUCKET.delete(old);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return key;
}
