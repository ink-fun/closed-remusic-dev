'use strict';

/*
 * Скрытый веб-плеер нужен при паузе, но не после stop (сменили источник).
 * Небольшая отсрочка позволяет перелистывать треки без пересоздания окна.
 * Не привязано к видимости главного окна: играющий звук не останавливаем.
 */
function idlePlayer(release, delay = 15000) {
  let timer = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  return {
    cancel,
    command(cmd) {
      if (cmd === 'load' || cmd === 'play') cancel();
      if (cmd !== 'stop') return;
      cancel();
      timer = setTimeout(() => { timer = null; release(); }, delay);
      if (timer.unref) timer.unref();
    },
  };
}

module.exports = { idlePlayer };
