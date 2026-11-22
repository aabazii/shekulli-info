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

The site publishes only posts from the Shekulli Facebook Page (plus articles editors write in
the admin panel). There is no third-party news scraper.

## Secrets

Set on the Worker with `npx wrangler secret put <NAME>`: `ADMIN_PASSWORD`, `SESSION_SECRET`, `FB_PAGE_TOKEN`, `FB_APP_ID`, `FB_APP_SECRET`, `FOOTBALL_API_KEY`.
GitHub Actions secrets: `CLOUDFLARE_API_TOKEN`, `ADMIN_PASSWORD`, `FB_PAGE_TOKEN`.

- **`ADMIN_PASSWORD`** — the editors' login password and the Bearer token for automation
  (`POST /api/scrape`). Use a random value of **at least 24 characters**,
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

## Ads

AdSense support is built in but **off** (`ADSENSE_CLIENT` is empty in `wrangler.toml`). Google
does not currently allow AdSense on pages whose content is mainly in Albanian, and Kosovo is not
on AdSense's list of supported countries, so leave it off unless Google's policy changes.
When it is on, public pages get Google's tag, `/ads.txt` is served, the CSP opens to Google's
ad hosts, and the privacy page must be updated to describe ads and cookies.
Without ads the empty "REKLAMË" placeholder boxes stay hidden.

## Data and backups

- **Archive (D1, binding `DB`)**: every article is a row in `posts` — no size cap and no age cutoff,
  so shared links keep working. Schema lives in `migrations/*.sql`; CI applies new migrations
  (`wrangler d1 migrations apply DB --remote`) before each deploy. Locally: `npm run db:migrate:local`.
- All reads/writes go through `src/lib/posts.js`. Writers touch only the rows they change, so the
  cron scrape and editors no longer overwrite each other. Deleted ids live in `deleted_ids` and are
  checked inside the same SQL statement as every insert, so no scrape can bring a deleted post back.
  Posts an editor saved (`edited_at`) are never overwritten with Facebook text.
- **Reader features on the archive**: full-text search (`/api/search`, FTS5, accent-insensitive),
  related articles (`/api/related`), most-read from cookie-less daily view counts (`/api/views`,
  kept 90 days), category paging (`/api/articles?category=&offset=`), RSS (`/rss.xml`,
  `/rss.xml?cat=Sport`), Google News sitemap (`/news-sitemap.xml`), and an editor-controlled
  breaking-news banner (`/api/breaking`, set in the admin panel).
- **Migration from KV**: the first request after deploy copies the old KV `posts`/`deleted_ids`
  into D1 once (marker `settings.kv_migrated`); the KV copy is left untouched for rollback.
- **Importing older Facebook posts**: admin panel → *Arkivi* → "Importo arkivin nga Facebook"
  pages back through the Page's history 25 posts per step, resuming where it stopped.
- **Backups:** D1 keeps its own point-in-time history (Time Travel). In addition, the `17 3 * * *`
  cron exports every post to R2 as `backups/posts-YYYY-MM-DD/part-NNNN.json` (1,000 posts per file)
  and deletes backups older than 30 days. `POST /api/admin/utils?action=clear` requires
  `&confirm=DELETE-ALL` and first writes `backups/pre-clear-<timestamp>/`. Backups are never
  served through `/img/`.
- **Restore** to a point in time (last 30 days on Workers Paid, 7 days on Free):

  ```bash
  npx wrangler d1 time-travel restore shekulli --timestamp=2026-11-22T10:00:00Z
  ```
