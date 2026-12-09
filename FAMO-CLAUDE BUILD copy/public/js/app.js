/* FAMO Inventory & Borrowing System — SPA frontend */
'use strict';

const state = { user: null, items: [], categories: [], notifUnRead: 0 };
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.data = data; // carries { fields: {...} } for per-field form errors
    throw err;
  }
  return data;
}

function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.style.display = 'none'), ms);
}

const STATUS_LABEL = {
  pending: 'Pending', approved: 'Approved', rejected: 'Rejected',
  borrowed: 'Borrowed', returned: 'Returned', cancelled: 'Cancelled', overdue: 'Overdue',
};
function tag(status) {
  return `<span class="tag t-${status}">${STATUS_LABEL[status] || esc(status)}</span>`;
}
function stockTag(it) {
  if (it.available_qty <= 0) return '<span class="stock out">Out of stock</span>';
  if (it.available_qty <= 2) return `<span class="stock low">${it.available_qty} left</span>`;
  return `<span class="stock ok">${it.available_qty} available</span>`;
}

// ---------- shell ----------
// Reset any open slide-down menu when a new page is rendered (the dashboard
// header element itself persists across routes).
function closeMenus() {
  document.body.classList.remove('menu-open');
  $$('.mobile-menu.open').forEach((m) => {
    m.classList.remove('open');
    m.setAttribute('aria-hidden', 'true');
  });
  $$('.nav-toggle[aria-expanded="true"]').forEach((b) => {
    b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-label', 'Open menu');
  });
  $$('.nav-scrim.show').forEach((s) => s.classList.remove('show'));
}

function shell(content) {
  closeMenus();
  $('#app').style.display = '';
  document.getElementById('landing-root')?.remove();
  $('#app').innerHTML = content;
  window.scrollTo(0, 0);
}
// Guest pages (landing, register, login) render outside <main id="app"> so they
// use the full viewport width — #app is the authenticated app container.
function darkShell(html) {
  closeMenus();
  const app = $('#app');
  app.innerHTML = '';
  app.style.display = 'none';
  let root = document.getElementById('landing-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'landing-root';
    document.body.appendChild(root);
  }
  root.innerHTML = html;
  window.scrollTo(0, 0);
}

