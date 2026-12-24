'use strict';

/*
 * Свой профиль: имя и аватарка вместо имени и аватара аккаунта Яндекса (или «Гостя»).
 * Хранятся только на этом устройстве, отдельно для каждого аккаунта — в Яндексе ничего не меняется.
 */
(function () {
  const V = window.V;
  const { ui, bus, lib, C } = V;
  const { h } = ui;

  const STORE = 'yrm.profiles';
  const MAX_NAME = 32;
  const OUT = 256; // сторона сохранённой аватарки
  const VIEW = 216; // сторона окна кадрирования
  const MAX_ZOOM = 5;
  const MAX_FILE = 40 * 1024 * 1024;

  const read = () => {
    try {
      const v = JSON.parse(localStorage.getItem(STORE) || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  };
  const write = (all) => {
    try {
      localStorage.setItem(STORE, JSON.stringify(all));
      return true;
    } catch {
      return false;
    }
  };
  const keyOf = (acc) => (!acc ? '' : acc.guest ? 'guest' : acc.uid ? `u${acc.uid}` : '');
  /** Аккаунт без своего имени и аватарки. */
  const base = (acc) => (acc && acc._base) || acc;
  const own = (acc) => read()[keyOf(base(acc))] || null;
  const defaultName = (b) => (b && b.guest ? 'Гость' : (b && b.name) || 'Слушатель');

  /** Аккаунт с подставленными именем и аватаркой (оригинал — в неперечисляемом _base). */
  function decorate(acc) {
    const b = base(acc);
    if (!b) return b;
    const p = own(b);
    if (!p || (!p.name && !p.avatar)) return b;
    const out = { ...b, name: p.name || b.name, avatarUrl: p.avatar || b.avatarUrl, custom: true, customName: !!p.name };
    Object.defineProperty(out, '_base', { value: b, enumerable: false });
    return out;
  }

  function save(patch) {
    const b = base(lib.account);
    const k = keyOf(b);
    if (!k) return false;
    const all = read();
    const cur = { ...(all[k] || {}), ...patch };
    if (!cur.name) delete cur.name;
    if (!cur.avatar) delete cur.avatar;
    delete cur.at;
    if (cur.name || cur.avatar) all[k] = { ...cur, at: Date.now() };
    else delete all[k];
    if (!write(all)) {
      ui.toast('Не хватило места для аватарки — выберите картинку поменьше', 'error');
      return false;
    }
    lib.account = decorate(b);
    bus.emit('account', lib.account);
    return true;
  }

  // ---------- Окно «Имя и аватарка» ----------

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => (img.naturalWidth && img.naturalHeight ? resolve(img) : reject(new Error('empty')));
      img.onerror = () => reject(new Error('decode'));
      img.src = src;
    });
  }

  /** Кадрирование: перетаскивание, колесо, щипок и ползунок масштаба. */
  function cropper() {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const canvas = h('canvas', { class: 'pf-canvas', width: String(Math.round(VIEW * dpr)), height: String(Math.round(VIEW * dpr)), 'aria-label': 'Кадрирование аватарки' });
    const g = canvas.getContext('2d');
    const zoomIn = h('input', { class: 'range pf-zoom', type: 'range', min: '100', max: String(MAX_ZOOM * 100), step: '1', value: '100', 'aria-label': 'Масштаб' });
    const st = { img: null, zoom: 1, ox: 0, oy: 0, touched: false };
    const scale = () => (VIEW / Math.min(st.img.naturalWidth, st.img.naturalHeight)) * st.zoom;
    const clamp = () => {
      const s = scale();
      const mx = Math.max(0, (st.img.naturalWidth * s - VIEW) / 2);
      const my = Math.max(0, (st.img.naturalHeight * s - VIEW) / 2);
      st.ox = Math.max(-mx, Math.min(mx, st.ox));
      st.oy = Math.max(-my, Math.min(my, st.oy));
    };
    const drawTo = (ctx, side, bg) => {
      const s = scale();
      const k = side / VIEW;
      const w = st.img.naturalWidth * s;
      const hh = st.img.naturalHeight * s;
      if (bg) {
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, side, side);
      } else {
        ctx.clearRect(0, 0, side, side);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(st.img, (VIEW / 2 - w / 2 + st.ox) * k, (VIEW / 2 - hh / 2 + st.oy) * k, w * k, hh * k);
    };
    const draw = () => {
      if (st.img) drawTo(g, canvas.width);
    };
    const setZoom = (z) => {
      st.zoom = Math.max(1, Math.min(MAX_ZOOM, z));
      zoomIn.value = String(Math.round(st.zoom * 100));
      clamp();
      draw();
    };
    zoomIn.addEventListener('input', () => {
      st.touched = true;
      setZoom(Number(zoomIn.value) / 100);
    });
    canvas.addEventListener('wheel', (e) => {
      if (!st.img) return;
      e.preventDefault();
      st.touched = true;
      setZoom(st.zoom * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    const pts = new Map();
    let pinch = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (!st.img) return;
      canvas.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: st.zoom };
      }
      canvas.classList.add('dragging');
    });
    canvas.addEventListener('pointermove', (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev || !st.img) return;
      const cur = { x: e.clientX, y: e.clientY };
      pts.set(e.pointerId, cur);
      st.touched = true;
      if (pts.size >= 2 && pinch) {
        const [a, b] = [...pts.values()];
        setZoom(pinch.zoom * ((Math.hypot(a.x - b.x, a.y - b.y) || 1) / pinch.d));
        return;
      }
      const r = canvas.getBoundingClientRect();
      const k = r.width ? VIEW / r.width : 1;
      st.ox += (cur.x - prev.x) * k;
      st.oy += (cur.y - prev.y) * k;
      clamp();
      draw();
    });
    const up = (e) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (!pts.size) canvas.classList.remove('dragging');
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    return {
      canvas,
      zoomIn,
      get img() {
        return st.img;
      },
      get touched() {
        return st.touched;
      },
      set(img, touched) {
        st.img = img;
        st.zoom = 1;
        st.ox = 0;
        st.oy = 0;
        st.touched = !!touched;
        zoomIn.value = '100';
        draw();
      },
      clear() {
        st.img = null;
        st.touched = true;
      },
      /** Готовая аватарка: квадрат OUT×OUT в WebP (или JPEG, если WebP не поддерживается). */
      export() {
        const c = document.createElement('canvas');
        c.width = OUT;
        c.height = OUT;
        const ctx = c.getContext('2d');
        drawTo(ctx, OUT);
        let url = c.toDataURL('image/webp', 0.86);
        if (!url.startsWith('data:image/webp')) {
          drawTo(ctx, OUT, '#2b2b33');
          url = c.toDataURL('image/jpeg', 0.88);
        }
        return url;
      },
    };
  }

  function edit() {
    const b = base(lib.account);
    if (!b || !keyOf(b)) return;
    const p = own(b) || {};
    const crop = cropper();
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
    const name = h('input', { class: 'input pf-name', type: 'text', maxlength: String(MAX_NAME), placeholder: defaultName(b), 'aria-label': 'Имя', spellcheck: 'false', autocomplete: 'off' });
    name.value = p.name || '';
    const stage = h('div', { class: 'pf-stage' });
    const hint = h('div', { class: 'pf-hint muted' });
    const pick = ui.button('Выбрать фото', 'image', () => file.click());
    const zoomRow = h('div', { class: 'pf-zoom-row' }, h('span', { class: 'pf-zoom-ico', title: 'Отдалить' }, ui.icon('image', 14)), crop.zoomIn, h('span', { class: 'pf-zoom-ico', title: 'Приблизить' }, ui.icon('image', 20)));
    const drop = ui.button('Убрать фото', 'trash', () => {
      crop.clear();
      pending = false;
      paint();
    }, 'ghost');
    // Своя аватарка ещё загружается в окно кадрирования — до этого «Сохранить» её не трогает.
    let pending = !!p.avatar;
    const previewAcc = () => ({ name: name.value.trim() || defaultName(b), avatarUrl: b.avatarUrl });
    const paint = () => {
      if (crop.img) {
        stage.replaceChildren(crop.canvas);
        stage.classList.add('has-img');
        hint.textContent = V.isAndroid ? 'Передвиньте фото пальцем, масштаб — двумя пальцами или ползунком' : 'Передвиньте фото мышью, масштаб — колесом или ползунком';
      } else {
        stage.replaceChildren(C.avatar(previewAcc(), VIEW));
        stage.classList.remove('has-img');
        const how = V.isAndroid ? 'нажмите на круг, чтобы выбрать фото' : 'нажмите на круг или перетащите сюда картинку';
        hint.textContent = b.guest || !b.avatarUrl ? `PNG, JPG, WebP или GIF — ${how}` : `Сейчас — аватар Яндекса. Своё фото: ${how}`;
      }
      zoomRow.hidden = !crop.img;
      drop.hidden = !crop.img;
      pick.lastChild.textContent = crop.img ? 'Другое фото' : 'Выбрать фото';
    };
    const take = async (f) => {
      if (!f) return;
      if (f.type && !/^image\//.test(f.type)) {
        ui.toast('Это не картинка — подойдут PNG, JPG, WebP или GIF', 'error');
        return;
      }
      if (f.size > MAX_FILE) {
        ui.toast('Картинка слишком большая — до 40 МБ', 'error');
        return;
      }
      const url = URL.createObjectURL(f);
      try {
        crop.set(await loadImage(url), true);
        pending = false;
        paint();
      } catch {
        ui.toast('Не удалось открыть картинку — попробуйте PNG или JPG', 'error');
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    };
    file.addEventListener('change', () => {
      take(file.files && file.files[0]);
      file.value = '';
    });
    stage.addEventListener('click', () => {
      if (!crop.img) file.click();
    });
    stage.addEventListener('dragover', (e) => {
      e.preventDefault();
      stage.classList.add('drop');
    });
    stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
    stage.addEventListener('drop', (e) => {
      e.preventDefault();
      stage.classList.remove('drop');
      take(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
    });
    name.addEventListener('input', () => {
      if (!crop.img) paint();
    });
    const where = V.onThisDevice;
    const note = b.guest
      ? `Имя и аватарка хранятся только ${where}`
      : `Видны только в ReMusic ${where} — в аккаунте Яндекса ничего не меняется`;
    const body = h('div', { class: 'pf-body' },
      h('div', { class: 'pf-left' }, stage, zoomRow),
      h('div', { class: 'pf-right' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Имя'), name),
        h('div', { class: 'pf-actions' }, pick, drop),
        hint,
        h('p', { class: 'pf-note muted' }, note)),
      file);
    const actions = [];
    if (p.name || p.avatar) {
      actions.push({
        label: b.guest ? 'Сбросить' : 'Как в Яндексе',
        onClick: () => {
          if (save({ name: '', avatar: '' })) ui.toast(b.guest ? 'Имя и аватарка сброшены' : 'Вернули имя и аватар Яндекса');
        },
      });
    }
    actions.push({ label: 'Отмена' }, {
      label: 'Сохранить',
      primary: true,
      onClick: () => {
        let avatar = p.avatar || '';
        if (!crop.img) avatar = pending ? avatar : '';
        else if (crop.touched) {
          try {
            avatar = crop.export();
          } catch {
            ui.toast('Не удалось сохранить аватарку', 'error');
            return false;
          }
        }
        const n = name.value.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
        if (!save({ name: n && n !== b.name ? n : '', avatar })) return false;
        ui.toast('Профиль обновлён');
        return true;
      },
    });
    ui.modal({ title: 'Имя и аватарка', body, actions, width: 560, cls: 'modal-profile' });
    paint();
    if (p.avatar) {
      loadImage(p.avatar).then((img) => {
        if (pending && !crop.img) {
          crop.set(img, false);
          paint();
        }
      }).catch(() => {}).finally(() => {
        pending = false;
      });
    }
  }

  /** Аватарка, по нажатию на которую открывается окно «Имя и аватарка». */
  function avatarButton(acc, size) {
    return h('button', { type: 'button', class: 'pf-avatar-btn', title: 'Изменить имя и аватарку', 'aria-label': 'Изменить имя и аватарку', onclick: edit },
      C.avatar(acc, size), h('span', { class: 'pf-avatar-edit' }, ui.icon('pencil', Math.max(12, Math.round(size * 0.26)))));
  }

  /** Карточка аккаунта в настройках (обновляется после изменения профиля). */
  function card({ sub, badge, actions }) {
    const el = h('div', { class: 'account-card' });
    const paint = () => {
      const acc = lib.account || {};
      el.replaceChildren(
        avatarButton(acc, 56),
        h('div', { class: 'account-info' },
          h('div', { class: 'account-name' }, acc.name || defaultName(acc)),
          sub ? h('div', { class: 'muted' }, typeof sub === 'function' ? sub(acc) : sub) : null,
          badge ? badge(acc) : null),
        h('div', { class: 'account-actions' }, ui.button('Изменить', 'pencil', edit, 'ghost'), ...(actions ? actions(acc) : [])));
    };
    paint();
    ui.live(el, 'account', paint);
    return el;
  }

  V.profile = { decorate, base, edit, avatarButton, card, own: () => own(lib.account) };
})();
