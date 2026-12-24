'use strict';
// Установщик Windows одним файлом .exe (NSIS, через electron-builder).
// Внутри — готовое приложение вместе со средой Electron, поэтому интернет при установке не нужен.
//   node scripts/build-exe.js            → dist/ReMusic-<версия>-Setup.exe     (обычный установщик)
//   node scripts/build-exe.js portable   → dist/ReMusic-<версия>-portable.exe  (без установки)
//   node scripts/build-exe.js all        → оба файла
//   ... --official                       → официальный Electron без Widevine (без загрузки castlabs)
//
// Среда по умолчанию — Electron от castlabs с Widevine (как в install.ps1): скрипт один раз скачивает
// его в build/cache, проверяет SHA-256 и распаковывает. Если скачать не удалось — берётся
// официальный Electron из devDependencies (всё работает, кроме полных треков Spotify).
// Имя и значок в самой программе записывает rcedit (build/cache/rcedit-x64.exe или YRM_RCEDIT):
// встроенную правку electron-builder мы отключаем — она тянет winCodeSign, который на Windows
// без прав администратора часто падает с «Cannot create symbolic link».
// Папку программы (dist/win-unpacked) скрипт собирает сам, а electron-builder получает её готовой
// (prepackaged) и только делает из неё установщик: его поиск node_modules ломается на новых npm.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const CACHE = path.join(ROOT, 'build', 'cache');
const ICO = path.join(ROOT, 'build', 'icon.ico');
const FILE_BASE = pkg.productName.replace(/\s+/g, '-');
const FALLBACK_VERSION = require('electron/package.json').version;

// Те же версия и контрольная сумма, что в scripts/build-setup.js.
const CASTLABS = {
  version: '44.10.1+wvcus',
  sha256: 'f118d8b611998270acfdc85872d12203035078f07252a761822e9324223302e6',
};
const CASTLABS_FILE = `electron-v${CASTLABS.version}-win32-x64.zip`;
const CASTLABS_URL = `https://github.com/castlabs/electron-releases/releases/download/v${encodeURIComponent(CASTLABS.version)}/${encodeURIComponent(CASTLABS_FILE)}`;

const RCEDIT_URL = 'https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe';
const RCEDIT_SHA256 = '3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a';
const RCEDIT_CACHE = path.join(CACHE, 'rcedit-x64.exe');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} МБ`;

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Распаковка ZIP средствами Node (без unzip/tar/PowerShell). */
function unzip(file, dest) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${path.basename(file)}: это не ZIP-архив`);
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw new Error(`${path.basename(file)}: ZIP64 не поддерживается`);
  const root = path.resolve(dest);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error(`${path.basename(file)}: повреждён каталог архива`);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const xlen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    off += 46 + nlen + xlen + clen;
    const out = path.resolve(root, name);
    if (out !== root && !out.startsWith(root + path.sep)) throw new Error(`Недопустимый путь в архиве: ${name}`);
    if (name.endsWith('/')) {
      fs.mkdirSync(out, { recursive: true });
      continue;
    }
    if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error(`${path.basename(file)}: повреждён файл ${name}`);
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const data = buf.subarray(start, start + csize);
    let raw;
    if (method === 0) raw = data;
    else if (method === 8) raw = zlib.inflateRawSync(data);
    else throw new Error(`${name}: неподдерживаемое сжатие (${method})`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, raw);
  }
}

/** Папка с распакованным Electron от castlabs или null, если его не удалось получить. */
async function castlabsDist() {
  const dir = path.join(CACHE, `electron-v${CASTLABS.version}-win32-x64`);
  const mark = path.join(dir, '.yrm-ok');
  if (fs.existsSync(mark) && fs.existsSync(path.join(dir, 'electron.exe'))) return dir;
  fs.mkdirSync(CACHE, { recursive: true });
  const zip = path.join(CACHE, CASTLABS_FILE);
  if (!fs.existsSync(zip) || sha256(fs.readFileSync(zip)) !== CASTLABS.sha256) {
    console.log(`Скачиваю Electron ${CASTLABS.version} с Widevine (около 150 МБ, один раз):\n  ${CASTLABS_URL}`);
    let buf;
    try {
      buf = await download(CASTLABS_URL);
    } catch (e) {
      console.warn(`  не получилось: ${e.message}`);
      return null;
    }
    const got = sha256(buf);
    if (got !== CASTLABS.sha256) {
      console.warn(`  контрольная сумма не совпала (${got}) — файл не используется`);
      return null;
    }
    fs.writeFileSync(zip, buf);
  }
  console.log('Распаковываю Electron…');
  fs.rmSync(dir, { recursive: true, force: true });
  unzip(zip, dir);
  if (!fs.existsSync(path.join(dir, 'electron.exe'))) throw new Error('В архиве Electron нет electron.exe');
  fs.writeFileSync(mark, CASTLABS.version);
  return dir;
}

