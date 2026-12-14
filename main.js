const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
// Keep the data folder from the old name so profiles/accounts are not lost.
app.setPath('userData', path.join(app.getPath('appData'), 'BlockForge Launcher'));
const paths = require('./src/paths');
const store = require('./src/store');
const auth = require('./src/auth');
const versions = require('./src/versions');
const loaders = require('./src/loaders');
const launch = require('./src/launch');
const mods = require('./src/mods');
const modpacks = require('./src/modpacks');
const hosting = require('./src/server');

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 700,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#080b14',
    title: 'Arch Launcher',
    icon: path.join(__dirname, 'build', 'icons', '256x256.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

let lastProgress = 0;
const send = (channel, data) => {
  if (!win || win.isDestroyed()) return;
  // The launcher library reports every single file; a few updates a second is plenty.
  if (channel === 'launch:progress') {
    const now = Date.now();
    if (now - lastProgress < 100 && data && data.task !== data.total) return;
    lastProgress = now;
  }
  win.webContents.send(channel, data);
};

// Wrap handlers so errors reach the UI as { error }.
const handle = (channel, fn) =>
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) { return { ok: false, error: err.message || String(err) }; }
  });

/* ---- state ---- */
handle('state:get', () => {
  const s = store.load();
  return { profiles: s.profiles, selectedProfile: s.selectedProfile, ...auth.listAccounts() };
});

/* ---- accounts ---- */
handle('account:offline', name => auth.addOffline(name) && auth.listAccounts());
handle('account:microsoft', async () => { await auth.addMicrosoft(); return auth.listAccounts(); });
handle('account:select', id => { auth.selectAccount(id); return auth.listAccounts(); });
handle('account:remove', id => { auth.removeAccount(id); return auth.listAccounts(); });

/* ---- versions ---- */
handle('versions:list', () => versions.listVersions());
handle('fabric:supported', async mc => (await loaders.fabricLoaders(mc)).length > 0);

/* ---- profiles ---- */
handle('profile:save', p => {
  const s = store.load();
  const clean = {
    id: p.id || store.id(),
    name: String(p.name || 'New profile').slice(0, 40),
    version: p.version || 'latest-release',
    loader: ['vanilla', 'fabric', 'forge'].includes(p.loader) ? p.loader : 'vanilla',
    ram: Math.max(512, Math.min(65536, parseInt(p.ram, 10) || 4096)),
    jvmArgs: p.jvmArgs || '',
    javaPath: p.javaPath || ''
  };
  const prev = s.profiles.find(x => x.id === clean.id);
  clean.loaderVersion = prev && prev.loader === clean.loader && prev.version === clean.version ? (prev.loaderVersion || '') : '';
  const i = s.profiles.findIndex(x => x.id === clean.id);
  if (i >= 0) s.profiles[i] = clean; else s.profiles.push(clean);
  s.selectedProfile = clean.id;
  store.save();
  return { profiles: s.profiles, selectedProfile: s.selectedProfile };
});
handle('profile:delete', id => {
  const s = store.load();
  if (s.profiles.length <= 1) throw new Error('You need at least one profile.');
  s.profiles = s.profiles.filter(p => p.id !== id);
  if (s.selectedProfile === id) s.selectedProfile = s.profiles[0].id;
  store.save();
  return { profiles: s.profiles, selectedProfile: s.selectedProfile };
});
handle('profile:select', id => {
  const s = store.load();
  s.selectedProfile = id;
  store.save();
});
handle('profile:openFolder', id => shell.openPath(path.join(paths.instances, id)));

/* ---- mods ---- */
handle('mods:search', opts => mods.search(opts));
handle('mods:install', opts => mods.install(opts));
handle('mods:installed', (id, kind) => mods.listInstalled(id, kind));
handle('mods:remove', (id, file, kind) => { mods.remove(id, file, kind); return mods.listInstalled(id, kind); });
handle('mods:settings', () => mods.getSettings());
handle('mods:setKey', key => mods.setCurseForgeKey(key));
handle('mods:openFolder', (id, kind) => {
  const dir = path.join(paths.instances, id, (mods.KINDS[kind] || mods.KINDS.mod).folder);
  require('fs').mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});
handle('app:openLink', url => {
  if (!/^https:\/\/(www\.)?(console\.curseforge\.com|curseforge\.com|modrinth\.com)\//.test(url) && url !== 'https://aka.ms/MinecraftEULA') throw new Error('Refusing to open that link.');
  return shell.openExternal(url);
});

/* ---- modpacks ---- */
handle('packs:search', opts => modpacks.search(opts));
handle('packs:install', async opts => {
  const r = await modpacks.install(opts, send);
  const s = store.load();
  return { profile: r.profile, missing: r.missing, profiles: s.profiles, selectedProfile: s.selectedProfile };
});

/* ---- world hosting ---- */
const hostAccount = () => { const s = store.load(); return s.accounts.find(a => a.id === s.selectedAccount) || null; };
handle('host:settings', () => ({ settings: hosting.getSettings(), status: hosting.status(), account: (a => a && { name: a.name, type: a.type })(hostAccount()) }));
handle('host:save', raw => hosting.saveSettings(raw));
handle('host:start', raw => hosting.start(raw, send, hostAccount()));
handle('host:stop', () => hosting.stop());
handle('host:command', text => hosting.command(text));
handle('host:openFolder', id => { const dir = hosting.folder(id); require('fs').mkdirSync(dir, { recursive: true }); return shell.openPath(dir); });

/* ---- launching ---- */
handle('game:launch', (id, joinAddress) => launch.launchProfile(id, send, typeof joinAddress === 'string' && /^[A-Za-z0-9.\-:]{1,100}$/.test(joinAddress) ? joinAddress : undefined));
handle('game:stop', () => launch.stop());

app.whenReady().then(() => {
  // macOS dock icon (the window `icon` option is ignored there).
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(path.join(__dirname, 'build', 'icons', '512x512.png'));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
// Shut a running hosted world down cleanly (so the world saves) before the app quits.
let quitting = false;
app.on('before-quit', e => {
  if (quitting || hosting.status().state === 'stopped') return;
  e.preventDefault();
  quitting = true;
  hosting.stop();
  const t = setInterval(() => { if (hosting.status().state === 'stopped') { clearInterval(t); app.quit(); } }, 300);
  setTimeout(() => { hosting.killNow(); app.quit(); }, 30000);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
