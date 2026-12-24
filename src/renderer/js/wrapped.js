'use strict';

/*
 * «Итоги года» — как сторис: слайды поверх приложения, листаются сами (или кликом / стрелками),
 * в конце — итоговая карточка: сохранить картинкой, скопировать, включить треки года, создать плейлист.
 *
 * Данные:
 *  - история прослушиваний ReMusic (history.js) — минуты, топ исполнителей и треков, время суток,
 *    источники (Яндекс / SoundCloud / YouTube / Spotify / файлы), серии дней;
 *  - лайки Яндекс Музыки с датами — работают и за то время, когда ReMusic ещё не вёл историю.
 * Кнопка — справа сверху на главной («Итоги 2026»).
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  /** Итоги какого года показывать: в январе — прошлого. */
  const currentYear = () => {
    const d = new Date();
    return d.getMonth() === 0 && d.getDate() <= 20 ? d.getFullYear() - 1 : d.getFullYear();
  };

  const GENRES = {
    pop: 'Поп', ruspop: 'Русская поп-музыка', rusrap: 'Русский рэп', foreignrap: 'Зарубежный рэп', rap: 'Рэп', hiphop: 'Хип-хоп',
    rock: 'Рок', rusrock: 'Русский рок', alternative: 'Альтернатива', indie: 'Инди', 'local-indie': 'Локальное инди', metal: 'Метал',
    punk: 'Панк', electronics: 'Электроника', dance: 'Танцевальная', house: 'Хаус', techno: 'Техно', trance: 'Транс', dnb: 'Драм-н-бейс',
    dubstep: 'Дабстеп', edm: 'EDM', phonk: 'Фонк', lofi: 'Lo-fi', rnb: 'R&B', soul: 'Соул', jazz: 'Джаз', blues: 'Блюз',
    classical: 'Классика', classicalmusic: 'Классика', soundtrack: 'Саундтреки', films: 'Музыка из фильмов', videogame: 'Музыка из игр',
    anime: 'Аниме', folk: 'Фолк', country: 'Кантри', reggae: 'Регги', estrada: 'Эстрада', shanson: 'Шансон', kpop: 'K-pop',
    jpop: 'J-pop', latinfolk: 'Латино', relax: 'Релакс', ambient: 'Эмбиент', posthardcore: 'Пост-хардкор', hardrock: 'Хард-рок',
    rnr: 'Рок-н-ролл', disco: 'Диско', funk: 'Фанк', children: 'Детская', newage: 'Нью-эйдж', experimental: 'Эксперимент',
  };
  const genreName = (g) => GENRES[g] || (g ? g.charAt(0).toUpperCase() + g.slice(1) : '');
  const SOURCES = {
    yandex: ['Яндекс Музыка', '#ffcc00'],
    soundcloud: ['SoundCloud', '#ff5500'],
    youtube: ['YouTube', '#ff2b2b'],
    spotify: ['Spotify', '#1ed760'],
    applemusic: ['Apple Music', '#fa57c1'],
    file: ['Свои файлы', '#8fa3ff'],
    link: ['Ссылки', '#9aa0a6'],
  };

  // ---------- Подсчёт ----------

  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const parseDay = (k) => {
    const [y, m, dd] = String(k).split('-').map(Number);
    return new Date(y, m - 1, dd).getTime();
  };
  const coverOf = (snap) => snap && (snap.coverUri || (snap.albums && snap.albums[0] && snap.albums[0].coverUri)) || '';

  async function likesOfYear(year) {
    const lib = V.lib;
    if (!lib || (lib.account && lib.account.guest)) return { count: 0, tracks: [], first: null, last: null };
    let raw = lib.likedRaw;
    if (!raw) {
      try {
        raw = await V.call('likedTracks');
      } catch {
        raw = [];
      }
    }
    const from = new Date(year, 0, 1).getTime();
    const to = new Date(year + 1, 0, 1).getTime();
    const items = (raw || []).map((x) => ({ ...x, ms: Date.parse(x.timestamp) || 0 })).filter((x) => x.ms >= from && x.ms < to);
    items.sort((a, b) => a.ms - b.ms);
    const keys = items.slice(-600).map((x) => (x.albumId ? `${x.id}:${x.albumId}` : String(x.id)));
    const tracks = [];
    for (let i = 0; i < keys.length; i += 200) {
      try {
        const got = await V.call('tracks', keys.slice(i, i + 200));
        tracks.push(...(got || []));
      } catch {
        break;
      }
    }
    const byId = new Map(tracks.map((t) => [String(t.id), t]));
    const pick = (x) => (x ? { track: byId.get(String(x.id)) || null, ms: x.ms } : null);
    return { count: items.length, tracks, first: pick(items[0]), last: pick(items[items.length - 1]) };
  }

  async function compute(year) {
    await (V.history ? V.history.ready : Promise.resolve());
    const recs = V.history ? V.history.yearRange(year) : [];
    const counted = recs.filter((r) => r.p >= 30 || r.f);
    const sec = recs.reduce((s, r) => s + r.p, 0);

    const artists = new Map();
    const tracks = new Map();
    const hours = new Array(24).fill(0);
    const sources = new Map();
    const genres = new Map();
    const decades = new Map();
    const days = new Map();
    for (const r of recs) {
      const tr = r.tr || {};
      const al = (tr.albums && tr.albums[0]) || {};
      days.set(dayKey(r.st || r.at), (days.get(dayKey(r.st || r.at)) || 0) + r.p);
      sources.set(r.src, (sources.get(r.src) || 0) + r.p);
      for (const ar of (tr.artists || []).slice(0, 2)) {
        const id = ar.id || `n:${ar.name}`;
        const x = artists.get(id) || { id: ar.id, name: ar.name, sec: 0, plays: 0, cover: '', coverSec: 0 };
        x.sec += r.p;
        if (r.p >= 30 || r.f) x.plays += 1;
        if (!x.cover || r.p > x.coverSec) {
          x.cover = coverOf(tr) || x.cover;
          x.coverSec = r.p;
        }
        artists.set(id, x);
      }
      if (r.p >= 30 || r.f) {
        const t = tracks.get(r.k) || { key: r.k, snap: tr, plays: 0, sec: 0 };
        t.plays += 1;
        t.sec += r.p;
        tracks.set(r.k, t);
        hours[new Date(r.st || r.at).getHours()] += 1;
        if (al.genre) genres.set(al.genre, (genres.get(al.genre) || 0) + 1);
        if (al.year > 1900) {
          const dec = Math.floor(al.year / 10) * 10;
          decades.set(dec, (decades.get(dec) || 0) + 1);
        }
      }
    }

    // Лайки года (Яндекс): работают и без истории.
    const likes = await likesOfYear(year).catch(() => ({ count: 0, tracks: [], first: null, last: null }));
    for (const t of likes.tracks) {
      const al = (t.albums && t.albums[0]) || {};
      if (al.genre) genres.set(al.genre, (genres.get(al.genre) || 0) + 0.5);
      if (al.year > 1900) {
        const dec = Math.floor(al.year / 10) * 10;
        decades.set(dec, (decades.get(dec) || 0) + 0.5);
      }
    }
    // Мало истории — топ исполнителей по лайкам года.
    let topArtists = [...artists.values()].sort((a, b) => b.sec - a.sec).slice(0, 5);
    let artistsBy = 'time';
    if (sec < 5 * 3600 && likes.tracks.length >= 10) {
      const m = new Map();
      for (const t of likes.tracks) {
        for (const ar of (t.artists || []).slice(0, 2)) {
          const x = m.get(ar.id) || { id: ar.id, name: ar.name, likes: 0, cover: ui.trackCover(t) || '' };
          x.likes += 1;
          m.set(ar.id, x);
        }
      }
      topArtists = [...m.values()].sort((a, b) => b.likes - a.likes).slice(0, 5);
      artistsBy = 'likes';
    }
    const topTracks = [...tracks.values()].sort((a, b) => b.plays - a.plays || b.sec - a.sec).slice(0, 5);

    // Серия дней подряд (хотя бы 10 минут) и самый музыкальный день.
    const qual = [...days.entries()].filter(([, s]) => s >= 600).map(([k]) => k).sort();
    let best = 0;
    let run = 0;
    let prev = null;
    for (const k of qual) {
      const [y, mo, d] = k.split('-').map(Number);
      const t = new Date(y, mo - 1, d).getTime();
      run = prev !== null && Math.round((t - prev) / 86400000) === 1 ? run + 1 : 1;
      prev = t;
      if (run > best) best = run;
    }
    const busiest = [...days.entries()].sort((a, b) => b[1] - a[1])[0] || null;

    const totalPlays = hours.reduce((s, n) => s + n, 0);
    const part = (a, b) => hours.slice(a, b).reduce((s, n) => s + n, 0);
    const parts = { night: part(0, 5), morning: part(5, 11), day: part(11, 17), evening: part(17, 24) };
    let persona = 'evening';
    if (totalPlays) {
      persona = Object.entries(parts).sort((a, b) => b[1] - a[1])[0][0];
      if (parts.night / totalPlays >= 0.22) persona = 'night';
    }

    const firstAt = V.history && V.history.since();
    const historyFrom = firstAt && firstAt > new Date(year, 0, 8).getTime() && firstAt < new Date(year + 1, 0, 1).getTime() ? firstAt : 0;

    return {
      year,
      sec,
      minutes: Math.round(sec / 60),
      plays: counted.length,
      distinctTracks: tracks.size,
      distinctArtists: artists.size,
      topArtists,
      artistsBy,
      topTracks,
      hours,
      persona,
      sources: [...sources.entries()].sort((a, b) => b[1] - a[1]),
      genres: [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([g]) => g),
      decade: ([...decades.entries()].sort((a, b) => b[1] - a[1])[0] || [0])[0],
      bestStreak: best,
      busiest,
      likes,
      achievements: V.achievements ? V.achievements.unlockedIn(year) : [],
      historyFrom,
    };
  }

  // ---------- Слайды ----------

  const PERSONAS = {
    night: { icon: 'moon', title: 'Ночная сова', text: 'Самое музыкальное время — после полуночи. Пока все спят, у вас концерт.' },
    morning: { icon: 'sun', title: 'Жаворонок', text: 'Ваш день начинается с музыки: больше всего вы слушаете утром.' },
    day: { icon: 'sparkles', title: 'Саундтрек дня', text: 'Музыка сопровождает вас весь день — работа, учёба, дорога.' },
    evening: { icon: 'flame', title: 'Вечерний мечтатель', text: 'Главное время для музыки — вечер, когда день наконец закончился.' },
  };

  const fmtInt = (n) => (ui.fmtNumber ? ui.fmtNumber(Math.round(n)) : String(Math.round(n)));
  const locale = () => (V.i18n && V.i18n.locale ? V.i18n.locale() : 'ru-RU');
  const fmtDay = (ms) => new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });

  function countUp(el, to, ms = 1400) {
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmtInt(to * e);
      if (k < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return el;
  }

  const coverImg = (uri, size = 200, cls = '') => (uri ? h('img', { class: `wr-cover ${cls}`, src: ui.cover(uri, size), alt: '', crossorigin: 'anonymous' }) : h('div', { class: `wr-cover wr-cover-empty ${cls}` }, ui.icon('music', 28)));
  const snapArtists = (s) => (s && s.artists ? s.artists.map((a) => a.name).join(', ') : '');

  function slides(d) {
    const list = [];
    list.push({
      cls: 'wr-intro',
      el: () => h('div', { class: 'wr-slide-in' },
        h('div', { class: 'wr-kicker' }, 'ReMusic'),
        h('div', { class: 'wr-year' }, String(d.year)),
        h('div', { class: 'wr-title' }, 'Ваш год в музыке'),
        h('div', { class: 'wr-sub' }, 'Всё, что звучало у вас в наушниках — от первого трека до последнего')),
    });
    if (d.minutes > 0) {
      list.push({
        cls: 'wr-minutes',
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, 'Вы слушали музыку'),
          h('div', { class: 'wr-big' }, countUp(h('span'), d.minutes)),
          h('div', { class: 'wr-title' }, ui.plural(d.minutes, 'минуту', 'минуты', 'минут')),
          h('div', { class: 'wr-sub' }, d.minutes >= 1440
            ? `Это ${fmtInt(d.minutes / 1440)} ${ui.plural(Math.round(d.minutes / 1440), 'сутки', 'суток', 'суток')} без перерыва · ${fmtInt(d.plays)} ${ui.plural(d.plays, 'трек', 'трека', 'треков')}`
            : `${fmtInt(d.plays)} ${ui.plural(d.plays, 'трек', 'трека', 'треков')} · ${fmtInt(d.distinctArtists)} ${ui.plural(d.distinctArtists, 'исполнитель', 'исполнителя', 'исполнителей')}`),
          d.historyFrom ? h('div', { class: 'wr-note' }, `ReMusic считает прослушивания с ${fmtDay(d.historyFrom)} — в следующем году итоги будут полными`) : null),
      });
    }
    if (d.topArtists.length) {
      const top = d.topArtists[0];
      list.push({
        cls: 'wr-artists',
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, d.artistsBy === 'likes' ? 'Больше всего лайков' : 'Исполнитель года'),
          coverImg(top.cover, 400, 'wr-cover-hero round'),
          h('div', { class: 'wr-title', translate: 'no' }, top.name),
          h('div', { class: 'wr-sub' }, d.artistsBy === 'likes'
            ? `${fmtInt(top.likes)} ${ui.plural(top.likes, 'трек', 'трека', 'треков')} в «Мне нравится» за год`
            : `${fmtInt(top.sec / 3600 >= 1 ? top.sec / 3600 : top.sec / 60)} ${top.sec / 3600 >= 1 ? 'ч' : 'мин'} вместе`),
          d.topArtists.length > 1 ? h('ol', { class: 'wr-rank', start: '2', translate: 'no' }, d.topArtists.slice(1).map((a) => h('li', null, a.name))) : null),
      });
    }
    if (d.topTracks.length) {
      list.push({
        cls: 'wr-tracks',
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, 'Треки года'),
          h('div', { class: 'wr-tracklist' }, d.topTracks.map((t, i) => h('div', { class: 'wr-track', style: { animationDelay: `${0.15 + i * 0.12}s` } },
            h('b', { class: 'wr-track-n' }, String(i + 1)),
            coverImg(coverOf(t.snap), 100),
            h('div', { class: 'wr-track-text', translate: 'no' }, h('b', null, t.snap.title || ''), h('span', null, snapArtists(t.snap))),
            h('span', { class: 'wr-track-plays' }, `${fmtInt(t.plays)}×`))))),
      });
    }
    if (d.likes.count > 0) {
      const f = d.likes.first && d.likes.first.track;
      const l = d.likes.last && d.likes.last.track;
      list.push({
        cls: 'wr-likes',
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, 'В «Мне нравится» добавилось'),
          h('div', { class: 'wr-big' }, countUp(h('span'), d.likes.count)),
          h('div', { class: 'wr-title' }, ui.plural(d.likes.count, 'трек', 'трека', 'треков')),
          h('div', { class: 'wr-pair' },
            f ? h('div', { class: 'wr-pair-item' }, h('small', null, `Первый лайк · ${fmtDay(d.likes.first.ms)}`), coverImg(ui.trackCover(f), 200), h('b', { translate: 'no' }, f.title), h('span', { translate: 'no' }, ui.artistsText(f))) : null,
            l && l !== f ? h('div', { class: 'wr-pair-item' }, h('small', null, `Последний · ${fmtDay(d.likes.last.ms)}`), coverImg(ui.trackCover(l), 200), h('b', { translate: 'no' }, l.title), h('span', { translate: 'no' }, ui.artistsText(l))) : null)),
      });
    }
    if (d.genres.length || d.decade) {
      list.push({
        cls: 'wr-genres',
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, 'Ваш звук'),
          d.genres.length ? h('div', { class: 'wr-title' }, genreName(d.genres[0])) : null,
          d.genres.length > 1 ? h('div', { class: 'wr-chips' }, d.genres.slice(1).map((g, i) => h('span', { class: 'wr-chip', style: { animationDelay: `${0.2 + i * 0.1}s` } }, genreName(g)))) : null,
          d.decade ? h('div', { class: 'wr-sub' }, `Ваше десятилетие — ${d.decade}-е`) : null),
      });
    }
    if (d.plays >= 10) {
      const p = PERSONAS[d.persona];
      const max = Math.max(1, ...d.hours);
      list.push({
        cls: `wr-persona wr-p-${d.persona}`,
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, 'Вы —'),
          h('div', { class: 'wr-persona-ico' }, ui.icon(p.icon, 54)),
          h('div', { class: 'wr-title' }, p.title),
          h('div', { class: 'wr-sub' }, p.text),
          h('div', { class: 'wr-hours', 'aria-hidden': 'true' }, d.hours.map((n, i) => h('i', { style: { height: `${8 + (n / max) * 92}%`, animationDelay: `${i * 0.03}s` }, title: `${i}:00` }))),
          h('div', { class: 'wr-hours-axis' }, h('span', null, '0:00'), h('span', null, '12:00'), h('span', null, '23:00'))),
      });
    }
    if (d.sec > 0) {
      const total = d.sources.reduce((s, [, v]) => s + v, 0) || 1;
      list.push({
        cls: 'wr-sources',
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, 'Откуда звучала музыка'),
          h('div', { class: 'wr-stack' }, d.sources.map(([src, v]) => h('i', { style: { flexGrow: String(v), background: (SOURCES[src] || SOURCES.link)[1] }, title: (SOURCES[src] || [src])[0] }))),
          h('div', { class: 'wr-legend' }, d.sources.map(([src, v]) => h('span', null, h('i', { style: { background: (SOURCES[src] || SOURCES.link)[1] } }), `${(SOURCES[src] || [src])[0]} — ${Math.max(1, Math.round((v / total) * 100))}%`))),
          h('div', { class: 'wr-facts' },
            d.bestStreak > 1 ? h('div', null, h('b', null, fmtInt(d.bestStreak)), h('span', null, 'дней подряд с музыкой')) : null,
            d.busiest ? h('div', null, h('b', null, fmtDay(parseDay(d.busiest[0]))), h('span', null, `самый музыкальный день — ${fmtInt(d.busiest[1] / 60)} мин`)) : null,
            h('div', null, h('b', null, fmtInt(d.distinctTracks)), h('span', null, 'разных треков')))),
      });
    }
    if (d.achievements.length) {
      list.push({
        cls: 'wr-ach',
        el: () => h('div', { class: 'wr-slide-in' },
          h('div', { class: 'wr-kicker' }, 'Достижения года'),
          h('div', { class: 'wr-big' }, countUp(h('span'), d.achievements.length, 900)),
          h('div', { class: 'wr-badges' }, d.achievements.slice(0, 12).map((a, i) => h('div', { class: `ach-badge tier-${a.tier}`, title: a.title, style: { animationDelay: `${0.2 + i * 0.07}s` } }, ui.icon(a.icon, 24)))),
          h('div', { class: 'wr-sub' }, d.achievements.slice(0, 3).map((a) => a.title).join(' · '))),
      });
    }
    list.push({ cls: 'wr-final', final: true, el: () => finalSlide(d) });
    return list;
  }

  // ---------- Итоговая карточка ----------

  function summaryCard(d) {
    const p = PERSONAS[d.persona];
    return h('div', { class: 'wr-card' },
      h('div', { class: 'wr-card-head' }, V.panels && V.panels.logoMark ? V.panels.logoMark(28) : null, h('b', null, 'ReMusic'), h('span', null, String(d.year))),
      h('div', { class: 'wr-card-grid' },
        h('div', { class: 'wr-card-col' }, h('small', null, 'Исполнители'), h('ol', { translate: 'no' }, d.topArtists.slice(0, 5).map((a) => h('li', null, a.name)))),
        h('div', { class: 'wr-card-col' }, h('small', null, 'Треки'), h('ol', { translate: 'no' }, d.topTracks.slice(0, 5).map((t) => h('li', null, t.snap.title))))),
      h('div', { class: 'wr-card-stats' },
        d.minutes ? h('div', null, h('small', null, 'Минут'), h('b', null, fmtInt(d.minutes))) : null,
        d.likes.count ? h('div', null, h('small', null, 'Новых лайков'), h('b', null, fmtInt(d.likes.count))) : null,
        d.genres.length ? h('div', null, h('small', null, 'Жанр'), h('b', null, genreName(d.genres[0]))) : null,
        d.plays >= 10 ? h('div', null, h('small', null, 'Вы —'), h('b', null, p.title)) : null));
  }

  function finalSlide(d) {
    const buttons = h('div', { class: 'wr-actions' },
      ui.button('Сохранить картинку', 'download', () => exportImage(d, 'save')),
      ui.button('Скопировать', 'copy', () => exportImage(d, 'copy')),
      d.topTracks.length ? ui.button('Слушать треки года', 'play', () => playTop(d)) : null,
      d.topTracks.length >= 3 && V.lib && V.lib.account && !V.lib.account.guest ? ui.button(`Плейлист «Мой ${d.year}»`, 'playlist', () => makePlaylist(d)) : null);
    if (V.achievements) V.achievements.mark('wrapped', true);
    return h('div', { class: 'wr-slide-in' }, summaryCard(d), buttons);
  }

  async function tracksForPlay(d) {
    const snaps = d.topTracks.map((t) => t.snap);
    const ya = snaps.filter((s) => !s.external).map((s) => (s.albums && s.albums[0] && s.albums[0].id ? `${s.id}:${s.albums[0].id}` : s.id));
    let full = [];
    if (ya.length) {
      try {
        full = await V.call('tracks', ya);
      } catch {
        full = [];
      }
    }
    const byId = new Map(full.map((t) => [String(t.id), t]));
    return snaps.map((s) => (s.external ? s : byId.get(String(s.id)) || null)).filter(Boolean);
  }

  async function playTop(d) {
    const list = await tracksForPlay(d);
    if (!list.length) {
      ui.toast('Не удалось загрузить треки', 'error');
      return;
    }
    V.player.playList(list, 0, { type: 'wrapped', key: `wrapped:${d.year}`, title: `Итоги ${d.year}` });
    close();
  }

  async function makePlaylist(d) {
    try {
      const list = (await tracksForPlay(d)).filter((t) => !t.external);
      if (!list.length) throw new Error('Нет треков Яндекс Музыки для плейлиста');
      const p = await V.call('playlistCreate', `Мой ${d.year} · ReMusic`, 'private');
      for (const t of list) await V.call('playlistInsert', p.kind, String(t.id), V.lib.albumIdOf(t));
      if (V.lib.refreshPlaylists) V.lib.refreshPlaylists().then(() => bus.emit('playlists')).catch(() => {});
      ui.toast(`Плейлист «Мой ${d.year} · ReMusic» создан`);
    } catch (e) {
      ui.toast(e.message || 'Не удалось создать плейлист', 'error');
    }
  }

  // Картинка 1080×1920 для сторис: рисуем на canvas (обложки — если сервер разрешает CORS).
  function loadImg(src) {
    return new Promise((resolve) => {
      if (!src) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  async function drawCard(d, withCovers) {
    const W = 1080;
    const H = 1920;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const accent = (V.color && V.color.cover && V.color.cover()) || '#7c5cff';
    const grd = g.createLinearGradient(0, 0, W, H);
    grd.addColorStop(0, accent);
    grd.addColorStop(0.55, '#1a1426');
    grd.addColorStop(1, '#07060b');
    g.fillStyle = grd;
    g.fillRect(0, 0, W, H);
    const font = (w, s) => `${w} ${s}px "Inter", "Segoe UI", system-ui, sans-serif`;
    const clipText = (t, max) => {
      let s = String(t || '');
      while (s.length > 1 && g.measureText(s).width > max) s = s.slice(0, -2);
      return s === String(t || '') ? s : `${s.trimEnd()}…`;
    };
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.font = font(700, 44);
    g.fillText('ReMusic', 90, 140);
    g.fillStyle = '#fff';
    g.font = font(900, 220);
    g.fillText(String(d.year), 80, 360);
    g.font = font(600, 48);
    g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillText('Мой год в музыке', 92, 440);

    let y = 560;
    const heroCover = withCovers && d.topArtists[0] ? await loadImg(ui.cover(d.topArtists[0].cover, 400)) : null;
    if (heroCover) {
      g.save();
      g.beginPath();
      g.arc(W - 200, 300, 130, 0, Math.PI * 2);
      g.clip();
      g.drawImage(heroCover, W - 330, 170, 260, 260);
      g.restore();
    }
    const col = (title, items, x) => {
      g.fillStyle = 'rgba(255,255,255,0.6)';
      g.font = font(700, 34);
      g.fillText(title.toUpperCase(), x, y);
      items.forEach((t, i) => {
        g.fillStyle = '#fff';
        g.font = font(i === 0 ? 800 : 600, i === 0 ? 46 : 40);
        g.fillText(clipText(`${i + 1}. ${t}`, 430), x, y + 80 + i * 70);
      });
    };
    col('Исполнители', d.topArtists.slice(0, 5).map((a) => a.name), 90);
    col('Треки', d.topTracks.slice(0, 5).map((t) => t.snap.title), 560);
    y += 520;

    const stats = [];
    if (d.minutes) stats.push(['Минут', fmtInt(d.minutes)]);
    if (d.likes.count) stats.push(['Новых лайков', fmtInt(d.likes.count)]);
    if (d.genres.length) stats.push(['Жанр', genreName(d.genres[0])]);
    if (d.plays >= 10) stats.push(['Вы —', PERSONAS[d.persona].title]);
    stats.slice(0, 4).forEach(([k, v], i) => {
      const x = 90 + (i % 2) * 470;
      const yy = y + Math.floor(i / 2) * 200;
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.beginPath();
      if (g.roundRect) g.roundRect(x - 20, yy - 70, 440, 170, 28);
      else g.rect(x - 20, yy - 70, 440, 170);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.6)';
      g.font = font(700, 32);
      g.fillText(k, x + 10, yy - 10);
      g.fillStyle = '#fff';
      g.font = font(900, 56);
      g.fillText(clipText(v, 400), x + 10, yy + 60);
    });
    // Обложки треков года — лентой внизу.
    if (withCovers && d.topTracks.length) {
      const imgs = await Promise.all(d.topTracks.slice(0, 5).map((t) => loadImg(ui.cover(coverOf(t.snap), 200))));
      const size = 168;
      imgs.forEach((img, i) => {
        if (!img) return;
        const x = 90 + i * (size + 22);
        const yy = H - 400;
        g.save();
        g.beginPath();
        if (g.roundRect) g.roundRect(x, yy, size, size, 22);
        else g.rect(x, yy, size, size);
        g.clip();
        g.drawImage(img, x, yy, size, size);
        g.restore();
      });
    }
    g.fillStyle = 'rgba(255,255,255,0.5)';
    g.font = font(600, 30);
    g.fillText('Сделано в ReMusic', 90, H - 90);
    return c;
  }

  async function exportImage(d, how) {
    let canvas = await drawCard(d, true);
    let url = '';
    try {
      url = canvas.toDataURL('image/png');
    } catch {
      canvas = await drawCard(d, false); // обложки без CORS «портят» canvas — рисуем без них
      url = canvas.toDataURL('image/png');
    }
    if (how === 'copy') {
      const ok = window.yrm && window.yrm.copyImage ? await window.yrm.copyImage(url) : false;
      ui.toast(ok ? 'Картинка скопирована' : 'Не удалось скопировать', ok ? 'info' : 'error');
      return;
    }
    if (window.yrm && window.yrm.saveImage) {
      const r = await window.yrm.saveImage(url, `ReMusic ${d.year}`);
      if (r && r.ok) ui.toast('Картинка сохранена');
      return;
    }
    const a = h('a', { href: url, download: `ReMusic-${d.year}.png` });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // ---------- Показ ----------

  let overlay = null;
  let timer = 0;
  let onKey = null;

  function close() {
    clearTimeout(timer);
    if (onKey) document.removeEventListener('keydown', onKey, true);
    onKey = null;
    if (overlay) {
      const o = overlay;
      overlay = null;
      o.classList.add('out');
      setTimeout(() => o.remove(), 300);
    }
  }

  async function open(year = currentYear()) {
    close();
    overlay = h('div', { class: 'wrapped', role: 'dialog', 'aria-label': `Итоги ${year}` },
      h('div', { class: 'wr-bg', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      h('div', { class: 'wr-loading' }, ui.spinner('Собираем ваш год…')));
    document.body.append(overlay);
    const me = overlay;
    let d;
    try {
      d = await compute(year);
    } catch (e) {
      console.error('wrapped', e);
      ui.toast('Не удалось собрать итоги', 'error');
      close();
      return;
    }
    if (overlay !== me) return;
    const list = slides(d);
    if (list.length <= 2 && !d.likes.count) {
      me.querySelector('.wr-loading').replaceChildren(h('div', { class: 'wr-empty' },
        h('div', { class: 'wr-year' }, String(year)),
        h('div', { class: 'wr-title' }, 'Итоги ещё впереди'),
        h('div', { class: 'wr-sub' }, 'ReMusic только начал вести историю прослушиваний. Слушайте музыку — и здесь появится ваш год.'),
        ui.button('Закрыть', 'close', close)));
      return;
    }
    let idx = 0;
    const bars = h('div', { class: 'wr-bars' }, list.map(() => h('span', null, h('i'))));
    const stage = h('div', { class: 'wr-stage' });
    const closeBtn = ui.iconButton('close', 'Закрыть', close, { cls: 'wr-close' });
    const prevZone = h('button', { type: 'button', class: 'wr-zone wr-zone-prev', 'aria-label': 'Назад', onclick: () => go(idx - 1) });
    const nextZone = h('button', { type: 'button', class: 'wr-zone wr-zone-next', 'aria-label': 'Дальше', onclick: () => go(idx + 1) });
    me.replaceChildren(me.querySelector('.wr-bg'), bars, closeBtn, stage, prevZone, nextZone);
    const DURATION = 6500;
    let paused = false;
    function go(i) {
      if (i < 0 || i >= list.length) return;
      idx = i;
      const s = list[idx];
      stage.className = `wr-stage ${s.cls}`;
      me.dataset.slide = String(idx);
      stage.replaceChildren(h('div', { class: 'wr-slide' }, s.el()));
      [...bars.children].forEach((b, j) => {
        b.className = j < idx || (s.final && j === idx) ? 'done' : j === idx ? 'now' : '';
        b.firstChild.style.animationDuration = `${DURATION}ms`;
      });
      nextZone.hidden = !!s.final;
      clearTimeout(timer);
      if (!s.final) timer = setTimeout(() => { if (!paused) go(idx + 1); }, DURATION);
    }
    me.addEventListener('pointerdown', () => { paused = true; me.classList.add('paused'); });
    me.addEventListener('pointerup', () => {
      paused = false;
      me.classList.remove('paused');
      clearTimeout(timer);
      if (!list[idx].final) timer = setTimeout(() => go(idx + 1), 2500);
    });
    onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); go(idx + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(idx - 1); }
    };
    document.addEventListener('keydown', onKey, true);
    go(0);
  }

  // ---------- Выбор: итоги Яндекс Музыки или ReMusic ----------

  /** Плейлист итогов года от Яндекса («Мой 2026», «Ваш 2026», «Распаковка»…), если он есть в аккаунте. */
  async function findYandexYearPlaylist(year) {
    const re = new RegExp(`(${year}|итог|распаков|wrapped|rewind)`, 'i');
    const isYear = (p) => p && p.kind !== undefined && (
      /rewind|wrapped|year|summary|itog/i.test(String(p.generatedPlaylistType || p.type || ''))
      || (re.test(String(p.title || '')) && String(p.title || '').includes(String(year))));
    const pools = [];
    try {
      const r = await V.call('landing', ['personalplaylists']);
      for (const b of (r && r.blocks) || []) for (const e of b.entities || []) if (e && e.data) pools.push(e.data.data || e.data);
    } catch { /* ignore */ }
    try {
      const f = await V.call('feed');
      for (const g of (f && f.generatedPlaylists) || []) if (g && g.data) pools.push({ ...g.data, generatedPlaylistType: g.type || g.data.generatedPlaylistType });
    } catch { /* ignore */ }
    try {
      for (const p of (await V.call('userPlaylists')) || []) pools.push(p);
    } catch { /* ignore */ }
    return pools.find(isYear) || null;
  }

  function openYandex(year) {
    if (window.yrm && window.yrm.yandexReview) {
      window.yrm.yandexReview(year);
    } else if (window.yrm && window.yrm.openExternal) {
      window.yrm.openExternal('https://music.yandex.ru/');
      ui.toast('Итоги откроются на music.yandex.ru — кнопка «Распаковка» на главной');
    }
  }

  function chooser(year = currentYear()) {
    close();
    const guest = !!(V.lib && V.lib.account && V.lib.account.guest);
    const ymExtra = h('div', { class: 'wr-pick-extra' });
    overlay = h('div', { class: 'wrapped wr-chooser', role: 'dialog', 'aria-label': `Итоги ${year}` },
      h('div', { class: 'wr-bg', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      ui.iconButton('close', 'Закрыть', close, { cls: 'wr-close' }),
      h('div', { class: 'wr-pick-wrap' },
        h('div', { class: 'wr-kicker' }, `Итоги ${year}`),
        h('div', { class: 'wr-title' }, 'Чьи итоги смотрим?'),
        h('div', { class: 'wr-picks' },
          h('div', { class: 'wr-pick wr-pick-ym' },
            h('div', { class: 'wr-pick-badge' }, ui.icon('yandex', 26)),
            h('b', null, `Яндекс Музыка · Мой ${year}`),
            h('span', null, 'Официальная «Распаковка»: минуты за год, топ-5 треков и артистов, любимый жанр и эпоха, настроения «Моей волны», музыкальный портрет. Нужна подписка Плюс'),
            ymExtra,
            ui.button('Открыть итоги Яндекса', 'external', () => openYandex(year))),
          h('div', { class: 'wr-pick wr-pick-rm' },
            h('div', { class: 'wr-pick-badge' }, V.panels && V.panels.logoMark ? V.panels.logoMark(30) : ui.icon('music', 26)),
            h('b', null, `ReMusic · ${year}`),
            h('span', null, 'Ваши итоги в ReMusic: всё, что звучало с Яндекса, SoundCloud, YouTube, Spotify и своих файлов, время суток, серии дней, лайки года и достижения'),
            ui.button('Смотреть итоги ReMusic', 'play', () => open(year))))));
    document.body.append(overlay);
    onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    document.addEventListener('keydown', onKey, true);
    if (!guest) {
      const me = overlay;
      findYandexYearPlaylist(year).then((p) => {
        if (!p || overlay !== me) return;
        const uid = (p.owner && p.owner.uid) || p.uid;
        ymExtra.replaceChildren(h('button', {
          type: 'button',
          class: 'wr-pick-pl',
          onclick: () => {
            close();
            V.go(`/playlist/${uid}/${p.kind}`);
          },
        }, ui.playlistCoverEl ? ui.playlistCoverEl(p, 100) : null, h('span', null, h('small', null, 'Плейлист года от Яндекса'), h('b', { translate: 'no' }, p.title || `Мой ${year}`))));
      }).catch(() => {});
    }
  }

  /** Кнопка на главной (справа сверху). */
  function homeButton() {
    const y = currentYear();
    const b = h('button', { type: 'button', class: 'wr-home-btn', onclick: () => chooser(y), title: `Итоги ${y}` },
      h('span', { class: 'wr-home-glow', 'aria-hidden': 'true' }), ui.icon('gift', 18), h('span', null, `Итоги ${y}`));
    return b;
  }

  V.wrapped = { open, chooser, compute, homeButton, currentYear, drawCard };
})();
