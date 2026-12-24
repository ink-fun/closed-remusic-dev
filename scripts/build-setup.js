'use strict';
// Лёгкие установщики (несколько МБ): само приложение без среды Electron.
// Скрипт установки скачивает с GitHub Electron от castlabs (с модулем защиты звука Widevine —
// он нужен для полных треков Spotify), проверяет SHA-256 и собирает приложение на компьютере
// пользователя. Если эту сборку скачать не удалось — берёт официальный Electron (без Widevine).
// На Windows вместе со скриптом идёт rcedit (MIT, github.com/electron/rcedit): им программа
// получает своё имя и значок — в диспетчере задач она называется «ReMusic», а не «Electron».
//   node scripts/build-setup.js   → dist/ReMusic-<версия>-win-setup.zip
//                                   dist/ReMusic-<версия>-linux-setup.tar.gz

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
// Официальный Electron из node_modules — запасной вариант (и среда для разработки).
const FALLBACK_VERSION = require('electron/package.json').version;
const CHECKSUMS = require('electron/checksums.json');
// Основная среда: Electron с Widevine от castlabs (github.com/castlabs/electron-releases).
const RUNTIME = {
  version: '44.10.1+wvcus',
  sha256: {
    win32: 'f118d8b611998270acfdc85872d12203035078f07252a761822e9324223302e6',
    linux: 'ee726ff1e8db21a1975b827063cb9d1f6fd024122d6ae07da4661451a00daa93',
  },
};
const ELECTRON_VERSION = RUNTIME.version;
const runtimeFile = (platform) => `electron-v${RUNTIME.version}-${platform}-x64.zip`;
const runtimeUrl = (platform) => `https://github.com/castlabs/electron-releases/releases/download/v${encodeURIComponent(RUNTIME.version)}/${encodeURIComponent(runtimeFile(platform))}`;
// rcedit 2.0.0: путь можно задать в YRM_RCEDIT; иначе берётся из кэша или скачивается с GitHub.
const RCEDIT_URL = 'https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe';
const RCEDIT_SHA256 = '3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a';
const RCEDIT_CACHE = path.join(ROOT, 'build', 'cache', 'rcedit-x64.exe');
// Имя для папок и архивов — без пробела.
const FILE_BASE = pkg.productName.replace(/\s+/g, '-');
const SETUP_DIR = `${FILE_BASE}-setup`;

const { stageApp, packApp } = require('./asar-app');

// ---------- Архивы без внешних программ ----------
// ZIP и tar.gz пишутся средствами Node (zlib): не нужны ни zip, ни tar — на Windows их часто нет.
// У *.sh в архиве всегда права 755, даже если архив собран на Windows.

const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Все папки и файлы внутри cwd/name (пути через «/», по алфавиту — архив одинаковый при каждой сборке). */
function listTree(cwd, name) {
  const out = [];
  const walk = (rel) => {
    const full = path.join(cwd, ...rel.split('/'));
    if (fs.statSync(full).isDirectory()) {
      out.push({ name: rel + '/', dir: true, mode: 0o755 });
      for (const f of fs.readdirSync(full).sort()) walk(`${rel}/${f}`);
    } else {
      out.push({ name: rel, dir: false, mode: /\.sh$/i.test(rel) ? 0o755 : 0o644, data: fs.readFileSync(full) });
    }
  };
  walk(name);
  return out;
}

