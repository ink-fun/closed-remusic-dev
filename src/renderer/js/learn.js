'use strict';

/*
 * «Учить язык по песням» (раздел /learn).
 *  - Слова из текстов любимых треков: ReMusic берёт текст песни на иностранном языке, выбирает частые
 *    слова (без служебных), переводит их на язык интерфейса (Google Translate, как перевод текстов)
 *    и складывает в колоду вместе со строкой песни, где слово встретилось.
 *  - Карточки с интервальным повторением (система Лейтнера: 1, 2, 4, 8, 16 дней).
 *  - Игра «Вставь слово»: пока играет песня, в следующей строке пропущено слово — выберите его из четырёх,
 *    пока строка не прозвучала. Очки и серия.
 * Колода хранится только на этом устройстве (yrm.learn).
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const KEY = 'learn';
  const DAY = 86400000;
  const BOX_DAYS = [0, 1, 2, 4, 8, 16, 32];
  const STOP = new Set(('the a an and or but if of to in on at by for with from as is are was were be been am i you he she it we they me him her us them my your his its our their this that these those there here what who how why when where not no yes do does did have has had will would can could should just so too very oh yeah uh ooh la na hey baby got get gonna wanna im youre dont cant its ive ill id thats whats all up down out one like now know')
    .split(' '));

  const load = () => {
    const d = settings.get(KEY);
    return d && typeof d === 'object' && d.words ? d : { words: {}, stats: { correct: 0, wrong: 0, best: 0 } };
  };
  let deck = load();
  const save = ui.debounce(() => settings.set(KEY, deck), 400);

  const target = () => (V.i18n && V.i18n.lang) || 'ru';
  const wordsOf = (s) => (String(s || '').toLowerCase().match(/\p{L}[\p{L}'’-]*\p{L}|\p{L}/gu) || []).map((w) => w.replace(/[’]/g, "'"));
  const learnedCount = () => Object.values(deck.words).filter((w) => w.box >= 4).length;
  const dueList = () => Object.values(deck.words).filter((w) => (w.due || 0) <= Date.now()).sort((a, b) => (a.due || 0) - (b.due || 0));

  // ---------- Слова из песни ----------

  async function lyricsLines(t) {
    if (!t || !V.lyrics) return [];
    const d = await V.lyrics.get(t);
    if (d && d.lines) return d.lines.map((l) => l.text).filter(Boolean);
    if (d && d.plain) return String(d.plain).split(/\r?\n/).filter(Boolean);
    return [];
  }

  /** Кандидаты: частые слова песни (длиннее 2 букв, не служебные, ещё не в колоде) с примером строки. */
  async function candidates(t, limit = 24) {
    const lines = await lyricsLines(t);
    if (!lines.length) throw new Error('У этой песни нет текста');
    const freq = new Map();
    const example = new Map();
    for (const line of lines) {
      for (const w of wordsOf(line)) {
        if (w.length < 3 || STOP.has(w.replace(/'/g, '')) || /\d/.test(w)) continue;
        freq.set(w, (freq.get(w) || 0) + 1);
        if (!example.has(w)) example.set(w, line);
      }
    }
    const words = [...freq.entries()]
      .filter(([w]) => !deck.words[w])
      .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
      .slice(0, limit)
      .map(([w]) => w);
    if (!words.length) return { lang: '', items: [] };
    const r = await V.ext('translate', words, { to: target() });
    const lang = String((r && r.from) || '').split('-')[0];
    if (lang && lang === target()) throw new Error('Песня уже на вашем языке — выберите песню на иностранном');
    const items = words.map((w, i) => ({ w, tr: String((r.lines || [])[i] || ''), ex: example.get(w) || '' }))
      .filter((x) => x.tr && x.tr.toLowerCase() !== x.w);
    return { lang, items };
  }

  function addWords(items, t, lang) {
    for (const x of items) {
      deck.words[x.w] = {
        w: x.w,
        tr: x.tr,
        ex: x.ex,
        lang,
        track: t ? `${ui.artistsText(t)} — ${t.title}` : '',
        trackId: t ? String(t.id) : '',
        box: 0,
        due: Date.now(),
        added: Date.now(),
      };
    }
    deck = { ...deck };
    save();
    bus.emit('learn:changed');
    syncAch();
  }

  function grade(w, ok) {
    const x = deck.words[w];
    if (!x) return;
    x.box = ok ? Math.min(BOX_DAYS.length - 1, (x.box || 0) + 1) : 0;
    x.due = Date.now() + BOX_DAYS[x.box] * DAY;
    x.seen = (x.seen || 0) + 1;
    save();
    syncAch();
  }

  function syncAch() {
    if (!V.achievements) return;
    V.achievements.mark('wordsLearned', learnedCount());
    V.achievements.mark('quizCorrect', (deck.stats && deck.stats.correct) || 0);
  }

  /** Окно выбора слов из песни. */
  async function fromTrack(t) {
    t = t || (V.player && V.player.current);
    if (!t) {
      ui.toast('Включите песню на иностранном языке', 'error');
      return;
    }
    const list = h('div', { class: 'learn-pick' }, ui.spinner('Выбираю слова и перевожу…'));
    const m = ui.modal({
      title: `Слова из «${t.title}»`,
      width: 560,
      body: h('div', null, h('p', { class: 'muted', style: 'margin-top:0' }, 'Отметьте слова, которые хотите выучить. Перевод — на язык интерфейса.'), list),
      actions: [],
    });
    let res;
    try {
      res = await candidates(t);
    } catch (e) {
      list.replaceChildren(h('p', null, e.message || String(e)));
      return;
    }
    if (!res.items.length) {
      list.replaceChildren(h('p', null, 'Новых слов не нашлось — все уже в колоде'));
      return;
    }
    const checks = res.items.map((x) => {
      const cb = h('input', { type: 'checkbox', checked: true });
      return { x, cb, row: h('label', { class: 'learn-pick-row' }, cb, h('b', { translate: 'no' }, x.w), h('span', null, x.tr), h('small', { translate: 'no' }, x.ex)) };
    });
    list.replaceChildren(...checks.map((c) => c.row),
      h('div', { class: 'learn-pick-foot' }, ui.button('Добавить в колоду', 'plus', () => {
        const chosen = checks.filter((c) => c.cb.checked).map((c) => c.x);
        addWords(chosen, t, res.lang);
        ui.toast(`Добавлено слов: ${chosen.length}`);
        m.close();
        V.go('/learn');
      }, 'primary')));
  }

  // ---------- Игра «Вставь слово» ----------

  function quizCard() {
    const card = h('div', { class: 'learn-quiz' });
    let lines = null;
    let trackId = '';
    let askedFor = -1;
    let combo = 0;
    let score = 0;
    let current = null;

    const prepare = async () => {
      const t = V.player.current;
      if (!t || String(t.id) === trackId) return;
      trackId = String(t.id);
      lines = null;
      askedFor = -1;
      const d = await V.lyrics.get(t).catch(() => null);
      if (String((V.player.current || {}).id) !== trackId) return;
      lines = d && d.lines ? d.lines.filter((l) => l.text) : null;
      paint();
    };

    function nextQuestion() {
      if (!lines || !lines.length) return null;
      const now = V.player.currentTime || 0;
      const i = lines.findIndex((l) => l.t > now + 2.2);
      if (i < 0 || i === askedFor) return current;
      askedFor = i;
      const line = lines[i];
      const ws = wordsOf(line.text).filter((w) => w.length >= 3 && !STOP.has(w));
      if (!ws.length) return null;
      const inDeck = ws.filter((w) => deck.words[w]);
      const answer = (inDeck.length ? inDeck : ws)[Math.floor(Math.random() * (inDeck.length || ws.length))];
      const pool = [...new Set(lines.flatMap((l) => wordsOf(l.text)).filter((w) => w.length >= 3 && w !== answer && !STOP.has(w)))];
      const opts = [answer];
      while (opts.length < 4 && pool.length) opts.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      opts.sort(() => Math.random() - 0.5);
      current = { i, line, answer, opts, t: line.t, done: false };
      return current;
    }

    function paint() {
      const p = V.player;
      if (!p.current) {
        card.replaceChildren(h('div', { class: 'learn-quiz-empty' }, ui.icon('music', 22), 'Включите песню на иностранном языке с синхронным текстом'));
        return;
      }
      if (!lines) {
        card.replaceChildren(h('div', { class: 'learn-quiz-empty' }, ui.icon('lyrics', 22), 'У этой песни нет синхронного текста — игра работает с песнями, где строки идут по времени'));
        return;
      }
      const q = nextQuestion();
      if (!q) {
        card.replaceChildren(h('div', { class: 'learn-quiz-empty' }, 'Песня заканчивается — включите следующую'));
        return;
      }
      const re = new RegExp(`(^|[^\\p{L}])(${q.answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=$|[^\\p{L}])`, 'iu');
      const parts = q.line.text.split(re);
      const lineEl = h('div', { class: 'learn-quiz-line', translate: 'no' });
      if (parts.length >= 3) lineEl.append(parts[0] + parts[1], h('span', { class: 'learn-gap' }, q.done ? q.answer : '_____'), parts.slice(3).join(''));
      else lineEl.append(q.line.text);
      const left = Math.max(0, q.t - (p.currentTime || 0));
      card.replaceChildren(
        h('div', { class: 'learn-quiz-top' }, h('span', null, `Очки: ${score}`), h('span', null, combo > 1 ? `Серия ×${combo}` : ''), h('span', { class: 'learn-quiz-timer' }, q.done ? '' : `${left.toFixed(1)} с`)),
        lineEl,
        h('div', { class: 'learn-quiz-opts' }, q.opts.map((o) => h('button', {
          type: 'button',
          class: 'learn-opt' + (q.done ? (o === q.answer ? ' right' : o === q.picked ? ' wrong' : '') : ''),
          disabled: q.done,
          translate: 'no',
          onclick: () => pick(o),
        }, o))));
    }

    function pick(o) {
      const q = current;
      if (!q || q.done) return;
      q.done = true;
      q.picked = o;
      const ok = o === q.answer && (V.player.currentTime || 0) <= q.t + 0.5;
      deck.stats = deck.stats || { correct: 0, wrong: 0, best: 0 };
      if (ok) {
        combo += 1;
        score += 10 * Math.min(combo, 5);
        deck.stats.correct += 1;
        deck.stats.best = Math.max(deck.stats.best || 0, combo);
      } else {
        combo = 0;
        deck.stats.wrong += 1;
      }
      if (deck.words[q.answer]) grade(q.answer, ok);
      save();
      syncAch();
      paint();
    }

    const tick = setInterval(() => {
      if (!card.isConnected) {
        clearInterval(tick);
        return;
      }
      if (V.player.paused) return;
      if (current && !current.done && (V.player.currentTime || 0) > current.t + 0.6) {
        current.done = true;
        current.picked = '';
        combo = 0;
      }
      paint();
    }, 250);
    ui.live(card, 'player:track', () => {
      current = null;
      prepare();
    });
    prepare().then(paint);
    paint();
    return card;
  }

  // ---------- Карточки ----------

  function flashcards(root, onDone) {
    const due = dueList();
    let i = 0;
    let shown = false;
    const card = h('div', { class: 'learn-card' });
    const paint = () => {
      const x = due[i];
      if (!x) {
        card.replaceChildren(h('div', { class: 'learn-quiz-empty' }, ui.icon('check', 22), 'На сегодня всё повторено!'));
        if (onDone) onDone();
        return;
      }
      const ex = x.ex ? x.ex.replace(new RegExp(`(${x.w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'iu'), '[$1]') : '';
      card.replaceChildren(
        h('div', { class: 'learn-card-n' }, `${i + 1} из ${due.length}`),
        h('div', { class: 'learn-card-word', translate: 'no' }, x.w),
        ex ? h('div', { class: 'learn-card-ex', translate: 'no' }, ex.split(/(\[[^\]]+\])/).map((s) => (/^\[.*\]$/.test(s) ? h('b', null, s.slice(1, -1)) : s))) : null,
        x.track ? h('div', { class: 'learn-card-track', translate: 'no' }, x.track) : null,
        shown
          ? h('div', { class: 'learn-card-tr' }, x.tr)
          : ui.button('Показать перевод', 'eye', () => { shown = true; paint(); }),
        shown ? h('div', { class: 'learn-card-btns' },
          ui.button('Не помню', 'close', () => { grade(x.w, false); i += 1; shown = false; paint(); }),
          ui.button('Помню', 'check', () => { grade(x.w, true); i += 1; shown = false; paint(); }, 'primary')) : null);
    };
    paint();
    root.replaceChildren(card);
  }

  // ---------- Раздел ----------

  V.views = V.views || {};
  V.views.learn = async (root) => {
    const stats = h('div', { class: 'learn-stats' });
    const paintStats = () => {
      const all = Object.values(deck.words);
      stats.replaceChildren(
        h('div', null, h('b', null, String(all.length)), h('span', null, 'слов в колоде')),
        h('div', null, h('b', null, String(learnedCount())), h('span', null, 'выучено')),
        h('div', null, h('b', null, String(dueList().length)), h('span', null, 'повторить сегодня')),
        h('div', null, h('b', null, String((deck.stats && deck.stats.best) || 0)), h('span', null, 'лучшая серия в игре')));
    };
    paintStats();
    const cardsSlot = h('div', { class: 'learn-slot' });
    const words = h('div', { class: 'learn-words' });
    const paintWords = () => {
      const all = Object.values(deck.words).sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 200);
      words.replaceChildren(...(all.length ? all.map((x) => h('div', { class: 'learn-word' },
        h('b', { translate: 'no' }, x.w), h('span', null, x.tr), h('i', { class: `learn-box b${x.box || 0}`, title: `Уровень ${x.box || 0} из 6` }),
        ui.iconButton('trash', 'Убрать из колоды', () => { delete deck.words[x.w]; save(); paintWords(); paintStats(); }, { size: 14 }))) : [h('p', { class: 'muted' }, 'Колода пуста. Включите песню на иностранном языке и нажмите «Добавить слова из песни» — или кнопку «Учить слова» у текста песни.')]));
    };
    paintWords();
    const cur = V.player.current;
    const wrap = h('div', { class: 'view view-learn' },
      h('div', { class: 'view-head' }, h('div', { class: 'view-kicker' }, 'Язык по песням'), h('h1', { class: 'view-title' }, 'Учить язык')),
      stats,
      h('div', { class: 'learn-grid' },
        h('section', { class: 'learn-panel' },
          h('h2', null, ui.icon('gamepad', 18), 'Вставь слово'),
          h('p', { class: 'muted' }, 'Играет песня — в следующей строке пропущено слово. Успейте выбрать его, пока строка не прозвучала.'),
          quizCard()),
        h('section', { class: 'learn-panel' },
          h('h2', null, ui.icon('layers', 18), 'Карточки'),
          h('p', { class: 'muted' }, 'Повторение по интервалам: помните — слово вернётся позже, не помните — завтра.'),
          cardsSlot,
          ui.button(cur ? `Добавить слова из «${cur.title}»` : 'Добавить слова из песни', 'plus', () => fromTrack()))),
      h('section', { class: 'learn-panel' }, h('h2', null, ui.icon('library', 18), 'Колода'), words));
    root.replaceChildren(wrap);
    if (dueList().length) {
      cardsSlot.append(ui.button(`Повторить слова (${dueList().length})`, 'play', () => flashcards(cardsSlot, () => paintStats()), 'primary'));
    }
    ui.live(wrap, 'learn:changed', () => {
      paintStats();
      paintWords();
    });
  };

  V.learn = { fromTrack, candidates, deck: () => deck, learnedCount };
})();
