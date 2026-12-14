const fs = require('fs');
const path = require('path');
const os = require('os');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const paths = require('./paths');

function platform() {
  const p = process.platform;
  const os_ = p === 'win32' ? 'windows' : p === 'darwin' ? 'mac' : 'linux';
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  return { os: os_, arch };
}

function javaExeName() {
  return process.platform === 'win32' ? 'javaw.exe' : 'java';
}

function findJavaBinary(dir) {
  // Walk the extracted runtime looking for bin/java(w)
  const exe = javaExeName();
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name === exe && path.basename(cur) === 'bin') return full;
    }
  }
  return null;
}

/**
 * Make sure a JRE for the given major version exists (Adoptium Temurin).
 * Returns the path to the java executable.
 */
async function ensureJava(major, onStatus = () => {}) {
  const dest = path.join(paths.java, `jre-${major}`);
  const existing = fs.existsSync(dest) && findJavaBinary(dest);
  if (existing) return existing;

  const { os: o, arch } = platform();
  const url = `https://api.adoptium.net/v3/binary/latest/${major}/ga/${o}/${arch}/jre/hotspot/normal/eclipse`;
  onStatus(`Downloading Java ${major}…`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Could not download Java ${major} (HTTP ${res.status})`);

  const isZip = process.platform === 'win32';
  const archive = path.join(os.tmpdir(), `blockforge-java-${major}${isZip ? '.zip' : '.tar.gz'}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(archive));

  onStatus(`Installing Java ${major}…`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  if (isZip) {
    const AdmZip = require('adm-zip');
    new AdmZip(archive).extractAllTo(dest, true);
  } else {
    const tar = require('tar');
    await tar.x({ file: archive, cwd: dest });
  }
  fs.rmSync(archive, { force: true });

  const bin = findJavaBinary(dest);
  if (!bin) throw new Error('Java was downloaded but no executable was found.');
  if (process.platform !== 'win32') fs.chmodSync(bin, 0o755);
  return bin;
}

module.exports = { ensureJava };
