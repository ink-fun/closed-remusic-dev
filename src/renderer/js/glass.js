'use strict';

/*
 * Размытие, посчитанное один раз.
 *
 * CSS-фильтры blur() и backdrop-filter браузер считает заново на каждом кадре, пока на экране движется хоть
 * что-то: крутится обложка, прыгают полоски эквалайзера. Для неподвижной картинки это впустую, а кадров
 * съедает больше половины. Здесь картинка размывается один раз в маленький холст, дальше его просто растягивают.
 *  - soft()   — обложка на фоне полноэкранного плеера (fullscreen.js);
 *  - panels() — «стекло» панелей Sunshine над своей картинкой (look.js): холст виден только под панелями.
 */
(function () {
  const V = window.V;
  const { ui, bus } = V;
  const { h } = ui;

  /**
   * Картинка в холст с размытием. blur — в пикселях окна, box — размер, до которого холст растянут
   * (object-fit: cover), extra — остальные фильтры. Чужую картинку рисовать можно: пиксели мы не читаем.
   */
  function soft(canvas, img, { blur = 0, extra = '', box }) {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh || !box[0] || !box[1]) return false;
    // Чем сильнее размытие, тем меньше остаётся деталей и тем меньше нужен холст.
    const side = Math.min(Math.max(nw, nh), blur >= 24 ? 256 : 1600);
    const k = side / Math.max(nw, nh);
    const w = Math.max(1, Math.round(nw * k));
    const hgt = Math.max(1, Math.round(nh * k));
    canvas.width = w;
    canvas.height = hgt;
    const g = canvas.getContext('2d');
    g.imageSmoothingQuality = 'high';
    // Сначала без размытия: у краёв размытая картинка полупрозрачна, под ней не должно быть пусто.
    g.filter = extra || 'none';
    g.drawImage(img, 0, 0, w, hgt);
    if (blur > 0) {
      const scale = Math.max(box[0] / w, box[1] / hgt);
      g.filter = `blur(${(blur / scale).toFixed(2)}px) ${extra}`.trim();
      g.drawImage(img, 0, 0, w, hgt);
    }
    return true;
  }

  // ---------- Стекло панелей над своей картинкой ----------

  const HOSTS = ['content', 'side-panel', 'sidebar', 'player', 'topbar'];
  const PANELS = '#content, #side-panel, #sidebar .sun-rail, #player, #topbar .tb-search';
  const GLASS_BLUR = 30; // как у backdrop-filter панелей в remusic.css
  const st = { canvas: null, img: null, url: '', blur: 0, ro: null, mo: null, raf: 0, seq: 0 };

  // Место панели без учёта transform: пока она въезжает с анимацией, стекло сразу ждёт её на месте.
  function place(el) {
    let x = 0;
    let y = 0;
    for (let n = el; n; n = n.offsetParent) {
      x += n.offsetLeft + (n === el ? 0 : n.clientLeft);
      y += n.offsetTop + (n === el ? 0 : n.clientTop);
    }
    return [x, y, el.offsetWidth, el.offsetHeight];
  }

  function clip() {
    st.raf = 0;
    if (!st.canvas) return;
    const d = [...document.querySelectorAll(PANELS)].map((el) => {
      const [x, y, w, hgt] = place(el);
      if (!w || !hgt) return '';
      const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w / 2, hgt / 2);
      const arc = (dx, dy) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
      return `M${x + r} ${y}h${w - 2 * r}${arc(r, r)}v${hgt - 2 * r}${arc(-r, r)}h${2 * r - w}${arc(-r, -r)}v${2 * r - hgt}${arc(r, -r)}z`;
    }).join('');
    st.canvas.style.clipPath = d ? `path('${d}')` : 'inset(50%)';
  }
  const reclip = () => {
    if (!st.raf) st.raf = requestAnimationFrame(clip);
  };

  function paint() {
    if (!st.canvas || !st.img) return false;
    return soft(st.canvas, st.img, { blur: Math.hypot(GLASS_BLUR, st.blur), extra: 'saturate(1.2)', box: [innerWidth, innerHeight] });
  }
  const repaint = ui.debounce(paint, 250);
  const onResize = () => {
    reclip();
    repaint();
  };

  function off() {
    st.seq += 1;
    document.body.classList.remove('glass-baked');
    if (st.raf) cancelAnimationFrame(st.raf);
    st.raf = 0;
    if (st.ro) st.ro.disconnect();
    if (st.mo) st.mo.disconnect();
    if (st.canvas) st.canvas.remove();
    window.removeEventListener('resize', onResize);
    Object.assign(st, { canvas: null, img: null, url: '', ro: null, mo: null });
  }

  /** Своя картинка на фоне: url и её собственное размытие из настроек; пустой url — убрать стекло. */
  async function panels(layer, url, blur) {
    if (!url || V.isAndroid) {
      off();
      return;
    }
    if (st.url === url && st.canvas) {
      st.blur = blur;
      repaint();
      return;
    }
    off();
    const seq = st.seq;
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      return; // картинка не читается — остаётся обычное стекло
    }
    if (seq !== st.seq) return;
    Object.assign(st, { img, url, blur, canvas: h('canvas', { class: 'bg-glass', 'aria-hidden': 'true' }) });
    if (!paint()) {
      off();
      return;
    }
    layer.insertBefore(st.canvas, layer.querySelector('.bg-dim'));
    st.ro = new ResizeObserver(reclip);
    st.mo = new MutationObserver(reclip); // меню и поиск собираются заново при смене стиля и аккаунта
    for (const id of HOSTS) {
      const el = document.getElementById(id);
      if (!el) continue;
      st.ro.observe(el);
      if (id === 'sidebar' || id === 'topbar') st.mo.observe(el, { childList: true, subtree: id === 'topbar' });
    }
    window.addEventListener('resize', onResize);
    clip();
    document.body.classList.add('glass-baked');
  }
  bus.on('look:style', reclip);

  V.glass = { soft, panels };
})();
