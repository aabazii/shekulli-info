/**
 * Minimal Cloudflare D1 stand-in for unit tests, backed by a real in-memory SQLite
 * (node:sqlite) with the project's migrations applied — so SQL, FTS5 search,
 * triggers and upserts are exercised for real, not mocked.
 *
 * Implements the subset of the D1 API the Worker uses:
 *   prepare(sql).bind(...).first() / .all() / .run(),  batch([stmts]),  exec(sql)
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../../../migrations');

const plain = (row) => (row ? { ...row } : row);
const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);

class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...params) {
    const MAX = 100; // D1's limit on bound parameters per statement
    if (params.length > MAX) throw new Error(`D1 fake: too many SQL variables (${params.length} > ${MAX})`);
    return new Stmt(this.db, this.sql, params.map(norm));
  }
  _s() { return this.db.prepare(this.sql); }
  async first(col) {
    const row = plain(this._s().get(...this.params)) ?? null;
    return col ? (row ? row[col] : null) : row;
  }
  async all() {
    return { success: true, results: this._s().all(...this.params).map(plain), meta: {} };
  }
  async run() {
    const r = this._s().run(...this.params);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  _runSync() {
    if (/^\s*(select|with)\b/i.test(this.sql)) {
      return { success: true, results: this._s().all(...this.params).map(plain), meta: {} };
    }
    const r = this._s().run(...this.params);
    return { success: true, results: [], meta: { changes: Number(r.changes) } };
  }
}

export function makeD1({ migrate = true } = {}) {
  const db = new DatabaseSync(':memory:');
  if (migrate) {
    for (const f of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()) {
      db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
    }
  }
  const d1 = {
    _db: db,
    queries: 0,
    prepare(sql) { d1.queries++; return new Stmt(db, sql); },
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = stmts.map(s => s._runSync());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async exec(sql) { db.exec(sql); return { count: 1 }; },
  };
  return d1;
}

/** A valid stored post with sensible defaults. */
export function post(id, overrides = {}) {
  return {
    id,
    category: 'Lajme',
    kicker: 'LAJME',
    title: `Titulli ${id}`,
    standfirst: `Hyrja ${id}`,
    body: `Teksti i plotë i artikullit ${id}.`,
    photo: '',
    hasVideo: false,
    videoUrl: '',
    postUrl: '',
    author: 'Shekulli.info',
    published: 1_760_000_000_000,
    ...overrides,
  };
}

/** Synchronously insert posts (bypassing the app code) and reset the query counter. */
export function seed(d1, posts) {
  const st = d1._db.prepare(`INSERT INTO posts (id, fb_post_id, category, kicker, title, standfirst, body, photo,
    has_video, video_url, post_url, author, published, edited_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const p0 of posts) {
    const p = post(p0.id, p0);
    st.run(p.id, p.fb_post_id ?? null, p.category, p.kicker ?? '', p.title, p.standfirst ?? '', p.body ?? '',
      p.photo ?? '', p.hasVideo ? 1 : 0, p.videoUrl ?? '', p.postUrl ?? '', p.author ?? '',
      p.published, p.editedAt ?? null, Date.now());
  }
  d1.queries = 0;
  return d1;
}

/** Seeded D1 plus a KV whose migration marker is already set (so nothing is copied from KV). */
export function archiveEnv(posts = [], extra = {}) {
  const DB = seed(makeD1(), posts);
  DB._db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('kv_migrated', '{\"at\":1}', 1)").run();
  return { DB, ...extra };
}