// Shared accessible hamburger/drawer behaviour for any header that uses the
// .nav-toggle + .mobile-menu markup (landing, auth pages, and dashboard).
function setupMenu(scope = document) {
  const btn = scope.querySelector('.nav-toggle');
  const menu = scope.querySelector('.mobile-menu');
  if (!btn || !menu || btn.dataset.menuInit) return;
  btn.dataset.menuInit = '1';
  const scrim = scope.querySelector('.nav-scrim') || document.querySelector('.nav-scrim');
  const setOpen = (open) => {
    menu.classList.toggle('open', open);
    menu.setAttribute('aria-hidden', open ? 'false' : 'true');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    if (scrim) scrim.classList.toggle('show', open);
    document.body.classList.toggle('menu-open', open);
  };
  btn.onclick = () => setOpen(btn.getAttribute('aria-expanded') !== 'true');
  // close when a link or button inside the panel is used
  menu.addEventListener('click', (e) => { if (e.target.closest('a, button')) setOpen(false); });
  if (scrim) scrim.onclick = () => setOpen(false);
  const onKey = (e) => {
    if (!menu.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (e.key === 'Escape' && menu.classList.contains('open')) {
      setOpen(false);
      btn.focus();
    }
  };
  document.addEventListener('keydown', onKey);
  // close when clicking anywhere outside the panel or toggle
  const onDocClick = (e) => {
    if (!menu.isConnected) { document.removeEventListener('click', onDocClick); return; }
    if (!menu.classList.contains('open')) return;
    if (menu.contains(e.target) || btn.contains(e.target)) return;
    setOpen(false);
  };
  document.addEventListener('click', onDocClick);
  // never leave the page scroll-locked after resizing to a wide viewport
  const mq = window.matchMedia('(min-width:768px)');
  const onChange = () => { if (mq.matches && menu.classList.contains('open')) setOpen(false); };
  if (mq.addEventListener) mq.addEventListener('change', onChange); else mq.addListener(onChange);
}

function header() {
  const hdr = $('#hdr');
  if (!state.user) { hdr.style.display = 'none'; document.body.classList.remove('menu-open'); return; }
  hdr.style.display = '';
  $('#hdr-name').textContent = state.user.full_name;
  $('#hdr-sub').textContent = state.user.school_id + (state.user.role === 'admin' ? ' · FMO Staff' : state.user.role === 'faculty' ? ' · Faculty' : ' · Student');
  const role = state.user.role.toUpperCase();
  $$('[data-role-chip]', hdr).forEach((el) => { el.textContent = role; });
  setupMenu(hdr);
  // The header contains desktop and mobile copies of the bell/logout controls.
  $$('[data-bell]', hdr).forEach((b) => {
    b.onclick = () => { location.hash = '#/notifications'; };
  });
  $$('[data-logout]', hdr).forEach((b) => {
    b.onclick = async () => {
      await api('/auth/logout', { method: 'POST' }).catch(() => {});
      state.user = null; location.hash = '#/'; route();
    };
  });
  refreshBell();
}
async function refreshBell() {
  if (!state.user) return;
  try {
    const { unread } = await api('/notifications');
    state.notifUnRead = unread;
    $$('[data-bell-count]').forEach((b) => {
      b.style.display = unread ? 'grid' : 'none';
      b.textContent = unread;
    });
  } catch {}
}

// Shared guest header: brand on the far left, centred nav, and a pinned
// Log in + hamburger zone on the far right. The mobile panel duplicates the
// links/action so the header bar itself never shifts.
function publicHeader({ auth = false } = {}) {
  const links = `
    <ul class="nav-links">
      <li><a href="#features">Features</a></li>
      <li><a href="#how">How it works</a></li>
      <li><a href="#rules">Borrowing rules</a></li>
    </ul>`;
  return `
  <header class="site-header on-dark">
    <div class="header-inner">
      <a class="brand" href="${auth ? '#/' : '#top'}">
        <span class="brand-badge">FAMO</span>
        <span class="brand-name">PUP Maragondon</span>
      </a>
      ${auth ? '' : `<nav class="header-nav" aria-label="Primary">${links}</nav>`}
      <div class="header-actions">
        <a class="btn btn-primary btn-login" href="#/login">Log in</a>
        <button class="nav-toggle" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="mobile-menu">
          <span class="bar"></span><span class="bar"></span><span class="bar"></span>
        </button>
      </div>
    </div>
    <div class="mobile-menu" id="mobile-menu" aria-hidden="true">
      ${auth ? '' : `<nav aria-label="Mobile">${links}</nav>`}
      <a class="btn btn-primary btn-login" href="#/login">Log in</a>
    </div>
  </header>
  <div class="nav-scrim" aria-hidden="true"></div>`;
}

// ---------- landing page (guest view) ----------
function landingView() {
  darkShell(`
<div class="landing" id="top">
  ${publicHeader()}

  <div class="hero">
    <div class="wrap">
      <div>
        <h1>Borrow office equipment without the paperwork.</h1>
        <p class="lead">Check what is available, send a request, and follow it from approval to return. For the PUP Maragondon Facility Management Office.</p>
        <div class="cta">
          <a class="btn btn-accent" href="#/login">Log in with school ID</a>
          <a class="btn btn-outline" href="#/register">Create an account</a>
        </div>
        <p class="fine">Open to faculty and students of PUP Maragondon.</p>
      </div>

      <div class="panel" aria-label="Example of the borrowing system">
        <h2>Items you can request today</h2>
        <ul class="stock">
          <li><b>Projector</b><span class="pill ok">5 available</span></li>
          <li><b>Extension cord</b><span class="pill low">2 available</span></li>
          <li><b>Folding table</b><span class="pill out">Out of stock</span></li>
        </ul>
        <div class="track">
          <h2>Your request</h2>
          <ol class="steps">
            <li class="done">Pending</li>
            <li class="done">Approved</li>
            <li>Borrowed</li>
            <li>Returned</li>
          </ol>
        </div>
      </div>
    </div>
  </div>

  <section id="features">
    <div class="wrap">
      <div class="section-head">
        <h2 class="title">One system for borrowers and the FMO staff</h2>
        <p class="sub">Borrowers handle requests online. Admins keep stock accurate from release to return.</p>
      </div>
      <div class="roles">
        <article class="role">
          <h3>Faculty and students</h3>
          <p class="who">Log in with your school ID.</p>
          <ul>
            <li>Browse items and see how many are available</li>
            <li>Submit a request with items, quantity, purpose, date needed, and return date</li>
            <li>Track status, and cancel while it is still pending</li>
            <li>View your borrowing history and due dates</li>
            <li>Get notified when requests are approved, rejected, or overdue</li>
          </ul>
        </article>
        <article class="role admin">
          <h3>Admin</h3>
          <p class="who">Manage inventory and every request.</p>
          <ul>
            <li>Manage items, categories, and stock</li>
            <li>Approve or reject requests, with a reason</li>
            <li>Release items and record their condition</li>
            <li>Receive returns, including partial, damaged, or lost items</li>
            <li>Manage user accounts and block borrowers with unreturned items</li>
            <li>View the dashboard and export reports</li>
          </ul>
        </article>
      </div>
    </div>
  </section>

  <section class="flow" id="how">
    <div class="wrap">
      <h2 class="title">From request to return in five steps</h2>
      <ol>
        <li><b>Request</b><span>You submit a request. Status: Pending.</span></li>
        <li><b>Review</b><span>The admin approves or rejects it.</span></li>
        <li><b>Release</b><span>You claim the items. Status: Borrowed.</span></li>
        <li><b>Return</b><span>The admin checks the items. Status: Returned.</span></li>
        <li class="alert"><b>Overdue</b><span>Anything past the due date is flagged.</span></li>
      </ol>
    </div>
  </section>

  <section id="rules">
    <div class="wrap rules">
      <div>
        <h2 class="title">Borrowing rules</h2>
        <ul>
          <li>Students provide the subject or activity and the faculty member in charge.</li>
          <li>Faculty can borrow for longer periods.</li>
          <li>Each item has a maximum quantity and number of days.</li>
          <li>You cannot send new requests while you have overdue items.</li>
        </ul>
      </div>
      <div>
        <h2 class="title" style="font-size:1.4rem;margin-bottom:16px">How stock changes</h2>
        <div class="tablebox">
          <table>
            <thead><tr><th>Action</th><th>Effect on available stock</th></tr></thead>
            <tbody>
              <tr><td>Request approved</td><td>Reserved for those dates</td></tr>
              <tr><td>Items released</td><td>Marked as borrowed</td></tr>
              <tr><td>Returned in good condition</td><td>Added back</td></tr>
              <tr><td>Returned damaged</td><td>Moved to under repair</td></tr>
              <tr><td>Lost</td><td>Deducted from total stock</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </section>

  <section class="final">
    <div class="wrap">
      <h2 class="title">Need equipment for your class or event?</h2>
      <p class="sub">Log in to see what is available and send your request.</p>
      <div class="cta">
        <a class="btn btn-accent" href="#/login">Log in</a>
        <a class="btn btn-outline" href="#/register">Register here</a>
      </div>
    </div>
  </section>

  <footer>
    <div class="wrap">
      <span>Polytechnic University of the Philippines, Maragondon</span>
      <span>Facility Management Office Inventory &amp; Borrowing System</span>
    </div>
  </footer>
</div>`);

  // mobile menu (slide-down drawer): accessible open/close
  setupMenu($('.landing'));
}

// Login page — same split-panel layout as the registration page.
// opts: { error: string, schoolId: string }
function loginView(opts = {}) {
  darkShell(`
<div class="auth-page">
${publicHeader({ auth: true })}
<div class="auth-split auth-login">
  <aside class="auth-brand">
    <div class="auth-brand-body">
      <h1>Welcome back to the FMO borrowing system</h1>
      <p>Log in with your school ID to request equipment and track your borrowings.</p>
      <ol class="auth-steps">
        <li class="done">Pending</li>
        <li class="done">Approved</li>
        <li>Borrowed</li>
        <li>Returned</li>
      </ol>
      <ul class="auth-benefits">
        <li>Browse available equipment and supplies</li>
        <li>Follow every request from approval to return</li>
        <li>Get notified about due dates and overdue items</li>
      </ul>
    </div>
    <span class="auth-brand-foot">Facility Management Office · Inventory &amp; Borrowing System</span>
  </aside>

  <main class="auth-form-panel">
    <div class="auth-card">
      <a class="auth-back" href="#/">← Back to home</a>
      <h2>Log in</h2>
      <p>Use your school ID and password.</p>
      ${opts.error ? `<p class="field-err" role="alert">${esc(opts.error)}</p>` : ''}
      <form id="login-form" class="auth-form">
        <label for="login-school">School ID</label>
        <input id="login-school" name="school_id" placeholder="e.g. 2023-1001 or admin" autocomplete="username" required value="${esc(opts.schoolId || '')}">
        <label for="login-password">Password</label>
        <input id="login-password" name="password" type="password" autocomplete="current-password" required>
        <button class="btn btn-accent" type="submit" id="login-submit">Log in</button>
      </form>
      <p class="auth-foot">No account? <a href="#/register">Register here</a></p>
    </div>
  </main>
</div>
</div>`);

  setupMenu($('.auth-page'));

  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = $('#login-submit');
    btn.disabled = true;
    try {
      const { user } = await api('/auth/login', {
        method: 'POST',
        body: { school_id: f.get('school_id'), password: f.get('password') },
      });
      state.user = user;
      header();
      const target = user.role === 'admin' ? '#/admin' : '#/';
      if (location.hash === target) route(); else location.hash = target;
    } catch (err) {
      loginView({ error: err.message, schoolId: f.get('school_id') });
    } finally {
      btn.disabled = false;
    }
  };
}

