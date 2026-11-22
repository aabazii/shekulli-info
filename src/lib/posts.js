/**
 * Article archive in D1 (binding `DB`). Every read and write of posts goes through here.
 *
 * Replaces the old single KV `posts` blob: no 500-post cap, no 30-day cutoff, and each
 * write touches only the rows it changes, so concurrent writers (cron scrape, editors)
 * no longer overwrite each other's work.
 *
 * D1 allows at most 100 bound parameters per statement, so multi-row work is done as
 * one statement per row inside env.DB.batch() (a single transaction), in chunks.
 */

const COLUMNS = [
  'id', 'fb_post_id', 'category', 'kicker', 'title', 'standfirst', 'body', 'photo',
  'has_video', 'video_url', 'post_url', 'author', 'published', 'edited_at', 'updated_at',
];
// Everything a list/card needs; leaves out the (large) body
export const SUMMARY_COLS = 'id, fb_post_id, category, kicker, title, standfirst, photo, has_video, video_url, post_url, author, published, edited_at';
const FULL_COLS = `${SUMMARY_COLS}, body`;

const BATCH_SIZE = 50;
const IN_CHUNK = 90;
export const DAY_MS = 86_400_000;

const placeholders = (n) => Array(n).fill('?').join(', ');

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** D1 row → the article object the rest of the app (and the frontend) uses. */
export function rowToPost(r) {
  if (!r) return null;
  const p = {
    id:         r.id,
    category:   r.category,
    kicker:     r.kicker,
    title:      r.title,
    standfirst: r.standfirst,
    photo:      r.photo,
    hasVideo:   !!r.has_video,
    videoUrl:   r.video_url,
    postUrl:    r.post_url,
    author:     r.author,
    published:  Number(r.published),
  };
  if (r.body !== undefined) p.body = r.body;
  if (r.fb_post_id) p.fb_post_id = r.fb_post_id;
  if (r.edited_at) p.editedAt = Number(r.edited_at);
  if (r.views !== undefined) p.views = Number(r.views);
  return p;
}

function rowValues(p, now) {
  return [
    p.id, p.fb_post_id || null, p.category, p.kicker || '', p.title, p.standfirst || '',
    p.body || '', p.photo || '', p.hasVideo ? 1 : 0, p.videoUrl || '', p.postUrl || '',
    p.author || '', Math.round(p.published), p.editedAt || null, now,
  ];
}

// Insert or update one post — unless an editor deleted that id (checked inside the same statement)
const UPSERT_SQL = `
INSERT INTO posts (${COLUMNS.join(', ')})
SELECT ${placeholders(COLUMNS.length)}
WHERE NOT EXISTS (SELECT 1 FROM deleted_ids WHERE id = ?)
ON CONFLICT (id) DO UPDATE SET
  ${COLUMNS.filter(c => c !== 'id').map(c => `${c} = excluded.${c}`).join(',\n  ')}`;

// Migration/backfill: add only, never overwrite an existing row
const INSERT_NEW_SQL = `
INSERT INTO posts (${COLUMNS.join(', ')})
SELECT ${placeholders(COLUMNS.length)}
WHERE NOT EXISTS (SELECT 1 FROM deleted_ids WHERE id = ?)
ON CONFLICT (id) DO NOTHING`;

/** Insert/update posts (already validated). Returns how many statements were sent. */
export async function savePosts(env, posts, { onlyNew = false, now = Date.now() } = {}) {
  if (!posts.length) return 0;
  const sql = onlyNew ? INSERT_NEW_SQL : UPSERT_SQL;
  const stmt = env.DB.prepare(sql);
  for (const group of chunks(posts, BATCH_SIZE)) {
    await env.DB.batch(group.map(p => stmt.bind(...rowValues(p, now), p.id)));
  }
  return posts.length;
}

export async function getPost(env, id) {
  const row = await env.DB.prepare(`SELECT ${FULL_COLS} FROM posts WHERE id = ?`).bind(String(id)).first();
  return rowToPost(row);
}

/** Map id → post (with body) for the given ids. */
export async function getPostsByIds(env, ids) {
  const out = new Map();
  const unique = [...new Set(ids.map(String))];
  for (const group of chunks(unique, IN_CHUNK)) {
    const { results } = await env.DB
      .prepare(`SELECT ${FULL_COLS} FROM posts WHERE id IN (${placeholders(group.length)})`)
      .bind(...group).all();
    for (const r of results) out.set(r.id, rowToPost(r));
  }
  return out;
}

