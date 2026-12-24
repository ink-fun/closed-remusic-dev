'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Мониторы для «Летающего текста»: только простые поля, без объектов Electron.
function overlayDisplay(d) {
  const id = Number(d && d.id);
  if (!Number.isFinite(id)) return null;
  const b = (d && d.bounds) || {};
  const a = (d && d.workArea) || {};
  return {
    id,
    label: String((d && d.label) || '').slice(0, 200),
    primary: !!(d && d.primary),
    internal: !!(d && d.internal),
    bounds: { x: Number(b.x) || 0, y: Number(b.y) || 0, width: Number(b.width) || 0, height: Number(b.height) || 0 },
    workArea: { x: Number(a.x) || 0, y: Number(a.y) || 0, width: Number(a.width) || 0, height: Number(a.height) || 0 },
    scaleFactor: Number(d && d.scaleFactor) > 0 ? Number(d.scaleFactor) : 1,
  };
}
const overlayDisplays = (list) => (Array.isArray(list) ? list.map(overlayDisplay).filter(Boolean) : []);

contextBridge.exposeInMainWorld('yrm', {
  platform: process.platform,
  onWindowVisibility: (cb) => {
    const fn = (_e, visible) => cb(!!visible);
    ipcRenderer.on('app:window-visible', fn);
    return () => ipcRenderer.removeListener('app:window-visible', fn);
  },
  call: (method, ...args) => ipcRenderer.invoke('api:call', method, args),
  // Внешние источники: SoundCloud, Spotify, YouTube, тексты (src/main/sources.js).
  ext: (method, ...args) => ipcRenderer.invoke('ext:call', method, args),
  // Язык интерфейса — для заголовков окон и языка ответов API (src/main/i18n.js).
  setLang: (lang) => ipcRenderer.invoke('app:set-lang', String(lang || '')),
  // Spotify: вход в аккаунт и скрытый плеер полных треков (src/main/spotify.js).
  spotify: {
    status: () => ipcRenderer.invoke('spotify:status'),
    login: () => ipcRenderer.invoke('spotify:login'),
    logout: () => ipcRenderer.invoke('spotify:logout'),
    cmd: (cmd, ...args) => ipcRenderer.invoke('spotify:cmd', String(cmd), args.map((x) => (typeof x === 'number' || typeof x === 'boolean' ? x : String(x)))),
    onEvent: (cb) => {
      const fn = (_e, ev) => cb(ev && typeof ev === 'object' ? { type: String(ev.type || ''), data: ev.data === undefined ? null : ev.data } : { type: '', data: null });
      ipcRenderer.on('spotify:event', fn);
      return () => ipcRenderer.removeListener('spotify:event', fn);
    },
  },
  // YouTube: окно проверки «Я не робот» и скрытый плеер страницы ролика (src/main/youtube.js).
  youtube: {
    status: () => ipcRenderer.invoke('youtube:status'),
    verify: (videoId) => ipcRenderer.invoke('youtube:verify', String(videoId || '')),
    logout: () => ipcRenderer.invoke('youtube:logout'),
    cmd: (cmd, ...args) => ipcRenderer.invoke('youtube:cmd', String(cmd), args.map((x) => (typeof x === 'number' || typeof x === 'boolean' ? x : String(x)))),
    onEvent: (cb) => {
      const fn = (_e, ev) => cb(ev && typeof ev === 'object' ? { type: String(ev.type || ''), data: ev.data === undefined ? null : ev.data } : { type: '', data: null });
      ipcRenderer.on('youtube:event', fn);
      return () => ipcRenderer.removeListener('youtube:event', fn);
    },
  },
  // Скачивание треков в папку на компьютере (src/main/downloads.js).
  // Офлайн-режим: треки сохраняются внутрь приложения в зашифрованном виде (yrmo://).
  off: {
    list: () => ipcRenderer.invoke('off:list'),
    save: (job) => ipcRenderer.invoke('off:save', job && typeof job === 'object' ? JSON.parse(JSON.stringify(job)) : null),
    remove: (ids) => ipcRenderer.invoke('off:remove', [].concat(ids || []).map(String)),
    clear: () => ipcRenderer.invoke('off:clear'),
  },
  dl: {
    start: (job) => ipcRenderer.invoke('dl:start', job && typeof job === 'object' ? JSON.parse(JSON.stringify(job)) : null),
    cancel: (id) => ipcRenderer.invoke('dl:cancel', String(id)),
    onProgress: (cb) => {
      const fn = (_e, p) => cb(p && typeof p === 'object' ? { id: String(p.id || ''), received: Number(p.received) || 0, total: Number(p.total) || 0, frac: Number(p.frac) || 0 } : null);
      ipcRenderer.on('dl:progress', fn);
      return () => ipcRenderer.removeListener('dl:progress', fn);
    },
    getDir: () => ipcRenderer.invoke('dl:get-dir'),
    chooseDir: () => ipcRenderer.invoke('dl:choose-dir'),
    resetDir: () => ipcRenderer.invoke('dl:reset-dir'),
    openDir: () => ipcRenderer.invoke('dl:open-dir'),
    show: (file) => ipcRenderer.invoke('dl:show', String(file || '')),
    open: (file) => ipcRenderer.invoke('dl:open', String(file || '')),
  },
  // Минусовка: модель, разделение на инструментал и вокал (src/main/karaoke.js).
  karaoke: {
    status: () => ipcRenderer.invoke('karaoke:model-status'),
    downloadModel: () => ipcRenderer.invoke('karaoke:download-model'),
    cancelModel: () => ipcRenderer.invoke('karaoke:cancel-model'),
    deleteModel: () => ipcRenderer.invoke('karaoke:delete-model'),
    stem: (job) => ipcRenderer.invoke('karaoke:stem', job && typeof job === 'object' ? JSON.parse(JSON.stringify(job)) : null),
    prepare: (job) => ipcRenderer.invoke('karaoke:prepare', job && typeof job === 'object' ? JSON.parse(JSON.stringify(job)) : null),
    cancel: (key) => ipcRenderer.invoke('karaoke:cancel', String(key || '')),
    deleteStem: (key) => ipcRenderer.invoke('karaoke:delete-stem', String(key || '')),
    cacheInfo: () => ipcRenderer.invoke('karaoke:cache-info'),
    clearCache: () => ipcRenderer.invoke('karaoke:clear-cache'),
    onModel: (cb) => {
      const fn = (_e, p) => cb(p && typeof p === 'object' ? {
        ready: !!p.ready, downloading: !!p.downloading, frac: Number(p.frac) || 0,
        received: Number(p.received) || 0, total: Number(p.total) || 0, error: String(p.error || ''), size: Number(p.size) || 0,
      } : null);
      ipcRenderer.on('karaoke:model', fn);
      return () => ipcRenderer.removeListener('karaoke:model', fn);
    },
    onProgress: (cb) => {
      const fn = (_e, p) => cb(p && typeof p === 'object' ? {
        key: String(p.key || ''), stage: String(p.stage || ''), frac: Number(p.frac) || 0,
        chunk: Number(p.chunk) || 0, total: Number(p.total) || 0,
      } : null);
      ipcRenderer.on('karaoke:progress', fn);
      return () => ipcRenderer.removeListener('karaoke:progress', fn);
    },
  },
  auth: {
    status: () => ipcRenderer.invoke('auth:status'),
    loginWindow: () => ipcRenderer.invoke('auth:login-window'),
    deviceStart: () => ipcRenderer.invoke('auth:device-start'),
    devicePoll: (deviceCode) => ipcRenderer.invoke('auth:device-poll', deviceCode),
    setToken: (token) => ipcRenderer.invoke('auth:set-token', token),
    logout: () => ipcRenderer.invoke('auth:logout'),
  },
  net: {
    getConfig: () => ipcRenderer.invoke('net:get-config'),
    setConfig: (cfg) => ipcRenderer.invoke('net:set-config', {
      mode: String((cfg && cfg.mode) || 'system'),
      proxy: String((cfg && cfg.proxy) || ''),
      secureDns: !(cfg && cfg.secureDns === false),
      yandexOnly: !!(cfg && cfg.yandexOnly),
    }),
    getProxy: () => ipcRenderer.invoke('net:get-proxy'),
    setProxy: (rules) => ipcRenderer.invoke('net:set-proxy', rules),
    diagnostics: () => ipcRenderer.invoke('net:diagnostics'),
  },
  // «Летающий текст» в отдельном окне поверх всех окон.
  overlay: {
    update: (st) => ipcRenderer.send('overlay:update', st && typeof st === 'object' ? {
      enabled: !!st.enabled,
      visible: !!st.visible,
      paused: !!st.paused,
      key: String(st.key || ''),
      lines: Array.isArray(st.lines) ? st.lines.map((x) => ({ t: Number(x && x.t), text: String((x && x.text) || ''), sub: String((x && x.sub) || '').slice(0, 500) })) : null,
      color: String(st.color || ''),
      background: !!st.background,
      size: String(st.size || ''),
      side: String(st.side || ''),
      playerH: Number(st.playerH) || 0,
      monitor: st.monitor === undefined || st.monitor === null || st.monitor === '' ? 'auto' : String(st.monitor),
    } : null),
    sync: (s) => ipcRenderer.send('overlay:sync', s && typeof s === 'object' ? {
      time: Number(s.time) || 0,
      at: Number(s.at) || 0,
      playing: !!s.playing,
      rate: Number(s.rate) || 1,
    } : null),
    displays: () => ipcRenderer.invoke('overlay:displays').then(overlayDisplays),
    onDisplays: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const fn = (_e, list) => cb(overlayDisplays(list));
      ipcRenderer.on('overlay:displays-changed', fn);
      return () => ipcRenderer.removeListener('overlay:displays-changed', fn);
    },
  },
  openExternal: (url) => ipcRenderer.invoke('shell:open', String(url)),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', String(text)),
  copyImage: (dataUrl) => ipcRenderer.invoke('clipboard:write-image', String(dataUrl || '')),
  smartPause: {
    set: (on) => ipcRenderer.invoke('smart-pause:set', !!on),
    status: () => ipcRenderer.invoke('smart-pause:status'),
    onLevel: (cb) => {
      const fn = (_e, d) => cb(d && typeof d === 'object' ? { peak: Number(d.peak) || 0, who: String(d.who || ''), stopped: !!d.stopped, error: String(d.error || '') } : { peak: 0, who: '' });
      ipcRenderer.on('smart-pause:level', fn);
      return () => ipcRenderer.removeListener('smart-pause:level', fn);
    },
  },
  services: {
    status: () => ipcRenderer.invoke('services:status'),
    connect: (name) => ipcRenderer.invoke('services:connect', String(name || '')),
    disconnect: (name) => ipcRenderer.invoke('services:disconnect', String(name || '')),
    library: (name, what, id) => ipcRenderer.invoke('services:library', String(name || ''), String(what || ''), id === undefined || id === null ? undefined : String(id)),
  },
  together: {
    pending: () => ipcRenderer.invoke('together:pending'),
    onJoin: (cb) => {
      const fn = (_e, code) => cb(String(code || ''));
      ipcRenderer.on('together:join', fn);
      return () => ipcRenderer.removeListener('together:join', fn);
    },
  },
  ocrImage: (dataUrl) => ipcRenderer.invoke('ocr:image', String(dataUrl || '')),
  yandexReview: (year, bounds) => ipcRenderer.invoke('yandex:open-review', Number(year) || 0, bounds && typeof bounds === 'object'
    ? { x: Number(bounds.x) || 0, y: Number(bounds.y) || 0, width: Number(bounds.width) || 0, height: Number(bounds.height) || 0 }
    : null),
  // Итоги Яндекса внутри окна: подготовка сессии, однократный вход по коду, размер и закрытие встроенной страницы.
  yandexReviewApi: {
    prepare: () => ipcRenderer.invoke('yandex:review-prepare'),
    codeStart: () => ipcRenderer.invoke('yandex:review-code-start'),
    codePoll: (code) => ipcRenderer.invoke('yandex:review-code-poll', String(code || '')),
    bounds: (b) => ipcRenderer.send('yandex:review-bounds', b && typeof b === 'object'
      ? { x: Number(b.x) || 0, y: Number(b.y) || 0, width: Number(b.width) || 0, height: Number(b.height) || 0 }
      : null),
    close: () => ipcRenderer.invoke('yandex:review-close'),
    reload: () => ipcRenderer.invoke('yandex:review-reload'),
    back: () => ipcRenderer.invoke('yandex:review-back'),
    onClosed: (cb) => {
      const fn = () => cb();
      ipcRenderer.on('yandex:review-closed', fn);
      return () => ipcRenderer.removeListener('yandex:review-closed', fn);
    },
  },
  saveImage: (dataUrl, name) => ipcRenderer.invoke('app:save-image', String(dataUrl || ''), String(name || '')),
  // Discord RPC — транслятор играющей песни (бета).
  discordRpc: {
    set: (cfg) => ipcRenderer.invoke('discord-rpc:set', cfg),
    activity: (a) => ipcRenderer.invoke('discord-rpc:activity', a),
    status: () => ipcRenderer.invoke('discord-rpc:status'),
  },
  readText: () => ipcRenderer.invoke('clipboard:read'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  openLogs: () => ipcRenderer.invoke('app:open-logs'),
  reportError: (where, message) => ipcRenderer.invoke('app:report-error', String(where || ''), String(message || '')),
});
