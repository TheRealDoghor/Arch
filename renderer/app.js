(() => {
const $ = id => document.getElementById(id);
const api = window.api;

const state = { profiles: [], selectedProfile: null, accounts: [], selectedAccount: null,
  versions: [], editing: null, playing: false };

/* ---------- helpers ---------- */
async function call(channel, ...args) {
  const res = await api.invoke(channel, ...args);
  if (!res.ok) { toast(res.error); throw new Error(res.error); }
  return res.data;
}
let toastTimer;
function toast(msg, ok) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (ok ? ' ok' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 7000);
}
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  kids.forEach(k => e.append(k));
  return e;
};
const versionLabel = v => v === 'latest-release' ? 'Latest release' : v === 'latest-snapshot' ? 'Latest snapshot' : v;
const cap = s => s[0].toUpperCase() + s.slice(1);
const AV_COLORS = ['#24324a', '#2a2447', '#3a2a2a', '#233a3a', '#3a3523'];
const avColor = name => AV_COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AV_COLORS.length];

/* ---------- tabs, history and theme ---------- */
const history = { stack: ['play'], i: 0, navigating: false };
function syncNav() { $('nav-back').disabled = history.i <= 0; $('nav-fwd').disabled = history.i >= history.stack.length - 1; }
function goTo(tab) { history.navigating = true; document.querySelector(`.tab[data-tab="${tab}"]`).click(); history.navigating = false; }
$('nav-back').addEventListener('click', () => { if (history.i > 0) { history.i--; goTo(history.stack[history.i]); syncNav(); } });
$('nav-fwd').addEventListener('click', () => { if (history.i < history.stack.length - 1) { history.i++; goTo(history.stack[history.i]); syncNav(); } });

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('arch-theme', t); } catch { /* storage unavailable */ }
}
let savedTheme = 'dark';
try { savedTheme = localStorage.getItem('arch-theme') === 'light' ? 'light' : 'dark'; } catch { /* storage unavailable */ }
applyTheme(savedTheme);
$('theme-toggle').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));

document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', async () => {
  if (!history.navigating && history.stack[history.i] !== b.dataset.tab) {
    history.stack = history.stack.slice(0, history.i + 1).concat(b.dataset.tab); history.i = history.stack.length - 1;
  }
  syncNav();
  $('page-title').textContent = b.textContent.trim();
  if (b.dataset.tab === 'log') setTimeout(flushLog, 0);
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab));
  // Profiles can change elsewhere (e.g. installing a modpack), so reload them when these tabs open.
  if (b.dataset.tab === 'play' || b.dataset.tab === 'profiles') {
    const r = await api.invoke('state:get');
    if (r.ok) {
      state.profiles = r.data.profiles; state.selectedProfile = r.data.selectedProfile;
      if (b.dataset.tab === 'profiles') editProfile(state.profiles.find(p => p.id === state.selectedProfile) || state.profiles[0]);
      renderAll();
    }
  }
}));

/* ---------- rendering ---------- */
function renderPlay() {
  const sel = $('play-profile');
  sel.replaceChildren(...state.profiles.map(p => el('option', { value: p.id, textContent: p.name })));
  sel.value = state.selectedProfile;
  const p = state.profiles.find(x => x.id === sel.value);
  if (p) {
    const latest = p.version.startsWith('latest');
    $('hero-badge').textContent = latest ? versionLabel(p.version) : cap(p.loader);
    $('hero-title').textContent = latest ? 'Minecraft' : 'Minecraft ' + p.version;
    $('hero-summary').textContent = `${cap(p.loader)}  ·  ${(p.ram / 1024).toFixed(1)} GB RAM  ·  Java downloads automatically`;
  }
  const acc = state.accounts.find(a => a.id === state.selectedAccount);
  $('who-name').textContent = acc ? acc.name : 'No account';
  $('who-type').textContent = acc ? (acc.type === 'microsoft' ? 'Microsoft account' : 'Offline account') : 'Add one in Accounts';
  $('who-av').textContent = acc ? acc.name[0].toUpperCase() : '?';
  $('who-av').style.background = acc ? avColor(acc.name) : '';
}

