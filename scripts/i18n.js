'use strict';

/*
 * Словари интерфейса: en, pl, uk (русский — исходный язык, строки прямо в коде).
 *
 *   node scripts/i18n.js          — собрать строки из кода, перевести новые через Google Translate (gtx),
 *                                   записать src/renderer/i18n/<язык>.js
 *   node scripts/i18n.js --check  — только показать, сколько строк ещё без перевода
 *
 * Ручные поправки — scripts/i18n-overrides.json ({ "en": { "Русская строка": "Translation", "plural:трек|трека|треков": [...],
 * "~": [["кусок русской строки", "что заменить в машинном переводе", "на что"]] } }), они важнее машинного перевода. Машинные переводы копятся в scripts/i18n-auto.json, чтобы не переводить одно и то же повторно.
 * Нужен парсер acorn (npm i -D acorn или NODE_PATH с ним).
 */

const fs = require('fs');
const path = require('path');

let acorn;
try {
  acorn = require('acorn');
} catch {
  console.error('Нужен acorn: npm i -D acorn (или укажите NODE_PATH)');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'src', 'renderer', 'i18n');
const AUTO_FILE = path.join(__dirname, 'i18n-auto.json');
const OVERRIDES_FILE = path.join(__dirname, 'i18n-overrides.json');
const LANGS = ['en', 'pl', 'uk'];
const CYR = /[\u0400-\u04FF]/;
const CHECK = process.argv.includes('--check');
const EXTRA = ['Мир', 'Россия', 'Чарт Яндекс Музыки', 'Украина', 'Беларусь', 'Казахстан', 'Узбекистан', 'Треки, популярные прямо сейчас', 'Чарт', 'Новые релизы', 'Плейлисты'];

// ---------- Сбор строк ----------

const norm = (s) => String(s).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').trim();

function listFiles(dir, re, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'vendor' || e.name === 'node_modules' || e.name === 'i18n') continue;
      listFiles(p, re, out);
    } else if (re.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

const LOG_CALLEE = /^(console|log|logger|AppLog)\.|^(dlog|debugLog|trace)$/;
function calleeName(c) {
  if (!c) return '';
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression') {
    const o = calleeName(c.object);
    const p = c.property && (c.property.name || c.property.value);
    return o ? `${o}.${p}` : String(p || '');
  }
  return '';
}
const PLURAL_CALLEE = /(^|\.)(count|plural)$/;

function collectJs(file, add, addPlural) {
  const src = fs.readFileSync(file, 'utf8');
  let ast;
  try {
    ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true });
  } catch (e) {
    console.warn(`  пропуск ${path.relative(ROOT, file)}: ${e.message}`);
    return;
  }
  const strOf = (n) => (n && n.type === 'Literal' && typeof n.value === 'string' ? n.value : null);
  // a + 'текст' + b → шаблон «{0}текст{1}»
  function flatten(n, parts) {
    if (n.type === 'BinaryExpression' && n.operator === '+') {
      flatten(n.left, parts);
      flatten(n.right, parts);
    } else if (strOf(n) !== null) {
      parts.push({ s: n.value });
    } else if (n.type === 'TemplateLiteral') {
      n.quasis.forEach((q, i) => {
        parts.push({ s: q.value.cooked });
        if (i < n.expressions.length) parts.push({ x: true });
      });
    } else {
      parts.push({ x: true });
    }
  }
  function pattern(parts) {
    let out = '';
    let k = 0;
    for (const p of parts) out += p.x ? `{${k++}}` : p.s;
    return { text: out, vars: k };
  }
  function walk(n, parent, skip) {
    if (!n || typeof n.type !== 'string') return;
    let sk = skip;
    if (n.type === 'CallExpression' || n.type === 'NewExpression') {
      const name = calleeName(n.callee);
      if (LOG_CALLEE.test(name) || name === 'RegExp' || name === 'require') sk = true;
      if (!sk && PLURAL_CALLEE.test(name) && n.arguments.length >= 4) {
        const forms = n.arguments.slice(-3).map(strOf);
        if (forms.every((f) => f !== null && CYR.test(f))) addPlural(forms);
      }
    }
    // Сравнения со строкой (lo === 'й') — не текст интерфейса.
    if (n.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(n.operator)) sk = true;
    if (n.type === 'Property' && n.key && n.key.type === 'Literal' && !n.computed) {
      // ключ объекта — не текст интерфейса; значение обходим
      walk(n.value, n, sk);
      return;
    }
    if (!sk) {
      if (n.type === 'Literal' && typeof n.value === 'string' && CYR.test(n.value)) add(n.value, 0, file);
      if (n.type === 'TemplateLiteral') {
        const p = pattern(n.quasis.flatMap((q, i) => (i < n.expressions.length ? [{ s: q.value.cooked }, { x: true }] : [{ s: q.value.cooked }])));
        if (CYR.test(p.text)) add(p.text, p.vars, file);
      }
      if (n.type === 'BinaryExpression' && n.operator === '+' && !(parent && parent.type === 'BinaryExpression' && parent.operator === '+')) {
        const parts = [];
        flatten(n, parts);
        if (parts.some((p) => p.x) && parts.some((p) => !p.x && CYR.test(p.s))) {
          const p = pattern(parts);
          add(p.text, p.vars, file);
        }
      }
    }
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach((c) => walk(c, n, sk));
      else if (v && typeof v.type === 'string') walk(v, n, sk);
    }
  }
  walk(ast, null, false);
}

