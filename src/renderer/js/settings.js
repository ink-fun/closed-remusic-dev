'use strict';

/* Экран настроек: разделы с навигацией слева и живым применением изменений. */
(function () {
  const V = window.V;
  const { ui, lib, C, settings } = V;
  const { h } = ui;
  const { view, viewTitle } = V.viewHelpers;

  // ---------- Общие элементы ----------

  function group(id, title, ...rows) {
    return h('section', { class: 'settings-group', id: `set-${id}`, dataset: { cat: id } },
      h('h2', { class: 'settings-title' }, title),
      h('div', { class: 'settings-card' }, rows));
  }

  function row(title, hint, control, o = {}) {
    return h('div', { class: 'setting-row' + (o.sub ? ' setting-sub' : '') + (o.wide ? ' wide' : '') + (o.cls ? ` ${o.cls}` : '') },
      h('div', { class: 'setting-text' },
        title ? h('div', { class: 'setting-name' }, title) : null,
        hint ? h('div', { class: 'setting-hint' }, hint) : null),
      control ? h('div', { class: 'setting-control' }, control) : null);
  }

  const subhead = (text) => h('div', { class: 'settings-sub' }, text);
  const betaTag = () => h('span', { class: 'beta-tag' }, 'бета');
  const dyn = () => h('div', { class: 'set-dyn' });

  function slider({ min, max, step = 1, value, fmt = (v) => String(v), onChange, label }) {
    const input = h('input', { type: 'range', class: 'range set-range', min: String(min), max: String(max), step: String(step), 'aria-label': label || null });
    input.value = String(Number.isFinite(Number(value)) ? value : min);
    const out = h('span', { class: 'set-range-val' });
    const paint = () => {
      const v = Number(input.value);
      out.textContent = fmt(v);
      input.style.setProperty('--p', `${((v - min) / (max - min)) * 100}%`);
    };
    const commit = ui.debounce((v) => onChange(v), 120);
    input.addEventListener('input', () => {
      paint();
      commit(Number(input.value));
    });
    paint();
    return h('div', { class: 'set-slider' }, input, out);
  }

  const hex6 = (c, fallback) => {
    const s = ui.safeColor(c);
    if (!s) return fallback;
    if (s.length === 4) return `#${[...s.slice(1)].map((x) => x + x).join('')}`.toLowerCase();
    return s.slice(0, 7).toLowerCase();
  };

  function colorControl(value, onChange, swatches, fallback = '#2b2140') {
    const input = h('input', { type: 'color', class: 'set-color', 'aria-label': 'Свой цвет', title: 'Свой цвет' });
    input.value = hex6(value, fallback);
    const commit = ui.debounce((v) => onChange(v), 150);
    const sw = h('div', { class: 'set-swatches' }, swatches.map((c) => h('button', {
      type: 'button',
      class: 'set-swatch',
      style: { background: c },
      title: c,
      'aria-label': `Цвет ${c}`,
      dataset: { color: c },
      onclick: () => {
        input.value = c;
        onChange(c);
        paint();
      },
    })));
    const paint = () => sw.querySelectorAll('.set-swatch').forEach((b) => b.classList.toggle('active', b.dataset.color === input.value.toLowerCase()));
    input.addEventListener('input', () => {
      paint();
      commit(input.value);
    });
    paint();
    return h('div', { class: 'set-color-row' }, sw, h('label', { class: 'set-color-pick' }, input, h('span', null, 'Свой')));
  }

  function imageControl(slot) {
    const thumb = h('div', { class: 'set-thumb empty' }, ui.icon('image', 22));
    const del = ui.button('Убрать', 'trash', async () => {
      await V.look.clearImage(slot);
      paint();
    });
    const pick = ui.button('Выбрать картинку…', 'upload', async () => {
      if (await V.look.pickImage(slot)) paint();
    });
    const paint = async () => {
      const url = await V.look.imageUrl(slot);
      thumb.style.backgroundImage = url ? `url("${url}")` : '';
      thumb.classList.toggle('empty', !url);
      del.disabled = !url;
    };
    paint();
    return h('div', { class: 'set-image' }, thumb, pick, del);
  }

  function paletteControl(get, set, label) {
    const autoDot = h('span', { class: 'swatch-dot auto' });
    const paintAuto = () => {
      const c = V.color.cover();
      autoDot.style.background = c || '';
      autoDot.classList.toggle('has-color', !!c);
    };
    const pal = h('div', { class: 'pulse-palette', role: 'radiogroup', 'aria-label': label },
      V.pulse.PALETTE.map(({ id, label: name, color }) => h('button', {
        type: 'button',
        role: 'radio',
        class: 'pulse-swatch',
        dataset: { value: id },
        title: id === 'auto' ? 'Основной цвет обложки текущего трека' : name,
        onclick: () => {
          set(id);
          paint();
        },
      }, id === 'auto' ? autoDot : h('span', { class: 'swatch-dot', style: { background: color } }), h('span', null, name))));
    const paint = () => pal.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.value === (get() || 'auto');
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    paint();
    paintAuto();
    ui.live(autoDot, 'cover:color', paintAuto);
    return pal;
  }

  // ---------- Выбор шрифта ----------

  const SAMPLE = 'Съешь же ещё этих мягких французских булок';

  async function pickLocalFont() {
    const list = await V.look.localFonts();
    if (!list || !list.length) {
      return ui.promptDialog({ title: 'Установленный шрифт', label: 'Название шрифта, как оно записано в системе', placeholder: 'Например, Segoe UI', okLabel: 'Выбрать' });
    }
    return new Promise((resolve) => {
      let result = null;
      const search = h('input', { class: 'input', type: 'search', placeholder: `Поиск среди ${list.length} шрифтов`, 'aria-label': 'Поиск шрифта' });
      const box = h('div', { class: 'font-list', role: 'listbox', 'data-no-rename': true });
      let m = null;
      const render = () => {
        const q = search.value.trim().toLowerCase();
        const items = list.filter((f) => !q || f.toLowerCase().includes(q)).slice(0, 400);
        box.replaceChildren(...items.map((f) => h('button', {
          type: 'button',
          class: 'font-item',
          role: 'option',
          style: { fontFamily: `"${f.replace(/["\\]/g, '')}", system-ui` },
          onclick: () => {
            result = f;
            if (m) m.close();
          },
        }, f)));
        if (!items.length) box.append(h('div', { class: 'muted font-none' }, 'Ничего не нашлось'));
      };
      search.addEventListener('input', render);
      m = ui.modal({ title: 'Шрифт из системы', body: h('div', { class: 'font-dialog' }, search, box), width: 520, actions: [{ label: 'Отмена' }], onClose: () => resolve(result) });
      render();
    });
  }

  /** slot 'ui' — шрифт интерфейса (настройка uiFont), 'fs' — полноэкранного текста (fs.font). */
  function fontPicker(slot) {
    const allowStyle = slot === 'ui';
    const get = () => (slot === 'ui' ? settings.get('uiFont') : (settings.get('fs') || {}).font) || { kind: allowStyle ? 'style' : 'system' };
    const put = (spec) => (slot === 'ui' ? settings.set('uiFont', spec) : settings.patch('fs', { font: spec }));
    const sel = h('select', { class: 'select font-select', 'aria-label': 'Шрифт' });
    const sample = h('div', { class: 'font-sample', 'data-no-rename': true }, SAMPLE);
    if (slot === 'fs') sample.classList.add('big');
    const known = (fam) => V.look.GOOGLE_FONTS.some(([f]) => f === fam);
    const opt = (value, text) => h('option', { value }, text);
    const valueOf = (c) => (c.kind === 'system' || c.kind === 'style' ? `${c.kind}:` : `${c.kind}:${c.family || ''}`);
    const fill = async () => {
      const cur = get();
      sel.replaceChildren();
      if (allowStyle) sel.append(opt('style:', 'Как задумано стилем'));
      sel.append(opt('system:', 'Системный'));
      if (cur.kind === 'local' || cur.kind === 'file' || (cur.kind === 'google' && cur.family && !known(cur.family))) {
        sel.append(opt(valueOf(cur), V.look.fontLabel(cur)));
      }
      sel.append(h('optgroup', { label: 'Google Fonts (нужен интернет)' }, V.look.GOOGLE_FONTS.map(([f]) => opt(`google:${f}`, f))));
      sel.append(h('optgroup', { label: 'Другой шрифт' },
        opt('action:google', 'Другой из Google Fonts…'),
        opt('action:local', 'Установленный в системе…'),
        opt('action:file', 'Свой файл шрифта…')));
      sel.value = valueOf(cur);
      if (!sel.value) sel.value = allowStyle ? 'style:' : 'system:';
      const fam = cur.kind === 'style' ? '' : await V.look.fontFamily(cur, slot);
      sample.style.fontFamily = fam || '';
    };
    sel.addEventListener('change', async () => {
      const v = sel.value;
      const i = v.indexOf(':');
      const kind = v.slice(0, i);
      const fam = v.slice(i + 1);
      let spec = null;
      if (kind === 'action') {
        if (fam === 'google') {
          const name = await ui.promptDialog({ title: 'Шрифт из Google Fonts', label: 'Название шрифта, как на fonts.google.com', placeholder: 'Например, Roboto Slab', okLabel: 'Подключить' });
          if (name) {
            if (await V.look.loadGoogleFont(name)) spec = { kind: 'google', family: name };
            else ui.toast(`Не удалось загрузить шрифт «${name}» — проверьте название и интернет`, 'error');
          }
        } else if (fam === 'local') {
          const name = await pickLocalFont();
          if (name) spec = { kind: 'local', family: name };
        } else if (fam === 'file') {
          const name = await V.look.pickFontFile(slot);
          if (name) spec = { kind: 'file', family: name };
        }
      } else {
        spec = kind === 'system' || kind === 'style' ? { kind, family: '' } : { kind, family: fam };
      }
      if (spec) put(spec);
      fill();
    });
    fill();
    return h('div', { class: 'font-picker' }, sel, sample);
  }

  // ---------- Разделы ----------

  function accountGroup() {
    if (V.guest && V.guest.active()) return V.guest.settingsGroup({ group, row });
    const badge = (acc) => h('span', { class: 'badge' + (acc.hasPlus ? ' badge-plus' : '') }, acc.hasPlus ? 'Подписка Плюс активна' : 'Без подписки Плюс');
    const logout = () => [ui.button('Выйти', 'logout', () => V.logout(), 'danger')];
    if (V.profile) {
      const sub = (acc) => {
        const b = V.profile.base(acc) || {};
        const parts = [acc.customName && b.name && b.name !== acc.name ? `в Яндексе — ${b.name}` : '', b.login || ''].filter(Boolean);
        return parts.join(' · ') || null;
      };
      return group('account', 'Аккаунт', V.profile.card({ sub, badge, actions: logout }));
    }
    const acc = lib.account || {};
    return group('account', 'Аккаунт',
      h('div', { class: 'account-card' },
        C.avatar(acc, 56),
        h('div', { class: 'account-info' },
          h('div', { class: 'account-name' }, acc.name || 'Слушатель'),
          acc.login ? h('div', { class: 'muted' }, acc.login) : null,
          badge(acc)),
        ...logout()));
  }

  /** «Реверб на стыках»: выключатель + глубина и длина хвоста (видны, когда эффект включён). */
  function tailsRows() {
    const box = dyn();
    const fmtSec = (v) => `${String(Number(v).toFixed(1)).replace('.', ',').replace(',0', '')} с`;
    const paint = () => {
      const t = V.player.tails || { on: false, depth: 10, size: 3 };
      const rows = [row('Реверб на стыках', 'Концовка трека плавно растворяется в реверберации, а следующий трек вступает на её хвосте. То же при паузе и при переключении трека — звук уходит в хвост, а не обрывается',
        C.toggle(t.on, (v) => {
          V.player.setTails({ on: v });
          paint();
        }, 'Реверб на стыках'))];
      if (t.on) {
        rows.push(
          row('Глубина реверба', 'Насколько густым будет растворение концовки; 10% — деликатный хвост',
            slider({ min: 0, max: 60, step: 5, value: t.depth, fmt: (v) => `${v}%`, onChange: (v) => V.player.setTails({ depth: v }), label: 'Глубина реверба' }), { sub: true }),
          row('Длина хвоста', 'Сколько секунд реверб звучит после конца трека или паузы',
            slider({ min: 1, max: 6, step: 0.5, value: t.size, fmt: fmtSec, onChange: (v) => V.player.setTails({ size: v }), label: 'Длина хвоста' }), { sub: true }));
      }
      box.replaceChildren(...rows);
    };
    paint();
    return box;
  }

  function playbackGroup() {
    const eqState = h('span', null, V.player.eq.enabled ? 'Включён' : 'Выключен');
    ui.live(eqState, 'player:eq', () => { eqState.textContent = V.player.eq.enabled ? 'Включён' : 'Выключен'; });
    return group('playback', 'Воспроизведение',
      row('Качество звука', 'Для полных версий треков нужна подписка Плюс. Без потерь — экспериментальный режим.',
        C.select([
          ['lossless', 'Без потерь (FLAC)'],
          ['high', 'Высокое — 320 кбит/с'],
          ['normal', 'Обычное — 192 кбит/с'],
          ['low', 'Экономное — AAC 64 кбит/с'],
        ], settings.get('quality'), (v) => {
          settings.set('quality', v);
          ui.toast('Качество изменится со следующего трека');
        }, 'Качество звука')),
      row('Эквалайзер', eqState, ui.button('Настроить', 'sliders', () => V.panels.openEq())),
      tailsRows(),
      lib.account && lib.account.guest ? null : row('Передавать статистику прослушиваний', 'Помогает Моей волне и рекомендациям точнее подстраиваться под вас',
        C.toggle(settings.get('reportPlays'), (v) => settings.set('reportPlays', v), 'Передавать статистику прослушиваний')));
  }

  function downloadsGroup() {
    const D = window.yrm && window.yrm.dl;
    if (!V.downloads || !V.downloads.available() || !D) return null;
    const menuHint = V.isAndroid ? '«⋯» у трека, альбома или плейлиста' : '«⋯» у трека, альбома или плейлиста (или правый клик)';
    const rows = [
      row('Как скачать', `${menuHint} → «Скачать» или кнопка со стрелкой в шапке альбома и плейлиста. В файл записываются название, исполнители, альбом и обложка. Подменённый трек скачивается с той площадки, откуда звучит`, null, { wide: true, cls: 'set-dl-info' }),
      row('Качество', 'Полные треки Яндекс Музыки — только с подпиской Плюс. FLAC есть не у всех треков: если его нет, скачается MP3 320 кбит/с',
        C.select([
          ['high', 'MP3 — 320 кбит/с'],
          ['lossless', 'Без потерь (FLAC), если есть'],
        ], settings.get('dlQuality') === 'lossless' ? 'lossless' : 'high', (v) => settings.set('dlQuality', v), 'Качество скачивания')),
    ];
    if (V.isAndroid || !D.chooseDir) {
      rows.push(row('Папка', 'Музыка/Yandex ReMusic во внутренней памяти — файлы видны в любом плеере и в «Файлах»', null));
    } else {
      const path = h('span', { class: 'set-dl-path' }, '…');
      const reset = ui.button('По умолчанию', 'rotateCcw', async () => paint(await D.resetDir()), 'ghost');
      const paint = (r) => {
        if (!r) return;
        path.textContent = r.dir;
        path.title = r.dir;
        reset.hidden = !r.custom;
      };
      D.getDir().then(paint).catch(() => {});
      rows.push(row('Папка', path,
        h('div', { class: 'set-dl-btns' },
          ui.button('Открыть', 'folder', () => D.openDir()),
          ui.button('Изменить…', 'pencil', async () => paint(await D.chooseDir())),
          reset), { cls: 'set-dl-dir' }));
    }
    return group('downloads', 'Скачивание', ...rows);
  }

  function offlineGroup() {
    const O = V.offline;
    if (!O || !O.available()) return null;
    const stats = h('span', { class: 'set-off-stats' }, '…');
    const clearBtn = ui.button('Удалить все', 'trash', () => O.clearAll(), 'ghost');
    const paint = () => {
      const s = O.stats();
      stats.textContent = s.count ? `${ui.tracksCount(s.count)} · ${O.fmtSize(s.bytes)}` : 'Пока ничего не сохранено';
      clearBtn.disabled = !s.count;
    };
    paint();
    O.refresh().then(paint);
    const off = V.bus.on('offline:changed', () => {
      if (!stats.isConnected && typeof off === 'function') off();
      else paint();
    });
    const menuHint = V.isAndroid ? '«⋯» у трека, альбома или плейлиста' : '«⋯» у трека, альбома или плейлиста (или правый клик)';
    const q = O.quality();
    const qHint = h('span', null, (O.QUALITIES.find(([k]) => k === q) || [])[2] || '');
    return group('offline', 'Офлайн',
      row('Как сохранить', `${menuHint} → «Сохранить офлайн» или кнопка с диском в шапке альбома и плейлиста. Треки сохраняются внутри приложения в зашифрованном виде — их можно слушать без интернета, но нельзя скопировать в другой плеер. Чтобы получить обычный файл, используйте «Скачать»`, null, { wide: true, cls: 'set-dl-info' }),
      row('Качество офлайн-треков', qHint,
        C.select(O.QUALITIES.map(([k, label]) => [k, label]), q, (v) => {
          settings.set('offlineQuality', v);
          qHint.textContent = (O.QUALITIES.find(([k]) => k === v) || [])[2] || '';
          ui.toast('Новое качество — для следующих сохранённых треков');
        }, 'Качество офлайн-треков')),
      row('Играть сохранённые треки с устройства', 'Даже когда есть интернет: быстрее, без трафика. Выключите, чтобы при наличии сети всегда играл поток в качестве из «Воспроизведения»',
        C.toggle(settings.get('offlinePrefer') !== false, (v) => settings.set('offlinePrefer', v), 'Играть сохранённые треки с устройства')),
      row('Сохранено', stats, h('div', { class: 'set-dl-btns' },
        ui.button('Открыть', 'hardDrive', () => V.go('/offline')),
        clearBtn)));
  }

  function sourcesGroup() {
    const R = V.replace;
    const guestMode = !!(V.guest && V.guest.active());
    const cfg = () => settings.get('replace') || {};
    const box = dyn();
    const menuHint = V.isAndroid ? '«⋯» у трека или на экране плеера' : '«⋯» у трека или в плеере (или правый клик)';
    const reload = () => {
      const cur = V.player.current;
      if (cur && !cur.external && (guestMode || cur.available === false || (R && R.mapping(cur)))) V.player.reloadStream();
    };
    const render = () => {
      const c = cfg();
      const src = R ? R.source() : 'off';
      const n = R ? R.count() : 0;
      const rows = [];
      if (src === 'spotify' && !(V.spotify && V.spotify.full())) {
        rows.push(h('div', { class: 'ext-note' }, ui.icon('info', 18), h('span', null, V.spotify && V.spotify.available()
          ? 'Без входа в аккаунт Spotify (ниже) ReMusic берёт из Spotify название, обложку и длительность, а звук ищет на SoundCloud. Если там трека нет — сыграет 30-секундный фрагмент.'
          : 'Полные треки Spotify защищены DRM. Поэтому из Spotify ReMusic берёт название, обложку и длительность, а звук ищет на SoundCloud. Если там трека нет — сыграет 30-секундный фрагмент.')));
      }
      if (src === 'youtube') {
        rows.push(h('div', { class: 'ext-note' }, ui.icon('info', 18), h('span', null, 'Звук берётся из видео YouTube. Иногда YouTube просит подтвердить, что вы не робот, — тогда трек не включится; выберите другую замену через «Подменить трек…».')));
      }
      if (src === 'soundcloud' || src === 'spotify') {
        const name = R.NAMES[src];
        rows.push(row('Раздел «Нет в Яндекс Музыке»', `На странице исполнителя — треки, которых нет в Яндексе, но есть на ${name}${src === 'spotify' ? ', и треки, которые в Яндексе, похоже, переименованы' : ''}. Повторы и ремиксы скрываются`,
          C.toggle(c.missing !== false, (v) => settings.patch('replace', { missing: v }), 'Раздел «Нет в Яндекс Музыке»'), { sub: true }));
      }
      rows.push(row('Подменённые треки', n ? `Сейчас подменено: ${ui.count(n, 'трек', 'трека', 'треков')}. Свои файлы хранятся ${V.onThisDevice}` : 'Пока ничего не подменено',
        n ? ui.button('Сбросить все', 'rotateCcw', async () => {
          const ok = await ui.confirmDialog({ title: 'Сбросить все подмены?', text: 'Все треки снова будут звучать из Яндекс Музыки, добавленные файлы удалятся. Недоступные ReMusic подберёт заново, если включена автоподмена.', okLabel: 'Сбросить' });
          if (!ok) return;
          R.forgetAll();
          if (V.player.current) V.player.reloadStream();
          ui.toast('Подмены сброшены');
        }) : null, { sub: true, cls: 'set-rep-count' }));
      // Подмены сообщества (community.js): общий список в открытом репозитории GitHub.
      if (V.community) {
        const cc = V.community.cfg();
        const st = V.community.status();
        rows.push(row(h('span', { class: 'set-sp-name' }, ui.icon('users', 16), 'Подмены сообщества'),
          `Общий список «что на что подменять» из ${V.community.REPO} на GitHub — подмены работают у всех сразу. Ваши подмены важнее. ${cc.on ? (st.error ? `Не загрузился: ${st.error}` : st.count ? `Загружено: ${ui.count(st.count, 'подмена', 'подмены', 'подмен')}` : 'Список пока пуст') : ''}`.trim(),
          C.toggle(cc.on, (v) => settings.patch('community', { on: v }), 'Подмены сообщества'), { sub: true, cls: 'set-community' }));
        if (cc.on) {
          rows.push(row('', 'Предложить свою: подмените трек, затем «⋯» → «Предложить подмену для всех»',
            h('div', { style: 'display:flex; gap:8px; flex-wrap:wrap;' },
              ui.button('Обновить', 'refresh', () => V.community.refresh(true).then(render)),
              ui.button('Список на GitHub', 'external', () => window.yrm.openExternal(`https://github.com/${V.community.REPO}/blob/main/replacements.txt`))),
            { sub: true, wide: true }));
        }
      }
      box.replaceChildren(...rows);
    };
    ui.live(box, 'community:rules', render);
    ui.live(box, 'replace:changed', render);
    ui.live(box, 'spotify:status', render);
    render();
    return group('sources', 'Другие платформы',
      row('Подмена треков', `Любой трек можно заменить: другой версией из Яндекс Музыки, треком SoundCloud, Spotify или YouTube, своим файлом или ссылкой — ${menuHint} → «Подменить трек…». Ручная подмена работает всегда`, null, { wide: true, cls: 'set-rep-info' }),
      row(guestMode ? 'Откуда звучат треки' : 'Автоподмена недоступных', guestMode
        ? 'Гостевой режим: звук каждого трека Яндекс Музыки ReMusic находит на выбранной платформе. Подобранную версию можно поменять в том же меню'
        : 'Если трека нет в Яндекс Музыке, ReMusic сам найдёт его на выбранной платформе и включит. Подобранную версию можно поменять в том же меню',
        C.segmented([...(guestMode ? [] : [['off', 'Выкл']]), ['soundcloud', 'SoundCloud'], ['spotify', 'Spotify'], ['youtube', 'YouTube']], R ? R.source() : 'off', (v) => {
          settings.patch('replace', v === 'off' ? { source: 'off' } : { source: v, auto: true });
          render();
          reload();
        }, 'Автоподмена недоступных'), { wide: true, cls: 'set-rep-source' }),
      box,
      spotifyRows(),
      youtubeRows(),
      row('Тексты песен', 'Откуда брать тексты. «Без Яндекса» — только открытые базы LRCLIB и NetEase. Базу можно выбрать и для отдельного трека: кнопка «Текст: …» под текстом',
        C.select([
          ['external', 'Без Яндекса'],
          ['fallback', 'Яндекс — запасной'],
          ['yandex', 'Сначала Яндекс'],
        ], settings.get('lyricsSource') || 'external', (v) => settings.set('lyricsSource', v), 'Тексты песен'), { cls: 'set-lyrics-source' }),
      V.lyricsTr ? row('Перевод текстов', 'Под строками песни — перевод на язык интерфейса (Google Translate, нужен интернет). Песни на этом языке не переводятся. Переключается и кнопкой «Перевод» у текста',
        C.toggle(V.lyricsTr.prefs().translate, (v) => settings.set('lyricsTranslate', v), 'Перевод текстов'), { cls: 'set-lyrics-tr' }) : null,
      V.lyricsTr ? row('Латиница', 'Русские и украинские тексты — латинскими буквами, чтобы было легче подпевать. Работает без интернета',
        C.toggle(V.lyricsTr.prefs().latin, (v) => settings.set('lyricsLatin', v), 'Латиница'), { cls: 'set-lyrics-lat' }) : null);
  }

  /** Аккаунт Spotify: полные треки через встроенный плеер Spotify (только на компьютере). */
  function spotifyRows() {
    const S = V.spotify;
    if (!S || !S.available()) return null;
    const box = dyn();
    let busy = false;
    const render = () => {
      const st = S.state;
      const c = settings.get('replace') || {};
      const rows = [];
      const act = st.loggedIn
        ? ui.button('Выйти', 'logout', async () => {
          busy = true;
          render();
          try {
            await S.logout();
            ui.toast('Вы вышли из Spotify');
          } catch (e) {
            ui.toast(e.message, 'error');
          }
          busy = false;
          render();
        })
        : ui.button('Войти', 'spotify', async () => {
          busy = true;
          render();
          try {
            const r = await S.login();
            if (r.loggedIn) ui.toast('Spotify подключён: подменённые треки Spotify будут звучать полностью');
          } catch (e) {
            ui.toast(e.message, 'error');
          }
          busy = false;
          render();
        }, 'primary');
      if (busy) act.disabled = true;
      rows.push(row(h('span', { class: 'set-sp-name' }, ui.icon('spotify', 16), 'Аккаунт Spotify', betaTag()),
        st.loggedIn
          ? 'Вы вошли. Треки, подменённые на Spotify, звучат полностью — через встроенный плеер Spotify'
          : 'Войдите, чтобы треки, подменённые на Spotify, звучали полностью (обычно нужна подписка Premium). Без входа звук берётся с SoundCloud',
        act, { cls: 'set-sp-account' }));
      if (st.loggedIn) {
        rows.push(row('Полный звук из Spotify', 'Выключите, если плеер Spotify работает плохо, — звук снова будет браться с SoundCloud. Эквалайзер к трекам Spotify не применяется',
          C.toggle(c.spotifyFull !== false, (v) => settings.patch('replace', { spotifyFull: v }), 'Полный звук из Spotify'), { sub: true }));
      }
      let warn = '';
      if (!st.engine) warn = 'Эта сборка приложения без модуля защиты звука Widevine — полные треки Spotify в ней не включатся. Установите ReMusic через установщик.';
      else if (st.drm === 'failed') warn = 'Модуль защиты звука Widevine не загрузился (нужен интернет при первом запуске) — полные треки Spotify пока недоступны. Перезапустите приложение.';
      else if (st.loggedIn && st.degraded) warn = (S.DEGRADED && S.DEGRADED[st.degraded]) || 'Плеер Spotify не смог включить трек. Звук берём с SoundCloud.';
      if (warn) {
        rows.push(h('div', { class: 'ext-note warn' }, ui.icon('info', 18), h('span', null, warn),
          st.engine && st.loggedIn && st.degraded ? ui.button('Попробовать снова', 'rotateCcw', () => {
            S.retry();
            const cur = V.player.current;
            if (cur && V.player.stream && V.player.stream.extSource === 'spotify') V.player.reloadStream();
          }) : null));
      }
      box.replaceChildren(...rows);
    };
    ui.live(box, 'spotify:status', render);
    render();
    S.refresh();
    return box;
  }

  /** YouTube: проверка «Я не робот» (когда YouTube не отдаёт звук напрямую). */
  function youtubeRows() {
    const Y = V.youtube;
    if (!Y || !Y.available()) return null;
    const box = dyn();
    let st = { signedIn: false, cookies: false };
    let busy = false;
    const render = () => {
      const open = ui.button('Открыть YouTube', 'youtube', async () => {
        busy = true;
        render();
        try {
          const r = await Y.verify('');
          if (r.passed) ui.toast('YouTube открылся без проверки — ролики будут играть');
        } catch (e) {
          ui.toast(e.message, 'error');
        }
        busy = false;
        await refresh();
      });
      const reset = st.cookies ? ui.button('Сбросить', 'logout', async () => {
        busy = true;
        render();
        try {
          await Y.logout();
          ui.toast('Вход и cookie YouTube удалены');
        } catch (e) {
          ui.toast(e.message, 'error');
        }
        busy = false;
        await refresh();
      }) : null;
      if (busy) {
        open.disabled = true;
        if (reset) reset.disabled = true;
      }
      box.replaceChildren(row(h('span', { class: 'set-sp-name' }, ui.icon('youtube', 16), 'Проверка YouTube', betaTag()),
        `Если YouTube просит подтвердить, что вы не бот (бывает с VPN), ReMusic покажет его окно: там можно пройти проверку или войти в аккаунт Google — и ролик заиграет.${st.signedIn ? ' Вы вошли в аккаунт YouTube.' : ''}`,
        h('div', { class: 'set-yt-actions' }, open, reset), { cls: 'set-yt-check' }));
    };
    const refresh = async () => {
      st = await Y.status().catch(() => st);
      render();
    };
    render();
    refresh();
    return box;
  }

  function styleCards() {
    const wrap = h('div', { class: 'style-cards', role: 'radiogroup', 'aria-label': 'Стиль интерфейса' });
    const paint = () => wrap.querySelectorAll('.style-card').forEach((b) => {
      const on = b.dataset.style === V.look.currentStyle();
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    for (const s of V.look.STYLES) {
      wrap.append(h('button', {
        type: 'button',
        role: 'radio',
        class: 'style-card',
        dataset: { style: s.id },
        onclick: () => {
          settings.set('uiStyle', s.id);
          paint();
        },
      },
      h('div', { class: `sc-preview sc-${s.id}`, 'aria-hidden': 'true' },
        h('i', { class: 'sc-side' }, h('b'), h('b'), h('b')),
        h('i', { class: 'sc-main' }, h('b', { class: 'sc-hero' }), h('b'), h('b'), h('b')),
        h('i', { class: 'sc-player' }, h('b'))),
      h('div', { class: 'sc-name' }, s.label, s.id === 'aurora' ? h('span', { class: 'sc-tag' }, 'на любителя') : null),
      h('div', { class: 'sc-hint' }, s.hint)));
    }
    paint();
    return wrap;
  }

  function langControl() {
    const b = ui.button(V.i18n.name(V.i18n.lang), 'globe', () => V.i18n.dialog());
    b.classList.add('set-lang-btn');
    b.translate = false;
    return b;
  }

  function styleGroup() {
    return group('style', 'Стиль интерфейса',
      row('Язык', 'Язык интерфейса. На английском, польском и украинском тексты песен переводятся на него, на русском — можно показать латиницей', langControl()),
      row('Стиль', 'Меняет вид всего приложения. Можно переключаться сколько угодно — ничего не потеряется', styleCards(), { wide: true }),
      row('Шрифт интерфейса', '«Как задумано стилем» — шрифт, с которым стиль выглядит лучше всего (если нет интернета — системный)', fontPicker('ui'), { wide: true }),
      ...(V.intro ? V.intro.settingsRows(row) : []));
  }

  const MAIN_SWATCHES = ['#2b2140', '#1d2a44', '#173a33', '#3d1f2c', '#3a2a14', '#262626', '#0f0f14'];
  const FS_SWATCHES = ['#17151f', '#101828', '#0f241d', '#2a1020', '#000000', '#2b2b2b'];

  function pulseRows() {
    return [
      row('Цвет пульсации', 'Авто — основной цвет обложки играющего трека', paletteControl(() => settings.get('pulseColor'), (id) => settings.set('pulseColor', id), 'Цвет пульсации'), { sub: true, wide: true }),
      row('Реагирует на', 'Бас и ударные — чёткие вспышки на долях, весь звук — живее, голос и мелодия — мягче', C.segmented(V.pulse.SOURCES, settings.get('pulseSource') || 'bass', (v) => settings.set('pulseSource', v), 'Реагирует на'), { sub: true, wide: true }),
      row('Сила', null, slider({ min: 30, max: 180, step: 5, value: settings.get('pulseStrength') || 100, fmt: (v) => `${v}%`, onChange: (v) => settings.set('pulseStrength', v), label: 'Сила пульсации' }), { sub: true }),
    ];
  }

  function mainBgRows() {
    const cfg = () => settings.get('mainBg') || {};
    const put = (p) => settings.patch('mainBg', p);
    const box = dyn();
    const render = () => {
      const c = cfg();
      const mode = c.mode || 'default';
      const rows = [];
      if (mode === 'color') rows.push(row('Цвет', null, colorControl(c.color, (v) => put({ color: v }), MAIN_SWATCHES), { sub: true, wide: true }));
      if (mode === 'image') {
        rows.push(row('Картинка', 'PNG, JPG, WebP или GIF (анимация сохраняется). Большие картинки уменьшаются до 2560 px', imageControl('main'), { sub: true, wide: true }));
        rows.push(row('Размытие', null, slider({ min: 0, max: 40, value: c.blur || 0, fmt: (v) => `${v} px`, onChange: (v) => put({ blur: v }), label: 'Размытие картинки' }), { sub: true }));
      }
      if (mode === 'cover') rows.push(row('Обложка трека', 'Фон — размытая обложка того, что играет сейчас', null, { sub: true }));
      if (mode === 'anim' && V.livebg) rows.push(...V.livebg.settingsRows({ row, colorControl }));
      if (mode === 'color' || mode === 'image' || mode === 'cover' || mode === 'anim') {
        rows.push(row('Затемнение', 'Чтобы текст хорошо читался', slider({ min: 0, max: 90, value: c.dim === undefined ? 30 : c.dim, fmt: (v) => `${v}%`, onChange: (v) => put({ dim: v }), label: 'Затемнение фона' }), { sub: true }));
      }
      if (mode === 'pulse') rows.push(...pulseRows());
      box.replaceChildren(...rows);
    };
    render();
    const seg = C.segmented(V.look.MAIN_BG, cfg().mode || 'default', (v) => {
      put(v === 'anim' && V.livebg ? V.livebg.modePatch(cfg()) : { mode: v });
      render();
    }, 'Фон главного окна');
    seg.classList.add('main-bg-seg');
    return [row('Фон окна', 'Что видно за панелями приложения. Пульсация — фон вспыхивает в такт музыке', seg, { wide: true }), box];
  }

  function homeEditor() {
    const cfg = () => settings.get('home') || {};
    const put = (p) => settings.patch('home', p);
    const box = h('div', { class: 'hs-list' });
    const save = (list) => {
      put({ sections: list });
      renderSections();
    };
    const renderSections = () => {
      const list = V.home.sections(cfg());
      box.replaceChildren(...list.map((s, i) => {
        const label = (V.home.SECTIONS.find(([id]) => id === s.id) || [])[1] || s.id;
        const up = ui.iconButton('arrowUp', 'Выше', () => {
          const l = list.slice();
          [l[i - 1], l[i]] = [l[i], l[i - 1]];
          save(l);
        }, { size: 16, cls: 'hs-btn' });
        const down = ui.iconButton('arrowDown', 'Ниже', () => {
          const l = list.slice();
          [l[i + 1], l[i]] = [l[i], l[i + 1]];
          save(l);
        }, { size: 16, cls: 'hs-btn' });
        up.disabled = i === 0;
        down.disabled = i === list.length - 1;
        return h('div', { class: 'hs-row' + (s.on ? '' : ' off'), dataset: { section: s.id } },
          C.toggle(s.on, (v) => save(list.map((x) => (x.id === s.id ? { ...x, on: v } : x))), label),
          h('span', { class: 'hs-name' }, label),
          up, down);
      }));
    };
    renderSections();
    const c = cfg();
    return [
      row('Моя волна', '«Как в стиле интерфейса»: прямоугольник, а в стиле «Яндекс Музыка» — дуга настроений с огненным «пятном»',
        C.select(V.home.WAVE_STYLES, c.wave || 'auto', (v) => put({ wave: v }), 'Вид Моей волны')),
      row('Приветствие', '«Добрый вечер, …» вверху главной', C.toggle(c.greeting !== false, (v) => put({ greeting: v }), 'Приветствие')),
      row('Размер карточек', null, C.segmented([['s', 'Мелкие'], ['m', 'Средние'], ['l', 'Крупные']], c.cards || 'm', (v) => put({ cards: v }), 'Размер карточек')),
      row('Разделы', 'Включайте, выключайте и меняйте порядок', box, { wide: true }),
    ];
  }

  function homeDialog() {
    const body = h('div', { class: 'settings-card home-dialog' });
    const render = () => body.replaceChildren(...homeEditor(),
      row(null, null, ui.button('Как было', 'rotateCcw', () => {
        settings.set('home', settings.defaults('home'));
        render();
      }), { cls: 'set-reset' }));
    render();
    ui.modal({ title: 'Настроить главную', body, width: 600, cls: 'home-modal', actions: [{ label: 'Готово', primary: true }] });
  }

  function mainGroup() {
    const g = group('main', 'Главное меню',
      subhead('Фон'),
      ...mainBgRows(),
      subhead('Главная страница'),
      ...homeEditor(),
      row(null, null, ui.button('Сбросить главную', 'rotateCcw', () => {
        settings.set('home', settings.defaults('home'));
        g.replaceWith(mainGroup());
      }), { cls: 'set-reset' }));
    return g;
  }

  function fsGroup() {
    const c = () => settings.get('fs') || {};
    const put = (p) => settings.patch('fs', p);
    const box = dyn();
    const renderBg = () => {
      const x = c();
      const bg = x.bg || 'cover';
      const rows = [];
      if (bg === 'color') rows.push(row('Цвет фона', null, colorControl(x.color, (v) => put({ color: v }), FS_SWATCHES, '#17151f'), { sub: true, wide: true }));
      if (bg === 'image') rows.push(row('Картинка', 'PNG, JPG, WebP или GIF', imageControl('fs'), { sub: true, wide: true }));
      if (bg === 'pulse') rows.push(row('Цвет пульсации', 'Авто — основной цвет обложки. Сила и источник — как у фона главного окна', paletteControl(() => c().pulseColor, (id) => put({ pulseColor: id }), 'Цвет пульсации'), { sub: true, wide: true }));
      if (bg === 'cover' || bg === 'image') rows.push(row('Размытие фона', null, slider({ min: 0, max: 140, value: x.blur, fmt: (v) => `${v} px`, onChange: (v) => put({ blur: v }), label: 'Размытие фона' }), { sub: true }));
      rows.push(row('Затемнение фона', null, slider({ min: 0, max: 90, value: x.dim, fmt: (v) => `${v}%`, onChange: (v) => put({ dim: v }), label: 'Затемнение фона' }), { sub: true }));
      if (bg === 'cover') rows.push(row('Плавное движение', 'Обложка за текстом медленно «плывёт»', C.toggle(x.motion !== false, (v) => put({ motion: v }), 'Плавное движение'), { sub: true }));
      box.replaceChildren(...rows);
    };
    renderBg();
    const x = c();
    const g = group('fs', 'Полноэкранный текст',
      row('Обложка и текст во весь экран', V.isAndroid ? 'Нажмите на мини-плеер внизу экрана' : 'Нажмите на обложку в плеере, кнопку «Полноэкранный режим» или клавишу F', ui.button('Открыть', 'maximize', () => V.fullscreen.open())),
      subhead('Фон'),
      row('Фон', null, C.segmented([['cover', 'Обложка трека'], ['color', 'Цвет'], ['image', 'Своя картинка'], ['pulse', 'Пульсация']], x.bg || 'cover', (v) => {
        put({ bg: v });
        renderBg();
      }, 'Фон полноэкранного режима'), { wide: true }),
      box,
      row('Видео исполнителя на фоне', 'Если у трека в Яндекс Музыке есть видео, оно играет за текстом без звука поверх выбранного фона. Быстро выключить — кнопка с плёнкой вверху экрана',
        C.toggle(x.video !== false, (v) => put({ video: v }), 'Видео исполнителя на фоне')),
      row('Яркость видео', 'Чем меньше, тем прозрачнее видео: сквозь него виден фон — обложка, картинка или пульсация',
        slider({ min: 10, max: 100, value: Number.isFinite(Number(x.videoOpacity)) ? Number(x.videoOpacity) : 55, fmt: (v) => `${v}%`, onChange: (v) => put({ videoOpacity: v }), label: 'Яркость видео' }), { sub: true }),
      subhead('Текст'),
      row('Шрифт', 'Google Fonts, установленный в системе или свой файл (TTF, OTF, WOFF)', fontPicker('fs'), { wide: true }),
      row('Размер текста', null, slider({ min: 24, max: 72, value: x.size, fmt: (v) => `${v} px`, onChange: (v) => put({ size: v }), label: 'Размер текста' })),
      row('Толщина', null, C.segmented([['500', 'Обычный'], ['700', 'Полужирный'], ['800', 'Жирный'], ['900', 'Сверхжирный']], String(x.weight || 800), (v) => put({ weight: Number(v) }), 'Толщина шрифта')),
      row('Выравнивание', null, C.segmented([['left', 'Слева'], ['center', 'По центру'], ['right', 'Справа']], x.align || 'left', (v) => put({ align: v }), 'Выравнивание')),
      row('Цвет текста', 'Цвет обложки всегда достаточно светлый, чтобы читаться', C.segmented([['white', 'Белый'], ['cover', 'Цвет обложки']], x.textColor || 'white', (v) => put({ textColor: v }), 'Цвет текста')),
      row('Размывать неактивные строки', 'Текущая строка чёткая, остальные чуть размыты — как в Яндекс Музыке', C.toggle(x.blurLines !== false, (v) => put({ blurLines: v }), 'Размывать неактивные строки')),
      subhead('Экран'),
      row('Показывать текст песни', 'Без текста обложка встаёт по центру', C.toggle(x.lyrics !== false, (v) => put({ lyrics: v }), 'Показывать текст песни')),
      row('Показывать обложку', 'Без обложки текст занимает весь экран', C.toggle(x.showCover !== false, (v) => put({ showCover: v }), 'Показывать обложку')),
      V.isAndroid
        ? row('Прятать строку состояния', 'Экран «Сейчас играет» занимает весь экран, без строки состояния и кнопок навигации Android', C.toggle(!!x.autoFullscreen, (v) => put({ autoFullscreen: v }), 'Прятать строку состояния'))
        : row('Сразу на весь монитор', 'Окно разворачивается на весь экран при открытии', C.toggle(!!x.autoFullscreen, (v) => put({ autoFullscreen: v }), 'Сразу на весь монитор')),
      row(V.isAndroid ? 'Прятать кнопки' : 'Прятать кнопки без движения мыши', V.isAndroid ? 'Через 3 секунды без касаний остаются только обложка и текст' : 'Через 3 секунды остаются только обложка и текст', C.toggle(x.hideIdle !== false, (v) => put({ hideIdle: v }), 'Прятать кнопки')),
      row(null, null, ui.button('Сбросить оформление', 'rotateCcw', () => {
        settings.set('fs', settings.defaults('fs'));
        g.replaceWith(fsGroup());
      }), { cls: 'set-reset' }));
    return g;
  }

  // ----- Бета-функции -----

  function floatRows() {
    const c = () => settings.get('floatLyrics') || {};
    const put = (p) => settings.patch('floatLyrics', p);
    const overlayApi = window.yrm && window.yrm.overlay;
    const canPickMonitor = !!(overlayApi && typeof overlayApi.displays === 'function');

    // Название монитора собираем из отдельных текстовых узлов: «Монитор» и «основной»
    // переводит i18n, а модель и разрешение остаются как есть.
    const monitorParts = (d, i) => {
      const raw = String((d && d.label) || '').trim();
      const parts = raw && !raw.startsWith('\\') ? [raw] : ['Монитор', ' ', i + 1];
      const b = (d && d.bounds) || {};
      if (Number(b.width) > 0 && Number(b.height) > 0) parts.push(' · ', `${b.width}×${b.height}`);
      if (d && d.primary) parts.push(' · ', 'основной');
      return parts;
    };

    const monitorControl = () => {
      const sel = h('select', { class: 'select set-monitor', 'aria-label': 'Монитор для летающего текста' });
      let list = [];
      const paint = () => {
        const raw = c().monitor;
        const cur = raw === 'primary' || /^-?\d+$/.test(String(raw == null ? '' : raw)) ? String(raw) : 'auto';
        const options = [
          h('option', { value: 'auto' }, 'Как у приложения'),
          h('option', { value: 'primary' }, 'Основной монитор'),
          ...list.map((d, i) => h('option', { value: String(d.id) }, ...monitorParts(d, i))),
        ];
        if (cur !== 'auto' && cur !== 'primary' && !list.some((d) => String(d.id) === cur)) {
          options.push(h('option', { value: cur }, 'Выбранный монитор не подключён'));
        }
        sel.replaceChildren(...options);
        sel.value = cur;
      };
      const load = async () => {
        try {
          const res = await overlayApi.displays();
          list = Array.isArray(res) ? res : [];
        } catch {
          list = [];
        }
        paint();
      };
      sel.addEventListener('change', () => {
        put({ monitor: sel.value });
        paint();
      });
      ui.live(sel, 'overlay:displays', (next) => {
        if (!Array.isArray(next)) return;
        list = next;
        paint();
      });
      paint();
      load();
      return sel;
    };

    const box = dyn();
    const render = () => {
      const x = c();
      const rows = x.enabled ? [
        row('Подложка', 'Полупрозрачный фон под строками. Без неё у букв мягкая тень', C.toggle(!!x.background, (v) => put({ background: v }), 'Подложка'), { sub: true }),
        row('Размер', null, C.segmented([['s', 'Маленький'], ['m', 'Средний'], ['l', 'Крупный']], x.size || 'm', (v) => put({ size: v }), 'Размер летающего текста'), { sub: true }),
        canPickMonitor ? row('Монитор', 'Куда выводить строки. «Как у приложения» — монитор, на котором открыто окно ReMusic', monitorControl(), { sub: true }) : null,
        row('Где показывать', 'Угол выбранного монитора. Пока приложение в фокусе на том же мониторе, строки поднимаются над его плеером', C.segmented([['right', 'Справа внизу'], ['left', 'Слева внизу']], x.side || 'right', (v) => put({ side: v }), 'Где показывать'), { sub: true }),
      ].filter(Boolean) : [];
      box.replaceChildren(...rows);
    };
    render();
    return [
      row(h('span', null, 'Летающий текст', betaTag()), 'Строки песни всплывают в углу экрана поверх всех окон и плавно растворяются — даже когда приложение свёрнуто. Цвет подстраивается под обложку. Работает для треков с синхронным текстом',
        C.toggle(!!c().enabled, (v) => {
          put({ enabled: v });
          render();
        }, 'Летающий текст')),
      box,
    ];
  }

  function renameRows() {
    const enabled = () => !!settings.get('renameEnabled');
    const box = h('div', { class: 'set-dyn', 'data-no-rename': true });
    const addManual = () => {
      const from = h('input', { class: 'input', type: 'text', maxlength: '60', placeholder: 'Например, Главная', 'aria-label': 'Было' });
      const to = h('input', { class: 'input', type: 'text', maxlength: '80', placeholder: 'Например, Дом', 'aria-label': 'Стало' });
      ui.modal({
        title: 'Переименовать надпись',
        body: h('div', { class: 'rn-dialog-body', 'data-no-rename': true },
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Было — надпись точно как в интерфейсе'), from),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Стало'), to)),
        actions: [
          { label: 'Отмена' },
          {
            label: 'Сохранить',
            primary: true,
            onClick: () => {
              if (!from.value.trim() || !to.value.trim()) {
                (from.value.trim() ? to : from).focus();
                return false;
              }
              V.rename.set(from.value, to.value);
              return true;
            },
          },
        ],
      });
    };
    const render = () => {
      if (!enabled()) {
        box.replaceChildren();
        return;
      }
      const list = V.rename.list();
      const rows = list.map(([from, to]) => {
        const input = h('input', { class: 'input rn-input', type: 'text', maxlength: '80', 'aria-label': `Новое название для «${from}»` });
        input.value = to;
        input.addEventListener('change', () => V.rename.set(from, input.value));
        return h('div', { class: 'rn-row' },
          h('span', { class: 'rn-from', title: from }, from),
          ui.icon('forward', 16, 'rn-arrow'),
          input,
          ui.iconButton('trash', 'Вернуть как было', () => V.rename.set(from, ''), { size: 16, cls: 'rn-del' }));
      });
      const quick = V.rename.QUICK.filter((q) => !list.some(([f]) => f === q));
      box.replaceChildren(
        h('div', { class: 'rn-actions' },
          ui.button('Выбрать надпись на экране', 'pointer', () => V.rename.start(), 'primary'),
          ui.button('Добавить вручную', 'plus', addManual),
          list.length ? ui.button('Вернуть все', 'rotateCcw', async () => {
            if (await ui.confirmDialog({ title: 'Вернуть все надписи?', text: 'Все переименования будут удалены.', okLabel: 'Вернуть' })) settings.set('renames', {});
          }) : null),
        rows.length ? h('div', { class: 'rn-list' }, rows) : h('div', { class: 'rn-empty' }, 'Пока ничего не переименовано. Нажмите «Выбрать надпись на экране» и кликните по любому тексту.'),
        quick.length ? h('div', { class: 'rn-quick' },
          h('span', { class: 'rn-quick-label' }, 'Частые надписи:'),
          h('div', { class: 'chips' }, quick.map((q) => h('button', { type: 'button', class: 'chip', onclick: () => V.rename.edit(q) }, q)))) : null);
    };
    ui.live(box, 'settings', ({ key }) => {
      if (key === 'renames') render();
    });
    render();
    return [
      row(h('span', null, 'Настройка под себя', betaTag()), 'Переименуйте любые надписи интерфейса — например, «Главная» → «Дом». Названия треков, альбомов и плейлистов не меняются',
        C.toggle(enabled(), (v) => {
          settings.set('renameEnabled', v);
          render();
        }, 'Настройка под себя')),
      box,
    ];
  }

  function censorRows() {
    if (!V.censor) return [];
    return [row('Антицензура', 'Список сообщества FckCensor (github.com/Hazzz895/FckCensor): у этих треков, исполнителей и альбомов в Яндекс Музыке включена цензура. Вместо зацензуренной версии автоматически звучит неподцензурная с площадки, выбранной в «Других платформах» (если автоподмена выключена — с SoundCloud). Список обновляется вместе с приложением',
      C.toggle((settings.get('censor') || {}).on, (v) => settings.patch('censor', { on: v }), 'Антицензура'))];
  }

  function mixRows() {
    if (!V.player || !V.player.setMix) return [];
    const box = dyn();
    const paint = () => {
      // Текущее состояние читается здесь, а не снаружи: иначе после клика блок
      // перерисовывается со старым значением и тумблер визуально не переключается.
      const m = V.player.mix || { on: false, overlap: 6 };

      // Настраиваемый заголовок с иконкой и тултипом
      const titleNode = h('div', { style: 'display: flex; align-items: center; gap: 8px;' });
      const titleText = h('span', null, 'Смешивание треков');
      titleNode.appendChild(titleText);

      // SVG Иконка (графическая)
      const iconSvgString = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffc107" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
      const iconSvgWrapper = h('span', { style: 'display: inline-flex; cursor: help; flex-shrink: 0;' });
      iconSvgWrapper.innerHTML = iconSvgString;
      titleNode.appendChild(iconSvgWrapper);

      // Стилизованный тултип (окно) — fixed, чтобы его не обрезала прокрутка настроек
      const tooltipNode = h('div', { style: 'display: none; position: fixed; z-index: 1000; width: 280px; max-width: calc(100vw - 24px); background: var(--bg-2, #181818); border: 1px solid var(--border, #333); border-radius: 8px; padding: 12px; box-shadow: 0 8px 24px rgba(0,0,0,0.4); font-family: inherit;' });
      const tooltipTitle = h('div', { style: 'font-weight: 600; margin-bottom: 6px; color: #ffc107; display: flex; align-items: center; gap: 6px;' });
      tooltipTitle.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ffc107" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
      tooltipTitle.appendChild(h('span', null, 'Внимание'));
      const tooltipBody = h('div', { style: 'color: var(--text-2, #ccc); font-size: 12px; line-height: 1.4; word-break: break-word;' });
      tooltipBody.textContent = 'ИЗ-ЗА ЭТОЙ ХУЙНИ У МЕНЯ СГОРЕЛА ЖОПА Я НАХУЙ НЕ ХОЧУ БОЛЬШЕ ЭТУ ХУЕТУ ФИКСИТЬ ЭТО ПИЗДЕЦ';
      tooltipNode.appendChild(tooltipTitle);
      tooltipNode.appendChild(tooltipBody);
      titleNode.appendChild(tooltipNode);

      let hideTimer = 0;
      const showTip = () => {
        clearTimeout(hideTimer);
        const r = iconSvgWrapper.getBoundingClientRect();
        const left = Math.max(12, Math.min(r.left + r.width / 2 - 140, window.innerWidth - 292));
        tooltipNode.style.left = `${left}px`;
        tooltipNode.style.top = `${Math.min(r.bottom + 8, window.innerHeight - 140)}px`;
        tooltipNode.style.display = 'block';
      };
      const hideTip = () => { hideTimer = setTimeout(() => { tooltipNode.style.display = "none"; }, 150); };
      [iconSvgWrapper, tooltipNode].forEach((el) => {
        el.addEventListener('mouseenter', showTip);
        el.addEventListener('mouseleave', hideTip);
      });

      const rows = [row(titleNode, 'Смешивает треки с помощью математики: следующий трек заранее подгружается, и громкости линейно перекрещиваются — без паузы и щелчка на стыке. Работает в очереди, плейлистах и волне; при паузе, перемотке и ручном переключении плавно отменяется',
        h('div', { style: 'display: flex; align-items: center; gap: 8px;' }, [
          C.toggle(m.on, (v) => {
            V.player.setMix({ on: v });
            paint();
          }, 'Смешивание треков')
        ]))];
      if (m.on) {
        rows.push(row('Сколько секунд перекрываются', 'Конец трека перекрывается с началом следующего. 0 — следующий начнёт ровно в момент конца предыдущего, без наплыва',
          slider({ min: 0, max: 12, step: 1, value: m.overlap, fmt: (v) => (v === 0 ? 'без перекрытия' : `${v} с`), onChange: (v) => V.player.setMix({ overlap: v }), label: 'Сколько секунд перекрываются' }), { sub: true }));
      }
      box.replaceChildren(...rows);
    };
    paint();
    return box;
  }

  function karaokeRows() {
    const k = window.yrm && window.yrm.karaoke;
    if (!k || V.isAndroid) return [];
    const call = async (fn, ...args) => {
      const r = await fn(...args);
      if (!r || !r.ok) throw Object.assign(new Error(String((r && r.error && r.error.message) || 'Ошибка минусовки')), { code: (r && r.error && r.error.code) || 'karaoke-error' });
      return r.data;
    };
    const size = (n) => `${(Math.max(0, Number(n) || 0) / 1048576).toFixed(1).replace('.', ',')} МБ`;
    const box = dyn();
    const state = h('span', { class: 'karaoke-model-state' }, 'проверяю…');
    let model = null;
    let cache = null;
    let loadError = '';

    const paint = () => {
      state.textContent = !model ? 'проверяю…' : model.ready ? 'готова' : model.downloading ? 'скачивается' : 'нужна модель';
      const rows = [];
      if (!model) {
        rows.push(row('Модель', loadError || 'Проверяю…', null));
      } else if (model.downloading) {
        const pct = Math.round((Number(model.frac) || 0) * 100);
        rows.push(row('Модель', `Скачивается: ${pct}% из ${size(model.total)}`,
          h('div', { class: 'karaoke-model-progress' },
            h('div', { class: 'karaoke-model-fill', style: { width: `${pct}%` } }),
            h('span', null, `${pct}%`)), { wide: true }));
        rows.push(row('', null, ui.button('Отменить скачивание', null, () => call(k.cancelModel).catch(() => {}), 'ghost')));
      } else if (model.ready) {
        rows.push(row('Модель', `Скачана · ${size(model.size || model.total)}`,
          ui.button('Удалить модель', 'trash', removeModel, 'ghost')));
        rows.push(row('Готовые минусовки', cache ? `${cache.count} шт. · ${size(cache.bytes)}` : 'Считаю…',
          cache && cache.count ? ui.button('Очистить кэш', 'trash', clearCache, 'ghost') : null, { sub: true }));
      } else {
        rows.push(row('Модель', `Не скачана · ${size(model.total)} — скачивается один раз`,
          ui.button('Скачать модель', 'download', download, 'primary')));
        if (model.error) rows.push(row('', model.error, null, { sub: true }));
      }
      box.replaceChildren(...rows);
    };

    const load = async () => {
      try {
        const [st, ci] = await Promise.all([call(k.status), call(k.cacheInfo)]);
        model = st;
        cache = ci;
        loadError = '';
      } catch (e) {
        loadError = String((e && e.message) || e);
      }
      paint();
    };

    const download = () => {
      call(k.downloadModel).catch((e) => {
        if ((e && e.code) !== 'karaoke-model-canceled') ui.toast(String((e && e.message) || 'Не удалось скачать модель'), 'error', 7000);
      });
    };

    const removeModel = async () => {
      if (!(await ui.confirmDialog({ title: 'Удалить модель минусовки?', text: 'Её можно будет скачать снова. Готовые минусовки в кэше останутся.', okLabel: 'Удалить' }))) return;
      try {
        model = await call(k.deleteModel);
        ui.toast('Модель удалена');
        paint();
      } catch (e) {
        ui.toast(String((e && e.message) || 'Не удалось удалить модель'), 'error', 6000);
      }
    };

    const clearCache = async () => {
      if (!(await ui.confirmDialog({ title: 'Очистить готовые минусовки?', text: 'Файлы инструментала и вокала будут удалены. Модель останется на месте.', okLabel: 'Очистить' }))) return;
      try {
        cache = await call(k.clearCache);
        ui.toast('Кэш минусовок очищен');
        paint();
      } catch (e) {
        ui.toast(String((e && e.message) || 'Не удалось очистить кэш'), 'error', 6000);
      }
    };

    ui.live(box, 'karaoke:model', (s) => {
      model = s;
      paint();
    });
    load();

    return [
      row(h('span', { class: 'set-sp-name' }, ui.icon('wand', 16), 'Минусовка', betaTag()),
        'Разделяет трек на инструментал и вокал прямо на компьютере. Потом в плеере можно оставить инструментал на 100%, а вокал добавить ползунком — например, на 20%. Первый запуск скачивает модель, дальше всё работает без интернета. Разделение идёт в отдельном процессе и не подвешивает приложение',
        state, { cls: 'karaoke-settings-row' }),
      box,
    ];
  }

  // «Умная пауза» (smartpause.js): приглушить или поставить на паузу, когда звучат другие приложения.
  function smartPauseRows() {
    const box = dyn();
    if (!V.smartPause || !V.smartPause.available()) return box;
    const paint = () => {
      const c = V.smartPause.cfg();
      const st = V.smartPause.status();
      const s = V.smartPause.state();
      const rows = [
        row(h('span', { class: 'set-sp-name' }, ui.icon('headphones', 16), 'Умная пауза', betaTag()),
          'Заиграло видео в браузере или кто-то говорит в Discord — музыка приглушается или встаёт на паузу, а когда стало тихо, возвращается сама. Работает на Windows и Linux',
          C.toggle(c.on, (v) => settings.patch('smartPause', { on: v }), 'Умная пауза')),
      ];
      if (c.on) {
        rows.push(row('Что делать', 'Приглушать — удобно для звонков; пауза — для видео',
          C.select([['duck', 'Приглушать'], ['pause', 'Ставить на паузу']], c.mode, (v) => settings.patch('smartPause', { mode: v }), 'Что делать'), { sub: true }));
        if (c.mode === 'duck') {
          rows.push(row('Громкость при приглушении', '',
            slider({ min: 0, max: 60, step: 5, value: c.level, fmt: (v) => (v ? `${v}%` : 'Тишина'), onChange: (v) => settings.patch('smartPause', { level: v }), label: 'Громкость при приглушении' }), { sub: true }));
        }
        let text = 'Запускается…';
        if (st && st.supported === false) text = 'Не поддерживается на этой системе';
        else if (st && st.error) text = `Не работает: ${st.error}`;
        else if (st && st.running) text = s.active ? `Сейчас звучит: ${s.who || 'другое приложение'}` : 'Слушаю другие приложения — пока тихо';
        rows.push(row('Статус', '', h('span', { class: 'muted', style: 'font-size: 12px;' }, text), { sub: true }));
      }
      box.replaceChildren(...rows);
    };
    ui.live(box, 'settings', (d) => {
      if (d && d.key === 'smartPause') paint();
    });
    ui.live(box, 'smartpause:status', paint);
    ui.live(box, 'smartpause:state', paint);
    paint();
    return box;
  }

  function betaGroup() {
    const rpcBox = dyn();
    const rpcPaint = () => {
      const c = settings.get('rpcDiscord');
      const idInput = h('input', {
        class: 'input', type: 'text', placeholder: 'не обязательно — авто', 'aria-label': 'Discord Application ID',
        style: 'width: 190px;', spellcheck: 'false',
      });
      idInput.value = c.clientId || '';
      idInput.addEventListener('change', () => {
        settings.patch('rpcDiscord', { clientId: idInput.value.trim() });
      });
      const status = h('span', { class: 'muted', style: 'font-size: 12px;' });
      const refresh = () => (window.yrm.discordRpc ? window.yrm.discordRpc.status() : Promise.reject(new Error('no rpc'))).then((s) => {
        status.textContent = !c.on ? '' : s.connected ? (s.auto ? ' — подключён (авто)' : ' — подключён') : ' — Discord не запущен, ждём…';
      }).catch(() => {});
      const rows = [
        row(h('span', { class: 'set-sp-name' }, ui.icon('zap', 16), 'RPC транслятор', betaTag()),
          'Показывает в Discord, что играет: «Артист — Песня», время и статус слушания с ReMusic. Discord должен быть запущен',
          C.toggle(c.on, (v) => settings.patch('rpcDiscord', { on: v }), 'RPC транслятор'), { cls: 'set-rpc' }),
      ];
      if (c.on) {
        rows.push(
          row('Показывать текст песни (&)', 'В Discord видна строка текста, которая играет прямо сейчас (и следующая — во всплывающей подсказке). Если выключить: вместо строки текста — артист, сверху только название песни',
            C.toggle(c.lyrics !== false, (v) => settings.patch('rpcDiscord', { lyrics: v }), 'Показывать текст песни'), { sub: true, cls: 'set-rpc-lyrics' }),
          row('ID приложения (не обязательно)', 'Без ID Discord сам подберёт публичный, но в шапке будет чужое название. Своё — создай на discord.com/developers/applications (кнопка New Application, скопируй Application ID) — тогда сверху будет «ReMusic»',
            h('div', { style: 'display:flex; gap:8px; align-items:center; flex-wrap:wrap;' }, idInput,
              ui.button('Открыть сайт', 'external', () => window.yrm.openExternal('https://discord.com/developers/applications'))),
            { sub: true, wide: true, cls: 'set-rpc-id' }),
          row('Статус', '', h('span', null, status), { sub: true, cls: 'set-rpc-status' }),
          row('Друзья не видят статус?', 'Свои кнопки и статус Discord показывает вам всегда, а друзьям — только если в Discord включено: Настройки → Конфиденциальность активности → «Делиться моей активностью» (и для нужных серверов тоже). В статусе «Невидимка» активность не видна никому. Обновления идут не чаще 5 раз за 20 секунд — так требует Discord, поэтому строка текста у друзей может отставать на несколько секунд',
            null, { sub: true, wide: true, cls: 'set-rpc-hint' }));
      }
      rpcBox.replaceChildren(...rows);
      refresh();
    };
    ui.live(rpcBox, 'settings', (d) => {
      if (d && d.key === 'rpcDiscord') rpcPaint();
    });
    rpcPaint();
    return group('beta', 'Бета-функции',
      h('div', { class: 'beta-note' }, ui.icon('flask', 18), h('span', null, 'Эти функции ещё обкатываются. Если что-то ведёт себя странно — просто выключите.')),
      ...censorRows(),
      window.yrm && window.yrm.discordRpc ? rpcBox : null,
      smartPauseRows(),
      ...(V.stepBeat ? V.stepBeat.rows(row, C) : []),
      mixRows(),
      ...karaokeRows(),
      ...(V.isAndroid ? [] : floatRows()),
      ...renameRows(),
      ...(V.motion ? V.motion.rows(row, C) : []));
  }

  function networkGroup(netCfg) {
    const netSummary = h('span', { class: 'net-summary' }, V.support.describeConfig(netCfg) || 'Как в системе');
    ui.live(netSummary, 'net:config', (c) => { netSummary.textContent = V.support.describeConfig(c) || netSummary.textContent; });
    return group('network', 'Сеть',
      row('Подключение', h('span', null, netSummary, h('br'), 'Прокси, режим «Напрямую» и защищённый DNS — если Яндекс недоступен или блокируется. Системный VPN работает без настройки.'),
        ui.button('Настроить', 'settings', () => V.support.networkDialog())),
      row('Проверка соединения', 'Покажет, доступны ли серверы Яндекса и не ограничена ли Музыка в вашем регионе',
        h('div', { class: 'inline-form' },
          ui.button('Проверить', 'globe', () => V.support.diagnosticsDialog()),
          ui.button('Журнал', null, () => window.yrm.openLogs()))));
  }

  const HOTKEYS = [
    ['Пробел', 'Пауза / продолжить'],
    ['← / →', 'Перемотка на 5 секунд'],
    ['Ctrl + ← / →', 'Предыдущий / следующий трек'],
    ['Ctrl + ↑ / ↓', 'Громкость'],
    ['M', 'Выключить звук'],
    ['L', 'Мне нравится'],
    ['S / R', 'Перемешать / повтор'],
    ['Q', 'Очередь'],
    ['F', 'Обложка и текст во весь экран'],
    ['Esc', 'Свернуть полноэкранный режим'],
    ['Ctrl + F', 'Поиск'],
    ['Alt + ← / →', 'Назад / вперёд'],
  ];

  function hotkeysGroup() {
    return group('hotkeys', 'Горячие клавиши',
      h('div', { class: 'hotkeys' }, HOTKEYS.map(([k, d]) => h('div', { class: 'hotkey' }, h('kbd', null, k), h('span', null, d)))));
  }

  function aboutGroup(info) {
    const android = info.platform === 'android';
    const build = android
      ? `Android ${info.android || '?'} (API ${info.sdk || '?'}) · WebView ${info.webview || '—'} · ${info.device || ''} ${info.arch || ''}`
      : `Electron ${info.electron || '—'} · Chromium ${info.chrome || '—'} · ${info.platform || ''} ${info.arch || ''}`;
    const storage = android
      ? (info.tokenEncrypted ? 'Зашифрован ключом из Android Keystore — расшифровать его можно только на этом устройстве.' : 'Android Keystore недоступен — токен сохранён в данных приложения без шифрования (доступ только у этого приложения).')
      : (info.tokenEncrypted ? 'Зашифрован средствами системы (DPAPI / Связка ключей / Secret Service).' : 'Хранилище ключей системы недоступно — токен сохранён в файле настроек без шифрования (доступ только у вашей учётной записи).');
    return group('about', 'О программе',
      row(`ReMusic ${info.version || ''}`.trim(), build.trim(), null),
      row('Неофициальный клиент', `ReMusic не связан с компанией «Яндекс». Приложение работает через API Яндекс Музыки от имени вашего аккаунта; токен доступа хранится только ${V.onThisDevice}.`, null),
      row('Хранение токена', storage, null),
      info.userData ? row('Папка данных', info.userData, null) : null);
  }

  const CATS = [
    ['account', 'Аккаунт', 'user'],
    ['playback', 'Воспроизведение', 'music'],
    ['downloads', 'Скачивание', 'download'],
    ['offline', 'Офлайн', 'hardDrive'],
    ['sources', 'Другие платформы', 'globe'],
    ['style', 'Стиль интерфейса', 'palette'],
    ['main', 'Главное меню', 'layout'],
    ['fs', 'Полноэкранный текст', 'monitor'],
    ['beta', 'Бета-функции', 'flask'],
    ['network', 'Сеть', 'network'],
    ['hotkeys', 'Горячие клавиши', 'keyboard'],
    ['about', 'О программе', 'info'],
  ].filter(([id]) => !(V.isAndroid && id === 'hotkeys') // на телефоне клавиатуры обычно нет
    && !(id === 'downloads' && !(V.downloads && V.downloads.available()))
    && !(id === 'offline' && !(V.offline && V.offline.available())));

  V.views.settings = async (root, params, q) => {
    const [info, netCfg] = await Promise.all([
      window.yrm.appInfo().catch(() => ({})),
      window.yrm.net.getConfig().catch(() => null),
    ]);
    const body = h('div', { class: 'set-body' },
      accountGroup(), playbackGroup(), downloadsGroup(), offlineGroup(), sourcesGroup(), styleGroup(), mainGroup(), fsGroup(), betaGroup(), networkGroup(netCfg), V.isAndroid ? null : hotkeysGroup(), aboutGroup(info || {}));
    const navEl = h('nav', { class: 'set-nav', 'aria-label': 'Разделы настроек' }, CATS.map(([id, label, icon]) => h('button', {
      type: 'button',
      class: 'set-nav-item',
      dataset: { cat: id },
      onclick: () => jump(id),
    }, ui.icon(icon, 18), h('span', null, label))));
    const wrap = view('view-settings', viewTitle('Настройки'), h('div', { class: 'set-layout' }, navEl, body));
    root.replaceChildren(wrap);

    const content = document.getElementById('content');
    let spyPause = 0;
    const markNav = (id) => navEl.querySelectorAll('.set-nav-item').forEach((b) => {
      const on = b.dataset.cat === id;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    function jump(id) {
      const g = body.querySelector(`#set-${id}`);
      if (!g) return;
      const top = g.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 16;
      spyPause = Date.now();
      // В Electron плавная прокрутка может не стартовать, если окно не в фокусе.
      // Для перехода по ссылке важнее гарантированно попасть в раздел.
      content.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
      markNav(id);
    }
    const spy = () => {
      if (!wrap.isConnected) {
        content.removeEventListener('scroll', spy);
        return;
      }
      if (Date.now() - spyPause < 800) return;
      const top = content.getBoundingClientRect().top;
      let cur = CATS[0][0];
      for (const g of body.children) if (g.getBoundingClientRect().top - top < 160) cur = g.dataset.cat;
      if (content.scrollTop + content.clientHeight >= content.scrollHeight - 4) cur = body.lastElementChild.dataset.cat;
      markNav(cur);
    };
    content.addEventListener('scroll', spy, { passive: true });
    markNav(CATS[0][0]);
    const section = q && q.get('section');
    if (section && CATS.some(([id]) => id === section)) jump(section);
  };

  V.settingsUI = { homeDialog, fontPicker, slider };
})();
