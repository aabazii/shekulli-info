/* Shekulli.info — small UI behaviors (menu + search) */

(function () {
  const qs = (sel, root = document) => root.querySelector(sel);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // Local copies so ui.js also works on pages that don't load articles.js (e.g. 404)
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  function cssUrl(u) {
    u = String(u == null ? '' : u).trim();
    let ok = '';
    if (/^\/(?![\/\\])/.test(u)) ok = u;
    else {
      try { const p = new URL(u); if (p.protocol === 'https:' || p.protocol === 'http:') ok = p.href; } catch (e) {}
    }
    return ok.replace(/['"()\\\s]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
  }

  function setScrollLock(locked) {
    document.documentElement.style.overflow = locked ? 'hidden' : '';
  }

  function ensureShell() {
    if (qs('#ui-shell')) return;

    const shell = document.createElement('div');
    shell.id = 'ui-shell';
    shell.innerHTML = `
      <div class="ui-backdrop" hidden></div>

      <aside class="ui-drawer" hidden aria-hidden="true" aria-label="Menu">
        <div class="ui-drawer__top">
          <button class="icon-btn" type="button" data-ui-close aria-label="Mbyll menunë">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
          <a href="/" class="ui-drawer__brand">
            <img class="masthead__logo" src="/assets/logo.png" alt="Shekulli.info">
          </a>
        </div>
        <nav class="ui-drawer__nav" id="ui-drawer-links"></nav>
      </aside>

      <section class="ui-search" hidden aria-hidden="true" aria-label="Kërko">
        <div class="ui-search__top">
          <div class="ui-search__field">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="11" cy="11" r="7"/><path d="m20 20-3-3"/></svg>
            <input class="ui-search__input" type="search" placeholder="Kërko artikuj…" autocomplete="off" />
          </div>
          <button class="btn btn--ghost" type="button" data-ui-close>Mbyll</button>
        </div>
        <div class="ui-search__results" id="ui-search-results"></div>
      </section>
    `;

    document.body.appendChild(shell);

    const backdrop = qs('.ui-backdrop', shell);
    backdrop.addEventListener('click', closeAll);

    qsa('[data-ui-close]', shell).forEach((b) => b.addEventListener('click', closeAll));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAll();
    });
  }

  function closeAll() {
    const shell = qs('#ui-shell');
    if (!shell) return;
    const drawer = qs('.ui-drawer', shell);
    const search = qs('.ui-search', shell);
    const backdrop = qs('.ui-backdrop', shell);

    [drawer, search].forEach((el) => {
      if (!el) return;
      el.hidden = true;
      el.setAttribute('aria-hidden', 'true');
    });
    if (backdrop) backdrop.hidden = true;
    setScrollLock(false);

    const btn = qs('[data-action="menu"]');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function openDrawer() {
    ensureShell();
    const shell = qs('#ui-shell');
    const search = qs('.ui-search', shell);
    if (search && !search.hidden) { search.hidden = true; search.setAttribute('aria-hidden','true'); }
    const drawer = qs('.ui-drawer', shell);
    const backdrop = qs('.ui-backdrop', shell);

    // Build links from the existing masthead nav items.
    const links = qs('#ui-drawer-links', shell);
    if (links && links.childElementCount === 0) {
      const navItems = qsa('.masthead__nav .masthead__nav-item');
      navItems.forEach((a) => {
        const copy = a.cloneNode(true);
        copy.classList.remove('is-active');
        copy.classList.add('ui-drawer__link');
        links.appendChild(copy);
      });
    }

    drawer.hidden = false;
    drawer.setAttribute('aria-hidden', 'false');
    backdrop.hidden = false;
    setScrollLock(true);

    const btn = qs('[data-action="menu"]');
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }

  function searchIndex(q) {
    const api = window.ShekullDB;
    if (!api || typeof api.getArticles !== 'function') return [];
    const needle = q.trim().toLowerCase();
    if (!needle) return [];

    const all = api.getArticles();
    const score = (a) => {
      const title = (a.title || '').toLowerCase();
      const standfirst = (a.standfirst || '').toLowerCase();
      const body = (a.body || '').toLowerCase();
      let s = 0;
      if (title.includes(needle)) s += 6;
      if (standfirst.includes(needle)) s += 3;
      if (body.includes(needle)) s += 1;
      if ((a.category || '').toLowerCase().includes(needle)) s += 2;
      return s;
    };

    return all
      .map((a) => ({ a, s: score(a) }))
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s)
      .slice(0, 12)
      .map((x) => x.a);
  }

  const CATEGORIES = ['Politikë','Kosovë','Botë','Ekonomi','Sport','Kulturë','Opinion'];

  function renderSearchResults(results, q) {
    const shell = qs('#ui-shell');
    const resultsEl = qs('#ui-search-results', shell);
    if (!resultsEl) return;

    if (!q.trim()) {
      // Recommendations: category chips + 4 recent articles
      const api = window.ShekullDB;
      const recent = (api && typeof api.getArticles === 'function') ? api.getArticles().slice(0, 4) : [];

      const chips = CATEGORIES.map(cat =>
        `<a class="ui-search__chip" href="category?cat=${encodeURIComponent(cat)}">${esc(cat)}</a>`
      ).join('');

      const recentHtml = recent.map(a =>
        `<a class="ui-result" href="article?id=${encodeURIComponent(a.id)}">
          <span style="font-family:var(--font-sans);font-size:10px;font-weight:700;color:var(--brand-red);text-transform:uppercase;letter-spacing:.06em;">${esc(a.category)}</span>
          <div class="ui-result__title">${esc(a.title)}</div>
        </a>`
      ).join('');

      resultsEl.innerHTML = `
        <div class="ui-search__section-label">Rubrikat</div>
        <div class="ui-search__chips">${chips}</div>
        ${recent.length ? `<div class="ui-search__section-label" style="border-top:1px solid var(--rule);padding-top:12px;">Të fundit</div>${recentHtml}` : ''}
      `;
      return;
    }

    if (results.length === 0) {
      resultsEl.innerHTML = `<p style="font-family:var(--font-sans);font-size:13px;color:var(--ink-3);padding:16px;">Nuk u gjet asgjë për "<strong>${esc(q)}</strong>".</p>`;
      return;
    }

    resultsEl.innerHTML = results
      .map((a) => `
        <a class="ui-result" href="article?id=${encodeURIComponent(a.id)}">
          <span style="font-family:var(--font-sans);font-size:10px;font-weight:700;color:var(--brand-red);text-transform:uppercase;letter-spacing:.06em;">${esc(a.category)}</span>
          <div class="ui-result__title">${esc(a.title)}</div>
        </a>`)
      .join('');
  }

  function openSearch() {
    ensureShell();
    const shell = qs('#ui-shell');
    const search = qs('.ui-search', shell);
    const drawer = qs('.ui-drawer', shell);
    const backdrop = qs('.ui-backdrop', shell);

    if (drawer) {
      drawer.hidden = true;
      drawer.setAttribute('aria-hidden', 'true');
    }

    search.hidden = false;
    search.setAttribute('aria-hidden', 'false');
    backdrop.hidden = false;

    const input = qs('.ui-search__input', shell);
    if (input) {
      input.value = '';
      renderSearchResults([], '');
      setTimeout(() => input.focus(), 0);
      // Bind once: this used to add another listener every time search was opened
      if (!input.dataset.bound) {
        input.dataset.bound = '1';
        input.addEventListener(
          'input',
          () => {
            const q = input.value || '';
            const res = searchIndex(q);
            renderSearchResults(res, q);
          },
          { passive: true }
        );
      }
    }
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      document.documentElement.removeAttribute('data-theme');
      try { localStorage.removeItem('theme'); } catch (e) {}
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      try { localStorage.setItem('theme', 'dark'); } catch (e) {}
    }
  }

  function showToast(msg, duration) {
    duration = duration || 2800;
    var el = document.getElementById('ui-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ui-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(function () { el.classList.remove('show'); }, duration);
  }
  window.showToast = showToast;

  function initLazyImages() {
    var obs = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var el = entry.target;
        var bg = cssUrl(el.dataset.bg);
        if (bg) el.style.backgroundImage = "url('" + bg + "')";
        obs.unobserve(el);
      });
    }, { rootMargin: '300px' });

    function observe(root) {
      root.querySelectorAll('[data-bg]').forEach(function (el) { obs.observe(el); });
    }
    observe(document);

    new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        m.addedNodes.forEach(function (node) {
          if (node.nodeType !== 1) return;
          if (node.matches && node.matches('[data-bg]')) obs.observe(node);
          if (node.querySelectorAll) node.querySelectorAll('[data-bg]').forEach(function (el) { obs.observe(el); });
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
  }

  function initProgressBar() {
    const bar = document.createElement('div');
    bar.id = 'read-progress';
    document.body.appendChild(bar);
    window.addEventListener('scroll', function () {
      const total = document.documentElement.scrollHeight - window.innerHeight;
      bar.style.width = total > 0 ? (window.scrollY / total * 100) + '%' : '0';
    }, { passive: true });
  }

  function initBackToTop() {
    const btn = document.createElement('button');
    btn.id = 'back-to-top';
    btn.setAttribute('aria-label', 'Kthehu lart');
    btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 15l-6-6-6 6"/></svg>';
    document.body.appendChild(btn);
    btn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    window.addEventListener('scroll', function () {
      btn.classList.toggle('is-visible', window.scrollY > 400);
    }, { passive: true });
  }

  function wireButtons() {
    const menuBtn = qs('[data-action="menu"]');
    const searchBtn = qs('[data-action="search"]');
    const themeBtn = qs('[data-action="theme"]');

    if (menuBtn) menuBtn.addEventListener('click', openDrawer);
    if (searchBtn) searchBtn.addEventListener('click', openSearch);
    if (themeBtn) themeBtn.addEventListener('click', toggleTheme);

    initProgressBar();
    initBackToTop();
    initLazyImages();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireButtons);
  } else {
    wireButtons();
  }
})();