// opts: { values: {...}, errors: {field: msg}, role: 'student'|'faculty' }
async function registerView(opts = {}) {
  const values = opts.values || {};
  const errors = opts.errors || {};
  let role = opts.role || 'student';
  const { departments } = await api('/auth/departments').catch(() => ({ departments: [] }));

  const ferr = (name) => errors[name] ? `<p class="field-err" role="alert">${esc(errors[name])}</p>` : '';
  const val = (name) => esc(values[name] ?? '');

  darkShell(`
<div class="auth-page">
${publicHeader({ auth: true })}
<div class="auth-split auth-register">
  <aside class="auth-brand">
    <div class="auth-brand-body">
      <h1>Create your borrower account</h1>
      <p>Borrower registration for PUP Maragondon faculty and students.</p>
      <ol class="auth-steps">
        <li class="done">Pending</li>
        <li class="done">Approved</li>
        <li>Borrowed</li>
        <li>Returned</li>
      </ol>
      <ul class="auth-benefits">
        <li>Browse available equipment and supplies</li>
        <li>Send and track borrow requests online</li>
        <li>Get notified when requests are approved, rejected, or overdue</li>
      </ul>
    </div>
    <span class="auth-brand-foot">Facility Management Office · Inventory &amp; Borrowing System</span>
  </aside>

  <main class="auth-form-panel">
    <div class="auth-card">
      <a class="auth-back" href="#/">← Back to home</a>
      <h2>Create account</h2>
      <p>Borrower registration for PUP Maragondon faculty and students.</p>
      ${opts.error && !Object.keys(errors).length ? `<p class="field-err" role="alert">${esc(opts.error)}</p>` : ''}
      <form id="reg-form" class="auth-form" novalidate>
        <label>I am a…</label>
        <div class="roles">
          <button type="button" class="role ${role === 'student' ? 'sel' : ''}" data-role="student"><span>🎓</span>Student</button>
          <button type="button" class="role ${role === 'faculty' ? 'sel' : ''}" data-role="faculty"><span>👨‍🏫</span>Faculty</button>
        </div>
        <input type="hidden" name="role" value="${role}">
        ${ferr('role')}

        <div>
          <label for="school_id" id="school-id-label">${role === 'faculty' ? 'Faculty ID' : 'Student ID'}</label>
          <input id="school_id" name="school_id" required placeholder="e.g. ${role === 'faculty' ? 'FAC-0001' : '2023-1001'}" value="${val('school_id')}">
          ${ferr('school_id')}
        </div>

        <div class="field-grid cols-3">
          <div>
            <label for="last_name">Last name</label>
            <input id="last_name" name="last_name" required placeholder="e.g. Dela Cruz" value="${val('last_name')}">
            ${ferr('last_name')}
          </div>
          <div>
            <label for="first_name">First name</label>
            <input id="first_name" name="first_name" required placeholder="e.g. Juan" value="${val('first_name')}">
            ${ferr('first_name')}
          </div>
          <div>
            <label for="middle_name">Middle name <small style="color:var(--muted);font-weight:400">(optional)</small></label>
            <input id="middle_name" name="middle_name" placeholder="e.g. Miguel" value="${val('middle_name')}">
            ${ferr('middle_name')}
          </div>
        </div>

        <div class="field-grid cols-2">
          <div>
            <label for="department_id">Department</label>
            <select id="department_id" name="department_id" required>
              <option value="">Select your department</option>
              ${departments.map(d => `<option value="${d.id}" ${String(d.id) === String(values.department_id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
            </select>
            ${ferr('department_id')}
          </div>
          <div id="year-wrap" style="display:${role === 'student' ? 'block' : 'none'}">
            <label for="year_level">Year level</label>
            <input id="year_level" name="year_level" type="number" min="1" max="6" step="1" placeholder="e.g. 3" value="${val('year_level')}">
            ${ferr('year_level')}
          </div>
        </div>

        <div class="field-grid cols-2">
          <div>
            <label for="password">Password <small style="color:var(--muted);font-weight:400">(min. 6 characters)</small></label>
            <input id="password" name="password" type="password" required minlength="6" autocomplete="new-password">
            ${ferr('password')}
          </div>
          <div>
            <label for="confirm_password">Confirm password</label>
            <input id="confirm_password" name="confirm_password" type="password" required minlength="6" autocomplete="new-password">
            ${ferr('confirm_password')}
          </div>
        </div>

        <button class="btn btn-accent" type="submit">Register</button>
        <p class="auth-foot">Already have an account? <a href="#/login">Log in</a></p>
      </form>
    </div>
  </main>
</div>
</div>`);

  setupMenu($('.auth-page'));

  const syncRole = (r) => {
    role = r;
    $('input[name=role]').value = r;
    $('#year-wrap').style.display = r === 'student' ? 'block' : 'none';
    $('#year_level').required = r === 'student';
    // The identifier is a student number or a faculty ID depending on role.
    $('#school-id-label').textContent = r === 'faculty' ? 'Faculty ID' : 'Student ID';
    $('#school_id').placeholder = r === 'faculty' ? 'e.g. FAC-0001' : 'e.g. 2023-1001';
  };
  $$('.role').forEach(btn => btn.onclick = () => {
    $$('.role').forEach(b => b.classList.remove('sel'));
    btn.classList.add('sel');
    syncRole(btn.dataset.role);
  });
  syncRole(role);

  $('#reg-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = {
      school_id: f.get('school_id'), role: f.get('role'),
      last_name: f.get('last_name'), first_name: f.get('first_name'),
      middle_name: f.get('middle_name') || null,
      department_id: f.get('department_id') || null,
      year_level: role === 'student' ? f.get('year_level') : null,
      password: f.get('password'), confirm_password: f.get('confirm_password'),
    };
    try {
      const { user } = await api('/auth/register', { method: 'POST', body });
      state.user = user; header();
      const target = '#/';
      if (location.hash === target) route(); else location.hash = target;
    } catch (err) {
      // Keep entered values (except passwords) and show per-field errors.
      const keep = { ...body };
      delete keep.password; delete keep.confirm_password;
      registerView({ values: keep, errors: err.data?.fields || {}, error: err.message, role });
    }
  };
}
function $$(s, el = document) { return [...el.querySelectorAll(s)]; }

// ---------- borrower views ----------
const borrowerTabs = (active) => `
  <div class="tabs tabs-borrower">
    <a href="#/" class="${active === 'catalog' ? 'on' : ''}">Item Catalog</a>
    <a href="#/request/new" class="${active === 'new' ? 'on' : ''}">New Request</a>
    <a href="#/requests" class="${active === 'requests' ? 'on' : ''}">My Requests</a>
    <a href="#/history" class="${active === 'history' ? 'on' : ''}">History</a>
  </div>`;

async function catalogView() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const cat = params.get('cat') || '';
  const q = params.get('q') || '';
  const qs = new URLSearchParams();
  if (cat) qs.set('category_id', cat);
  if (q) qs.set('q', q);
  const [{ items }, { categories }] = await Promise.all([
    api('/items?' + qs), api('/categories')]);
  state.items = items; state.categories = categories;

  shell(`
  <div class="ban"><h1>Item Catalog</h1><p>Browse office equipment and supplies. Available counts update live as requests are approved and returned.</p></div>
  ${borrowerTabs('catalog')}
  <form class="fb" id="cat-filter">
    <input class="grow" name="q" placeholder="Search items…" value="${esc(q)}">
    <select name="cat"><option value="">All categories</option>
      ${categories.map(c => `<option value="${c.id}" ${String(c.id) === cat ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
    </select>
    <button class="b" type="submit">Filter</button>
  </form>
  <div class="grid">
    ${items.map(it => `
      <div class="item-card">
        <span class="cat">${esc(it.category)}</span>
        <h3>${esc(it.name)}</h3>
        <div class="mu">${esc(it.description || '')}</div>
        <div class="mu">Max ${it.max_qty_per_request}/request · up to ${it.max_borrow_days} days</div>
        ${stockTag(it)}
        <div class="actions"><a class="b sm" href="#/request/new?item=${it.id}">Request</a></div>
      </div>`).join('') || '<div class="empty">No items match your filters.</div>'}
  </div>`);
  $('#cat-filter').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    location.hash = '#/?' + new URLSearchParams({ ...(f.get('q') ? { q: f.get('q') } : {}), ...(f.get('cat') ? { cat: f.get('cat') } : {}) });
  };
}

async function requestFormView() {
  const preselect = new URLSearchParams(location.hash.split('?')[1] || '').get('item');
  const [{ items }, { categories }] = await Promise.all([api('/items'), api('/categories')]);
  const isStudent = state.user.role === 'student';

  shell(`
  <div class="ban"><h1>New Borrow Request</h1><p>Requests go to the FMO for approval. You'll be notified at each step.</p></div>
  ${borrowerTabs('new')}
  <form id="req-form" class="card">
    <h3>Items</h3>
    <div id="lines"></div>
    <button type="button" class="b s sm" id="add-line">+ Add item</button>
    <h3 style="margin-top:1rem">Details</h3>
    <label>Purpose <span class="mu">(what will the items be used for?)</span></label>
    <input name="purpose" required maxlength="500" placeholder="e.g. Thesis oral defense setup">
    ${isStudent ? `
    <div class="row">
      <div><label>Subject / Activity *</label><input name="subject" required maxlength="150" placeholder="e.g. CS 201"></div>
      <div><label>Faculty in Charge *</label><input name="faculty_in_charge" required maxlength="150" placeholder="Name of faculty member"></div>
    </div>` : `
    <div class="row">
      <div><label>Subject / Activity</label><input name="subject" maxlength="150"></div>
      <div><label>Faculty in Charge</label><input name="faculty_in_charge" maxlength="150"></div>
    </div>`}
    <div class="row">
      <div><label>Date needed</label><input name="date_needed" type="date" required></div>
      <div><label>Return date</label><input name="return_date" type="date" required></div>
    </div>
    <p class="mu">Students: up to 7 days · Faculty: up to 30 days (item limits may be shorter).</p>
    <div class="actions"><button class="b" type="submit">Submit request</button>
      <a class="b s" href="#/">Cancel</a></div>
  </form>`);

  const linesEl = $('#lines');
  const lendable = items.filter(i => i.available_qty > 0);
  function addLine(itemId) {
    const div = document.createElement('div');
    div.className = 'qty-row';
    div.innerHTML = `
      <select class="it" required>
        <option value="">— select item —</option>
        ${lendable.map(i => `<option value="${i.id}" ${String(i.id) === String(itemId) ? 'selected' : ''}>
          ${esc(i.name)} (${i.category}) — ${i.available_qty} avail, max ${i.max_qty_per_request}/req</option>`).join('')}
      </select>
      <input class="qt" type="number" min="1" value="1" required>
      <button type="button" class="b s sm rm">✕</button>`;
    div.querySelector('.rm').onclick = () => div.remove();
    linesEl.appendChild(div);
  }
  addLine(preselect || lendable[0]?.id);
  $('#add-line').onclick = () => addLine();

  $('#req-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const items = $$('.qty-row', linesEl).map(r => ({
      item_id: Number(r.querySelector('.it').value),
      quantity: Number(r.querySelector('.qt').value),
    })).filter(i => i.item_id);
    try {
      const { id } = await api('/requests', { method: 'POST', body: {
        items, purpose: f.get('purpose'), subject: f.get('subject') || null,
        faculty_in_charge: f.get('faculty_in_charge') || null,
        date_needed: f.get('date_needed'), return_date: f.get('return_date') } });
      toast('Request submitted!');
      location.hash = `#/requests/${id}`;
    } catch (err) { toast(err.message, 5000); }
  };
}

