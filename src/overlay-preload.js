'use strict';

// Окно «летающего текста»: только приём строк и отметок времени от главного процесса.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('yrmOverlay', {
  onState: (fn) => ipcRenderer.on('overlay:state', (_e, st) => fn(st)),
  onSync: (fn) => ipcRenderer.on('overlay:sync', (_e, s) => fn(s)),
});
