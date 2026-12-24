'use strict';

/*
 * Discord RPC — транслятор играющей песни в Discord (бета).
 * Работает через локальный канал Discord без библиотек: на Windows — именованный pipe
 * (\\.\pipe\discord-ipc-0…9), на Linux и macOS — Unix-сокет discord-ipc-N в $XDG_RUNTIME_DIR, $TMPDIR или /tmp
 * (и в папках Flatpak, Snap и Vesktop).
 * Application ID не обязателен: без него пробуем публичные ID (как discord-nowcast);
 * своё ID из discord.com/developers/applications даст шапку «Слушает с ReMusic».
 *
 * Формат показа (rpcDiscord { on, lyrics, clientId }):
 *   details: lyrics вкл — «Артист — Песня», выкл — «Песня»;
 *   state:   lyrics вкл — строка текста, которая играет сейчас (нет текста — артист), выкл — артист;
 *   assets.large_text: lyrics вкл — следующая строка текста, выкл — пусто;
 *   assets.large_image — обложка трека (Discord принимает URL);
 *   timestamps.start — время начала трека (при паузе убирается).
 */

const net = require('net');
const path = require('path');
const store = require('./store');

/** Где искать канал Discord. Порядок: номер 0…9, внутри номера — обычная папка, затем Flatpak / Snap / Vesktop. */
function ipcPaths() {
  const N = [...Array(10).keys()];
  if (process.platform === 'win32') return N.map((i) => `\\\\.\\pipe\\discord-ipc-${i}`);
  const env = process.env;
  const bases = [...new Set([env.XDG_RUNTIME_DIR, env.TMPDIR, env.TMP, env.TEMP, '/tmp'].filter(Boolean).map((d) => String(d).replace(/\/+$/, '') || '/'))];
  const subs = ['', 'app/com.discordapp.Discord', 'app/com.discordapp.DiscordCanary', 'app/dev.vencord.Vesktop', '.flatpak/dev.vencord.Vesktop/xdg-run', 'snap.discord', 'snap.discord-canary'];
  const out = [];
  for (const i of N) for (const b of bases) for (const sub of subs) out.push(path.join(b, sub, `discord-ipc-${i}`));
  return out;
}
const PIPES = ipcPaths();
// Публичные Application ID из discord-nowcast (playsin333): проект владеет семейством приложений,
// по одному на сервис — Discord принимает их у всех, шапка в Discord: «Слушает с Яндекс Музыка» и т. д.
const APP_FOR = {
  own: '1568313886258757733', // общее приложение nowcast (шапка «Слушает с Nowcast»)
  yandex: '1568314129486315666', // «Яндекс Музыка»
  spotify: '1568314291021549699', // «Spotify»
  soundcloud: '1568314399570001951', // «SoundCloud»
  ytmusic: '1568314503563575306', // «YouTube Music»
  youtube: '1568314610195636346', // «YouTube»
  twitch: '1568314750859739188',
  telegram: '1568314861254086716',
  vk: '1568314940681359361', // «VK Музыка»
  apple: '1568315041386602636', // «Apple Music»
};
const AUTO_IDS = Object.values(APP_FOR);
const MAX = 128;
// Discord не принимает поля короче 2 символов (отклоняет весь статус) — «♪» и «…» дополняем невидимым знаком.
const clip = (s) => {
  const t = String(s || '').length > MAX ? `${String(s).slice(0, MAX - 1)}…` : String(s || '');
  return t && [...t].length < 2 ? `${t}\u2800` : t;
};
// Шапка статуса в Discord: activity.name перебивает имя приложения (как ActivityNameOverride в nowcast).
const APP_NAME = 'ReMusic';
// Кнопки статуса (до 2 шт.): «Получить бета-тест» — на профиль автора.
const BUTTON = { label: 'Получить бета-тест', url: 'https://discord.com/users/1383104235255894109' };

