'use strict';

/*
 * Скрытый плеер Spotify: официальный iFrame API (open.spotify.com/embed/iframe-api/v1).
 * Команды приходят из главного процесса (src/main/spotify.js), состояние воспроизведения уходит обратно.
 */
(function () {
  const host = window.yrmHost;
  if (!host) return;
  const emit = (type, data) => {
    try {
      host.emit(type, data);
    } catch (e) {
      console.warn('emit', e);
    }
  };

  let api = null;
  let ctl = null;
  let creating = false;
  let ready = false;
  let uri = '';
  let started = false;
  let wantPlay = false;
  let startAt = 0;
  let readyTimer = 0;

  function startPlay() {
    if (!ctl || !wantPlay) return;
    if (!started) {
      started = true;
      ctl.play();
      if (startAt > 1) {
        const at = startAt;
        startAt = 0;
        setTimeout(() => ctl && ctl.seek(at), 900);
      }
    } else if (typeof ctl.resume === 'function') {
      ctl.resume();
    } else {
      ctl.togglePlay();
    }
  }

  function onReady() {
    ready = true;
    clearTimeout(readyTimer);
    emit('ready', { uri });
    startPlay();
  }

  function create(first) {
    if (creating || ctl || !api) return;
    creating = true;
    const el = document.getElementById('embed');
    api.createController(el, { uri: first, width: 400, height: 352 }, (c) => {
      ctl = c;
      creating = false;
      c.addListener('ready', onReady);
      c.addListener('playback_update', (e) => {
        const d = (e && e.data) || {};
        emit('update', {
          uri,
          playingURI: String(d.playingURI || ''),
          isPaused: !!d.isPaused,
          isBuffering: !!d.isBuffering,
          duration: Number(d.duration) || 0,
          position: Number(d.position) || 0,
        });
      });
      // Пока плеер создавался, могли выбрать другой трек.
      if (uri && uri !== first) c.loadUri(uri);
    });
  }

  function armReady() {
    clearTimeout(readyTimer);
    // Если плеер не сообщил о готовности — всё равно пробуем запустить.
    readyTimer = setTimeout(() => {
      if (ready) return;
      if (ctl) onReady();
      else armReady();
    }, 5000);
  }

  function run(cmd, a) {
    if (cmd === 'load') {
      uri = String(a[0] || '');
      startAt = Number(a[1]) || 0;
      wantPlay = a[2] !== false;
      started = false;
      ready = false;
      emit('loaded', { uri });
      armReady();
      if (ctl) ctl.loadUri(uri);
      else create(uri); // без API (ещё не загрузился) — создадим плеер, когда он будет готов
      return;
    }
    if (cmd === 'play') wantPlay = true;
    if (cmd === 'pause' || cmd === 'stop') wantPlay = false;
    if (!ctl) {
      if (cmd === 'seek') startAt = Math.max(0, Number(a[0]) || 0);
      return;
    }
    if (cmd === 'play') {
      if (ready) startPlay();
    } else if (cmd === 'pause' || cmd === 'stop') {
      try {
        ctl.pause();
      } catch {
        /* ignore */
      }
    } else if (cmd === 'seek') {
      const at = Math.max(0, Number(a[0]) || 0);
      if (!started) startAt = at;
      else ctl.seek(at);
    }
  }

  host.onCommand((cmd, args) => run(cmd, args));

  window.onSpotifyIframeApiReady = (IFrameAPI) => {
    api = IFrameAPI;
    emit('host-ready', null);
    if (uri) create(uri);
  };
  // iFrame API не загрузился (нет сети или Spotify недоступен).
  setTimeout(() => {
    if (!api) emit('error', { code: 'api-failed', message: 'Не удалось загрузить плеер Spotify — проверьте подключение' });
  }, 25000);
})();
