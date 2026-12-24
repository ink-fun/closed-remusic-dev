'use strict';

/*
 * «Летающий текст» поверх всех окон. Прозрачное окно без рамки в углу экрана — справа
 * или слева внизу рабочей области выбранного монитора (по умолчанию — монитор, на
 * котором открыто приложение), над панелью задач. Окно не берёт фокус, не видно
 * в панели задач и пропускает мышь насквозь.
 *
 * Строки, цвет и отметки времени присылает главное окно, а плавную прокрутку окно
 * считает само по часам — поэтому текст идёт ровно, даже когда приложение свёрнуто.
 * Когда окно приложения в фокусе и закрывает угол экрана, строки плавно поднимаются
 * над его плеером, чтобы не лечь поверх кнопок.
 */

const path = require('path');
const { BrowserWindow, screen } = require('electron');
const i18n = require('./i18n');

const EDGE = 24; // от края рабочей области до блока с текстом
const PAD = 8; // запас вокруг блока внутри окна — под тень подложки
const SIZES = { s: { w: 400, font: 16 }, m: { w: 480, font: 20 }, l: { w: 580, font: 26 } };
const MAX_LINES = 4000;
const LIFT_MAX = 360;

const boxHeight = (font) => Math.ceil(font * 1.32 * 4.6 + 12);

function cleanColor(c) {
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : '#ffffff';
}

// 'auto' — монитор, на котором открыто приложение; 'primary' — основной;
// число в строке — id конкретного монитора из screen.getAllDisplays().
function cleanMonitor(v) {
  if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
  const s = String(v == null ? '' : v);
  if (s === 'auto' || s === 'primary') return s;
  return /^-?\d+$/.test(s) ? s : 'auto';
}

function cleanLines(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const x of list.slice(0, MAX_LINES)) {
    const t = Number(x && x.t);
    if (!Number.isFinite(t)) continue;
    const sub = String((x && x.sub) || '').slice(0, 400);
    out.push(sub ? { t, text: String((x && x.text) || '').slice(0, 400), sub } : { t, text: String((x && x.text) || '').slice(0, 400) });
  }
  return out.length ? out : null;
}

