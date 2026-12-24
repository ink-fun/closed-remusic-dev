'use strict';
// Сборка приложения для Android.
//   node scripts/build-android.js            → dist/ReMusic-<версия>-android.apk
//   node scripts/build-android.js --web-only → только веб-часть в android/app/src/main/assets/www
//
// Интерфейс тот же, что и на компьютере (src/renderer). Вместо главного процесса Electron —
// src/android/backend.js, а общие с компьютером модули из src/main (API Яндекс Музыки,
// сетевые ошибки, проверка соединения) подключаются как есть, обёрнутые в мини-загрузчик.
//
// Нужны JDK 17+ и Android SDK (platforms;android-35, build-tools;35.0.0):
// переменные JAVA_HOME и ANDROID_HOME (или android/local.properties с sdk.dir).
// Gradle: переменная GRADLE (путь к gradle) или android/gradlew.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const ANDROID = path.join(ROOT, 'android');
const WWW = path.join(ANDROID, 'app', 'src', 'main', 'assets', 'www');
const DIST = path.join(ROOT, 'dist');
const FILE_BASE = pkg.productName.replace(/\s+/g, '-');
const SHARED = ['net-errors', 'yandex-api', 'shared', 'diagnostics', 'sources', 'downloads-core', 'yt-web'];

function versionCode(v) {
  const [a, b, c] = String(v).split('.').map((x) => parseInt(x, 10) || 0);
  return a * 10000 + b * 100 + c;
}

function assembleWeb() {
  fs.rmSync(WWW, { recursive: true, force: true });
  fs.mkdirSync(WWW, { recursive: true });
  fs.cpSync(path.join(ROOT, 'src', 'renderer'), WWW, { recursive: true });
  // Окно «летающего текста» поверх всех окон есть только на компьютере.
  for (const rel of ['overlay.html', 'overlay.css', path.join('js', 'overlay.js')]) fs.rmSync(path.join(WWW, rel), { force: true });
  const out = path.join(WWW, 'android');
  fs.mkdirSync(out, { recursive: true });

  // Общие модули: CommonJS → __yrmDefine('имя', function (module, exports, require) {…}).
  for (const name of SHARED) {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'main', `${name}.js`), 'utf8');
    if (/\b(process|Buffer|__dirname)\b/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))) {
      throw new Error(`src/main/${name}.js использует API Node.js, которых нет в WebView`);
    }
    fs.writeFileSync(path.join(out, `${name}.js`),
      `// Собрано из src/main/${name}.js (scripts/build-android.js)\n`
      + `window.__yrmDefine('${name}', function (module, exports, require) {\n${src}\n});\n`);
  }
  for (const f of ['modules.js', 'native.js', 'backend.js', 'mobile.js', 'mobile.css']) {
    fs.copyFileSync(path.join(ROOT, 'src', 'android', f), path.join(out, f));
  }

  // index.html: телефонный viewport, мобильные стили и скрипты Android перед интерфейсом.
  const htmlFile = path.join(WWW, 'index.html');
  let html = fs.readFileSync(htmlFile, 'utf8');
  const must = (re, what) => {
    if (!re.test(html)) throw new Error(`index.html: не найдено ${what}`);
  };
  must(/<meta name="viewport"[^>]*>/, 'meta viewport');
  html = html.replace(/<meta name="viewport"[^>]*>/,
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">');
  must(/<link rel="stylesheet" href="features.css">/, 'features.css');
  html = html.replace('<link rel="stylesheet" href="features.css">',
    '<link rel="stylesheet" href="features.css">\n  <link rel="stylesheet" href="android/mobile.css">');
  const boot = ['modules', ...SHARED, 'native', 'backend'].map((n) => `  <script src="android/${n}.js"></script>`).join('\n');
  must(/  <script src="js\/icons.js"><\/script>/, 'js/icons.js');
  html = html.replace('  <script src="js/icons.js"></script>', `${boot}\n  <script src="js/icons.js"></script>`);
  must(/  <script src="js\/app.js"><\/script>/, 'js/app.js');
  html = html.replace('  <script src="js/app.js"></script>', '  <script src="android/mobile.js"></script>\n  <script src="js/app.js"></script>');
  html = html.replace('<body>', '<body class="platform-android">');
  fs.writeFileSync(htmlFile, html);

  // Версия — для экрана «О программе» (нативная часть берёт её из versionName).
  fs.writeFileSync(path.join(out, 'version.json'), JSON.stringify({ version: pkg.version }));
  console.log(`веб-часть собрана: ${path.relative(ROOT, WWW)}`);
}

