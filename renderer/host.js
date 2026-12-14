(() => {
  const $ = id => document.getElementById(id);
  const bridge = window.api;
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); kids.forEach(k => e.append(k)); return e; };
  let timer;
  const toast = (msg, ok) => { const t = $('toast'); t.textContent = msg; t.className = 'toast' + (ok ? ' ok' : ''); clearTimeout(timer); timer = setTimeout(() => t.classList.add('hidden'), 7000); };
  async function call(channel, ...args) {
    const r = await bridge.invoke(channel, ...args);
    if (!r.ok) { toast(r.error); throw new Error(r.error); }
    return r.data;
  }

  let st = { state: 'stopped', addresses: [], port: null, profileId: null };
  let account = null;

  const read = () => ({
    profileId: $('h-profile').value, gamemode: $('h-mode').value, difficulty: $('h-diff').value,
    maxPlayers: $('h-max').value, port: $('h-port').value, ram: $('h-ram').value,
    cheats: $('h-cheats').checked, onlineMode: $('h-online').checked, motd: $('h-motd').value, eula: $('h-eula').checked
  });
  const fill = s => {
    $('h-profile').value = s.profileId; $('h-mode').value = s.gamemode; $('h-diff').value = s.difficulty;
    $('h-max').value = s.maxPlayers; $('h-port').value = s.port; $('h-ram').value = s.ram;
    $('h-cheats').checked = s.cheats; $('h-online').checked = s.onlineMode; $('h-motd').value = s.motd; $('h-eula').checked = s.eula;
  };

  const LABELS = { stopped: ['Stopped', 'Offline', 'off'], preparing: ['Preparing files…', 'Starting', 'wait'], starting: ['Starting server…', 'Starting', 'wait'],
    running: ['World is running', 'Online', 'on'], stopping: ['Saving and stopping…', 'Stopping', 'wait'] };

  function render() {
    const [text, badge, cls] = LABELS[st.state] || LABELS.stopped;
    $('h-state').textContent = text; $('h-badge').textContent = badge; $('h-badge').className = 'badge ' + cls;
    const busy = st.state !== 'stopped';
    $('h-start').classList.toggle('hidden', busy); $('h-stop').classList.toggle('hidden', !busy);
    $('h-stop').disabled = st.state === 'stopping';
    document.querySelectorAll('#tab-host .settings select, #tab-host .settings input').forEach(i => { if (i.id !== 'h-eula-link') i.disabled = busy; });
    $('h-cmd').disabled = st.state !== 'running';
    $('h-join').classList.toggle('hidden', st.state !== 'running');
    const box = $('h-addrs');
    if (!busy || !st.addresses.length) { box.replaceChildren(el('p', { className: 'muted', textContent: 'Start the world to get your join addresses.' })); return; }
    box.replaceChildren(...st.addresses.map(a => {
      const copy = el('button', { className: 'btn sm', textContent: 'Copy' });
      copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(a.address); toast('Address copied', true); } catch { toast('Could not copy. Select the text and copy it by hand.'); } });
      return el('div', { className: 'addr' }, el('div', {}, el('small', { textContent: a.label }), el('code', { textContent: a.address })), copy);
    }));
  }

  const lines = []; let dirty = false;
  function addLog(line) { lines.push(line); if (lines.length > 1500) lines.splice(0, lines.length - 1200); dirty = true; }
  setInterval(() => {
    if (!dirty || !$('tab-host').classList.contains('active')) return;
    dirty = false; const log = $('h-log'); log.textContent = lines.join('\n'); log.scrollTop = log.scrollHeight;
  }, 250);

  async function refresh() {
    const r = await call('host:settings');
    const s = await call('state:get');
    $('h-profile').replaceChildren(...s.profiles.map(p => el('option', { value: p.id, textContent: `${p.name} (${p.loader})` })));
    st = r.status; account = r.account; fill(r.settings); render();
    const prof = s.profiles.find(p => p.id === $('h-profile').value);
    if (prof && prof.loader === 'forge') toast('Forge profiles cannot host yet. Pick a Vanilla or Fabric profile.');
  }

  $('h-start').addEventListener('click', async () => {
    const o = read();
    if (!o.eula) { toast('Tick the box to accept the Minecraft EULA first.'); return; }
    if (o.onlineMode && account && account.type === 'offline') {
      // An offline account can only join an offline-mode server, so switch that on for this world.
      $('h-online').checked = false; o.onlineMode = false;
      toast('Your account is offline, so “Microsoft accounts only” was turned off. Anyone can join with any name.', true);
    }
    lines.length = 0; dirty = true;
    $('h-start').disabled = true;
    try { st = await call('host:start', o); render(); } catch { st.state = 'stopped'; render(); }
    finally { $('h-start').disabled = false; }
  });
  $('h-stop').addEventListener('click', () => call('host:stop'));
  $('h-folder').addEventListener('click', () => call('host:openFolder', $('h-profile').value));
  $('h-eula-link').addEventListener('click', e => { e.preventDefault(); call('app:openLink', 'https://aka.ms/MinecraftEULA'); });
  $('h-join').addEventListener('click', () => {
    if (!st.profileId || !st.port) return;
    window.dispatchEvent(new CustomEvent('arch:join', { detail: { profileId: st.profileId, address: `localhost:${st.port}` } }));
  });
  $('h-cmd').addEventListener('keydown', async e => {
    if (e.key !== 'Enter') return;
    const text = $('h-cmd').value; if (!text.trim()) return;
    $('h-cmd').value = ''; addLog('> ' + text);
    try { await call('host:command', text); } catch { /* shown as a toast */ }
  });
  // Remember choices as soon as they change (not while running).
  document.querySelectorAll('#tab-host .settings select, #tab-host .settings input').forEach(i =>
    i.addEventListener('change', () => { if (st.state === 'stopped') bridge.invoke('host:save', read()); }));

  bridge.on('host:log', addLog);
  bridge.on('host:state', s => { st = s; render(); });
  document.querySelector('[data-tab=host]').addEventListener('click', refresh);
  render();
})();
