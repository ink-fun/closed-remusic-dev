'use strict';
// Сборка готовых к запуску версий ReMusic.
//   node scripts/build.js            — сборка под текущую ОС
//   node scripts/build.js win32      — Windows x64
//   node scripts/build.js linux      — Linux x64
//   node scripts/build.js darwin     — macOS (arm64 и x64)
//   node scripts/build.js all        — всё сразу
// После сборки папки приложения лежат в dist/, а рядом — архивы (.zip / .tar.gz),
// если в системе есть zip или tar.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const KEEP_LOCALES = new Set(['en-US.pak', 'ru.pak']);
// Имя для папок и архивов — без пробела, чтобы его было удобно набирать в терминале.
const FILE_BASE = pkg.productName.replace(/\s+/g, '-');

// Пути относительно корня проекта, которые не попадают в сборку.
const IGNORE = [
  /^\/(test|dist|scripts|installer|android|\.git|\.github|\.vscode|\.idea|\.toolchain)($|\/)/,
  /^\/src\/android($|\/)/,
  /^\/build\/(?!icon\.png$)/,
  /^\/(README\.md|package-lock\.json|\.gitignore|\.editorconfig)$/,
  /\.log$/,
];
// У приложения нет зависимостей времени выполнения — node_modules в сборку не нужен.
if (!Object.keys(pkg.dependencies || {}).length) IGNORE.push(/^\/node_modules($|\/)/);

const TARGETS = {
  win32: { arch: ['x64'], icon: 'build/icon.ico', archive: 'zip', label: 'win-x64' },
  linux: { arch: ['x64'], icon: 'build/icon.png', archive: 'tar', label: 'linux-x64' },
  darwin: { arch: ['arm64', 'x64'], icon: 'build/icon.icns', archive: 'zip', label: 'mac' },
};

const README = {
  win32: [
    'ReMusic — неофициальный музыкальный клиент',
    '',
    'Запуск: ReMusic.exe',
    '',
    'Программа не подписана сертификатом, поэтому при первом запуске Windows может',
    'показать окно «Система Windows защитила ваш компьютер». Нажмите «Подробнее» →',
    '«Выполнить в любом случае».',
    '',
    'Настройки, журнал и токен хранятся в %APPDATA%\\Yandex ReMusic. Чтобы удалить',
    'программу, просто удалите эту папку и %APPDATA%\\Yandex ReMusic.',
  ],
  linux: [
    'ReMusic — неофициальный музыкальный клиент',
    '',
    'Запуск: ./yandex-remusic',
    '',
    'Если приложение сразу закрывается с ошибкой про «SUID sandbox helper»',
    '(бывает в Ubuntu 23.10+ и некоторых других дистрибутивах), сделайте одно из двух:',
    '  sudo chown root:root chrome-sandbox && sudo chmod 4755 chrome-sandbox',
    'или запускайте так:',
    '  ./yandex-remusic --no-sandbox',
    '',
    'Настройки, журнал и токен хранятся в ~/.config/Yandex ReMusic.',
  ],
  darwin: [
    'ReMusic — неофициальный музыкальный клиент',
    '',
    'Перенесите ReMusic.app в «Программы». Приложение не подписано: при первом запуске',
    'откройте его через контекстное меню «Открыть» или выполните',
    '  xattr -cr "/Applications/ReMusic.app"',
  ],
};

function has(cmd) {
  const r = spawnSync(cmd, ['--version'], { stdio: 'ignore' });
  return !r.error;
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} завершился с кодом ${r.status}`);
}

function dirSize(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} МБ`;

function pruneLocales(appDir) {
  const dir = path.join(appDir, 'locales');
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.pak') && !KEEP_LOCALES.has(f)) {
      fs.rmSync(path.join(dir, f));
      removed++;
    }
  }
  return removed;
}

// Распакованный Electron приходит с правами 0777 — приводим к 0755/0644.
function normalizeModes(dir) {
  if (process.platform === 'win32') return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) {
      fs.chmodSync(p, 0o755);
      normalizeModes(p);
    } else if (e.isFile()) {
      fs.chmodSync(p, fs.statSync(p).mode & 0o111 ? 0o755 : 0o644);
    }
  }
}