// Аргумент для cmd.exe: с пробелами и спецсимволами — в кавычках.
function winQuote(a) {
  const s = String(a);
  return /^[\w.:\\/=+-]+$/.test(s) ? s : `"${s.replace(/"/g, '""')}"`;
}

function run(cmd, args, opts = {}) {
  // Пароли ключа подписи в лог не пишем.
  const shown = args.map((a, i) => (/^-(store|key)pass$/.test(args[i - 1] || '') ? '***' : a));
  console.log(`> ${cmd} ${shown.join(' ')}`);
  // На Windows .bat (gradlew.bat) запускается только через cmd.exe, а с shell: true Node
  // склеивает аргументы без кавычек: «CN=ReMusic, O=YRM» и «C:\Program Files\…» рвутся.
  // Поэтому там собираем строку сами, а на Linux/macOS запускаем напрямую, без оболочки.
  const r = process.platform === 'win32'
    ? spawnSync([cmd, ...args].map(winQuote).join(' '), { stdio: 'inherit', ...opts, shell: true })
    : spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} завершился с кодом ${r.status}`);
}

// Gradle 8.11 (android/gradle/wrapper) запускается на JDK 17…23; JDK 24+ даёт
// «Unsupported class file major version». При обновлении Gradle поднимите JDK_MAX.
const JDK_MIN = 17;
const JDK_MAX = 23;

/** Основная версия JDK по файлу release в его папке (или 0, если не понять). */
function jdkVersion(home) {
  try {
    const m = fs.readFileSync(path.join(home, 'release'), 'utf8').match(/^JAVA_VERSION="(\d+)(?:\.(\d+))?/m);
    if (!m) return 0;
    return m[1] === '1' ? parseInt(m[2], 10) : parseInt(m[1], 10); // 1.8 → 8
  } catch {
    return 0;
  }
}

/**
 * JDK для keytool и Gradle: JAVA_HOME, если там подходящая версия; иначе JBR из Android Studio
 * или установленный JDK (тогда JAVA_HOME выставляем и для Gradle).
 */
function findJava() {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const hasKeytool = (d) => !!d && fs.existsSync(path.join(d, 'bin', `keytool${exe}`));
  const fits = (v) => v >= JDK_MIN && v <= JDK_MAX;
  const env = process.env.JAVA_HOME;
  if (env) {
    const v = hasKeytool(env) ? jdkVersion(env) : -1;
    if (fits(v)) return;
    console.log(v < 0
      ? `JAVA_HOME=${env}: там нет bin\\keytool${exe}, ищу JDK сам`
      : `JAVA_HOME=${env}: JDK ${v || '?'}, а Gradle нужен ${JDK_MIN}…${JDK_MAX}; ищу другой`);
    delete process.env.JAVA_HOME;
  }
  // Подпапки каталога (jdk-17…, temurin-21…).
  const sub = (dir) => {
    try {
      return fs.readdirSync(dir).map((n) => path.join(dir, n));
    } catch {
      return [];
    }
  };
  let candidates;
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '';
    candidates = [
      path.join(pf, 'Android', 'Android Studio', 'jbr'),
      local && path.join(local, 'Android Studio', 'jbr'), // JetBrains Toolbox
      ...['Eclipse Adoptium', 'Java', 'Microsoft', 'Zulu', 'BellSoft', 'Amazon Corretto'].flatMap((d) => sub(path.join(pf, d))),
    ];
  } else if (process.platform === 'darwin') {
    candidates = ['/Applications/Android Studio.app/Contents/jbr/Contents/Home',
      ...sub('/Library/Java/JavaVirtualMachines').map((d) => path.join(d, 'Contents', 'Home'))];
  } else {
    candidates = ['/opt/android-studio/jbr', path.join(process.env.HOME || '', 'android-studio', 'jbr'), ...sub('/usr/lib/jvm')];
  }
  const all = candidates.filter(hasKeytool).map((d) => ({ d, v: jdkVersion(d) }));
  // Из подходящих — самый новый.
  const best = all.filter((j) => fits(j.v)).sort((x, y) => y.v - x.v)[0];
  if (best) {
    process.env.JAVA_HOME = best.d;
    console.log(`JDK ${best.v}: ${best.d}`);
    return;
  }
  const seen = all.length ? ` Найдено: ${all.map((j) => `JDK ${j.v || '?'} (${j.d})`).join(', ')}.` : '';
  throw new Error(`Нужен JDK ${JDK_MIN}…${JDK_MAX} (Gradle 8.11 не работает на более новых).${seen} `
    + 'Поставьте Eclipse Temurin 21 или задайте JAVA_HOME — папку JDK с bin\\keytool');
}

function javaBin(name) {
  const home = process.env.JAVA_HOME;
  return home ? path.join(home, 'bin', name) : name;
}

function sdkDir() {
  const env = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (env) return env;
  const lp = path.join(ANDROID, 'local.properties');
  if (fs.existsSync(lp)) {
    const m = fs.readFileSync(lp, 'utf8').match(/^sdk\.dir=(.*)$/m);
    if (m) return m[1].trim().replace(/\\:/g, ':').replace(/\\\\/g, '\\');
  }
  throw new Error('Не найден Android SDK: задайте ANDROID_HOME или sdk.dir в android/local.properties');
}

/**
 * Ключ подписи. Создаётся один раз и должен сохраняться: Android ставит обновление
 * только поверх приложения, подписанного тем же ключом.
 */
function ensureKeystore() {
  const dir = path.join(ANDROID, 'signing');
  const props = path.join(dir, 'keystore.properties');
  if (fs.existsSync(props)) return;
  const jks = path.join(dir, 'release.jks');
  // Ключ без файла с паролями — скорее всего, скопирован не целиком. Новый не создаём,
  // иначе обновление не встанет поверх уже установленного приложения.
  if (fs.existsSync(jks)) {
    throw new Error('android/signing/release.jks есть, а keystore.properties нет: скопируйте папку signing целиком '
      + '(или удалите release.jks, если это остаток неудачной сборки)');
  }
  fs.mkdirSync(dir, { recursive: true });
  const pass = crypto.randomBytes(18).toString('base64url');
  run(javaBin('keytool'), [
    '-genkeypair', '-keystore', jks, '-storetype', 'PKCS12',
    '-alias', 'yrm', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000',
    '-storepass', pass, '-keypass', pass, '-dname', 'CN=ReMusic, O=YRM',
  ]);
  fs.writeFileSync(props, `storeFile=release.jks\nstorePassword=${pass}\nkeyAlias=yrm\nkeyPassword=${pass}\n`, { mode: 0o600 });
  console.log('создан ключ подписи: android/signing (сохраните его — обновления ставятся только с тем же ключом)');
}

function buildApk() {
  const sdk = sdkDir();
  findJava();
  ensureKeystore();
  const gradle = process.env.GRADLE || path.join(ANDROID, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  const args = [
    '--no-daemon', '--console=plain', '-q',
    `-PyrmVersionName=${pkg.version}`, `-PyrmVersionCode=${versionCode(pkg.version)}`,
    'assembleRelease',
  ];
  run(gradle, args, { cwd: ANDROID, env: { ...process.env, ANDROID_HOME: sdk } });
  const apk = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!fs.existsSync(apk)) throw new Error(`Gradle не создал ${apk}`);
  fs.mkdirSync(DIST, { recursive: true });
  const target = path.join(DIST, `${FILE_BASE}-${pkg.version}-android.apk`);
  fs.copyFileSync(apk, target);
  const mb = (fs.statSync(target).size / 1048576).toFixed(1);
  console.log(`готово: ${path.relative(ROOT, target)} (${mb} МБ)`);
}

assembleWeb();
if (!process.argv.includes('--web-only')) buildApk();
