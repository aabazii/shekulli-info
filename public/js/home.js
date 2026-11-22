  try {
    const { getArticles, getArticlesByCategory, timeAgo, buildCard, escHtml, cssUrl, articleHref } = window.ShekullDB;


    const all = getArticles();
    const main = document.getElementById('main-content');

    /* ── If no articles yet, show a loading state and wait for API ── */
    if (all.length === 0) {
      main.innerHTML = `
  <div style="padding:60px 0;text-align:center;color:var(--ink-3);font-family:var(--font-sans);">
    <div style="font-size:32px;margin-bottom:12px;">🗞</div>
    <p style="font-size:15px;margin:0;">Duke ngarkuar lajmet nga Facebook…</p>
    <p style="font-size:12px;margin:8px 0 0;color:var(--ink-4);">Kontrolloni që serveri të jetë duke punuar.</p>
  </div>`;
      window.ShekullDB.refreshFromAPI(function () { location.reload(); });
      throw new Error('__NO_ARTICLES__'); // jump to catch (which we silence below)
    }

    /* Ticker — continuous scrolling marquee */
    const tickerWrap = document.getElementById('ticker-items');
    const track = document.createElement('div');
    track.className = 'ticker__track';

    const tickerPosts = all.slice(0, 8);
    function makeTickerItem(a) {
      const span = document.createElement('span');
      span.className = 'ticker__item';
      const t = new Date(a.published);
      const hh = String(t.getHours()).padStart(2, '0');
      const mm = String(t.getMinutes()).padStart(2, '0');
      span.innerHTML = `<a href="${escHtml(articleHref(a.id))}" style="color:inherit;text-decoration:none;"><span class="ticker__time">${hh}:${mm}</span> <span class="ticker__text">${escHtml(a.title)}</span></a>`;
      return span;
    }

    // Duplicate items so the loop is seamless
    [tickerPosts, tickerPosts].forEach(set =>
      set.forEach(a => track.appendChild(makeTickerItem(a)))
    );

    tickerWrap.appendChild(track);
    // Measure one set's pixel width after render, set exact scroll distance
    requestAnimationFrame(() => {
      const halfW = track.scrollWidth / 2;
      const speed = Math.max(30, halfW / 50); // ~50px/s
      track.style.setProperty('--ticker-dist', `-${halfW}px`);
      track.style.animationDuration = speed + 's';
    });

    /* Most-read rail */
    const mostRead = document.getElementById('most-read');
    function renderMostRead(articles) {
      mostRead.innerHTML = '';
      articles.slice(0, 5).forEach((a, i) => {
        const li = document.createElement('li');
        li.className = 'most-read__row';
        li.innerHTML = `<span class="most-read__num">${i + 1}</span><a href="${escHtml(articleHref(a.id))}" class="most-read__title">${escHtml(a.title)}</a>`;
        mostRead.appendChild(li);
      });
    }
    // Try to load real view counts; fall back to most recent
    fetch('/api/views?limit=5')
      .then(r => r.json())
      .then(({ ids }) => {
        if (!ids || ids.length < 3) return renderMostRead(all);
        const byId = Object.fromEntries(all.map(a => [a.id, a]));
        const viewed = ids.map(id => byId[id]).filter(Boolean);
        renderMostRead(viewed.length >= 3 ? viewed : all);
      })
      .catch(() => renderMostRead(all));

    function sectionStrip(cat) {
      return `<div class="section-strip">
  <h2 class="section-strip__title">${escHtml(cat)}</h2>
  <a class="section-strip__more" href="category?cat=${encodeURIComponent(cat)}">Të gjitha →</a>
</div>`;
    }

    function renderGrid(articles, count, size) {
      const div = document.createElement('div');
      div.className = size === 'lg' ? 'grid-2' : 'grid-3';
      articles.slice(0, count).forEach(a => div.appendChild(buildCard(a, size)));
      return div;
    }

    /* Lead story */
    const lead = all[0];
    if (lead) {
      const art = document.createElement('article');
      art.className = 'lead';
      art.innerHTML = `
  <a href="${escHtml(articleHref(lead.id))}" class="lead__photo" style="${cssUrl(lead.photo) ? "background-image:url('" + escHtml(cssUrl(lead.photo)) + "')" : 'background:linear-gradient(135deg,#1d2f55,#0b1830)'}">
    <span class="photo-placeholder">FOTO</span>
  </a>
  <div class="lead__copy">
    <span class="kicker kicker--ink">${escHtml(lead.kicker || String(lead.category || '').toUpperCase())}</span>
    <h1 class="lead__headline"><a href="${escHtml(articleHref(lead.id))}" style="color:inherit;text-decoration:none;">${escHtml(lead.title)}</a></h1>
    <p class="deck">${escHtml(lead.standfirst)}</p>
    <div class="lead__meta">
      <span class="meta">Nga <b style="color:var(--ink-1)">${escHtml(lead.author)}</b></span>
      <span class="meta">·</span>
      <span class="meta">${timeAgo(lead.published)}</span>
    </div>
  </div>`;
      main.appendChild(art);
    }

    /* Next stories as grid (skip lead) */
    if (all.length > 1) {
      const hr = document.createElement('hr');
      hr.className = 'rule';
      main.appendChild(hr);
      main.appendChild(renderGrid(all.slice(1, 4), 3, 'md'));
    }

    /* Section strips for each category that has articles */
    const cats = ['Politikë', 'Botë', 'Ekonomi', 'Kosovë', 'Sport', 'Kulturë', 'Opinion', 'Lajme'];
    cats.forEach(cat => {
      const catArticles = getArticlesByCategory(cat).filter(a => a.id !== lead?.id);
      if (catArticles.length === 0) return;
      main.insertAdjacentHTML('beforeend', sectionStrip(cat));
      main.appendChild(renderGrid(catArticles, 3, 'md'));
    });

  } catch (e) {
    if (e.message !== '__NO_ARTICLES__') {
      console.error(e);
      document.getElementById('main-content').innerHTML = '<p style="padding:40px 0;text-align:center;font-family:var(--font-sans);color:var(--ink-3);">Lajmet nuk u ngarkuan. Provoni përsëri.</p>';
    }
  }

  /* Pull from backend API and re-render if newer data arrives */
  window.ShekullDB.refreshFromAPI(function () { location.reload(); });

  /* ── Fixtures widget — rotating groups ───────────────────────── */
  (async function loadFixtures() {
    const el   = document.getElementById('fixtures-list');
    const head = document.getElementById('fixtures-head');
    if (!el) return;

    const GROUPS = [
      { label: 'Premier League · La Liga',    leagues: ['Premier League', 'La Liga'] },
      { label: 'Serie A · Bundesliga',         leagues: ['Serie A', 'Bundesliga'] },
    ];
    const ROTATE_MS = 5000;
    const esc = window.ShekullDB.escHtml;
    const tz = 'Europe/Tirane';

    function buildMatchRow(m, isLast) {
      const isLive  = ['IN_PLAY','PAUSED','LIVE'].includes(m.status);
      const isDone  = m.status === 'FINISHED';
      const hasScore = m.homeScore !== null && m.awayScore !== null;
      const d = new Date(m.utcDate);
      const isToday = d.toDateString() === new Date().toDateString();
      const dateStr = isToday
        ? d.toLocaleTimeString('sq-AL', { hour: '2-digit', minute: '2-digit', timeZone: tz })
        : d.toLocaleDateString('sq-AL', { day: 'numeric', month: 'short', timeZone: tz }) + ' ' +
          d.toLocaleTimeString('sq-AL', { hour: '2-digit', minute: '2-digit', timeZone: tz });

      let scoreHtml;
      if (isLive) {
        const elapsed = m.minute != null ? m.minute : Math.min(90, Math.max(1, Math.floor((Date.now() - new Date(m.utcDate).getTime()) / 60000)));
        const minuteTag = m.status === 'PAUSED'
          ? `<span style="margin-left:4px;font-size:9px;font-weight:700;color:#fff;background:var(--ink-3);border-radius:3px;padding:1px 4px;">HT</span>`
          : `<span style="margin-left:4px;font-size:9px;font-weight:700;color:#fff;background:var(--brand-red);border-radius:3px;padding:1px 4px;">${esc(elapsed)}'</span>`;
        scoreHtml = `<span style="color:var(--brand-red);font-weight:700;white-space:nowrap;">${esc(m.homeScore)}-${esc(m.awayScore)}${minuteTag}</span>`;
      } else if (isDone && hasScore) {
        scoreHtml = `<span style="color:var(--ink-2);font-weight:600;">${esc(m.homeScore)}-${esc(m.awayScore)}</span>`;
      } else {
        scoreHtml = `<span style="color:var(--ink-3);">${dateStr}</span>`;
      }

      return `<div style="display:flex;justify-content:space-between;align-items:center;font-family:var(--font-sans);font-size:12px;padding:6px 0;${!isLast ? 'border-bottom:1px solid var(--rule);' : ''}">
        <span style="${isLive ? 'font-weight:700;' : ''}">${esc(m.home)} v ${esc(m.away)}</span>
        ${scoreHtml}
      </div>`;
    }

    function buildGroupHtml(group, byLeague) {
      let html = '';
      group.leagues.forEach(league => {
        const games = byLeague[league];
        if (!games || games.length === 0) return;
        html += `<div style="font-family:var(--font-sans);font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--ink-3);padding:10px 0 4px;">${esc(league)}</div>`;
        games.forEach((m, i) => { html += buildMatchRow(m, i === games.length - 1); });
      });
      return html;
    }

    try {
      const res     = await fetch('/api/fixtures');
      const data    = await res.json();
      const matches = data.matches || [];

      const byLeague = {};
      matches.forEach(m => {
        if (!byLeague[m.league]) byLeague[m.league] = [];
        byLeague[m.league].push(m);
      });

      // Pre-build both group panels
      const panels = GROUPS.map(g => buildGroupHtml(g, byLeague));
      const hasContent = panels.some(p => p.length > 0);

      if (!hasContent) {
        el.innerHTML = '<div style="font-family:var(--font-sans);font-size:12px;color:var(--ink-3);padding:8px 0;">Nuk ka ndeshje sot.</div>';
        return;
      }

      // Inject fade style once
      if (!document.getElementById('fix-fade-style')) {
        const s = document.createElement('style');
        s.id = 'fix-fade-style';
        s.textContent = '#fixtures-list{transition:opacity .35s ease;}#fixtures-list.fading{opacity:0;}';
        document.head.appendChild(s);
      }

      let current = 0;

      function showGroup(idx) {
        const panel = panels[idx];
        if (!panel) return;
        el.classList.add('fading');
        setTimeout(() => {
          el.innerHTML = panel || '<div style="font-family:var(--font-sans);font-size:12px;color:var(--ink-3);padding:8px 0;">Nuk ka ndeshje.</div>';
          if (head) head.textContent = GROUPS[idx].label;
          el.classList.remove('fading');
        }, 350);
      }

      showGroup(0);
      setInterval(() => {
        current = (current + 1) % GROUPS.length;
        showGroup(current);
      }, ROTATE_MS);

    } catch (e) {
      el.innerHTML = '<div style="font-family:var(--font-sans);font-size:12px;color:var(--ink-3);padding:8px 0;">Ndeshjet nuk u ngarkuan.</div>';
    }
  })();