const REQ_FILTERS = [['', 'All'], ['pending', 'Pending'], ['approved', 'Approved'],
  ['borrowed', 'Borrowed'], ['overdue', 'Overdue'], ['returned', 'Returned'],
  ['rejected', 'Rejected'], ['cancelled', 'Cancelled']];

async function myRequestsView() {
  const filter = (location.hash.split('?')[1] || '').replace('status=', '');
  const qs = filter && filter !== 'All' ? `?status=${filter}` : '';
  const { requests } = await api('/requests' + qs);
  shell(`
  <div class="ban"><h1>My Requests</h1><p>Track your borrow requests from submission to return.</p></div>
  ${borrowerTabs('requests')}
  <div class="tabs">${REQ_FILTERS.map(([v, l]) =>
    `<a href="#/requests${v ? '?status=' + v : ''}" class="${(filter || '') === v ? 'on' : ''}">${l}</a>`).join('')}</div>
  <div class="card"><div class="tw"><table>
    <tr><th>#</th><th>Purpose</th><th>Dates</th><th>Items</th><th>Status</th><th></th></tr>
    ${requests.map(r => `<tr>
      <td>${r.id}</td><td>${esc(r.purpose)}</td>
      <td class="mu">${fmtDate(r.date_needed)} → ${fmtDate(r.return_date)}</td>
      <td>${r.item_count}</td><td>${tag(r.status)}</td>
      <td><a class="b s sm" href="#/requests/${r.id}">View</a></td></tr>`).join('')
      || '<tr><td colspan="6" class="empty">No requests yet.</td></tr>'}
  </table></div></div>`);
}

