'use strict';

/*
 * «Атмосферы»: музыка как будто звучит в другом месте — за стенкой, в машине, из старого радио,
 * из телефона, под водой, с винила, в концертном зале. Тренд из TikTok, в плеерах такого нет.
 *
 * Цепочка Web Audio ставится в самый конец графа плеера (после громкости): player.graph.out → атмосфера →
 * выход. «Сила» смешивает обработанный и обычный звук. Работает для всего, что идёт через граф плеера
 * (Яндекс, SoundCloud, YouTube, свои файлы); полные треки Spotify играют в отдельном плеере — к ним нет.
 * Выбор хранится в настройке atmo: { id, mix }.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const PRESETS = [
    { id: 'off', name: 'Выкл', icon: 'close' },
    { id: 'wall', name: 'За стенкой', icon: 'door', hint: 'Как будто играет у соседей' },
    { id: 'car', name: 'В машине', icon: 'car', hint: 'Плотный бас, приглушённый верх' },
    { id: 'radio', name: 'Старое радио', icon: 'radio', hint: 'Узкая полоса, треск и лёгкий перегруз' },
    { id: 'phone', name: 'Из телефона', icon: 'phone', hint: 'Маленький динамик без баса' },
    { id: 'water', name: 'Под водой', icon: 'wave', hint: 'Глухо, плывёт и переливается' },
    { id: 'vinyl', name: 'Винил', icon: 'disc', hint: 'Треск пластинки и тёплый звук' },
    { id: 'hall', name: 'Концертный зал', icon: 'users', hint: 'Большое пространство и эхо' },
  ];
  const byId = Object.fromEntries(PRESETS.map((p) => [p.id, p]));

  const cfg = () => {
    const c = settings.get('atmo');
    const id = c && byId[c.id] ? c.id : 'off';
    const mix = c && Number.isFinite(Number(c.mix)) ? Math.max(10, Math.min(100, Number(c.mix))) : 100;
    return { id, mix };
  };

  // ---------- Строительные блоки ----------

  function filter(ctx, type, freq, q = 0.7, gain = 0) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.gain.value = gain;
    return f;
  }
  function gainNode(ctx, v) {
    const g = ctx.createGain();
    g.gain.value = v;
    return g;
  }
  function mono(ctx) {
    const g = ctx.createGain();
    g.channelCount = 1;
    g.channelCountMode = 'explicit';
    g.channelInterpretation = 'speakers';
    return g;
  }
  function shaper(ctx, k) {
    const ws = ctx.createWaveShaper();
    const n = 2048;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
    ws.curve = curve;
    ws.oversample = '2x';
    return ws;
  }
  const irCache = new Map();
  function reverb(ctx, seconds, decay = 3) {
    const key = `${ctx.sampleRate}:${seconds}:${decay}`;
    let buf = irCache.get(key);
    if (!buf) {
      const len = Math.floor(ctx.sampleRate * seconds);
      buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
      irCache.set(key, buf);
    }
    const conv = ctx.createConvolver();
    conv.buffer = buf;
    return conv;
  }
  /** Шум: hiss — ровное шипение, crackle — редкие щелчки пластинки. */
  function noise(ctx, kind, level) {
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        if (kind === 'crackle') {
          d[i] = Math.random() < 0.00035 ? (Math.random() * 2 - 1) * 0.9 : (Math.random() * 2 - 1) * 0.012;
        } else {
          d[i] = Math.random() * 2 - 1;
        }
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = gainNode(ctx, level);
    src.connect(g);
    src.start();
    return { src, out: g };
  }
  function lfo(ctx, rate, depth, param) {
    const o = ctx.createOscillator();
    o.frequency.value = rate;
    const g = gainNode(ctx, depth);
    o.connect(g).connect(param);
    o.start();
    return o;
  }
  /** Цепочка: последовательное соединение, возвращает [первый, последний]. */
  function chain(...nodes) {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return [nodes[0], nodes[nodes.length - 1]];
  }

  /** Обработка для пресета: { input, output, stop() }. */
  function build(ctx, id) {
    const input = ctx.createGain();
    const output = ctx.createGain();
    const stoppers = [];
    const addReverb = (sec, dec, wet) => {
      const rv = reverb(ctx, sec, dec);
      const g = gainNode(ctx, wet);
      input.connect(rv);
      rv.connect(g).connect(output);
    };
    switch (id) {
      case 'wall': {
        const [a, b] = chain(filter(ctx, 'lowpass', 360, 0.8), filter(ctx, 'peaking', 110, 1, 5), filter(ctx, 'lowpass', 900, 0.5), gainNode(ctx, 0.85));
        input.connect(a);
        b.connect(output);
        const rv = reverb(ctx, 0.7, 4);
        const lp = filter(ctx, 'lowpass', 500, 0.7);
        const g = gainNode(ctx, 0.22);
        input.connect(rv);
        chain(rv, lp, g, output);
        break;
      }
      case 'car': {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.ratio.value = 3;
        const [a, b] = chain(filter(ctx, 'lowshelf', 85, 0.7, 8), filter(ctx, 'peaking', 2400, 1, -4), filter(ctx, 'lowpass', 5200, 0.6), comp, gainNode(ctx, 0.9));
        input.connect(a);
        b.connect(output);
        addReverb(0.25, 5, 0.08);
        break;
      }
      case 'radio': {
        const [a, b] = chain(mono(ctx), filter(ctx, 'highpass', 480, 0.8), filter(ctx, 'lowpass', 3100, 0.9), filter(ctx, 'peaking', 1500, 1, 5), shaper(ctx, 6), gainNode(ctx, 0.55));
        input.connect(a);
        b.connect(output);
        const hiss = noise(ctx, 'hiss', 0.012);
        const bp = filter(ctx, 'bandpass', 2500, 0.6);
        hiss.out.connect(bp).connect(output);
        const crackle = noise(ctx, 'crackle', 0.35);
        crackle.out.connect(output);
        stoppers.push(hiss.src, crackle.src);
        break;
      }
      case 'phone': {
        const [a, b] = chain(mono(ctx), filter(ctx, 'highpass', 650, 0.9), filter(ctx, 'lowpass', 4200, 0.8), filter(ctx, 'peaking', 2000, 1.2, 7), shaper(ctx, 2.5), gainNode(ctx, 0.6));
        input.connect(a);
        b.connect(output);
        addReverb(0.18, 6, 0.06);
        break;
      }
      case 'water': {
        const lp = filter(ctx, 'lowpass', 520, 1.4);
        stoppers.push(lfo(ctx, 0.35, 180, lp.frequency));
        const delay = ctx.createDelay(0.05);
        delay.delayTime.value = 0.012;
        stoppers.push(lfo(ctx, 0.6, 0.004, delay.delayTime));
        const [a, b] = chain(delay, lp, filter(ctx, 'peaking', 180, 1, 4), gainNode(ctx, 0.95));
        input.connect(a);
        b.connect(output);
        const rv = reverb(ctx, 2.2, 2.5);
        const g = gainNode(ctx, 0.35);
        input.connect(rv);
        chain(rv, filter(ctx, 'lowpass', 600, 0.8), g, output);
        break;
      }
      case 'vinyl': {
        const delay = ctx.createDelay(0.05);
        delay.delayTime.value = 0.008;
        stoppers.push(lfo(ctx, 0.55, 0.0012, delay.delayTime)); // «плавание» скорости пластинки
        const [a, b] = chain(delay, filter(ctx, 'highpass', 40, 0.7), filter(ctx, 'highshelf', 6500, 0.7, -5), filter(ctx, 'peaking', 250, 0.8, 2), shaper(ctx, 0.6), gainNode(ctx, 0.92));
        input.connect(a);
        b.connect(output);
        const crackle = noise(ctx, 'crackle', 0.55);
        const hiss = noise(ctx, 'hiss', 0.004);
        crackle.out.connect(filter(ctx, 'highpass', 900, 0.7)).connect(output);
        hiss.out.connect(filter(ctx, 'bandpass', 6000, 0.5)).connect(output);
        stoppers.push(crackle.src, hiss.src);
        break;
      }
      case 'hall': {
        const [a, b] = chain(filter(ctx, 'highshelf', 7000, 0.7, -2), gainNode(ctx, 0.75));
        input.connect(a);
        b.connect(output);
        addReverb(3.2, 2.2, 0.55);
        break;
      }
      default:
        input.connect(output);
    }
    return {
      input,
      output,
      stop() {
        for (const s of stoppers) {
          try { s.stop(); } catch { /* ignore */ }
        }
        try { input.disconnect(); } catch { /* ignore */ }
        try { output.disconnect(); } catch { /* ignore */ }
      },
    };
  }

  // ---------- Подключение к плееру ----------

  let active = null; // { graph, id, fx, dry, wet }

  function detach() {
    if (!active) return;
    const { graph: g, fx, dry, wet } = active;
    active = null;
    try {
      g.out.disconnect();
      g.out.connect(g.ctx.destination);
    } catch (e) {
      console.warn('atmo: detach', e);
    }
    fx.stop();
    try { dry.disconnect(); } catch { /* ignore */ }
    try { wet.disconnect(); } catch { /* ignore */ }
  }

  function apply() {
    const { id, mix } = cfg();
    const p = V.player;
    if (id === 'off') {
      detach();
      bus.emit('atmo:changed', id);
      return;
    }
    if (!p || !p._ensureGraph || !p._ensureGraph()) return;
    const g = p.graph;
    if (!g || !g.out) return;
    if (active && active.graph === g && active.id === id) {
      active.dry.gain.setTargetAtTime(1 - mix / 100, g.ctx.currentTime, 0.05);
      active.wet.gain.setTargetAtTime(mix / 100, g.ctx.currentTime, 0.05);
      return;
    }
    detach();
    const fx = build(g.ctx, id);
    const dry = gainNode(g.ctx, 1 - mix / 100);
    const wet = gainNode(g.ctx, mix / 100);
    try {
      g.out.disconnect();
      g.out.connect(dry);
      g.out.connect(fx.input);
      fx.output.connect(wet);
      dry.connect(g.ctx.destination);
      wet.connect(g.ctx.destination);
      active = { graph: g, id, fx, dry, wet };
    } catch (e) {
      console.warn('atmo: attach', e);
      fx.stop();
      try { g.out.disconnect(); g.out.connect(g.ctx.destination); } catch { /* ignore */ }
    }
    bus.emit('atmo:changed', id);
  }

  bus.on('settings', ({ key }) => {
    if (key === 'atmo') apply();
  });
  bus.on('player:graph', () => {
    active = null;
    if (cfg().id !== 'off') apply();
  });
  // При запуске: если атмосфера была включена — подключить, как только появится граф.
  setTimeout(() => {
    if (cfg().id !== 'off') apply();
  }, 1500);

  // ---------- Раздел в окне «Закастомить звук» ----------

  function section() {
    const grid = h('div', { class: 'atmo-grid', role: 'radiogroup', 'aria-label': 'Атмосфера' });
    const mixWrap = h('div', { class: 'atmo-mix' });
    const mixInput = h('input', { type: 'range', class: 'range snd-range', min: '10', max: '100', step: '5', 'aria-label': 'Сила атмосферы' });
    const mixVal = h('span', { class: 'snd-range-val' });
    mixWrap.append(h('div', { class: 'snd-field-head' }, h('span', null, 'Сила'), mixVal), mixInput);
    const paint = () => {
      const c = cfg();
      grid.querySelectorAll('button').forEach((b) => {
        const on = b.dataset.id === c.id;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
      mixInput.value = String(c.mix);
      mixVal.textContent = `${c.mix}%`;
      mixInput.style.setProperty('--p', `${((c.mix - 10) / 90) * 100}%`);
      mixWrap.hidden = c.id === 'off';
    };
    for (const pr of PRESETS) {
      grid.append(h('button', {
        type: 'button',
        role: 'radio',
        class: 'atmo-chip',
        title: pr.hint || pr.name,
        dataset: { id: pr.id },
        onclick: (e) => {
          e.stopPropagation();
          settings.patch('atmo', { id: pr.id });
        },
      }, ui.icon(pr.icon, 18), h('span', null, pr.name)));
    }
    mixInput.addEventListener('input', ui.debounce(() => settings.patch('atmo', { mix: Number(mixInput.value) }), 60));
    mixInput.addEventListener('click', (e) => e.stopPropagation());
    const el = h('div', { class: 'atmo-section' },
      h('div', { class: 'atmo-head' }, ui.icon('door', 16), h('b', null, 'Атмосфера'), h('small', null, 'Где звучит музыка')),
      grid, mixWrap);
    paint();
    ui.live(el, 'settings', ({ key }) => {
      if (key === 'atmo') paint();
    });
    return el;
  }

  V.atmo = {
    PRESETS,
    section,
    apply,
    current: () => (active ? active.id : ''),
    set: (id) => settings.patch('atmo', { id: byId[id] ? id : 'off' }),
  };
})();