function collectHtml(file, add) {
  const src = fs.readFileSync(file, 'utf8').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  for (const m of src.matchAll(/>([^<>]+)</g)) if (CYR.test(m[1])) add(m[1], 0, file);
  for (const m of src.matchAll(/\s(?:title|placeholder|aria-label|alt)="([^"]+)"/g)) if (CYR.test(m[1])) add(m[1], 0, file);
}

function collectJava(file, add) {
  const src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const line of src.split('\n')) {
    const code = line.replace(/\/\/.*$/, '');
    if (/AppLog\.|Log\.[dewiv]\(|System\.out/.test(code)) continue;
    for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
      const s = m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      if (CYR.test(s)) add(s, 0, file);
    }
  }
}

function collectXml(file, add) {
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/<string\b[^>]*>([^<]*)<\/string>/g)) {
    const s = m[1].replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    if (CYR.test(s)) add(s, 0, file);
  }
}

function collect() {
  const strings = new Map(); // текст → { vars }
  const plurals = new Map(); // «one|few|many» → [one, few, many]
  const add = (raw, vars) => {
    const s = norm(raw);
    // Отдельные буквы и служебные наборы букв (транслитерация) — не надписи.
    if (!s || !CYR.test(s) || s.length > 600 || /^[а-яёіїєґ]$/i.test(s) || /^[аеёиоуыэюяъь]{5,}$/.test(s)) return;
    if (!strings.has(s)) strings.set(s, { vars });
  };
  const addPlural = (forms) => plurals.set(forms.join('|'), forms);
  const js = [
    ...listFiles(path.join(ROOT, 'src', 'renderer', 'js'), /\.js$/),
    ...listFiles(path.join(ROOT, 'src', 'android'), /\.js$/),
    ...listFiles(path.join(ROOT, 'src', 'main'), /\.js$/),
  ];
  for (const f of js) collectJs(f, add, addPlural);
  // Надписи, которые приходят из API Яндекса по-русски (вкладки хит-парада и т. п.).
  for (const x of EXTRA) add(x, 0);
  for (const f of listFiles(path.join(ROOT, 'src', 'renderer'), /\.html$/)) collectHtml(f, add);
  for (const f of listFiles(path.join(ROOT, 'android', 'app', 'src', 'main', 'java'), /\.java$/)) collectJava(f, add);
  for (const f of listFiles(path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'values'), /^strings\.xml$/)) collectXml(f, add);
  return { strings, plurals };
}

// ---------- Машинный перевод ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function gtx(list, tl) {
  const body = list.map((q) => `q=${encodeURIComponent(q)}`).join('&');
  for (let a = 0; a < 5; a++) {
    try {
      const r = await fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=ru&tl=${tl}&format=text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'User-Agent': 'Mozilla/5.0' },
        body,
      });
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const arr = list.length === 1 && !Array.isArray(j) ? [j] : list.length === 1 && typeof j[0] === 'string' && j.length !== 1 ? [j[0]] : j;
      return arr.map((x) => (Array.isArray(x) ? x[0] : x));
    } catch (e) {
      if (a === 4) throw e;
      await sleep(1500 * (a + 1));
    }
  }
  return [];
}