async function requestDetailView(id) {
  const { request: r } = await api(`/requests/${id}`);
  const flow = ['pending', 'approved', 'borrowed', 'returned'];
  const curIdx = r.status === 'overdue' ? 2 : flow.indexOf(r.status);
  const canCancel = r.status === 'pending';

  shell(`
  <div class="ban"><h1>Request #${r.id}</h1><p>${esc(r.purpose)}</p></div>
  ${borrowerTabs('requests')}
  <div class="card">
    <div class="hb">${tag(r.status)}
      <span class="mu">Submitted ${new Date(r.created_at).toLocaleString()}</span>
      <span class="grow"></span>
      ${canCancel ? '<button class="b er sm" id="cancel">Cancel request</button>' : ''}
    </div>
    <div class="steps">${flow.map((s, i) =>
      `<span class="${i <= curIdx && curIdx >= 0 ? 'done' : ''}">${STATUS_LABEL[s]}</span>`).join('')}
      ${r.status === 'rejected' ? '<span class="done" style="background:var(--er)">Rejected</span>' : ''}
      ${r.status === 'cancelled' ? '<span>Cancelled</span>' : ''}
    </div>
    ${r.rejection_reason ? `<div class="card" style="border-color:var(--er)"><b>Rejection reason:</b> ${esc(r.rejection_reason)}</div>` : ''}
    <dl class="kv">
      <dt>Date needed</dt><dd>${fmtDate(r.date_needed)}</dd>
      <dt>Return by</dt><dd>${fmtDate(r.return_date)}</dd>
      ${r.subject ? `<dt>Subject / Activity</dt><dd>${esc(r.subject)}</dd>` : ''}
      ${r.faculty_in_charge ? `<dt>Faculty in charge</dt><dd>${esc(r.faculty_in_charge)}</dd>` : ''}
    </dl>
    <h3 style="margin-top:1rem">Items</h3>
    <div class="tw"><table>
      <tr><th>Item</th><th>Category</th><th>Qty</th><th>Returned</th><th>Outstanding</th></tr>
      ${r.items.map(i => `<tr>
        <td>${esc(i.item_name)}</td><td class="mu">${esc(i.category)}</td>
        <td>${i.quantity}</td>
        <td class="mu">good ${i.returned_good} · damaged ${i.returned_damaged} · lost ${i.returned_lost}</td>
        <td><b>${i.remaining}</b></td></tr>`).join('')}
    </table></div>
    <p class="mu" style="margin-top:.6rem">Condition legend — good returns to stock · damaged goes to repair · lost is deducted.</p>
  </div>`);
  const c = $('#cancel');
  if (c) c.onclick = async () => {
    if (!confirm('Cancel this request?')) return;
    try { await api(`/requests/${r.id}/cancel`, { method: 'POST' }); toast('Request cancelled'); location.hash = '#/requests'; }
    catch (e) { toast(e.message, 5000); }
  };
}

async function historyView() {
  const { requests } = await api('/requests?history=1');
  shell(`
  <div class="ban"><h1>Borrowing History</h1><p>Your completed, rejected, and cancelled requests.</p></div>
  ${borrowerTabs('history')}
  <div class="card"><div class="tw"><table>
    <tr><th>#</th><th>Purpose</th><th>Dates</th><th>Items</th><th>Status</th><th>Details</th></tr>
    ${requests.map(r => `<tr>
      <td>${r.id}</td><td>${esc(r.purpose)}</td>
      <td class="mu">${fmtDate(r.date_needed)} → ${fmtDate(r.return_date)}</td>
      <td>${r.item_count}</td><td>${tag(r.status)}</td>
      <td><a class="b s sm" href="#/requests/${r.id}">View</a></td></tr>`).join('')
      || '<tr><td colspan="6" class="empty">No history yet.</td></tr>'}
  </table></div></div>`);
}

// ---------- notifications ----------
async function notificationsView() {
  const { notifications } = await api('/notifications');
  const ICON = { approved: '✅', rejected: '❌', released: '📤', returned: '📥', overdue: '⚠️', info: 'ℹ️' };
  shell(`
  <div class="ban"><h1>Notifications</h1><p>Approval, rejection, release, return, and overdue alerts.</p></div>
  <div class="card">
    <div class="hb"><span class="grow"></span>
      <button class="b s sm" id="read-all">Mark all read</button></div>
    ${notifications.map(n => `
      <div class="notif ${n.is_read ? '' : 'unread'}">
        <span class="ic">${ICON[n.type] || '🔔'}</span>
        <div class="grow"><div>${esc(n.message)}</div>
          <div class="mu">${new Date(n.created_at).toLocaleString()}</div></div>
        ${n.request_id ? `<a class="b s sm" href="#/requests/${n.request_id}">View</a>` : ''}
      </div>`).join('') || '<div class="empty">No notifications.</div>'}
  </div>`);
  $('#read-all').onclick = async () => {
    await api('/notifications/read-all', { method: 'POST' });
    refreshBell(); notificationsView();
  };
}

// ---------- admin views ----------
const adminTabs = (active) => `
  <div class="tabs tabs-admin">
    <a href="#/admin" class="${active === 'dash' ? 'on' : ''}">Dashboard</a>
    <a href="#/admin/inventory" class="${active === 'inv' ? 'on' : ''}">Inventory</a>
    <a href="#/admin/requests" class="${active === 'req' ? 'on' : ''}">Requests</a>
    <a href="#/admin/release" class="${active === 'rel' ? 'on' : ''}">Release &amp; Return</a>
    <a href="#/admin/users" class="${active === 'users' ? 'on' : ''}">Users</a>
    <a href="#/admin/reports" class="${active === 'reports' ? 'on' : ''}">Reports</a>
  </div>`;

