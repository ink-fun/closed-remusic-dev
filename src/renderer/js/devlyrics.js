'use strict';

/*
 * Тексты от разработчика: свои тексты песен (LRC) в открытом репозитории ReMusic на GitHub —
 * для треков, где в Яндексе и открытых базах текста нет, он без синхронизации или с ошибками.
 * Список lyrics/index.txt скачивается при запуске и раз в 6 часов (как replacements.txt),
 * сами файлы — когда трек играет; файл запоминается на неделю (без сети — старая копия).
 *
 * lyrics/index.txt — по строке на трек, «что > файл»:
 *   ym:12345678 > 12345678.lrc
 *   https://music.yandex.ru/album/1/track/2 > some-track.lrc
 *   Исполнитель - Трек > artist/track.lrc
 *   # комментарий
 * Файл — путь внутри папки lyrics/ или полная ссылка на raw.githubusercontent.com.
 * В файле — LRC ([мм:сс.сс] строка); без меток времени текст показывается обычным.
 * Совпадение — как у подмен сообщества: по id трека Яндекса или по названию и хотя бы одному
 * исполнителю (без учёта регистра, ё/е, feat.). Свой текст пользователя и выбранная вручную база важнее.
 * Настройка devLyrics (по умолчанию включено).
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const CM = V.community;

  const REPO = CM ? CM.REPO : 'ink-fun/yandex-remusic';
  const BASE = `https://raw.githubusercontent.com/${REPO}/main/lyrics/`;
  const INDEX_URL = `${BASE}index.txt`;
  const REFRESH_MS = 6 * 3600 * 1000;
  const FILE_TTL = 7 * 24 * 3600 * 1000;
  const INDEX_KEY = 'yrm.devlyrics.index';
  const FILES_KEY = 'yrm.devlyrics.files';
  const FILES_MAX = 150;

  const on = () => settings.get('devLyrics') !== false;
  const norm = CM ? CM.norm : (s) => String(s || '').toLowerCase().trim();
  const splitArtists = CM ? CM.splitArtists : (s) => [norm(s)];

  const readJson = (key) => {
    try {
      return JSON.parse(localStorage.getItem(key) || 'null');
    } catch {
      return null;
    }
  };
  const writeJson = (key, v) => {
    try {
      localStorage.setItem(key, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  };

  // ---------- Список ----------

  /** Ссылка на файл: путь внутри lyrics/ или полная ссылка на raw.githubusercontent.com. */
  function fileUrl(ref) {
    const s = String(ref || '').trim();
    if (/^https:\/\/(raw|gist)\.githubusercontent\.com\//i.test(s)) return s;
    if (!s || /^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('/') || s.split('/').includes('..')) return '';
    return BASE + s.split('/').map(encodeURIComponent).join('/');
  }

  function parseLine(line) {
    const s = line.trim();
    if (!s || s.startsWith('#') || s.startsWith('//')) return null;
    // Справа — файл: в его имени «>» не бывает, а в названии песни слева — может.
    const i = s.lastIndexOf('>');
    if (i < 0) return null;
    const left = s.slice(0, i).trim();
    const url = fileUrl(s.slice(i + 1).replace(/\s+#.*$/, ''));
    if (!left || !url) return null;
    const ym = left.match(/^ym:(\d+)$/i) || left.match(/music\.yandex\.[a-z]+\/(?:album\/\d+\/)?track\/(\d+)/i);
    if (ym) return { ymId: ym[1], url };
    const p = CM ? CM.parsePair(left) : null;
    return p && p.title ? { from: p, url } : null;
  }

  let count = 0;
  let byYm = new Map();
  let byTitle = new Map();
  let indexText = null;
  function setIndex(text) {
    const t = String(text || '').replace(/^\uFEFF/, '');
    // Список впервые пришёл из сети или поменялся — уже показанные тексты стоит перепроверить.
    const changed = indexText === null ? !!t.trim() : t !== indexText;
    indexText = t;
    byYm = new Map();
    byTitle = new Map();
    count = 0;
    for (const line of t.split(/\r?\n/)) {
      const r = parseLine(line);
      if (!r) continue;
      count++;
      if (r.ymId) {
        byYm.set(r.ymId, r);
      } else {
        const list = byTitle.get(r.from.title) || [];
        list.push(r);
        byTitle.set(r.from.title, list);
      }
    }
    bus.emit('devlyrics:index', { count, changed });
  }

  let loadedAt = 0;
  let lastError = '';
  async function refresh(force = false) {
    if (!on()) return;
    const cached = readJson(INDEX_KEY);
    if (cached && cached.url === INDEX_URL && !force) {
      if (indexText === null) setIndex(cached.text);
      loadedAt = cached.at || 0;
      if (Date.now() - loadedAt < REFRESH_MS) return;
    }
    try {
      // Через главный процесс / нативную часть (sources.githubText): прокси и DNS приложения.
      const text = await V.ext('githubText', `${INDEX_URL}?t=${Math.floor(Date.now() / 60000)}`);
      loadedAt = Date.now();
      lastError = '';
      writeJson(INDEX_KEY, { url: INDEX_URL, text, at: loadedAt });
      setIndex(text);
    } catch (e) {
      lastError = String((e && e.message) || e);
      bus.emit('devlyrics:index', { count, error: lastError });
    }
  }

  // ---------- Совпадения и файлы ----------

  /** Строка списка для трека или null. */
  function match(t) {
    if (!t || !on() || !count) return null;
    if (!t.external) {
      const r = byYm.get(String(t.id));
      if (r) return r;
    }
    const list = byTitle.get(norm(t.title));
    if (!list) return null;
    const mine = new Set([
      ...(t.artists || []).map((a) => norm(a && a.name)),
      ...splitArtists(ui.artistsText(t)),
    ].filter(Boolean));
    return list.find((r) => !r.from.artists.length || r.from.artists.some((a) => mine.has(a))) || null;
  }

  /** Текст для трека → { text, url } или null. Ошибка сети без сохранённой копии — исключение. */
  async function find(t) {
    const r = match(t);
    if (!r) return null;
    const files = readJson(FILES_KEY) || {};
    const hit = files[r.url];
    if (hit && Date.now() - hit.at < FILE_TTL) return { text: hit.text, url: r.url };
    try {
      const text = String(await V.ext('githubText', r.url)).replace(/^\uFEFF/, '');
      delete files[r.url]; // свежие — в конец, при обрезке уходят старые
      files[r.url] = { text, at: Date.now() };
      const keys = Object.keys(files);
      if (keys.length > FILES_MAX) for (const k of keys.slice(0, keys.length - FILES_MAX)) delete files[k];
      writeJson(FILES_KEY, files);
      return { text, url: r.url };
    } catch (e) {
      if (hit) return { text: hit.text, url: r.url }; // нет сети — старая копия
      throw e;
    }
  }

  // ---------- Запуск ----------

  refresh().catch(() => {});
  setInterval(() => refresh().catch(() => {}), REFRESH_MS);
  bus.on('settings', ({ key }) => {
    if (key === 'devLyrics' && on()) refresh().catch(() => {});
  });

  V.devLyrics = {
    REPO,
    INDEX_URL,
    on,
    match,
    find,
    refresh,
    parseLine,
    count: () => count,
    status: () => ({ count, at: loadedAt, error: lastError }),
  };
})();
