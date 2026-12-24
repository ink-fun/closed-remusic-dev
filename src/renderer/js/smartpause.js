'use strict';

/*
 * «Умная пауза» (бета, Настройки → Бета-функции): заиграл звук в другом приложении — видео в браузере,
 * голос в Discord-звонке — и ReMusic приглушается (или встаёт на паузу). Стало тихо — музыка возвращается.
 * Уровни звука других приложений присылает главный процесс (src/main/smart-pause.js), здесь — решения.
 *
 *  - «Приглушать»: быстро (0,4 с) уходит в тишину до выбранного уровня и плавно возвращается через 1,6 с
 *    тишины — удобно для звонков, где люди говорят с паузами.
 *  - «Ставить на паузу»: пауза через 1,2 с чужого звука, продолжение через 3 с тишины. Если вы сами
 *    нажали «играть», пока звучит другое приложение, ReMusic вас не перебивает до следующей тишины.
 */
(function () {
  const V = window.V;
  const { bus, settings } = V;
  const SP = window.yrm && window.yrm.smartPause;

  const DEFAULTS = { on: false, mode: 'duck', level: 20 };
  const cfg = () => ({ ...DEFAULTS, ...(settings.get('smartPause') || {}) });
  const THRESHOLD = 0.012;

  const state = { activeSince: 0, silentSince: 0, active: false, who: '', pausedByUs: false, userOverride: false, status: null };

  function setActive(on, who) {
    if (state.active === on) return;
    state.active = on;
    const c = cfg();
    const p = V.player;
    if (!p) return;
    if (c.mode === 'pause') {
      if (on) {
        if (!p.paused && !state.userOverride) {
          state.pausedByUs = true;
          p.pause();
        }
      } else {
        state.userOverride = false;
        if (state.pausedByUs && p.paused && p.current) p.resume();
        state.pausedByUs = false;
      }
    } else {
      p.setDuck(on ? Math.max(0, Math.min(1, c.level / 100)) : 1);
    }
    bus.emit('smartpause:state', { active: on, who });
  }

  function onLevel(d) {
    const c = cfg();
    if (!c.on) return;
    if (d.stopped) {
      state.status = { running: false, error: d.error };
      setActive(false, '');
      bus.emit('smartpause:status', state.status);
      return;
    }
    const now = Date.now();
    const loud = d.peak > THRESHOLD;
    state.who = d.who || state.who;
    if (loud) {
      state.silentSince = 0;
      if (!state.activeSince) state.activeSince = now;
      const need = c.mode === 'pause' ? 1200 : 400;
      if (!state.active && now - state.activeSince >= need) setActive(true, d.who);
    } else {
      state.activeSince = 0;
      if (!state.silentSince) state.silentSince = now;
      const need = c.mode === 'pause' ? 3000 : 1600;
      if (state.active && now - state.silentSince >= need) setActive(false, '');
    }
  }

  async function apply() {
    if (!SP) return;
    const c = cfg();
    if (!c.on) {
      setActive(false, '');
      if (V.player && V.player.setDuck) V.player.setDuck(1);
    }
    try {
      state.status = await SP.set(c.on);
    } catch (e) {
      state.status = { supported: false, running: false, error: String(e && e.message || e) };
    }
    bus.emit('smartpause:status', state.status);
  }

  if (SP) {
    SP.onLevel(onLevel);
    bus.on('settings', ({ key }) => {
      if (key === 'smartPause') apply();
    });
    // Пользователь сам включил музыку, пока звучит другое приложение, — не мешаем ему.
    bus.on('player:state', () => {
      const p = V.player;
      if (p && !p.paused && state.active && cfg().mode === 'pause') {
        state.pausedByUs = false;
        state.userOverride = true;
      }
    });
    setTimeout(() => {
      if (cfg().on) apply();
    }, 2000);
  }

  V.smartPause = {
    available: () => !!SP && !V.isAndroid,
    cfg,
    state: () => ({ ...state }),
    status: () => state.status,
  };
})();
