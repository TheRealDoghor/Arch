const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const paths = require('./paths');
const store = require('./store');

const UA = 'ArchLauncher/1.0 (Minecraft launcher)';
const MODRINTH = 'https://api.modrinth.com/v2';
const CURSEFORGE = 'https://api.curseforge.com/v1';

// Files may only be downloaded from these hosts.
const HOSTS = new Set([
  'cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com',
  'edge.forgecdn.net', 'mediafilez.forgecdn.net', 'media.forgecdn.net'
]);

/* ---------------- helpers ---------------- */
async function getJson(url, opts = {}) {
  let res;
  try { res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.headers || {}) } }); }
  catch { throw new Error('Could not reach the modpack site. Check your internet connection.'); }
  if (res.status === 401 || res.status === 403) throw new Error('The site rejected the request (check your CurseForge API key).');
  if (!res.ok) throw new Error(`The site returned an error (HTTP ${res.status}).`);
  return res.json();
}

function cfKey() {
  const key = store.load().curseforgeKey;
  if (!key) throw new Error('Add your CurseForge API key first. You can do this on the Mods tab.');
  return { 'x-api-key': key };
}

function checkHost(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) throw new Error('Blocked a download from an unexpected host.');
}

// Resolve a path from a pack inside the instance folder. Throws on anything that escapes it.
function safeJoin(root, rel) {
  const dest = path.resolve(root, rel);
  if (dest !== root && !dest.startsWith(root + path.sep)) throw new Error(`Unsafe path in modpack: ${rel}`);
  return dest;
}

async function downloadTo(url, dest, hash) {
  checkHost(url);
  const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  if (hash?.value) {
    const got = crypto.createHash(hash.algo).update(fs.readFileSync(tmp)).digest('hex');
    if (got !== hash.value.toLowerCase()) { fs.rmSync(tmp, { force: true }); throw new Error('A downloaded file failed its checksum and was discarded.'); }
  }
  fs.renameSync(tmp, dest);
}

async function pool(items, size, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i], i); }
  }));
}

// Copy a pack's override folders (config files, scripts, etc.) into the instance, safely.
function extractOverrides(zip, folders, instDir) {
  let count = 0;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/\\/g, '/');
    const folder = folders.find(f => name.startsWith(f + '/'));
    if (!folder) continue;
    const dest = safeJoin(instDir, name.slice(folder.length + 1));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
    count++;
  }
  return count;
}

function createProfile({ name, mc, loader, loaderVersion, id }) {
  const s = store.load();
  const profile = { id, name: String(name).slice(0, 40), version: mc, loader, loaderVersion: loaderVersion || '', ram: 6144, jvmArgs: '', javaPath: '' };
  s.profiles.push(profile);
  s.selectedProfile = id;
  store.save();
  return profile;
}

function supportedLoader(name) {
  if (name === 'fabric' || name === 'forge') return name;
  throw new Error(`This modpack needs ${name}, which this launcher does not support yet. Only Fabric and Forge packs work.`);
}

/* ---------------- Modrinth (.mrpack) ---------------- */
async function searchModrinth(query) {
  const facets = [['project_type:modpack'], ['categories:fabric', 'categories:forge']];
  const q = new URLSearchParams({ query: query || '', limit: '20', index: query ? 'relevance' : 'downloads', facets: JSON.stringify(facets) });
  const data = await getJson(`${MODRINTH}/search?${q}`);
  return data.hits.map(h => ({
    source: 'modrinth', id: h.project_id, title: h.title, author: h.author,
    description: h.description, downloads: h.downloads, icon: h.icon_url || ''
  }));
}

const MR_LOADERS = { 'fabric-loader': 'fabric', forge: 'forge', neoforge: 'neoforge', 'quilt-loader': 'quilt' };

async function installModrinth(projectId, title, progress) {
  progress('Finding the latest version…', 0, 1);
  const versions = await getJson(`${MODRINTH}/project/${projectId}/version`);
  const v = versions.find(x => x.files?.some(f => f.filename.endsWith('.mrpack')));
  if (!v) throw new Error('This modpack has no downloadable .mrpack file.');
  const file = v.files.find(f => f.primary && f.filename.endsWith('.mrpack')) || v.files.find(f => f.filename.endsWith('.mrpack'));

  const packPath = path.join(paths.cache, `pack-${Date.now()}.mrpack`);
  progress('Downloading modpack…', 0, 1);
  await downloadTo(file.url, packPath, file.hashes?.sha512 ? { algo: 'sha512', value: file.hashes.sha512 } : null);

  let instDir = null;
  try {
    const zip = new AdmZip(packPath);
    const indexEntry = zip.getEntry('modrinth.index.json');
    if (!indexEntry) throw new Error('This file is not a valid Modrinth modpack.');
    const index = JSON.parse(indexEntry.getData().toString('utf8'));

    const deps = index.dependencies || {};
    const mc = deps.minecraft;
    if (!mc) throw new Error('The modpack does not say which Minecraft version it uses.');
    const loaderKey = Object.keys(MR_LOADERS).find(k => deps[k]);
    if (!loaderKey) throw new Error('The modpack does not say which mod loader it uses.');
    const loader = supportedLoader(MR_LOADERS[loaderKey]);

    const id = store.id();
    instDir = path.resolve(paths.instances, id);
    fs.mkdirSync(instDir, { recursive: true });

    const files = (index.files || []).filter(f => f.env?.client !== 'unsupported');
    let done = 0;
    await pool(files, 6, async f => {
      const dest = safeJoin(instDir, f.path);
      const url = (f.downloads || [])[0];
      if (!url) throw new Error(`No download link for ${f.path}`);
      await downloadTo(url, dest, f.hashes?.sha512 ? { algo: 'sha512', value: f.hashes.sha512 } : null);
      progress(`Downloading mods… (${path.basename(f.path)})`, ++done, files.length);
    });

    progress('Copying configuration…', files.length, files.length);
    extractOverrides(zip, ['overrides', 'client-overrides'], instDir);

    const profile = createProfile({ name: index.name || title, mc, loader, loaderVersion: deps[loaderKey], id });
    return { profile, missing: [] };
  } catch (err) {
    if (instDir) fs.rmSync(instDir, { recursive: true, force: true }); // do not leave a half-installed pack behind
    throw err;
  } finally {
    fs.rmSync(packPath, { force: true });
  }
}

