(function () {
const { getArticleById, getArticles, timeAgo, formatDate, buildCard, escHtml, safeUrl, cssUrl } = window.ShekullDB;

const params = new URLSearchParams(location.search);
const id = params.get('id');
const container = document.getElementById('article-body');
const relatedEl = document.getElementById('related');
let current = null;

function showNotFound() {
  container.innerHTML = '<p style="text-align:center;padding:80px 0;font-family:var(--font-sans);">Artikulli nuk u gjet.</p>';
}

/* Related: same section, closest in time (works for archive articles too).
   Falls back to the newest cached posts if the API is unreachable. */
let relatedRequested = false;
function renderRelated() {
  if (!current || relatedRequested) return;
  relatedRequested = true;
  const fill = (list) => {
    if (relatedEl.childElementCount > 0) return;
    list.filter(a => String(a.id) !== String(current.id)).slice(0, 4)
      .forEach(a => relatedEl.appendChild(buildCard({ ...a, published: Number(a.published) }, 'sm')));
  };
  fetch('/api/related?limit=4&id=' + encodeURIComponent(current.id))
    .then(r => r.ok ? r.json() : [])
    .then(rows => fill(Array.isArray(rows) && rows.length ? rows : getArticles()))
    .catch(() => fill(getArticles()));
}

/* M7: inject the Facebook SDK on demand (never on page load) */
const FB_SDK_SRC = 'https://connect.facebook.net/sq_AL/sdk.js#xfbml=1&version=v26.0';
function playFacebookVideo(slot, href) {
  if (!slot || !href) return;
  const wrap = document.createElement('div');
  wrap.style.cssText = 'margin:24px 0;display:flex;justify-content:center;';
  const video = document.createElement('div');
  video.className = 'fb-video';
  video.dataset.href = href;
  video.dataset.width = '600';
  video.dataset.showText = 'false';
  video.dataset.autoplay = 'true';
  wrap.appendChild(video);
  slot.replaceWith(wrap);

  if (window.FB && window.FB.XFBML) { window.FB.XFBML.parse(wrap); return; }
  if (!document.getElementById('fb-root')) {
    const root = document.createElement('div');
    root.id = 'fb-root';
    document.body.prepend(root);
  }
  if (!document.getElementById('facebook-jssdk')) {
    const s = document.createElement('script');
    s.id = 'facebook-jssdk';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = FB_SDK_SRC; // xfbml=1 parses the .fb-video above once loaded
    document.body.appendChild(s);
  }
}

/* Facebook posts get an automatic intro = the first 300 characters of the text, which
   then repeats word for word in the first paragraph (and stops mid-sentence). Only show
   the intro when an editor wrote one that adds something. */
function showStandfirst(article) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').replace(/[….\s]+$/, '').trim().toLowerCase();
  const intro = norm(article.standfirst);
  if (!intro) return false;
  return !norm(article.body).startsWith(intro.slice(0, 120));
}

function renderArticle(article) {
  current = article;
  try {
    document.title = article.title + ' — Shekulli.info';
    const _desc = (article.standfirst || '').slice(0, 160);
    const _url  = 'https://shekulli.info/article?id=' + encodeURIComponent(article.id);
    const _img  = safeUrl(article.photo) ? new URL(safeUrl(article.photo), 'https://shekulli.info').href : 'https://shekulli.info/assets/logo.png';
    document.getElementById('meta-desc').content  = _desc;
    document.getElementById('canonical').href      = _url;
    document.getElementById('og-title').content   = article.title + ' — Shekulli.info';
    document.getElementById('og-desc').content    = _desc;
    document.getElementById('og-image').content   = _img;
    document.getElementById('og-url').content     = _url;
    document.getElementById('tw-title').content   = article.title + ' — Shekulli.info';
    document.getElementById('tw-desc').content    = _desc;
    document.getElementById('tw-image').content   = _img;
    // NewsArticle structured data is rendered by the server (article-ssr.js)

    // Track view
    fetch('/api/views', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: article.id })
    }).catch(() => {});

    /* Mark active nav item */
    document.querySelectorAll('.masthead__nav-item').forEach(a => {
      const url = new URL(a.href, location.href);
      if (url.searchParams.get('cat') === article.category) a.classList.add('is-active');
    });

    /* Body paragraphs */
    const bodyHtml = String(article.body || '')
      .split(/\n\n+/)
      .map(p => p.trim())
      .filter(Boolean)
      .map((p, i) => {
        if (p.startsWith('"') && p.endsWith('"') && p.length < 300) {
          return `<blockquote class="pullquote">${escHtml(p)}</blockquote>`;
        }
        // Twitter/X media embed — render a watch button
        const twMatch = p.match(/pic\.twitter\.com\/(\w+)/);
        if (twMatch) {
          const tweetUrl = `https://pic.twitter.com/${twMatch[1]}`;
          const caption = p.replace(/pic\.twitter\.com\/\w+/g, '').replace(/^[🏆🎥📹\s🔴]+/, '').trim();
          return `<div class="tweet-embed">
            ${caption ? `<p class="tweet-embed__caption">${escHtml(caption)}</p>` : ''}
            <a class="tweet-embed__btn" href="${tweetUrl}" target="_blank" rel="noopener">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.73-8.835L1.254 2.25H8.08l4.253 5.622 5.91-5.622Zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
              Shiko videon
            </a>
          </div>`;
        }
        return `<p>${escHtml(p)}</p>`;
      })
      .join('\n');

    const videoHref = article.hasVideo ? safeUrl(article.videoUrl || article.postUrl) : '';
    container.innerHTML = `
<span class="kicker kicker--ink">${escHtml(article.kicker || String(article.category || '').toUpperCase())}</span>
<h1 class="h-display article__headline">${escHtml(article.title)}</h1>
${showStandfirst(article) ? `<p class="standfirst">${escHtml(article.standfirst)}</p>` : ''}
<div class="meta" style="margin-bottom:20px;color:var(--ink-3);">${formatDate(article.published)} · ${timeAgo(article.published)}</div>

${videoHref ? `
<div class="fb-video-consent" data-video-slot style="margin:24px 0;padding:32px 24px;text-align:center;border:1px solid var(--rule);background:var(--paper-3);font-family:var(--font-sans);">
  <p style="margin:0 0 16px;font-size:14px;color:var(--ink-2);">Kjo video ndodhet në Facebook. Kur e luani, Facebook ngarkon kodin e vet dhe mund të vendosë cookies.</p>
  <button type="button" data-action="load-video" style="display:inline-flex;align-items:center;gap:8px;padding:10px 20px;background:#1877F2;color:#fff;border:none;border-radius:6px;font-family:var(--font-sans);font-size:14px;font-weight:600;cursor:pointer;">▶ Shiko videon në Facebook</button>
  <p style="margin:12px 0 0;font-size:12px;"><a href="${escHtml(videoHref)}" target="_blank" rel="noopener noreferrer" style="color:var(--ink-3);">ose hape në facebook.com</a></p>