function renderProfiles() {
  $('profile-list').replaceChildren(
    ...state.profiles.map(p => {
      const row = el('div', { className: 'item' + (p.id === state.editing?.id ? ' sel' : '') },
        el('div', {}, el('b', { textContent: p.name }), el('small', { textContent: `${versionLabel(p.version)} · ${cap(p.loader)}` })));
      row.addEventListener('click', () => editProfile(p));
      return row;
    }),
    (() => { const b = el('button', { className: 'btn ghost', textContent: '+  New profile' }); b.addEventListener('click', () => editProfile(null)); return b; })()
  );
}

function renderAccounts() {
  const list = $('account-list');
  if (!state.accounts.length) { list.replaceChildren(el('p', { className: 'muted', style: 'padding:10px 14px', textContent: 'No accounts yet. Add one on the right.' })); return; }
  list.replaceChildren(...state.accounts.map(a => {
    const x = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
    x.addEventListener('click', async e => { e.stopPropagation(); applyAccounts(await call('account:remove', a.id)); });
    const av = el('span', { className: 'avatar', textContent: a.name[0].toUpperCase() });
    av.style.background = avColor(a.name);
    const row = el('div', { className: 'item' + (a.id === state.selectedAccount ? ' sel' : '') },
      el('div', { className: 'item-main' }, av,
        el('div', {}, el('b', { textContent: a.name }), el('small', { textContent: a.type === 'microsoft' ? 'Microsoft' : 'Offline' }))), x);
    row.addEventListener('click', async () => applyAccounts(await call('account:select', a.id)));
    return row;
  }));
}

function applyAccounts(r) { state.accounts = r.accounts; state.selectedAccount = r.selected; renderAccounts(); renderPlay(); }
function renderAll() { renderPlay(); renderProfiles(); renderAccounts(); }

/* ---------- profile editor ---------- */
function fillVersionSelect(selected) {
  const snaps = $('pf-snap').checked;
  const opts = [el('option', { value: 'latest-release', textContent: 'Latest release' }),
                el('option', { value: 'latest-snapshot', textContent: 'Latest snapshot' })];
  state.versions.filter(v => v.type === 'release' || (snaps && v.type === 'snapshot'))
    .forEach(v => opts.push(el('option', { value: v.id, textContent: v.id + (v.type === 'snapshot' ? ' (snapshot)' : '') })));
  $('pf-version').replaceChildren(...opts);
  $('pf-version').value = selected;
  if ($('pf-version').value !== selected) $('pf-version').value = 'latest-release';
}

function editProfile(p) {
  state.editing = p || { id: null, name: 'New profile', version: 'latest-release', loader: 'vanilla', ram: 4096, jvmArgs: '', javaPath: '' };
  const e = state.editing;
  $('pf-title').textContent = e.id ? 'Edit profile' : 'New profile';
  $('pf-name').value = e.name;
  $('pf-snap').checked = !e.version.startsWith('latest') && state.versions.some(v => v.id === e.version && v.type === 'snapshot');
  fillVersionSelect(e.version);
  $('pf-loader').value = e.loader;
  $('pf-ram').value = e.ram; $('pf-ram-label').textContent = (e.ram / 1024).toFixed(1) + ' GB';
  $('pf-jvm').value = e.jvmArgs; $('pf-java').value = e.javaPath;
  renderProfiles();
}
$('pf-snap').addEventListener('change', () => fillVersionSelect($('pf-version').value));
$('pf-ram').addEventListener('input', () => $('pf-ram-label').textContent = ($('pf-ram').value / 1024).toFixed(1) + ' GB');
$('pf-save').addEventListener('click', async () => {
  const r = await call('profile:save', {
    id: state.editing?.id, name: $('pf-name').value, version: $('pf-version').value, loader: $('pf-loader').value,
    ram: $('pf-ram').value, jvmArgs: $('pf-jvm').value, javaPath: $('pf-java').value
  });
  state.profiles = r.profiles; state.selectedProfile = r.selectedProfile;
  editProfile(state.profiles.find(p => p.id === r.selectedProfile)); renderAll(); toast('Profile saved', true);
});
$('pf-delete').addEventListener('click', async () => {
  if (!state.editing?.id) return;
  const r = await call('profile:delete', state.editing.id);
  state.profiles = r.profiles; state.selectedProfile = r.selectedProfile;
  editProfile(state.profiles[0]); renderAll();
});

