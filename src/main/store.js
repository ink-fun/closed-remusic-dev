'use strict';

/** Настройки приложения в userData/settings.json. Токен шифруется через safeStorage ОС. */

const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

let cache = null;
const filePath = () => path.join(app.getPath('userData'), 'settings.json');

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(filePath(), 'utf8')) || {};
  } catch {
    cache = {};
  }
  return cache;
}

function save() {
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function get(key, fallback) {
  const v = load()[key];
  return v === undefined ? fallback : v;
}

function set(key, value) {
  load();
  if (value === undefined) delete cache[key];
  else cache[key] = value;
  save();
}

function canEncrypt() {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

/**
 * Настоящая ли защита. На Linux без Secret Service / KWallet Electron выбирает бэкенд basic_text:
 * isEncryptionAvailable() = true, но ключ вшит в Chromium — расшифровать может кто угодно.
 * Шифровать всё равно шифруем (хуже не будет), но в «О программе» честно пишем «не защищён».
 */
function isStrong() {
  if (!canEncrypt()) return false;
  if (process.platform !== 'linux') return true;
  try {
    const backend = typeof safeStorage.getSelectedStorageBackend === 'function' ? safeStorage.getSelectedStorageBackend() : '';
    return !!backend && backend !== 'basic_text' && backend !== 'unknown';
  } catch {
    return false;
  }
}

/** Прочие секреты (x_token для итогов года и т. п.): зашифрованы, если есть чем; иначе открытым текстом. */
function getSecret(name) {
  const v = load()[`secret:${name}`];
  if (!v || typeof v !== 'object') return null;
  if (v.enc) {
    try {
      return safeStorage.decryptString(Buffer.from(v.enc, 'base64'));
    } catch {
      return null;
    }
  }
  return typeof v.plain === 'string' ? v.plain : null;
}

function setSecret(name, value) {
  load();
  const key = `secret:${name}`;
  if (!value) delete cache[key];
  else cache[key] = canEncrypt() ? { enc: safeStorage.encryptString(String(value)).toString('base64') } : { plain: String(value) };
  save();
}

function getToken() {
  const s = load();
  if (s.tokenEnc) {
    try {
      return safeStorage.decryptString(Buffer.from(s.tokenEnc, 'base64'));
    } catch {
      return null;
    }
  }
  return s.token || null;
}

function setToken(token) {
  const s = load();
  delete s.token;
  delete s.tokenEnc;
  if (token) {
    if (canEncrypt()) s.tokenEnc = safeStorage.encryptString(token).toString('base64');
    else s.token = token;
  }
  save();
}

function isTokenEncrypted() {
  const s = load();
  if (!isStrong()) return false;
  return s.tokenEnc ? true : s.token ? false : canEncrypt();
}

module.exports = { get, set, getToken, setToken, isTokenEncrypted, isStrong, getSecret, setSecret };
