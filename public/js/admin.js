/* Auth: the admin session is an HttpOnly cookie set by /api/admin/verify.
   Scripts never see it, and the password is never stored in the browser. */

/* Clean up the old scheme, which kept the raw password in sessionStorage */
try {
  sessionStorage.removeItem('shekulli_admin_token');
  sessionStorage.removeItem('shekulli_admin_session');
} catch (e) {}

function goToLogin() { location.replace('login?next=admin'); }

/* Page stays hidden (html.auth-pending) until the session is confirmed */
fetch('/api/admin/verify', { credentials: 'same-origin', cache: 'no-store' })
  .then(r => r.ok ? r.json() : null)
  .then(d => {
    if (d && d.authenticated) document.documentElement.classList.remove('auth-pending');
    else goToLogin();
  })
  .catch(goToLogin);

/* Same-origin fetch with the session cookie; an expired session sends you back to login */
async function adminFetch(url, opts = {}) {
  const res = await fetch(url, { ...opts, credentials: 'same-origin' });
  if (res.status === 401) { goToLogin(); throw new Error('Sesioni skadoi — hyni sërish.'); }
  return res;
}

async function logout() {
  try { await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' }); } catch (e) {}
  location.replace('login');
}

// Use window.ShekullDB directly so references are always live
function db() { return window.ShekullDB; }

function toast(msg, duration = 2800) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), duration);
}

