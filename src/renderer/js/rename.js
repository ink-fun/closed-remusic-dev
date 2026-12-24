'use strict';

/*
 * Бета: «Настройка под себя» — любые надписи интерфейса можно переименовать.
 * Замена точная: текст (или подсказка title / aria-label / placeholder) целиком совпадает
 * с исходным названием. Названия из медиатеки (треки, альбомы, плейлисты, текст песен)
 * не трогаем. Исходный текст запоминается, поэтому всё легко вернуть как было.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  // Области с данными из медиатеки и служебные элементы — в них ничего не заменяем.
  const SKIP = [
    '.tr-main', '.tr-album', '.card-title', '.card-sub', '.sb-pl', '.pb-meta', '.q-meta', '.q-source',
    '.lyrics', '.ly-head', '.ly-foot', '.ph-title', '.ph-sub', '.ph-desc', '.ph-meta',
    '.fs-meta', '.fs-source', '.fs-lyrics', '#float-lyrics', '.wave-now', '.ym-wave-now',
    '.sb-user-name', '.tb-account-name', '.account-info', '.menu-header', '.rn-bar', '.rn-hl',
    '[data-no-rename]', 'script', 'style', 'textarea',
  ].join(', ');
  const ATTRS = ['title', 'aria-label', 'placeholder'];
  const MAX_LEN = 60;

  // Частые надписи — для быстрого выбора в настройках.
  const QUICK = [
    'Главная', 'Моя волна', 'Поиск', 'Радио', 'Чарт', 'Мне нравится', 'Коллекция', 'Плейлисты', 'Альбомы',
    'Исполнители', 'Ваши плейлисты', 'Настройки', 'Собрано для вас', 'Недавно понравившиеся', 'Ваша коллекция',
    'Новые релизы', 'Новые плейлисты', 'Очередь', 'Текст',
  ];

  let map = new Map();
  let on = false;
  let observer = null;
  const texts = new WeakMap(); // Text → { orig, shown }
  const attrs = new WeakMap(); // Element → { attr: { orig, shown } }

  function load() {
    const raw = settings.get('renames') || {};
    map = new Map();
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k).trim();
      const val = String(v === null || v === undefined ? '' : v).trim();
      if (key && key.length <= MAX_LEN && val && val !== key) map.set(key, val.slice(0, 80));
    }
    on = !!settings.get('renameEnabled') && map.size > 0;
  }

  const skipped = (el) => !el || !!el.closest(SKIP);

  function doText(node) {
    const v = node.nodeValue;
    const rec = texts.get(node);
    if (rec && v === rec.shown) return; // это наша же замена
    if (rec) texts.delete(node);
    if (!on || !v) return;
    const key = v.trim();
    if (!key || key.length > MAX_LEN) return;
    const rep = map.get(key);
    if (rep === undefined || skipped(node.parentElement)) return;
    const shown = v.replace(key, rep);
    texts.set(node, { orig: v, shown });
    node.nodeValue = shown;
  }

  function doAttrs(el) {
    let rec = attrs.get(el);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      const cur = rec && rec[a];
      if (cur && v === cur.shown) continue;
      if (cur) delete rec[a];
      if (!on || v === null) continue;
      const key = v.trim();
      const rep = key && key.length <= MAX_LEN ? map.get(key) : undefined;
      if (rep === undefined) continue;
      if (skipped(el)) return;
      if (!rec) {
        rec = {};
        attrs.set(el, rec);
      }
      const shown = v.replace(key, rep);
      rec[a] = { orig: v, shown };
      el.setAttribute(a, shown);
    }
  }

  const reject = { acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) };

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      doText(root);
      return;
    }
    if (root.nodeType !== 1) return;
    if (root.closest(SKIP)) return;
    doAttrs(root);
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, reject);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (n.nodeType === 3) doText(n);
      else doAttrs(n);
    }
  }

  function restoreAll() {
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = tw.currentNode; n; n = tw.nextNode()) {
      if (n.nodeType === 3) {
        const rec = texts.get(n);
        if (rec) {
          texts.delete(n);
          if (n.nodeValue === rec.shown) n.nodeValue = rec.orig;
        }
      } else if (n.nodeType === 1) {
        const rec = attrs.get(n);
        if (rec) {
          attrs.delete(n);
          for (const [a, x] of Object.entries(rec)) if (n.getAttribute(a) === x.shown) n.setAttribute(a, x.orig);
        }
      }
    }
  }

  function onMutations(list) {
    if (!on) return;
    for (const m of list) {
      if (m.type === 'childList') {
        for (const n of m.addedNodes) if (n.isConnected) walk(n);
      } else if (m.type === 'characterData') {
        doText(m.target);
      } else if (m.type === 'attributes') {
        if (!skipped(m.target)) doAttrs(m.target);
      }
    }
    observer.takeRecords();
  }

  function refresh() {
    if (observer) observer.disconnect();
    restoreAll();
    load();
    if (!on) return;
    walk(document.body);
    if (!observer) observer = new MutationObserver(onMutations);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  function setRename(orig, value) {
    const key = String(orig || '').trim();
    if (!key) return;
    const v = String(value || '').trim();
    const all = { ...(settings.get('renames') || {}) };
    if (!v || v === key) delete all[key];
    else all[key] = v.slice(0, 80);
    if (!settings.get('renameEnabled')) settings.set('renameEnabled', true);
    settings.set('renames', all);
  }

  /** Окно «Переименовать»: строка | '' (вернуть как было) | null (отмена). */
  function renameDialog(orig) {
    return new Promise((resolve) => {
      let result = null;
      const cur = (settings.get('renames') || {})[orig] || '';
      const input = h('input', { class: 'input', type: 'text', maxlength: '80', placeholder: orig, 'aria-label': 'Новое название' });
      input.value = cur || orig;
      const actions = [];
      if (cur) actions.push({ label: 'Вернуть как было', onClick: () => { result = ''; } });
      actions.push({ label: 'Отмена' }, {
        label: 'Сохранить',
        primary: true,
        onClick: () => {
          result = input.value.trim();
          return true;
        },
      });
      const m = ui.modal({
        title: 'Переименовать',
        cls: 'rn-dialog',
        body: h('div', { class: 'rn-dialog-body', 'data-no-rename': '' },
          h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Сейчас'), h('div', { class: 'rn-orig' }, orig)),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Новое название'), input),
          h('p', { class: 'field-hint' }, 'Заменится везде, где в интерфейсе встречается ровно такая надпись. Пустое поле — вернуть как было.')),
        actions,
        onClose: () => resolve(result),
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          m.box.querySelector('.btn-primary').click();
        }
      });
      setTimeout(() => {
        input.focus();
        input.select();
      }, 30);
    });
  }

  async function editText(orig) {
    const v = await renameDialog(orig);
    if (v === null) return false;
    setRename(orig, v);
    ui.toast(v && v !== orig ? `«${orig}» → «${v}»` : `Надпись «${orig}» возвращена`);
    return true;
  }

  // ---------- Выбор надписи прямо на экране ----------

  let picking = null;

  function findAt(x, y) {
    const target = document.elementFromPoint(x, y);
    if (!target || target.closest('.rn-bar, .rn-hl, #modal-root, #toast-root')) return null;
    const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    const node = range && range.startContainer;
    if (node && node.nodeType === 3 && node.nodeValue.trim() && node.parentElement && (target === node.parentElement || target.contains(node))) {
      const rr = document.createRange();
      rr.selectNodeContents(node);
      const rect = rr.getBoundingClientRect();
      if (x >= rect.left - 4 && x <= rect.right + 4 && y >= rect.top - 4 && y <= rect.bottom + 4) {
        return { kind: 'text', node, el: node.parentElement, rect };
      }
    }
    const tip = target.closest('[title], [aria-label], [placeholder]');
    if (tip && tip !== document.body) {
      const attr = ATTRS.find((a) => (tip.getAttribute(a) || '').trim());
      if (attr) return { kind: 'attr', el: tip, attr, rect: tip.getBoundingClientRect() };
    }
    return null;
  }

  function originalOf(f) {
    if (f.kind === 'text') {
      const rec = texts.get(f.node);
      return (rec ? rec.orig : f.node.nodeValue).trim();
    }
    const rec = attrs.get(f.el);
    return ((rec && rec[f.attr] ? rec[f.attr].orig : f.el.getAttribute(f.attr)) || '').trim();
  }

  function startPick() {
    if (picking) return;
    ui.closeMenu();
    const bar = h('div', { class: 'rn-bar', role: 'status' },
      ui.icon('pointer', 18),
      h('span', null, 'Нажмите на любую надпись, чтобы переименовать её'),
      h('kbd', null, 'Esc'),
      ui.button('Готово', 'check', () => stopPick(), 'primary'));
    const hl = h('div', { class: 'rn-hl', 'aria-hidden': 'true', hidden: true });
    document.body.append(bar, hl);
    document.body.classList.add('rn-picking');
    const free = (e) => !!(e.target && e.target.closest && e.target.closest('.rn-bar, #modal-root, #toast-root'));
    const move = (e) => {
      if (free(e)) {
        hl.hidden = true;
        return;
      }
      const f = findAt(e.clientX, e.clientY);
      if (!f) {
        hl.hidden = true;
        return;
      }
      const bad = skipped(f.el);
      hl.hidden = false;
      hl.classList.toggle('bad', bad);
      hl.dataset.label = bad ? 'Название из медиатеки' : f.kind === 'attr' ? `Подсказка: ${originalOf(f).slice(0, 40)}` : 'Переименовать';
      Object.assign(hl.style, {
        left: `${f.rect.left - 4}px`,
        top: `${f.rect.top - 3}px`,
        width: `${f.rect.width + 8}px`,
        height: `${f.rect.height + 6}px`,
      });
    };
    const click = (e) => {
      if (free(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const f = findAt(e.clientX, e.clientY);
      hl.hidden = true;
      if (!f) return;
      if (skipped(f.el)) {
        ui.toast('Это название из медиатеки — его не переименовать', 'error');
        return;
      }
      const orig = originalOf(f);
      if (!orig) return;
      if (orig.length > MAX_LEN) {
        ui.toast('Слишком длинная надпись — выберите название покороче', 'error');
        return;
      }
      editText(orig);
    };
    const block = (e) => {
      if (free(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const key = (e) => {
      if (e.key !== 'Escape' || document.querySelector('.modal-backdrop')) return;
      e.preventDefault();
      e.stopPropagation();
      stopPick();
    };
    const opts = { capture: true };
    window.addEventListener('pointermove', move, opts);
    window.addEventListener('click', click, opts);
    for (const ev of ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'dblclick', 'contextmenu', 'auxclick']) window.addEventListener(ev, block, opts);
    window.addEventListener('keydown', key, opts);
    picking = {
      off() {
        window.removeEventListener('pointermove', move, opts);
        window.removeEventListener('click', click, opts);
        for (const ev of ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'dblclick', 'contextmenu', 'auxclick']) window.removeEventListener(ev, block, opts);
        window.removeEventListener('keydown', key, opts);
        bar.remove();
        hl.remove();
        document.body.classList.remove('rn-picking');
      },
    };
    bus.emit('rename:pick', true);
  }

  function stopPick() {
    if (!picking) return;
    picking.off();
    picking = null;
    bus.emit('rename:pick', false);
  }

  bus.on('settings', ({ key }) => {
    if (key === 'renames' || key === 'renameEnabled') refresh();
  });

  V.rename = {
    QUICK,
    start: startPick,
    stop: stopPick,
    isPicking: () => !!picking,
    set: setRename,
    edit: editText,
    refresh,
    list: () => Object.entries(settings.get('renames') || {}),
    active: () => on,
  };

  refresh();
})();
