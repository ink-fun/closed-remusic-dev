'use strict';

/*
 * Скачивание треков: пункты «Скачать» в меню треков, альбомов и плейлистов, очередь загрузок
 * и окошко «Загрузки» в углу экрана.
 *  - Файлы пишет главный процесс (src/main/downloads.js) или нативная часть Android; что и откуда
 *    качать и какие теги записать, решает общий модуль src/main/downloads-core.js.
 *  - Подменённый трек скачивается в том виде, в каком звучит: с SoundCloud, YouTube и т. д.
 *  - Трек, который уже лежит в папке загрузок, второй раз не качается.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings, lib } = V;
  const { h } = ui;
  const D = window.yrm && window.yrm.dl;

  const PARALLEL = 2;
  /** Больше стольких треков за раз — спросим подтверждение. */
  const MANY = 25;

  const items = [];
  const byId = new Map();
  let seq = 0;
  let running = 0;
  let hideTimer = 0;

  const available = () => !!(D && typeof D.start === 'function');
  const quality = () => (settings.get('dlQuality') === 'lossless' ? 'lossless' : 'high');
  const cap = (s) => {
    const t = String(s || '').trim().replace(/\.$/, '');
    return t ? t[0].toUpperCase() + t.slice(1) : '';
  };
  const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
  const FORMAT_LABEL = { mp3: 'MP3', flac: 'FLAC', m4a: 'M4A', aac: 'AAC', webm: 'WebM', ogg: 'OGG', wav: 'WAV' };
  const where = () => (V.isAndroid ? 'в «Музыка/Yandex ReMusic»' : 'в папку загрузок');

  // ---------- Что скачивать ----------

  const names = (list) => (list || []).map((a) => a && a.name).filter(Boolean);

  function albumOf(t, album) {
    const list = (t && t.albums) || [];
    if (album) return list.find((a) => String(a.id) === String(album.id)) || list[0] || null;
    return list[0] || null;
  }

  /** Теги файла: название, исполнители, альбом, номер, год и обложка. */
  function metaOf(t, o = {}) {
    const al = t.external ? null : albumOf(t, o.album);
    const pos = (al && al.trackPosition) || {};
    const full = o.album || null;
    return {
      title: ui.fullTitle(t) || 'Без названия',
      artists: names(t.artists),
      album: full ? ui.fullTitle(full) : al ? ui.fullTitle(al) : '',
      albumArtist: names((full && full.artists) || (al && al.artists)).join(', '),
      year: (full && full.year) || (al && al.year) || '',
      track: pos.index || 0,
      trackTotal: (full && full.trackCount) || (al && al.trackCount) || 0,
      disc: pos.volume || 0,
      discTotal: o.discTotal || 0,
      cover: ui.cover(ui.trackCover(t) || (full && ui.albumCover(full)), 600) || '',
    };
  }

  async function jobOf(it) {
    const t = it.track;
    const audio = (V.replace && V.replace.downloadRef ? await V.replace.downloadRef(t) : null) || { source: 'yandex', key: lib.keyOf(t) };
    const job = { id: it.id, meta: it.meta, audio, folder: it.folder, numbered: it.numbered, quality: quality() };
    // Офлайн-копия (offline.js): зашифрованный файл внутри приложения вместо папки загрузок.
    return it.offline && V.offline ? { ...job, ...V.offline.jobFor(t), folder: '', numbered: false } : job;
  }

  // ---------- Очередь ----------

  const trackKey = (t) => (t && t.external ? `ext:${t.external.source}:${t.external.id}` : `ym:${t && t.id}`);
  const busy = (it) => it.state === 'queued' || it.state === 'active';

  function add(tracks, o = {}) {
    let added = 0;
    let dup = 0;
    for (const t of tracks) {
      if (!t || !t.id) continue;
      const key = `${o.offline ? 'off|' : ''}${trackKey(t)}|${o.folder || ''}`;
      if (items.some((x) => x.key === key && busy(x))) {
        dup += 1;
        continue;
      }
      const it = {
        id: `dl${Date.now().toString(36)}${(++seq).toString(36)}`,
        key,
        track: t,
        meta: metaOf(t, o),
        folder: o.folder || '',
        numbered: !!o.numbered,
        offline: !!o.offline,
        state: 'queued',
        frac: 0,
        received: 0,
        total: 0,
        file: '',
        error: '',
      };
      items.push(it);
      byId.set(it.id, it);
      added += 1;
    }
    if (added) {
      clearTimeout(hideTimer);
      dock.show();
      pump();
    }
    return { added, dup };
  }

  function pump() {
    while (running < PARALLEL) {
      const it = items.find((x) => x.state === 'queued');
      if (!it) break;
      run(it);
    }
    dock.update();
  }

  async function run(it) {
    running += 1;
    it.state = 'active';
    it.frac = 0;
    it.received = 0;
    it.total = 0;
    it.error = '';
    dock.row(it);
    try {
      const job = await jobOf(it);
      if (it.state !== 'active') return;
      const r = it.offline ? await window.yrm.off.save(job) : await D.start(job);
      if (!r || !r.ok) {
        const e = new Error((r && r.error && r.error.message) || 'не удалось скачать');
        e.code = (r && r.error && r.error.code) || '';
        throw e;
      }
      const d = r.data || {};
      it.state = d.skipped ? 'skipped' : 'done';
      it.file = String(d.file || d.uri || '');
      it.size = Number(d.size) || 0;
      it.format = String(d.format || '');
      if (it.offline && V.offline) V.offline.added(d);
    } catch (e) {
      if (it.state === 'canceled' || (e && e.code === 'dl-canceled')) it.state = 'canceled';
      else {
        it.state = 'error';
        it.error = cap((e && e.message) || e) || 'Не удалось скачать';
      }
    } finally {
      running -= 1;
      dock.row(it);
      pump();
      finished();
    }
  }

  function cancel(it) {
    if (it.state === 'queued') it.state = 'canceled';
    else if (it.state === 'active') {
      it.state = 'canceled';
      D.cancel(it.id).catch(() => {});
    }
    dock.row(it);
    dock.update();
    finished();
  }

  function retry(it) {
    if (busy(it)) return;
    it.state = 'queued';
    it.error = '';
    clearTimeout(hideTimer);
    dock.row(it);
    pump();
  }

  function clearFinished() {
    for (let i = items.length - 1; i >= 0; i--) {
      if (!busy(items[i])) {
        byId.delete(items[i].id);
        dock.drop(items[i]);
        items.splice(i, 1);
      }
    }
    dock.update();
  }

  /** Всё скачалось без ошибок — окошко само закроется через несколько секунд. */
  function finished() {
    if (items.some(busy)) return;
    clearTimeout(hideTimer);
    const ok = items.filter((x) => x.state === 'done').length;
    const failed = items.filter((x) => x.state === 'error').length;
    if (items.length && !failed) {
      hideTimer = setTimeout(() => {
        if (items.some((x) => busy(x) || x.state === 'error') || dock.hovered()) return;
        clearFinished();
        dock.hide();
      }, 7000);
    }
    if (ok || failed) bus.emit('downloads:finished', { ok, failed });
  }

  if (available()) {
    D.onProgress((p) => {
      const it = p && byId.get(p.id);
      if (!it || it.state !== 'active') return;
      it.frac = p.frac;
      it.received = p.received;
      it.total = p.total;
      dock.progress(it);
    });
  }

  // ---------- Окошко «Загрузки» ----------

  const dock = (() => {
    let el = null;
    let list = null;
    let sumEl = null;
    let barEl = null;
    let toggleBtn = null;
    let hover = false;
    const rows = new Map();

    function build() {
      if (el) return;
      sumEl = h('span', { class: 'dl-sum' });
      barEl = h('i');
      toggleBtn = ui.iconButton('chevronDown', 'Свернуть', () => setCollapsed(!el.classList.contains('collapsed')), { cls: 'dl-toggle', size: 18 });
      const closeBtn = ui.iconButton('close', 'Закрыть', closeDock, { cls: 'dl-close', size: 18 });
      list = h('div', { class: 'dl-list', role: 'list' });
      const foot = h('div', { class: 'dl-foot' },
        V.isAndroid || !D.openDir ? h('span', { class: 'dl-where' }, 'Файлы — в «Музыка/Yandex ReMusic»') : ui.button('Открыть папку', 'folder', () => D.openDir(), 'ghost'),
        ui.button('Очистить', 'trash', clearFinished, 'ghost'));
      el = h('section', { id: 'dl-dock', class: 'dl-dock', role: 'region', 'aria-label': 'Загрузки', hidden: true },
        h('div', { class: 'dl-head' },
          ui.icon('download', 18, 'dl-head-ic'),
          h('div', { class: 'dl-head-text' }, h('b', null, 'Загрузки'), sumEl),
          toggleBtn, closeBtn,
          h('div', { class: 'dl-total' }, barEl)),
        list, foot);
      el.addEventListener('mouseenter', () => { hover = true; });
      el.addEventListener('mouseleave', () => { hover = false; });
      document.body.append(el);
    }

    function setCollapsed(on) {
      el.classList.toggle('collapsed', on);
      ui.setIcon(toggleBtn, on ? 'chevronUp' : 'chevronDown', 18);
      toggleBtn.setAttribute('aria-label', on ? 'Развернуть' : 'Свернуть');
      toggleBtn.title = on ? 'Развернуть' : 'Свернуть';
      update();
    }

    async function closeDock() {
      const left = items.filter(busy).length;
      if (left) {
        const ok = await ui.confirmDialog({ title: 'Остановить загрузки?', text: `Ещё не скачано: ${ui.count(left, 'трек', 'трека', 'треков')}. Уже скачанные файлы останутся на месте.`, okLabel: 'Остановить' });
        if (!ok) return;
        for (const it of items.slice()) if (busy(it)) cancel(it);
      }
      clearFinished();
      hide();
    }

    function show() {
      build();
      el.hidden = false;
      requestAnimationFrame(() => el.classList.add('show'));
      update();
    }

    function hide() {
      if (!el) return;
      el.classList.remove('show');
      el.hidden = true;
      update();
    }

    function stateOf(it) {
      if (it.state === 'queued') return 'в очереди';
      if (it.state === 'active') {
        if (!it.received) return 'готовим…';
        if (it.frac > 0) return `${Math.round(it.frac * 100)}%`;
        return fmtSize(it.received);
      }
      if (it.state === 'done') return [it.offline ? 'в офлайне' : '', FORMAT_LABEL[it.format] || (it.offline ? '' : 'готово'), it.size ? fmtSize(it.size) : ''].filter(Boolean).join(' · ');
      if (it.state === 'skipped') return 'уже скачан';
      if (it.state === 'canceled') return 'отменено';
      if (it.state === 'error') return 'ошибка';
      return '';
    }

    function actionOf(it) {
      if (busy(it)) return ui.iconButton('close', 'Отменить', () => cancel(it), { cls: 'dl-act', size: 16 });
      if (it.state === 'error' || it.state === 'canceled') return ui.iconButton('refresh', 'Повторить', () => retry(it), { cls: 'dl-act', size: 16 });
      if (it.offline && it.state === 'done') return ui.iconButton('play', 'Слушать', () => V.player.playList([it.track], 0), { cls: 'dl-act', size: 16 });
      if ((it.state === 'done' || it.state === 'skipped') && it.file) {
        return V.isAndroid
          ? ui.iconButton('play', 'Открыть в другом плеере', () => openFile(it), { cls: 'dl-act', size: 16 })
          : ui.iconButton('folder', 'Показать в папке', () => D.show(it.file), { cls: 'dl-act', size: 16 });
      }
      return null;
    }

    async function openFile(it) {
      const ok = await D.open(it.file).catch(() => false);
      if (!ok) ui.toast('Не нашлось приложения, чтобы открыть файл', 'error');
    }

    function row(it) {
      if (!el) build();
      let r = rows.get(it.id);
      if (!r) {
        const artist = it.meta.artists.join(', ');
        const stateEl = h('span', { class: 'dl-state' });
        const err = h('div', { class: 'dl-err' });
        const fill = h('i');
        const act = h('div', { class: 'dl-act-slot' });
        const node = h('div', { class: 'dl-row', role: 'listitem', dataset: it.offline ? { offline: '1' } : {} },
          ui.coverImg(ui.trackCover(it.track), 100, { cls: 'dl-cover', iconName: 'music' }),
          h('div', { class: 'dl-info' },
            h('div', { class: 'dl-title', title: it.meta.title }, it.meta.title),
            h('div', { class: 'dl-sub' }, artist ? h('span', { class: 'dl-artist' }, artist) : null, stateEl),
            err,
            h('div', { class: 'dl-bar' }, fill)),
          act);
        r = { node, stateEl, err, fill, act, state: '' };
        rows.set(it.id, r);
        list.append(node);
      }
      if (r.state !== it.state) {
        r.state = it.state;
        r.node.className = `dl-row is-${it.state}${it.offline ? ' is-off' : ''}`;
        r.act.replaceChildren(...[actionOf(it)].filter(Boolean));
        r.err.textContent = it.state === 'error' ? it.error : '';
        if (it.state === 'active') r.node.scrollIntoView({ block: 'nearest' });
      }
      progress(it);
      update();
    }

    function progress(it) {
      const r = rows.get(it.id);
      if (!r) return;
      r.stateEl.textContent = stateOf(it);
      r.fill.style.width = `${Math.round((it.state === 'done' || it.state === 'skipped' ? 1 : it.frac || 0) * 100)}%`;
      r.node.classList.toggle('indeterminate', it.state === 'active' && !(it.frac > 0));
      totals();
    }

    function drop(it) {
      const r = rows.get(it.id);
      if (r) r.node.remove();
      rows.delete(it.id);
    }

    function totals() {
      if (!el) return;
      const live = items.filter((x) => x.state !== 'canceled');
      const done = live.filter((x) => x.state === 'done' || x.state === 'skipped').length;
      const failed = live.filter((x) => x.state === 'error').length;
      const left = live.filter(busy).length;
      let text;
      if (left) text = `${done} из ${live.length}`;
      else if (failed) text = `${failed === live.length ? 'Не удалось' : `Готово ${done} из ${live.length}`} · ошибок: ${failed}`;
      else text = live.length ? 'Готово' : '';
      sumEl.textContent = text;
      const frac = live.length ? live.reduce((s, x) => s + (x.state === 'done' || x.state === 'skipped' || x.state === 'error' ? 1 : x.state === 'active' ? x.frac || 0 : 0), 0) / live.length : 0;
      barEl.style.width = `${Math.round(frac * 100)}%`;
      el.classList.toggle('running', !!left);
      el.classList.toggle('has-errors', !!failed);
    }

    function update() {
      totals();
      if (el && V.isAndroid) document.documentElement.style.setProperty('--dl-h', el.hidden ? '0px' : `${el.offsetHeight + 10}px`);
    }

    return { show, hide, row, progress, drop, update, hovered: () => hover, el: () => el };
  })();

  // ---------- Пункты меню и кнопки ----------

  function confirmMany(n, what) {
    if (n <= MANY) return Promise.resolve(true);
    return ui.confirmDialog({
      title: `Скачать ${ui.count(n, 'трек', 'трека', 'треков')}?`,
      text: `${what} — это займёт время и место ${V.onThisDevice}. Уже скачанные треки ReMusic пропустит.`,
      okLabel: 'Скачать',
      danger: false,
    });
  }

  function notAvailableToast() {
    ui.toast('Скачивание недоступно в этой версии приложения', 'error');
  }

  /** Один трек (из меню «⋯» или правым кликом). */
  function track(t) {
    if (!available()) return notAvailableToast();
    if (!t) return;
    if (!V.isPlayable(t) && !(V.replace && V.replace.mapping(t))) {
      ui.toast(`«${t.title}» недоступен для скачивания`, 'error');
      return;
    }
    const r = add([t]);
    if (r.dup) ui.toast(`«${t.title}» уже скачивается`);
  }

  async function many(tracks, o, what) {
    if (!available()) return notAvailableToast();
    const list = (tracks || []).filter((t) => t && (V.isPlayable(t) || (V.replace && V.replace.mapping(t))));
    if (!list.length) {
      ui.toast('Здесь нечего скачивать', 'error');
      return;
    }
    if (!(await confirmMany(list.length, what))) return;
    const r = add(list, o);
    if (r.added) ui.toast(`${ui.count(r.added, 'трек', 'трека', 'треков')} — ${where()}`);
    else if (r.dup) ui.toast('Эти треки уже скачиваются');
  }

  function album(a, tracks) {
    const vols = Array.isArray(a.volumes) ? a.volumes.filter((v) => Array.isArray(v) && v.length) : [];
    const artist = names(a.artists).slice(0, 3).join(', ');
    const folder = `${artist ? `${artist} — ` : ''}${ui.fullTitle(a)}${a.year ? ` (${a.year})` : ''}`;
    return many(tracks || vols.flat(), { album: a, folder, numbered: true, discTotal: vols.length }, `Альбом «${ui.fullTitle(a)}»`);
  }

  async function albumById(a) {
    try {
      const full = await V.call('album', a.id);
      await album(full);
    } catch (e) {
      ui.toast(e.message, 'error');
    }
  }

  function playlist(p, tracks) {
    return many(tracks, { folder: p.title || 'Плейлист' }, `Плейлист «${p.title || ''}»`);
  }

  /** Пункт «Скачать» для меню трека. */
  function menuItem(t) {
    if (!available() || !t) return null;
    return { label: 'Скачать', icon: 'download', onClick: () => track(t) };
  }

  /** Круглая кнопка «Скачать» в шапке альбома или плейлиста. */
  function headerButton(label, onClick) {
    if (!available()) return null;
    return ui.iconButton('download', label, onClick, { cls: 'btn-round dl-header-btn' });
  }

  V.downloads = { available, add, track, many, album, albumById, playlist, menuItem, headerButton, items: () => items.slice() };
})();
