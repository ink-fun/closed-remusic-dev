'use strict';
// Общая упаковка приложения: исходники + production-зависимости.
// onnxruntime-node содержит нативные .node/.dll, поэтому его нельзя держать внутри app.asar.
const fs = require('fs');
const path = require('path');
const os = require('os');
const asar = require('@electron/asar');

const ROOT = path.join(__dirname, '..');
const APP_FILES = ['package.json', 'src', 'build/icon.png'];
// Распаковываем весь node_modules: onnxruntime-node ищет onnxruntime-common
// и другие зависимости обычным require, а не через asar-виртуальную ФС.
const UNPACK_DIR = 'node_modules';
const RUNTIME_DIR = path.join(UNPACK_DIR, 'onnxruntime-node');

/** Пакет из node_modules с учётом вложенных зависимостей. */
function packageDir(name, fromDir) {
  for (const base of [fromDir, path.join(ROOT, 'node_modules')]) {
    try {
      return path.dirname(require.resolve(name + '/package.json', { paths: [base] }));
    } catch {}
    // Некоторые пакеты запрещают импорт './package.json' через exports.
    const direct = path.join(base, path.basename(base) === 'node_modules' ? '' : 'node_modules', name);
    if (fs.existsSync(path.join(direct, 'package.json'))) return direct;
  }
  return null;
}

/** Все production-зависимости, доступные из корня проекта. */
function collectDependencies() {
  const found = new Map();
  const visit = (name, fromDir) => {
    const dir = packageDir(name, fromDir);
    if (!dir) throw new Error('Не найдена production-зависимость: ' + name);
    const real = fs.realpathSync(dir);
    if (found.has(real)) return;
    const manifest = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'));
    found.set(real, manifest);
    for (const dep of Object.keys(manifest.dependencies || {})) visit(dep, real);
    for (const dep of Object.keys(manifest.optionalDependencies || {})) {
      try { visit(dep, real); } catch {}
    }
  };
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const dep of Object.keys(pkg.dependencies || {})) visit(dep, ROOT);
  return found;
}

/** Оставляем бинарники только для целевых ОС/архитектур. */
function pruneRuntime(stage, targets) {
  const allowed = new Set(targets || []);
  const base = path.join(stage, RUNTIME_DIR, 'bin', 'napi-v6');
  if (!fs.existsSync(base)) return;
  for (const osName of fs.readdirSync(base)) {
    const osDir = path.join(base, osName);
    if (!fs.statSync(osDir).isDirectory()) continue;
    for (const arch of fs.readdirSync(osDir)) {
      const archDir = path.join(osDir, arch);
      if (!fs.statSync(archDir).isDirectory()) continue;
      if (!allowed.has(osName + '-' + arch)) fs.rmSync(archDir, { recursive: true, force: true });
    }
  }
}

/** Копирует src, package.json и все production-зависимости во временную папку. */
function stageApp(stage, targets) {
  const skip = path.join(ROOT, 'src', 'android');
  for (const rel of APP_FILES) {
    fs.cpSync(path.join(ROOT, rel), path.join(stage, rel), {
      recursive: true,
      filter: (from) => from !== skip && !from.startsWith(skip + path.sep),
    });
  }
  const nodeModules = path.join(ROOT, 'node_modules');
  for (const real of collectDependencies().keys()) {
    const rel = path.relative(nodeModules, real);
    if (!rel || rel.startsWith('..')) continue;
    fs.cpSync(real, path.join(stage, 'node_modules', rel), {
      recursive: true,
      dereference: true,
      filter: (from) => {
        if (from === real) return true;
        const inner = path.relative(real, from);
        return !inner.split(path.sep).includes('node_modules');
      },
    });
  }
  pruneRuntime(stage, targets);
}

async function packApp(stage, out) {
  await asar.createPackageWithOptions(stage, out, { unpackDir: UNPACK_DIR });
}

module.exports = { ROOT, APP_FILES, UNPACK_DIR, stageApp, packApp, collectDependencies };
