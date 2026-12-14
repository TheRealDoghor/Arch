// World hosting: runs a real Minecraft dedicated server on this computer.
// Friends join with your address. Vanilla and Fabric profiles are supported.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const paths = require('./paths');
const store = require('./store');
const { offlineUuid } = require('./auth');
const { resolveVersionId, getVanillaJson, getJson } = require('./versions');
const { fabricLoaders } = require('./loaders');
const { ensureJava } = require('./java');

const serversDir = path.join(paths.base, 'servers');
fs.mkdirSync(serversDir, { recursive: true });

const MODES = ['survival', 'creative', 'adventure', 'spectator'];
const DIFFS = ['peaceful', 'easy', 'normal', 'hard'];
const DOWNLOAD_HOSTS = ['piston-data.mojang.com', 'launcher.mojang.com', 'meta.fabricmc.net'];

const DEFAULTS = {
  profileId: null, gamemode: 'survival', difficulty: 'normal', maxPlayers: 8, port: 25565,
  cheats: false, onlineMode: true, ram: 2048, motd: 'A world hosted with Arch Launcher', eula: false
};

let proc = null;
let state = 'stopped'; // stopped | preparing | starting | running | stopping
let current = null;    // { profileId, port }
let killTimer = null;
let emit = () => {};

/* ---------------- settings ---------------- */

function sanitize(raw = {}) {
  const s = store.load();
  const out = { ...DEFAULTS, ...(s.hosting || {}), ...raw };
  const int = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  out.gamemode = MODES.includes(out.gamemode) ? out.gamemode : DEFAULTS.gamemode;
  out.difficulty = DIFFS.includes(out.difficulty) ? out.difficulty : DEFAULTS.difficulty;
  out.maxPlayers = int(out.maxPlayers, 1, 100, DEFAULTS.maxPlayers);
  out.port = int(out.port, 1024, 65535, DEFAULTS.port);
  out.ram = int(out.ram, 1024, 32768, DEFAULTS.ram);
  out.cheats = !!out.cheats;
  out.onlineMode = out.onlineMode !== false;
  out.eula = !!out.eula;
  out.motd = String(out.motd || DEFAULTS.motd).replace(/[\r\n\\=:#!]/g, ' ').trim().slice(0, 60) || DEFAULTS.motd;
  if (!s.profiles.some(p => p.id === out.profileId)) out.profileId = s.selectedProfile;
  return out;
}

function getSettings() { return sanitize(); }

function saveSettings(raw) {
  const clean = sanitize(raw);
  const s = store.load();
  s.hosting = clean;
  store.save();
  return clean;
}

/* ---------------- files ---------------- */

const dirFor = profileId => path.join(serversDir, profileId.replace(/[^A-Za-z0-9_-]/g, '_'));

// Merge keys into server.properties, keeping every other line the player may have edited.
function writeProperties(dir, values) {
  const file = path.join(dir, 'server.properties');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const done = new Set();
  const next = lines.map(line => {
    const m = /^([^#=\s][^=]*)=/.exec(line);
    if (m && Object.prototype.hasOwnProperty.call(values, m[1])) { done.add(m[1]); return `${m[1]}=${values[m[1]]}`; }
    return line;
  });
  for (const [k, v] of Object.entries(values)) if (!done.has(k)) next.push(`${k}=${v}`);
  fs.writeFileSync(file, next.join('\n').replace(/\n+$/, '') + '\n');
}

function dashed(uuid) {
  const u = String(uuid || '').replace(/-/g, '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(u) ? `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}` : null;
}

// "Allow cheats" = make the host an operator on their own server.
function syncOps(dir, account, cheats) {
  const id = dashed(account?.type === 'offline' ? offlineUuid(account.name) : account?.uuid);
  if (!id) return;
  const file = path.join(dir, 'ops.json');
  let ops = [];
  try { ops = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(ops)) ops = []; } catch { /* new file */ }
  ops = ops.filter(o => String(o.uuid).toLowerCase() !== id);
  if (cheats) ops.push({ uuid: id, name: account.name, level: 4, bypassesPlayerLimit: false });
  fs.writeFileSync(file, JSON.stringify(ops, null, 2));
}

async function download(url, dest, sha1) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !DOWNLOAD_HOSTS.includes(u.hostname)) throw new Error('Blocked a download from an unexpected host.');
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Could not download the server (HTTP ${res.status}).`);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  if (sha1) {
    const h = crypto.createHash('sha1').update(fs.readFileSync(tmp)).digest('hex');
    if (h !== sha1) { fs.rmSync(tmp, { force: true }); throw new Error('The downloaded server file is corrupt. Try again.'); }
  }
  fs.renameSync(tmp, dest);
}

async function ensureServerJar(dir, mcVersion, vanilla, loader, wantedLoader, say) {
  if (loader === 'vanilla') {
    const jar = path.join(dir, `server-${mcVersion}.jar`);
    if (fs.existsSync(jar)) return jar;
    const dl = vanilla.downloads?.server;
    if (!dl) throw new Error(`Minecraft ${mcVersion} has no downloadable server.`);
    say(`Downloading Minecraft server ${mcVersion}…`);
    await download(dl.url, jar, dl.sha1);
    return jar;
  }
  if (loader === 'fabric') {
    const loaders = await fabricLoaders(mcVersion);
    if (!loaders.length) throw new Error(`Fabric does not support Minecraft ${mcVersion}.`);
    const lv = (loaders.find(l => l.version === wantedLoader) || loaders.find(l => l.stable) || loaders[0]).version;
    const jar = path.join(dir, `fabric-server-${mcVersion}-${lv}.jar`);
    if (fs.existsSync(jar)) return jar;
    const installers = await getJson('https://meta.fabricmc.net/v2/versions/installer');
    const inst = (installers.find(i => i.stable) || installers[0]).version;
    say(`Downloading Fabric server ${mcVersion}…`);
    await download(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(lv)}/${encodeURIComponent(inst)}/server/jar`, jar);
    return jar;
  }
  throw new Error('Hosting supports Vanilla and Fabric profiles. Pick one of those (Forge servers are not supported yet).');
}