</div>` : safeUrl(article.photo) ? `
<figure class="article__figure">
  <img src="${escHtml(safeUrl(article.photo))}" alt="${escHtml(article.title)}" decoding="async" fetchpriority="high">
</figure>` : ''}

<div class="body article__body">${bodyHtml}</div>

<div style="margin-top:32px;padding-top:24px;border-top:1px solid var(--rule);display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-family:var(--font-sans);font-size:13px;color:var(--ink-3);">
  <span>Shpërndaje:</span>
  <button type="button" data-action="share" style="display:inline-flex;align-items:center;gap:6px;padding:8px 16px;background:#1456C7;color:#fff;border:none;border-radius:6px;font-family:var(--font-sans);font-size:13px;font-weight:600;cursor:pointer;">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg>
    Kopjo lidhjen
  </button>
  <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(location.href)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:6px;padding:8px 16px;background:#1877F2;color:#fff;border-radius:6px;font-family:var(--font-sans);font-size:13px;font-weight:600;text-decoration:none;">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/></svg>
    Facebook
  </a>
  <a href="https://wa.me/?text=${encodeURIComponent(article.title + ' — ' + location.href)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:6px;padding:8px 16px;background:#25D366;color:#fff;border-radius:6px;font-family:var(--font-sans);font-size:13px;font-weight:600;text-decoration:none;">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/><path d="M12 0C5.373 0 0 5.373 0 12c0 2.123.554 4.11 1.523 5.84L.057 23.862a.5.5 0 0 0 .614.614l6.022-1.466A11.955 11.955 0 0 0 12 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 21.882a9.876 9.876 0 0 1-5.032-1.368l-.361-.214-3.733.978.978-3.734-.229-.374A9.887 9.887 0 0 1 2.118 12c0-5.44 4.442-9.882 9.882-9.882S21.882 6.56 21.882 12 17.44 21.882 12 21.882z"/></svg>
    WhatsApp
  </a>
</div>`;

    container.querySelector('[data-action="share"]').addEventListener('click', () => {
      if (navigator.share) navigator.share({ title: document.title, url: location.href }).catch(() => {});
      else navigator.clipboard.writeText(location.href).then(() => showToast('✓ Lidhja u kopjua!'));
    });

    /* M7: Facebook's SDK loads only after the reader asks for the video */
    const loadBtn = container.querySelector('[data-action="load-video"]');
    if (loadBtn) loadBtn.addEventListener('click', () => playFacebookVideo(container.querySelector('[data-video-slot]'), videoHref));

  } catch (e) { console.error('Shekulli render error:', e); }
  renderRelated();
}

/* Use the local cache when we have it; otherwise (first visit, e.g. a link shared on
   Facebook, or an article older than the cached list) ask the API for this one post. */
const cached = id ? getArticleById(id) : getArticles()[0];
if (cached) {
  renderArticle(cached);
} else if (id) {
  fetch('/api/articles?id=' + encodeURIComponent(id))
    .then(r => r.ok ? r.json() : [])
    .then(rows => {
      const a = Array.isArray(rows) ? rows[0] : null;
      if (a) renderArticle({ ...a, published: Number(a.published) });
      else showNotFound();
    })
    .catch(showNotFound);
} else {
  showNotFound();
}

/* Keep the shared local cache fresh for the other pages */
window.ShekullDB.refreshFromAPI(function () {});
})();
