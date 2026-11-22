  try {
    const { getArticles, getArticlesByCategory, timeAgo, buildCard, buildListCard, escHtml, cssUrl, articleHref } = window.ShekullDB;

    const params = new URLSearchParams(location.search);
    const cat = params.get('cat') || '';
    const articles = cat ? getArticlesByCategory(cat) : getArticles();

    document.title = (cat || 'Të gjitha') + ' — Shekulli.info';
    const _catUrl  = 'https://shekulli.info/category' + (cat ? '?cat=' + encodeURIComponent(cat) : '');
    const _catDesc = (cat ? cat + ' — lajmet më të fundit nga Shekulli.info' : 'Të gjitha lajmet nga Shekulli.info');
    document.getElementById('meta-desc').content = _catDesc;
    document.getElementById('canonical').href     = _catUrl;
    document.getElementById('og-title').content  = (cat || 'Të gjitha') + ' — Shekulli.info';
    document.getElementById('og-desc').content   = _catDesc;
    document.getElementById('og-url').content    = _catUrl;

    /* Mark active nav */
    document.querySelectorAll('.masthead__nav-item').forEach(a => {
      const url = new URL(a.href, location.href);
      if (url.searchParams.get('cat') === cat) a.classList.add('is-active');
    });

    /* Category header */
    const header = document.getElementById('cat-header');
    header.innerHTML = `
<div>
  <span class="kicker">RUBRIKA</span>
  <h1 class="h-display" style="margin:6px 0 0;font-size:64px;">${escHtml(cat || 'Të gjitha lajmet')}</h1>
  ${articles.length > 0 ? `<p class="deck" style="margin-top:8px;max-width:62ch;">${articles.length} artikuj të publikuar.</p>` : ''}
</div>`;

    const articlesEl = document.getElementById('cat-articles');

    if (articles.length === 0) {
      articlesEl.innerHTML = `<p style="font-family:var(--font-sans);color:var(--ink-3);padding:40px 0;">Asnjë artikull i gjetur për këtë rubrikë.</p>`;
    } else {
      /* Lead (banner) story */
      const lead = articles[0];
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
      articlesEl.appendChild(leadEl);

      /* 2-up grid for articles 2-3 */
      if (articles.length > 1) {
        const grid = document.createElement('div');
        grid.className = 'grid-2';
        grid.style.marginTop = '32px';
        articles.slice(1, 3).forEach(a => grid.appendChild(buildCard(a)));
        articlesEl.appendChild(grid);
      }

      /* List-style for the rest */
      if (articles.length > 3) {
        const list = document.createElement('div');
        list.style.marginTop = '32px';
        list.style.display = 'flex';
        list.style.flexDirection = 'column';
        list.style.gap = '16px';
        articles.slice(3).forEach(a => list.appendChild(buildListCard(a)));
        articlesEl.appendChild(list);
      }

      /* Load more button */
      const loadMore = document.createElement('div');
      loadMore.style.cssText = 'display:flex;justify-content:center;margin-top:48px;';
      loadMore.innerHTML = `<button type="button" class="btn btn--ghost">Ngarko më shumë lajme</button>`;
      loadMore.querySelector('button').addEventListener('click', () => {
        loadMore.innerHTML = '<p class="meta" style="color:var(--ink-3)">Nuk ka më lajme.</p>';
      });
      articlesEl.appendChild(loadMore);
    }

    /* Most-read rail */
    const mrLabel = document.getElementById('most-read-label');
    mrLabel.textContent = cat ? 'Më të lexuarat — ' + cat : 'Më të lexuarat';
    const mostRead = document.getElementById('most-read');
    articles.slice(0, 5).forEach((a, i) => {
      const li = document.createElement('li');
      li.className = 'most-read__row';
      li.innerHTML = `<span class="most-read__num">${i + 1}</span><a href="${escHtml(articleHref(a.id))}" class="most-read__title">${escHtml(a.title)}</a>`;
      mostRead.appendChild(li);
    });
  } catch (e) { console.error('Shekulli render error:', e); }

  /* Pull fresh FB posts — reload category list if new articles arrive */
  window.ShekullDB.refreshFromAPI(function () { location.reload(); });