// Защита от перевода: названия и обозначения → метки, которые переводчик не трогает.
const KEEP = ['ReMusic', 'YRM', 'SoundCloud', 'YouTube Music', 'YouTube', 'Spotify', 'LRCLIB', 'NetEase', 'Discord', 'FLAC', 'MP3', 'AAC', 'ADB', 'VPN', 'HTTP', 'OAuth', 'Electron', 'Android', 'Windows'];
// Названия разделов и сервисов — одинаково во всех строках (null — пусть переводчик склоняет сам).
const TERMS = [
  { re: /«Мне нравится»/g, en: '“Liked”', pl: '„Polubione”', uk: '«Мені подобається»' },
  { re: /Мне нравится/g, en: 'Liked', pl: 'Polubione', uk: 'Мені подобається' },
  { re: /Яндекс Музык[аиуеой]\b/g, en: 'Yandex Music', pl: 'Yandex Music', uk: null },
  { re: /Яндекс Плюс[аеу]?\b/g, en: 'Yandex Plus', pl: 'Yandex Plus', uk: null },
  { re: /\b(?:Моя волна|Мою волну|Моей волны|Моей волне|Моей волной)\b/g, en: 'My Wave', pl: null, uk: null },
];
const termsRe = new RegExp(TERMS.map((x) => x.re.source).join('|'));
function protect(s, lang) {
  let t = s;
  const map = [];
  const put = (w, out) => {
    const tok = `{k${map.length}}`;
    map.push([tok, out]);
    return tok;
  };
  for (const x of TERMS) {
    if (!x[lang]) continue;
    t = t.replace(x.re, () => put('', x[lang]));
  }
  for (const w of KEEP) {
    if (!t.includes(w)) continue;
    const tok = put(w, w);
    t = t.split(w).join(tok);
  }
  return { t, map };
}
const unprotect = (s, map) => map.reduce((acc, [tok, w]) => acc.split(tok).join(w), s);

const QUOTES = { en: ['“', '”'], pl: ['„', '”'], uk: ['«', '»'] };
const BRAND = {
  en: [[/\bMy wave\b/g, 'My Wave'], [/\bYandex\.?Music\b/gi, 'Yandex Music'], [/\bYandex Plus\b/gi, 'Yandex Plus'],
    [/\bSubstitution/g, 'Replacement'], [/\bsubstitution/g, 'replacement'], [/\bSubstitut(ed?|ing)\b/g, (m, e) => `Replac${e}`], [/\bsubstitut(ed?|ing)\b/g, (m, e) => `replac${e}`],
    [/\bLogin (to|using|with|by|again)\b/g, 'Sign in $1'], [/\bLogin\b$/g, 'Sign in'], [/\bfragment\b/g, 'preview'], [/\bFragment\b/g, 'Preview'], [/\bsnippets?\b/g, (m) => (m.endsWith('s') ? 'previews' : 'preview')],
    [/\bLog in\b/g, 'Sign in'], [/\blog in\b/g, 'sign in'], [/\blogged into\b/g, 'signed in to'], [/\bLogged into\b/g, 'Signed in to'], [/\blogged in\b/g, 'signed in'], [/\bLogged in\b/g, 'Signed in'],
    [/\bLog out\b/g, 'Sign out'], [/\blog out\b/g, 'sign out'], [/\blogged out\b/g, 'signed out'], [/\bLogging in\b/g, 'Signing in'], [/\blogging in\b/g, 'signing in'],
    [/\b[Ll]ogin (server|page|window|error|screen|button|form)/g, (m, w) => `${m[0] === 'L' ? 'Sign' : 'sign'}-in ${w}`],
    [/\binscriptions\b/g, 'labels'], [/\binscription\b/g, 'label'], [/\bInscription\b/g, 'Label'], [/\bPerformers\b/g, 'Artists'], [/\bPerformer\b/g, 'Artist'], [/\bperformers?\b/g, (m) => (m.endsWith('s') ? 'artists' : 'artist')],
    [/\b[Ff]lying text\b/g, (m) => (m[0] === 'F' ? 'Floating lyrics' : 'floating lyrics')], [/\bHit parade\b/g, 'Charts'], [/\bhit parade\b/g, 'charts']],
  pl: [[/\bMoja fala\b/gi, 'Moja fala'], [/\bYandex\.?Music\b/gi, 'Yandex Music'], [/\bYandex Muzyka\b/gi, 'Yandex Music'], [/\bMuzyka Yandex\b/g, 'Yandex Music'],
    [/\bParada hitów\b/g, 'Lista przebojów'], [/\bparada hitów\b/g, 'lista przebojów'], [/\bparady hitów\b/g, 'listy przebojów'], [/\bparadę hitów\b/g, 'listę przebojów'], [/\bparadzie hitów\b/g, 'liście przebojów'],
    [/\bwykresie\b/g, 'liście przebojów'], [/\bWykres\b/g, 'Lista przebojów'], [/\bwykres\b/g, 'lista przebojów'], [/\bwykresy\b/g, 'listy przebojów'], [/\bwykresu\b/g, 'listy przebojów'],
    [/\bLista odtwarzania\b/g, 'Playlista'], [/\blista odtwarzania\b/g, 'playlista'], [/\bListy odtwarzania\b/g, 'Playlisty'], [/\blisty odtwarzania\b/g, 'playlisty'], [/\blistę odtwarzania\b/g, 'playlistę'], [/\bliście odtwarzania\b/g, 'playliście'], [/\blist odtwarzania\b/g, 'playlist'], [/\blistach odtwarzania\b/g, 'playlistach'],
    [/\bWyrównywacz\w*/g, 'Korektor'], [/\bnIE\b/g, 'nie'], [/\bNIE\b/g, 'Nie']],
  uk: [[/Яндекс Музика/g, 'Яндекс Музика'], [/Моя хвиля/gi, 'Моя хвиля'], [/аккаунт/g, 'акаунт'], [/Аккаунт/g, 'Акаунт']],
};
const PROPER = /^(YouTube|Yandex|Spotify|SoundCloud|YRM|Яндекс|Google|Discord|LRCLIB|NetEase|Android|Windows|Electron|I|ADB|VPN|HTTP|FLAC|MP3|AAC|OAuth|Plus|Alice|Аліса|Alicja)\b/;

