const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const paths = require('./paths');
const { getJson, getVanillaJson } = require('./versions');

/* ---------------- Fabric ---------------- */

async function fabricLoaders(mcVersion) {
  const list = await getJson(`https://meta.fabricmc.net/v2/versions/loader/${mcVersion}`);
  return list.map(l => ({ version: l.loader.version, stable: l.loader.stable }));
}

/**
 * Builds a complete (merged) version JSON for Fabric so MCLC can launch it as a
 * "custom" version. Returns the custom version id.
 */
async function prepareFabric(mcVersion, wantedLoader) {
  const loaders = await fabricLoaders(mcVersion);
  if (!loaders.length) throw new Error(`Fabric does not support Minecraft ${mcVersion}`);
  // Use the exact loader version a modpack asks for, otherwise the newest stable one.
  const loader = (loaders.find(l => l.version === wantedLoader) || loaders.find(l => l.stable) || loaders[0]).version;

  const profile = await getJson(
    `https://meta.fabricmc.net/v2/versions/loader/${mcVersion}/${loader}/profile/json`
  );
  const vanilla = await getVanillaJson(mcVersion);

  const merged = {
    ...vanilla,
    id: profile.id,
    mainClass: profile.mainClass,
    libraries: [...profile.libraries, ...vanilla.libraries],
    arguments: {
      game: [...(vanilla.arguments?.game || []), ...(profile.arguments?.game || [])],
      jvm: [...(vanilla.arguments?.jvm || []), ...(profile.arguments?.jvm || [])]
    }
  };
  delete merged.inheritsFrom;

  const dir = path.join(paths.shared, 'versions', profile.id);
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, `${profile.id}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(merged));
  return { customId: profile.id, versionJson: jsonPath };
}

/* ---------------- Forge ---------------- */

async function forgeVersion(mcVersion) {
  const promos = await getJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
  const v = promos.promos[`${mcVersion}-recommended`] || promos.promos[`${mcVersion}-latest`];
  if (!v) throw new Error(`Forge has no build for Minecraft ${mcVersion}`);
  return v;
}

async function prepareForge(mcVersion, wantedVersion) {
  const minor = parseInt(mcVersion.split('.')[1], 10);
  if (!(minor >= 13)) throw new Error('Forge support in this launcher starts at Minecraft 1.13.');

  const fv = wantedVersion || await forgeVersion(mcVersion);
  const full = `${mcVersion}-${fv}`;
  const file = path.join(paths.cache, `forge-${full}-installer.jar`);
  if (!fs.existsSync(file)) {
    const url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${full}/forge-${full}-installer.jar`;
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`Could not download Forge installer (HTTP ${res.status})`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
  }
  return { forgePath: file };
}

module.exports = { prepareFabric, prepareForge, fabricLoaders };
