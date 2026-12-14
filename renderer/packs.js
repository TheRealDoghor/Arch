(() => {
  const $ = id => document.getElementById(id);
  const bridge = window.api;
  let source = 'modrinth';
  let lastProfileId = null;
  let installing = false;

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); kids.forEach(k => e.append(k)); return e; };
  let timer;
  const toast = (msg, ok) => { const t = $('toast'); t.textContent = msg; t.className = 'toast' + (ok ? ' ok' : ''); clearTimeout(timer); timer = setTimeout(() => t.classList.add('hidden'), 9000); };
  async function call(channel, ...args) {
    const r = await bridge.invoke(channel, ...args);
    if (!r.ok) { toast(r.error); throw new Error(r.error); }
    return r.data;
  }
  const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(0) + 'K' : String(n);

  function renderResults(list) {
    const box = $('packs-results');
    if (!list.length) { box.replaceChildren(el('p', { className: 'muted pad', textContent: 'No modpacks found.' })); return; }
    box.replaceChildren(...list.map(m => {
      const icon = m.icon ? el('img', { src: m.icon, alt: '' }) : el('div', { className: 'ph' });
      const btn = el('button', { className: 'btn primary sm', textContent: 'Install' });
      btn.addEventListener('click', () => install(m, btn));
      return el('div', { className: 'mod' }, icon,
        el('div', { className: 'mod-body' },
          el('div', {}, el('b', { textContent: m.title }), el('small', { textContent: `${m.author} · ${fmt(m.downloads)} downloads` })),
          el('p', { textContent: m.description || '' })),
        btn);
    }));
  }

  async function install(m, btn) {
    if (installing) { toast('Another modpack is already installing.'); return; }
    installing = true; btn.disabled = true; btn.textContent = 'Installing…';
    $('packs-missing').classList.add('hidden');
    $('packs-bar').style.width = '0'; $('packs-count').textContent = ''; $('packs-label').textContent = 'Starting…';
    $('packs-progress').classList.remove('hidden');
    try {
      const r = await call('packs:install', { source: m.source, id: m.id, title: m.title });
      lastProfileId = r.profile.id;
      btn.textContent = 'Installed ✓';
      toast(`Installed “${r.profile.name}” as a new profile. Go to Play to start it.`, true);
      if (r.missing.length) showMissing(r.missing);
    } catch { btn.disabled = false; btn.textContent = 'Install'; }
    finally { installing = false; $('packs-progress').classList.add('hidden'); }
  }

  function showMissing(list) {
    const box = $('packs-missing-list');
    box.replaceChildren(...list.map(x => el('button', { className: 'linkish', textContent: `${x.name} (open page)`, onclick: () => call('app:openLink', x.url) })));
    $('packs-missing').classList.remove('hidden');
  }

  async function doSearch() {
    if (source === 'curseforge') {
      const st = await call('mods:settings');
      $('packs-cf-note').classList.toggle('hidden', st.curseforgeKeySet);
      if (!st.curseforgeKeySet) { $('packs-results').replaceChildren(el('p', { className: 'muted pad', textContent: 'Add your CurseForge API key first.' })); return; }
    } else $('packs-cf-note').classList.add('hidden');
    $('packs-results').replaceChildren(el('p', { className: 'muted pad', textContent: 'Searching…' }));
    $('packs-search').disabled = true;
    try { renderResults(await call('packs:search', { source, query: $('packs-query').value.trim() })); }
    catch { $('packs-results').replaceChildren(el('p', { className: 'muted pad', textContent: 'Search failed.' })); }
    finally { $('packs-search').disabled = false; }
  }

  document.querySelectorAll('#packs-source .seg-btn').forEach(b => b.addEventListener('click', () => {
    source = b.dataset.source;
    document.querySelectorAll('#packs-source .seg-btn').forEach(x => x.classList.toggle('active', x === b));
    doSearch();
  }));
  $('packs-search').addEventListener('click', doSearch);
  $('packs-query').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
  $('packs-open-folder').addEventListener('click', () => lastProfileId && call('mods:openFolder', lastProfileId));

  bridge.on('pack:progress', p => {
    $('packs-label').textContent = p.label;
    if (p.total > 1) { $('packs-bar').style.width = Math.min(100, (p.done / p.total) * 100) + '%'; $('packs-count').textContent = `${p.done} / ${p.total}`; }
  });

  document.querySelector('[data-tab=packs]').addEventListener('click', () => {
    if (!$('packs-results').querySelector('.mod') && source === 'modrinth') doSearch();
  });
})();