/** ZIP-архив папки cwd/name → out. */
function zipDir(out, name, cwd) {
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of listTree(cwd, name)) {
    const fname = Buffer.from(e.name, 'utf8');
    const raw = e.dir ? Buffer.alloc(0) : e.data;
    const crc = e.dir ? 0 : crc32(raw);
    let method = 0;
    let body = raw;
    if (raw.length) {
      const z = zlib.deflateRawSync(raw, { level: 9 });
      if (z.length < raw.length) { method = 8; body = z; }
    }
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // версия для распаковки
    lh.writeUInt16LE(0x0800, 6); // имена в UTF-8
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(fname.length, 26);
    lh.writeUInt16LE(0, 28);
    parts.push(lh, fname, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE((3 << 8) | 20, 4); // создан в Unix → в атрибутах есть права файла
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(fname.length, 28);
    // 30: доп. поле, 32: комментарий, 34: диск, 36: внутренние атрибуты — нули
    const unixMode = (e.dir ? 0o040000 : 0o100000) | e.mode;
    ch.writeUInt32LE(((unixMode << 16) | (e.dir ? 0x10 : 0)) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, fname);

    offset += lh.length + fname.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const count = central.length / 2;
  if (offset + cdSize > 0xfffffffe || count > 0xfffe) throw new Error('Архив слишком большой для ZIP без ZIP64');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(out, Buffer.concat([...parts, ...central, end]));
}

/** tar.gz папки cwd/name → out (формат ustar, владелец root:root). */
function tgzDir(out, name, cwd) {
  const mtime = Math.floor(Date.now() / 1000);
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  const blocks = [];
  for (const e of listTree(cwd, name)) {
    const h = Buffer.alloc(512);
    let fname = e.name;
    let prefix = '';
    if (Buffer.byteLength(fname) > 100) {
      const cut = fname.lastIndexOf('/', fname.length - 2);
      prefix = fname.slice(0, cut);
      fname = fname.slice(cut + 1);
      if (cut < 0 || Buffer.byteLength(fname) > 100 || Buffer.byteLength(prefix) > 155) throw new Error(`Слишком длинный путь для tar: ${e.name}`);
    }
    const size = e.dir ? 0 : e.data.length;
    h.write(fname, 0, 100, 'utf8');
    h.write(oct(e.mode, 8), 100, 8, 'ascii');
    h.write(oct(0, 8), 108, 8, 'ascii');
    h.write(oct(0, 8), 116, 8, 'ascii');
    h.write(oct(size, 12), 124, 12, 'ascii');
    h.write(oct(mtime, 12), 136, 12, 'ascii');
    h.fill(0x20, 148, 156); // место под контрольную сумму считается пробелами
    h.write(e.dir ? '5' : '0', 156, 1, 'ascii');
    h.write('ustar\0', 257, 6, 'ascii');
    h.write('00', 263, 2, 'ascii');
    h.write('root', 265, 32, 'ascii');
    h.write('root', 297, 32, 'ascii');
    h.write(prefix, 345, 155, 'utf8');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += h[i];
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    blocks.push(h);
    if (size) {
      blocks.push(e.data);
      if (size % 512) blocks.push(Buffer.alloc(512 - (size % 512)));
    }
  }
  blocks.push(Buffer.alloc(1024));
  fs.writeFileSync(out, zlib.gzipSync(Buffer.concat(blocks), { level: 9 }));
}

function fill(text, platform) {
  return text
    .replace(/__APP_VERSION__/g, pkg.version)
    .replace(/__ELECTRON_VERSION__/g, RUNTIME.version)
    .replace(/__ELECTRON_SHA256__/g, RUNTIME.sha256[platform])
    .replace(/__ELECTRON_FILE__/g, runtimeFile(platform))
    .replace(/__ELECTRON_URL__/g, runtimeUrl(platform))
    .replace(/__FALLBACK_VERSION__/g, FALLBACK_VERSION)
    .replace(/__FALLBACK_SHA256__/g, fallbackSha(platform));
}

function fallbackSha(platform) {
  const file = `electron-v${FALLBACK_VERSION}-${platform}-x64.zip`;
  const sha = CHECKSUMS[file];
  if (!/^[0-9a-f]{64}$/.test(sha || '')) throw new Error(`Нет контрольной суммы для ${file}`);
  return sha;
}

function sha256File(file) {
  return require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
const BOM = '\ufeff';

async function makeAsar(out, targets) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-asar-'));
  try {
    stageApp(stage, targets);
    await packApp(stage, out);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** rcedit-x64.exe с проверкой SHA-256: YRM_RCEDIT, кэш build/cache или загрузка с GitHub. */
async function rcedit() {
  const ok = (f) => !!f && fs.existsSync(f) && sha256File(f) === RCEDIT_SHA256;
  const given = process.env.YRM_RCEDIT;
  if (given) {
    if (!ok(given)) throw new Error(`YRM_RCEDIT: нет файла ${given} или не совпала контрольная сумма rcedit 2.0.0`);
    return given;
  }
  if (ok(RCEDIT_CACHE)) return RCEDIT_CACHE;
  console.log(`Скачиваю rcedit: ${RCEDIT_URL}`);
  const res = await fetch(RCEDIT_URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`rcedit не скачался: HTTP ${res.status}. Скачайте его вручную и укажите путь в YRM_RCEDIT`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = require('crypto').createHash('sha256').update(buf).digest('hex');
  if (sha !== RCEDIT_SHA256) throw new Error(`rcedit: контрольная сумма не совпала (${sha})`);
  fs.mkdirSync(path.dirname(RCEDIT_CACHE), { recursive: true });
  fs.writeFileSync(RCEDIT_CACHE, buf);
  return RCEDIT_CACHE;
}

/** csc.exe из .NET Framework 4 — есть в каждой Windows, внешний софт не нужен. */
function findCsc() {
  const root = process.env.SystemRoot || 'C:\Windows';
  for (const kind of ['Framework64', 'Framework']) {
    const base = path.join(root, 'Microsoft.NET', kind);
    if (!fs.existsSync(base)) continue;
    const vers = fs.readdirSync(base).filter((d) => /^v4\./.test(d)).sort().reverse();
    for (const v of vers) {
      const p = path.join(base, v, 'csc.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
async function main() {
  fs.mkdirSync(DIST, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'yrm-setup-'));
  try {
    const RCEDIT = await rcedit();

    // ---------- Windows ----------
    {
      const appAsar = path.join(work, 'win-app.asar');
      await makeAsar(appAsar, ['win32-x64']);
      console.log(`app.asar: ${(fs.statSync(appAsar).size / 1024).toFixed(0)} КБ + onnxruntime, Electron ${ELECTRON_VERSION} (запасной — ${FALLBACK_VERSION})`);
      const dir = path.join(work, 'win', SETUP_DIR);
      const src = path.join(ROOT, 'installer', 'windows');
      fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
      const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');
      fs.writeFileSync(path.join(dir, 'install.cmd'), crlf(read('install.cmd')));
      fs.writeFileSync(path.join(dir, 'install.ps1'), BOM + crlf(fill(read('install.ps1'), 'win32')));
      fs.writeFileSync(path.join(dir, 'README.txt'), BOM + crlf(fill(read('README.txt'), 'win32')));
      fs.writeFileSync(path.join(dir, 'app', 'uninstall.ps1'), BOM + crlf(read('uninstall.ps1')));
      fs.copyFileSync(appAsar, path.join(dir, 'app', 'app.asar'));
      fs.cpSync(`${appAsar}.unpacked`, path.join(dir, 'app', 'app.asar.unpacked'), { recursive: true });
      fs.copyFileSync(path.join(ROOT, 'build', 'icon.ico'), path.join(dir, 'app', 'yrm.ico'));
      fs.copyFileSync(RCEDIT, path.join(dir, 'app', 'rcedit-x64.exe'));
      const out = path.join(DIST, `${FILE_BASE}-${pkg.version}-win-setup.zip`);
      fs.rmSync(out, { force: true });
      zipDir(out, SETUP_DIR, path.dirname(dir));
      console.log(`${path.relative(ROOT, out)}: ${(fs.statSync(out).size / 1024).toFixed(0)} КБ`);

      // Однофайловый установщик: каркас на C# собирает встроенный в Windows компилятор csc.exe
      // (.NET Framework 4), к нему приклеивается setup.zip — каркас распаковывает его во временную
      // папку и запускает install.cmd. Значок и имя заданы в sfx.cs, внешние программы не нужны.
      try {
        const csc = findCsc();
        if (!csc) throw new Error('не найден csc.exe (.NET Framework 4)');
        const exe = path.join(DIST, `${FILE_BASE}-${pkg.version}-win-setup.exe`);
        const skeleton = path.join(work, 'sfx.exe');
        const cs = fs.readFileSync(path.join(ROOT, 'installer', 'windows', 'sfx.cs'), 'utf8')
          .replace(/__PRODUCT__/g, pkg.productName)
          .replace(/__VERSION__/g, pkg.version);
        const csPath = path.join(work, 'sfx.cs');
        fs.writeFileSync(csPath, cs);
        execFileSync(csc, [
          '/nologo', '/target:exe', '/optimize+', '/platform:anycpu',
          `/out:${skeleton}`,
          '/r:System.IO.Compression.FileSystem.dll',
          '/r:System.IO.Compression.dll',
          `/win32icon:${path.join(ROOT, 'build', 'icon.ico')}`,
          csPath,
        ], { stdio: ['ignore', 'ignore', 'inherit'] });
        const zipData = fs.readFileSync(out);
        const skel = fs.readFileSync(skeleton);
        const tail = Buffer.alloc(8);
        tail.writeBigUInt64LE(BigInt(zipData.length), 0);
        fs.writeFileSync(exe, Buffer.concat([skel, zipData, tail]));
        console.log(`${path.relative(ROOT, exe)}: ${(fs.statSync(exe).size / 1024).toFixed(0)} КБ`);
      } catch (e) {
        console.warn(`Однофайловый .exe не собрался (${(e && e.message) || e}) — остался setup.zip`);
      }
    }

    // ---------- Linux ----------
    {
      const appAsar = path.join(work, 'linux-app.asar');
      await makeAsar(appAsar, ['linux-x64']);
      console.log(`app.asar (linux): ${(fs.statSync(appAsar).size / 1024).toFixed(0)} КБ + onnxruntime`);
      const dir = path.join(work, 'linux', SETUP_DIR);
      const src = path.join(ROOT, 'installer', 'linux');
      fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
      const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');
      fs.writeFileSync(path.join(dir, 'install.sh'), fill(read('install.sh'), 'linux'), { mode: 0o755 });
      fs.chmodSync(path.join(dir, 'install.sh'), 0o755);
      fs.writeFileSync(path.join(dir, 'README.txt'), fill(read('README.txt'), 'linux'));
      fs.copyFileSync(appAsar, path.join(dir, 'app', 'app.asar'));
      fs.cpSync(`${appAsar}.unpacked`, path.join(dir, 'app', 'app.asar.unpacked'), { recursive: true });
      fs.copyFileSync(path.join(ROOT, 'build', 'icon.png'), path.join(dir, 'app', 'yandex-remusic.png'));
      const out = path.join(DIST, `${FILE_BASE}-${pkg.version}-linux-setup.tar.gz`);
      fs.rmSync(out, { force: true });
      tgzDir(out, SETUP_DIR, path.dirname(dir));
      console.log(`${path.relative(ROOT, out)}: ${(fs.statSync(out).size / 1024).toFixed(0)} КБ`);

      // Однофайловый установщик для Linux: скрипт-заголовок + tar.gz одним файлом.
      try {
        const shOut = path.join(DIST, `${FILE_BASE}-${pkg.version}-linux-setup.sh`);
        const tgz = fs.readFileSync(out);
        // Смещение payload-а: «tail -c +N» пропускает N-1 байт, поэтому N — длина заголовка плюс 1.
        const headerRaw = [
          '#!/bin/sh',
          `# ${pkg.productName} ${pkg.version} — установщик одним файлом.`,
          '# Запуск: sh ./<этот файл> (необязательные параметры — как у install.sh, см. README.txt внутри).',
          'TMP=$(mktemp -d) || exit 1',
          'trap \'rm -rf "$TMP"\' EXIT',
          'tail -c +__OFFSET__ "$0" | tar xzf - -C "$TMP" || exit 1',
          `exec sh "$TMP/${SETUP_DIR}/install.sh" "$@"`,
          '',
        ].join('\n');
        // Число в заголовке фиксированной ширины: длина заголовка не должна измениться после подстановки.
        const headerBytes = Buffer.byteLength(headerRaw.replace('__OFFSET__', '000000'), 'utf8') + 1;
        const header = headerRaw.replace('__OFFSET__', String(headerBytes).padStart(6, '0'));
        // Только через Buffer: «строка + Buffer» молча перегоняет бинарные данные через UTF-8 и портит их.
        fs.writeFileSync(shOut, Buffer.concat([Buffer.from(header, 'utf8'), tgz]), { mode: 0o755 });
        fs.chmodSync(shOut, 0o755);
        console.log(`${path.relative(ROOT, shOut)}: ${(fs.statSync(shOut).size / 1024).toFixed(0)} КБ`);
      } catch (e) {
        console.warn(`Однофайловый .sh не собрался (${(e && e.message) || e}) — остался tar.gz`);
      }
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error('Ошибка:', (e && e.stack) || e);
  process.exit(1);
});
