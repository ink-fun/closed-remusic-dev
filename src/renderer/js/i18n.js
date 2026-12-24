'use strict';

/*
 * Языки интерфейса: русский (исходный — строки прямо в коде), English, Polski, Українська.
 *
 * Словарь src/renderer/i18n/<язык>.js собирает scripts/i18n.js. Он подключается до остальных скриптов,
 * а готовый DOM переводится на лету: текст узлов и подсказки (title / aria-label / placeholder / alt)
 * сверяются со словарём целиком, потом с шаблонами («Добавлено в «{0}»»), потом по кускам
 * (« · », « — », перенос строки) и как «число + слово» (склонения).
 * Названия треков, исполнителей, тексты песен и описания не трогаем: SKIP и translate="no".
 * Исходный текст каждого узла запоминается — язык можно переключить на лету, в том числе обратно на русский.
 */
(function () {
  const V = (window.V = window.V || {});
  const KEY = 'yrm.lang';
  const LANGS = [
    { id: 'ru', name: 'Русский', locale: 'ru-RU', http: 'ru' },
    { id: 'en', name: 'English', locale: 'en-US', http: 'en' },
    { id: 'pl', name: 'Polski', locale: 'pl-PL', http: 'en' },
    { id: 'uk', name: 'Українська', locale: 'uk-UA', http: 'uk' },
  ];
  const byId = Object.fromEntries(LANGS.map((x) => [x.id, x]));
  const CYR = /[А-Яа-яЁёІіЇїЄєҐґ]/;

  let lang = 'ru';
  try {
    const q = new URLSearchParams(location.search).get('lang');
    const v = byId[q] ? q : localStorage.getItem(KEY);
    if (byId[v]) lang = v;
  } catch {
    /* без localStorage — русский */
  }
  document.documentElement.lang = lang;

  // Словарь нужен уже первой отрисовке — подключаем синхронно, сразу за этим скриптом.
  if (lang !== 'ru') document.write(`<script src="i18n/${lang}.js"><\/script>`);

  // ---------- Словарь ----------

  const dicts = {};
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const norm = (s) => String(s).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').trim();

  function compile(data) {
    const exact = new Map(Object.entries(data.exact || {}));
    const pats = [];
    for (const [k, out] of Object.entries(data.patterns || {})) {
      const parts = k.split(/(\{\d+\})/);
      let src = '^';
      const idx = [];
      const quoted = [];
      parts.forEach((p, i) => {
        const m = /^\{(\d+)\}$/.exec(p);
        if (m) {
          idx.push(Number(m[1]));
          quoted.push(/[«"“„]$/.test(parts[i - 1] || ''));
          src += '([\\s\\S]*?)';
        } else {
          src += esc(p);
        }
      });
      const lit = k.replace(/\{\d+\}/g, '');
      pats.push({ re: new RegExp(src + '$'), idx, quoted, out, lit: lit.replace(/[\s\d.,:;·—–()+\-−%]/g, '').length, first: /^\{/.test(k) ? '' : k[0] });
    }
    pats.sort((a, b) => b.lit - a.lit);
    const buckets = new Map();
    const generic = [];
    for (const p of pats) {
      if (!p.first) generic.push(p);
      else {
        if (!buckets.has(p.first)) buckets.set(p.first, []);
        buckets.get(p.first).push(p);
      }
    }
    const plural = data.plural || {};
    const words = new Map(); // русская форма → формы перевода
    for (const [k, forms] of Object.entries(plural)) for (const w of k.split('|')) if (!words.has(w)) words.set(w, forms);
    return { exact, pmap: new Map(Object.entries(data.patterns || {})), buckets, generic, plural, words, cache: new Map() };
  }

  function dict(l = lang) {
    if (l === 'ru') return null;
    if (!dicts[l] && window.YRM_I18N && window.YRM_I18N.lang === l) dicts[l] = compile(window.YRM_I18N);
    return dicts[l] || null;
  }

  // ---------- Склонения ----------

  function pluralIndex(l, n) {
    const a = Math.abs(Number(n) || 0);
    if (l === 'en') return a === 1 ? 0 : 1;
    const n10 = a % 10;
    const n100 = a % 100;
    if (l === 'pl') {
      if (a === 1) return 0;
      return n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? 1 : 2;
    }
    if (n10 === 1 && n100 !== 11) return 0;
    return n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? 1 : 2;
  }

  /** Форма слова для числа на текущем языке; null — пусть решает русская логика. */
  function plural(n, one, few, many) {
    const d = dict();
    if (!d) return null;
    const forms = d.plural[`${one}|${few}|${many}`];
    if (!forms) return null;
    const i = pluralIndex(lang, n);
    return forms[Math.min(i, forms.length - 1)];
  }

  // ---------- Перевод строки ----------

  // Нарезка составных надписей («Альбом · 2021»). По запятой не режем: так легко перевести полфразы.
  const SEP = /( · | — | – |\n|: )/;

  function word(d, s) {
    // «12 треков», «1 минуту»: число + русская форма склонения
    const m = /^([+\-−]?\d[\d\s\u00a0.,]*)\s(\S+)$/.exec(s);
    if (!m) return null;
    const forms = d.words.get(m[2]);
    if (!forms) return null;
    const n = parseInt(m[1].replace(/[^\d]/g, ''), 10);
    return `${m[1]} ${forms[Math.min(pluralIndex(lang, n), forms.length - 1)]}`;
  }

  function byPattern(d, s, depth) {
    const list = (d.buckets.get(s[0]) || []).concat(d.generic);
    for (const p of list) {
      const m = p.re.exec(s);
      if (!m) continue;
      let ok = true;
      const vals = [];
      p.idx.forEach((n, i) => {
        let v = m[i + 1];
        if (!p.quoted[i] && CYR.test(v)) {
          const t = depth < 3 ? tr(v, depth + 1, true) : v;
          // Короткий шаблон («{0} с», «{0}к») подходит только к числам и переводимым кускам.
          if (t === v && p.lit < 4) ok = false;
          v = t;
        }
        vals[n] = v;
      });
      if (!ok) continue;
      return p.out.replace(/\{(\d+)\}/g, (x, n) => (vals[n] !== undefined ? vals[n] : x));
    }
    return null;
  }

  /** Перевод одной строки (без внешних пробелов). mixed — только целиком и по шаблону, без нарезки. */
  function tr(s, depth = 0, mixed = false) {
    const d = dict();
    if (!d || !s || !CYR.test(s)) return s;
    const key = norm(s);
    const ck = mixed ? `\u0001${key}` : key;
    if (d.cache.has(ck)) return d.cache.get(ck);
    let out = d.exact.get(key);
    if (out === undefined) out = word(d, key);
    if (out === null || out === undefined) out = byPattern(d, key, depth);
    if ((out === null || out === undefined) && !mixed) {
      // хвостовая пунктуация: «Текст песни:» → «Lyrics:»
      const m = /^([\s\S]*?[^.:…!?])([.:…!?]+)$/.exec(key);
      if (m && d.exact.has(m[1])) out = d.exact.get(m[1]) + m[2];
      else if (/^\([^()]+\)$/.test(key) && d.exact.has(key.slice(1, -1))) out = `(${d.exact.get(key.slice(1, -1))})`;
    }
    if ((out === null || out === undefined) && !mixed && depth < 2 && SEP.test(key)) {
      const parts = key.split(SEP);
      let changed = false;
      const res = parts.map((p, i) => {
        if (i % 2 === 1 || !CYR.test(p)) return p;
        const t = tr(p, depth + 1, false);
        if (t !== p) changed = true;
        return t;
      });
      if (changed) out = res.join('');
    }
    if (out === null || out === undefined) out = key;
    if (d.cache.size > 5000) d.cache.clear();
    d.cache.set(ck, out);
    return out;
  }

  /** Перевод с сохранением пробелов по краям. */
  function translateText(v, mixed) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(v);
    const t = tr(m[2], 0, mixed);
    return t === m[2] || t === norm(m[2]) ? v : m[1] + t + m[3];
  }

  /** t('Добавлено в «{0}»', name) — для текста вне DOM (уведомления, окна, заголовки). */
  function t(s, ...args) {
    let out = String(s);
    const d = dict();
    if (d) {
      const key = norm(out);
      const hit = d.exact.has(key) ? d.exact.get(key) : d.pmap.get(key);
      if (hit !== undefined) out = hit;
      else if (!args.length) out = translateText(out, false);
    }
    return args.length ? out.replace(/\{(\d+)\}/g, (x, n) => (args[n] !== undefined ? String(args[n]) : x)) : out;
  }

  // ---------- DOM ----------

  // Данные медиатеки — никогда не переводим.
  const SKIP = [
    '[translate="no"]', '.notranslate', 'script', 'style', 'textarea', 'code', 'pre',
    '.tr-name', '.tr-version', '.tr-artists', '.tr-album', '.artist-links', '.q-title', '.q-artists',
    '.fs-title', '.fs-artists', '.lyrics', '.ly-line', '.fs-lines', '.fs-line', '.fl-line', '.ly-sub', '.ly-main',
    '.fs-plain', '.ly-title', '.ly-artist', '.float-lyrics',
    '.ph-desc', '.rp-title', '.rp-artist', '.rp-album', '.rp-d-title', '.rp-d-artist', '.dl-title', '.dl-artist',
    '.rn-orig', '.diag-log', '.log-view',
  ].join(', ');
  // Названия, которые бывают и надписью интерфейса («Мне нравится»), и именем из медиатеки: только целиком.
  const MIXED = ['.card-title', '.ph-title', '.sb-pl', '.sb-user-name', '.tb-account-name', '.account-name', '.wave-title', '.ym-wave-title', '.pf-name-preview'].join(', ');
  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];

  const texts = new WeakMap(); // Text → { orig, shown }
  const attrs = new WeakMap(); // Element → { attr: { orig, shown } }
  let observer = null;

  const skipped = (el) => !!(el && el.closest && el.closest(SKIP));
  const isMixed = (el) => !!(el && el.closest && el.closest(MIXED));

  function doText(node) {
    const v = node.nodeValue;
    const rec = texts.get(node);
    if (rec && v === rec.shown) return;
    if (rec) texts.delete(node);
    if (lang === 'ru' || !v || !CYR.test(v)) return;
    const el = node.parentElement;
    if (!el || skipped(el)) return;
    const shown = translateText(v, isMixed(el));
    if (shown === v) return;
    texts.set(node, { orig: v, shown });
    node.nodeValue = shown;
  }

  function doAttrs(el) {
    let rec = attrs.get(el);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      const cur = rec && rec[a];
      if (cur && v === cur.shown) continue;
      if (cur) delete rec[a];
      if (lang === 'ru' || !v || !CYR.test(v)) continue;
      const shown = translateText(v, isMixed(el));
      if (shown === v) continue;
      if (!rec) {
        rec = {};
        attrs.set(el, rec);
      }
      rec[a] = { orig: v, shown };
      el.setAttribute(a, shown);
    }
  }

  const filter = { acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) };

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      doText(root);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (skipped(root)) return;
      doAttrs(root);
    }
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, filter);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (n.nodeType === 3) doText(n);
      else doAttrs(n);
    }
  }

  function restoreAll(root) {
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = tw.currentNode; n; n = tw.nextNode()) {
      if (n.nodeType === 3) {
        const rec = texts.get(n);
        if (rec) {
          texts.delete(n);
          if (n.nodeValue === rec.shown) n.nodeValue = rec.orig;
        }
      } else if (n.nodeType === 1) {
        const rec = attrs.get(n);
        if (rec) {
          attrs.delete(n);
          for (const [a, x] of Object.entries(rec)) if (n.getAttribute(a) === x.shown) n.setAttribute(a, x.orig);
        }
      }
    }
  }

  function onMutations(list) {
    for (const m of list) {
      if (m.type === 'childList') {
        for (const n of m.addedNodes) if (n.isConnected) walk(n);
      } else if (m.type === 'characterData') {
        doText(m.target);
      } else if (m.type === 'attributes') {
        if (!skipped(m.target)) doAttrs(m.target);
      }
    }
    if (observer) observer.takeRecords();
  }

  function start() {
    if (observer) observer.disconnect();
    if (lang === 'ru' || !dict()) return;
    walk(document.documentElement);
    if (!observer) observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  /** Исходный (русский) текст элемента — для кода, который сверяет надписи. */
  function orig(node) {
    if (!node) return '';
    if (node.nodeType === 3) return (texts.get(node) || {}).orig || node.nodeValue;
    let s = '';
    const tw = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) s += (texts.get(n) || {}).orig || n.nodeValue;
    return s;
  }

  // ---------- Переключение ----------

  function loadDict(l) {
    if (l === 'ru' || dicts[l]) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `i18n/${l}.js`;
      s.onload = () => {
        if (window.YRM_I18N && window.YRM_I18N.lang === l) dicts[l] = compile(window.YRM_I18N);
        s.remove();
        resolve();
      };
      s.onerror = () => {
        s.remove();
        reject(new Error(`Нет словаря: ${l}`));
      };
      document.head.append(s);
    });
  }

  const listeners = new Set();

  async function set(l) {
    if (!byId[l] || l === lang) return lang;
    await loadDict(l);
    if (observer) observer.disconnect();
    restoreAll(document.documentElement);
    lang = l;
    document.documentElement.lang = l;
    try {
      localStorage.setItem(KEY, l);
    } catch {
      /* ignore */
    }
    start();
    for (const fn of listeners) {
      try {
        fn(l);
      } catch (e) {
        console.error(e);
      }
    }
    if (V.bus && V.bus.emit) V.bus.emit('lang', l);
    return l;
  }

  /** Окно выбора языка. Названия языков — каждое на своём языке. */
  function dialog() {
    const { ui } = V;
    const { h } = ui;
    return new Promise((resolve) => {
      let picked = null;
      const items = LANGS.map((x) => h('button', {
        type: 'button',
        class: 'lang-item' + (x.id === lang ? ' active' : ''),
        role: 'option',
        'aria-selected': String(x.id === lang),
        lang: x.id,
        translate: 'no',
        dataset: { lang: x.id },
        onclick: async () => {
          picked = x.id;
          try {
            await set(x.id);
          } catch (e) {
            if (ui.toast) ui.toast(e.message || String(e), 'error');
          }
          m.close();
        },
      }, h('span', { class: 'lang-code', 'aria-hidden': 'true' }, x.id.toUpperCase()), h('span', { class: 'lang-name' }, x.name), h('span', { class: 'lang-check' }, x.id === lang ? ui.icon('check', 18) : null)));
      const m = ui.modal({
        title: 'Язык',
        cls: 'lang-dialog',
        width: 380,
        body: h('div', { class: 'lang-body' },
          h('div', { class: 'lang-list', role: 'listbox', 'aria-label': 'Язык' }, items),
          h('p', { class: 'field-hint lang-hint' }, 'На английском, польском и украинском тексты песен переводятся на выбранный язык. На русском текст можно показать латиницей.')),
        onClose: () => resolve(picked),
      });
      setTimeout(() => {
        const a = m.box.querySelector('.lang-item.active');
        if (a) a.focus();
      }, 30);
    });
  }

  V.i18n = {
    LANGS,
    get lang() {
      return lang;
    },
    get info() {
      return byId[lang];
    },
    locale: () => byId[lang].locale,
    httpLang: () => byId[lang].http,
    name: (l) => (byId[l] || byId.ru).name,
    t,
    tr: (s) => translateText(String(s || ''), false),
    plural,
    orig,
    set,
    dialog,
    onChange: (fn) => listeners.add(fn),
    /** Перевести вручную (например, отрисовку вне document, перед вставкой). */
    walk,
  };

  if (lang !== 'ru') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
})();