function polish(src, out, lang) {
  let s = String(out || '').trim();
  if (!s) return '';
  // Кавычки «…» → по правилам языка.
  if (/[«»]/.test(src)) {
    const [o, c] = QUOTES[lang];
    let i = 0;
    s = s.replace(/["“”„«»]/g, () => (i++ % 2 === 0 ? o : c));
  }
  if (src.includes(' — ')) s = s.replace(/ - /g, ' — ');
  if (src.includes('…') && !s.includes('…')) s = s.replace(/\.\.\.$/, '…').replace(/\.\.\./g, '…');
  if (src.includes('→')) s = s.replace(/->/g, '→');
  if (src.includes('·')) s = s.replace(/ • /g, ' · ');
  const endDot = /\.$/.test(src) && !/\.\.$/.test(src);
  if (!endDot && /[^.]\.$/.test(s) && !/[.…]$/.test(src)) s = s.slice(0, -1);
  if (endDot && !/[.!?…]$/.test(s)) s += '.';
  // Строчная буква в начале исходника — так и в переводе (кусок фразы).
  if (/^[а-яё]/.test(src) && !PROPER.test(s)) s = s.charAt(0).toLowerCase() + s.slice(1);
  if (/^[А-ЯЁ]/.test(src) && /^[a-zа-яіїєґąćęłńóśźż]/.test(s)) s = s.charAt(0).toUpperCase() + s.slice(1);
  for (const [re, rep] of BRAND[lang] || []) s = s.replace(re, rep);
  return s;
}
const varsOf = (s) => (s.match(/\{\d+\}/g) || []).sort().join(',');

async function translateMissing(lang, keys, auto) {
  const todo = keys.filter((k) => auto[k] === undefined);
  if (!todo.length) return 0;
  let done = 0;
  let batch = [];
  let size = 0;
  const flush = async () => {
    if (!batch.length) return;
    const prot = batch.map((k) => protect(k, lang));
    const res = await gtx(prot.map((p) => p.t), lang);
    batch.forEach((k, i) => {
      const raw = unprotect(String(res[i] || ''), prot[i].map);
      auto[k] = raw;
    });
    done += batch.length;
    process.stdout.write(`\r  ${lang}: ${done}/${todo.length}`);
    batch = [];
    size = 0;
    await sleep(350);
  };
  for (const k of todo) {
    if (batch.length >= 60 || size + k.length > 3800) await flush();
    batch.push(k);
    size += k.length + 3;
  }
  await flush();
  process.stdout.write('\n');
  return done;
}

// Формы множественного числа: переводим «1 трек», «2 трека», «5 треков» и отрезаем число.
const PLURAL_N = { en: [1, 2, 5], pl: [1, 2, 5], uk: [1, 2, 5] };
function pluralForms(lang, forms, auto) {
  return forms.map((f, i) => {
    const n = [1, 2, 5][i];
    const key = `${n} ${f}`;
    const t = String(auto[key] || '').trim();
    const m = /^\d+\s+(.+)$/.exec(t);
    return m ? m[1].replace(/[.]$/, '') : '';
  }).filter((x, i) => lang !== 'en' || i !== 1);
}

// ---------- Запись ----------

function readJson(file, def) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return def;
  }
}
const sortObj = (o) => Object.fromEntries(Object.keys(o).sort((a, b) => a.localeCompare(b, 'ru')).map((k) => [k, o[k]]));

