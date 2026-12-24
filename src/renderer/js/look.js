'use strict';

/*
 * Оформление: стиль интерфейса, шрифты, фон главного окна и хранилище своих картинок/шрифтов.
 * Картинки и файлы шрифтов лежат в IndexedDB (localStorage для них слишком мал) и подключаются
 * через blob:-ссылки. Шрифты Google Fonts грузятся по запросу, при недоступности — с зеркала.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;
  const body = document.body;

  // ---------- Файлы пользователя (IndexedDB) ----------

  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const r = indexedDB.open('yrm-files', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('files');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbPromise;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('files', mode);
      const req = fn(t.objectStore('files'));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const files = {
    put: (key, blob) => tx('readwrite', (st) => st.put(blob, key)),
    get: (key) => tx('readonly', (st) => st.get(key)),
    del: (key) => tx('readwrite', (st) => st.delete(key)),
  };
  const urls = new Map();
  async function fileUrl(key) {
    if (urls.has(key)) return urls.get(key);
    const blob = await files.get(key).catch(() => null);
    if (!blob) return null;
    const u = URL.createObjectURL(blob);
    urls.set(key, u);
    return u;
  }
  function dropUrl(key) {
    const u = urls.get(key);
    if (u) URL.revokeObjectURL(u);
    urls.delete(key);
  }

  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = h('input', { type: 'file', accept, style: { display: 'none' } });
      let done = false;
      const finish = (f) => {
        if (done) return;
        done = true;
        input.remove();
        resolve(f || null);
      };
      input.addEventListener('change', () => finish(input.files && input.files[0]));
      input.addEventListener('cancel', () => finish(null));
      document.body.append(input);
      input.click();
    });
  }

  /** Уменьшает большие картинки (до 2560 px по длинной стороне); GIF и небольшие файлы — как есть. */
  async function prepareImage(file) {
    if (!/^image\//.test(file.type || '') && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '')) {
      throw new Error('Это не картинка — выберите файл PNG, JPG, WebP или GIF');
    }
    if (file.size > 40 * 1024 * 1024) throw new Error('Файл больше 40 МБ — выберите картинку поменьше');
    if (/gif/i.test(file.type) && file.size <= 12 * 1024 * 1024) return file; // анимация сохраняется
    let bmp;
    try {
      bmp = await createImageBitmap(file);
    } catch {
      throw new Error('Не удалось открыть картинку');
    }
    const MAX = 2560;
    const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size <= 3 * 1024 * 1024) {
      bmp.close();
      return file;
    }
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(bmp.width * k));
    cv.height = Math.max(1, Math.round(bmp.height * k));
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close();
    return new Promise((resolve, reject) => cv.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось сохранить картинку'))), 'image/jpeg', 0.9));
  }

  /** Выбор своей картинки для слота ('main' — главное окно, 'fs' — полноэкранный режим). */
  async function pickImage(slot) {
    const f = await pickFile('image/*');
    if (!f) return false;
    try {
      const blob = await prepareImage(f);
      await files.put(`img:${slot}`, blob);
      dropUrl(`img:${slot}`);
      bus.emit('look:image', slot);
      return true;
    } catch (e) {
      ui.toast(e.message || 'Не удалось сохранить картинку', 'error');
      return false;
    }
  }
  async function clearImage(slot) {
    await files.del(`img:${slot}`).catch(() => {});
    dropUrl(`img:${slot}`);
    bus.emit('look:image', slot);
  }
  const imageUrl = (slot) => fileUrl(`img:${slot}`);

  // ---------- Шрифты ----------

  // Шрифты Google Fonts с кириллицей: [название, начертания].
  const GOOGLE_FONTS = [
    ['Montserrat', '400,500,600,700,800'],
    ['Inter', '400,500,600,700,800'],
    ['Manrope', '400,500,600,700,800'],
    ['Golos Text', '400,500,600,700,800'],
    ['Onest', '400,500,600,700,800'],
    ['Rubik', '400,500,600,700,800'],
    ['Nunito', '400,600,700,800'],
    ['Roboto', '400,500,700,900'],
    ['Open Sans', '400,600,700,800'],
    ['Raleway', '400,600,700,800'],
    ['Jost', '400,500,600,700'],
    ['Exo 2', '400,600,700,800'],
    ['Ubuntu', '400,500,700'],
    ['Fira Sans', '400,500,700,800'],
    ['Comfortaa', '400,600,700'],
    ['Unbounded', '400,600,700,800'],
    ['Oswald', '400,500,600,700'],
    ['Russo One', '400'],
    ['Tektur', '400,600,700,800'],
    ['Dela Gothic One', '400'],
    ['Rubik Mono One', '400'],
    ['Press Start 2P', '400'],
    ['Playfair Display', '400,600,700,800'],
    ['Lora', '400,600,700'],
    ['PT Serif', '400,700'],
    ['Merriweather', '400,700,900'],
    ['Yeseva One', '400'],
    ['Lobster', '400'],
    ['Pacifico', '400'],
    ['Caveat', '400,600,700'],
    ['Marck Script', '400'],
    ['Amatic SC', '400,700'],
    ['Neucha', '400'],
  ];
  const FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif';
  const fontLoads = new Map();

  function cssLink(href) {
    return new Promise((resolve) => {
      const link = h('link', { rel: 'stylesheet', href, crossorigin: 'anonymous' });
      link.addEventListener('load', () => resolve(true));
      link.addEventListener('error', () => {
        link.remove();
        resolve(false);
      });
      document.head.append(link);
    });
  }

  /** Подключает шрифт Google Fonts (или зеркало fonts.bunny.net). true — шрифт доступен. */
  function loadGoogleFont(family, weights) {
    const name = String(family || '').trim();
    if (!name) return Promise.resolve(false);
    const key = name.toLowerCase();
    if (fontLoads.has(key)) return fontLoads.get(key);
    const known = GOOGLE_FONTS.find(([f]) => f.toLowerCase() === key);
    const w = weights || (known ? known[1] : '400,500,600,700,800');
    const p = (async () => {
      const q = `${encodeURIComponent(name).replace(/%20/g, '+')}:${w}`;
      let ok = await cssLink(`https://fonts.googleapis.com/css?family=${q}&subset=cyrillic,cyrillic-ext,latin,latin-ext&display=swap`);
      if (!ok) ok = await cssLink(`https://fonts.bunny.net/css?family=${encodeURIComponent(key.replace(/\s+/g, '-'))}:${w}&display=swap`);
      if (!ok) return false;
      try {
        await Promise.race([document.fonts.load(`400 24px "${name}"`, 'Аа Aa'), ui.sleep(8000)]);
      } catch {
        /* ignore */
      }
      return true;
    })();
    fontLoads.set(key, p);
    p.then((ok) => {
      if (!ok) fontLoads.delete(key);
    });
    return p;
  }

  const fileFaces = new Map(); // slot -> FontFace
  async function loadFontFile(slot) {
    const name = `YRM Custom ${slot}`;
    if (fileFaces.has(slot)) return name;
    const blob = await files.get(`font:${slot}`).catch(() => null);
    if (!blob) return null;
    const face = new FontFace(name, await blob.arrayBuffer());
    await face.load();
    document.fonts.add(face);
    fileFaces.set(slot, face);
    return name;
  }

  async function pickFontFile(slot) {
    const f = await pickFile('.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2');
    if (!f) return null;
    try {
      if (f.size > 25 * 1024 * 1024) throw new Error('Файл шрифта больше 25 МБ');
      const face = new FontFace('YRM font check', await f.arrayBuffer());
      await face.load();
    } catch (e) {
      ui.toast(e && e.message && !/check/.test(e.message) ? e.message : 'Это не файл шрифта (нужен TTF, OTF, WOFF или WOFF2)', 'error');
      return null;
    }
    await files.put(`font:${slot}`, f);
    const old = fileFaces.get(slot);
    if (old) document.fonts.delete(old);
    fileFaces.delete(slot);
    return f.name.replace(/\.(ttf|otf|woff2?)$/i, '');
  }

  /** Установленные в системе шрифты (Local Font Access API). null — список недоступен. */
  async function localFonts() {
    if (typeof window.queryLocalFonts !== 'function') return null;
    try {
      const list = await window.queryLocalFonts();
      return [...new Set(list.map((f) => f.family))].sort((a, b) => a.localeCompare(b, 'ru'));
    } catch {
      return null;
    }
  }

  const quote = (f) => `"${String(f).replace(/["\\]/g, '')}"`;

  /** Описание шрифта → CSS font-family (или '' — шрифт по умолчанию). */
  async function fontFamily(spec, slot) {
    const f = spec || {};
    try {
      if (f.kind === 'google' && f.family) {
        loadGoogleFont(f.family);
        return `${quote(f.family)}, ${FONT_STACK}`;
      }
      if (f.kind === 'local' && f.family) return `${quote(f.family)}, ${FONT_STACK}`;
      if (f.kind === 'file') {
        const name = await loadFontFile(slot);
        return name ? `${quote(name)}, ${FONT_STACK}` : '';
      }
    } catch (e) {
      console.warn('font', e);
    }
    return '';
  }

  function fontLabel(spec) {
    const f = spec || {};
    if (f.kind === 'google' || f.kind === 'local') return f.family || 'Системный';
    if (f.kind === 'file') return f.family ? `Файл: ${f.family}` : 'Свой файл';
    if (f.kind === 'style') return 'Как в стиле интерфейса';
    return 'Системный';
  }

  // ---------- Стиль интерфейса ----------

  const STYLES = [
    { id: 'spotify', label: 'Spotify', hint: 'Как сейчас: тёмные панели и всё под рукой' },
    { id: 'yandex', label: 'Яндекс Музыка', hint: 'Как в приложении Яндекс Музыки: чёрный фон, скруглённые панели, жёлтые акценты' },
    { id: 'aurora', label: 'Аврора', hint: 'На любителя: стеклянные панели, цвет под обложку и плеер-островок' },
    { id: 'sunshine', label: 'Sunshine', hint: 'Меню из иконок, большая карточка, текст песни справа и круглая вращающаяся обложка' },
  ];
  // Шрифты, с которыми задуман стиль (если интернета нет — системный).
  const STYLE_FONTS = {
    yandex: { text: 'Golos Text', head: 'Unbounded' },
    aurora: { text: 'Manrope', head: 'Manrope' },
    sunshine: { text: 'Figtree', head: 'Figtree' },
  };

  function currentStyle() {
    const id = settings.get('uiStyle');
    return STYLES.some((s) => s.id === id) ? id : 'spotify';
  }

  async function applyStyle() {
    const id = currentStyle();
    for (const s of STYLES) body.classList.toggle(`style-${s.id}`, s.id === id);
    body.dataset.style = id;
    await applyUiFont();
    bus.emit('look:style', id);
  }

  async function applyUiFont() {
    const root = document.documentElement.style;
    const spec = settings.get('uiFont') || { kind: 'style' };
    const sf = STYLE_FONTS[currentStyle()];
    if (spec.kind === 'style' || !spec.kind) {
      if (sf) {
        loadGoogleFont(sf.text);
        if (sf.head !== sf.text) loadGoogleFont(sf.head);
        root.setProperty('--font', `${quote(sf.text)}, ${FONT_STACK}`);
        root.setProperty('--font-head', `${quote(sf.head)}, ${quote(sf.text)}, ${FONT_STACK}`);
      } else {
        root.removeProperty('--font');
        root.removeProperty('--font-head');
      }
      return;
    }
    const fam = await fontFamily(spec, 'ui');
    if (fam) {
      root.setProperty('--font', fam);
      root.setProperty('--font-head', fam);
    } else {
      root.removeProperty('--font');
      root.removeProperty('--font-head');
    }
  }

  // Акцент «под обложку» (используется стилем «Аврора» и летающим текстом).
  function applyDynamicAccent() {
    const c = V.color.ensureBright(V.color.cover() || '#b892ff', 0.3);
    const rgb = V.color.hexToRgb(c) || [184, 146, 255];
    const root = document.documentElement.style;
    root.setProperty('--dyn', c);
    root.setProperty('--dyn-rgb', rgb.join(', '));
  }

  // ---------- Фон главного окна ----------

  const MAIN_BG = [
    ['default', 'Стандартный'],
    ['color', 'Цвет'],
    ['image', 'Своя картинка'],
    ['cover', 'Обложка трека'],
    ['pulse', 'Пульсация'],
    ['anim', 'Живой'], // js/livebg.js
  ];
  const bg = { layer: null, fill: null, image: null, cover: null, dim: null };
  let detachPulse = null;
  let bgSeq = 0;

  function ensureBgLayer() {
    if (bg.layer) return;
    bg.layer = document.getElementById('bg-layer');
    if (!bg.layer) {
      bg.layer = h('div', { id: 'bg-layer', 'aria-hidden': 'true' });
      body.prepend(bg.layer);
    }
    bg.fill = h('div', { class: 'bg-fill' });
    bg.image = h('div', { class: 'bg-image' });
    bg.cover = h('img', { class: 'bg-cover', alt: '', draggable: 'false' });
    bg.cover.addEventListener('load', () => bg.cover.classList.add('loaded'));
    bg.dim = h('div', { class: 'bg-dim' });
    bg.layer.replaceChildren(bg.fill, bg.image, bg.cover, bg.dim);
  }

  function paintBgCover() {
    if (!bg.cover || body.dataset.bg !== 'cover') return;
    const t = V.player && V.player.current;
    const url = t ? ui.cover(ui.trackCover(t), 400) : '';
    if (bg.cover.dataset.src === url) return;
    bg.cover.dataset.src = url;
    bg.cover.classList.remove('loaded');
    if (url) bg.cover.src = url;
    else bg.cover.removeAttribute('src');
  }

  async function applyMainBg() {
    ensureBgLayer();
    const seq = ++bgSeq;
    const cfg = settings.get('mainBg') || {};
    const mode = MAIN_BG.some(([m]) => m === cfg.mode) ? cfg.mode : 'default';
    body.dataset.bg = mode;
    body.classList.toggle('bg-custom', mode !== 'default');
    if (mode === 'pulse') {
      if (!detachPulse) detachPulse = V.pulse.attach(document.getElementById('pulse-layer'), { color: V.pulse.color });
      body.classList.add('pulse-on');
    } else {
      if (detachPulse) detachPulse();
      detachPulse = null;
      body.classList.remove('pulse-on');
    }
    bg.layer.hidden = mode === 'default' || mode === 'pulse';
    bg.fill.style.background = mode === 'color' ? (ui.safeColor(cfg.color) || '#2b2140') : '';
    const blur = Math.max(0, Math.min(40, Number(cfg.blur) || 0));
    bg.image.style.filter = blur ? `blur(${blur}px)` : '';
    bg.image.style.inset = blur ? `-${blur * 2}px` : '';
    const dim = Math.max(0, Math.min(90, Number(cfg.dim) || 0)) / 100;
    bg.dim.style.opacity = String(mode === 'cover' ? Math.max(dim, 0.25) : dim);
    if (mode === 'image') {
      const url = await imageUrl('main');
      if (seq !== bgSeq) return;
      bg.image.style.backgroundImage = url ? `url("${url}")` : '';
      body.classList.toggle('bg-missing', !url);
      V.glass.panels(bg.layer, url, blur);
    } else {
      V.glass.panels(bg.layer, '');
      bg.image.style.backgroundImage = '';
      body.classList.remove('bg-missing');
    }
    paintBgCover();
  }

  // ---------- Запуск ----------

  function migrate() {
    // Версия 1.0: пульсация была отдельным переключателем.
    if (settings.get('pulse') === true) {
      if (!settings.has('mainBg')) settings.patch('mainBg', { mode: 'pulse' });
      settings.set('pulse', false);
    }
  }

  bus.on('settings', ({ key }) => {
    if (key === 'uiStyle') applyStyle();
    else if (key === 'uiFont') applyUiFont();
    else if (key === 'mainBg') applyMainBg();
  });
  bus.on('look:image', (slot) => {
    if (slot === 'main') applyMainBg();
  });
  bus.on('player:track', paintBgCover);
  bus.on('cover:color', applyDynamicAccent);

  V.look = {
    STYLES,
    MAIN_BG,
    GOOGLE_FONTS,
    FONT_STACK,
    files,
    fileUrl,
    pickImage,
    clearImage,
    imageUrl,
    pickFontFile,
    loadGoogleFont,
    localFonts,
    fontFamily,
    fontLabel,
    currentStyle,
    applyStyle,
    applyMainBg,
  };

  migrate();
  applyDynamicAccent();
  applyStyle();
  applyMainBg();
})();
