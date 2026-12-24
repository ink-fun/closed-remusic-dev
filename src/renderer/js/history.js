'use strict';

/*
 * История прослушиваний ReMusic — только на этом устройстве (IndexedDB «remusic-history»).
 * Каждое прослушивание длиннее секунды (событие player:played из player.js) — одна запись:
 *   { at, st, k, src, cx, st, p, d, f, fx, tr }
 *   at — когда закончилось (мс), st — когда началось, k — ключ трека, src — откуда звучал
 *   (yandex | soundcloud | youtube | spotify | file | link), cx — откуда запущен (wave | radio | playlist | album …),
 *   p — сколько секунд слушали, d — длина трека, f — дослушан до конца, fx — эффекты (минусовка, slowed…),
 *   tr — снимок трека (название, исполнители, альбом с годом и жанром, обложка; у треков других площадок — external).
 * На ней держатся «Итоги года» (wrapped.js) и достижения (achievements.js).
 * Все записи после запуска читаются в память один раз: за год это десятки тысяч маленьких объектов.
 */
(function () {
  const V = window.V;
  const { bus } = V;

  const DB_NAME = 'remusic-history';
  const STORE = 'plays';
  const MIN_SEC = 1;

  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
          reject(new Error('IndexedDB недоступен'));
          return;
        }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains(STORE)) {
            const s = d.createObjectStore(STORE, { keyPath: 'n', autoIncrement: true });
            s.createIndex('at', 'at');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  /** Все записи по порядку (по возрастанию at). */
  let records = [];
  let loaded = false;
  const ready = (async () => {
    try {
      const d = await db();
      records = await new Promise((resolve, reject) => {
        const out = [];
        const req = d.transaction(STORE, 'readonly').objectStore(STORE).index('at').openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) {
            resolve(out);
            return;
          }
          out.push(c.value);
          c.continue();
        };
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.warn('history: load', e);
      records = [];
    }
    loaded = true;
    bus.emit('history:ready', { count: records.length });
    return records;
  })();

  function save(rec) {
    db().then((d) => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).add(rec);
    }).catch((e) => console.warn('history: save', e));
  }

  // ---------- Запись ----------

  const first = (a) => (Array.isArray(a) && a.length ? a[0] : null);
  const clip = (s, n = 200) => String(s || '').slice(0, n);

  function sourceOf(t) {
    const x = t && t.external;
    if (!x) return 'yandex';
    const s = String(x.source || '').toLowerCase();
    return s || 'link';
  }

  function contextOf(ctx, station) {
    if (station) return /onyourwave|^user:/.test(String(station)) ? 'wave' : 'radio';
    return String((ctx && ctx.type) || 'other').slice(0, 20);
  }

  /** Снимок трека: хватает, чтобы показать его в итогах и снова включить. */
  function snapshot(t) {
    const al = first(t.albums);
    const snap = {
      id: String(t.id),
      title: clip(t.title),
      ...(t.version ? { version: clip(t.version, 80) } : {}),
      artists: (t.artists || []).slice(0, 6).map((a) => ({ id: String(a.id || ''), name: clip(a.name, 120) })),
      durationMs: Number(t.durationMs) || 0,
      ...(t.coverUri ? { coverUri: String(t.coverUri) } : {}),
      ...(t.explicit || t.contentWarning === 'explicit' ? { contentWarning: 'explicit' } : {}),
    };
    if (al) {
      snap.albums = [{
        id: String(al.id || ''),
        title: clip(al.title, 160),
        ...(al.year ? { year: Number(al.year) } : {}),
        ...(al.genre ? { genre: String(al.genre) } : {}),
        ...(al.coverUri ? { coverUri: String(al.coverUri) } : {}),
        ...(al.releaseDate ? { releaseDate: String(al.releaseDate).slice(0, 10) } : {}),
      }];
    }
    if (t.external && typeof t.external === 'object') {
      try {
        snap.external = JSON.parse(JSON.stringify(t.external));
      } catch {
        /* ignore */
      }
      snap.available = true;
    }
    return snap;
  }

  function keyOf(t) {
    if (t && t.external && t.external.source) return `ext:${t.external.source}:${t.external.id || t.id}`;
    return V.lib && V.lib.keyOf ? V.lib.keyOf(t) : String(t.id);
  }

  function onPlayed(e) {
    const t = e && e.track;
    if (!t || !(e.played >= MIN_SEC)) return;
    const now = Date.now();
    const fx = {};
    for (const [k, v] of Object.entries(e.fx || {})) if (v) fx[k] = v;
    const rec = {
      at: now,
      st: Math.min(now, Number(e.startedAt) || now - e.played * 1000),
      k: keyOf(t),
      src: sourceOf(t),
      cx: contextOf(e.context, e.station),
      p: Math.round(e.played * 10) / 10,
      d: Math.round((e.length || (t.durationMs || 0) / 1000) * 10) / 10,
      f: !!e.finished,
      ...(Object.keys(fx).length ? { fx } : {}),
      tr: snapshot(t),
    };
    if (!loaded) {
      ready.then(() => add(rec));
      return;
    }
    add(rec);
  }

  function add(rec) {
    records.push(rec);
    save(rec);
    bus.emit('history:add', rec);
  }

  bus.on('player:played', onPlayed);

  // ---------- Чтение ----------

  /** Засчитанное прослушивание: 30 секунд или дослушан (короткие треки). */
  const counts = (r) => r.p >= 30 || r.f;
  const dayKey = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  function range(from, to) {
    return records.filter((r) => r.at >= from && r.at < to);
  }

  function yearRange(year) {
    return range(new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime());
  }

  async function clear() {
    records = [];
    try {
      const d = await db();
      await new Promise((resolve, reject) => {
        const tx = d.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).clear();
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      console.warn('history: clear', e);
    }
    bus.emit('history:cleared');
  }

  V.history = {
    ready,
    all: () => records,
    count: () => records.length,
    since: () => (records.length ? records[0].at : 0),
    range,
    yearRange,
    counts,
    dayKey,
    keyOf,
    snapshot,
    clear,
  };
})();
