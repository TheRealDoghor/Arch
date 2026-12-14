const path = require('path');
const fs = require('fs');
const { Client } = require('minecraft-launcher-core');
const paths = require('./paths');
const store = require('./store');
const auth = require('./auth');
const { resolveVersionId, getVanillaJson } = require('./versions');
const { ensureJava } = require('./java');
const { prepareFabric, prepareForge } = require('./loaders');

let running = null; // only one game at a time

async function launchProfile(profileId, send, joinAddress) {
  if (running) throw new Error('The game is already running.');
  const s = store.load();
  const profile = s.profiles.find(p => p.id === profileId);
  if (!profile) throw new Error('Profile not found');

  const status = msg => send('launch:status', msg);

  status('Signing in…');
  const authorization = await auth.getAuthorization();

  const mcVersion = await resolveVersionId(profile.version);
  status(`Preparing Minecraft ${mcVersion}…`);
  const vanilla = await getVanillaJson(mcVersion);

  let javaPath = profile.javaPath;
  if (!javaPath) {
    javaPath = await ensureJava(vanilla.javaVersion?.majorVersion || 8, status);
  }

  const gameDir = path.join(paths.instances, profile.id);
  fs.mkdirSync(gameDir, { recursive: true });

  const opts = {
    authorization,
    root: paths.shared,
    javaPath,
    version: { number: mcVersion, type: vanilla.type },
    memory: { max: `${profile.ram}M`, min: `${Math.min(profile.ram, 1024)}M` },
    overrides: { gameDirectory: gameDir }
  };
  if (profile.jvmArgs?.trim()) opts.customArgs = profile.jvmArgs.trim().split(/\s+/);

  if (joinAddress) {
    // Join the player's own hosted world straight away. Minecraft 1.20+ uses quick play; older versions use --server/--port.
    const modern = JSON.stringify(vanilla.arguments || {}).includes('quickPlayMultiplayer');
    opts.quickPlay = { type: modern ? 'multiplayer' : 'legacy', identifier: joinAddress };
  }

  if (profile.loader === 'fabric') {
    status('Preparing Fabric…');
    const f = await prepareFabric(mcVersion, profile.loaderVersion);
    opts.version.custom = f.customId;
    opts.overrides.versionJson = f.versionJson;
  } else if (profile.loader === 'forge') {
    status('Preparing Forge…');
    const f = await prepareForge(mcVersion, profile.loaderVersion);
    opts.forge = f.forgePath;
  }

  const launcher = new Client();
  launcher.on('debug', e => send('launch:log', String(e)));
  launcher.on('data', e => send('launch:log', String(e)));
  launcher.on('progress', e => send('launch:progress', e));
  launcher.on('close', code => {
    running = null;
    send('launch:closed', code);
  });

  status('Downloading game files…');
  const proc = await launcher.launch(opts);
  if (!proc) throw new Error('Launch failed – see the log for details.');
  running = proc;
  status('Game started');
  return true;
}

function stop() {
  if (running) running.kill();
}

module.exports = { launchProfile, stop };
