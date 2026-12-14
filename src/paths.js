const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const base = path.join(app.getPath('userData'), 'BlockForge');
const dirs = {
  base,
  shared: path.join(base, 'shared'),          // versions, libraries, assets (shared by all profiles)
  instances: path.join(base, 'instances'),    // one game folder per profile (saves, mods, options)
  java: path.join(base, 'java'),
  cache: path.join(base, 'cache'),
  config: path.join(base, 'config.json')
};
for (const d of [dirs.base, dirs.shared, dirs.instances, dirs.java, dirs.cache]) {
  fs.mkdirSync(d, { recursive: true });
}
module.exports = dirs;