(async () => {
  const { strings, plurals } = collect();
  const auto = readJson(AUTO_FILE, {});
  const overrides = readJson(OVERRIDES_FILE, {});
  const keys = [...strings.keys()];
  const pluralKeys = [...plurals.values()].flatMap((f) => f.map((x, i) => `${[1, 2, 5][i]} ${x}`));
  console.log(`строк: ${keys.length}, шаблонов: ${keys.filter((k) => strings.get(k).vars).length}, склонений: ${plurals.size}`);
  for (const lang of LANGS) {
    auto[lang] = auto[lang] || {};
    // Строки с названиями разделов переводим заново, если поменялся способ их защиты.
    const ver = `terms-2`;
    if ((auto._ver || {})[lang] !== ver) {
      for (const k of Object.keys(auto[lang])) if (termsRe.test(k)) delete auto[lang][k];
      auto._ver = { ...(auto._ver || {}), [lang]: ver };
    }
    const missing = keys.concat(pluralKeys).filter((k) => auto[lang][k] === undefined && typeof (overrides[lang] || {})[k] !== 'string');
    if (CHECK) {
      console.log(`  ${lang}: без перевода ${missing.length}`);
      continue;
    }
    await translateMissing(lang, keys.concat(pluralKeys).filter((k) => typeof (overrides[lang] || {})[k] !== 'string'), auto[lang]);
    fs.writeFileSync(AUTO_FILE, JSON.stringify(Object.fromEntries(Object.entries(auto).map(([l, o]) => [l, sortObj(o)])), null, 1) + '\n');
  }
  if (CHECK) return;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const lang of LANGS) {
    const ov = overrides[lang] || {};
    const exact = {};
    const patterns = {};
    const bad = [];
    for (const k of keys) {
      const fromOv = typeof ov[k] === 'string' ? ov[k] : undefined;
      let tr = fromOv !== undefined ? fromOv : polish(k, auto[lang][k], lang);
      // «~»: точечные замены в машинном переводе длинных строк — [кусок русской строки, что заменить, на что]
      if (fromOv === undefined && tr) for (const [part, from, to] of ov['~'] || []) if (k.includes(part)) tr = tr.split(from).join(to);
      if (!tr) continue;
      if (varsOf(tr) !== varsOf(k)) {
        bad.push(k);
        continue;
      }
      if (strings.get(k).vars) patterns[k] = tr;
      else exact[k] = tr;
    }
    const plural = {};
    for (const [key, forms] of plurals) {
      const ovp = ov[`plural:${key}`];
      const f = Array.isArray(ovp) ? ovp : pluralForms(lang, forms, auto[lang]);
      if (f.length && f.every(Boolean)) plural[key] = f;
    }
    const data = { lang, exact: sortObj(exact), patterns: sortObj(patterns), plural: sortObj(plural) };
    const file = path.join(OUT_DIR, `${lang}.js`);
    fs.writeFileSync(file, `// Создано scripts/i18n.js — не правьте вручную: поправки в scripts/i18n-overrides.json.\nwindow.YRM_I18N = ${JSON.stringify(data)};\n`);
    console.log(`  ${lang}: ${Object.keys(exact).length} строк, ${Object.keys(patterns).length} шаблонов, ${Object.keys(plural).length} склонений${bad.length ? `, без перевода (метки) ${bad.length}: ${bad.slice(0, 4).join(' | ')}` : ''}`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