/** Newest first. `full` includes the body (the public article list keeps it for the article page cache). */
export async function listPosts(env, { category = '', limit = 20, offset = 0, full = true } = {}) {
  const cols = full ? FULL_COLS : SUMMARY_COLS;
  const where = category ? 'WHERE category = ?' : '';
  const binds = category ? [category, limit, offset] : [limit, offset];
  const { results } = await env.DB
    .prepare(`SELECT ${cols} FROM posts ${where} ORDER BY published DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...binds).all();
  return results.map(rowToPost);
}

export async function countPosts(env, { category = '' } = {}) {
  const row = category
    ? await env.DB.prepare('SELECT COUNT(*) AS n FROM posts WHERE category = ?').bind(category).first()
    : await env.DB.prepare('SELECT COUNT(*) AS n FROM posts').first();
  return Number(row?.n || 0);
}

/** Ids and dates only — for sitemaps. */
export async function listPostDates(env, { since = 0, limit = 50_000 } = {}) {
  const { results } = await env.DB
    .prepare('SELECT id, title, published, edited_at FROM posts WHERE published >= ? ORDER BY published DESC LIMIT ?')
    .bind(since, limit).all();
  return results.map(r => ({ id: r.id, title: r.title, published: Number(r.published), editedAt: r.edited_at ? Number(r.edited_at) : 0 }));
}

/** Walk the whole archive page by page (maintenance jobs). */
export async function* allPosts(env, pageSize = 200) {
  let after = '';
  for (;;) {
    const { results } = await env.DB
      .prepare(`SELECT ${FULL_COLS} FROM posts WHERE id > ? ORDER BY id LIMIT ?`)
      .bind(after, pageSize).all();
    if (!results.length) return;
    for (const r of results) yield rowToPost(r);
    after = results[results.length - 1].id;
  }
}

const NEEDS_MIRROR_SQL = `(photo LIKE '%fbcdn.net%' OR photo LIKE '%vercel-storage.com%' OR photo LIKE '%blob.vercel%')`;

/** Posts whose photo still points at an expiring/dead third-party URL. */
export async function postsNeedingMirror(env, limit = 25) {
  const { results } = await env.DB
    .prepare(`SELECT ${FULL_COLS} FROM posts WHERE ${NEEDS_MIRROR_SQL} ORDER BY published DESC LIMIT ?`)
    .bind(limit).all();
  return results.map(rowToPost);
}

/** Posts with no photo or a dead Vercel Blob photo (admin "fix images"). */
export async function postsWithBrokenPhotos(env, limit = 100) {
  const { results } = await env.DB
    .prepare(`SELECT ${FULL_COLS} FROM posts WHERE photo = '' OR photo LIKE '%vercel-storage.com%' OR photo LIKE '%blob.vercel%' ORDER BY published DESC LIMIT ?`)
    .bind(limit).all();
  return results.map(rowToPost);
}

export async function setPhotos(env, photosById) {
  const entries = [...photosById.entries()];
  if (!entries.length) return;
  const stmt = env.DB.prepare('UPDATE posts SET photo = ?, updated_at = ? WHERE id = ?');
  const now = Date.now();
  for (const group of chunks(entries, BATCH_SIZE)) {
    await env.DB.batch(group.map(([id, photo]) => stmt.bind(photo, now, id)));
  }
}

/** Delete a post and remember the id so no scrape re-adds it. */
export async function deletePost(env, id) {
  const now = Date.now();
  const res = await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO deleted_ids (id, deleted_at) VALUES (?, ?)').bind(String(id), now),
    env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(String(id)),
    env.DB.prepare('DELETE FROM views WHERE post_id = ?').bind(String(id)),
  ]);
  return (res[1]?.meta?.changes || 0) > 0;
}

/** Subset of `ids` that an editor deleted. */
export async function readDeletedIds(env, ids) {
  const out = new Set();
  const unique = [...new Set(ids.map(String))];
  for (const group of chunks(unique, IN_CHUNK)) {
    const { results } = await env.DB
      .prepare(`SELECT id FROM deleted_ids WHERE id IN (${placeholders(group.length)})`)
      .bind(...group).all();
    for (const r of results) out.add(r.id);
  }
  return out;
}

export async function addDeletedIds(env, ids, now = Date.now()) {
  const stmt = env.DB.prepare('INSERT OR IGNORE INTO deleted_ids (id, deleted_at) VALUES (?, ?)');
  for (const group of chunks([...new Set(ids.map(String))], BATCH_SIZE)) {
    await env.DB.batch(group.map(id => stmt.bind(id, now)));
  }
}

/** Remove every post (admin "clear"). Deleted-id blocklist and settings are kept. */
export async function clearPosts(env) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM posts'),
    env.DB.prepare('DELETE FROM views'),
  ]);
}

/* ── Search ───────────────────────────────────────────────────────────────── */

/**
 * Turns user input into a safe FTS5 query: words only (letters/digits), each as a
 * quoted prefix term, all required. Returns '' when nothing searchable is left.
 */
export function ftsQuery(input) {
  const words = String(input || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return words.filter(w => w.length >= 2).slice(0, 8).map(w => `"${w}"*`).join(' ');
}

export async function searchPosts(env, q, { limit = 20, offset = 0 } = {}) {
  const match = ftsQuery(q);
  if (!match) return [];
  const cols = SUMMARY_COLS.split(', ').map(c => `p.${c}`).join(', ');
  const { results } = await env.DB.prepare(`
    SELECT ${cols}
    FROM posts_fts JOIN posts p ON p.rowid = posts_fts.rowid
    WHERE posts_fts MATCH ?
    ORDER BY bm25(posts_fts, 10.0, 4.0, 1.0), p.published DESC
    LIMIT ? OFFSET ?`).bind(match, limit, offset).all();
  return results.map(rowToPost);
}

/* ── Related ──────────────────────────────────────────────────────────────── */

/** Same category, closest in time to the given post (so archive pages get archive neighbours). */
export async function relatedPosts(env, post, limit = 4) {
  const { results } = await env.DB.prepare(`
    SELECT ${SUMMARY_COLS} FROM posts
    WHERE category = ? AND id != ?
    ORDER BY ABS(published - ?) ASC
    LIMIT ?`).bind(post.category, post.id, post.published, limit).all();
  return results.map(rowToPost);
}

/* ── Views ────────────────────────────────────────────────────────────────── */

export const dayOf = (ms) => Math.floor(ms / DAY_MS);

/** +1 view for today, only for posts that exist. */
export async function recordView(env, id, now = Date.now()) {
  await env.DB.prepare(`
    INSERT INTO views (post_id, day, count)
    SELECT ?, ?, 1 WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?)
    ON CONFLICT (post_id, day) DO UPDATE SET count = count + 1`)
    .bind(String(id), dayOf(now), String(id)).run();
}

/** Most-viewed posts over the last `days` days. */
export async function mostRead(env, { days = 7, limit = 5, category = '', now = Date.now() } = {}) {
  const cols = SUMMARY_COLS.split(', ').map(c => `p.${c}`).join(', ');
  const since = dayOf(now) - days + 1;
  const where = category ? 'AND p.category = ?' : '';
  const binds = category ? [since, category, limit] : [since, limit];
  const { results } = await env.DB.prepare(`
    SELECT ${cols}, SUM(v.count) AS views
    FROM views v JOIN posts p ON p.id = v.post_id
    WHERE v.day >= ? ${where}
    GROUP BY v.post_id
    ORDER BY views DESC, p.published DESC
    LIMIT ?`).bind(...binds).all();
  return results.map(rowToPost);
}

/** id → total views over the last `days` days (admin list). */
export async function viewTotals(env, { days = 30, limit = 2000, now = Date.now() } = {}) {
  const { results } = await env.DB.prepare(`
    SELECT post_id, SUM(count) AS total FROM views WHERE day >= ?
    GROUP BY post_id ORDER BY total DESC LIMIT ?`).bind(dayOf(now) - days + 1, limit).all();
  return Object.fromEntries(results.map(r => [r.post_id, Number(r.total)]));
}

/** Drop view rows older than `keepDays` (run daily). */
export async function pruneViews(env, keepDays = 90, now = Date.now()) {
  await env.DB.prepare('DELETE FROM views WHERE day < ?').bind(dayOf(now) - keepDays).run();
}

/* ── Settings ─────────────────────────────────────────────────────────────── */

export async function getSetting(env, key) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return null; }
}

export async function setSetting(env, key, value) {
  await env.DB.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(key, JSON.stringify(value), Date.now()).run();
}

export async function deleteSetting(env, key) {
  await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
}