/* ---------------- status / addresses ---------------- */

function addresses(port) {
  const out = [{ label: 'On this computer', address: `localhost:${port}` }];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) out.push({ label: 'Same Wi-Fi / network', address: `${n.address}:${port}` });
    }
  }
  return out;
}

function status() {
  return { state, profileId: current?.profileId || null, port: current?.port || null, addresses: current ? addresses(current.port) : [] };
}

/* ---------------- start / stop ---------------- */

async function start(raw, send, account) {
  if (proc || state !== 'stopped') throw new Error('The world is already running.');
  const opts = saveSettings(raw);
  if (!opts.eula) throw new Error('Please accept the Minecraft EULA first.');

  const s = store.load();
  const profile = s.profiles.find(p => p.id === opts.profileId);
  if (!profile) throw new Error('Profile not found.');
  if (profile.loader === 'forge') throw new Error('Hosting supports Vanilla and Fabric profiles. Pick one of those (Forge servers are not supported yet).');

  const say = msg => send('host:log', `[Arch] ${msg}`);
  emit = send;
  const setState = st => { state = st; send('host:state', status()); };
  current = { profileId: profile.id, port: opts.port };
  setState('preparing');

  try {
    const mcVersion = await resolveVersionId(profile.version);
    const vanilla = await getVanillaJson(mcVersion);
    const dir = dirFor(profile.id);
    fs.mkdirSync(dir, { recursive: true });

    const jar = await ensureServerJar(dir, mcVersion, vanilla, profile.loader, profile.loaderVersion, say);
    let java = profile.javaPath || await ensureJava(vanilla.javaVersion?.majorVersion || 8, say);
    if (process.platform === 'win32') { // javaw has no console output; use java.exe next to it
      const exe = path.join(path.dirname(java), 'java.exe');
      if (fs.existsSync(exe)) java = exe;
    }

    fs.writeFileSync(path.join(dir, 'eula.txt'), '# You accepted the Minecraft EULA (https://aka.ms/MinecraftEULA) in Arch Launcher.\neula=true\n');
    writeProperties(dir, {
      'server-port': opts.port, gamemode: opts.gamemode, difficulty: opts.difficulty, 'max-players': opts.maxPlayers,
      'online-mode': opts.onlineMode, 'enforce-secure-profile': opts.onlineMode, motd: opts.motd
    });
    syncOps(dir, account, opts.cheats);

    say(`Starting ${profile.loader === 'fabric' ? 'Fabric ' : ''}server ${mcVersion} on port ${opts.port}…`);
    setState('starting');
    const child = spawn(java, [`-Xmx${opts.ram}M`, '-Xms512M', '-jar', path.basename(jar), 'nogui'], { cwd: dir, windowsHide: true });
    proc = child;

    let buf = '';
    const onData = chunk => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const line of lines) {
        send('host:log', line);
        if (state === 'starting' && /\bDone \(/.test(line)) setState('running');
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', err => { say(`Could not start Java: ${err.message}`); });
    child.on('close', code => {
      clearTimeout(killTimer);
      if (buf) send('host:log', buf);
      proc = null; current = null;
      say(code === 0 || code === null ? 'Server stopped.' : `Server stopped (exit code ${code}).`);
      setState('stopped');
    });
  } catch (err) {
    proc = null; current = null; setState('stopped');
    throw err;
  }
  return status();
}

function stop() {
  if (!proc) return;
  state = 'stopping';
  emit('host:state', status());
  try { proc.stdin.write('stop\n'); } catch { /* already gone */ }
  clearTimeout(killTimer);
  killTimer = setTimeout(() => { try { proc && proc.kill(); } catch { /* ignore */ } }, 25000);
}

function command(text) {
  if (!proc || state === 'stopping') throw new Error('The world is not running.');
  const line = String(text || '').replace(/[\r\n]+/g, ' ').trim().replace(/^\//, '');
  if (!line) return;
  proc.stdin.write(line + '\n');
}

function folder(profileId) { return dirFor(profileId); }
function killNow() { try { proc && proc.kill(); } catch { /* ignore */ } }

module.exports = { getSettings, saveSettings, start, stop, command, status, folder, killNow };
