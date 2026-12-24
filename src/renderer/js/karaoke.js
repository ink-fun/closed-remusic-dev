'use strict';

/*
 * Минусовка в интерфейсе: пункт меню трека, подготовка, прогресс и включение
 * инструментала с отдельной громкостью вокала. Тяжёлую работу делает главный
 * процесс в отдельном процессе, здесь только UI и плеер.
 */
(function () {
  const V = window.V;
  const { ui, bus } = V;
  const { h } = ui;
  const K = window.yrm && window.yrm.karaoke;
  const available = () => !!K && !V.isAndroid;

  const call = async (fn, ...args) => {
    if (!fn) throw Object.assign(new Error('Минусовка недоступна'), { code: 'karaoke-unavailable' });
    const r = await fn(...args);
    if (!r || !r.ok) throw Object.assign(new Error(String((r && r.error && r.error.message) || 'Ошибка минусовки')), { code: (r && r.error && r.error.code) || 'karaoke-error' });
    return r.data;
  };

  const p = () => V.player;
  const names = (list) => (list || []).map((a) => a && a.name).filter(Boolean);
  const trackKey = (t) => (t && t.external ? `ext:${t.external.source}:${t.external.id}` : `ym:${V.lib.keyOf(t)}`);
  const same = (t) => !!(p() && p().isCurrent(t));

  let status = null;
  let job = null;
  let card = null;
  let cardFill = null;
  let cardText = null;
  let cardSub = null;
  let cardCancel = null;
  let unModel = null;
  let unProgress = null;

  const fmtMb = (n) => `${(Math.max(0, Number(n) || 0) / 1048576).toFixed(1).replace('.', ',')} МБ`;

  function ensureCard() {
    if (card) return card;
    cardFill = h('span', { class: 'karaoke-job-fill' });
    cardText = h('div', { class: 'karaoke-job-text' }, 'Готовлю минусовку…');
    cardSub = h('div', { class: 'karaoke-job-sub' }, 'Это может занять несколько минут');
    cardCancel = ui.button('Отменить', null, () => {
      const j = job;
      if (!j) return;
      j.canceled = true;
      if (job === j) {
        job = null;
        hideCard();
      }
      if (j.trackKey) call(K.cancel, j.trackKey).catch(() => {});
    }, 'ghost');
    card = h('div', { class: 'karaoke-job', role: 'status', 'aria-live': 'polite' },
      h('div', { class: 'karaoke-job-head' }, ui.icon('wand', 18), h('b', null, 'Минусовка')),
      cardText,
      h('div', { class: 'karaoke-job-bar' }, cardFill),
      h('div', { class: 'karaoke-job-foot' }, cardSub, cardCancel));
    card.hidden = true;
    document.body.append(card);
    return card;
  }

  function showCard(title, sub) {
    ensureCard();
    card.hidden = false;
    cardText.textContent = title || 'Готовлю минусовку…';
    cardSub.textContent = sub || '';
  }

  function hideCard() {
    if (card) card.hidden = true;
  }

  function setProgress(pg) {
    if (!job || !card || card.hidden) return;
    const frac = Math.max(0, Math.min(1, Number(pg && pg.frac) || 0));
    cardFill.style.width = `${Math.round(frac * 100)}%`;
    const stage = String((pg && pg.stage) || '');
    if (stage === 'download') cardText.textContent = 'Скачиваю трек…';
    else if (stage === 'decode') cardText.textContent = 'Читаю звук…';
    else if (stage === 'model') cardText.textContent = 'Загружаю модель…';
    else if (stage === 'write') cardText.textContent = 'Сохраняю дорожки…';
    else if (stage === 'separate') {
      cardText.textContent = 'Разделяю голос и музыку…';
      if (pg && pg.chunk && pg.total) cardSub.textContent = `Часть ${pg.chunk} из ${pg.total}`;
    }
  }

  function toastError(e) {
    const code = (e && e.code) || '';
    if (code === 'karaoke-canceled') ui.toast('Минусовка отменена');
    else if (code === 'karaoke-model-missing') missingModel();
    else ui.toast(String((e && e.message) || 'Не удалось сделать минусовку'), 'error', 7000);
  }

  function missingModel() {
    ui.modal({
      title: 'Для минусовки нужна модель',
      width: 500,
      body: h('div', { class: 'karaoke-missing' },
        h('p', null, 'Модель разделения голоса и музыки не скачана. Она лежит в бета-функциях, весит около 64 МБ и скачивается один раз.'),
        h('p', { class: 'muted' }, 'Откройте «Настройки» → «Бета-функции» → «Минусовка» и нажмите «Скачать модель». После этого вернитесь к треку.')),
      actions: [
        { label: 'Позже' },
        { label: 'Открыть бета-функции', primary: true, onClick: () => { V.go('/settings?section=beta'); } },
      ],
    });
  }

  async function refreshStatus() {
    if (!available()) return null;
    try { status = await call(K.status); } catch { /* ignore */ }
    return status;
  }

  function init() {
    if (!available()) return;
    refreshStatus();
    unModel = K.onModel((s) => { status = s; bus.emit('karaoke:model', s); });
    unProgress = K.onProgress((pg) => { setProgress(pg); bus.emit('karaoke:progress', pg); });
    ensureCard();
  }

  async function audioOf(t) {
    let ref = null;
    if (V.replace && typeof V.replace.downloadRef === 'function') ref = await V.replace.downloadRef(t);
    return ref || { source: 'yandex', key: V.lib.keyOf(t) };
  }

  async function waitCurrent(t, ms = 6000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const pl = p();
      if (same(t) && pl && pl.stream && !pl.loading) return true;
      await new Promise((r) => setTimeout(r, 80));
    }
    return same(t);
  }

  async function playStem(t, data) {
    if (!p()) return;
    if (!same(t)) {
      p().playList([t], 0, { type: 'custom', title: 'Минусовка' });
      await waitCurrent(t);
    }
    if (!same(t)) {
      ui.toast('Минусовка готова, но трек не запустился', 'error');
      return;
    }
    const ok = p().setKaraoke({
      key: data.key,
      trackId: t.id,
      instrumental: data.instrumental,
      vocals: data.vocals,
      duration: data.duration,
    });
    if (!ok) ui.toast('Не удалось включить минусовку: звук этого трека идёт не через плеер', 'error', 6000);
    else {
      // Если трек до генерации не играл, после нескольких минут ожидания всё равно
      // запускаем готовую минусовку, а не оставляем её на паузе.
      if (p().audio.paused) p().resume();
      ui.toast('Минусовка включена. Вокал можно добавить ползунком в плеере', 'success', 5000);
    }
  }

  async function generate(t, key, audio) {
    if (job) {
      ui.toast('Минусовка уже готовится');
      return;
    }
    const mine = { trackKey: key, track: t, canceled: false };
    job = mine;
    showCard('Скачиваю трек…', 'Это может занять несколько минут');
    try {
      const data = await call(K.prepare, {
        key,
        audio,
        title: ui.fullTitle(t) || 'Трек',
        artists: names(t.artists),
        album: (t.albums && t.albums[0] && ui.fullTitle(t.albums[0])) || '',
        albumArtist: names(t.artists).join(', '),
        quality: V.settings.get('dlQuality') === 'lossless' ? 'lossless' : 'high',
      });
      if (mine.canceled) return;
      if (job === mine) {
        hideCard();
        job = null;
      }
      await playStem(t, data);
    } catch (e) {
      if (job === mine) {
        hideCard();
        job = null;
      }
      if (!mine.canceled) toastError(e);
    }
  }

  async function start(t) {
    if (!available()) {
      ui.toast('Минусовка есть только в компьютерной версии', 'error');
      return;
    }
    if (job) {
      ui.toast('Минусовка уже готовится');
      return;
    }
    let audio;
    try {
      audio = await audioOf(t);
    } catch (e) {
      ui.toast(String((e && e.message) || 'Не удалось получить звук трека'), 'error', 6500);
      return;
    }
    const key = trackKey(t);
    try {
      const hit = await call(K.stem, { key, audio });
      if (hit && hit.ready) {
        await playStem(t, hit);
        return;
      }
    } catch { /* cache miss is normal */ }
    const st = await refreshStatus();
    if (!st || !st.ready) {
      missingModel();
      return;
    }
    await generate(t, key, audio);
  }

  function menuItem(t) {
    if (!available() || !t) return null;
    const active = p() && p().karaokeState && p().karaokeState.active && same(t);
    if (active) {
      return { label: 'Выключить минусовку', icon: 'rotateCcw', onClick: () => p().karaokeOff() };
    }
    return { label: 'Сделать минусовку', icon: 'wand', onClick: () => start(t) };
  }

  V.karaoke = { available, menuItem, start, missingModel, status: () => status, refreshStatus, _init: init };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();