async function handleFileUpload(input) {
  const file = input.files[0];
  if (!file) return;

  const btn = document.getElementById('upload-btn');
  btn.textContent = '⏳ Duke ngarkuar…';
  btn.disabled = true;

  try {
    const res = await adminFetch('/api/admin/upload?filename=' + encodeURIComponent(file.name), {
      method: 'POST',
      headers: { 'Content-Type': file.type },
      body: file,
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message);

    document.getElementById('f-photo').value = data.url;
    updatePhotoPreview(data.url);
    toast('✓ Foto u ngarkua!');
  } catch (err) {
    toast('❌ Gabim: ' + err.message);
  } finally {
    btn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg> Ngarko nga libraria';
    btn.disabled = false;
    input.value = '';
  }
}

function updatePhotoPreview(url) {
  const p = document.getElementById('photo-preview');
  const txt = document.getElementById('photo-placeholder-text');
  const safe = db().cssUrl(url);
  if (safe) {
    p.style.backgroundImage = "url('" + safe + "')";
    txt.style.display = 'none';
  } else {
    p.style.backgroundImage = '';
    txt.style.display = '';
  }
}

async function fixImages(event) {
  if (!confirm('Do you want to fix all broken images? This may take up to 30 seconds.')) return;
  const btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = '⏳ Duke rregulluar...';
  try {
    const r = await adminFetch('/api/admin/utils?action=fix-images', { method: 'POST' });
    const d = await r.json();
    alert(d.message || 'Done');
    loadArticles();
  } catch (e) {
    alert('Error: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '🖼 Rregullo fotot';
  }
}

function clearForm() {
  document.getElementById('edit-id').value = '';
  document.getElementById('f-title').value = '';
  document.getElementById('f-standfirst').value = '';
  document.getElementById('f-body').value = '';
  document.getElementById('f-author').value = '';
  document.getElementById('f-kicker').value = '';
  document.getElementById('f-photo').value = '';
  document.getElementById('f-category').value = 'Politikë';
  updatePhotoPreview('');
  document.getElementById('editor-mode-label').textContent = 'Artikull i ri';
}

async function publish() {
  const title = document.getElementById('f-title').value.trim();
  const body = document.getElementById('f-body').value.trim();
  if (!title) { toast('⚠ Titulli është i detyrueshëm.'); return; }
  if (!body) { toast('⚠ Teksti nuk mund të jetë bosh.'); return; }

  const rawId = document.getElementById('edit-id').value;
  // Preserve string IDs (e.g. fb_12345, rss_sport_...) — only coerce to number for new articles
  const id = rawId || Date.now();
  const cat = document.getElementById('f-category').value;
  const article = {
    id: rawId ? (isNaN(rawId) ? rawId : Number(rawId)) : Number(id),
    title,
    category: cat,
    kicker: document.getElementById('f-kicker').value.trim() || cat.toUpperCase(),
    standfirst: document.getElementById('f-standfirst').value.trim(),
    body,
    author: document.getElementById('f-author').value.trim() || 'Redaksia',
    photo: document.getElementById('f-photo').value.trim(),
    published: rawId ? (db().getArticles().find(a => String(a.id) === String(rawId))?.published || Date.now()) : Number(id),
  };

  const btn = document.querySelector('.btn--primary');
  btn.disabled = true;
  btn.textContent = '⏳ Duke ruajtur…';

  try {
    const res = await adminFetch('/api/admin/edit', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ article }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message);

    db().saveArticle(data.article || article); // update local cache with the server's cleaned copy
    toast('✓ Artikulli u ruajt!');
    clearForm();
    renderList();
  } catch (err) {
    toast('❌ Gabim: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg> Publiko';
  }
}

function editArticle(id) {
  const a = db().getArticles().find(x => String(x.id) === String(id));
  if (!a) return;
  document.getElementById('edit-id').value = a.id;
  document.getElementById('f-title').value = a.title;
  document.getElementById('f-standfirst').value = a.standfirst || '';
  document.getElementById('f-body').value = a.body || '';
  document.getElementById('f-author').value = a.author || '';
  document.getElementById('f-kicker').value = a.kicker || '';
  document.getElementById('f-photo').value = a.photo || '';
  document.getElementById('f-category').value = a.category;
  updatePhotoPreview(a.photo);
  document.getElementById('editor-mode-label').textContent = 'Redakto artikullin';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function removeArticle(id) {
  if (!confirm('Jeni i sigurt? Ky veprim nuk mund të kthehet prapa.')) return;
  try {
    const res = await adminFetch('/api/admin/delete?id=' + encodeURIComponent(id), { method: 'DELETE' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message);
    // Also remove from local cache so UI updates immediately
    db().deleteArticle(id);
    renderList();
    toast('✓ Artikulli u fshi.');
  } catch (err) {
    toast('❌ Gabim: ' + err.message);
  }
}

const CATS = ['Të gjitha', 'Politikë', 'Kosovë', 'Botë', 'Ekonomi', 'Sport', 'Kulturë', 'Opinion', 'Lajme'];
let activeFilter = 'Të gjitha';
let viewCounts = {};

async function loadViewCounts() {
  try {
    const res = await fetch('/api/views?all=true');
    const data = await res.json();
    viewCounts = data.views || {};
  } catch (_) {}
}

function renderFilterChips() {
  const bar = document.getElementById('cat-filters');
  bar.innerHTML = '';
  CATS.forEach(cat => {
    const btn = document.createElement('button');
    btn.className = 'cat-chip' + (cat === activeFilter ? ' active' : '');
    btn.textContent = cat;
    btn.onclick = () => { activeFilter = cat; renderFilterChips(); renderList(); };
    bar.appendChild(btn);
  });
}

function renderList() {
  const { getArticles, timeAgo, escHtml, articleHref } = db();
  const all = getArticles();
  const articles = activeFilter === 'Të gjitha' ? all : all.filter(a => a.category === activeFilter);
  document.getElementById('count').textContent = all.length;
  const list = document.getElementById('article-list');
  list.innerHTML = '';
  if (articles.length === 0) {
    list.innerHTML = '<p style="font-size:13px;color:var(--ink-3);padding:12px 0;">Asnjë artikull i gjetur.</p>';
    return;
  }
  articles.forEach(a => {
    const row = document.createElement('div');
    row.className = 'article-item';
    row.innerHTML = `
  <div>
    <div class="article-item__cat">${escHtml(a.category)}</div>
    <p class="article-item__title" data-action="edit">${escHtml(a.title)}</p>
    <div class="article-item__meta">${escHtml(a.author)} · ${timeAgo(a.published)}${viewCounts[String(a.id)] ? ' · <span style="color:var(--brand-red);font-weight:600;">' + (viewCounts[String(a.id)] >= 1000 ? (viewCounts[String(a.id)] / 1000).toFixed(1) + 'k' : viewCounts[String(a.id)]) + ' lexime</span>' : ''}</div>
  </div>
  <div class="article-item__actions">
    <a href="${escHtml(articleHref(a.id))}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm" title="Shiko">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
    </a>
    <button class="btn btn--ghost btn--sm" data-action="edit" title="Redakto">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
    </button>
    <button class="btn btn--danger btn--sm" data-action="delete" title="Fshi">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
    </button>
  </div>`;
    // Bind handlers in JS (no article data inside inline onclick strings)
    row.querySelectorAll('[data-action="edit"]').forEach(el => el.addEventListener('click', () => editArticle(a.id)));
    row.querySelector('[data-action="delete"]').addEventListener('click', () => removeArticle(a.id));
    list.appendChild(row);
  });
}

/* Event wiring (no inline on*= handlers — the CSP forbids inline script) */
document.getElementById('btn-fix-images').addEventListener('click', fixImages);
document.getElementById('btn-logout').addEventListener('click', logout);
document.getElementById('btn-clear').addEventListener('click', clearForm);
document.getElementById('btn-publish').addEventListener('click', publish);
document.getElementById('upload-btn').addEventListener('click', () => document.getElementById('f-photo-file').click());
document.getElementById('f-photo-file').addEventListener('change', (e) => handleFileUpload(e.target));
document.getElementById('f-photo').addEventListener('input', (e) => updatePhotoPreview(e.target.value));

window.addEventListener('load', () => {
  renderFilterChips();
  loadViewCounts().then(() => renderList());
  window.ShekullDB.refreshFromAPI(() => { loadViewCounts().then(() => renderList()); }, { fresh: true });
});
