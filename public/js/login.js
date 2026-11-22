/* Login page. The password is sent once to /api/admin/verify, which answers with an
   HttpOnly session cookie. The password itself is never stored in the browser. */

/* Clean up the old scheme, which kept the raw password in sessionStorage */
try {
  sessionStorage.removeItem('shekulli_admin_token');
  sessionStorage.removeItem('shekulli_admin_session');
} catch (e) {}

/* Only redirect to known internal pages — never to an arbitrary ?next= value
   (prevents open redirects and javascript: URLs running after login). */
const ALLOWED_NEXT = new Set(['admin']);
function nextPage() {
  const next = new URLSearchParams(location.search).get('next') || '';
  return ALLOWED_NEXT.has(next) ? next : 'admin';
}

/* Redirect to admin if a valid session cookie already exists */
fetch('/api/admin/verify', { credentials: 'same-origin', cache: 'no-store' })
  .then(r => r.ok ? r.json() : null)
  .then(d => { if (d && d.authenticated) location.replace(nextPage()); })
  .catch(() => {});

function shakeBox() {
  const box = document.querySelector('.login-box');
  box.style.transition = 'transform 0.06s';
  let i = 0;
  const dirs = [-6,6,-4,4,-2,2,0];
  const shake = setInterval(() => {
    box.style.transform = 'translateX(' + (dirs[i] || 0) + 'px)';
    if (++i >= dirs.length) { clearInterval(shake); box.style.transform = ''; }
  }, 60);
}

function showError(msg) {
  const err = document.getElementById('error');
  err.textContent = msg;
  err.classList.add('show');
}

async function doLogin(e) {
  e.preventDefault();
  const pw = document.getElementById('password');
  const btn = document.querySelector('.btn-login');

  btn.textContent = 'Duke kontrolluar…';
  btn.disabled = true;

  try {
    const res = await fetch('/api/admin/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Authorization': 'Bearer ' + pw.value },
    });

    if (res.ok) {
      pw.value = '';
      location.replace(nextPage());
      return;
    }
    if (res.status === 429) showError('Shumë tentativa. Prisni një minutë dhe provoni sërish.');
    else if (res.status === 401) showError('Fjalëkalimi është i gabuar. Provoni sërish.');
    else showError('Gabim në server. Provoni më vonë.');
    pw.value = '';
    pw.focus();
    shakeBox();
  } catch (networkErr) {
    showError('Gabim rrjeti. Kontrolloni lidhjen dhe provoni sërish.');
  } finally {
    btn.textContent = 'Hyni →';
    btn.disabled = false;
  }
}

document.getElementById('login-form').addEventListener('submit', doLogin);