function createDiscordRpc({ log } = {}) {
  const logLine = (m) => (log && log.info ? log.info(m) : console.log(m));
  const logWarn = (m) => (log && log.warn ? log.warn(m) : console.warn(m));

  let sock = null;
  let ready = false; // handshake завершён
  let reconnectTimer = null;
  let wantOn = false;
  let manualId = '';
  let usingId = ''; // ID, с которым подключились (ручной или авто)
  let lastActivity = null;
  let nonce = 0;
  let buf = Buffer.alloc(0);

  // Состояние приходит от рендерера (localStorage), до первого set() — из settings.json.
  let state = (() => {
    const v = store.get('rpcDiscord', {}) || {};
    return { on: !!v.on, lyrics: v.lyrics !== false, clientId: String(v.clientId || '').trim() };
  })();
  const cfg = () => state;

  const connected = () => !!(sock && ready);

  function send(op, payload) {
    if (!sock || sock.destroyed) return false;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    sock.write(Buffer.concat([head, body]));
    return true;
  }

  /** ID приложения под текущий источник трека: шапка в Discord = «Слушает с Яндекс Музыка» и т. д. */
  function targetAppId() {
    const src = String(lastActivity && lastActivity.src || '').toLowerCase();
    if (/^(yandex|soundcloud|spotify|youtube|vk|apple)$/.test(src)) return APP_FOR[src] || APP_FOR.own;
    if (src === 'ytmusic') return APP_FOR.ytmusic;
    return APP_FOR.own;
  }

  function pushActivity() {
    if (!connected()) return;
    const a = lastActivity;
    const activity = a && a.on ? {
      // type 2 — «Слушает с …» (как в nowcast); instance false — не «играет в …».
      type: a.type === undefined ? 2 : Number(a.type) || 0,
      instance: false,
      // Имя приложения в шапке: «Слушает с ReMusic» вместо имени из ID.
      name: APP_NAME,
      details: clip(a.details || ''),
      ...(a.state ? { state: clip(a.state) } : {}),
      ...(a.cover || a.largeImageText ? { assets: {
        ...(a.cover ? { large_image: a.cover } : {}),
        ...(a.largeImageText ? { large_text: clip(a.largeImageText) } : {}),
      } } : {}),
      ...(a.start ? { timestamps: { start: a.start, ...(a.end && a.end > a.start && a.end - a.start <= 2 * 3600 * 1000 ? { end: a.end } : {}) } } : {}),
      buttons: /^https:\/\/[^\s]{8,400}$/.test(String(a.joinUrl || '')) ? [{ label: 'Слушать вместе', url: String(a.joinUrl) }, BUTTON] : [BUTTON],
    } : null;
    queueActivity(activity, isMajorChange(activity));
  }

  /*
   * Смена трека, пауза/плей и перемотка — «важные» обновления, новая строка текста — «неважное».
   * Раньше строки текста съедали весь лимит Discord, и новый трек у друзей появлялся только через ~20 с.
   */
  let lastMajor = null; // { details, start, paused } последнего отправленного статуса
  function isMajorChange(activity) {
    if (!activity || !lastMajor) return true;
    const start = (activity.timestamps && activity.timestamps.start) || 0;
    if (lastMajor.details !== (activity.details || '') || lastMajor.paused !== !start) return true;
    return !!(start && lastMajor.start && Math.abs(start - lastMajor.start) > 3000);
  }

  // Discord принимает не больше 5 SET_ACTIVITY за 20 секунд. Сверх лимита обновления видит только сам
  // пользователь (локальный клиент), а друзьям статус не доходит или «застревает». Поэтому шлём через
  // скользящее окно: пачку при смене трека — сразу, дальше — самое свежее состояние, не чаще лимита.
  const RL_COUNT = 5;
  const RL_WINDOW = 20500;
  // Строкам текста — не больше 3 слотов из 5: 2 всегда остаются под смену трека, паузу и перемотку.
  const RL_MINOR = 3;
  let sentAt = [];
  let pending; // undefined — нечего слать; null — очистить статус
  let pendingMajor = false;
  let rlTimer = null;

  function queueActivity(activity, major) {
    pending = activity;
    pendingMajor = pendingMajor || !!major;
    // Важное обновление не ждёт таймер «неважного» — окно пересчитываем сразу.
    if (major && rlTimer) {
      clearTimeout(rlTimer);
      rlTimer = null;
    }
    flushActivity();
  }

  function flushActivity() {
    if (pending === undefined || rlTimer) return;
    if (!connected()) return;
    const now = Date.now();
    sentAt = sentAt.filter((t) => now - t < RL_WINDOW);
    const limit = pendingMajor ? RL_COUNT : RL_MINOR;
    if (sentAt.length >= limit) {
      // Ждём, пока из окна выйдет столько отправок, чтобы осталось место под этот тип обновления.
      const oldest = sentAt[sentAt.length - limit];
      rlTimer = setTimeout(() => { rlTimer = null; flushActivity(); }, Math.max(50, oldest + RL_WINDOW - now + 50));
      return;
    }
    const activity = pending;
    pending = undefined;
    pendingMajor = false;
    const start = activity && activity.timestamps ? activity.timestamps.start || 0 : 0;
    lastMajor = activity ? { details: activity.details || '', start, paused: !start } : null;
    sentAt.push(now);
    nonce += 1;
    send(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: String(nonce) });
  }

  function onFrame(op, payload) {
    if (op === 3) {
      // Ping → Pong: держим соединение живым.
      send(4, payload || {});
      return;
    }
    if (op === 1) {
      if (!ready) {
        // Первый FRAME: либо READY, либо отказ (невалидный ID) — тогда пробуем следующий публичный.
        if (payload && payload.evt === 'ERROR') {
          logWarn(`discord-rpc: ID ${usingId} отклонён (${payload.data && payload.data.message || 'ошибка'})`);
          disconnect();
          if (!tryNextAutoId()) scheduleReconnect();
          return;
        }
        if (payload && payload.evt === 'READY') {
          ready = true;
          logLine(`discord-rpc: connected (${usingId})`);
          pushActivity();
        }
        return;
      }
      // Ответ на SET_ACTIVITY: ошибки показываем в лог, соединение не рвём.
      if (payload && payload.evt === 'ERROR') {
        logWarn(`discord-rpc: ${payload.data && payload.data.message || 'ошибка активности'}`);
      }
      return;
    }
    if (op === 2) {
      // Discord закрыл соединение.
      logWarn(`discord-rpc: closed (${payload && payload.message || ''})`.trim());
      disconnect();
      scheduleReconnect();
    }
  }

  function onData(chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 8) {
      const len = buf.readInt32LE(4);
      if (buf.length < 8 + len) break;
      const op = buf.readInt32LE(0);
      let payload = {};
      try {
        payload = len ? JSON.parse(buf.slice(8, 8 + len).toString('utf8') || '{}') : {};
      } catch {
        payload = {};
      }
      buf = buf.slice(8 + len);
      onFrame(op, payload);
    }
  }

  function disconnect() {
    ready = false;
    lastMajor = null;
    clearTimeout(rlTimer);
    rlTimer = null;
    if (sock) {
      const s = sock;
      sock = null;
      try { s.removeAllListeners(); s.destroy(); } catch { /* ignore */ }
    }
    buf = Buffer.alloc(0);
  }

  function scheduleReconnect() {
    if (!wantOn) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(tryConnect, 15000);
  }

  /** Подключение к первому живому pipe; без fs.access — только реальные попытки соединения. */
  function tryPipe(i) {
    if (!wantOn || connected()) return;
    if (i >= PIPES.length) {
      if (usingId && !manualId) usingId = '';
      scheduleReconnect(); // Discord не запущен — ждём
      return;
    }
    const s = net.createConnection(PIPES[i]);
    let opened = false;
    s.on('connect', () => {
      opened = true;
      sock = s;
      usingId = manualId || targetAppId();
      const body = Buffer.from(JSON.stringify({ v: 1, client_id: usingId }), 'utf8');
      const head = Buffer.alloc(8);
      head.writeInt32LE(0, 0);
      head.writeInt32LE(body.length, 4);
      s.write(Buffer.concat([head, body]));
    });
    s.on('data', onData);
    s.on('error', () => {
      disconnect();
      if (!opened) return tryPipe(i + 1); // этот pipe не отвечает — следующий
      scheduleReconnect();
    });
    s.on('close', () => {
      disconnect();
      scheduleReconnect();
    });
  }

  function tryConnect() {
    clearTimeout(reconnectTimer);
    disconnect();
    if (!wantOn) return;
    manualId = cfg().clientId;
    tryPipe(0);
  }

  /** Источник сменился — в авто-режиме переходим на приложение этого сервиса (как в nowcast). */
  function retargetIfChanged() {
    if (manualId || !connected()) return;
    const want = targetAppId();
    if (want && want !== usingId) {
      logLine(`discord-rpc: источник сменился — переключаюсь на ${want}`);
      disconnect();
      tryConnect();
    }
  }

  /** Ошибка handshake по авто-ID: пробуем следующий публичный ID. */
  function tryNextAutoId() {
    const i = AUTO_IDS.indexOf(usingId);
    if (!manualId && i >= 0 && i < AUTO_IDS.length - 1) {
      usingId = AUTO_IDS[i + 1];
      reconnectTimer = setTimeout(tryConnect, 700);
      return true;
    }
    return false;
  }

  function apply() {
    const c = cfg();
    wantOn = c.on; // ID не обязателен: без него подбираем публичный
    if (!wantOn) {
      clearTimeout(reconnectTimer);
      if (connected()) {
        lastActivity = null;
        pushActivity(); // activity = null — очистка в Discord
        setTimeout(() => { disconnect(); }, 300);
      } else {
        disconnect();
      }
      return { connected: connected() };
    }
    if (!connected()) tryConnect();
    return { connected: connected() };
  }

  const setupIpc = () => {
    const { ipcMain } = require('electron');
    ipcMain.handle('discord-rpc:set', (_e, c) => {
      if (c && typeof c === 'object') {
        const prevId = state.clientId;
        state = { on: !!c.on, lyrics: c.lyrics !== false, clientId: String(c.clientId || '').trim() };
        if (state.clientId !== prevId || !state.on) usingId = '';
      }
      return apply();
    });
    ipcMain.handle('discord-rpc:activity', (_e, a) => {
      if (a && typeof a === 'object') {
        lastActivity = { ...a, on: wantOn };
        retargetIfChanged();
        pushActivity();
      }
      return { connected: connected() };
    });
    ipcMain.handle('discord-rpc:status', () => ({ connected: connected(), on: wantOn, clientId: state.clientId, auto: !state.clientId && connected() }));
  };

  return { setupIpc, apply, connected };
}

module.exports = { createDiscordRpc };
