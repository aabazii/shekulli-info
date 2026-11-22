import { allPosts, pruneViews } from './posts.js';

export const BACKUP_PREFIX = 'backups/';
/** Cron expression (wrangler.toml) that triggers the daily backup instead of the scrape. */
export const BACKUP_CRON = '17 3 * * *';
const KEEP_DAYS = 30;
const PART_SIZE = 1000; // posts per backup file, so memory stays flat as the archive grows

/**
 * Export every post from D1 to R2 as backups/<name>/part-0001.json, part-0002.json, …
 * (each a JSON array of post objects). Returns the folder prefix, or null if empty.
 * D1 also keeps its own point-in-time history (Time Travel); this is an extra, portable copy.
 */
export async function backupPosts(env, name) {
  const folder = `${BACKUP_PREFIX}${name}/`;
  let part = [], n = 0, total = 0;
  const flush = async () => {
    if (!part.length) return;
    n++;
    const key = `${folder}part-${String(n).padStart(4, '0')}.json`;
    await env.BUCKET.put(key, JSON.stringify(part), { httpMetadata: { contentType: 'application/json' } });
    total += part.length;
    part = [];
  };
  for await (const p of allPosts(env)) {
    part.push(p);
    if (part.length >= PART_SIZE) await flush();
  }
  await flush();
  return total ? folder : null;
}

/** Daily snapshot backups/posts-YYYY-MM-DD/…, keeping 30 days; also prunes old view counts. */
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
  await pruneViews(env, 90, now.getTime());
  return key;
}