/** rcedit-x64.exe с проверкой SHA-256: YRM_RCEDIT, кэш build/cache или загрузка с GitHub. */
async function rcedit() {
  const ok = (f) => !!f && fs.existsSync(f) && sha256(fs.readFileSync(f)) === RCEDIT_SHA256;
  const given = process.env.YRM_RCEDIT;
  if (given) {
    if (!ok(given)) throw new Error(`YRM_RCEDIT: нет файла ${given} или не совпала контрольная сумма rcedit 2.0.0`);
    return given;
  }
  if (ok(RCEDIT_CACHE)) return RCEDIT_CACHE;
  console.log(`Скачиваю rcedit: ${RCEDIT_URL}`);
  let buf;
  try {
    buf = await download(RCEDIT_URL);
  } catch (e) {
    console.warn(`  rcedit не скачался (${e.message}) — у программы останутся имя и значок Electron`);
    return null;
  }
  if (sha256(buf) !== RCEDIT_SHA256) {
    console.warn('  rcedit: контрольная сумма не совпала — файл не используется');
    return null;
  }
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(RCEDIT_CACHE, buf);
  return RCEDIT_CACHE;
}

/** Имя, описание, версия и значок в самом .exe (то же, что делает install.ps1). */
function brandExe(RCEDIT, appOutDir, productFilename) {
  const exe = path.join(appOutDir, `${productFilename}.exe`);
  const sig = path.join(appOutDir, 'electron.exe.sig');
  const ver = pkg.version.replace(/[^0-9.]/g, '');
  let done = false;
  if (!RCEDIT) {
    // уже предупредили выше
  } else if (process.platform !== 'win32') {
    console.warn('  rcedit работает только на Windows — у программы останутся имя и значок Electron');
  } else {
    const r = spawnSync(RCEDIT, [
      exe,
      '--set-version-string', 'FileDescription', pkg.productName,
      '--set-version-string', 'ProductName', pkg.productName,
      '--set-version-string', 'CompanyName', pkg.author,
      '--set-version-string', 'InternalName', pkg.productName,
      '--set-version-string', 'OriginalFilename', `${pkg.productName}.exe`,
      '--set-version-string', 'LegalCopyright', 'ReMusic',
      '--set-file-version', ver,
      '--set-product-version', ver,
      '--set-icon', ICO,
    ], { stdio: 'inherit' });
    done = !r.error && r.status === 0;
    if (!done) console.warn('  rcedit не справился — у программы останутся имя и значок Electron');
  }
  if (!fs.existsSync(sig)) return;
  // Файл изменён — подпись castlabs больше не подходит. Не изменён — переносим её под новое имя.
  if (done) fs.rmSync(sig, { force: true });
  else fs.renameSync(sig, `${exe}.sig`);
}

const { stageApp, packApp } = require('./asar-app');
const KEEP_LOCALES = ['ru.pak', 'en-US.pak'];