/* ---------------- CurseForge ---------------- */
async function searchCurseForge(query) {
  const q = new URLSearchParams({ gameId: '432', classId: '4471', pageSize: '20', sortField: '2', sortOrder: 'desc' });
  if (query) q.set('searchFilter', query);
  const data = await getJson(`${CURSEFORGE}/mods/search?${q}`, { headers: cfKey() });
  return data.data.map(m => ({
    source: 'curseforge', id: String(m.id), title: m.name, author: m.authors?.[0]?.name || '',
    description: m.summary, downloads: m.downloadCount, icon: m.logo?.thumbnailUrl || '', url: m.links?.websiteUrl || ''
  }));
}

async function installCurseForge(modId, title, progress) {
  const headers = cfKey();
  progress('Finding the latest version…', 0, 1);
  const list = await getJson(`${CURSEFORGE}/mods/${modId}/files?pageSize=20`, { headers });
  const candidates = list.data.slice().sort((a, b) => new Date(b.fileDate) - new Date(a.fileDate));
  const f = candidates.find(x => x.downloadUrl && x.releaseType === 1) || candidates.find(x => x.downloadUrl);
  if (!f) throw new Error('The author of this modpack does not allow downloads outside the CurseForge website.');

  const packPath = path.join(paths.cache, `pack-${Date.now()}.zip`);
  progress('Downloading modpack…', 0, 1);
  await downloadTo(f.downloadUrl, packPath, null);

  let instDir = null;
  try {
    const zip = new AdmZip(packPath);
    const manEntry = zip.getEntry('manifest.json');
    if (!manEntry) throw new Error('This file is not a valid CurseForge modpack.');
    const man = JSON.parse(manEntry.getData().toString('utf8'));

    const mc = man.minecraft?.version;
    const ml = (man.minecraft?.modLoaders || []).find(l => l.primary) || (man.minecraft?.modLoaders || [])[0];
    if (!mc || !ml) throw new Error('The modpack does not say which Minecraft version or loader it uses.');
    const dash = ml.id.indexOf('-');
    const loader = supportedLoader(ml.id.slice(0, dash));
    const loaderVersion = ml.id.slice(dash + 1);

    const id = store.id();
    instDir = path.resolve(paths.instances, id);
    fs.mkdirSync(instDir, { recursive: true });

    const wanted = (man.files || []).filter(x => x.required !== false);
    const infos = new Map();
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100).map(x => x.fileID);
      const r = await getJson(`${CURSEFORGE}/mods/files`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileIds: chunk })
      });
      for (const info of r.data) infos.set(info.id, info);
    }

    const missing = [];
    let done = 0;
    await pool(wanted, 6, async w => {
      const info = infos.get(w.fileID);
      if (!info || !info.downloadUrl) {
        missing.push({ name: info?.fileName || `Mod ${w.projectID}`, url: `https://www.curseforge.com/projects/${w.projectID}` });
      } else {
        const lower = info.fileName.toLowerCase();
        const folder = lower.endsWith('.jar') ? 'mods' : lower.endsWith('.zip') ? 'resourcepacks' : null;
        if (folder) {
          const sha1 = (info.hashes || []).find(h => h.algo === 1)?.value;
          await downloadTo(info.downloadUrl, safeJoin(instDir, `${folder}/${path.basename(info.fileName)}`), sha1 ? { algo: 'sha1', value: sha1 } : null);
        }
      }
      progress(`Downloading mods… (${info?.fileName || 'file'})`, ++done, wanted.length);
    });

    progress('Copying configuration…', wanted.length, wanted.length);
    extractOverrides(zip, [man.overrides || 'overrides'], instDir);

    const profile = createProfile({ name: man.name || title, mc, loader, loaderVersion, id });
    return { profile, missing };
  } catch (err) {
    if (instDir) fs.rmSync(instDir, { recursive: true, force: true }); // do not leave a half-installed pack behind
    throw err;
  } finally {
    fs.rmSync(packPath, { force: true });
  }
}

/* ---------------- public API ---------------- */
async function search({ source, query }) {
  return source === 'curseforge' ? searchCurseForge(query) : searchModrinth(query);
}

let busy = false;
async function install({ source, id, title }, send) {
  if (busy) throw new Error('Another modpack is already installing.');
  busy = true;
  const progress = (label, done, total) => send('pack:progress', { label, done, total });
  try {
    return source === 'curseforge' ? await installCurseForge(String(id), title, progress) : await installModrinth(id, title, progress);
  } finally { busy = false; }
}

module.exports = { search, install };