async function adminDashboard() {
  const { stats, byStatus, recent, topItems } = await api('/admin/dashboard');
  const cards = [
    ['📦', 'Inventory Items', stats.items, 'var(--in)'],
    ['⏳', 'Pending Requests', stats.pending, 'var(--wn)'],
    ['🔄', 'Borrowed Out', stats.borrowed, 'var(--ac)'],
    ['⚠️', 'Overdue', stats.overdue, 'var(--er)'],
    ['👥', 'Borrower Accounts', stats.users, 'var(--ok)'],
    ['🔧', 'Low Stock Items', stats.low_stock, 'var(--mu)'],
  ];
  shell(`
  <div class="ban"><h1>FMO Dashboard</h1><p>Facility Management Office — inventory and borrowing overview.</p></div>
  ${adminTabs('dash')}
  <div class="stat-grid">${cards.map(([ic, l, n, c]) => `
    <div class="card sc"><span>${l}</span><b style="color:${c}">${n}</b><i>${ic}</i></div>`).join('')}
  </div>
  <div class="panel-grid">
    <div class="card"><h3>Requests by status</h3>
      ${byStatus.map(s => `<div class="au"><b>${tag(s.status)}</b> — ${s.n} request(s)</div>`).join('') || '<p class="mu">No requests yet.</p>'}
    </div>
    <div class="card"><h3>Most borrowed items</h3>
      ${topItems.map(t => `<div class="au">${esc(t.name)} — <b>${t.times_borrowed}</b> time(s)</div>`).join('') || '<p class="mu">No data yet.</p>'}
    </div>
    <div class="card"><h3>Recent requests</h3>
      ${recent.map(r => `<div class="au"><a href="#/admin/requests/${r.id}">#${r.id}</a> ${esc(r.borrower)} — ${tag(r.status)}
        <div class="mu">${fmtDate(r.date_needed)} → ${fmtDate(r.return_date)}</div></div>`).join('') || '<p class="mu">None.</p>'}
    </div>
  </div>`);
}

async function adminInventory() {
  const [{ items }, { categories }] = await Promise.all([api('/admin/items'), api('/admin/categories')]);
  shell(`
  <div class="ban"><h1>Inventory</h1><p>Manage items, stock levels, categories, and per-item borrowing rules.</p></div>
  ${adminTabs('inv')}
  <div class="hb">
    <span class="grow"></span>
    <button class="b s" id="add-cat">+ Category</button>
    <button class="b" id="add-item">+ Add item</button>
  </div>
  <div class="card"><div class="tw"><table>
    <tr><th>Item</th><th>Category</th><th>Total</th><th>Avail</th><th>Resv</th><th>Borrowed</th><th>Repair</th><th>Lost</th><th>Limits</th><th></th></tr>
    ${items.map(i => `<tr>
      <td><b>${esc(i.name)}</b><div class="mu">${esc(i.description || '')}</div></td>
      <td class="mu">${esc(i.category)}</td>
      <td>${i.total_qty}</td><td><b>${i.available_qty}</b></td><td>${i.reserved_qty}</td>
      <td>${i.borrowed_qty}</td><td>${i.under_repair_qty}</td><td>${i.lost_qty}</td>
      <td class="mu">${i.max_qty_per_request}/req · ${i.max_borrow_days}d</td>
      <td style="white-space:nowrap">
        <button class="b s sm" data-edit='${JSON.stringify(i).replace(/'/g, '&#39;')}' onclick="editItem(this.dataset.edit)">Edit</button>
        <button class="b s sm" onclick="adjustStock(${i.id}, '${esc(i.name)}')">Adj</button>
        <button class="b s sm" onclick="toggleItem(${i.id}, ${i.is_active ? 0 : 1})">${i.is_active ? 'Archive' : 'Restore'}</button>
      </td></tr>`).join('')}
  </table></div></div>`);

  $('#add-item').onclick = () => itemDialog(null, categories);
  $('#add-cat').onclick = async () => {
    const name = prompt('New category name:');
    if (!name) return;
    try { await api('/admin/categories', { method: 'POST', body: { name } }); toast('Category added'); adminInventory(); }
    catch (e) { toast(e.message, 4000); }
  };

  window.editItem = (json) => itemDialog(JSON.parse(json), categories);
  window.adjustStock = async (id, name) => {
    const delta = prompt(`Stock adjustment for "${name}" (e.g. 5 or -2):`);
    if (delta === null) return;
    const reason = prompt('Reason:') || 'manual correction';
    try { await api(`/admin/items/${id}/adjust`, { method: 'POST', body: { delta: Number(delta), reason } }); toast('Stock adjusted'); adminInventory(); }
    catch (e) { toast(e.message, 5000); }
  };
  window.toggleItem = async (id, is_active) => {
    const [it] = items.filter(x => x.id === id);
    try {
      await api(`/admin/items/${id}`, { method: 'PUT', body: {
        name: it.name, description: it.description, category_id: it.category_id,
        max_qty_per_request: it.max_qty_per_request, max_borrow_days: it.max_borrow_days,
        is_active, total_qty: it.total_qty } });
      toast(is_active ? 'Item restored' : 'Item archived'); adminInventory();
    } catch (e) { toast(e.message, 5000); }
  };
}