function archive(platform, appDir, arch) {
  const t = TARGETS[platform];
  const base = `${FILE_BASE}-${pkg.version}-${platform === 'darwin' ? `mac-${arch}` : t.label}`;
  const name = path.basename(appDir);
  if (t.archive === 'tar') {
    if (!has('tar')) return console.log('  tar не найден — архив не создан');
    const file = path.join(DIST, `${base}.tar.gz`);
    fs.rmSync(file, { force: true });
    run('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', file, name], DIST);
    return file;
  }
  if (!has('zip')) return console.log('  zip не найден — архив не создан (папка готова к запуску)');
  const file = path.join(DIST, `${base}.zip`);
  fs.rmSync(file, { force: true });
  run('zip', ['-qry9', file, name], DIST);
  return file;
}

async function buildPlatform(packager, platform) {
  const t = TARGETS[platform];
  const icon = fs.existsSync(path.join(ROOT, t.icon)) ? path.join(ROOT, t.icon) : undefined;
  console.log(`\n▶ ${platform} (${t.arch.join(', ')})`);
  const dirs = await packager({
    dir: ROOT,
    out: DIST,
    name: pkg.productName,
    executableName: platform === 'linux' ? pkg.name : pkg.productName,
    appVersion: pkg.version,
    appCopyright: `© ${new Date().getFullYear()} ${pkg.author}`,
    platform,
    arch: t.arch,
    icon,
    // Native onnxruntime and its dependencies must live in app.asar.unpacked.
    asar: { unpackDir: 'node_modules' },
    prune: true,
    overwrite: true,
    ignore: IGNORE.concat([
      // Keep only binaries for the target OS/arch; the npm package ships all of them.
      new RegExp(`^/node_modules/onnxruntime-node/bin/napi-v6/(?!(?:${t.arch.map((a) => `${platform}/${a}`).join('|')})(?:/|$))`),
    ]),
    appBundleId: 'app.yrm.remusic',
    appCategoryType: 'public.app-category.music',
    win32metadata: {
      CompanyName: pkg.author,
      FileDescription: pkg.productName,
      ProductName: pkg.productName,
      InternalName: pkg.productName,
      OriginalFilename: `${pkg.productName}.exe`,
    },
  });
  for (const packed of dirs) {
    const arch = t.arch.find((a) => packed.endsWith(`-${a}`)) || t.arch[0];
    // «ReMusic-win32-x64» → «ReMusic-win32-x64»
    const appDir = path.join(path.dirname(packed), path.basename(packed).replace(pkg.productName, FILE_BASE));
    if (appDir !== packed) {
      fs.rmSync(appDir, { recursive: true, force: true });
      fs.renameSync(packed, appDir);
    }
    const removed = pruneLocales(appDir);
    normalizeModes(appDir);
    fs.chmodSync(appDir, 0o755);
    fs.writeFileSync(path.join(appDir, 'README.txt'), README[platform].join(platform === 'win32' ? '\r\n' : '\n') + '\n');
    console.log(`  папка: ${path.relative(ROOT, appDir)} (${mb(dirSize(appDir))}${removed ? `, удалено лишних локалей: ${removed}` : ''})`);
    const file = archive(platform, appDir, arch);
    if (file) console.log(`  архив: ${path.relative(ROOT, file)} (${mb(fs.statSync(file).size)})`);
  }
}

(async () => {
  const arg = (process.argv[2] || process.platform).toLowerCase();
  const alias = { win: 'win32', windows: 'win32', mac: 'darwin', macos: 'darwin', osx: 'darwin' };
  const wanted = arg === 'all' ? Object.keys(TARGETS) : [alias[arg] || arg];
  for (const p of wanted) {
    if (!TARGETS[p]) {
      console.error(`Неизвестная платформа «${p}». Доступно: win32, linux, darwin, all.`);
      process.exit(2);
    }
  }
  const { packager } = await import('@electron/packager');
  fs.mkdirSync(DIST, { recursive: true });
  for (const p of wanted) await buildPlatform(packager, p);
  console.log('\nГотово.');
})().catch((e) => {
  console.error('\nОшибка сборки:', (e && e.stack) || e);
  process.exit(1);
});
