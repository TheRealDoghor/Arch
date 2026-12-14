// One browser for each kind of content: Mods, Resource packs and Shader packs.
(() => {
  const $ = id => document.getElementById(id);
  const bridge = window.api;
  const KINDS = [
    { kind: 'mod', p: 'mods', tab: 'mods', label: 'mod', plural: 'mods', example: 'sodium, jei, iris',
      note: '' },
    { kind: 'resourcepack', p: 'rp', tab: 'resourcepacks', label: 'resource pack', plural: 'resource packs', example: 'faithful, bare bones',
      note: 'After installing, turn a pack on in Minecraft: Options → Resource Packs.' },
    { kind: 'shader', p: 'sh', tab: 'shaders', label: 'shader pack', plural: 'shader packs', example: 'complementary, bsl',
      note: 'Shader packs need a shader mod to work: Iris on Fabric, or OptiFine. Install Iris from the Mods tab, then pick the pack in Video Settings → Shader Packs.' }
  ];

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); kids.forEach(k => e.append(k)); return e; };
  let timer;
  const toast = (msg, ok) => { const t = $('toast'); t.textContent = msg; t.className = 'toast' + (ok ? ' ok' : ''); clearTimeout(timer); timer = setTimeout(() => t.classList.add('hidden'), 7000); };
  async function call(channel, ...args) {
    const r = await bridge.invoke(channel, ...args);
    if (!r.ok) { toast(r.error); throw new Error(r.error); }
    return r.data;
  }
  const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(0) + 'K' : String(n);
  const cap = s => s[0].toUpperCase() + s.slice(1);

  // The CurseForge key is shared by every browser, so remember it once.
  let cfKeySet = false;
  const browsers = [];

  function build(cfg) {
    const { kind, p } = cfg;
    const panel = $('tab-' + cfg.tab);
    panel.innerHTML = `
      <p class="muted" id="${p}-target">Select a profile…</p>
      ${cfg.note ? `<p class="muted" id="${p}-note"></p>` : ''}
      <div class="seg" id="${p}-source">
        <button class="seg-btn active" data-source="modrinth">Modrinth</button>
        <button class="seg-btn" data-source="curseforge">CurseForge</button>
      </div>
      <div id="${p}-cfcard" class="card inner hidden">
        <p class="muted">CurseForge needs a free API key. Get one at the CurseForge developer console, then paste it here. It is saved only on this computer.</p>
        <input id="${p}-cfkey" placeholder="Paste your CurseForge API key">
        <div class="actions">
          <button id="${p}-cfsave" class="btn primary">Save key</button>
          <button id="${p}-cfget" class="btn ghost">Get a free key</button>
        </div>
      </div>
      <div class="row-fields">
        <div class="field grow"><input id="${p}-query" placeholder="Search ${cfg.plural} (e.g. ${cfg.example})"></div>
        <button id="${p}-search" class="btn primary">Search</button>
        <button id="${p}-folder" class="btn ghost">Open folder</button>
      </div>
      <div class="split mods-split">
        <div class="card list" id="${p}-results"><p class="muted pad">Search to see ${cfg.plural}.</p></div>
        <div class="card list">
          <h3>Installed</h3>
          <div id="${p}-installed"></div>
        </div>
      </div>`;
    if (cfg.note) $(`${p}-note`).textContent = cfg.note;

    const st = { source: 'modrinth', profile: null };
    const needsLoader = kind === 'mod';

    async function refreshInstalled() {
      const box = $(`${p}-installed`);
      if (!st.profile) return;
      const files = await call('mods:installed', st.profile.id, kind);
      if (!files.length) { box.replaceChildren(el('p', { className: 'muted pad', textContent: `No ${cfg.plural} installed yet.` })); return; }
      box.replaceChildren(...files.map(f => {
        const x = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
        x.addEventListener('click', async () => { await call('mods:remove', st.profile.id, f, kind); refreshInstalled(); });
        return el('div', { className: 'inst' }, el('span', { textContent: f, title: f }), x);
      }));
    }

    function updateKeyCard() { $(`${p}-cfcard`).classList.toggle('hidden', !(st.source === 'curseforge' && !cfKeySet)); }

    async function refreshContext() {
      const s = await call('state:get');
      st.profile = s.profiles.find(x => x.id === s.selectedProfile) || s.profiles[0];
      const pr = st.profile;
      const ver = pr.version.startsWith('latest') ? 'latest Minecraft' : pr.version;
      const blocked = needsLoader && pr.loader === 'vanilla';
      $(`${p}-target`).textContent = blocked
        ? `Profile “${pr.name}” is Vanilla. Change its mod loader to Fabric or Forge in Profiles to install mods.`
        : needsLoader ? `Installing to “${pr.name}” · ${cap(pr.loader)} · ${ver}` : `Installing to “${pr.name}” · ${ver}`;
      $(`${p}-search`).disabled = blocked;
      await refreshInstalled();
      cfKeySet = (await call('mods:settings')).curseforgeKeySet; browsers.forEach(b => b.updateKeyCard());
    }

    function renderResults(list) {
      const box = $(`${p}-results`);
      if (!list.length) { box.replaceChildren(el('p', { className: 'muted pad', textContent: `No ${cfg.plural} found for this version.` })); return; }
      box.replaceChildren(...list.map(m => {
        const icon = m.icon ? el('img', { src: m.icon, alt: '', loading: 'lazy', decoding: 'async' }) : el('div', { className: 'ph' });
        const btn = el('button', { className: 'btn primary sm', textContent: 'Install' });
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.textContent = 'Installing…';
          try {
            const done = await call('mods:install', { source: m.source, id: m.id, profileId: st.profile.id, kind });
            btn.textContent = 'Installed ✓';
            toast(done.length > 1 ? `Installed ${done.length} files (including required mods).` : `Installed ${cfg.label}.`, true);
            refreshInstalled();
          } catch { btn.disabled = false; btn.textContent = 'Install'; }
        });
        return el('div', { className: 'mod' }, icon,
          el('div', { className: 'mod-body' },
            el('div', {}, el('b', { textContent: m.title }), el('small', { textContent: `${m.author} · ${fmt(m.downloads)} downloads` })),
            el('p', { textContent: m.description || '' })),
          btn);
      }));
    }

    let searching = false;
    async function doSearch() {
      if (searching) return;
      searching = true;
      if (!st.profile) await refreshContext();
      $(`${p}-results`).replaceChildren(el('p', { className: 'muted pad', textContent: 'Searching…' }));
      $(`${p}-search`).disabled = true;
      try {
        const r = await call('mods:search', { source: st.source, query: $(`${p}-query`).value.trim(), profileId: st.profile.id, kind });
        renderResults(r.results);
      } catch { $(`${p}-results`).replaceChildren(el('p', { className: 'muted pad', textContent: 'Search failed.' })); }
      finally { searching = false; $(`${p}-search`).disabled = needsLoader && st.profile.loader === 'vanilla'; }
    }

    panel.querySelectorAll('.seg-btn').forEach(b => b.addEventListener('click', () => {
      st.source = b.dataset.source;
      panel.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('active', x === b));
      updateKeyCard();
      if (st.source === 'modrinth' || cfKeySet) doSearch();
    }));
    $(`${p}-search`).addEventListener('click', doSearch);
    $(`${p}-query`).addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
    $(`${p}-folder`).addEventListener('click', async () => { if (!st.profile) await refreshContext(); call('mods:openFolder', st.profile.id, kind); });
    $(`${p}-cfget`).addEventListener('click', () => call('app:openLink', 'https://console.curseforge.com/'));
    $(`${p}-cfsave`).addEventListener('click', async () => {
      cfKeySet = (await call('mods:setKey', $(`${p}-cfkey`).value)).curseforgeKeySet; browsers.forEach(b => b.updateKeyCard());
      if (cfKeySet) { toast('Key saved', true); doSearch(); }
    });
    document.querySelector(`[data-tab=${cfg.tab}]`).addEventListener('click', async () => {
      await refreshContext();
      if (!$(`${p}-results`).querySelector('.mod') && !(needsLoader && st.profile.loader === 'vanilla') && st.source === 'modrinth') doSearch();
    });
    return { updateKeyCard };
  }

  KINDS.forEach(cfg => browsers.push(build(cfg)));
})();
