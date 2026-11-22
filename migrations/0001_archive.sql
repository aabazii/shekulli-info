-- Permanent article archive (replaces the single KV `posts` blob).
-- Apply with: npx wrangler d1 migrations apply DB --remote

CREATE TABLE IF NOT EXISTS posts (
  id          TEXT PRIMARY KEY,
  fb_post_id  TEXT,
  category    TEXT    NOT NULL,
  kicker      TEXT    NOT NULL DEFAULT '',
  title       TEXT    NOT NULL,
  standfirst  TEXT    NOT NULL DEFAULT '',
  body        TEXT    NOT NULL DEFAULT '',
  photo       TEXT    NOT NULL DEFAULT '',
  has_video   INTEGER NOT NULL DEFAULT 0,
  video_url   TEXT    NOT NULL DEFAULT '',
  post_url    TEXT    NOT NULL DEFAULT '',
  author      TEXT    NOT NULL DEFAULT '',
  published   INTEGER NOT NULL,          -- ms since epoch
  edited_at   INTEGER,                   -- set when an editor saved it; scrapers then leave the text alone
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_published     ON posts (published DESC);
CREATE INDEX IF NOT EXISTS posts_cat_published ON posts (category, published DESC);

-- Posts an editor deleted; scrapers never bring them back.
CREATE TABLE IF NOT EXISTS deleted_ids (
  id         TEXT PRIMARY KEY,
  deleted_at INTEGER NOT NULL
);

-- Page views per post per UTC day (no cookies, no IPs stored).
CREATE TABLE IF NOT EXISTS views (
  post_id TEXT    NOT NULL,
  day     INTEGER NOT NULL,              -- floor(ms / 86400000)
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, day)
);
CREATE INDEX IF NOT EXISTS views_day ON views (day);

-- Small key/value settings (breaking-news banner, migration markers).
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT    NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Full-text search over the archive. remove_diacritics lets "kosove" match "Kosovë".
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
  title, standfirst, body,
  content = 'posts', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS posts_fts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts (rowid, title, standfirst, body)
  VALUES (new.rowid, new.title, new.standfirst, new.body);
END;

CREATE TRIGGER IF NOT EXISTS posts_fts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts (posts_fts, rowid, title, standfirst, body)
  VALUES ('delete', old.rowid, old.title, old.standfirst, old.body);
END;

CREATE TRIGGER IF NOT EXISTS posts_fts_au AFTER UPDATE ON posts BEGIN
  INSERT INTO posts_fts (posts_fts, rowid, title, standfirst, body)
  VALUES ('delete', old.rowid, old.title, old.standfirst, old.body);
  INSERT INTO posts_fts (rowid, title, standfirst, body)
  VALUES (new.rowid, new.title, new.standfirst, new.body);
END;
