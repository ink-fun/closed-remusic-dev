'use strict';

/*
 * Перевод и латиница для текстов песен.
 * Перевод — на язык интерфейса, через Google Translate: V.ext('translate', строки, { to }) — запрос идёт
 * из основного процесса (на телефоне — из нативной части), кэш на время работы. Если песня уже на этом
 * языке, подстрочника нет. Латиница — своя транслитерация русского и украинского, без интернета.
 * Включается кнопками «Перевод» и «Латиница» у текста (панель, полный экран); по умолчанию перевод
 * включён для всех языков, кроме русского.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const CYR_G = /[А-Яа-яЁёІіЇїЄєҐґЎў]/g;
  const LAT_G = /[A-Za-zÀ-ž]/g;

  const target = () => V.i18n.lang;
  function prefs() {
    const tr = settings.get('lyricsTranslate');
    return {
      translate: tr === null || tr === undefined ? target() !== 'ru' : !!tr,
      latin: !!settings.get('lyricsLatin'),
    };
  }

  // ---------- Латиница ----------

  const RU = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
    о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '',
    э: 'e', ю: 'yu', я: 'ya',
  };
  const UK = {
    а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l',
    м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '',
    ю: 'iu', я: 'ia', "'": '', '’': '', ʼ: '',
  };
  // В начале слова (украинский — по официальным правилам): є → ye, ї → yi, й → y, ю → yu, я → ya.
  const UK_START = { є: 'ye', ї: 'yi', й: 'y', ю: 'yu', я: 'ya' };
  const RU_VOWELS = 'аеёиоуыэюяъь';

  function translit(text, uk) {
    const s = String(text || '');
    const map = uk ? UK : RU;
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const lo = ch.toLowerCase();
      if (!(lo in map)) {
        out += ch;
        continue;
      }
      const prev = (s[i - 1] || '').toLowerCase();
      const start = !/[a-zа-яёіїєґ'’ʼ]/i.test(prev);
      let r;
      if (uk) {
        r = start && UK_START[lo] ? UK_START[lo] : map[lo];
        // «зг» → «zgh», чтобы не путать с «ж»
        if (lo === 'г' && prev === 'з') r = 'gh';
      } else {
        r = map[lo];
        // е → ye в начале слова и после гласных: «ель» → «yel», «поезд» → «poyezd»
        if (lo === 'е' && (start || RU_VOWELS.includes(prev))) r = 'ye';
        // -ый / -ий в конце слова: «новый» → «novy», «синий» → «siniy»
        if (lo === 'й' && prev === 'ы' && !/[а-яё]/i.test(s[i + 1] || '')) r = '';
      }
      if (ch !== lo && r) {
        const next = s[i + 1] || '';
        const allCaps = next && next !== next.toLowerCase() && /[А-ЯЁІЇЄҐ]/.test(next);
        r = allCaps ? r.toUpperCase() : r.charAt(0).toUpperCase() + r.slice(1);
      }
      out += r;
    }
    return out;
  }

  // ---------- Что за текст ----------

  function linesOf(data) {
    if (data && data.lines && data.lines.length) return data.lines.map((l) => l.text || '');
    if (data && data.plain) return String(data.plain).split('\n');
    return [];
  }

  const infoCache = new WeakMap();
  function info(data) {
    if (!data || typeof data !== 'object') return { cyr: false, uk: false, ru: false };
    if (infoCache.has(data)) return infoCache.get(data);
    const s = linesOf(data).join('\n');
    const cyr = (s.match(CYR_G) || []).length;
    const lat = (s.match(LAT_G) || []).length;
    const uk = /[ІіЇїЄєҐґ]/.test(s) && !/[ЫыЭэЁёЪъ]/.test(s);
    const be = /[Ўў]/.test(s);
    const x = { cyr: cyr > 0 && cyr >= lat * 0.5, uk, ru: cyr > lat && !uk && !be };
    infoCache.set(data, x);
    return x;
  }

  /** Можно ли перевести на язык интерфейса (до ответа переводчика — по алфавиту). */
  function canTranslate(data) {
    if (!linesOf(data).some((x) => x.trim())) return false;
    const i = info(data);
    const to = target();
    if (to === 'ru' && i.ru) return false;
    if (to === 'uk' && i.uk) return false;
    const r = results.get(data);
    const got = r && r.get(to);
    return !(got && got.same);
  }
  const canLatin = (data) => info(data).cyr;

  // ---------- Перевод ----------

  const results = new WeakMap(); // data → Map(язык → { lines, from, same, error } | Promise)
  const pending = new WeakMap(); // data → Map(язык → Promise)
  const lastError = new WeakMap(); // data → текст ошибки (повтор — по кнопке)

  function fetchTranslation(t, data, to) {
    let p = pending.get(data);
    if (!p) {
      p = new Map();
      pending.set(data, p);
    }
    if (p.has(to)) return p.get(to);
    const src = linesOf(data);
    const pr = V.ext('translate', src, { to }).then((r) => {
      const from = String((r && r.from) || '').toLowerCase().split('-')[0];
      const lines = (r && Array.isArray(r.lines) ? r.lines : []).map((x, i) => {
        const v = String(x || '').trim();
        // Подстрочник не нужен, если перевод совпал с оригиналом («Oh-oh-oh»).
        return v && v.toLowerCase() !== String(src[i] || '').trim().toLowerCase() ? v : '';
      });
      return { lines, from, same: from === to || !lines.some(Boolean) };
    }).catch((e) => ({ error: (e && e.message) || 'Перевод недоступен', lines: [] })).then((res) => {
      let m = results.get(data);
      if (!m) {
        m = new Map();
        results.set(data, m);
      }
      if (!res.error) m.set(to, res);
      else lastError.set(data, res.error);
      p.delete(to);
      bus.emit('lyrics:variant', { trackId: t ? String(t.id) : null, error: res.error || null });
      return res;
    });
    p.set(to, pr);
    return pr;
  }

  /**
   * Текст для показа: { lines: [{ t, text, sub, orig }] | null, plain: [{ text, sub }] | null, state }.
   * state: 'off' — без перевода, 'pending' — переводим (подстрочник появится по событию 'lyrics:variant'),
   * 'ready', 'same' — песня уже на языке интерфейса, 'error'.
   */
  function view(t, data) {
    const pf = prefs();
    const latin = pf.latin && canLatin(data);
    const uk = info(data).uk;
    const to = target();
    let state = 'off';
    let subs = null;
    if (pf.translate && canTranslate(data)) {
      const m = results.get(data);
      const r = m && m.get(to);
      if (r) {
        state = r.same ? 'same' : 'ready';
        if (!r.same) subs = r.lines;
      } else if (lastError.has(data)) {
        state = 'error';
      } else {
        state = 'pending';
        fetchTranslation(t, data, to);
      }
    }
    const mk = (text, i) => {
      const orig = text || '';
      return { text: latin && orig ? translit(orig, uk) : orig, sub: subs ? subs[i] || '' : '', orig };
    };
    if (data && data.lines && data.lines.length) {
      return { lines: data.lines.map((l, i) => ({ ...mk(l.text, i), t: l.t })), plain: null, state, latin };
    }
    if (data && data.plain) return { lines: null, plain: linesOf(data).map(mk), state, latin };
    return { lines: null, plain: null, state, latin };
  }
  // ---------- Кнопки ----------

  /** Кнопки «Перевод» и «Латиница» у текста; null — если ни одна не нужна. */
  function tools(t, data, cls = '') {
    if (!data || !(data.lines || data.plain)) return null;
    const pf = prefs();
    const v = view(t, data);
    const out = [];
    if (canTranslate(data) || (pf.translate && v.state === 'same')) {
      const on = pf.translate;
      const label = v.state === 'pending' && on ? 'Переводим…' : v.state === 'error' && on ? 'Перевод недоступен' : 'Перевод';
      out.push(h('button', {
        type: 'button',
        class: 'ly-tool' + (on ? ' active' : '') + (v.state === 'pending' && on ? ' busy' : ''),
        'aria-pressed': String(on),
        title: on ? 'Скрыть перевод' : `Перевести на язык интерфейса (${V.i18n.name(target())})`,
        onclick: (e) => {
          e.stopPropagation();
          lastError.delete(data);
          settings.set('lyricsTranslate', !on);
        },
      }, ui.icon('globe', 14), h('span', null, label)));
    }
    if (canLatin(data)) {
      out.push(h('button', {
        type: 'button',
        class: 'ly-tool' + (pf.latin ? ' active' : ''),
        'aria-pressed': String(pf.latin),
        title: pf.latin ? 'Показать как в оригинале' : 'Показать текст латиницей',
        onclick: (e) => {
          e.stopPropagation();
          settings.set('lyricsLatin', !pf.latin);
        },
      }, ui.icon('caseSensitive', 14), h('span', null, 'Латиница')));
    }
    // «Учить язык по песням» (learn.js): слова этой песни — в колоду.
    if (V.learn && canTranslate(data)) {
      out.push(h('button', {
        type: 'button',
        class: 'ly-tool',
        title: 'Выучить слова из этой песни',
        onclick: (e) => {
          e.stopPropagation();
          V.learn.fromTrack(t);
        },
      }, ui.icon('languages', 14), h('span', null, 'Учить слова')));
    }
    return out.length ? h('div', { class: `ly-tools ${cls}`.trim() }, out) : null;
  }

  /** Строка текста с подстрочником: [текст] + [перевод]. */
  function lineContent(x) {
    const main = x.text || '';
    if (!x.sub) return main;
    return [h('span', { class: 'ly-main' }, main), h('span', { class: 'ly-sub', translate: 'no' }, x.sub)];
  }

  V.lyricsTr = { prefs, view, tools, lineContent, translit, info, canTranslate, canLatin };
})();