async function makeAsar(out) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-asar-'));
  try {
    // onnxruntime-node распаковывается рядом с app.asar: нативные .node/.dll
    // не загружаются из архива. Остальные зависимости едут внутри app.asar.
    stageApp(stage, ['win32-x64']);
    await packApp(stage, out);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * Готовая к запуску папка программы (dist/win-unpacked) — собираем её сами, без electron-builder.
 * Его собственная упаковка на новых версиях npm падает на поиске node_modules
 * («No JSON content found in output»), поэтому app.asar и runtime-модули кладём вручную.
 */
async function prepackage(electronDir, RCEDIT) {
  const out = path.join(ROOT, 'dist', 'win-unpacked');
  const exeName = `${pkg.productName}.exe`;
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.cpSync(electronDir, out, { recursive: true, filter: (from) => path.basename(from) !== '.yrm-ok' });
  if (!fs.existsSync(path.join(out, 'electron.exe'))) throw new Error(`В ${electronDir} нет electron.exe`);
  fs.renameSync(path.join(out, 'electron.exe'), path.join(out, exeName));
  // Лишние языки Chromium — минус ~40 МБ.
  const loc = path.join(out, 'locales');
  if (fs.existsSync(loc)) for (const f of fs.readdirSync(loc)) if (!KEEP_LOCALES.includes(f)) fs.rmSync(path.join(loc, f), { force: true });
  const res = path.join(out, 'resources');
  fs.mkdirSync(res, { recursive: true });
  fs.rmSync(path.join(res, 'default_app.asar'), { force: true });
  await makeAsar(path.join(res, 'app.asar'));
  console.log(`app.asar: ${(fs.statSync(path.join(res, 'app.asar')).size / 1024).toFixed(0)} КБ`);
  brandExe(RCEDIT, out, pkg.productName);
  return out;
}

async function main() {
  const args = process.argv.slice(2).map((a) => a.toLowerCase());
  const official = args.includes('--official') || process.env.YRM_OFFICIAL === '1';
  const mode = args.find((a) => !a.startsWith('--')) || 'setup';
  const TARGETS = { setup: ['nsis'], nsis: ['nsis'], portable: ['portable'], all: ['nsis', 'portable'] };
  if (!TARGETS[mode]) {
    console.error(`Неизвестный вариант «${mode}». Доступно: setup, portable, all.`);
    process.exit(2);
  }

  let builder;
  try {
    builder = require('electron-builder');
  } catch {
    console.error('Не найден electron-builder. Выполните «npm install» и запустите сборку снова.');
    process.exit(1);
  }

  let electronDir = null;
  let electronVersion = FALLBACK_VERSION;
  if (!official) {
    electronDir = await castlabsDist();
    if (electronDir) electronVersion = CASTLABS.version.split('+')[0];
    else console.warn(`Беру официальный Electron ${FALLBACK_VERSION}: всё работает, кроме полных треков Spotify.`);
  }
  if (!electronDir) {
    if (process.platform !== 'win32') throw new Error('Официальный Electron из node_modules — не для Windows. Соберите на Windows или без --official');
    electronDir = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
  }
  const RCEDIT = await rcedit();
  console.log(`Electron ${electronVersion === FALLBACK_VERSION ? FALLBACK_VERSION + ' (официальный)' : CASTLABS.version + ' (castlabs, Widevine)'}`);

  const appDir = await prepackage(electronDir, RCEDIT);

  const config = {
    appId: 'YRM.YandexReMusic', // = APP_USER_MODEL_ID в src/main/main.js: ярлыки связываются с окном
    productName: pkg.productName,
    copyright: `© ${new Date().getFullYear()} ${pkg.author}`,
    directories: { output: 'dist', buildResources: 'installer' },
    npmRebuild: false,
    electronVersion,
    publish: null,
    win: {
      icon: ICO,
      signAndEditExecutable: false,
    },
    nsis: {
      oneClick: false,
      perMachine: false, // по умолчанию «только для меня» — права администратора не нужны
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: pkg.productName,
      uninstallDisplayName: pkg.productName,
      installerIcon: ICO,
      uninstallerIcon: ICO,
      installerHeaderIcon: ICO,
      runAfterFinish: true,
      deleteAppDataOnUninstall: false, // настройки, токен и офлайн-треки остаются
      language: '1049',
      installerLanguages: ['ru_RU', 'en_US'],
      artifactName: `${FILE_BASE}-${pkg.version}-Setup.exe`,
    },
    portable: {
      artifactName: `${FILE_BASE}-${pkg.version}-portable.exe`,
    },
  };

  // prepackaged: electron-builder только заворачивает готовую папку в установщик —
  // node_modules он не ищет и приложение заново не упаковывает.
  const files = await builder.build({
    targets: builder.Platform.WINDOWS.createTarget(TARGETS[mode], builder.Arch.x64),
    prepackaged: appDir,
    config,
    publish: 'never',
  });
  console.log('');
  for (const f of files.filter((x) => /\.exe$/i.test(x))) {
    console.log(`Готово: ${path.relative(ROOT, f)} (${mb(fs.statSync(f).size)})`);
  }
  console.log(`Папка программы без установки: ${path.relative(ROOT, appDir)}\\${pkg.productName}.exe`);
}

main().catch((e) => {
  console.error('\nОшибка:', (e && e.stack) || e);
  process.exit(1);
});
