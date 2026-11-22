/* Shekulli.info — Shared data layer (localStorage) */

const STORAGE_KEY = 'shekulli_v3';

/* All real content comes live from the Facebook scraper via the API.
   No placeholder/seed articles. */

function _load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function _save(articles) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(articles)); } catch(e) {}
}

/* ── API-first fetch ──────────────────────────────────────────────
   Pulls from the Node.js backend (Facebook scraper).
   Falls back silently to whatever is in localStorage if backend is down.
   Pages call refreshFromAPI() on load and reload when new data arrives.
   Uses relative paths so it works on both localhost and deployed sites.
──────────────────────────────────────────────────────────────────── */
const API_BASE = '/api';

/* No cache-buster: the list is cached for 60 s at the edge and in the browser.
   Pass { fresh: true } (admin page) to revalidate instead of using the browser copy. */
function refreshFromAPI(onDone, opts) {
  const init = opts && opts.fresh ? { cache: 'no-cache' } : {};
  fetch(API_BASE + '/articles?limit=100', init)
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(rows => {
      if (!Array.isArray(rows)) return;

      // If server returned 0, clear local cache but do NOT trigger reload
      if (rows.length === 0) {
        _save([]);
        return;
      }

      const normalised = rows.map(r => ({
        id:         r.id,
        fb_post_id: r.fb_post_id,
        category:   r.category   || 'Lajme',
        kicker:     r.kicker     || (r.category || 'LAJME').toUpperCase(),
        title:      r.title,
        standfirst: r.standfirst || '',
        body:       r.body       || '',
        photo:      r.photo      || '',
        hasVideo:   r.hasVideo   || false,
        postUrl:    r.postUrl    || '',
        author:     r.author     || 'Shekulli.info',
        published:  Number(r.published),
      }));

      // Save and notify only if content actually changed
      const existing = _load() || [];
      const existingIds = new Set(existing.map(a => String(a.id)));
      const serverIds  = new Set(normalised.map(a => String(a.id)));
      const existingPhotoMap = new Map(existing.map(a => [String(a.id), a.photo || '']));
      const changed = normalised.length !== existing.length ||
                      normalised.some(a => !existingIds.has(String(a.id))) ||
                      existing.some(a => !serverIds.has(String(a.id))) ||
                      normalised.some(a => (a.photo || '') !== (existingPhotoMap.get(String(a.id)) || ''));
      _save(normalised);
      if (changed && typeof onDone === 'function') onDone(normalised);
    })
    .catch(() => { /* backend not running — use whatever is in localStorage */ });
}

function getArticles() {
  return _load() || [];
}

function getArticleById(id) {
  return getArticles().find(a => String(a.id) === String(id)) || null;
}

function getArticlesByCategory(cat) {
  const all = getArticles();
  return cat ? all.filter(a => a.category === cat) : all;
}

function saveArticle(article) {
  const articles = getArticles();
  const idx = articles.findIndex(a => String(a.id) === String(article.id));
  if (idx >= 0) {
    articles[idx] = article;
  } else {
    articles.unshift(article);
  }
  _save(articles);
  return article;
}

function deleteArticle(id) {
  const articles = getArticles().filter(a => String(a.id) !== String(id));
  _save(articles);
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'tani';
  if (m < 60) return m + ' min më parë';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' orë më parë';
  const d = Math.floor(h / 24);
  if (d === 1) return 'dje';
  return d + ' ditë më parë';
}

function formatDate(ts) {
  return new Date(ts).toLocaleDateString('sq-AL', {
    day: 'numeric', month: 'long', year: 'numeric'
  });
}

/* ── Output escaping (XSS protection) ─────────────────────────────
   Article text comes from Facebook / third-party RSS — never trust it.
   Always pass dynamic values through these before putting them in HTML. */
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/* Only allow http(s) URLs and same-origin paths; anything else (javascript:, data:, …) → '' */
function safeUrl(u) {
  u = String(u == null ? '' : u).trim();
  if (!u) return '';
  if (/^\/(?![\/\\])/.test(u)) return u;
  try {
    const parsed = new URL(u);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch (e) {}
  return '';
}

/* Safe for use inside CSS url('…') — percent-encodes quotes, parens, backslashes, whitespace */
function cssUrl(u) {
  return safeUrl(u).replace(/['"()\\\s]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
}

/* Link to an article page */
function articleHref(id) {
  return 'article?id=' + encodeURIComponent(id);
}

/* Build a story card <a> element */
function buildCard(article, size) {
  const a = document.createElement('a');
  a.href = articleHref(article.id);
  a.className = 'story' + (size === 'lg' ? ' card--lg' : size === 'sm' ? ' card--sm' : '');

  const photoHtml = size !== 'sm'
    ? '<div class="story__photo" ' + (cssUrl(article.photo) ? 'data-bg="' + escHtml(cssUrl(article.photo)) + '"' : 'style="background:linear-gradient(135deg,#1d2f55,#0b1830)"') + '></div>'
    : '';

  a.innerHTML = photoHtml + `
    <div class="story__copy">
      <span class="kicker">${escHtml(String(article.category || '').toUpperCase())}</span>
      <h3 class="story__headline">${escHtml(article.title)}</h3>
      <span class="meta">${timeAgo(article.published)}</span>
    </div>`;
  return a;
}

/* Build a horizontal list-style card (category page) */
function buildListCard(article) {
  const a = document.createElement('a');
  a.href = articleHref(article.id);
  a.className = 'story';
  a.style.cssText = 'display:grid;grid-template-columns:200px 1fr;gap:24px;border-top:1px solid var(--rule);padding-top:18px;';
  const _bg = cssUrl(article.photo);
  const _listPhoto = '<div class="story__photo" style="aspect-ratio:4/3;margin:0;' + (!_bg ? 'background:linear-gradient(135deg,#1d2f55,#0b1830)' : '') + '"' + (_bg ? ' data-bg="' + escHtml(_bg) + '"' : '') + '></div>';
  a.innerHTML = _listPhoto + `
    <div class="story__copy">
      <span class="kicker">${escHtml(String(article.category || '').toUpperCase())}</span>
      <h3 class="story__headline" style="font-size:22px;">${escHtml(article.title)}</h3>
      <p class="deck" style="margin:6px 0 0;font-size:15px;">${escHtml(article.standfirst)}</p>
      <span class="meta" style="margin-top:8px;display:block;">${timeAgo(article.published)}</span>
    </div>`;
  return a;
}

window.ShekullDB = {
  getArticles, getArticleById, getArticlesByCategory,
  saveArticle, deleteArticle,
  timeAgo, formatDate, buildCard, buildListCard,
  refreshFromAPI, escHtml, safeUrl, cssUrl, articleHref
};
