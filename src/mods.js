const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const paths = require('./paths');
const store = require('./store');
const { resolveVersionId } = require('./versions');

const UA = 'ArchLauncher/1.0 (Minecraft launcher)';
const MODRINTH = 'https://api.modrinth.com/v2';
const CURSEFORGE = 'https://api.curseforge.com/v1';
const CF_LOADER = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };

// Mods may only be downloaded from these hosts.
const ALLOWED_HOSTS = new Set([
  'cdn.modrinth.com', 'edge.forgecdn.net', 'mediafilez.forgecdn.net', 'media.forgecdn.net'
]);

// What each kind of content is, where it goes, and how the two sites name it.
const KINDS = {
  mod:          { folder: 'mods',          ext: '.jar', modrinth: 'mod',          curseforge: 6,    loader: true,  label: 'mod' },
  resourcepack: { folder: 'resourcepacks', ext: '.zip', modrinth: 'resourcepack', curseforge: 12,   loader: false, label: 'resource pack' },
  shader:       { folder: 'shaderpacks',   ext: '.zip', modrinth: 'shader',       curseforge: 6552, loader: false, label: 'shader pack' }
};
const kindOf = k => KINDS[k] || KINDS.mod;

function modsDir(profileId, kind) {
  const dir = path.join(paths.instances, profileId, kindOf(kind).folder);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function context(profileId, kind) {
  const K = kindOf(kind);
  const profile = store.load().profiles.find(p => p.id === profileId);
  if (!profile) throw new Error('Profile not found.');
  if (K.loader && profile.loader === 'vanilla') {
    throw new Error('This profile is Vanilla. Set its mod loader to Fabric or Forge in the Profiles tab first.');
  }
  const mc = await resolveVersionId(profile.version);
  return { profile, mc, loader: profile.loader, dir: modsDir(profile.id, kind), K };
}

async function getJson(url, headers = {}) {
  let res;
  try { res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } }); }
  catch { throw new Error('Could not reach the mod site. Check your internet connection.'); }
  if (res.status === 403 || res.status === 401) throw new Error('The mod site rejected the request (check your API key).');
  if (!res.ok) throw new Error(`The mod site returned an error (HTTP ${res.status}).`);
  return res.json();
}

async function downloadFile(url, dir, filename, sha512, ext = '.jar') {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) throw new Error('Blocked a download from an unexpected host.');
  const safe = path.basename(filename).replace(/[^\w.\-+ ()\[\]]/g, '_');
  if (!safe.toLowerCase().endsWith(ext)) throw new Error(`Refusing to install a file that is not a ${ext} file.`);
  const dest = path.join(dir, safe);
  if (fs.existsSync(dest)) return { file: safe, skipped: true };

  const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  if (sha512) {
    const got = crypto.createHash('sha512').update(fs.readFileSync(tmp)).digest('hex');
    if (got !== sha512) { fs.rmSync(tmp, { force: true }); throw new Error('Downloaded file failed its checksum, so it was discarded.'); }
  }
  fs.renameSync(tmp, dest);
  return { file: safe, skipped: false };
}

/* ---------------- Modrinth ---------------- */
async function searchModrinth(query, ctx) {
  const facets = [[`project_type:${ctx.K.modrinth}`], [`versions:${ctx.mc}`]];
  if (ctx.K.loader) facets.push([`categories:${ctx.loader}`]);
  const q = new URLSearchParams({
    query: query || '', limit: '20', index: query ? 'relevance' : 'downloads', facets: JSON.stringify(facets)
  });
  const data = await getJson(`${MODRINTH}/search?${q}`);
  return data.hits.map(h => ({
    source: 'modrinth', id: h.project_id, title: h.title, author: h.author,
    description: h.description, downloads: h.downloads, icon: h.icon_url || ''
  }));
}

async function installModrinth(projectId, ctx, seen = new Set(), installed = []) {
  if (seen.has(projectId)) return installed;
  seen.add(projectId);
  const q = new URLSearchParams({ game_versions: JSON.stringify([ctx.mc]) });
  if (ctx.K.loader) q.set('loaders', JSON.stringify([ctx.loader]));
  const versions = await getJson(`${MODRINTH}/project/${projectId}/version?${q}`);
  if (!versions.length) throw new Error(`No version of this ${ctx.K.label} supports ${ctx.K.loader ? ctx.loader + ' for ' : ''}Minecraft ${ctx.mc}.`);
  const v = versions[0];
  const file = v.files.find(f => f.primary) || v.files[0];
  if (!file) throw new Error('This version has no downloadable file.');
  const r = await downloadFile(file.url, ctx.dir, file.filename, file.hashes?.sha512, ctx.K.ext);
  installed.push(r.file);
  for (const dep of v.dependencies || []) {
    if (ctx.K.loader && dep.dependency_type === 'required' && dep.project_id && seen.size < 15) {
      try { await installModrinth(dep.project_id, ctx, seen, installed); } catch { /* dependency unavailable */ }
    }
  }
  return installed;
}

