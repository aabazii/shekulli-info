(function () {
  const { getArticles, getArticlesByCategory, timeAgo, buildCard, buildListCard, escHtml, cssUrl, articleHref } = window.ShekullDB;

  const PAGE_SIZE = 20;
  const params = new URLSearchParams(location.search);
  const cat = params.get('cat') || '';

  const header     = document.getElementById('cat-header');
  const articlesEl = document.getElementById('cat-articles');
  const mostRead   = document.getElementById('most-read');

  let shown = [];          // articles currently on the page, in order
  let loading = false;

  /* ── Head / meta ─────────────────────────────────────────────── */
  document.title = (cat || 'Të gjitha') + ' — Shekulli.info';
  const _catUrl  = 'https://shekulli.info/category' + (cat ? '?cat=' + encodeURIComponent(cat) : '');
  const _catDesc = (cat ? cat + ' — lajmet më të fundit nga Shekulli.info' : 'Të gjitha lajmet nga Shekulli.info');
  document.getElementById('meta-desc').content = _catDesc;
  document.getElementById('canonical').href     = _catUrl;
  document.getElementById('og-title').content  = (cat || 'Të gjitha') + ' — Shekulli.info';
  document.getElementById('og-desc').content   = _catDesc;
  document.getElementById('og-url').content    = _catUrl;

  document.querySelectorAll('.masthead__nav-item').forEach(a => {
    const url = new URL(a.href, location.href);
    if (url.searchParams.get('cat') === cat) a.classList.add('is-active');
  });

  header.innerHTML = `
<div>
  <span class="kicker">RUBRIKA</span>
  <h1 class="h-display" style="margin:6px 0 0;font-size:64px;">${escHtml(cat || 'Të gjitha lajmet')}</h1>
</div>`;

  /* ── Data ─────────────────────────────────────────────────────── */
  function pageUrl(offset) {
    const q = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (cat) q.set('category', cat);
    return '/api/articles?' + q.toString();
  }

  async function fetchPage(offset) {
    const r = await fetch(pageUrl(offset));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rows = await r.json();
    return Array.isArray(rows) ? rows.map(a => ({ ...a, published: Number(a.published) })) : [];
  }

  /* ── Rendering ────────────────────────────────────────────────── */
  function renderLead(lead) {
    const leadEl = document.createElement('a');
    leadEl.href = articleHref(lead.id);
    leadEl.className = 'story card--lg';
    leadEl.style.cssText = 'border-top:0;text-decoration:none;color:inherit;display:block;';
    leadEl.innerHTML = `
  <div class="story__photo" style="${cssUrl(lead.photo) ? "background-image:url('" + escHtml(cssUrl(lead.photo)) + "')" : 'background:linear-gradient(135deg,#1d2f55,#0b1830)'};aspect-ratio:21/9;"></div>
  <div class="story__copy" style="margin-top:18px;">
    <span class="kicker kicker--ink">${escHtml(lead.kicker || String(lead.category || '').toUpperCase())}</span>
    <h2 class="h1" style="margin:8px 0 8px;">${escHtml(lead.title)}</h2>
    <p class="deck" style="margin:0 0 8px;">${escHtml(lead.standfirst)}</p>
    <span class="meta">Nga ${escHtml(lead.author)} · ${timeAgo(lead.published)}</span>
  </div>`;
    return leadEl;
  }

  function newList() {
    const list = document.createElement('div');
    list.id = 'cat-list';
    list.style.cssText = 'margin-top:32px;display:flex;flex-direction:column;gap:16px;';
    return list;
  }

  /* Full render of the first page (lead, 2-up grid, list) */
  function renderAll(articles) {
    shown = articles.slice();
    articlesEl.innerHTML = '';
    if (articles.length === 0) {
      articlesEl.innerHTML = `<p style="font-family:var(--font-sans);color:var(--ink-3);padding:40px 0;">Asnjë artikull i gjetur për këtë rubrikë.</p>`;
      return;
    }
    articlesEl.appendChild(renderLead(articles[0]));
    if (articles.length > 1) {
      const grid = document.createElement('div');
      grid.className = 'grid-2';
      grid.style.marginTop = '32px';
      articles.slice(1, 3).forEach(a => grid.appendChild(buildCard(a)));
      articlesEl.appendChild(grid);
    }
    const list = newList();
    articles.slice(3).forEach(a => list.appendChild(buildListCard(a)));
    articlesEl.appendChild(list);
  }

  /* "Load more": real paging through the archive */
  const moreWrap = document.createElement('div');
  moreWrap.style.cssText = 'display:flex;justify-content:center;margin-top:48px;';

  function setMore(state) {
    if (state === 'hidden') { moreWrap.innerHTML = ''; return; }
    if (state === 'end') {
      moreWrap.innerHTML = '<p class="meta" style="color:var(--ink-3)">Nuk ka më lajme.</p>';
      return;
    }
    moreWrap.innerHTML = `<button type="button" class="btn btn--ghost"${state === 'loading' ? ' disabled' : ''}>${state === 'loading' ? 'Duke ngarkuar…' : 'Ngarko më shumë lajme'}</button>`;
    if (state === 'error') moreWrap.insertAdjacentHTML('beforeend', '<p class="meta" style="color:var(--ink-3);margin-left:12px;">Nuk u ngarkuan. Provoni sërish.</p>');
    const btn = moreWrap.querySelector('button');
    if (btn && state !== 'loading') btn.addEventListener('click', loadMore);
  }

  async function loadMore() {
    if (loading) return;
    loading = true;
    setMore('loading');
    try {
      const rows = await fetchPage(shown.length);
      const known = new Set(shown.map(a => String(a.id)));
      const fresh = rows.filter(a => !known.has(String(a.id)));
      const list = document.getElementById('cat-list') || articlesEl.appendChild(newList());
      fresh.forEach(a => { shown.push(a); list.appendChild(buildListCard(a)); });
      setMore(rows.length < PAGE_SIZE ? 'end' : 'idle');
    } catch (e) {
      setMore('error');
    } finally {
      loading = false;
    }
  }

  /* ── Most read in this section (real view counts; newest as fallback) ── */
  function renderMostRead(list) {
    mostRead.innerHTML = '';
    list.slice(0, 5).forEach((a, i) => {
      const li = document.createElement('li');
      li.className = 'most-read__row';
      li.innerHTML = `<span class="most-read__num">${i + 1}</span><a href="${escHtml(articleHref(a.id))}" class="most-read__title">${escHtml(a.title)}</a>`;
      mostRead.appendChild(li);
    });
  }

  function loadMostRead(fallback) {
    const q = new URLSearchParams({ limit: '5' });
    if (cat) q.set('category', cat);
    fetch('/api/views?' + q.toString())
      .then(r => r.ok ? r.json() : null)
      .then(d => renderMostRead(d && Array.isArray(d.posts) && d.posts.length >= 3 ? d.posts : fallback))
      .catch(() => renderMostRead(fallback));
  }

  document.getElementById('most-read-label').textContent = cat ? 'Më të lexuarat — ' + cat : 'Më të lexuarat';

  /* ── Start: show the local cache instantly, then the archive's first page ── */
  try {
    const cached = cat ? getArticlesByCategory(cat) : getArticles();
    if (cached.length) renderAll(cached.slice(0, PAGE_SIZE));
    articlesEl.after(moreWrap);
    loadMostRead(cached);

    fetchPage(0).then(rows => {
      const changed = rows.length !== shown.length || rows.some((a, i) => String(a.id) !== String(shown[i] && shown[i].id));
      if (changed) renderAll(rows);
      setMore(rows.length < PAGE_SIZE ? (rows.length ? 'end' : 'hidden') : 'idle');
      if (!cached.length) loadMostRead(rows);
    }).catch(() => {
      if (!shown.length) renderAll([]);
      setMore(shown.length >= PAGE_SIZE ? 'idle' : 'hidden');
    });
  } catch (e) { console.error('Shekulli render error:', e); }

  /* Keep the shared local cache fresh for the other pages */
  window.ShekullDB.refreshFromAPI(function () {});
})();
