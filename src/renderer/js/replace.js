'use strict';

/*
 * «Подмена треков» и треки других платформ.
 *  - Любой трек можно подменить вручную: «⋯» → «Подменить трек…» в списке, в плеере или в полноэкранном
 *    режиме. Замена — другая версия из Яндекс Музыки, трек SoundCloud, Spotify, YouTube, свой файл
 *    или ссылка. Ручная подмена действует всегда.
 *  - Автоподмена (настройка replace.source): трек, недоступный в Яндекс Музыке, ReMusic сам находит
 *    на выбранной платформе.
 *  - Spotify: после входа в аккаунт полные треки играет скрытый плеер Spotify (spotify.js); иначе звук
 *    берётся с SoundCloud, а если там трека нет — 30-секундный фрагмент.
 *  - Свои файлы хранятся на этом устройстве в IndexedDB (база yrm-files).
 *  - Сопоставления «трек Яндекса → замена» — в настройке replacements.
 *  - Потоки SoundCloud (HLS: fMP4 AAC или MP3) играют через MediaSource — звук начинается сразу.
 * Запросы к платформам выполняет src/main/sources.js (на компьютере — главный процесс, на Android — backend.js).
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const NAMES = { yandex: 'Яндекс Музыка', soundcloud: 'SoundCloud', spotify: 'Spotify', youtube: 'YouTube', file: 'Файл', url: 'Ссылка', applemusic: 'Apple Music' };
  const FROM = { yandex: 'из Яндекс Музыки', soundcloud: 'с SoundCloud', spotify: 'со Spotify', youtube: 'с YouTube', file: 'из файла', url: 'по ссылке', applemusic: 'из Apple Music' };
  const ICONS = { yandex: 'yandex', soundcloud: 'soundcloud', spotify: 'spotify', youtube: 'youtube', file: 'fileAudio', url: 'link', applemusic: 'music' };
  /** Платформы автоподмены недоступных треков. */
  const AUTO = ['soundcloud', 'spotify', 'youtube'];
  /** «с SoundCloud», «со Spotify», «из файла». */
  const from = (s) => FROM[s] || `с ${NAMES[s] || s}`;
  const iconOf = (s) => ICONS[s] || 'music';

  V.ext = async function ext(method, ...args) {
    if (!window.yrm || typeof window.yrm.ext !== 'function') {
      const e = new Error('другие платформы недоступны в этой версии приложения');
      e.code = 'no-ext';
      throw e;
    }
    const r = await window.yrm.ext(method, ...args);
    if (r && r.ok) return r.data;
    const e = (r && r.error) || {};
    const err = new Error(e.message || 'ошибка внешнего источника');
    err.code = e.code || '';
    err.status = e.status || 0;
    throw err;
  };

  const cfg = () => settings.get('replace') || {};
  /** Гостевой режим (guest.js): без аккаунта звук всех треков Яндекса берётся с другой площадки. */
  const guest = () => !!(V.guest && V.guest.active());
  /** Платформа автоподмены или 'off'. В гостевом режиме выключить её нельзя — по умолчанию SoundCloud. */
  const source = () => {
    const c = cfg();
    if (AUTO.includes(c.source) && (c.auto !== false || guest())) return c.source;
    return guest() ? 'soundcloud' : 'off';
  };
  /** Включена ли автоподмена недоступных треков. */
  const enabled = () => source() !== 'off';
  const hasExt = () => !!(window.yrm && typeof window.yrm.ext === 'function');
  const isExt = (t) => !!(t && t.external && NAMES[t.external.source]);
  const fmtDur = (ms) => (ms ? ui.fmtMs(ms) : '—');
  const firstArtist = (t) => ((t && t.artists) || []).map((a) => a && a.name).filter(Boolean)[0] || '';
  const wantOf = (t) => ({
    title: `${t.title || ''}${t.version ? ` ${t.version}` : ''}`.trim(),
    artist: ui.artistsText(t),
    artists: ((t && t.artists) || []).map((a) => a && a.name).filter(Boolean),
    duration: t.durationMs || 0,
  });
  const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
  const codecOf = (mime, name) => {
    const s = `${mime || ''} ${name || ''}`.toLowerCase();
    if (/flac/.test(s)) return 'FLAC';
    if (/wav/.test(s)) return 'WAV';
    if (/opus|webm|weba/.test(s)) return 'Opus';
    if (/ogg|oga|vorbis/.test(s)) return 'OGG';
    if (/mp4|m4a|aac/.test(s)) return 'AAC';
    return 'MP3';
  };

  // ---------- Свои файлы: IndexedDB этого устройства ----------

  const files = (() => {
    let dbp = null;
    const open = () => {
      if (!dbp) {
        dbp = new Promise((resolve, reject) => {
          const rq = indexedDB.open('yrm-files', 1);
          rq.onupgradeneeded = () => rq.result.createObjectStore('files');
          rq.onsuccess = () => resolve(rq.result);
          rq.onerror = () => {
            dbp = null;
            reject(rq.error || new Error('хранилище файлов недоступно'));
          };
        });
      }
      return dbp;
    };
    async function tx(mode, fn) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction('files', mode);
        const rq = fn(t.objectStore('files'));
        t.oncomplete = () => resolve(rq ? rq.result : undefined);
        t.onerror = () => reject(t.error || new Error('ошибка хранилища файлов'));
        t.onabort = () => reject(t.error || new Error('не хватило места для файла'));
      });
    }
    return {
      put: (id, blob) => tx('readwrite', (st) => st.put(blob, id)),
      get: (id) => tx('readonly', (st) => st.get(id)),
      del: (id) => tx('readwrite', (st) => st.delete(id)).catch(() => {}),
      clear: () => tx('readwrite', (st) => st.clear()).catch(() => {}),
    };
  })();

  // ---------- Сопоставления ----------

  const all = () => {
    const m = settings.get('replacements');
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  };
  function mapping(t) {
    if (!t || isExt(t)) return null;
    const m = all()[String(t.id)];
    return m && NAMES[m.source] ? m : null;
  }
  /** Ручная подмена действует всегда; автоматическая — пока включена автоподмена и трек недоступен в Яндексе. */
  function activeMapping(t) {
    const m = mapping(t);
    if (!m) return null;
    if (m.auto && (!enabled() || t.available !== false)) return null;
    return m;
  }
  function remember(t, x, { auto = false } = {}) {
    const m = all();
    const key = String(t.id);
    const prev = m[key];
    m[key] = recordOf(t, x, auto);
    settings.set('replacements', m);
    if (prev && prev.source === 'file' && !(x.source === 'file' && String(x.id) === prev.id)) dropFile(prev.id);
    changed(t);
  }
  function recordOf(t, x, auto) {
    return {
      source: x.source,
      id: String(x.id),
      title: String(x.title || ''),
      artist: String(x.artist || ''),
      artists: Array.isArray(x.artists) ? x.artists.slice(0, 6) : undefined,
      duration: Number(x.duration) || 0,
      cover: String(x.cover || ''),
      url: String(x.url || ''),
      previewUrl: String(x.previewUrl || ''),
      preview: !!x.preview,
      albumId: x.albumId ? String(x.albumId) : undefined,
      mime: x.mime ? String(x.mime) : undefined,
      size: Number(x.size) || undefined,
      auto: !!auto,
      at: Date.now(),
      orig: { title: String(t.title || ''), artist: ui.artistsText(t), duration: t.durationMs || 0 },
    };
  }
  /** Файл больше не нужен ни одной подмене — удаляем его с устройства. */
  function dropFile(id) {
    if (!id) return;
    if (!Object.values(all()).some((r) => r && r.source === 'file' && r.id === id)) files.del(id);
  }
  function forget(t) {
    const m = all();
    const prev = m[String(t.id)];
    delete m[String(t.id)];
    settings.set('replacements', m);
    if (prev && prev.source === 'file') dropFile(prev.id);
    changed(t);
  }
  function forgetAll() {
    settings.set('replacements', {});
    files.clear();
    changed(null);
  }
  function changed(t) {
    if (V.lyrics && V.lyrics.forget) V.lyrics.forget(t);
    bus.emit('replace:changed', { trackId: t ? String(t.id) : null });
  }
  const count = () => Object.keys(all()).length;

  function canPlay(t) {
    if (!t) return false;
    if (isExt(t)) return true;
    return !!activeMapping(t) || (enabled() && hasExt()) || (hasExt() && !!V.community && !!V.community.match(t));
  }
  /** Трек Яндекса в гостевом режиме: звук с выбранной площадки (найденное запоминается на устройстве). */
  async function guestFind(track, alive) {
    const src = source();
    let m = V.guest.found(track.id, src);
    if (!m) {
      const x = await V.ext('find', src, wantOf(track));
      if (alive && !alive()) return { stale: true };
      if (!x) {
        const e = new Error(`без аккаунта Яндекса трек ищется на ${NAMES[src]}, но там похожего не нашлось — выберите другую площадку в настройках или «Подменить трек…»`);
        e.code = 'ext-not-found';
        throw e;
      }
      m = V.guest.rememberFound(track.id, recordOf(track, x, true));
    }
    return m;
  }
  async function guestPlay(track, alive) {
    // Сначала пробуем поток самого Яндекса: токен с прошлой сессии мог остаться — тогда
    // трек звучит как есть. Без токена Яндекс не отдаёт звук — ищем на площадках.
    try {
      const info = await V.call('streamUrl', V.lib.keyOf(track), settings.get('quality'));
      if (alive && !alive()) return { stale: true };
      if (info && info.url) {
        return {
          ...info,
          ext: true,
          extSource: 'yandex',
          extVia: 'yandex',
          extIcon: 'yandex',
          extPreview: !!info.preview,
          label: info.preview ? 'Яндекс Музыка · 30 с' : 'Яндекс Музыка',
          title: 'Токен с прошлой сессии ещё действует — трек звучит из Яндекс Музыки',
        };
      }
    } catch (e) {
      /* нет токена — площадки */
    }
    const m = await guestFind(track, alive);
    if (m.stale) return m;
    V.guest.noteSource(m.source);
    try {
      return await playRef(m, track, alive);
    } catch (e) {
      // Найденный трек пропал с площадки — в следующий раз поищем заново.
      V.guest.forgetFound(track.id);
      throw e;
    }
  }
  V.isPlayable = (t) => !!t && ((t.available !== false && !t.error) || canPlay(t));

  // ---------- Потоки HLS → MediaSource ----------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function fetchBuf(url, signal) {
    let last = null;
    for (let a = 0; a < 3; a++) {
      try {
        const r = await fetch(url, { signal, credentials: 'omit' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.arrayBuffer();
      } catch (e) {
        if (signal.aborted) throw e;
        last = e;
        await sleep(400 * (a + 1));
      }
    }
    throw last;
  }
  async function fetchAll(list, signal) {
    const parts = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const k = next++;
        parts[k] = await fetchBuf(list[k], signal);
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
    return parts;
  }
  const mseMime = (m) => (/mp4a|mp4|aac/i.test(m || '') ? 'audio/mp4; codecs="mp4a.40.2"' : 'audio/mpeg');

  function appendBuf(sb, buf) {
    return new Promise((resolve, reject) => {
      const done = () => {
        sb.removeEventListener('updateend', done);
        sb.removeEventListener('error', fail);
      };
      const ok = () => {
        done();
        resolve();
      };
      const fail = () => {
        done();
        reject(new Error('MediaSource: не удалось добавить фрагмент'));
      };
      sb.addEventListener('updateend', ok);
      sb.addEventListener('error', fail);
      try {
        sb.appendBuffer(buf);
      } catch (e) {
        sb.removeEventListener('updateend', ok);
        sb.removeEventListener('error', fail);
        reject(e);
      }
    });
  }

  async function pump(ms, mime, list, info, signal, getAudio) {
    let sb;
    try {
      sb = ms.addSourceBuffer(mime);
      if (!info.init) sb.mode = 'sequence';
      if (info.duration) ms.duration = info.duration / 1000;
    } catch (e) {
      console.warn('MediaSource', e);
      try {
        ms.endOfStream('decode');
      } catch {
        /* ignore */
      }
      return;
    }
    const pending = new Map();
    const get = (i) => {
      if (!pending.has(i)) pending.set(i, fetchBuf(list[i], signal));
      return pending.get(i);
    };
    try {
      for (let i = 0; i < list.length; i++) {
        for (let k = i; k < Math.min(list.length, i + 4); k++) get(k).catch(() => {});
        const buf = await get(i);
        pending.delete(i);
        if (signal.aborted || ms.readyState !== 'open') return;
        for (let tries = 0; ; tries++) {
          try {
            await appendBuf(sb, buf);
            break;
          } catch (e) {
            if (!(e && e.name === 'QuotaExceededError') || tries > 60) throw e;
            // Буфер полон (очень длинный трек): освобождаем уже прослушанное.
            const a = getAudio && getAudio();
            const upTo = a ? a.currentTime - 20 : 0;
            if (upTo > 1 && !sb.updating) {
              await new Promise((r) => {
                sb.addEventListener('updateend', r, { once: true });
                sb.remove(0, upTo);
              });
            }
            await sleep(2000);
            if (signal.aborted || ms.readyState !== 'open') return;
          }
        }
      }
      if (ms.readyState === 'open' && !sb.updating) ms.endOfStream();
    } catch (e) {
      if (signal.aborted) return;
      console.warn('HLS', e);
      try {
        if (ms.readyState === 'open') ms.endOfStream('network');
      } catch {
        /* ignore */
      }
    }
  }

  /** Загрузчик потоков для одного элемента audio: старый поток останавливается при открытии нового. */
  function createLoader(getAudio) {
    let ctrl = null;
    let urls = [];
    const release = () => {
      if (ctrl) ctrl.abort();
      ctrl = null;
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls = [];
    };
    async function open(info) {
      release();
      if (!info || info.kind !== 'hls') return info && info.url;
      ctrl = new AbortController();
      const signal = ctrl.signal;
      const list = [info.init, ...(info.segments || [])].filter(Boolean);
      const mime = mseMime(info.mime);
      const long = (info.duration || 0) > 9 * 60 * 1000;
      if (!long && window.MediaSource && MediaSource.isTypeSupported(mime)) {
        const ms = new MediaSource();
        const url = URL.createObjectURL(ms);
        urls.push(url);
        ms.addEventListener('sourceopen', () => pump(ms, mime, list, info, signal, getAudio), { once: true });
        return url;
      }
      const parts = await fetchAll(list, signal);
      const url = URL.createObjectURL(new Blob(parts, { type: /mpeg/.test(mime) ? 'audio/mpeg' : 'audio/mp4' }));
      urls.push(url);
      return url;
    }
    return { open, release };
  }
  const playerLoader = createLoader(() => V.player && (V.player._el || V.player.audio));
  // Свой файл в плеере: ссылка blob: на запись в IndexedDB.
  let fileUrl = '';
  const releaseFile = () => {
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    fileUrl = '';
  };
  const releaseAll = () => {
    playerLoader.release();
    releaseFile();
  };

  // ---------- Плеер ----------

  let previewWarned = false;
  function streamInfo(m, info) {
    const src = m.source;
    const via = info.source || src;
    const preview = !!info.preview;
    let label = NAMES[via] || 'Другая платформа';
    if (src === 'spotify' && via === 'soundcloud') label = 'Spotify · звук SC';
    if (preview) label = `${NAMES[via] || label} · 30 с`;
    return {
      codec: codecOf(info.mime, m.url),
      bitrate: null,
      preview: false,
      lossless: false,
      ext: true,
      extSource: src,
      extVia: via,
      extIcon: iconOf(via),
      extPreview: preview,
      label,
      title: preview
        ? `Фрагмент 30 секунд ${from(via)}: полной версии на SoundCloud не нашлось`
        : `Трек подменён: звук ${from(via)}${src !== via ? `, название и обложка — ${from(src)}` : ''}`,
    };
  }

  async function playRef(m, track, alive) {
    const stale = () => !!alive && !alive();
    if (m.source === 'yandex') {
      // Другая версия трека из Яндекс Музыки: обычный поток Яндекса.
      const info = await V.call('streamUrl', m.albumId ? `${m.id}:${m.albumId}` : String(m.id), settings.get('quality'));
      if (stale()) return { stale: true };
      releaseAll();
      return {
        ...info,
        ext: true,
        extSource: 'yandex',
        extVia: 'yandex',
        extIcon: 'yandex',
        extPreview: !!info.preview,
        label: info.preview ? 'Другая версия · 30 с' : 'Другая версия',
        title: `Трек подменён: звучит «${m.title}» — ${m.artist} из Яндекс Музыки`,
      };
    }
    if (m.source === 'file') {
      const blob = await files.get(m.id).catch(() => null);
      if (stale()) return { stale: true };
      if (!blob) {
        const e = new Error('файл подмены не найден на этом устройстве — выберите его заново («⋯» → «Подменить трек…»)');
        e.code = 'file-missing';
        throw e;
      }
      releaseAll();
      fileUrl = URL.createObjectURL(blob);
      return {
        url: fileUrl,
        codec: codecOf(m.mime || blob.type, blob.name),
        bitrate: null,
        preview: false,
        lossless: false,
        ext: true,
        extSource: 'file',
        extVia: 'file',
        extIcon: 'fileAudio',
        label: 'Свой файл',
        title: `Трек подменён: звучит файл «${m.title}»`,
      };
    }
    if (m.source === 'spotify' && V.spotify && V.spotify.full()) {
      // Полный трек: скрытый плеер Spotify с вашим аккаунтом.
      releaseAll();
      return {
        url: V.spotify.srcFor(m.id, m.duration),
        engine: V.spotify.media,
        codec: 'Spotify',
        bitrate: null,
        preview: false,
        lossless: false,
        ext: true,
        extSource: 'spotify',
        extVia: 'spotify',
        extIcon: 'spotify',
        label: 'Spotify',
        title: 'Полный трек из вашего аккаунта Spotify (эквалайзер к нему не применяется)',
      };
    }
    const ref = { source: m.source, id: m.id, title: m.title, artist: m.artist, artists: m.artists, duration: m.duration, previewUrl: m.previewUrl, audioId: m.audioId, url: m.url, mime: m.mime };
    // YouTube просит подтвердить, что вы не бот: звук даёт плеер самого YouTube на скрытой странице.
    const ytWeb = m.source === 'youtube' && V.youtube && V.youtube.available();
    let info = null;
    if (!ytWeb || !V.youtube.useWeb()) {
      try {
        info = await V.ext('stream', ref);
      } catch (e) {
        if (!ytWeb || !V.youtube.isBotError(e)) throw e;
        V.youtube.markWeb();
      }
    }
    if (!info) {
      const ok = await V.youtube.ensure(m.id, () => !stale());
      if (!ok || stale()) return { stale: true };
      releaseAll();
      return V.youtube.streamInfo(m);
    }
    if (stale()) return { stale: true };
    // Spotify: запоминаем найденный на SoundCloud звук, чтобы не искать его каждый раз.
    if (track && m.source === 'spotify' && info.track && info.track.id && m.audioId !== info.track.id) {
      const maps = all();
      const rec = maps[String(track.id)];
      if (rec) {
        rec.audioId = String(info.track.id);
        settings.set('replacements', maps);
      }
    }
    releaseFile();
    const url = await playerLoader.open(info);
    if (stale()) return { stale: true };
    const out = { url, ...streamInfo(m, info) };
    if (out.extPreview && !previewWarned) {
      previewWarned = true;
      ui.toast('Spotify даёт только 30-секундный фрагмент: полной версии этого трека на SoundCloud не нашлось', 'info', 7000);
    }
    return out;
  }

  async function autoPlay(track, alive) {
    const src = source();
    const found = await V.ext('find', src, wantOf(track));
    if (alive && !alive()) return { stale: true };
    if (!found) {
      const e = new Error(`нет в Яндекс Музыке, и на ${NAMES[src]} похожего трека не нашлось`);
      e.code = 'ext-not-found';
      throw e;
    }
    remember(track, found, { auto: true });
    ui.toast(`«${track.title}» нет в Яндекс Музыке — играет версия ${from(src)}`, 'info', 5000);
    return playRef(mapping(track), track, alive);
  }

  /** «Антицензура» (бета): у трека из списка FckCensor вместо зацензуренной версии Яндекса ищем
   *  неподцензурную: сначала площадку из «Других платформ» (или SoundCloud, если автоподмена выключена),
   *  если она недоступна или там пусто — YouTube. */
  function censorSrc() {
    return enabled() ? source() : 'soundcloud';
  }
  async function censorAuto(track, alive) {
    const order = [];
    for (const s of [censorSrc(), 'youtube']) if (!order.includes(s)) order.push(s);
    let lastErr = null;
    for (const src of order) {
      try {
        const found = await V.ext('find', src, wantOf(track));
        if (alive && !alive()) return { stale: true };
        if (!found) continue; // на этой площадке похожего нет — пробуем следующую
        remember(track, found, { auto: true });
        ui.toast(`«${track.title}» зацензурен в Яндекс Музыке — играет версия ${from(src)}`, 'info', 5000);
        return playRef(mapping(track), track, alive);
      } catch (e) {
        lastErr = e;
        if (alive && !alive()) return { stale: true };
      }
    }
    const e = lastErr || new Error('неподцензурная версия не нашлась');
    if (!e.code) e.code = 'ext-not-found';
    if (!e.message) e.message = `на ${NAMES[censorSrc()]} и YouTube неподцензурной версии этого трека нет`;
    throw e;
  }

  /** Поток для плеера: null — играть из Яндекс Музыки как обычно. */
  async function streamFor(track, alive) {
    // Треки Apple Music (services.js): их поток защищён — играем тот же трек из Яндекса / SoundCloud / YouTube.
    if (isExt(track) && track.external.source === 'applemusic' && V.services) {
      const ref = await V.services.resolveApple(track.external);
      if (alive && !alive()) return { stale: true };
      const info = await playRef(ref, track, alive);
      if (info && !info.stale) info.label = `Apple Music → ${NAMES[ref.source] || ref.source}`;
      return info;
    }
    if (isExt(track)) return playRef(track.external, null, alive);
    const m = activeMapping(track);
    if (m) return playRef(m, track, alive);
    // Подмены сообщества (community.js): общий список из GitHub. Своя подмена важнее.
    const rule = V.community && hasExt() && !(m && !m.auto) ? V.community.match(track) : null;
    if (rule) {
      try {
        const ref = await V.community.resolve(rule, track);
        if (alive && !alive()) return { stale: true };
        const info = await playRef(ref, track, alive);
        if (info && !info.stale) {
          info.label = `Сообщество · ${info.label || NAMES[ref.source]}`;
          info.title = `Подмена сообщества: звучит «${ref.title}» — ${ref.artist || ''} ${from(ref.source)}`.trim();
        }
        return info;
      } catch (e) {
        console.warn('community replacement', e);
        if (alive && !alive()) return { stale: true };
      }
    }
    if (guest() && hasExt() && track) return guestPlay(track, alive);
    if (enabled() && hasExt() && track && track.available === false) return autoPlay(track, alive);
    if (V.censor && V.censor.on() && hasExt() && V.censor.has(track)) return censorAuto(track, alive);
    releaseAll();
    return null;
  }

  // ---------- Скачивание ----------

  const refOf = (m) => ({ source: m.source, id: m.id, title: m.title, artist: m.artist, artists: m.artists, duration: m.duration, previewUrl: m.previewUrl, audioId: m.audioId, url: m.url, mime: m.mime });
  const dlError = (message, code) => Object.assign(new Error(message), { code });

  /**
   * Что скачивать (downloads.js): null — обычный поток Яндекс Музыки; иначе — звук, который играет
   * вместо трека: подмена, трек другой платформы или находка автоподмены.
   */
  async function downloadRef(t) {
    if (!t) return null;
    if (isExt(t)) return refOf(t.external);
    const m = activeMapping(t);
    if (m) {
      if (m.source === 'yandex') return { source: 'yandex', key: m.albumId ? `${m.id}:${m.albumId}` : String(m.id) };
      if (m.source === 'file') throw dlError('вместо трека играет ваш файл — он уже есть на этом устройстве', 'dl-own-file');
      return refOf(m);
    }
    if (guest() && hasExt()) return refOf(await guestFind(t));
    if (t.available === false) {
      if (!enabled() || !hasExt()) throw dlError('трека нет в Яндекс Музыке — подмените его («⋯» → «Подменить трек…»), и его можно будет скачать', 'dl-unavailable');
      const found = await V.ext('find', source(), wantOf(t));
      if (!found) throw dlError(`нет в Яндекс Музыке, и на ${NAMES[source()]} похожего трека не нашлось`, 'ext-not-found');
      return refOf(found);
    }
    if (V.censor && V.censor.on() && V.censor.has(t)) {
      for (const src of [censorSrc(), 'youtube']) {
        try {
          const found = await V.ext('find', src, wantOf(t));
          if (found) return refOf(found);
        } catch (e) {
          if (e && e.code === 'ext-not-found') continue;
          throw e;
        }
      }
      throw dlError('неподцензурной версии этого трека не нашлось ни на одной площадке', 'ext-not-found');
    }
    return null;
  }

  /** Яндекс не отдал поток: если трек там недоступен — ищем замену. */
  async function afterError(track, err, alive) {
    if (!track || isExt(track)) return null;
    const m = mapping(track);
    if (m && (!m.auto || enabled())) return playRef(m, track, alive);
    if (!enabled() || !hasExt()) return null;
    const st = err && err.status;
    if (!(err && err.code === 'no-streams') && ![403, 404, 410, 451].includes(st)) return null;
    return autoPlay(track, alive);
  }

  // ---------- Треки других платформ в списках ----------

  function asTrack(x) {
    const names = Array.isArray(x.artists) && x.artists.length ? x.artists : String(x.artist || '').split(/\s*,\s*/).filter(Boolean);
    return {
      id: `ext-${x.source}-${x.id}`,
      title: x.title || 'Без названия',
      artists: names.map((name) => ({ name })),
      durationMs: Number(x.duration) || 0,
      coverUri: x.cover || '',
      available: true,
      albums: [],
      external: { ...x },
    };
  }

  function badge(t) {
    if (isExt(t)) {
      const s = t.external.source;
      return h('span', { class: 'badge-rep ext', title: `Трек ${from(s)}${t.external.preview ? ' — там доступен только фрагмент' : ''}` }, ui.icon(iconOf(s), 12), NAMES[s], t.external.preview ? ' · 30 с' : '');
    }
    const m = mapping(t);
    if (m && (!m.auto || enabled())) {
      const what = m.source === 'file' ? `свой файл «${m.title}»` : `«${m.title}» — ${m.artist} (${NAMES[m.source]})`;
      return h('span', { class: 'badge-rep', title: `Подменён: ${what}${m.auto ? ', найден автоматически' : ''}` }, ui.icon(iconOf(m.source), 12), m.source === 'yandex' ? 'другая версия' : NAMES[m.source]);
    }
    if (t.available === false && enabled() && !guest()) {
      return h('span', { class: 'badge-rep na', title: `Нет в Яндекс Музыке — при запуске ReMusic найдёт его на ${NAMES[source()]}` }, 'нет в Яндексе');
    }
    return null;
  }

  function repaintRow(row) {
    const id = row.dataset.trackId;
    if (!id || id.startsWith('ext-')) return;
    const t = { id, available: row.dataset.na === '1' ? false : undefined };
    const title = row.querySelector('.tr-title');
    if (!title) return;
    title.querySelectorAll('.badge-rep, .badge-na').forEach((n) => n.remove());
    const b = badge(t);
    if (b) title.append(b);
    else if (t.available === false && !guest()) title.append(h('span', { class: 'badge-na' }, 'недоступен'));
    row.classList.toggle('unavailable', t.available === false && !canPlay(t));
  }
  function repaint(trackId) {
    const sel = trackId ? `.track-row[data-track-id="${CSS.escape(String(trackId))}"]` : '.track-row';
    document.querySelectorAll(sel).forEach(repaintRow);
  }
  bus.on('replace:changed', (d) => repaint(d && d.trackId));
  bus.on('settings', (d) => {
    if (d && d.key === 'replace') repaint(null);
  });

  // ---------- Меню ----------

  /** Пункты подмены для меню трека (в списках, в плеере, в полноэкранном режиме). */
  function menuItems(t) {
    if (!t || isExt(t)) return [];
    const m = mapping(t);
    return [
      { separator: true },
      V.together && V.together.isGuest() ? { label: 'Предложить в комнату', icon: 'users', onClick: () => V.together.ask(t) } : null,
      V.versions ? { label: 'Все версии…', icon: 'layers', onClick: () => V.versions.open(t) } : null,
      { label: m ? 'Подменить на другой…' : 'Подменить трек…', icon: 'swap', onClick: () => openPicker(t) },
      m ? { label: 'Вернуть оригинал', icon: 'rotateCcw', onClick: () => restore(t) } : null,
      m && m.source !== 'file' && V.community ? { label: 'Предложить подмену для всех (GitHub)', icon: 'users', onClick: () => V.community.suggest(t, m) } : null,
    ];
  }

  function restore(t) {
    forget(t);
    ui.toast(t.available === false ? 'Подмена убрана' : `«${t.title}» снова звучит из Яндекс Музыки`);
    if (V.player.isCurrent(t)) V.player.reloadStream();
  }

  function extMenu(anchor, t) {
    const x = t.external;
    const web = x.url && /^https?:\/\//i.test(x.url) && x.source !== 'url';
    const liked = guest() && V.lib.isLiked(t);
    ui.menu(anchor, [
      { label: 'Играть следующим', icon: 'playNext', onClick: () => V.player.playNext(t) },
      { label: 'Добавить в очередь', icon: 'queueAdd', onClick: () => V.player.addToQueue(t) },
      { separator: true },
      guest() ? { label: liked ? 'Убрать из «Мне нравится»' : 'Мне нравится', icon: liked ? 'heartFilled' : 'heart', onClick: () => V.lib.toggleLike(t) } : null,
      V.downloads ? V.downloads.menuItem(t) : null,
      V.karaoke ? V.karaoke.menuItem(t) : null,
      V.offline ? V.offline.menuItem(t) : null,
      V.sound ? V.sound.trackVolumeItem(t) : null,
      { separator: true },
      web ? { label: `Открыть на ${NAMES[x.source]}`, icon: 'external', onClick: () => window.yrm.openExternal(x.url) } : null,
      x.url ? { label: 'Скопировать ссылку', icon: 'copy', onClick: () => V.C.copyLink(x.url) } : null,
    ]);
  }

  // ---------- Окно «Подменить трек…» ----------

  const TABS = [
    { id: 'yandex', label: 'Яндекс Музыка', icon: 'yandex' },
    { id: 'soundcloud', label: 'SoundCloud', icon: 'soundcloud' },
    { id: 'spotify', label: 'Spotify', icon: 'spotify' },
    { id: 'youtube', label: 'YouTube', icon: 'youtube' },
    { id: 'file', label: 'Файл', icon: 'fileAudio' },
    { id: 'link', label: 'Ссылка', icon: 'link' },
  ];
  const SEARCH_TABS = ['yandex', 'soundcloud', 'spotify', 'youtube'];
  const AUDIO_EXT = /\.(?:mp3|m4a|mp4|aac|flac|ogg|oga|opus|wav|webm|weba)$/i;
  const NOTES = {
    yandex: 'Другая версия этого трека из Яндекс Музыки: например, оригинал вместо цензурной версии, ремастер или запись из другого альбома.',
    soundcloud: 'Звук берётся с SoundCloud. Треки с пометкой «30 с» там доступны только фрагментом.',
    youtube: 'Звук берётся из ролика YouTube. Иногда YouTube просит подтвердить, что вы не робот, — тогда выберите другой ролик или попробуйте позже.',
    file: 'Файл сохраняется внутри ReMusic на этом устройстве и играет без интернета. Подходят MP3, M4A, AAC, FLAC, OGG, OPUS и WAV.',
    link: 'Подходят ссылки на трек в Яндекс Музыке, SoundCloud, Spotify, YouTube или прямая ссылка на аудиофайл (MP3, M4A, OGG, FLAC…).',
  };

  function yaItem(t) {
    const al = (t.albums && t.albums[0]) || null;
    return {
      source: 'yandex',
      id: String(t.id),
      albumId: al ? String(al.id) : '',
      title: ui.fullTitle(t),
      artist: ui.artistsText(t),
      artists: (t.artists || []).map((a) => a && a.name).filter(Boolean),
      duration: t.durationMs || 0,
      cover: ui.trackCover(t) || '',
      album: al ? `${al.title || ''}${al.year ? ` · ${al.year}` : ''}` : '',
      url: al ? `https://music.yandex.ru/album/${al.id}/track/${t.id}` : `https://music.yandex.ru/track/${t.id}`,
      na: t.available === false,
    };
  }

  /** Другие версии трека в Яндекс Музыке (без самого трека и недоступных). */
  async function yandexSuggest(q, selfId) {
    const r = await V.call('search', q, 'track', 0);
    const list = ((r && r.tracks && r.tracks.results) || []).filter((x) => x && x.id && String(x.id) !== String(selfId));
    return { results: list.map(yaItem).filter((x) => !x.na) };
  }

  /** Трек по ссылке: Яндекс Музыка — здесь, остальные платформы и файлы — через sources.js. */
  async function resolveLink(s) {
    const ym = String(s).match(/music\.yandex\.[a-z]+\/(?:album\/\d+\/)?track\/(\d+)/i);
    if (ym) {
      const list = await V.call('tracks', [ym[1]]);
      const items = (Array.isArray(list) ? list : []).filter((x) => x && x.id).map(yaItem);
      if (!items.length) throw new Error('трек Яндекс Музыки по этой ссылке не найден');
      return items;
    }
    return V.ext('resolve', s);
  }

  /** Длительность аудиофайла, мс: 0 — не удалось узнать, -1 — файл не воспроизводится. */
  function probeDuration(blob) {
    return new Promise((resolve) => {
      const a = new Audio();
      const url = URL.createObjectURL(blob);
      let done = false;
      let timer = 0;
      const end = (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        a.removeAttribute('src');
        a.load();
        URL.revokeObjectURL(url);
        resolve(v);
      };
      timer = setTimeout(() => end(0), 8000);
      a.preload = 'metadata';
      a.addEventListener('loadedmetadata', () => end(Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : 0));
      a.addEventListener('error', () => end(-1));
      a.src = url;
    });
  }

  function openPicker(t, opts = {}) {
    const want = wantOf(t);
    const cur = mapping(t);
    const tabOf = (s) => (s === 'url' ? 'link' : s);
    let tab = TABS.some((x) => x.id === opts.source)
      ? opts.source
      : cur && !cur.auto ? tabOf(cur.source) : enabled() ? source() : 'soundcloud';
    const previewAudio = new Audio();
    previewAudio.preload = 'none';
    const loader = createLoader(() => previewAudio);
    let previewBlob = '';
    let previewId = null;
    let previewBusy = false;
    let selected = null;
    let reqSeq = 0;
    let closed = false;
    let listenBtn = null;
    let fileItem = null;
    let linkResults = null;
    const keyOf = (x) => `${x.source}:${x.id || 'new'}`;
    const releaseBlob = () => {
      if (previewBlob) URL.revokeObjectURL(previewBlob);
      previewBlob = '';
    };

    // Поиск (Яндекс Музыка, SoundCloud, Spotify, YouTube).
    const input = h('input', { class: 'input rp-q', type: 'search', placeholder: 'Исполнитель и название', 'aria-label': 'Что искать', maxlength: '200', spellcheck: 'false' });
    input.value = `${firstArtist(t)} ${t.title || ''}`.trim();
    const form = h('form', { class: 'rp-search', onsubmit: (e) => {
      e.preventDefault();
      run();
    } }, ui.icon('search', 18), input, h('button', { type: 'submit', class: 'btn btn-primary rp-go' }, 'Найти'));

    // Ссылка.
    const linkInput = h('input', { class: 'input rp-q', type: 'url', placeholder: 'Ссылка на трек или аудиофайл', 'aria-label': 'Ссылка на трек', maxlength: '2000', spellcheck: 'false' });
    linkInput.addEventListener('paste', () => setTimeout(runLink, 0));
    const linkForm = h('form', { class: 'rp-search', onsubmit: (e) => {
      e.preventDefault();
      runLink();
    } }, ui.icon('link', 18), linkInput, h('button', { type: 'submit', class: 'btn btn-primary rp-go' }, 'Открыть'));

    // Свой файл.
    const fileInput = h('input', { type: 'file', class: 'rp-file-input', accept: 'audio/*,.mp3,.m4a,.aac,.flac,.ogg,.oga,.opus,.wav,.webm,.weba', tabindex: '-1', 'aria-hidden': 'true' });
    fileInput.addEventListener('change', () => {
      const f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (f) pickFile(f);
    });
    const dropText = h('span', { class: 'rp-drop-t' }, V.isAndroid ? 'MP3, M4A, FLAC, OGG, OPUS или WAV' : 'или перетащите его сюда · MP3, M4A, FLAC, OGG, OPUS, WAV');
    const drop = h('div', {
      class: 'rp-drop',
      role: 'button',
      tabindex: '0',
      onclick: () => fileInput.click(),
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput.click();
        }
      },
    }, ui.icon('upload', 30), h('b', null, 'Выбрать аудиофайл'), dropText);
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) pickFile(f);
    });
    const fileBox = h('div', { class: 'rp-file' }, drop, fileInput);

    const list = h('div', { class: 'rp-list', role: 'listbox', 'aria-label': 'Найденные треки' });
    const emptyDetail = (icon = 'music', text = 'Выберите трек слева') => h('div', { class: 'rp-d-empty' }, ui.icon(icon, 28), h('span', null, text));
    const detail = h('div', { class: 'rp-detail' }, emptyDetail());
    const note = h('div', { class: 'rp-note' });
    const center = h('div', { class: 'rp-center' });

    const provBtns = TABS.map((x) => h('button', {
      type: 'button',
      class: 'rp-prov',
      role: 'tab',
      dataset: { src: x.id },
      onclick: () => setTab(x.id),
    }, h('span', { class: `rp-prov-ico ${x.id}` }, ui.icon(x.icon, 20)), h('span', null, x.label)));

    function noteFor(id) {
      if (id !== 'spotify') return [NOTES[id]];
      if (V.spotify && V.spotify.full()) return ['Полные треки Spotify играют через ваш аккаунт. Если Spotify даст только фрагмент, звук возьмётся с SoundCloud.'];
      const login = V.spotify && V.spotify.available() && !V.spotify.state.loggedIn
        ? [' ', ui.linkBtn('Войти в Spotify', () => {
          modal.close();
          V.go('/settings?section=sources');
        }, 'rp-sp-login')]
        : [];
      return ['Без входа в аккаунт Spotify полные треки недоступны (защита DRM): из Spotify возьмутся название, обложка и длительность, а звук ReMusic найдёт на SoundCloud. Если там трека нет — сыграет 30-секундный фрагмент.', ...login];
    }

    function setTab(id) {
      if (tab === id && center.childElementCount) return;
      tab = id;
      provBtns.forEach((b) => {
        const on = b.dataset.src === id;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      stopPreview();
      selected = null;
      reqSeq += 1;
      note.replaceChildren(...noteFor(id));
      if (SEARCH_TABS.includes(id)) {
        detail.replaceChildren(emptyDetail());
        center.replaceChildren(form, list, note);
        run();
      } else if (id === 'link') {
        detail.replaceChildren(emptyDetail('link', 'Вставьте ссылку на трек'));
        center.replaceChildren(linkForm, list, note);
        if (linkResults) render({ results: linkResults });
        else list.replaceChildren(ui.emptyState('link', 'Вставьте ссылку', 'Яндекс Музыка, SoundCloud, Spotify, YouTube или аудиофайл'));
        setTimeout(() => !closed && linkInput.focus(), 40);
      } else {
        center.replaceChildren(fileBox, note);
        if (fileItem) select(fileItem);
        else detail.replaceChildren(emptyDetail('fileAudio', 'Выберите файл'));
      }
    }

    const deltaText = (x) => {
      if (!want.duration || !x.duration) return '';
      const d = Math.round((x.duration - want.duration) / 1000);
      return Math.abs(d) <= 1 ? 'та же длина' : d > 0 ? `+${d} с` : `${d} с`;
    };
    function item(x) {
      const dl = deltaText(x);
      const near = want.duration && x.duration && Math.abs(x.duration - want.duration) <= 3000;
      const isCur = cur && cur.source === x.source && cur.id === String(x.id);
      return h('button', {
        type: 'button',
        class: 'rp-item' + (isCur ? ' current' : ''),
        role: 'option',
        dataset: { key: keyOf(x), id: String(x.id || ''), src: x.source },
        onclick: () => select(x, true),
        ondblclick: () => choose(x),
      },
      ui.coverImg(x.cover, 100, { cls: 'rp-cv', iconName: x.source === 'url' ? 'link' : 'music' }),
      h('span', { class: 'rp-main' },
        h('span', { class: 'rp-title' }, x.title, isCur ? h('span', { class: 'rp-tag ok' }, 'сейчас') : null),
        h('span', { class: 'rp-artist' }, x.artist || '—', x.album ? h('span', { class: 'rp-album' }, ` · ${x.album}`) : null)),
      h('span', { class: 'rp-meta' },
        tab === 'link' ? h('span', { class: 'rp-tag' }, ui.icon(iconOf(x.source), 12), NAMES[x.source]) : null,
        x.drm ? h('span', { class: 'rp-tag warn', title: 'Трек защищён (DRM): SoundCloud отдаёт его только своему плееру — поищите на YouTube или Spotify' }, 'защищён')
          : x.blocked && x.source === 'soundcloud' ? h('span', { class: 'rp-tag warn', title: 'SoundCloud не даёт слушать этот трек в вашей стране — поможет VPN' }, 'нет в вашей стране') : null,
        x.preview && !x.blocked ? h('span', { class: 'rp-tag warn', title: 'На SoundCloud доступен только фрагмент' }, '30 с') : null,
        dl ? h('span', { class: 'rp-tag' + (near ? ' ok' : '') }, dl) : null,
        h('span', { class: 'rp-dur' }, fmtDur(x.duration))));
    }
    /** «Показать ещё»: следующая страница результатов поиска (SoundCloud, Spotify). */
    function moreButton(src, q, page, shown) {
      const btn = h('button', { type: 'button', class: 'btn btn-ghost rp-more' }, 'Показать ещё');
      btn.addEventListener('click', async () => {
        const seq = reqSeq;
        btn.disabled = true;
        btn.textContent = 'Ищем ещё…';
        try {
          const r = await V.ext('suggest', src, q, want, { page });
          if (seq !== reqSeq || closed || tab !== src) return;
          const fresh = ((r && r.results) || []).filter((x) => !shown.has(keyOf(x)));
          fresh.forEach((x) => shown.add(keyOf(x)));
          const next = r && r.more && fresh.length ? [moreButton(src, q, page + 1, shown)] : [];
          if (!fresh.length && !next.length) btn.replaceWith(h('div', { class: 'rp-end' }, 'Больше ничего не нашлось'));
          else btn.replaceWith(...fresh.map(item), ...next);
        } catch (e) {
          if (seq !== reqSeq || closed) return;
          btn.disabled = false;
          btn.textContent = 'Не удалось загрузить — ещё раз';
        }
      });
      return btn;
    }
    function render(r, more = null) {
      const rows = [];
      const same = (r && r.sameLength) || [];
      const results = (r && r.results) || [];
      if (same.length) {
        rows.push(h('div', { class: 'rp-group' }, ui.icon('clock', 14), h('span', null, 'Та же длительность, другое название — возможно, это оригинал')));
        same.forEach((x) => rows.push(item(x)));
        if (results.length) rows.push(h('div', { class: 'rp-group' }, ui.icon('search', 14), h('span', null, 'Результаты поиска')));
      }
      results.forEach((x) => rows.push(item(x)));
      if (!rows.length) rows.push(ui.emptyState('search', 'Ничего не нашлось', 'Попробуйте другой запрос — например, только название'));
      else if (more && r && r.more) rows.push(moreButton(more.src, more.q, 1, new Set(same.concat(results).map(keyOf))));
      list.replaceChildren(...rows);
      list.scrollTop = 0;
      const first = same[0] || results[0];
      if (first) select(first);
      else detail.replaceChildren(emptyDetail('search', 'Нет результатов'));
    }
    async function run() {
      const q = input.value.trim();
      const seq = ++reqSeq;
      const src = tab;
      if (!q) {
        list.replaceChildren(ui.emptyState('search', 'Введите запрос', 'Исполнитель и название трека'));
        return;
      }
      list.replaceChildren(ui.spinner(src === 'yandex' ? 'Ищем в Яндекс Музыке…' : `Ищем на ${NAMES[src]}…`));
      try {
        const r = src === 'yandex' ? await yandexSuggest(q, t.id) : await V.ext('suggest', src, q, want);
        if (seq !== reqSeq || closed || tab !== src) return;
        render(r, src === 'yandex' ? null : { src, q });
      } catch (e) {
        if (seq !== reqSeq || closed || tab !== src) return;
        list.replaceChildren(ui.emptyState('info', 'Не удалось выполнить поиск', e.message));
      }
    }
    async function runLink() {
      const s = linkInput.value.trim();
      const seq = ++reqSeq;
      if (!s) {
        list.replaceChildren(ui.emptyState('link', 'Вставьте ссылку', 'Яндекс Музыка, SoundCloud, Spotify, YouTube или аудиофайл'));
        return;
      }
      list.replaceChildren(ui.spinner('Открываем ссылку…'));
      try {
        const items = await resolveLink(s);
        if (seq !== reqSeq || closed || tab !== 'link') return;
        linkResults = items;
        render({ results: items });
      } catch (e) {
        if (seq !== reqSeq || closed || tab !== 'link') return;
        linkResults = null;
        list.replaceChildren(ui.emptyState('info', 'Не удалось открыть ссылку', e.message));
        detail.replaceChildren(emptyDetail('link', 'Вставьте ссылку на трек'));
      }
    }
    async function pickFile(f) {
      if (!/^audio\//.test(f.type || '') && !AUDIO_EXT.test(f.name || '')) {
        ui.toast('Это не аудиофайл', 'error');
        return;
      }
      if (f.size > 500 * 1024 * 1024) {
        ui.toast('Файл слишком большой — больше 500 МБ', 'error');
        return;
      }
      drop.classList.add('busy');
      const dur = await probeDuration(f);
      drop.classList.remove('busy');
      if (closed) return;
      if (dur < 0) {
        ui.toast('Этот файл не воспроизводится: формат не поддерживается', 'error', 6000);
        return;
      }
      const base = String(f.name || 'Трек').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_+/g, ' ').trim();
      const parts = base.split(/\s+[-–—]\s+/);
      fileItem = {
        source: 'file',
        id: '',
        file: f,
        title: parts.length >= 2 ? parts.slice(1).join(' - ') : base || t.title || 'Свой файл',
        artist: parts.length >= 2 ? parts[0] : ui.artistsText(t),
        duration: dur,
        mime: f.type || '',
        size: f.size || 0,
        name: f.name || '',
      };
      dropText.textContent = `${f.name} · ${fmtSize(f.size || 0)}`;
      drop.classList.add('picked');
      if (tab === 'file') select(fileItem, true);
    }

    const fact = (k, v) => h('div', { class: 'rp-fact' }, h('span', null, k), h('b', null, v));
    function paintListen() {
      if (!listenBtn) return;
      const x = selected;
      const mine = !!x && previewId === keyOf(x);
      const on = mine && !previewAudio.paused;
      listenBtn.replaceChildren(ui.icon(previewBusy && mine ? 'clock' : on ? 'pause' : 'play', 18), h('span', null, on ? 'Пауза' : 'Прослушать'));
      listenBtn.classList.toggle('active', !!on);
    }
    function select(x, byUser = false) {
      selected = x;
      list.querySelectorAll('.rp-item').forEach((b) => {
        const on = b.dataset.key === keyOf(x);
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      const dl = deltaText(x);
      listenBtn = h('button', { type: 'button', class: 'btn rp-listen', onclick: () => togglePreview(x) });
      const isFile = x.source === 'file';
      let head;
      if (isFile) {
        const ti = h('input', { class: 'input rp-d-edit', value: x.title, maxlength: '200', 'aria-label': 'Название', oninput: () => { x.title = ti.value; } });
        const ar = h('input', { class: 'input rp-d-edit', value: x.artist, maxlength: '200', 'aria-label': 'Исполнитель', oninput: () => { x.artist = ar.value; } });
        head = [
          h('div', { class: 'cover rp-big rp-file-cv' }, ui.icon('fileAudio', 54)),
          h('label', { class: 'rp-d-label' }, h('span', null, 'Название'), ti),
          h('label', { class: 'rp-d-label' }, h('span', null, 'Исполнитель'), ar),
        ];
      } else {
        head = [
          ui.coverImg(x.cover, 300, { cls: 'rp-big', eager: true, iconName: x.source === 'url' ? 'link' : 'music' }),
          h('div', { class: 'rp-d-title' }, x.title),
          h('div', { class: 'rp-d-artist' }, x.artist || '—'),
        ];
      }
      const web = x.url && /^https?:\/\//i.test(x.url) && !['url', 'file'].includes(x.source);
      detail.replaceChildren(
        ...head,
        h('div', { class: 'rp-d-facts' },
          fact('Длительность', `${fmtDur(x.duration)}${dl ? ` (${dl})` : ''}`),
          x.album ? fact('Альбом', x.album) : null,
          isFile && x.size ? fact('Файл', `${codecOf(x.mime, x.name)} · ${fmtSize(x.size)}`) : null,
          tab === 'link' ? fact('Откуда', NAMES[x.source]) : null,
          x.match ? fact('Совпадение', `${Math.max(0, Math.round(x.match.score * 100))}%`) : null,
          x.plays ? fact('Прослушиваний', ui.fmtNumber(x.plays)) : null,
          x.preview ? fact('Доступно', 'фрагмент 30 с') : null),
        h('div', { class: 'rp-d-actions' }, listenBtn, ui.button('Выбрать', 'check', () => choose(x), 'primary')),
        web ? ui.linkBtn(x.source === 'yandex' ? 'Открыть в Яндекс Музыке' : `Открыть на ${NAMES[x.source]}`, () => window.yrm.openExternal(x.url), 'rp-open') : null);
      paintListen();
      // На телефоне карточка трека — под списком: показываем её после выбора.
      if (byUser && window.matchMedia('(max-width: 899px)').matches) detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    function stopPreview() {
      previewId = null;
      previewBusy = false;
      previewAudio.pause();
      previewAudio.removeAttribute('src');
      loader.release();
      releaseBlob();
    }
    async function togglePreview(x) {
      const id = keyOf(x);
      if (previewId === id && previewAudio.getAttribute('src')) {
        if (previewAudio.paused) previewAudio.play().catch(() => {});
        else previewAudio.pause();
        return;
      }
      previewId = id;
      previewBusy = true;
      paintListen();
      if (V.player && !V.player.paused) V.player.pause();
      try {
        let url;
        if (x.source === 'file') {
          loader.release();
          releaseBlob();
          previewBlob = URL.createObjectURL(x.file);
          url = previewBlob;
        } else if (x.source === 'yandex') {
          const info = await V.call('streamUrl', x.albumId ? `${x.id}:${x.albumId}` : x.id, 'high');
          loader.release();
          releaseBlob();
          url = info.url;
        } else {
          const info = await V.ext('stream', { source: x.source, id: x.id, title: x.title, artist: x.artist, artists: x.artists, duration: x.duration, previewUrl: x.previewUrl, url: x.url, mime: x.mime });
          if (closed || previewId !== id) return;
          releaseBlob();
          url = await loader.open(info);
        }
        if (closed || previewId !== id) return;
        previewAudio.volume = Math.max(0.05, Math.min(1, Number(V.player && V.player.volume) || 0.8));
        previewAudio.src = url;
        await previewAudio.play();
      } catch (e) {
        if (!closed && previewId === id) {
          previewId = null;
          ui.toast(`Не удалось включить: ${e.message}`, 'error');
        }
      } finally {
        if (previewId === id) previewBusy = false;
        paintListen();
      }
    }
    previewAudio.addEventListener('play', paintListen);
    previewAudio.addEventListener('pause', paintListen);
    previewAudio.addEventListener('ended', paintListen);

    async function choose(x) {
      let pick = x;
      if (x.source === 'file') {
        if (!x.file) return;
        const id = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        try {
          await files.put(id, x.file);
        } catch (e) {
          ui.toast(`Не удалось сохранить файл: ${(e && e.message) || e}`, 'error', 7000);
          return;
        }
        pick = { ...x, id, file: undefined, title: String(x.title || '').trim() || 'Свой файл', artist: String(x.artist || '').trim() };
      }
      if (closed) return;
      remember(t, pick, { auto: false });
      const same = String(pick.title || '').trim().toLowerCase() === String(t.title || '').trim().toLowerCase();
      ui.toast(pick.source === 'file'
        ? `Готово: «${t.title}» будет звучать из вашего файла`
        : same ? `Готово: «${t.title}» будет звучать в версии ${from(pick.source)}` : `Готово: вместо «${t.title}» зазвучит «${pick.title}» ${from(pick.source)}`);
      modal.close();
      if (V.player.isCurrent(t)) V.player.reloadStream();
    }

    const curText = cur
      ? cur.source === 'file' ? `Сейчас: свой файл «${cur.title}»` : `Сейчас: «${cur.title}» · ${NAMES[cur.source]}`
      : '';
    const orig = h('div', { class: 'rp-orig' },
      ui.coverImg(ui.trackCover(t), 100, { cls: 'rp-orig-cv' }),
      h('div', { class: 'rp-orig-text' },
        h('div', { class: 'rp-orig-k' }, 'В Яндекс Музыке'),
        h('div', { class: 'rp-orig-t' }, `${ui.fullTitle(t)} — ${ui.artistsText(t)}`),
        h('div', { class: 'rp-orig-d' }, `${fmtDur(t.durationMs)}${t.available === false ? ' · недоступен' : ''}`)),
      cur ? h('div', { class: 'rp-cur', title: `${cur.title} — ${cur.artist}` }, ui.icon(iconOf(cur.source), 14), h('span', null, curText)) : null);
    const body = h('div', { class: 'rp' },
      orig,
      h('div', { class: 'rp-cols' },
        h('nav', { class: 'rp-provs', role: 'tablist', 'aria-label': 'Откуда взять замену' }, provBtns),
        center,
        detail));
    const actions = [];
    if (cur) actions.push({ label: 'Вернуть оригинал', danger: true, onClick: () => restore(t) });
    actions.push({ label: 'Закрыть' });
    const modal = ui.modal({
      title: 'Подмена трека',
      body,
      actions,
      width: 1000,
      cls: 'rp-modal',
      onClose: () => {
        closed = true;
        stopPreview();
      },
    });
    const first = tab;
    tab = '';
    setTab(first);
    return modal;
  }

  // ---------- Исполнитель: «Нет в Яндекс Музыке» ----------

  /** Раздел у исполнителя — только для платформ с осмысленным каталогом исполнителя. */
  const MISSING_FROM = ['soundcloud', 'spotify'];
  const artistCache = new Map();
  async function yandexTracksOf(id) {
    const out = [];
    for (let page = 0; page < 3; page++) {
      const r = await V.call('artistTracks', id, page, 100);
      const items = (r && r.tracks) || [];
      out.push(...items);
      const total = (r && r.pager && r.pager.total) || 0;
      if (!items.length || out.length >= total) break;
    }
    return out;
  }

  function renamedCard(p, ya, src) {
    const x = p.ext;
    const isDone = () => {
      const m = mapping(ya);
      return !!m && m.source === x.source && m.id === String(x.id);
    };
    const btn = h('button', { type: 'button', class: 'btn btn-primary ext-ren-btn' });
    const paint = () => {
      const done = isDone();
      btn.className = 'btn ext-ren-btn' + (done ? '' : ' btn-primary');
      btn.replaceChildren(ui.icon(done ? 'check' : 'swap', 16), h('span', null, done ? 'Подменён' : 'Подменить'));
      btn.title = done ? 'Нажмите, чтобы вернуть оригинал' : `«${ya.title}» будет звучать как «${x.title}»`;
    };
    btn.addEventListener('click', () => {
      if (isDone()) restore(ya);
      else {
        remember(ya, x);
        ui.toast(`Готово: «${ya.title}» будет звучать как «${x.title}»`);
        if (V.player.isCurrent(ya)) V.player.reloadStream();
      }
      paint();
    });
    paint();
    return h('div', { class: 'ext-ren' },
      ui.coverImg(x.cover, 100, { cls: 'ext-ren-cv' }),
      h('div', { class: 'ext-ren-main' },
        h('div', { class: 'ext-ren-t' }, h('span', null, x.title), h('span', { class: 'rp-tag' }, NAMES[src])),
        h('div', { class: 'ext-ren-s' }, `В Яндекс Музыке, похоже, называется «${ya.title}» — та же длительность ${fmtDur(x.duration)}`)),
      btn);
  }

  async function artistSection(a, slot, nav) {
    const src = source();
    if (!MISSING_FROM.includes(src) || cfg().missing === false || !a || !a.name || !hasExt()) return;
    const key = `${src}:${a.id}`;
    let r = artistCache.get(key);
    try {
      if (!r || Date.now() - r.at > 10 * 60 * 1000) {
        const ya = await yandexTracksOf(a.id);
        const res = await V.ext('artistMissing', src, a.name, ya.map((t) => ({ id: t.id, title: t.title, version: t.version || '', duration: t.durationMs || 0 })));
        r = { at: Date.now(), res, ya: new Map(ya.map((t) => [String(t.id), t])) };
        artistCache.set(key, r);
        if (artistCache.size > 30) artistCache.delete(artistCache.keys().next().value);
      }
    } catch (e) {
      console.warn('artistMissing', e && e.message);
      return;
    }
    if ((nav && !nav.alive()) || !slot.isConnected || source() !== src) return;
    const renamed = (r.res.renamed || []).filter((p) => r.ya.has(String(p.yandexId)));
    const missing = (r.res.missing || []).map(asTrack);
    if (!renamed.length && !missing.length) return;
    const parts = [h('p', { class: 'ext-hint' }, ui.icon(iconOf(src), 16), h('span', null, `Нашлось на ${NAMES[src]}: ${missing.length ? 'треки, которых нет у исполнителя в Яндекс Музыке' : ''}${missing.length && renamed.length ? ', и ' : ''}${renamed.length ? 'похоже переименованные' : ''}. Повторы, копии и ремиксы скрыты.`))];
    if (renamed.length) parts.push(h('div', { class: 'ext-renamed' }, renamed.map((p) => renamedCard(p, r.ya.get(String(p.yandexId)), src))));
    if (missing.length) {
      parts.push(V.C.trackList(missing, { context: { type: 'custom', key: `ext:${key}`, title: `${a.name} · ${NAMES[src]}` }, cls: 'ext-list' }));
    }
    slot.replaceChildren(V.C.section('Нет в Яндекс Музыке', h('div', { class: 'ext-section' }, parts)));
  }

  /** Для текстов песен: название и исполнитель того, что на самом деле звучит. */
  function lyricsMeta(t) {
    const pick = (x, fallback) => ({
      title: x.title || (fallback && fallback.title) || '',
      artist: x.artist || (fallback ? ui.artistsText(fallback) : ''),
      artists: x.artists,
      duration: x.duration || (fallback && fallback.durationMs) || 0,
    });
    if (isExt(t)) return pick(t.external, t);
    const m = activeMapping(t);
    if (!m) return null;
    // Свой файл без указанного исполнителя — текст ищем по оригиналу.
    if (m.source === 'file' && !m.artist) return null;
    return pick(m, t);
  }

  V.replace = {
    NAMES,
    FROM,
    AUTO,
    from,
    iconOf,
    source,
    enabled,
    mapping,
    activeMapping,
    remember,
    forget,
    forgetAll,
    count,
    canPlay,
    isExt,
    asTrack,
    badge,
    menuItems,
    restore,
    extMenu,
    openPicker,
    streamFor,
    afterError,
    downloadRef,
    release: releaseAll,
    artistSection,
    lyricsMeta,
    createLoader,
    files,
  };
})();
