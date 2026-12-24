'use strict';

/*
 * Офлайн-режим: треки, альбомы и плейлисты сохраняются внутрь приложения и играют без интернета.
 *  - Копии лежат зашифрованными: на компьютере — в папке данных приложения (src/main/offline.js),
 *    на Android — во внутренней памяти (Offline.java). Скопировать их и открыть другим плеером нельзя.
 *  - Сохранение идёт через общую очередь «Загрузки» (downloads.js); качество — в настройках.
 *  - Сохранённый трек играет с устройства и при наличии сети: быстрее и без лишнего трафика.
 *  - Нет сети (или Яндекс недоступен при запуске) — включается офлайн-режим: открывается раздел
 *    «Офлайн», в остальных списках играют только сохранённые треки и свои файлы.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings, lib } = V;
  const { h } = ui;
  const O = window.yrm && window.yrm.off;

  /** Больше стольких треков за раз — спросим подтверждение. */
  const MANY = 25;
  const QUALITIES = [
    ['low', 'Экономное', 'AAC 64 кбит/с — около 2 МБ на трек', 64],
    ['compact', 'Обычное', 'до 128 кбит/с — около 3–4 МБ на трек', 128],
    ['high', 'Высокое', 'MP3 320 кбит/с — около 8 МБ на трек', 320],
    ['lossless', 'Без потерь', 'FLAC, если есть, — 20–40 МБ на трек', 900],
  ];

  const items = new Map(); // id копии (ym:<id> | ext:<площадка>:<id>) → запись
  const rowIds = new Set(); // id треков, как в data-track-id строк списков
  const covers = new Map(); // адрес обложки без протокола (…/%%) → сохранённая картинка
  const broken = new Set(); // копии, которые не проигрались, — до перезапуска играем из сети
  let total = 0;
  let keyProtected = false;
  let loaded = false;
  let loading = null;
  let forced = false; // приложение запущено без связи с Яндексом
  let netDown = navigator.onLine === false;

  const available = () => !!(O && typeof O.save === 'function' && V.downloads && V.downloads.available());
  const keyOf = (t) => {
    if (!t) return '';
    if (t.external && t.external.source) return `ext:${t.external.source}:${t.external.id}`;
    return t.id != null && t.id !== '' ? `ym:${t.id}` : '';
  };
  const isMode = () => forced || netDown;
  const has = (t) => items.has(keyOf(t));
  const entryOf = (t) => items.get(keyOf(t)) || null;
  const quality = () => {
    const q = settings.get('offlineQuality');
    return QUALITIES.some(([k]) => k === q) ? q : 'compact';
  };
  const fmtSize = (n) => {
    if (n >= 1073741824) return `${(n / 1073741824).toFixed(1).replace('.', ',')} ГБ`;
    if (n >= 1048576) return `${Math.round(n / 1048576)} МБ`;
    return `${Math.max(1, Math.round(n / 1024))} КБ`;
  };
  const tracksWord = (n) => ui.count(n, 'трек', 'трека', 'треков');
  const ownFile = (t) => {
    const m = t && !t.external && V.replace && V.replace.mapping ? V.replace.mapping(t) : null;
    return !!(m && m.source === 'file');
  };

  // ---------- Список сохранённого ----------

  const coverKey = (u) => String(u || '').replace(/^(https?:)?\/\//i, '');
  function coverKeys(t) {
    const list = [t.coverUri, t.ogImage, ...((t.albums || []).map((a) => a && a.coverUri))];
    return list.filter((u) => u && !/^(yrmo|blob|data):/i.test(u)).map(coverKey);
  }

  function setItems(data) {
    items.clear();
    rowIds.clear();
    covers.clear();
    const list = data && Array.isArray(data.items) ? data.items : [];
    for (const it of list) {
      if (!it || !it.id || !it.url) continue;
      items.set(String(it.id), it);
      const t = it.track;
      if (t && t.id != null) rowIds.add(String(t.id));
      if (t && it.coverUrl) for (const k of coverKeys(t)) covers.set(k, it.coverUrl);
    }
    total = Number(data && data.bytes) || list.reduce((s, x) => s + ((x && x.size) || 0), 0);
    keyProtected = !!(data && data.protected);
    loaded = true;
    changed();
  }

  function refresh() {
    if (!O || typeof O.list !== 'function') return Promise.resolve();
    if (loading) return loading;
    loading = O.list()
      .then((r) => {
        if (r && r.ok) setItems(r.data);
      })
      .catch((e) => console.warn('offline list failed', e))
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  /** Сохранённые треки — новые сверху. */
  function tracks() {
    return [...items.values()]
      .sort((a, b) => (b.added || 0) - (a.added || 0))
      .map((it) => it.track)
      .filter((t) => t && t.id != null);
  }

  // ---------- Что сохранять ----------

  const lite = (a) => (a ? { id: a.id, name: a.name, various: a.various || undefined } : null);

  /** Описание трека для списка «Офлайн» — без лишнего (в главный процесс уходит не больше 64 КБ). */
  function lean(t) {
    const albums = (Array.isArray(t.albums) ? t.albums : []).slice(0, 2).map((a) => ({
      id: a.id,
      title: a.title,
      version: a.version || undefined,
      coverUri: a.coverUri || undefined,
      year: a.year || undefined,
      genre: a.genre || undefined,
      trackCount: a.trackCount || undefined,
      trackPosition: a.trackPosition || undefined,
      artists: (a.artists || []).slice(0, 4).map(lite).filter(Boolean),
    }));
    const out = {
      id: t.id,
      realId: t.realId || undefined,
      title: t.title,
      version: t.version || undefined,
      artists: (t.artists || []).slice(0, 8).map(lite).filter(Boolean),
      albums,
      coverUri: t.coverUri || undefined,
      ogImage: t.ogImage || undefined,
      durationMs: t.durationMs || 0,
      available: t.available,
      explicit: t.explicit || undefined,
      contentWarning: t.contentWarning || undefined,
      lyricsInfo: t.lyricsInfo || undefined,
      external: t.external ? { ...t.external } : undefined,
    };
    return JSON.parse(JSON.stringify(out));
  }

  /** Добавка к заданию downloads.js: куда и с чем сохранить копию. */
  function jobFor(t) {
    const uri = ui.trackCover(t);
    return {
      offId: keyOf(t),
      track: lean(t),
      cover: uri && !/^(yrmo|blob|data):/i.test(uri) ? ui.cover(uri, 400) || '' : '',
      quality: quality(),
    };
  }

  /** После сохранения — сразу в список (без нового запроса). */
  function added(item) {
    if (!item || !item.id) return;
    broken.delete(String(item.id));
    refresh();
  }

  function estimate(list) {
    const kbps = (QUALITIES.find(([k]) => k === quality()) || QUALITIES[1])[3];
    const sec = list.reduce((s, t) => s + (Number(t.durationMs) || 210000) / 1000, 0);
    return (sec * kbps * 1000) / 8;
  }

  const basePlayable = (t) => (V.offline._base ? V.offline._base(t) : !!t && t.available !== false && !t.error);

  /** Сохранить треки (меню трека, альбома, плейлиста, кнопка в шапке). */
  async function save(list, what) {
    if (!available()) {
      ui.toast('Офлайн-режим недоступен в этой версии приложения', 'error');
      return;
    }
    if (isMode()) {
      ui.toast('Нет подключения к интернету — сохранить сейчас не получится', 'error');
      return;
    }
    const want = [];
    const seen = new Set();
    let have = 0;
    let own = 0;
    for (const t of list || []) {
      const k = keyOf(t);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      if (items.has(k)) {
        have += 1;
        continue;
      }
      if (ownFile(t)) {
        own += 1;
        continue;
      }
      const m = V.replace && V.replace.mapping ? V.replace.mapping(t) : null;
      if (!basePlayable(t) && !m) continue;
      want.push(t);
    }
    if (!want.length) {
      if (have) ui.toast(seen.size === 1 ? 'Трек уже сохранён офлайн' : 'Всё уже сохранено офлайн');
      else if (own) ui.toast('Вместо трека играет ваш файл — он и так доступен без сети');
      else ui.toast('Здесь нечего сохранять', 'error');
      return;
    }
    if (want.length > MANY) {
      const ok = await ui.confirmDialog({
        title: `Сохранить офлайн ${tracksWord(want.length)}?`,
        text: `${what || 'Треки'} займут около ${fmtSize(estimate(want))} ${V.onThisDevice}.${have ? ` Уже сохранённые (${have}) скачиваться не будут.` : ''}`,
        okLabel: 'Сохранить',
        danger: false,
      });
      if (!ok) return;
    }
    const r = V.downloads.add(want, { offline: true });
    if (r.added) ui.toast(r.added === 1 && want.length === 1 ? `«${want[0].title}» сохраняется для офлайна` : `${tracksWord(r.added)} сохраняются для офлайна`);
    else if (r.dup) ui.toast('Эти треки уже сохраняются');
  }

  async function remove(list, o = {}) {
    const ids = [...new Set([].concat(list || []).map((x) => (typeof x === 'string' ? x : keyOf(x))).filter((id) => items.has(id)))];
    if (!ids.length || !O) return 0;
    if (o.confirm) {
      const ok = await ui.confirmDialog({
        title: ids.length === 1 ? 'Удалить из офлайна?' : `Удалить из офлайна ${tracksWord(ids.length)}?`,
        text: `Сохранённые копии будут удалены ${V.onThisDevice}. Без интернета ${ids.length === 1 ? 'этот трек' : 'эти треки'} будут недоступны.`,
        okLabel: 'Удалить',
      });
      if (!ok) return 0;
    }
    const r = await O.remove(ids).catch((e) => ({ ok: false, error: { message: e.message } }));
    if (!r || !r.ok) {
      ui.toast(`Не удалось удалить: ${(r && r.error && r.error.message) || 'ошибка'}`, 'error');
      return 0;
    }
    await refresh();
    return Number(r.data) || ids.length;
  }

  async function clearAll() {
    if (!items.size || !O) return;
    const ok = await ui.confirmDialog({
      title: 'Удалить все офлайн-треки?',
      text: `${tracksWord(items.size)} (${fmtSize(total)}) будут удалены ${V.onThisDevice}. Скачанные в папку файлы это не затронет.`,
      okLabel: 'Удалить все',
    });
    if (!ok) return;
    const r = await O.clear().catch(() => null);
    if (!r || !r.ok) ui.toast('Не удалось очистить офлайн', 'error');
    else ui.toast('Офлайн-треки удалены');
    await refresh();
  }

  // ---------- Плеер ----------

  /** Поток для плеера: сохранённая копия или null. */
  function streamFor(t) {
    const it = entryOf(t);
    if (!it || broken.has(it.id)) return null;
    if (!isMode() && settings.get('offlinePrefer') === false) return null;
    return {
      url: it.url,
      codec: it.codec || it.format || '',
      bitrate: it.bitrate || null,
      lossless: it.format === 'flac',
      offline: true,
      preview: false,
    };
  }

  /** Копия не проигралась (файл повреждён или удалён) — дальше трек играет из сети. */
  function markBroken(t) {
    const it = entryOf(t);
    if (!it) return false;
    broken.add(it.id);
    return true;
  }

  // ---------- Режим без сети ----------

  function paintRows(scope = document) {
    const on = isMode();
    scope.querySelectorAll('.track-row[data-track-id]').forEach((r) => {
      const id = r.dataset.trackId;
      const saved = rowIds.has(id);
      r.classList.toggle('is-offline', saved);
      r.classList.toggle('off-na', on && !saved && !ownFile({ id }));
      const mark = r.querySelector('.tr-off');
      if (saved && !mark) {
        const title = r.querySelector('.tr-title');
        const rep = title && title.querySelector('.badge-rep, .badge-na');
        if (title) title.insertBefore(rowMark(), rep || null);
      } else if (!saved && mark) mark.remove();
    });
  }

  /** Без сети — полоска сверху страницы: что доступно и куда идти. */
  function decorate(root, name) {
    const el = root || document.querySelector('#content .view-root');
    if (!el) return;
    let strip = el.querySelector(':scope > .off-strip');
    const want = isMode() && name !== 'offline' && !el.querySelector('.off-ph');
    if (!want) {
      if (strip) strip.remove();
      return;
    }
    if (strip) return;
    strip = h('div', { class: 'off-strip', role: 'status' },
      ui.icon('wifiOff', 18),
      h('span', null, items.size ? 'Нет подключения к интернету — играют только сохранённые треки' : 'Нет подключения к интернету'),
      items.size ? ui.button('Открыть «Офлайн»', 'hardDrive', () => V.go('/offline'), 'ghost') : null);
    el.prepend(strip);
  }
  let routeName = '';

  function changed() {
    document.body.classList.toggle('offline-mode', isMode());
    document.querySelectorAll('.off-nav').forEach((b) => {
      b.hidden = !visible();
    });
    document.querySelectorAll('.off-count').forEach((el) => {
      el.textContent = items.size ? ui.tracksCount(items.size) : 'Треки без интернета';
    });
    document.querySelectorAll('.tb-offline').forEach((b) => {
      b.hidden = !isMode();
    });
    paintRows();
    decorate(null, routeName);
    bus.emit('offline:changed', { count: items.size, mode: isMode() });
  }

  function setNet(down) {
    if (netDown === down) return;
    netDown = down;
    changed();
    if (down) ui.toast(items.size ? 'Нет подключения к интернету — играют сохранённые треки' : 'Нет подключения к интернету', 'info', 5000);
    else if (!forced) ui.toast('Подключение восстановлено');
  }
  window.addEventListener('offline', () => setNet(true));
  window.addEventListener('online', () => {
    setNet(false);
    if (forced) tryOnline(true);
  });

  /** Запуск без связи с Яндексом (app.js). */
  function startForced() {
    forced = true;
    changed();
  }

  /** Связь вернулась? Тогда выходим из офлайн-режима и подгружаем медиатеку. */
  let trying = null;
  function tryOnline(silent) {
    if (trying) return trying;
    trying = (async () => {
      let st = null;
      try {
        st = await window.yrm.auth.status();
      } catch {
        st = null;
      }
      if (st && st.loggedIn && st.account) {
        forced = false;
        netDown = navigator.onLine === false;
        lib.account = V.profile ? V.profile.decorate(st.account) : st.account;
        rememberAccount(st.account);
        bus.emit('account', lib.account);
        lib.init(st.account).catch(() => {});
        changed();
        ui.toast('Связь с Яндекс Музыкой восстановлена');
        if (V.router && V.router.current() && V.router.current().path === '/offline') V.reload();
        return true;
      }
      if (!silent) ui.toast('Связи с Яндекс Музыкой всё ещё нет', 'error');
      return false;
    })().finally(() => {
      trying = null;
    });
    return trying;
  }

  /** Аккаунт для запуска без сети (имя и аватар в меню). */
  function rememberAccount(a) {
    if (!a || !a.uid) return;
    try {
      localStorage.setItem('yrm.offAccount', JSON.stringify({ uid: a.uid, login: a.login || '', name: a.name || '', hasPlus: !!a.hasPlus, avatarUrl: a.avatarUrl || null }));
    } catch {
      /* ignore */
    }
  }
  function cachedAccount() {
    try {
      const a = JSON.parse(localStorage.getItem('yrm.offAccount') || 'null');
      return a && a.uid ? { ...a, offline: true } : null;
    } catch {
      return null;
    }
  }

  const visible = () => available() && (items.size > 0 || isMode());

  // ---------- Значок в списках, пункты меню, кнопки ----------

  function rowMark() {
    return h('span', { class: 'tr-off', title: 'Сохранён офлайн' }, ui.icon('hardDrive', 12));
  }

  function menuItem(t) {
    if (!available() || !t) return null;
    if (has(t)) {
      return {
        label: 'Удалить из офлайна',
        icon: 'hardDrive',
        onClick: async () => {
          const n = await remove([t]);
          if (n) ui.toast(`«${t.title}» удалён из офлайна`);
        },
      };
    }
    const m = V.replace && V.replace.mapping ? V.replace.mapping(t) : null;
    return { label: 'Сохранить офлайн', icon: 'hardDrive', disabled: isMode() || ownFile(t) || !(basePlayable(t) || m), onClick: () => save([t]) };
  }

  /** Пункт для меню альбома или плейлиста: треки получаем по нажатию. */
  function listMenuItem(getTracks, what) {
    if (!available()) return null;
    return {
      label: 'Сохранить офлайн',
      icon: 'hardDrive',
      disabled: isMode(),
      onClick: async () => {
        try {
          save(await getTracks(), what);
        } catch (e) {
          ui.toast(e.message, 'error');
        }
      },
    };
  }

  /** Подписка на изменения, пока элемент на экране. */
  function live(el, fn) {
    let seen = false;
    const off = bus.on('offline:changed', () => {
      if (el.isConnected) seen = true;
      else if (seen) {
        if (typeof off === 'function') off();
        return;
      }
      fn();
    });
    return el;
  }

  /** Круглая кнопка в шапке альбома, плейлиста и «Мне нравится»: сохранить всё / удалить из офлайна. */
  function headerButton(getTracks, what) {
    if (!available()) return null;
    const btn = ui.iconButton('hardDrive', 'Сохранить офлайн', async () => {
      const list = getTracks() || [];
      const saved = list.filter(has);
      if (list.length && saved.length === list.length) {
        const n = await remove(saved, { confirm: true });
        if (n) ui.toast(`Удалено из офлайна: ${tracksWord(n)}`);
        return;
      }
      save(list, what);
    }, { cls: 'btn-round off-header-btn' });
    const paint = () => {
      const list = getTracks() || [];
      const n = list.filter(has).length;
      const all = list.length > 0 && n === list.length;
      btn.classList.toggle('active', all);
      btn.classList.toggle('partial', n > 0 && !all);
      const label = all ? 'Сохранено офлайн — нажмите, чтобы удалить' : n ? `Сохранить офлайн (уже ${n} из ${list.length})` : 'Сохранить офлайн';
      btn.title = label;
      btn.setAttribute('aria-label', label);
    };
    paint();
    setTimeout(paint, 0);
    return live(btn, paint);
  }

  function coverEl(big = false) {
    return h('div', { class: 'cover off-cover' + (big ? ' big' : '') }, ui.icon('hardDrive', big ? 64 : 44));
  }

  const ctxOf = (token) => ({ type: 'offline', key: 'offline', title: 'Офлайн', token: token || 'offline' });

  /** Карточка «Офлайн» в коллекции (рядом с «Мне нравится»). */
  function card() {
    if (!available() || !items.size) return null;
    return V.C.card({
      coverEl: coverEl(),
      title: 'Офлайн',
      sub: h('span', { class: 'off-count' }, ui.tracksCount(items.size)),
      onOpen: () => V.go('/offline'),
      onPlay: () => V.player.playList(tracks(), 0, ctxOf()),
      ctx: 'offline',
      cls: 'off-card',
    });
  }

  /** Плашка «Офлайн-режим» в верхней панели. */
  function pill() {
    const b = h('button', { type: 'button', class: 'tb-offline', title: 'Нет связи — играют сохранённые треки. Нажмите, чтобы открыть их', onclick: () => V.go('/offline') },
      ui.icon('wifiOff', 16), h('span', null, 'Офлайн-режим'));
    b.hidden = !isMode();
    return b;
  }

  /** Экран вместо страницы, которую без сети не загрузить (app.js). */
  function placeholder(retry) {
    const text = items.size
      ? `Эта страница недоступна без сети. Сохранённые треки (${items.size}) можно слушать в разделе «Офлайн».`
      : 'Эта страница недоступна без сети. Сохраняйте треки через «⋯» → «Сохранить офлайн», чтобы слушать их без интернета.';
    const el = ui.emptyState('wifiOff', 'Нет подключения к интернету', text,
      h('div', { class: 'off-ph-actions' },
        items.size ? ui.button('Открыть «Офлайн»', 'hardDrive', () => V.go('/offline'), 'primary') : null,
        ui.button('Повторить', 'refresh', async () => {
          if (forced) await tryOnline(false);
          if (typeof retry === 'function') retry();
        })));
    el.classList.add('off-ph');
    return el;
  }

  // ---------- Раздел «Офлайн» ----------

  const matches = (t, f) => [t.title, t.version, ...(t.artists || []).map((a) => a && a.name), ...(t.albums || []).map((a) => a && a.title)]
    .some((s) => s && String(s).toLowerCase().includes(f));

  V.views.offline = async (root, params, q, nav) => {
    const { view } = V.viewHelpers;
    await refresh();
    if (!nav.alive()) return;
    const token = `offline:${Date.now()}`;
    let filterText = '';
    let all = tracks();
    const ctx = () => ({ ...ctxOf(filterText ? `${token}:f` : token) });
    const list = V.C.trackList(all, { showAlbum: true, context: ctx });
    const filter = h('input', { class: 'input input-filter', type: 'search', placeholder: 'Найти в офлайне', 'aria-label': 'Найти в сохранённых треках' });
    const shown = () => (filterText ? all.filter((t) => matches(t, filterText.toLowerCase())) : all);
    filter.addEventListener('input', ui.debounce(() => {
      filterText = filter.value.trim();
      list.setItems(shown());
    }, 180));
    const more = V.C.moreButton((e) => ui.menu(e.currentTarget, [
      { label: 'Играть следующим', icon: 'playNext', disabled: !all.length, onClick: () => V.player.playNext(shown()) },
      { label: 'Добавить в очередь', icon: 'queueAdd', disabled: !all.length, onClick: () => V.player.addToQueue(shown()) },
      { separator: true },
      { label: 'Настройки офлайна', icon: 'settings', onClick: () => V.go('/settings?section=offline') },
      { label: 'Удалить все', icon: 'trash', danger: true, disabled: !all.length, onClick: () => clearAll() },
    ]));
    const metaText = () => [tracksWord(all.length), all.length ? ui.fmtTotal(all.reduce((s, t) => s + (t.durationMs || 0), 0)) : null, total ? fmtSize(total) : null].filter(Boolean).join(' · ');
    const header = V.C.pageHeader({
      coverEl: coverEl(true),
      bg: null,
      kicker: `Сохранено ${V.onThisDevice}`,
      title: 'Офлайн',
      meta: [metaText()],
      actions: [
        V.C.playButton('offline', () => V.player.playList(list.items(), 0, ctx())),
        V.C.shuffleButton(() => V.player.playShuffled(list.items(), ctx())),
        filter,
        more,
      ],
    });
    const banner = h('div', { class: 'off-banner', role: 'status' },
      ui.icon('wifiOff', 22),
      h('div', { class: 'off-banner-text' },
        h('b', null, forced ? 'Нет связи с Яндекс Музыкой' : 'Нет подключения к интернету'),
        h('span', null, 'Доступны сохранённые треки и ваши файлы. Когда связь появится, ReMusic переключится сам.')),
      ui.button('Повторить', 'refresh', () => tryOnline(false)),
      V.support && V.support.diagnosticsDialog ? ui.button('Проверить соединение', 'globe', () => V.support.diagnosticsDialog(), 'ghost') : null);
    const empty = ui.emptyState('hardDrive', 'Здесь пока пусто',
      V.isAndroid
        ? 'Нажмите «⋯» у трека, альбома или плейлиста → «Сохранить офлайн» — и слушайте без интернета.'
        : 'Нажмите «⋯» у трека, альбома или плейлиста (или правый клик) → «Сохранить офлайн» — и слушайте без интернета.');
    const paint = () => {
      banner.hidden = !isMode();
      empty.hidden = !!all.length;
      list.hidden = !all.length;
      const m = header.querySelector('.ph-meta');
      if (m) m.textContent = metaText();
    };
    root.replaceChildren(view('view-offline', banner, header, list, empty));
    paint();
    live(root, () => {
      const before = all.map(keyOf).join('|');
      all = tracks();
      if (all.map(keyOf).join('|') !== before) list.setItems(shown());
      paint();
    });
  };

  // ---------- Подключение к остальному приложению ----------

  // Без сети список «играбельных» сужается до сохранённого и своих файлов.
  function installPlayable() {
    const base = V.isPlayable;
    V.offline._base = typeof base === 'function' ? base : (t) => !!t && t.available !== false && !t.error;
    V.isPlayable = (t) => {
      if (!t) return false;
      if (has(t) && !broken.has(keyOf(t))) return true;
      if (isMode()) return ownFile(t);
      return V.offline._base(t);
    };
  }

  // Обложки без сети — сохранённые копии.
  ui.setCoverHook((u) => {
    if (!isMode() || !covers.size) return null;
    return covers.get(coverKey(u)) || null;
  });

  bus.on('route', (r) => {
    routeName = (r && r.name) || '';
    setTimeout(() => paintRows(), 0);
  });

  V.offline = {
    available,
    has,
    entryOf,
    keyOf,
    jobFor,
    added,
    save,
    remove,
    clearAll,
    refresh,
    tracks,
    streamFor,
    markBroken,
    isMode,
    startForced,
    tryOnline,
    rememberAccount,
    cachedAccount,
    visible,
    rowMark,
    paintRows,
    decorate,
    menuItem,
    listMenuItem,
    headerButton,
    coverEl,
    card,
    pill,
    placeholder,
    quality,
    QUALITIES,
    fmtSize,
    stats: () => ({ count: items.size, bytes: total, protected: keyProtected, loaded }),
    _setNet: setNet,
  };
  installPlayable();
  refresh();
})();