function itemDialog(item, categories) {
  const isNew = !item;
  const d = document.createElement('dialog');
  d.className = 'wide';
  d.innerHTML = `
    <h3>${isNew ? 'Add item' : 'Edit item'}</h3>
    <form id="item-form">
      <div class="row">
        <div><label>Name *</label><input name="name" required value="${esc(item?.name || '')}"></div>
        <div><label>Category *</label><select name="category_id" required>
          ${categories.map(c => `<option value="${c.id}" ${item?.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select></div>
      </div>
      <label>Description</label><input name="description" value="${esc(item?.description || '')}">
      <div class="row">
        ${isNew ? '<div><label>Total qty *</label><input name="total_qty" type="number" min="0" required></div>' : ''}
        <div><label>Max qty / request</label><input name="max_qty_per_request" type="number" min="1" value="${item?.max_qty_per_request ?? 5}"></div>
        <div><label>Max borrow days</label><input name="max_borrow_days" type="number" min="1" value="${item?.max_borrow_days ?? 7}"></div>
      </div>
      ${!isNew ? `<p class="mu">Stock: total ${item.total_qty} · avail ${item.available_qty} · reserved ${item.reserved_qty} · borrowed ${item.borrowed_qty} · repair ${item.under_repair_qty} · lost ${item.lost_qty}</p>` : ''}
      <div class="actions"><button class="b" type="submit">Save</button>
        <button class="b s" type="button" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>`;
  document.body.appendChild(d);
  d.showModal();
  $('#item-form', d).onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = {
      name: f.get('name'), description: f.get('description') || null,
      category_id: Number(f.get('category_id')),
      max_qty_per_request: Number(f.get('max_qty_per_request')),
      max_borrow_days: Number(f.get('max_borrow_days')),
    };
    if (isNew) body.total_qty = Number(f.get('total_qty'));
    try {
      if (isNew) await api('/admin/items', { method: 'POST', body });
      else await api(`/admin/items/${item.id}`, { method: 'PUT', body });
      d.close(); d.remove(); toast('Saved'); adminInventory();
    } catch (err) { toast(err.message, 5000); }
  };
  d.onclose = () => d.remove();
}

async function adminRequestsView() {
  const filter = (location.hash.split('?')[1] || '').replace('status=', '');
  const qs = filter ? `?status=${filter}` : '';
  const { requests } = await api('/admin/requests' + qs);
  shell(`
  <div class="ban"><h1>Borrow Requests</h1><p>Review, approve, reject, release, and receive returns.</p></div>
  ${adminTabs('req')}
  <div class="tabs">${[['', 'All'], ['pending', 'Pending'], ['approved', 'Approved'], ['borrowed', 'Borrowed'],
    ['overdue', 'Overdue'], ['returned', 'Returned'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']]
    .map(([v, l]) => `<a href="#/admin/requests${v ? '?status=' + v : ''}" class="${(filter || '') === v ? 'on' : ''}">${l}</a>`).join('')}</div>
  <div class="card"><div class="tw"><table>
    <tr><th>#</th><th>Borrower</th><th>Purpose</th><th>Subject</th><th>Dates</th><th>Items</th><th>Status</th><th></th></tr>
    ${requests.map(r => `<tr>
      <td>${r.id}</td>
      <td><b>${esc(r.borrower_name)}</b><div class="mu">${esc(r.borrower_school_id)} · ${esc(r.borrower_role)}</div></td>
      <td>${esc(r.purpose)}</td><td class="mu">${esc(r.subject || '—')}</td>
      <td class="mu">${fmtDate(r.date_needed)} → ${fmtDate(r.return_date)}</td>
      <td>${r.item_count}</td><td>${tag(r.status)}</td>
      <td><a class="b s sm" href="#/admin/requests/${r.id}">Manage</a></td></tr>`).join('')
      || '<tr><td colspan="8" class="empty">No requests.</td></tr>'}
  </table></div></div>`);
}

async function adminRequestDetail(id) {
  const { request: r } = await api(`/admin/requests/${id}`);
  const canApprove = r.status === 'pending';
  const canRelease = r.status === 'approved';
  const canReturn = r.status === 'borrowed' || r.status === 'overdue';

  shell(`
  <div class="ban"><h1>Request #${r.id}</h1><p>${esc(r.borrower_name)} (${esc(r.borrower_school_id)}) — ${esc(r.borrower_role)}</p></div>
  ${adminTabs('req')}
  <div class="card">
    <div class="hb">${tag(r.status)}<span class="mu">Submitted ${new Date(r.created_at).toLocaleString()}</span></div>
    <dl class="kv">
      <dt>Purpose</dt><dd>${esc(r.purpose)}</dd>
      <dt>Date needed</dt><dd>${fmtDate(r.date_needed)}</dd>
      <dt>Return by</dt><dd>${fmtDate(r.return_date)}</dd>
      ${r.subject ? `<dt>Subject / Activity</dt><dd>${esc(r.subject)}</dd>` : ''}
      ${r.faculty_in_charge ? `<dt>Faculty in charge</dt><dd>${esc(r.faculty_in_charge)}</dd>` : ''}
      ${r.rejection_reason ? `<dt>Rejection reason</dt><dd>${esc(r.rejection_reason)}</dd>` : ''}
    </dl>
    <h3 style="margin-top:1rem">Items</h3>
    <div class="tw"><table>
      <tr><th>Item</th><th>Category</th><th>Qty</th><th>Returned (good/dmg/lost)</th><th>Outstanding</th></tr>
      ${r.items.map(i => `<tr>
        <td>${esc(i.item_name)}</td><td class="mu">${esc(i.category)}</td><td>${i.quantity}</td>
        <td class="mu">${i.returned_good}/${i.returned_damaged}/${i.returned_lost}</td>
        <td><b>${i.remaining}</b></td></tr>`).join('')}
    </table></div>

    ${canApprove ? `
    <div class="actions" style="margin-top:1rem">
      <button class="b ok" id="approve">Approve request</button>
      <button class="b er" id="reject">Reject…</button>
    </div>` : ''}

    ${canRelease ? `
    <h3 style="margin-top:1.2rem">Release items</h3>
    <p class="mu">Hand the items to the borrower. Stock moves from reserved to borrowed.</p>
    <div class="actions"><button class="b" id="release">Mark as released</button></div>` : ''}

    ${canReturn ? `
    <h3 style="margin-top:1.2rem">Receive return</h3>
    <p class="mu">Enter how many units come back per item and their condition. Partial returns are allowed — the request stays Borrowed until everything is accounted for.</p>
    <form id="ret-form">
      <div class="ret-grid" style="font-weight:600;color:var(--mu);font-size:.78rem">
        <span>Item</span><span>Good</span><span>Damaged</span><span>Lost</span>
      </div>
      ${r.items.map(i => i.remaining > 0 ? `
      <div class="ret-grid" data-ri="${i.request_item_id}" data-rem="${i.remaining}" style="margin-bottom:.4rem">
        <span>${esc(i.item_name)} <span class="mu">(${i.remaining} out)</span></span>
        <input type="number" min="0" max="${i.remaining}" value="0" class="rg">
        <input type="number" min="0" max="${i.remaining}" value="0" class="rd">
        <input type="number" min="0" max="${i.remaining}" value="0" class="rl">
      </div>` : '').join('') || '<p class="mu">Nothing outstanding.</p>'}
      <label>Notes</label><input name="notes" maxlength="500" placeholder="e.g. one chair leg broken">
      <div class="actions"><button class="b" type="submit">Record return</button></div>
    </form>` : ''}
  </div>`);

  const ap = $('#approve');
  if (ap) ap.onclick = async () => {
    if (!confirm('Approve this request? Stock will be reserved for the requested dates.')) return;
    try { await api(`/admin/requests/${r.id}/approve`, { method: 'POST' }); toast('Approved'); adminRequestDetail(r.id); }
    catch (e) { toast(e.message, 5000); }
  };
  const rj = $('#reject');
  if (rj) rj.onclick = async () => {
    const reason = prompt('Reason for rejection (required):');
    if (!reason) return;
    try { await api(`/admin/requests/${r.id}/reject`, { method: 'POST', body: { reason } }); toast('Rejected'); adminRequestDetail(r.id); }
    catch (e) { toast(e.message, 5000); }
  };
  const rel = $('#release');
  if (rel) rel.onclick = async () => {
    const notes = prompt('Release notes (optional):') || '';
    try { await api(`/admin/requests/${r.id}/release`, { method: 'POST', body: { notes } }); toast('Items released'); adminRequestDetail(r.id); }
    catch (e) { toast(e.message, 5000); }
  };
  const rf = $('#ret-form');
  if (rf) rf.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const items = $$('.ret-grid', rf).map(g => ({
      request_item_id: Number(g.dataset.ri),
      good: Number(g.querySelector('.rg').value || 0),
      damaged: Number(g.querySelector('.rd').value || 0),
      lost: Number(g.querySelector('.rl').value || 0),
    }));
    try {
      await api(`/admin/requests/${r.id}/return`, { method: 'POST', body: { items, notes: f.get('notes') || null } });
      toast('Return recorded'); adminRequestDetail(r.id);
    } catch (err) { toast(err.message, 6000); }
  };
}

async function adminReleaseView() {
  const [{ requests: approved }, { requests: borrowed }] = await Promise.all([
    api('/admin/requests?status=approved'), api('/admin/requests?status=borrowed')]);
  const overdue = borrowed.filter(r => r.status === 'overdue');
  const act = [...approved.map(r => ({ ...r, act: 'Release' })),
               ...borrowed.map(r => ({ ...r, act: r.status === 'overdue' ? 'Overdue · Return' : 'Return' }))];
  shell(`
  <div class="ban"><h1>Release &amp; Return</h1><p>Hand out approved items and receive returns from borrowers.</p></div>
  ${adminTabs('rel')}
  <div class="card"><div class="tw"><table>
    <tr><th>#</th><th>Borrower</th><th>Purpose</th><th>Dates</th><th>Status</th><th>Action</th></tr>
    ${act.map(r => `<tr>
      <td>${r.id}</td><td><b>${esc(r.borrower_name)}</b><div class="mu">${esc(r.borrower_school_id)}</div></td>
      <td>${esc(r.purpose)}</td>
      <td class="mu">${fmtDate(r.date_needed)} → ${fmtDate(r.return_date)}</td>
      <td>${tag(r.status)}</td>
      <td><a class="b sm ${r.act.includes('Overdue') ? 'am' : ''}" href="#/admin/requests/${r.id}">${r.act}</a></td></tr>`).join('')
      || '<tr><td colspan="6" class="empty">Nothing to release or receive.</td></tr>'}
  </table></div></div>`);
}

async function adminUsersView() {
  const { users } = await api('/admin/users');
  shell(`
  <div class="ban"><h1>User Accounts</h1><p>Manage borrower accounts. Accounts with overdue items should be blocked until items are returned.</p></div>
  ${adminTabs('users')}
  <div class="card"><div class="tw"><table>
    <tr><th>School ID</th><th>Name</th><th>Role</th><th>Department</th><th>Year</th><th>Requests</th><th>Overdue</th><th>Status</th><th></th></tr>
    ${users.map(u => `<tr>
      <td><b>${esc(u.school_id)}</b></td><td>${esc(u.full_name)}</td>
      <td class="mu">${esc(u.role)}</td>
      <td class="mu">${esc(u.department || '—')}</td>
      <td>${u.year_level ?? '—'}</td><td>${u.request_count}</td>
      <td>${u.overdue_count > 0 ? `<span class="tag t-overdue">${u.overdue_count}</span>` : '0'}</td>
      <td>${u.is_blocked ? '<span class="tag t-rejected">Blocked</span>' : '<span class="tag t-approved">Active</span>'}</td>
      <td><button class="b s sm" onclick="toggleBlock(${u.id}, ${u.is_blocked ? 0 : 1})">${u.is_blocked ? 'Unblock' : 'Block'}</button></td></tr>`).join('')
      || '<tr><td colspan="9" class="empty">No users.</td></tr>'}
  </table></div></div>`);
  window.toggleBlock = async (id, blocked) => {
    try { await api(`/admin/users/${id}/block`, { method: 'POST', body: { blocked } }); toast(blocked ? 'User blocked' : 'User unblocked'); adminUsersView(); }
    catch (e) { toast(e.message, 5000); }
  };
}

function adminReportsView() {
  const reports = [
    ['borrows', '📋', 'Borrowing Requests', 'All requests with borrower, dates, purpose, and status'],
    ['items', '📦', 'Inventory Stock', 'Stock levels: total, available, reserved, borrowed, repair, lost'],
    ['users', '👥', 'User Accounts', 'Registered borrowers and staff roles'],
  ];
  shell(`
  <div class="ban"><h1>Reports</h1><p>Export data as CSV (spreadsheet) or PDF (printable) for office records.</p></div>
  ${adminTabs('reports')}
  <div class="grid">
    ${reports.map(([t, ic, name, desc]) => `
    <div class="card">
      <h3>${ic} ${name}</h3><p class="mu">${desc}</p>
      <div class="actions">
        <a class="b sm" href="/api/admin/reports?type=${t}&format=csv">⬇ CSV</a>
        <a class="b s sm" href="/api/admin/reports?type=${t}&format=pdf">⬇ PDF</a>
      </div></div>`).join('')}
  </div>`);
}

// ---------- router ----------
const routes = [
  [/^#\/register$/, registerView],
  [/^#\/notifications$/, notificationsView],
  [/^#\/request\/new/, requestFormView],
  [/^#\/requests\/(\d+)/, (m) => requestDetailView(m[1])],
  [/^#\/requests/, myRequestsView],
  [/^#\/history/, historyView],
  [/^#\/admin\/inventory/, adminInventory],
  [/^#\/admin\/requests\/(\d+)/, (m) => adminRequestDetail(m[1])],
  [/^#\/admin\/requests/, adminRequestsView],
  [/^#\/admin\/release/, adminReleaseView],
  [/^#\/admin\/users/, adminUsersView],
  [/^#\/admin\/reports/, adminReportsView],
  [/^#\/admin/, adminDashboard],
  [/^#\/(.*)/, catalogView],   // '/' or '/?filters' → catalog
];

async function route() {
  const hash = location.hash || '#/';
  // In-page anchor links on the landing page (#features, #how, …) — let the
  // browser scroll natively instead of re-rendering the whole view.
  if (!state.user && !hash.startsWith('#/') && document.querySelector('.landing')) return;
  if (!state.user) {
    shell('<div class="empty">Loading…</div>');
    try { const { user } = await api('/auth/me'); state.user = user; header(); }
    catch {
      header();
      // Guests get the landing page; '#/register' and '#/login' are split-panel pages.
      if (hash === '#/register') return registerView();
      if (hash === '#/login') return loginView();
      return landingView();
    }
  }
  // Authenticated users go to their dashboard, never the login/register/landing pages.
  if (hash === '#/login' || hash === '#/register') {
    location.hash = state.user.role === 'admin' ? '#/admin' : '#/';
    return;
  }
  // role guards
  if (state.user.role === 'admin' && /^#\/(?!admin|login|register|notifications)/.test(hash)) { location.hash = '#/admin'; return; }
  if (state.user.role !== 'admin' && hash.startsWith('#/admin')) { location.hash = '#/'; return; }

  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try { await fn(m); } catch (e) { toast(e.message, 5000); shell(`<div class="card"><b>Error:</b> ${esc(e.message)}</div>`); }
      return;
    }
  }
  catalogView();
}

window.addEventListener('hashchange', route);
route();
