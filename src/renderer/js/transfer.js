'use strict';

/*
 * Перенос плейлистов (раздел /import): ссылка на плейлист или альбом Spotify, YouTube / YouTube Music,
 * SoundCloud, Apple Music — или просто список «Исполнитель - Трек» по строке (VK Музыка и Звук не
 * поддерживаются). ReMusic находит каждый трек в Яндекс Музыке и создаёт плейлист; чего в Яндексе нет,
 * можно слушать прямо с исходной площадки.
 * Ссылки разбирает src/main/sources.js (метод playlist), поиск — API Яндекс Музыки.
 */
(function () {
  const V = window.V;
  const { ui, bus, lib } = V;
  const { h } = ui;
  const go = (p) => V.go(p);

  const SRC = {
    spotify: ['Spotify', 'spotify'],
    youtube: ['YouTube', 'youtube'],
    soundcloud: ['SoundCloud', 'soundcloud'],
    applemusic: ['Apple Music', 'music'],
    text: ['Список', 'lyrics'],
  };

  // ---------- Сопоставление с Яндекс Музыкой ----------

  const norm = (s) => String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\((?:[^)]*(?:official|video|audio|lyric|клип|премьера|visualizer|mv|hd|4k)[^)]*)\)|\[(?:[^\]]*)\]/gi, ' ')
    .replace(/\((?:feat|ft|prod)[^)]*\)/g, ' ')
    .replace(/\s(?:feat|ft)\.?\s.*$/g, ' ')
    .replace(/[«»"'`’.,!?:;()[\]{}|/\\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const artistsOf = (x) => (Array.isArray(x.artists) && x.artists.length ? x.artists : String(x.artist || '').split(/\s*(?:,|&| x | feat\.? | ft\.? )\s*/i)).map(norm).filter(Boolean);

  function score(x, t) {
    const a = norm(x.title);
    const b = norm(`${t.title}${t.version ? ` ${t.version}` : ''}`);
    const b0 = norm(t.title);
    let s = 0;
    if (a === b || a === b0) s += 3;
    else if (a && (b.includes(a) || a.includes(b0))) s += 2;
    else return -1;
    const mine = artistsOf(x);
    const theirs = (t.artists || []).map((ar) => norm(ar.name));
    if (mine.some((m) => theirs.some((y) => y && (y === m || y.includes(m) || m.includes(y))))) s += 2;
    // У роликов YouTube исполнитель часто в названии: «Артист - Песня».
    else if (x.source === 'youtube' && theirs.some((y) => y && norm(x.rawTitle || '').includes(y))) s += 2;
    if (x.duration > 0 && t.durationMs > 0) {
      const d = Math.abs(x.duration - t.durationMs) / 1000;
      if (d <= 3) s += 2;
      else if (d <= 8) s += 1;
      else if (d > 25) s -= 2;
    }
    if (t.available === false) s -= 1;
    return s;
  }

  async function findInYandex(x) {
    const queries = [`${artistsOf(x)[0] || ''} ${x.title}`.trim()];
    if (x.source === 'youtube' && x.rawTitle && x.rawTitle !== x.title) queries.push(x.rawTitle);
    let best = null;
    let bestScore = 0;
    for (const q of queries) {
      const r = await V.call('search', q.slice(0, 120), 'track', 0).catch(() => null);
      for (const t of ((r && r.tracks && r.tracks.results) || []).slice(0, 8)) {
        const sc = score(x, t);
        if (sc > bestScore) {
          best = t;
          bestScore = sc;
        }
      }
      if (bestScore >= 5) break;
    }
    return bestScore >= 4 ? best : null;
  }

  // ---------- Разбор ввода ----------

  function parseText(text) {
    const tracks = [];
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.replace(/^\s*\d+[.)]\s*/, '').trim();
      const m = line.match(/^(.+?)\s+[-–—]\s+(.+)$/);
      if (!m) continue;
      tracks.push({ source: 'text', id: `t${tracks.length}`, title: m[2].trim(), artist: m[1].trim(), artists: m[1].split(/\s*,\s*/), duration: 0, cover: '' });
    }
    return { source: 'text', title: 'Перенесённый плейлист', cover: '', tracks };
  }

  async function load(input) {
    const s = input.trim();
    if (/^https?:\/\/|^spotify:/i.test(s) && !s.includes('\n')) {
      if (/vk\.com|vk\.ru|zvuk\.com|sber-zvuk/i.test(s)) throw new Error('VK Музыка и Звук не поддерживаются');
      return V.ext('playlist', s);
    }
    const p = parseText(s);
    if (!p.tracks.length) throw new Error('Вставьте ссылку на плейлист или список строк «Исполнитель - Трек»');
    return p;
  }

  // ---------- Плейлист со скриншота ----------

  const UI_WORDS = /^(spotify|apple music|youtube( music)?|soundcloud|яндекс( музыка)?|плейлист|playlist|альбом|album|сингл|single|ep|shuffle|перемешать|скачать|download|скачано|downloaded|очередь|queue|далее|next( up)?|следующ.*|добавить|add|мне нравится|liked songs|любимые треки|песни|треки|tracks|songs|исполнител.*|artists?|популярн.*|popular|похожие|recommended|рекомендуем.*|поделиться|share|слушать|play|сейчас играет|now playing|обновлено.*|updated.*|подписчик.*|followers?|e|explicit|lyrics|текст|видео|video|\d+\s*(ч|h|hr|мин|min).*)$/i;

  function cleanOcrLines(lines) {
    return lines
      .map((s) => String(s)
        .replace(/^\s*(\d{1,3}[.)]?|[•·▶►♥♡❤]+)\s+/, '')
        .replace(/^(E|Е)\s+[•·]?\s*/, '')
        .replace(/\s+\d{1,2}:\d{2}\s*$/, '')
        .replace(/\s+[•·]\s+.*$/, (m) => (m.length > 3 ? '' : m))
        .trim())
      .filter((s) => s.length >= 2 && !/^[\d\s:.,•·|/-]+$/.test(s) && !UI_WORDS.test(s));
  }

  /** Строки распознанного скриншота → «Исполнитель - Трек»: пары «название / исполнитель» проверяем поиском Яндекса. */
  async function tracksFromOcr(lines, onProgress) {
    const L = cleanOcrLines(lines);
    const out = [];
    const seen = new Set();
    const push = (t) => {
      const line = `${ui.artistsText(t)} - ${t.title}${t.version ? ` (${t.version})` : ''}`;
      if (!seen.has(line)) {
        seen.add(line);
        out.push(line);
      }
    };
    for (let i = 0; i < L.length;) {
      if (onProgress) onProgress(i, L.length, out.length);
      const a = L[i];
      const b = L[i + 1];
      const one = a.match(/^(.+?)\s+[-–—]\s+(.+)$/);
      if (one) {
        const t = await findInYandex({ source: 'text', title: one[2], artist: one[1], artists: [one[1]], duration: 0 }).catch(() => null);
        if (t) push(t);
        else out.push(`${one[1]} - ${one[2]}`);
        i += 1;
        continue;
      }
      if (b) {
        const t1 = await findInYandex({ source: 'text', title: a, artist: b, artists: [b], duration: 0 }).catch(() => null);
        if (t1) {
          push(t1);
          i += 2;
          continue;
        }
        const t2 = await findInYandex({ source: 'text', title: b, artist: a, artists: [a], duration: 0 }).catch(() => null);
        if (t2) {
          push(t2);
          i += 2;
          continue;
        }
      }
      i += 1;
    }
    return out;
  }

  function readImage(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
  }

  // ---------- Экран ----------

  V.views = V.views || {};
  V.views.import = async (root) => {
    const guest = !!(lib.account && lib.account.guest);
    const input = h('textarea', {
      class: 'input imp-input',
      rows: '4',
      spellcheck: 'false',
      placeholder: 'https://open.spotify.com/playlist/…\nили список по строке:\nКино - Группа крови\nЗемфира - Хочешь?',
    });
    const status = h('div', { class: 'imp-status' });
    const out = h('div', { class: 'imp-out' });
    const loadBtn = ui.button('Загрузить', 'download', () => run(), 'primary');
    const chips = h('div', { class: 'imp-sources' }, Object.entries(SRC).map(([, [name, icon]]) => h('span', { class: 'imp-src' }, ui.icon(icon, 16), name)));

    let job = 0;
    async function run() {
      const text = input.value.trim();
      if (!text) {
        input.focus();
        return;
      }
      const my = ++job;
      loadBtn.disabled = true;
      out.replaceChildren();
      status.replaceChildren(ui.spinner('Читаю плейлист…'));
      let pl;
      try {
        pl = await load(text);
      } catch (e) {
        status.replaceChildren(h('div', { class: 'imp-error' }, ui.icon('info', 18), e.message || String(e)));
        loadBtn.disabled = false;
        return;
      }
      if (my !== job) return;
      loadBtn.disabled = false;
      status.replaceChildren();
      showPlaylist(pl, my);
    }

    function showPlaylist(pl, my) {
      const [srcName, srcIcon] = SRC[pl.source] || [pl.source, 'music'];
      const rows = pl.tracks.map((x, i) => {
        const res = h('div', { class: 'imp-res muted' }, '—');
        const row = h('div', { class: 'imp-row' },
          h('span', { class: 'imp-n' }, String(i + 1)),
          x.cover ? h('img', { class: 'imp-cover', src: x.cover, alt: '', loading: 'lazy' }) : h('div', { class: 'imp-cover imp-cover-empty' }, ui.icon(srcIcon, 16)),
          h('div', { class: 'imp-from', translate: 'no' }, h('b', null, x.title), h('span', null, x.artist || '')),
          ui.icon('forward', 16, 'imp-arrow'),
          res);
        return { x, row, res, ya: null, done: false };
      });
      const bar = h('div', { class: 'ach-bar imp-bar' }, h('i', { style: { width: '0%' } }));
      const summary = h('div', { class: 'imp-summary' });
      const actions = h('div', { class: 'imp-actions' });
      const name = h('input', { class: 'input imp-name', type: 'text', value: pl.title, 'aria-label': 'Название плейлиста' });
      out.replaceChildren(
        h('div', { class: 'imp-head' },
          pl.cover ? h('img', { class: 'imp-head-cover', src: pl.cover, alt: '' }) : h('div', { class: 'imp-head-cover imp-cover-empty' }, ui.icon(srcIcon, 30)),
          h('div', { class: 'imp-head-text' },
            h('small', null, `${srcName} · ${ui.tracksCount(pl.tracks.length)}`),
            h('b', { translate: 'no' }, pl.title),
            bar, summary)),
        actions,
        h('div', { class: 'imp-list' }, rows.map((r) => r.row)));

      let found = 0;
      let checked = 0;
      const paint = () => {
        bar.firstChild.style.width = `${(checked / Math.max(1, rows.length)) * 100}%`;
        summary.textContent = checked < rows.length
          ? `Ищу в Яндекс Музыке… ${checked} из ${rows.length}`
          : `Нашлось в Яндекс Музыке: ${found} из ${rows.length}${found < rows.length ? ' — остальные можно слушать с исходной площадки' : ''}`;
      };
      paint();

      const playAll = () => {
        const list = rows.map((r) => r.ya || (r.x.source !== 'text' && V.replace ? V.replace.asTrack(r.x) : null)).filter(Boolean);
        if (!list.length) {
          ui.toast('Нечего включить', 'error');
          return;
        }
        V.player.playList(list, 0, { type: 'import', key: `import:${pl.url || pl.title}`, title: pl.title });
      };

      async function create() {
        const tracks = rows.filter((r) => r.ya).map((r) => ({ id: String(r.ya.id), albumId: lib.albumIdOf(r.ya) })).filter((t) => t.albumId);
        if (!tracks.length) {
          ui.toast('Ни один трек не нашёлся в Яндекс Музыке', 'error');
          return;
        }
        const btn = actions.querySelector('.imp-create');
        if (btn) btn.disabled = true;
        try {
          const p = await V.call('playlistCreate', (name.value || pl.title).trim().slice(0, 100) || pl.title, 'private');
          for (let i = 0; i < tracks.length; i += 100) {
            summary.textContent = `Добавляю треки… ${Math.min(i + 100, tracks.length)} из ${tracks.length}`;
            await V.call('playlistInsertMany', p.kind, tracks.slice(i, i + 100));
          }
          await lib.refreshPlaylists();
          bus.emit('playlists');
          if (V.achievements) V.achievements.add('imported', 1);
          ui.toast(`Плейлист «${p.title}» создан: ${ui.tracksCount(tracks.length)}`);
          go(`/playlist/${(p.owner && p.owner.uid) || p.uid || lib.account.uid}/${p.kind}`);
        } catch (e) {
          ui.toast(e.message || 'Не удалось создать плейлист', 'error');
          if (btn) btn.disabled = false;
        }
      }

      const finish = () => {
        actions.replaceChildren(
          guest ? null : h('div', { class: 'imp-create-row' }, name, h('button', { type: 'button', class: 'btn btn-primary imp-create', onclick: create }, ui.icon('playlist', 18), h('span', null, 'Создать плейлист в Яндекс Музыке'))),
          ui.button('Слушать', 'play', playAll));
      };

      // Ищем по 4 трека одновременно.
      let next = 0;
      const worker = async () => {
        while (next < rows.length && my === job) {
          const r = rows[next++];
          r.res.replaceChildren(ui.spinner(''));
          let t = null;
          try {
            t = await findInYandex(r.x);
          } catch {
            t = null;
          }
          if (my !== job) return;
          r.ya = t;
          r.done = true;
          checked += 1;
          if (t) {
            found += 1;
            r.row.classList.add('ok');
            r.res.className = 'imp-res';
            r.res.replaceChildren(ui.icon('check', 16), h('span', { translate: 'no' }, h('b', null, ui.fullTitle(t)), h('span', null, ui.artistsText(t))));
          } else {
            r.row.classList.add('miss');
            r.res.className = 'imp-res muted';
            r.res.replaceChildren(h('span', null, 'Нет в Яндексе'),
              ui.iconButton('search', 'Искать вручную', () => go(`/search?q=${encodeURIComponent(`${r.x.artist || ''} ${r.x.title}`.trim())}`), { size: 16 }));
          }
          paint();
        }
      };
      Promise.all([worker(), worker(), worker(), worker()]).then(() => {
        if (my === job) finish();
      });
    }

    // Скриншот: перетащить, вставить (Ctrl+V) или выбрать файл.
    const canOcr = !!(window.yrm && window.yrm.ocrImage);
    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
    const shot = canOcr ? h('div', { class: 'imp-shot', tabindex: '0', role: 'button', 'aria-label': 'Плейлист со скриншота' },
      ui.icon('camera', 22),
      h('div', null, h('b', null, 'Плейлист со скриншота'), h('span', null, 'Перетащите сюда скриншот плейлиста из сторис, Spotify или чего угодно, вставьте его (Ctrl+V) или нажмите, чтобы выбрать файл')),
      fileInput) : null;
    async function fromImage(file) {
      if (!file || !/^image\//.test(file.type)) return;
      const my = ++job;
      out.replaceChildren();
      status.replaceChildren(ui.spinner('Распознаю текст на скриншоте…'));
      try {
        const r = await window.yrm.ocrImage(await readImage(file));
        if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || 'Не удалось распознать текст');
        if (my !== job) return;
        const lines = await tracksFromOcr(r.data || [], (i, n, found) => {
          if (my === job) status.replaceChildren(ui.spinner(`Ищу треки со скриншота… строка ${i + 1} из ${n}, найдено ${found}`));
        });
        if (my !== job) return;
        if (!lines.length) throw new Error('На скриншоте не нашлось треков — попробуйте скриншот покрупнее, где видны названия и исполнители');
        input.value = lines.join('\n');
        status.replaceChildren();
        if (V.achievements) V.achievements.add('ocrShots', 1);
        run();
      } catch (e) {
        if (my === job) status.replaceChildren(h('div', { class: 'imp-error' }, ui.icon('info', 18), e.message || String(e)));
      }
    }
    if (shot) {
      shot.addEventListener('click', () => fileInput.click());
      shot.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
      fileInput.addEventListener('change', () => fromImage(fileInput.files && fileInput.files[0]));
      shot.addEventListener('dragover', (e) => { e.preventDefault(); shot.classList.add('over'); });
      shot.addEventListener('dragleave', () => shot.classList.remove('over'));
      shot.addEventListener('drop', (e) => {
        e.preventDefault();
        shot.classList.remove('over');
        fromImage(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
      });
    }

    const wrap = h('div', { class: 'view view-import' },
      h('div', { class: 'view-head' }, h('div', { class: 'view-kicker' }, 'Перенос'), h('h1', { class: 'view-title' }, 'Перенести плейлист')),
      h('p', { class: 'imp-lead' }, 'Вставьте ссылку на плейлист или альбом — ReMusic найдёт каждый трек в Яндекс Музыке и соберёт плейлист. Можно вставить и просто список «Исполнитель - Трек» по строке.'),
      chips,
      h('div', { class: 'imp-form' }, input, loadBtn),
      shot,
      status,
      out);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) run();
    });
    // Перенос из «Моих сервисов»: плейлист уже загружен — сразу ищем треки в Яндексе.
    if (V.transfer && V.transfer.pending) {
      const pl = V.transfer.pending;
      V.transfer.pending = null;
      setTimeout(() => showPlaylist({ ...pl, source: pl.source || 'text' }, ++job), 0);
    }
    if (canOcr) {
      wrap.addEventListener('paste', (e) => {
        const item = [...((e.clipboardData && e.clipboardData.items) || [])].find((x) => x.kind === 'file' && /^image\//.test(x.type));
        if (item) {
          e.preventDefault();
          fromImage(item.getAsFile());
        }
      });
    }
    root.replaceChildren(wrap);
    input.focus();
  };

  V.transfer = { load, findInYandex, parseText, tracksFromOcr, cleanOcrLines };
})();
