# Shekulli.info

Albanian-language news platform that aggregates posts from the Shekulli Facebook page and RSS feeds, displaying them as a categorised news website.

**Production:** https://shekulli.info

---

## Architecture

Everything runs on a single Cloudflare Worker (`src/worker.js`) that serves the API and the static pages.

Only files inside `public/` are deployed as static assets (`assets.directory = "./public"`). Anything else in the repo — docs, tests, config, notes — is never served. Put new public files in `public/`.

```
GitHub ──► GitHub Actions CI/CD (.github/workflows/ci.yml)
              │
              ├── npm test           (security unit tests)
              ├── wrangler dry-run   (build check)
              ├── secret scan        (fails on committed tokens / .env files)
              │
              ├── wrangler deploy ──► Cloudflare Worker  (API + static assets)
              │                          ├── Cloudflare KV  (posts, deleted IDs, FB tokens)
              │                          ├── Cloudflare R2  (mirrored images, served at /img/)
              │                          └── Cron */5 min   (Facebook Graph API scrape)
              │
              └── smoke + E2E tests ─► https://shekulli.info
```

Worker crons: `*/5 * * * *` (Facebook scrape) and `17 3 * * *` (daily R2 backup of posts).
Workflows: `scrape.yml` (manual scrape trigger only), `daily-monitor.yml` (health check, opens an issue on failure), `uptime.yml` (smoke tests every 6h).

The sport RSS scraper (`POST /api/scrape-sport`) is **not scheduled**: it republishes the
full text of third-party articles, which needs an owner decision on licensing first.

## Secrets

Set on the Worker with `npx wrangler secret put <NAME>`: `ADMIN_PASSWORD`, `SESSION_SECRET`, `FB_PAGE_TOKEN`, `FB_APP_ID`, `FB_APP_SECRET`, `FOOTBALL_API_KEY`.
GitHub Actions secrets: `CLOUDFLARE_API_TOKEN`, `ADMIN_PASSWORD`, `FB_PAGE_TOKEN`.

- **`ADMIN_PASSWORD`** — the editors' login password and the Bearer token for automation
  (`POST /api/scrape`, `/api/scrape-sport`). Use a random value of **at least 24 characters**,
  e.g. `openssl rand -base64 24`. Never reuse it anywhere else, never commit it, and rotate it
  (Worker secret *and* GitHub secret) whenever someone leaves or it may have leaked.
- **`SESSION_SECRET`** — signs the 2-hour admin session cookie. At least 32 random characters
  (`openssl rand -base64 48`). Rotating it logs every editor out immediately.

### Admin authentication

`/login` sends the password once to `POST /api/admin/verify`; the Worker answers with an
`HttpOnly; Secure; SameSite=Strict` cookie (`Path=/api/admin`, 2 h). The browser never stores
the password. Admin content routes accept only that cookie, and state-changing requests must
come from `https://shekulli.info` (Origin check). The Bearer password is accepted only by
`/api/admin/verify` and the scrape routes, and those attempts are limited to 5 per minute per
client (IPv6 by /64) through the `AUTH_LIMITER` Rate Limiting binding.

Never commit `.env*` files — they are gitignored and CI rejects them.

## Development

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in local-only test values
npm run dev        # wrangler dev on http://localhost:8787 (keeps the real local origin)
npm test           # unit tests (offline)
npm run test:smoke # read-only checks against SITE_URL (default https://shekulli.info)
npm run test:e2e   # Playwright against SITE_URL
```

`npm run dev` passes `--infer-origin-from-routes=false`; without it wrangler presents every
request as `http://shekulli.info/…` and the HTTP→HTTPS redirect loops locally.

## Data and backups

- All posts live in one KV value, `posts` (max 500), with a version number in its KV metadata.
  Every writer (cron scrape, admin edit/delete/import/utils, sport scrape) goes through
  `updatePosts()` in `src/lib/posts.js`, which re-checks the version before writing and retries
  on conflict. Deleted IDs are kept in `deleted_ids` and are never re-added by a scrape, and posts
  an editor has saved (`editedAt`) are never overwritten with Facebook text.
- KV is eventually consistent between Cloudflare locations, so this greatly reduces but cannot
  fully rule out lost updates between writers in different locations. The complete fix is to
  move posts to D1 (one row per post) or serialise writes through a Durable Object.
- **Backups:** the `17 3 * * *` cron copies `posts` to R2 as `backups/posts-YYYY-MM-DD.json`
  and deletes backups older than 30 days. `POST /api/admin/utils?action=clear` requires
  `&confirm=DELETE-ALL` and first writes `backups/pre-clear-<timestamp>.json`. Backups are never
  served through `/img/`.
- **Restore** a backup:

  ```bash
  npx wrangler r2 object get shekulli/backups/posts-YYYY-MM-DD.json --remote --file posts.json
  npx wrangler kv key put posts --path posts.json --binding KV --remote
  ```
