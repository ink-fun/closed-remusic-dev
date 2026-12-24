'use strict';

/*
 * Язык интерфейса в основном процессе: заголовки окон и системных диалогов, язык ответов API Яндекса.
 * Словари те же, что у интерфейса (src/renderer/i18n/<язык>.js, их собирает scripts/i18n.js);
 * русский — исходный язык, строки прямо в коде. Язык выбирают в интерфейсе (yrm.setLang), он хранится в store.
 */

const fs = require('fs');
const path = require('path');

const LANGS = ['ru', 'en', 'pl', 'uk'];
// Язык для заголовка Accept-Language (у API Яндекса нет польского — английский).
const HTTP = { ru: 'ru', en: 'en', pl: 'en', uk: 'uk' };
const DIR = path.join(__dirname, '..', 'renderer', 'i18n');

let lang = 'ru';
const cache = new Map();
const listeners = new Set();

function dict(l) {
  if (l === 'ru') return null;
  if (cache.has(l)) return cache.get(l);
  let d = null;
  try {
    const src = fs.readFileSync(path.join(DIR, `${l}.js`), 'utf8');
    const i = src.indexOf('{');
    const j = src.lastIndexOf('}');
    const j2 = JSON.parse(src.slice(i, j + 1));
    d = { exact: j2.exact || {}, patterns: j2.patterns || {} };
  } catch {
    d = null;
  }
  cache.set(l, d);
  return d;
}

const norm = (s) => String(s).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').trim();

/** t('Вход в Яндекс'), t('Загружено {0} из {1}', a, b) — строка на текущем языке. */
function t(s, ...args) {
  let out = String(s);
  const d = dict(lang);
  if (d) {
    const k = norm(out);
    const hit = Object.prototype.hasOwnProperty.call(d.exact, k) ? d.exact[k] : Object.prototype.hasOwnProperty.call(d.patterns, k) ? d.patterns[k] : undefined;
    if (typeof hit === 'string') out = hit;
  }
  return args.length ? out.replace(/\{(\d+)\}/g, (x, n) => (args[n] !== undefined ? String(args[n]) : x)) : out;
}

function setLang(l) {
  const next = LANGS.includes(l) ? l : 'ru';
  if (next === lang) return lang;
  lang = next;
  for (const fn of listeners) {
    try {
      fn(lang);
    } catch {
      /* слушатель не должен мешать остальным */
    }
  }
  return lang;
}

module.exports = {
  LANGS,
  t,
  setLang,
  get lang() {
    return lang;
  },
  httpLang: () => HTTP[lang] || 'ru',
  onChange: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
