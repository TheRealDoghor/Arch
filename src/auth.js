const { Authenticator } = require('minecraft-launcher-core');
const crypto = require('crypto');
const store = require('./store');

// The UUID every offline-mode server derives from a username (md5 of "OfflinePlayer:<name>", version 3).
// Using the same one keeps your inventory, ops and permissions consistent on cracked servers.
function offlineUuid(name) {
  const h = crypto.createHash('md5').update('OfflinePlayer:' + name).digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  return h.toString('hex');
}

// Offline ("cracked") sign-in. user type "legacy" stops newer Minecraft versions from asking Mojang
// to verify the fake token, which is what used to show "Multiplayer is disabled" and block cracked servers.
function offlineAuth(name) {
  const uuid = offlineUuid(name);
  return { access_token: '0', client_token: uuid, uuid, name, user_properties: '{}', meta: { type: 'legacy', demo: false } };
}

// msmc is an ES module, so it is loaded lazily with a dynamic import.
let msmcMod;
const msmc = async () => (msmcMod ||= await import('msmc'));

function publicAccount(a) {
  return { id: a.id, type: a.type, name: a.name, uuid: a.uuid };
}

function listAccounts() {
  const s = store.load();
  return { accounts: s.accounts.map(publicAccount), selected: s.selectedAccount };
}

function addOffline(name) {
  name = String(name || '').trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) {
    throw new Error('Offline usernames must be 3-16 characters: letters, numbers or underscore.');
  }
  const s = store.load();
  const acc = { id: store.id(), type: 'offline', name, uuid: offlineUuid(name) };
  s.accounts.push(acc);
  s.selectedAccount = acc.id;
  store.save();
  return acc;
}

async function saveXbox(xbox) {
  const mc = await xbox.getMinecraft();
  const s = store.load();
  const existing = s.accounts.find(a => a.type === 'microsoft' && a.uuid === mc.profile.id);
  const acc = existing || { id: store.id(), type: 'microsoft' };
  acc.name = mc.profile.name;
  acc.uuid = mc.profile.id;
  acc.refresh = xbox.save();
  if (!existing) s.accounts.push(acc);
  s.selectedAccount = acc.id;
  store.save();
  return acc;
}

// Sign in through a pop-up window inside the launcher.
async function addMicrosoft() {
  const { Auth } = await msmc();
  const manager = new Auth('select_account');
  let xbox;
  try {
    xbox = await manager.launch('electron'); // official Microsoft sign-in window
  } catch (err) {
    if (String(err).includes('closed')) throw new Error('The sign-in window was closed before you finished.');
    throw new Error(err?.message || String(err));
  }
  return saveXbox(xbox);
}

function selectAccount(id) {
  const s = store.load();
  if (!s.accounts.find(a => a.id === id)) throw new Error('Unknown account');
  s.selectedAccount = id;
  store.save();
}

function removeAccount(id) {
  const s = store.load();
  s.accounts = s.accounts.filter(a => a.id !== id);
  if (s.selectedAccount === id) s.selectedAccount = s.accounts[0]?.id || null;
  store.save();
}

/** Returns an MCLC-compatible authorization object for the selected account. */
async function getAuthorization() {
  const s = store.load();
  const acc = s.accounts.find(a => a.id === s.selectedAccount);
  if (!acc) throw new Error('Add an account first (Accounts tab).');
  if (acc.type === 'offline') return offlineAuth(acc.name);

  const { Auth } = await msmc();
  const manager = new Auth('select_account');
  const xbox = await manager.refresh(acc.refresh);
  const mc = await xbox.getMinecraft();
  acc.refresh = xbox.save(); // refresh tokens rotate
  store.save();
  return mc.mclc();
}

module.exports = { offlineUuid, listAccounts, addOffline, addMicrosoft, selectAccount, removeAccount, getAuthorization };
