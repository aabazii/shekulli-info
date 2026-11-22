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

Scheduled workflows: `scrape.yml` (backup scrape trigger), `daily-monitor.yml` (health check, opens an issue on failure), `uptime.yml` (smoke tests every 6h).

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
npm run dev        # wrangler dev
npm test           # unit tests
npm run test:e2e   # Playwright against SITE_URL
```