function createFloatOverlay({ getMain, log }) {
  let win = null;
  let ready = false;
  let hideTimer = null;
  let moveTimer = null;
  let displaysTimer = null;
  let listening = false;
  let state = { enabled: false, visible: false, monitor: 'auto' };
  let lines = null;
  let linesKey = '';
  let sync = null;
  let lifted = false;

  const opts = () => ({
    size: SIZES[state.size] ? state.size : 'm',
    side: state.side === 'left' ? 'left' : 'right',
    playerH: Math.max(0, Math.min(200, Math.round(Number(state.playerH) || 88))),
  });

  function mainWin() {
    const w = getMain();
    return w && !w.isDestroyed() ? w : null;
  }

  /** Список мониторов для выбора в настройках (без служебных объектов Electron). */
  function displayList() {
    const primaryId = Number(screen.getPrimaryDisplay().id);
    return screen.getAllDisplays()
      .map((d) => ({
        id: Number(d.id),
        label: String(d.label || ''),
        primary: Number(d.id) === primaryId,
        internal: !!d.internal,
        bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
        workArea: { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height },
        scaleFactor: Number(d.scaleFactor) || 1,
      }))
      .filter((d) => Number.isFinite(d.id))
      .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y || a.id - b.id);
  }

  function displayFor() {
    try {
      if (state.monitor === 'primary') return screen.getPrimaryDisplay();
      if (state.monitor && state.monitor !== 'auto') {
        const id = Number(state.monitor);
        const all = screen.getAllDisplays();
        const picked = Number.isFinite(id) ? all.find((d) => Number(d.id) === id) : null;
        if (picked) return picked;
        // Выбранный монитор отключили — показываем на мониторе приложения, пока его не вернут.
      }
      const m = mainWin();
      if (m) return screen.getDisplayMatching(m.getBounds());
    } catch {
      /* монитор отключили — возьмём основной */
    }
    return screen.getPrimaryDisplay();
  }

  /** Сообщает главному окну, что список мониторов изменился (настройки обновят выбор). */
  function notifyDisplays() {
    const m = mainWin();
    if (!m || !m.webContents || m.webContents.isDestroyed()) return;
    try {
      m.webContents.send('overlay:displays-changed', displayList());
    } catch {
      /* окно закрывается */
    }
  }

  function scheduleDisplays() {
    clearTimeout(displaysTimer);
    displaysTimer = setTimeout(notifyDisplays, 200);
  }

  /** Размер и место окна: блок с текстом в углу, сверху — запас на подъём над плеером. */
  function layout() {
    const o = opts();
    const s = SIZES[o.size];
    const a = displayFor().workArea;
    const boxH = boxHeight(s.font);
    // Сверху в окне — прозрачный запас, чтобы строки могли целиком подняться над плеером.
    const reserve = Math.min(LIFT_MAX, boxH + o.playerH + 12);
    const width = s.w + PAD * 2;
    const height = boxH + PAD * 2 + reserve;
    const x = o.side === 'left' ? a.x + EDGE - PAD : a.x + a.width - EDGE + PAD - width;
    const y = a.y + a.height - EDGE + PAD - height;
    // Приложение в фокусе и его плеер заходит под этот угол — поднимаем строки над плеером.
    let lift = 0;
    const m = mainWin();
    if (m && m.isVisible() && !m.isMinimized() && m.isFocused()) {
      const b = m.getContentBounds();
      const boxTop = y + height - PAD - boxH;
      const boxBottom = y + height - PAD;
      const playerTop = b.y + b.height - o.playerH;
      const overlapX = x + PAD < b.x + b.width && x + width - PAD > b.x;
      if (overlapX && playerTop < boxBottom && b.y + b.height > boxTop) lift = Math.min(reserve, Math.max(0, boxBottom - playerTop + 12));
    }
    return { bounds: { x: Math.round(x), y: Math.round(y), width, height }, boxH, font: s.font, lift: Math.round(lift) };
  }

  function listen() {
    if (listening) return;
    listening = true;
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) {
      screen.on(ev, () => {
        reposition();
        scheduleDisplays();
      });
    }
  }

  function displays() {
    try {
      listen();
      return displayList();
    } catch (e) {
      log.warn('overlay displays', String((e && e.message) || e));
      return [];
    }
  }

  function ensure() {
    if (win && !win.isDestroyed()) return win;
    listen();
    ready = false;
    const { bounds } = layout();
    win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      title: i18n.t('ReMusic — летающий текст'),
      ...(process.platform === 'win32' ? { type: 'toolbar' } : process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: path.join(__dirname, '..', 'overlay-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setIgnoreMouseEvents(true);
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.setMenu(null);
    } catch (e) {
      log.warn('overlay setup', String((e && e.message) || e));
    }
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('did-finish-load', () => {
      ready = true;
      push(true);
    });
    wc.on('render-process-gone', (_e, d) => {
      log.warn('overlay render process gone', d && d.reason);
      destroy();
    });
    win.on('closed', () => {
      win = null;
      ready = false;
    });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));
    return win;
  }

  function payload() {
    const l = layout();
    return {
      visible: !!(state.visible && lines),
      paused: !!state.paused,
      key: linesKey,
      color: cleanColor(state.color),
      background: !!state.background,
      side: opts().side,
      font: l.font,
      boxH: l.boxH,
      pad: PAD,
      lift: l.lift,
    };
  }

  /** Отправляет состояние в окно; строки — только когда сменились (или окно перезагрузилось). */
  function push(full = false) {
    if (!win || win.isDestroyed()) return;
    const l = layout();
    const b = win.getBounds();
    if (b.x !== l.bounds.x || b.y !== l.bounds.y || b.width !== l.bounds.width || b.height !== l.bounds.height) win.setBounds(l.bounds);
    lifted = l.lift > 0;
    if (!ready) return;
    const p = payload();
    if (full) p.lines = lines;
    win.webContents.send('overlay:state', p);
    if (sync) win.webContents.send('overlay:sync', sync);
  }

  function showOrHide() {
    const want = !!(state.enabled && state.visible && lines);
    clearTimeout(hideTimer);
    if (want) {
      const w = ensure();
      if (!w.isVisible()) {
        w.showInactive();
        try {
          w.setAlwaysOnTop(true, 'screen-saver');
        } catch {
          /* ignore */
        }
      }
      return;
    }
    if (!win || win.isDestroyed()) return;
    if (!state.enabled) {
      // Выключили совсем — даём строкам раствориться и закрываем окно.
      hideTimer = setTimeout(destroy, 600);
      return;
    }
    hideTimer = setTimeout(() => {
      if (win && !win.isDestroyed() && !(state.visible && lines)) win.hide();
    }, 650);
  }

  function update(next) {
    const n = next && typeof next === 'object' ? next : {};
    state = {
      enabled: !!n.enabled,
      visible: !!n.visible,
      paused: !!n.paused,
      color: n.color,
      background: !!n.background,
      size: n.size,
      side: n.side,
      playerH: n.playerH,
      monitor: cleanMonitor(n.monitor),
    };
    let full = false;
    if (Object.prototype.hasOwnProperty.call(n, 'lines')) {
      const key = String(n.key || '');
      if (key !== linesKey || !lines) {
        lines = cleanLines(n.lines);
        linesKey = lines ? key : '';
        full = true;
      }
    }
    if (!state.enabled) {
      lines = null;
      linesKey = '';
      sync = null;
    }
    if (state.enabled && state.visible && lines) ensure();
    push(full);
    showOrHide();
  }

  function setSync(s) {
    if (!s || typeof s !== 'object') return;
    const time = Number(s.time);
    if (!Number.isFinite(time)) return;
    sync = { time, at: Number(s.at) || Date.now(), playing: !!s.playing, rate: Number(s.rate) > 0 ? Number(s.rate) : 1 };
    if (win && ready && !win.isDestroyed()) win.webContents.send('overlay:sync', sync);
  }

  function reposition() {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (win && !win.isDestroyed()) push(false);
    }, 60);
  }

  function destroy() {
    clearTimeout(hideTimer);
    clearTimeout(moveTimer);
    clearTimeout(displaysTimer);
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    ready = false;
  }

  function info() {
    if (!win || win.isDestroyed()) return { exists: false, visible: false };
    const a = displayFor().workArea;
    return {
      exists: true,
      visible: win.isVisible(),
      bounds: win.getBounds(),
      workArea: a,
      edge: EDGE,
      pad: PAD,
      lifted,
      alwaysOnTop: win.isAlwaysOnTop(),
      focusable: win.isFocusable(),
    };
  }

  return { update, sync: setSync, reposition, destroy, info, displays, hide: () => update({ ...state, visible: false }) };
}

module.exports = { createFloatOverlay };
