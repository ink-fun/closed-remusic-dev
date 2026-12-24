'use strict';

// Скрытый плеер Spotify (host.html): команды из главного процесса и события обратно.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('yrmHost', {
  emit: (type, data) => ipcRenderer.send('spotify:host', String(type), data === undefined ? null : JSON.parse(JSON.stringify(data))),
  onCommand: (cb) => ipcRenderer.on('spotify:cmd', (_e, cmd, args) => cb(String(cmd), Array.isArray(args) ? args : [])),
});
