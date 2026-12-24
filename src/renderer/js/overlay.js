'use strict';

/*
 * Окно «летающего текста» поверх всех окон (см. src/main/overlay.js). Строки и отметки
 * времени приходят из главного окна; текущую строку окно находит само по часам: время
 * трека = время в отметке + сколько прошло с неё. Текущая строка — на 62 % высоты блока:
 * сверху видно пару прошлых строк, снизу — следующую.
 */
(function () {
  const api = window.yrmOverlay;
  const box = document.getElementById('fl');
  const stack = box.querySelector('.fl-stack');

  let lines = null;
  let els = [];
  let active = -2;
  let key = '';
  let visible = false;
  let sync = { time: 0, at: Date.now(), playing: false, rate: 1 };
  let raf = 0;

  const now = () => (sync.playing ? sync.time + ((Date.now() - sync.at) / 1000) * sync.rate : sync.time);

  function indexAt(time) {
    let i = -1;
    let lo = 0;
    let hi = (lines ? lines.length : 0) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= time) {
        i = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return i;
  }

  function el(text, sub) {
    const d = document.createElement('div');
    d.className = 'fl-line' + (text ? '' : ' gap') + (text && sub ? ' has-sub' : '');
    if (text && sub) {
      // Строка с подстрочником (перевод на язык интерфейса).
      const m = document.createElement('span');
      m.className = 'ly-main';
      m.textContent = text;
      const s = document.createElement('span');
      s.className = 'ly-sub';
      s.textContent = sub;
      d.append(m, s);
    } else {
      d.textContent = text || '♪';
    }
    return d;
  }

  function setLines(list) {
    lines = Array.isArray(list) && list.length ? list : null;
    active = -2;
    els = lines ? lines.map((x) => el(x.text, x.sub)) : [];
    stack.replaceChildren(...els);
    stack.style.transition = 'none';
    tick(true);
    void stack.offsetHeight;
    stack.style.transition = '';
  }

  function tick(force = false) {
    if (!lines || !els.length) return;
    const i = indexAt(now() + 0.15);
    if (i === active && !force) return;
    active = i;
    for (let k = 0; k < els.length; k++) {
      const e = els[k];
      e.classList.toggle('active', k === i);
      e.classList.toggle('past', k < i);
      e.classList.toggle('next', k === i + 1 || (i < 0 && k === 0));
      e.classList.toggle('far', k < i - 2 || k > i + 2);
    }
    place();
  }

  function place() {
    if (!els.length) return;
    const anchor = els[Math.max(0, active)];
    const H = box.clientHeight || 130;
    let y = H * 0.62 - (anchor.offsetTop + anchor.offsetHeight / 2);
    if (active < 0) y += anchor.offsetHeight; // до первой строки она ждёт снизу
    stack.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
  }

  function loop() {
    if (raf || !lines || !visible || !sync.playing) return;
    const frame = () => {
      raf = 0;
      tick();
      loop();
    };
    raf = requestAnimationFrame(frame);
  }

  function apply(st) {
    if (!st) return;
    const s = box.style;
    s.setProperty('--fl-size', `${Number(st.font) || 20}px`);
    s.setProperty('--box-h', `${Number(st.boxH) || 134}px`);
    s.setProperty('--pad', `${Number(st.pad) || 0}px`);
    s.setProperty('--lift', `${Number(st.lift) || 0}px`);
    s.setProperty('--fl-color', /^#[0-9a-f]{6}$/i.test(st.color || '') ? st.color : '#ffffff');
    box.dataset.side = st.side === 'left' ? 'left' : 'right';
    box.classList.toggle('with-bg', !!st.background);
    box.classList.toggle('paused', !!st.paused);
    if (Object.prototype.hasOwnProperty.call(st, 'lines')) {
      key = String(st.key || '');
      setLines(st.lines);
    }
    visible = !!(st.visible && lines);
    box.classList.toggle('show', visible);
    requestAnimationFrame(() => place());
    loop();
  }

  api.onState(apply);
  api.onSync((s) => {
    if (!s) return;
    sync = { time: Number(s.time) || 0, at: Number(s.at) || Date.now(), playing: !!s.playing, rate: Number(s.rate) > 0 ? Number(s.rate) : 1 };
    tick();
    loop();
  });
  window.addEventListener('resize', () => place());

  // Для проверок.
  window.__fl = {
    state: () => ({
      visible: visible && box.classList.contains('show'),
      lines: els.length,
      active,
      text: active >= 0 && els[active] ? els[active].textContent : '',
      color: box.style.getPropertyValue('--fl-color'),
      side: box.dataset.side,
      background: box.classList.contains('with-bg'),
      lift: parseFloat(box.style.getPropertyValue('--lift')) || 0,
      time: now(),
    }),
  };
})();