/* ---------- accounts ---------- */
$('acc-ms').addEventListener('click', async () => {
  $('acc-ms').disabled = true;
  try { applyAccounts(await call('account:microsoft')); toast('Signed in', true); }
  finally { $('acc-ms').disabled = false; }
});

$('acc-offline').addEventListener('click', async () => {
  applyAccounts(await call('account:offline', $('acc-name').value)); $('acc-name').value = '';
  toast('Account added', true);
});

/* ---------- play ---------- */
$('play-profile').addEventListener('change', async e => {
  state.selectedProfile = e.target.value; await call('profile:select', e.target.value); renderPlay();
});
$('btn-folder').addEventListener('click', () => call('profile:openFolder', $('play-profile').value));
function setPlaying(on) {
  state.playing = on;
  $('btn-play').disabled = on; $('btn-stop').classList.toggle('hidden', !on);
}
function resetProgress() { $('progress-bar').style.width = '0'; $('status-count').textContent = ''; }
$('btn-play').addEventListener('click', async () => {
  window.dispatchEvent(new Event('arch:clearlog')); resetProgress(); setPlaying(true); $('status').textContent = 'Starting…';
  try { await call('game:launch', $('play-profile').value); }
  catch { setPlaying(false); $('status').textContent = 'Launch failed'; }
});
$('btn-stop').addEventListener('click', () => call('game:stop'));
// Host World asks us to start the game and join the player's own world.
window.addEventListener('arch:join', async e => {
  const { profileId, address } = e.detail;
  goTo('play'); window.dispatchEvent(new Event('arch:clearlog')); resetProgress(); setPlaying(true); $('status').textContent = 'Starting…';
  try { await call('game:launch', profileId, address); }
  catch { setPlaying(false); $('status').textContent = 'Launch failed'; }
});

api.on('launch:status', m => $('status').textContent = m);
// Game output can be thousands of lines a second. Collect it and redraw a few times a second only.
const logLines = []; let logDirty = false;
function flushLog() {
  if (!logDirty || !$('tab-log').classList.contains('active')) return;
  logDirty = false;
  const log = $('log'); log.textContent = logLines.join('\n');
  log.scrollTop = log.scrollHeight;
}
setInterval(flushLog, 300);
window.addEventListener('arch:clearlog', () => { logLines.length = 0; logDirty = true; });
api.on('launch:log', line => {
  logLines.push(line);
  if (logLines.length > 3000) logLines.splice(0, logLines.length - 2500);
  logDirty = true;
});
let lastProg = null, progQueued = false;
api.on('launch:progress', p => {
  if (!p || !p.total) return;
  lastProg = p;
  if (progQueued) return;
  progQueued = true;
  requestAnimationFrame(() => {
    progQueued = false;
    const q = lastProg;
    $('progress-bar').style.width = Math.min(100, (q.task / q.total) * 100) + '%';
    $('status').textContent = `Downloading ${q.type || 'files'}…`;
    $('status-count').textContent = `${q.task} / ${q.total}`;
  });
});
api.on('launch:closed', code => {
  setPlaying(false); resetProgress();
  $('status').textContent = code === 0 ? 'Game closed' : `Game closed with an error (exit code ${code}) – see the Game log tab`;
});

/* ---------- init ---------- */
(async () => {
  const s = await call('state:get');
  Object.assign(state, { profiles: s.profiles, selectedProfile: s.selectedProfile, accounts: s.accounts, selectedAccount: s.selected });
  editProfile(state.profiles.find(p => p.id === state.selectedProfile) || state.profiles[0]);
  renderAll();
  try { state.versions = (await call('versions:list')).versions; fillVersionSelect($('pf-version').value); }
  catch { /* offline: version list unavailable */ }
})();
})();
