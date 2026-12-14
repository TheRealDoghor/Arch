const fs = require('fs');
const crypto = require('crypto');
const paths = require('./paths');

const defaults = {
  profiles: [
    { id: 'default', name: 'Latest Release', version: 'latest-release', loader: 'vanilla', ram: 4096, jvmArgs: '', javaPath: '' }
  ],
  selectedProfile: 'default',
  accounts: [],            // { id, type: 'offline'|'microsoft', name, uuid, refresh? }
  selectedAccount: null
};

let data = null;

function load() {
  if (data) return data;
  try {
    data = { ...defaults, ...JSON.parse(fs.readFileSync(paths.config, 'utf8')) };
  } catch {
    data = JSON.parse(JSON.stringify(defaults));
  }
  return data;
}

function save() {
  fs.writeFileSync(paths.config, JSON.stringify(data, null, 2));
}

const id = () => crypto.randomBytes(6).toString('hex');

module.exports = { load, save, id };
