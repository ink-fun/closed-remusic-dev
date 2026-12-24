'use strict';

/*
 * Только видимые эффекты главного окна. Звук, 8D, история прослушиваний,
 * Discord и отдельное окно текста намеренно не используют этот флаг.
 */
(function () {
  const V = window.V;
  let nativeHidden = false;
  let hidden = document.hidden;
  function sync() {
    const next = nativeHidden || document.hidden;
    document.body.classList.toggle('perf-hidden', next);
    if (hidden === next) return;
    hidden = next;
    V.bus.emit('perf:visibility', hidden);
  }
  V.perf = { get hidden() { return hidden; } };
  document.addEventListener('visibilitychange', sync);
  if (window.yrm && window.yrm.onWindowVisibility) {
    window.yrm.onWindowVisibility((visible) => {
      nativeHidden = !visible;
      sync();
    });
  }
  sync();
})();
