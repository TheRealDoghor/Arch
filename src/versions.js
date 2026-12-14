const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function getManifest() {
  const cacheFile = path.join(paths.cache, 'version_manifest.json');
  try {
    const m = await getJson(MANIFEST_URL);
    fs.writeFileSync(cacheFile, JSON.stringify(m));
    return m;
  } catch (err) {
    if (fs.existsSync(cacheFile)) return JSON.parse(fs.readFileSync(cacheFile, 'utf8')); // offline fallback
    throw new Error('Could not reach the Minecraft servers. Check your internet connection and try again.');
  }
}

async function listVersions() {
  const m = await getManifest();
  return {
    latest: m.latest,
    versions: m.versions.map(v => ({ id: v.id, type: v.type, releaseTime: v.releaseTime }))
  };
}

async function resolveVersionId(id) {
  if (id !== 'latest-release' && id !== 'latest-snapshot') return id;
  const m = await getManifest();
  return id === 'latest-release' ? m.latest.release : m.latest.snapshot;
}

// Full vanilla version JSON (cached on disk).
async function getVanillaJson(mcVersion) {
  const local = path.join(paths.shared, 'versions', mcVersion, `${mcVersion}.json`);
  if (fs.existsSync(local)) return JSON.parse(fs.readFileSync(local, 'utf8'));
  const m = await getManifest();
  const entry = m.versions.find(v => v.id === mcVersion);
  if (!entry) throw new Error(`Unknown Minecraft version ${mcVersion}`);
  const json = await getJson(entry.url);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, JSON.stringify(json));
  return json;
}

module.exports = { listVersions, resolveVersionId, getVanillaJson, getJson };