/* ---------------- CurseForge ---------------- */
function cfHeaders() {
  const key = store.load().curseforgeKey;
  if (!key) throw new Error('Add your CurseForge API key first (it is free).');
  return { 'x-api-key': key };
}

async function searchCurseForge(query, ctx) {
  const headers = cfHeaders();
  const q = new URLSearchParams({
    gameId: '432', classId: String(ctx.K.curseforge), pageSize: '20', sortField: '2', sortOrder: 'desc', gameVersion: ctx.mc
  });
  if (ctx.K.loader) q.set('modLoaderType', String(CF_LOADER[ctx.loader] || 0));
  if (query) q.set('searchFilter', query);
  const data = await getJson(`${CURSEFORGE}/mods/search?${q}`, headers);
  return data.data.map(m => ({
    source: 'curseforge', id: String(m.id), title: m.name, author: m.authors?.[0]?.name || '',
    description: m.summary, downloads: m.downloadCount, icon: m.logo?.thumbnailUrl || '', url: m.links?.websiteUrl || ''
  }));
}

async function installCurseForge(modId, ctx, seen = new Set(), installed = []) {
  if (seen.has(modId)) return installed;
  seen.add(modId);
  const headers = cfHeaders();
  const q = new URLSearchParams({ gameVersion: ctx.mc, pageSize: '10' });
  if (ctx.K.loader) q.set('modLoaderType', String(CF_LOADER[ctx.loader] || 0));
  const data = await getJson(`${CURSEFORGE}/mods/${modId}/files?${q}`, headers);
  const f = data.data.find(x => x.downloadUrl) || data.data[0];
  if (!f) throw new Error(`No file of this ${ctx.K.label} supports ${ctx.K.loader ? ctx.loader + ' for ' : ''}Minecraft ${ctx.mc}.`);
  if (!f.downloadUrl) {
    throw new Error('The author does not allow downloads outside the CurseForge website. Download it from CurseForge and put it in the matching folder (use the Open folder button).');
  }
  const sha1 = (f.hashes || []).find(h => h.algo === 1)?.value;
  const r = await downloadFile(f.downloadUrl, ctx.dir, f.fileName, null, ctx.K.ext);
  if (sha1 && !r.skipped) {
    const got = crypto.createHash('sha1').update(fs.readFileSync(path.join(ctx.dir, r.file))).digest('hex');
    if (got !== sha1) { fs.rmSync(path.join(ctx.dir, r.file), { force: true }); throw new Error('Downloaded file failed its checksum, so it was discarded.'); }
  }
  installed.push(r.file);
  for (const dep of f.dependencies || []) {
    if (ctx.K.loader && dep.relationType === 3 && seen.size < 15) {
      try { await installCurseForge(String(dep.modId), ctx, seen, installed); } catch { /* dependency unavailable */ }
    }
  }
  return installed;
}

/* ---------------- public API ---------------- */
async function search({ source, query, profileId, kind }) {
  const ctx = await context(profileId, kind);
  const results = source === 'curseforge' ? await searchCurseForge(query, ctx) : await searchModrinth(query, ctx);
  return { results, mc: ctx.mc, loader: ctx.loader };
}

async function install({ source, id, profileId, kind }) {
  const ctx = await context(profileId, kind);
  return source === 'curseforge' ? installCurseForge(String(id), ctx) : installModrinth(id, ctx);
}

function listInstalled(profileId, kind) {
  const dir = modsDir(profileId, kind);
  const ext = kindOf(kind).ext;
  return fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith(ext)).sort();
}

function remove(profileId, file, kind) {
  const dir = modsDir(profileId, kind);
  const target = path.join(dir, path.basename(file));
  if (path.dirname(target) !== dir || !target.toLowerCase().endsWith(kindOf(kind).ext)) throw new Error('Invalid file.');
  fs.rmSync(target, { force: true });
}

function getSettings() { return { curseforgeKeySet: !!store.load().curseforgeKey }; }
function setCurseForgeKey(key) {
  const s = store.load();
  s.curseforgeKey = String(key || '').trim();
  store.save();
  return getSettings();
}

module.exports = { KINDS, search, install, listInstalled, remove, getSettings, setCurseForgeKey };
