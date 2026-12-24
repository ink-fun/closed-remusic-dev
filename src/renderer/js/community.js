'use strict';

/*
 * Подмены сообщества: общий список «что на что подменять» лежит в открытом репозитории на GitHub
 * (по умолчанию github.com/ink-fun/yandex-remusic, файл replacements.txt). ReMusic скачивает его
 * при запуске и раз в 6 часов и сам ставит подмену — у всех пользователей сразу.
 *
 * Формат — по строке на подмену, «что > [площадка] на что»:
 *   темный принц - скидка > [SC] темный принц - овердоз
 *   Исполнитель - Трек > [YT] https://youtu.be/xxxxxxxxxxx
 *   Исполнитель - Трек > https://soundcloud.com/artist/track        (площадка по ссылке)
 *   ym:12345678 > [SC] Исполнитель - Трек                            (точный трек Яндекса по id)
 *   https://music.yandex.ru/album/1/track/2 > [YM] https://music.yandex.ru/album/3/track/4
 *   # комментарий
 * Площадки: [SC] SoundCloud, [YT] YouTube, [SP] Spotify, [YM] другая версия в Яндекс Музыке.
 * Своя подмена («Подменить трек…») всегда важнее. Найденные треки запоминаются на неделю.
 * Кнопка «Предложить подмену для всех» открывает готовый issue в репозитории — без серверов.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;

  const REPO = 'ink-fun/yandex-remusic';
  const DEFAULT_URL = `https://raw.githubusercontent.com/${REPO}/main/replacements.txt`;
  const REFRESH_MS = 6 * 3600 * 1000;
  const RESOLVE_TTL = 7 * 24 * 3600 * 1000;
  const TAGS = { sc: 'soundcloud', soundcloud: 'soundcloud', yt: 'youtube', youtube: 'youtube', sp: 'spotify', spotify: 'spotify', ym: 'yandex', ya: 'yandex', yandex: 'yandex' };
  const TAG_OF = { soundcloud: 'SC', youtube: 'YT', spotify: 'SP', yandex: 'YM' };

  const cfg = () => ({ on: true, url: DEFAULT_URL, ...(settings.get('community') || {}) });

  // ---------- Разбор списка ----------

  const norm = (s) => String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\((?:feat|ft|prod)[^)]*\)|\[(?:feat|ft|prod)[^\]]*\]/g, ' ')
    .replace(/\s(?:feat|ft)\.?\s.*$/g, ' ')
    .replace(/[«»"'`’.,!?:;()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const splitArtists = (s) => String(s || '').split(/\s*(?:,|&| x | и | feat\.? | ft\.? )\s*/i).map(norm).filter(Boolean);

  /** «Исполнитель - Трек» → { artists, title }; дефис или тире с пробелами вокруг. */
  function parsePair(s) {
    const m = String(s).match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (!m) return null;
    return { artists: splitArtists(m[1]), title: norm(m[2]), rawArtist: m[1].trim(), rawTitle: m[2].trim() };
  }

  function sourceOfUrl(u) {
    if (/soundcloud\.com|on\.soundcloud/i.test(u)) return 'soundcloud';
    if (/youtube\.com|youtu\.be/i.test(u)) return 'youtube';
    if (/spotify\.com|spotify:/i.test(u)) return 'spotify';
    if (/music\.yandex\./i.test(u)) return 'yandex';
    return '';
  }

  function parseLine(line, n) {
    const s = line.replace(/\s+#.*$/, '').trim();
    if (!s || s.startsWith('#') || s.startsWith('//')) return null;
    const i = s.indexOf('>');
    if (i < 0) return null;
    const left = s.slice(0, i).trim();
    let right = s.slice(i + 1).trim();
    let source = '';
    const tag = right.match(/^\[([a-z]+)\]\s*/i);
    if (tag) {
      source = TAGS[tag[1].toLowerCase()] || '';
      right = right.slice(tag[0].length).trim();
    }
    const isUrl = /^https?:\/\/|^spotify:/i.test(right);
    if (!source && isUrl) source = sourceOfUrl(right);
    if (!source || !right) return null;
    const rule = { n, line: s, source, target: isUrl ? { url: right } : parsePair(right) };
    if (!rule.target) return null;
    const ym = left.match(/^ym:(\d+)$/i) || left.match(/music\.yandex\.[a-z]+\/(?:album\/\d+\/)?track\/(\d+)/i);
    if (ym) rule.ymId = ym[1];
    else {
      const p = parsePair(left);
      if (!p || !p.title) return null;
      rule.from = p;
    }
    return rule;
  }

  let rules = [];
  let byYm = new Map();
  let byTitle = new Map();
  function setRules(text) {
    rules = String(text || '').split(/\r?\n/).map(parseLine).filter(Boolean);
    byYm = new Map();
    byTitle = new Map();
    for (const r of rules) {
      if (r.ymId) byYm.set(r.ymId, r);
      else {
        const list = byTitle.get(r.from.title) || [];
        list.push(r);
        byTitle.set(r.from.title, list);
      }
    }
    bus.emit('community:rules', { count: rules.length });
  }

  // ---------- Загрузка с GitHub ----------

  const CACHE = 'yrm.community.cache';
  let loadedAt = 0;
  let lastError = '';

  function readCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE) || 'null');
    } catch {
      return null;
    }
  }

  async function refresh(force = false) {
    const c = cfg();
    if (!c.on) {
      setRules('');
      return;
    }
    const cached = readCache();
    if (cached && cached.url === c.url && !force) {
      setRules(cached.text);
      loadedAt = cached.at || 0;
      if (Date.now() - loadedAt < REFRESH_MS) return;
    }
    try {
      // Через главный процесс (sources.githubText): прокси и DNS приложения, без ошибок в консоли без сети.
      const text = await V.ext('githubText', `${c.url}${c.url.includes('?') ? '&' : '?'}t=${Math.floor(Date.now() / 60000)}`);
      loadedAt = Date.now();
      lastError = '';
      try {
        localStorage.setItem(CACHE, JSON.stringify({ url: c.url, text, at: loadedAt }));
      } catch {
        /* ignore */
      }
      setRules(text);
    } catch (e) {
      lastError = String(e && e.message || e);
      bus.emit('community:rules', { count: rules.length, error: lastError });
    }
  }

  // ---------- Совпадения ----------

  /** Правило для трека Яндекса или null. */
  function match(t) {
    if (!t || t.external || !cfg().on || !rules.length) return null;
    const byId = byYm.get(String(t.id));
    if (byId) return byId;
    const list = byTitle.get(norm(t.title));
    if (!list) return null;
    const mine = (t.artists || []).map((a) => norm(a && a.name)).filter(Boolean);
    return list.find((r) => !r.from.artists.length || r.from.artists.some((a) => mine.includes(a))) || null;
  }

  // ---------- Поиск трека-замены ----------

  const RES = 'yrm.community.resolved';
  const readRes = () => {
    try {
      return JSON.parse(localStorage.getItem(RES) || '{}') || {};
    } catch {
      return {};
    }
  };
  const writeRes = (m) => {
    try {
      localStorage.setItem(RES, JSON.stringify(m));
    } catch {
      /* ignore */
    }
  };
  const resolvedNow = new Map(); // id трека Яндекса → найденная замена (для клипа YouTube и значков)

  async function resolve(rule, t) {
    const key = `${rule.source}|${rule.line}`;
    const store = readRes();
    const hit = store[key];
    if (hit && Date.now() - hit.at < RESOLVE_TTL) return hit.ref;
    let ref = null;
    if (rule.target.url) {
      if (rule.source === 'yandex') {
        const id = (rule.target.url.match(/track\/(\d+)/) || [])[1];
        const list = id ? await V.call('tracks', [id]) : [];
        const x = (list || [])[0];
        if (x) ref = yaRef(x);
      } else {
        const items = await V.ext('resolve', rule.target.url);
        ref = Array.isArray(items) ? items[0] : items;
      }
    } else {
      const tg = rule.target;
      if (rule.source === 'yandex') {
        const r = await V.call('search', `${tg.rawArtist} ${tg.rawTitle}`, 'track', 0);
        const x = r && r.tracks && r.tracks.results && r.tracks.results[0];
        if (x) ref = yaRef(x);
      } else {
        ref = await V.ext('find', rule.source, { title: tg.rawTitle, artist: tg.rawArtist, artists: [tg.rawArtist], duration: 0 });
      }
    }
    if (!ref) {
      const e = new Error('трек из списка подмен сообщества не нашёлся');
      e.code = 'ext-not-found';
      throw e;
    }
    ref = { ...ref, source: ref.source || rule.source, community: true };
    store[key] = { ref, at: Date.now() };
    const keys = Object.keys(store);
    if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete store[k];
    writeRes(store);
    if (t) resolvedNow.set(String(t.id), ref);
    return ref;
  }

  function yaRef(x) {
    const al = (x.albums && x.albums[0]) || null;
    return {
      source: 'yandex',
      id: String(x.id),
      albumId: al ? String(al.id) : '',
      title: ui.fullTitle(x),
      artist: ui.artistsText(x),
      duration: x.durationMs || 0,
      cover: ui.trackCover(x) || '',
    };
  }

  /** Уже найденная замена сообщества для трека (без сети) — например, для клипа YouTube на фоне. */
  function activeFor(t) {
    if (!t || !match(t)) return null;
    return resolvedNow.get(String(t.id)) || null;
  }

  // ---------- «Предложить подмену для всех» ----------

  function lineFor(t, m) {
    const left = `${ui.artistsText(t)} - ${t.title}${t.version ? ` (${t.version})` : ''}`;
    const tag = TAG_OF[m.source];
    if (!tag) return '';
    const right = m.url || `${m.artist || ''} - ${m.title || ''}`;
    return `${left} > [${tag}] ${right}`;
  }

  function suggest(t, m) {
    const line = lineFor(t, m);
    if (!line) {
      ui.toast('Эту подмену нельзя отправить: свои файлы есть только у вас', 'error');
      return;
    }
    const title = `Подмена: ${ui.artistsText(t)} — ${t.title}`;
    const body = [
      'Предлагаю добавить в replacements.txt:',
      '',
      '```',
      line,
      '```',
      '',
      `Оригинал в Яндекс Музыке: https://music.yandex.ru/track/${t.id}`,
      `Почему: ${t.available === false ? 'трека нет в Яндекс Музыке' : 'в Яндексе другая версия (цензура / обрезка / перезалив)'}`,
      '',
      '_Отправлено из ReMusic_',
    ].join('\n');
    const url = `https://github.com/${REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}&labels=${encodeURIComponent('подмена')}`;
    if (window.yrm && window.yrm.openExternal) window.yrm.openExternal(url);
    if (window.yrm && window.yrm.copyText) window.yrm.copyText(line).catch(() => {});
    ui.toast('Открываю GitHub — строка подмены уже скопирована');
  }

  // ---------- Запуск ----------

  refresh().catch(() => {});
  setInterval(() => refresh().catch(() => {}), REFRESH_MS);
  bus.on('settings', ({ key }) => {
    if (key === 'community') refresh(true).catch(() => {});
  });

  V.community = {
    REPO,
    DEFAULT_URL,
    cfg,
    match,
    resolve,
    activeFor,
    suggest,
    lineFor,
    refresh,
    parseLine,
    count: () => rules.length,
    status: () => ({ count: rules.length, at: loadedAt, error: lastError }),
  };
})();
