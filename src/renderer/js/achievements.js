'use strict';

/*
 * Достижения ReMusic — как в играх: условия от средних до очень сложных, уведомление справа снизу
 * (как в Steam) и отдельная вкладка «Достижения» с прогрессом.
 *
 * Почти всё считается по истории прослушиваний (history.js): при запуске записи «сворачиваются»
 * в сводку (fold), дальше каждая новая запись добавляется к ней. Часть условий — по состоянию
 * приложения (лайки, плейлисты, подмены, скачивания, офлайн, стили, полноэкранный режим).
 * Полученные достижения хранятся в localStorage (yrm.achUnlocked: { id: время }), счётчики вне
 * истории — в yrm.achX. Всё только на этом устройстве.
 *
 * Чтобы добавить достижение — допишите объект в DEFS: id, title, desc, icon, tier, goal, val(agg, x)
 * и, если нужно, fmt (как показывать прогресс) и secret (условие скрыто до получения).
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const TIERS = {
    bronze: { label: 'Бронза', pts: 10 },
    silver: { label: 'Серебро', pts: 25 },
    gold: { label: 'Золото', pts: 50 },
    platinum: { label: 'Платина', pts: 100 },
  };
  const HOUR = 3600;

  // ---------- Сводка истории ----------

  function emptyAgg() {
    return {
      sec: 0, plays: 0,
      days: new Map(), maxDaySec: 0,
      streak: 0, bestStreak: 0, lastQualDay: '',
      artists: new Map(), maxArtistSec: 0, maxArtistTracks: 0,
      trackPlays: new Map(), maxTrackPlays: 0,
      genres: new Set(), decades: new Set(), sources: new Set(),
      night: 0, morning: 0, wolf: 0,
      sc: 0, files: 0, release: 0,
      karaokeFin: 0, slowedSec: 0, nightcore: 0, e8dSec: 0, mixFin: 0, wave: 0, atmoSec: 0,
      long: 0, newYear: 0, fri13: 0,
      repeatRun: 0, maxRepeat: 0, skipRun: 0, maxSkip: 0, albumRun: 0, maxAlbumRun: 0,
      dayKey: '', dayCounts: new Map(), dayPlays: 0, maxSameDay: 0,
      prev: null,
    };
  }

  const pad = (n) => String(n).padStart(2, '0');
  const dayKeyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  function prevDayKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return dayKeyOf(new Date(y, m - 1, d - 1));
  }

  function fold(a, r) {
    const counted = r.p >= 30 || r.f;
    const end = new Date(r.at);
    const start = new Date(r.st || r.at);
    const day = dayKeyOf(start);
    const tr = r.tr || {};
    const al = (tr.albums && tr.albums[0]) || {};
    const fx = r.fx || {};

    a.sec += r.p;
    if (counted) a.plays += 1;

    // День: сумма, серия дней подряд с 30+ минутами, один трек много раз за день.
    const before = a.days.get(day) || 0;
    const now = before + r.p;
    a.days.set(day, now);
    if (now > a.maxDaySec) a.maxDaySec = now;
    if (before < 1800 && now >= 1800) {
      a.streak = a.lastQualDay === prevDayKey(day) ? a.streak + 1 : 1;
      a.lastQualDay = day;
      if (a.streak > a.bestStreak) a.bestStreak = a.streak;
    }
    if (day !== a.dayKey) {
      a.dayKey = day;
      a.dayCounts = new Map();
      a.dayPlays = 0;
    }
    if (counted) {
      a.dayPlays += 1;
      const c = (a.dayCounts.get(r.k) || 0) + 1;
      a.dayCounts.set(r.k, c);
      if (c > a.maxSameDay) a.maxSameDay = c;
      if (start.getDay() === 5 && start.getDate() === 13 && a.dayPlays >= 13) a.fri13 = 1;
    }

    // Исполнители и треки.
    for (const ar of (tr.artists || []).slice(0, 3)) {
      const id = ar.id || `n:${ar.name}`;
      let x = a.artists.get(id);
      if (!x) {
        x = { name: ar.name, sec: 0, tracks: new Set() };
        a.artists.set(id, x);
      }
      x.sec += r.p;
      if (counted) x.tracks.add(r.k);
      if (x.sec > a.maxArtistSec) a.maxArtistSec = x.sec;
      if (x.tracks.size > a.maxArtistTracks) a.maxArtistTracks = x.tracks.size;
    }
    if (counted) {
      const c = (a.trackPlays.get(r.k) || 0) + 1;
      a.trackPlays.set(r.k, c);
      if (c > a.maxTrackPlays) a.maxTrackPlays = c;
    }

    // Разнообразие.
    if (counted) {
      if (al.genre) a.genres.add(al.genre);
      if (al.year > 1900) a.decades.add(Math.floor(al.year / 10) * 10);
      a.sources.add(r.src === 'link' ? 'file' : r.src);
      if (r.src === 'soundcloud') a.sc += 1;
      if (r.src === 'file') a.files += 1;
      if (al.releaseDate && al.releaseDate === dayKeyOf(start)) a.release += 1;
      const hr = start.getHours();
      if (hr < 5) a.night += 1;
      else if (hr < 8) a.morning += 1;
      if (hr === 3) a.wolf += 1;
      if (r.cx === 'wave') a.wave += 1;
      if (fx.nightcore) a.nightcore += 1;
    }

    // Эффекты и режимы.
    if (fx.slowed) a.slowedSec += r.p;
    if (fx.e8d) a.e8dSec += r.p;
    if (fx.atmo) a.atmoSec += r.p;
    if (r.f && fx.karaoke) a.karaokeFin += 1;
    if (r.f && fx.mix) a.mixFin += 1;
    if (r.f && r.d >= 900) a.long += 1;

    // Новый год: трек начался до полуночи 1 января и закончился после неё.
    const ny = new Date(end.getFullYear(), 0, 1).getTime();
    if (start.getTime() < ny && r.at >= ny) a.newYear = 1;

    // Серии: один трек подряд, пропуски подряд, альбом подряд.
    const p = a.prev;
    a.repeatRun = r.f ? (p && p.f && p.k === r.k ? a.repeatRun + 1 : 1) : 0;
    if (a.repeatRun > a.maxRepeat) a.maxRepeat = a.repeatRun;
    a.skipRun = !r.f && r.p < 30 ? a.skipRun + 1 : 0;
    if (a.skipRun > a.maxSkip) a.maxSkip = a.skipRun;
    const albumId = al.id || '';
    if (r.f && r.cx === 'album' && albumId) {
      const pAl = p && p.tr && p.tr.albums && p.tr.albums[0] ? p.tr.albums[0].id : '';
      a.albumRun = p && p.f && p.cx === 'album' && pAl === albumId && p.k !== r.k ? a.albumRun + 1 : 1;
    } else {
      a.albumRun = 0;
    }
    if (a.albumRun > a.maxAlbumRun) a.maxAlbumRun = a.albumRun;
    a.prev = r;
    return a;
  }

  // ---------- Список достижений ----------

  const hours = (s) => `${ui.fmtNumber ? ui.fmtNumber(Math.floor(s / HOUR)) : Math.floor(s / HOUR)} ч`;
  const hoursGoal = (n) => ({ goal: n * HOUR, fmt: (v) => `${Math.floor(v / HOUR)} / ${n} ч` });
  const of = (n, unit = '') => ({ goal: n, fmt: (v) => `${Math.min(v, n)} / ${n}${unit ? ` ${unit}` : ''}` });

  const DEFS = [
    // Время
    { id: 'h24', title: 'Сутки в наушниках', desc: 'Наслушать 24 часа музыки', icon: 'headphones', tier: 'bronze', ...hoursGoal(24), val: (a) => a.sec },
    { id: 'h100', title: 'Сотка', desc: 'Наслушать 100 часов музыки', icon: 'headphones', tier: 'silver', ...hoursGoal(100), val: (a) => a.sec },
    { id: 'h500', title: 'Полтысячи часов', desc: 'Наслушать 500 часов музыки', icon: 'headphones', tier: 'gold', ...hoursGoal(500), val: (a) => a.sec },
    { id: 'h1000', title: 'Живу в музыке', desc: 'Наслушать 1000 часов музыки', icon: 'crown', tier: 'platinum', ...hoursGoal(1000), val: (a) => a.sec },
    { id: 'day6', title: 'Марафонец', desc: 'Слушать музыку 6 часов за один день', icon: 'hourglass', tier: 'silver', ...hoursGoal(6), val: (a) => a.maxDaySec },
    { id: 'day12', title: 'Ультрамарафон', desc: 'Слушать музыку 12 часов за один день', icon: 'hourglass', tier: 'gold', ...hoursGoal(12), val: (a) => a.maxDaySec },
    { id: 'plays1k', title: 'Тысяча треков', desc: 'Прослушать 1000 треков', icon: 'music', tier: 'bronze', ...of(1000), val: (a) => a.plays },
    { id: 'plays10k', title: 'Десять тысяч', desc: 'Прослушать 10 000 треков', icon: 'music', tier: 'gold', ...of(10000), val: (a) => a.plays },
    // Серии дней
    { id: 'streak7', title: 'Неделя без тишины', desc: '7 дней подряд слушать хотя бы по 30 минут', icon: 'calendar', tier: 'bronze', ...of(7, 'дн.'), val: (a) => a.bestStreak },
    { id: 'streak30', title: 'Месяц в ритме', desc: '30 дней подряд слушать хотя бы по 30 минут', icon: 'calendar', tier: 'silver', ...of(30, 'дн.'), val: (a) => a.bestStreak },
    { id: 'streak100', title: 'Сто дней музыки', desc: '100 дней подряд слушать хотя бы по 30 минут', icon: 'calendar', tier: 'gold', ...of(100, 'дн.'), val: (a) => a.bestStreak },
    { id: 'streak365', title: 'Год без тишины', desc: '365 дней подряд слушать хотя бы по 30 минут', icon: 'crown', tier: 'platinum', ...of(365, 'дн.'), val: (a) => a.bestStreak },
    // Исполнители и треки
    { id: 'art100', title: 'Исследователь', desc: 'Послушать 100 разных исполнителей', icon: 'compass', tier: 'bronze', ...of(100), val: (a) => a.artists.size },
    { id: 'art500', title: 'Картограф', desc: 'Послушать 500 разных исполнителей', icon: 'compass', tier: 'silver', ...of(500), val: (a) => a.artists.size },
    { id: 'art1500', title: 'Ходячая энциклопедия', desc: 'Послушать 1500 разных исполнителей', icon: 'compass', tier: 'gold', ...of(1500), val: (a) => a.artists.size },
    { id: 'fan50', title: 'Преданный фанат', desc: 'Провести 50 часов с одним исполнителем', icon: 'user', tier: 'gold', ...hoursGoal(50), val: (a) => a.maxArtistSec },
    { id: 'disco', title: 'Вся дискография', desc: 'Послушать 100 разных треков одного исполнителя', icon: 'disc', tier: 'silver', ...of(100), val: (a) => a.maxArtistTracks },
    { id: 'tracks5k', title: 'Меломан', desc: 'Послушать 5000 разных треков', icon: 'library', tier: 'gold', ...of(5000), val: (a) => a.trackPlays.size },
    { id: 'repeat10', title: 'На репите', desc: 'Дослушать один трек 10 раз подряд', icon: 'repeatOne', tier: 'bronze', ...of(10), val: (a) => a.maxRepeat },
    { id: 'anthem', title: 'Гимн', desc: 'Послушать один трек 100 раз', icon: 'flame', tier: 'silver', ...of(100), val: (a) => a.maxTrackPlays },
    { id: 'stuck', title: 'Заело', desc: 'Послушать один трек 24 раза за один день', icon: 'rotateCcw', tier: 'silver', secret: true, ...of(24), val: (a) => a.maxSameDay },
    // Время суток и даты
    { id: 'owl', title: 'Ночная сова', desc: 'Послушать 100 треков между полуночью и пятью утра', icon: 'moon', tier: 'bronze', ...of(100), val: (a) => a.night },
    { id: 'lark', title: 'Жаворонок', desc: 'Послушать 100 треков между пятью и восемью утра', icon: 'sun', tier: 'bronze', ...of(100), val: (a) => a.morning },
    { id: 'wolf', title: 'Час волка', desc: 'Послушать 30 треков между тремя и четырьмя часами ночи', icon: 'moon', tier: 'bronze', secret: true, ...of(30), val: (a) => a.wolf },
    { id: 'newyear', title: 'Под бой курантов', desc: 'Встретить Новый год под музыку в ReMusic', icon: 'gift', tier: 'gold', secret: true, ...of(1), val: (a) => a.newYear },
    { id: 'fri13', title: 'Пятница, 13-е', desc: 'Послушать 13 треков в пятницу 13-го', icon: 'zap', tier: 'silver', secret: true, ...of(1), val: (a) => a.fri13 },
    // Разнообразие
    { id: 'genres15', title: 'Всеядный', desc: 'Послушать музыку 15 разных жанров', icon: 'layers', tier: 'silver', ...of(15), val: (a) => a.genres.size },
    { id: 'genres30', title: 'Без жанровых границ', desc: 'Послушать музыку 30 разных жанров', icon: 'layers', tier: 'gold', ...of(30), val: (a) => a.genres.size },
    { id: 'decades', title: 'Машина времени', desc: 'Послушать музыку шести разных десятилетий', icon: 'clock', tier: 'silver', ...of(6), val: (a) => a.decades.size },
    { id: 'release', title: 'Первый день', desc: 'Послушать 10 релизов в день их выхода', icon: 'sparkles', tier: 'silver', ...of(10), val: (a) => a.release },
    { id: 'sources', title: 'Без границ', desc: 'Слушать музыку из четырёх источников: Яндекс, SoundCloud, YouTube, Spotify или свои файлы', icon: 'globe', tier: 'silver', ...of(4), val: (a) => a.sources.size },
    { id: 'underground', title: 'Андеграунд', desc: 'Послушать 200 треков с SoundCloud', icon: 'soundcloud', tier: 'silver', ...of(200), val: (a) => a.sc },
    { id: 'files', title: 'Свой звук', desc: 'Послушать 50 треков из своих файлов', icon: 'fileAudio', tier: 'bronze', ...of(50), val: (a) => a.files },
    // Функции ReMusic
    { id: 'karaoke', title: 'Звезда караоке', desc: 'Дослушать 25 треков в минусовке', icon: 'mic', tier: 'silver', ...of(25), val: (a) => a.karaokeFin },
    { id: 'slowed', title: 'Slowed + reverb', desc: 'Слушать 10 часов с эффектом Slowed', icon: 'snail', tier: 'silver', ...hoursGoal(10), val: (a) => a.slowedSec },
    { id: 'nightcore', title: 'Ускоритель', desc: 'Послушать 100 треков с эффектом Nightcore', icon: 'zap', tier: 'silver', ...of(100), val: (a) => a.nightcore },
    { id: 'e8d', title: 'Звук вокруг', desc: 'Слушать 5 часов с эффектом 8D', icon: 'headphones', tier: 'bronze', ...hoursGoal(5), val: (a) => a.e8dSec },
    { id: 'atmo', title: 'Где-то за стенкой', desc: 'Слушать 5 часов со звуковыми атмосферами', icon: 'door', tier: 'bronze', ...hoursGoal(5), val: (a) => a.atmoSec },
    { id: 'dj', title: 'Диджей', desc: 'Дослушать 300 треков со смешиванием', icon: 'shuffleArrows', tier: 'silver', ...of(300), val: (a) => a.mixFin },
    { id: 'wave', title: 'Волнорез', desc: 'Послушать 1000 треков из «Моей волны»', icon: 'wave', tier: 'silver', ...of(1000), val: (a) => a.wave },
    { id: 'picky', title: 'Привереда', desc: 'Пропустить 25 треков подряд', icon: 'next', tier: 'bronze', secret: true, ...of(25), val: (a) => a.maxSkip },
    { id: 'patience', title: 'Терпение', desc: 'Дослушать трек длиной 15 минут или больше', icon: 'hourglass', tier: 'bronze', ...of(1), val: (a) => a.long },
    { id: 'album', title: 'Альбомный человек', desc: 'Дослушать 12 треков одного альбома подряд, ничего не пропуская', icon: 'disc', tier: 'bronze', ...of(12), val: (a) => a.maxAlbumRun },
    { id: 'cinema', title: 'Кинотеатр', desc: 'Провести 10 часов в полноэкранном режиме под музыку', icon: 'maximize', tier: 'silver', ...hoursGoal(10), val: (a, x) => x.fsSec || 0 },
    // Коллекция
    { id: 'likes1k', title: 'Коллекционер', desc: '1000 треков в «Мне нравится»', icon: 'heart', tier: 'silver', ...of(1000), val: (a, x) => x.likes || 0 },
    { id: 'likes5k', title: 'Хранитель', desc: '5000 треков в «Мне нравится»', icon: 'heartFilled', tier: 'gold', ...of(5000), val: (a, x) => x.likes || 0 },
    { id: 'curator', title: 'Куратор', desc: 'Создать 20 своих плейлистов', icon: 'playlist', tier: 'silver', ...of(20), val: (a, x) => x.playlists || 0 },
    { id: 'replacer', title: 'Мастер подмены', desc: 'Подменить 50 треков', icon: 'swap', tier: 'silver', ...of(50), val: (a, x) => x.replaced || 0 },
    { id: 'archive', title: 'Архивариус', desc: 'Скачать 500 треков', icon: 'download', tier: 'silver', ...of(500), val: (a, x) => x.dl || 0 },
    { id: 'subway', title: 'Подземка', desc: 'Сохранить 1000 треков для офлайна', icon: 'hardDrive', tier: 'gold', ...of(1000), val: (a, x) => x.offline || 0 },
    { id: 'mover', title: 'Переезд', desc: 'Перенести 3 плейлиста из других сервисов', icon: 'download', tier: 'silver', ...of(3), val: (a, x) => x.imported || 0 },
    { id: 'gifts', title: 'Щедрый', desc: 'Подарить друзьям 10 плейлистов', icon: 'gift', tier: 'silver', ...of(10), val: (a, x) => x.gifts || 0 },
    { id: 'polyglot', title: 'Полиглот', desc: 'Выучить 100 слов по песням (уровень 4 и выше)', icon: 'languages', tier: 'gold', ...of(100), val: (a, x) => x.wordsLearned || 0 },
    { id: 'quiz', title: 'Знаток текстов', desc: 'Правильно вставить 200 слов в игре «Вставь слово»', icon: 'gamepad', tier: 'silver', ...of(200), val: (a, x) => x.quizCorrect || 0 },
    { id: 'ocr', title: 'Глазастый', desc: 'Собрать 5 плейлистов со скриншотов', icon: 'camera', tier: 'bronze', ...of(5), val: (a, x) => x.ocrShots || 0 },
    { id: 'multi', title: 'Мультисервисный', desc: 'Подключить Spotify, SoundCloud и Apple Music', icon: 'globe', tier: 'silver', ...of(3), val: (a, x) => (x.svc_spotify ? 1 : 0) + (x.svc_soundcloud ? 1 : 0) + (x.svc_applemusic ? 1 : 0) },
    { id: 'party', title: 'Тусовка', desc: 'Провести 5 комнат «Слушать вместе»', icon: 'users', tier: 'silver', ...of(5), val: (a, x) => x.roomsHosted || 0 },
    { id: 'walker', title: 'Шаг в бит', desc: 'Пройти 2 часа под музыку с «Шагом в бит»', icon: 'zap', tier: 'silver', ...hoursGoal(2), val: (a, x) => x.stepSec || 0 },
    { id: 'stylist', title: 'Стилист', desc: 'Попробовать все стили интерфейса', icon: 'palette', tier: 'bronze', ...of(4), val: (a, x) => (x.styles || []).length },
    { id: 'wrapped', title: 'Подвёл итоги', desc: 'Посмотреть «Итоги года» до конца', icon: 'gift', tier: 'bronze', ...of(1), val: (a, x) => (x.wrapped ? 1 : 0) },
  ];
  // Последнее — получить все остальные.
  DEFS.push({ id: 'all', title: 'Платина', desc: 'Получить все остальные достижения', icon: 'trophy', tier: 'platinum', goal: DEFS.length,
    fmt: (v) => `${v} / ${DEFS.length - 1}`, val: () => Object.keys(unlocked).filter((k) => k !== 'all' && byId[k]).length });
  DEFS[DEFS.length - 1].goal = DEFS.length - 1;
  const byId = Object.fromEntries(DEFS.map((d) => [d.id, d]));

  // ---------- Состояние ----------

  const readObj = (key) => {
    const v = settings.get(key);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  };
  let unlocked = readObj('achUnlocked');
  let x = readObj('achX');
  let agg = emptyAgg();
  let started = false;

  const saveX = ui.debounce(() => settings.set('achX', x), 1500);
  function setX(key, value) {
    if (x[key] === value) return;
    x = { ...x, [key]: value };
    saveX();
    check();
  }

  function progressOf(d) {
    let v = 0;
    try {
      v = Number(d.val(agg, x)) || 0;
    } catch {
      v = 0;
    }
    return { value: v, goal: d.goal, frac: Math.max(0, Math.min(1, v / d.goal)) };
  }

  function check() {
    if (!started) return;
    const fresh = [];
    for (let pass = 0; pass < 2; pass++) {
      for (const d of DEFS) {
        if (unlocked[d.id]) continue;
        if (progressOf(d).value >= d.goal) {
          unlocked[d.id] = Date.now();
          fresh.push(d);
        }
      }
    }
    if (!fresh.length) return;
    unlocked = { ...unlocked };
    settings.set('achUnlocked', unlocked);
    for (const d of fresh) notify(d);
    bus.emit('ach:unlocked', fresh.map((d) => d.id));
  }

  function points() {
    return Object.keys(unlocked).reduce((s, id) => s + (byId[id] ? TIERS[byId[id].tier].pts : 0), 0);
  }
  const maxPoints = () => DEFS.reduce((s, d) => s + TIERS[d.tier].pts, 0);

  // ---------- Уведомление (как в Steam) ----------

  const queue = [];
  let showing = 0;
  const MAX_VISIBLE = 3;

  function rootEl() {
    let r = document.getElementById('ach-root');
    if (!r) {
      r = h('div', { id: 'ach-root', 'aria-live': 'polite' });
      document.body.append(r);
    }
    return r;
  }

  let audioCtx = null;
  function chime() {
    if (settings.get('achSound') === false) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const t0 = audioCtx.currentTime + 0.02;
      [[784, 0], [1175, 0.09], [1568, 0.18]].forEach(([f, dt]) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0, t0 + dt);
        g.gain.linearRampToValueAtTime(0.06, t0 + dt + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.6);
        o.connect(g).connect(audioCtx.destination);
        o.start(t0 + dt);
        o.stop(t0 + dt + 0.65);
      });
    } catch {
      /* без звука */
    }
  }

  function badge(d, size = 26) {
    return h('div', { class: `ach-badge tier-${d.tier}` }, ui.icon(d.icon, size));
  }

  function notify(d) {
    if (settings.get('achToasts') === false) return;
    queue.push(d);
    pump();
  }

  function pump() {
    while (showing < MAX_VISIBLE && queue.length) {
      // Сразу много (первый запуск с большой медиатекой) — одно общее уведомление на остаток.
      if (queue.length > MAX_VISIBLE + 1 && showing === 0) {
        const rest = queue.splice(MAX_VISIBLE - 1);
        for (const d of queue.splice(0)) show(d);
        show(null, rest);
        return;
      }
      show(queue.shift());
    }
  }

  function show(d, group) {
    showing += 1;
    const el = h('button', {
      type: 'button',
      class: `ach-toast${d ? ` tier-${d.tier}` : ' tier-gold'}`,
      onclick: () => {
        V.go('/achievements');
        hide();
      },
    },
    d ? badge(d, 28) : h('div', { class: 'ach-badge tier-gold' }, ui.icon('trophy', 28)),
    h('div', { class: 'ach-toast-text' },
      h('small', null, d ? `Достижение получено · ${TIERS[d.tier].label}` : 'Достижения получены'),
      h('b', null, d ? d.title : `Ещё ${ui.count(group.length, 'достижение', 'достижения', 'достижений')}`),
      h('span', null, d ? d.desc : group.slice(0, 3).map((g) => g.title).join(', ') + (group.length > 3 ? '…' : ''))));
    rootEl().append(el);
    requestAnimationFrame(() => el.classList.add('in'));
    if (showing === 1) chime();
    let gone = false;
    const timer = setTimeout(hide, 5600);
    function hide() {
      if (gone) return;
      gone = true;
      clearTimeout(timer);
      el.classList.remove('in');
      el.classList.add('out');
      setTimeout(() => {
        el.remove();
        showing -= 1;
        pump();
      }, 420);
    }
  }

  // ---------- Состояние приложения ----------

  function syncState() {
    const lib = V.lib;
    const nx = { ...x };
    if (lib && lib.liked) nx.likes = Math.max(nx.likes || 0, lib.liked.size);
    if (V.C && V.C.ownPlaylists) {
      try {
        nx.playlists = Math.max(nx.playlists || 0, V.C.ownPlaylists().length);
      } catch {
        /* ignore */
      }
    }
    const rep = settings.get('replacements');
    if (rep && typeof rep === 'object') nx.replaced = Math.max(nx.replaced || 0, Object.keys(rep).length);
    if (V.offline && V.offline.stats) nx.offline = Math.max(nx.offline || 0, V.offline.stats().count || 0);
    const style = settings.get('uiStyle');
    if (style && !(nx.styles || []).includes(style)) nx.styles = [...(nx.styles || []), style];
    if (JSON.stringify(nx) !== JSON.stringify(x)) {
      x = nx;
      saveX();
    }
    check();
  }

  bus.on('likes', syncState);
  bus.on('playlists', syncState);
  bus.on('replace:changed', syncState);
  bus.on('offline:changed', syncState);
  bus.on('look:style', syncState);
  bus.on('settings', ({ key }) => {
    if (key === 'replacements' || key === 'uiStyle') syncState();
  });
  bus.on('downloads:finished', (d) => {
    if (d && d.ok > 0) setX('dl', (x.dl || 0) + d.ok);
  });

  // Время в полноэкранном режиме — только пока играет музыка.
  let fsOn = false;
  bus.on('fullscreen', (on) => { fsOn = !!on; });
  setInterval(() => {
    if (fsOn && V.player && !V.player.paused) {
      x = { ...x, fsSec: (x.fsSec || 0) + 5 };
      saveX();
      if ((x.fsSec % 300) === 0) check();
    }
  }, 5000);

  // ---------- Запуск ----------

  if (V.history) {
    V.history.ready.then((recs) => {
      agg = emptyAgg();
      for (const r of recs) fold(agg, r);
      started = true;
      syncState();
    });
    bus.on('history:add', (r) => {
      fold(agg, r);
      check();
    });
    bus.on('history:cleared', () => {
      agg = emptyAgg();
    });
  } else {
    started = true;
  }

  // ---------- Вкладка «Достижения» ----------

  const FILTERS = [['all', 'Все'], ['done', 'Полученные'], ['todo', 'В процессе'], ['secret', 'Секретные']];
  const fmtDate = (ms) => {
    try {
      return new Date(ms).toLocaleDateString(V.i18n && V.i18n.locale ? V.i18n.locale() : 'ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
    } catch {
      return new Date(ms).toLocaleDateString();
    }
  };

  function card(d) {
    const got = unlocked[d.id];
    const hidden = d.secret && !got;
    const pg = progressOf(d);
    return h('div', { class: `ach-card tier-${d.tier}${got ? ' got' : ''}${hidden ? ' hidden-ach' : ''}` },
      hidden ? h('div', { class: `ach-badge tier-${d.tier}` }, ui.icon('lock', 24)) : badge(d),
      h('div', { class: 'ach-card-text' },
        h('div', { class: 'ach-card-title' }, hidden ? 'Секретное достижение' : d.title,
          h('span', { class: `ach-tier tier-${d.tier}` }, TIERS[d.tier].label)),
        h('div', { class: 'ach-card-desc' }, hidden ? 'Условие откроется, когда вы его выполните' : d.desc),
        got
          ? h('div', { class: 'ach-card-date' }, ui.icon('check', 14), `Получено ${fmtDate(got)}`)
          : hidden ? null : h('div', { class: 'ach-progress' },
            h('div', { class: 'ach-bar' }, h('i', { style: { width: `${(pg.frac * 100).toFixed(1)}%` } })),
            h('span', null, d.fmt ? d.fmt(pg.value) : `${Math.min(pg.value, d.goal)} / ${d.goal}`))));
  }

  V.views = V.views || {};
  V.views.achievements = async (root) => {
    await (V.history ? V.history.ready : Promise.resolve());
    syncState();
    const total = DEFS.length;
    let filter = 'all';
    const grid = h('div', { class: 'ach-grid' });
    const head = h('div', { class: 'ach-head' });
    const paintHead = () => {
      const got = Object.keys(unlocked).filter((id) => byId[id]).length;
      const tiers = Object.keys(TIERS).map((t) => {
        const all = DEFS.filter((d) => d.tier === t);
        const n = all.filter((d) => unlocked[d.id]).length;
        return h('span', { class: `ach-chip tier-${t}` }, h('i'), `${TIERS[t].label}: ${n} / ${all.length}`);
      });
      head.replaceChildren(
        h('div', { class: 'ach-head-top' },
          h('div', { class: 'ach-head-icon' }, ui.icon('trophy', 34)),
          h('div', { class: 'ach-head-text' },
            h('h1', { class: 'view-title' }, 'Достижения'),
            h('div', { class: 'ach-head-sub' }, `Получено ${got} из ${total} · ${points()} из ${maxPoints()} очков`))),
        h('div', { class: 'ach-bar ach-bar-big' }, h('i', { style: { width: `${((got / total) * 100).toFixed(1)}%` } })),
        h('div', { class: 'ach-chips' }, tiers));
    };
    const tabs = h('div', { class: 'ach-tabs' });
    const paintTabs = () => tabs.replaceChildren(...FILTERS.map(([id, label]) => h('button', {
      type: 'button',
      class: 'chip' + (filter === id ? ' active' : ''),
      onclick: () => {
        filter = id;
        paintTabs();
        paintGrid();
      },
    }, label)));
    const paintGrid = () => {
      const list = DEFS.filter((d) => {
        if (filter === 'done') return !!unlocked[d.id];
        if (filter === 'todo') return !unlocked[d.id] && !d.secret;
        if (filter === 'secret') return !!d.secret;
        return true;
      }).sort((a, b) => {
        const ga = unlocked[a.id] ? 1 : 0;
        const gb = unlocked[b.id] ? 1 : 0;
        if (filter === 'done') return (unlocked[b.id] || 0) - (unlocked[a.id] || 0);
        if (ga !== gb) return ga - gb;
        return progressOf(b).frac - progressOf(a).frac;
      });
      grid.replaceChildren(...(list.length ? list.map(card) : [ui.emptyState('trophy', 'Пока пусто', 'Слушайте музыку — достижения появятся сами')]));
    };
    const opts = h('div', { class: 'ach-opts' },
      V.C && V.C.toggle
        ? h('div', { class: 'ach-opt' }, V.C.toggle(settings.get('achToasts') !== false, (v) => settings.set('achToasts', v), 'Уведомления'), h('span', null, 'Уведомления'))
        : null,
      V.C && V.C.toggle
        ? h('div', { class: 'ach-opt' }, V.C.toggle(settings.get('achSound') !== false, (v) => settings.set('achSound', v), 'Звук'), h('span', null, 'Звук'))
        : null,
      h('span', { class: 'ach-note' }, V.history && V.history.since()
        ? `Считается с ${fmtDate(V.history.since())} — история прослушиваний хранится только на этом устройстве`
        : 'История прослушиваний хранится только на этом устройстве'));
    paintHead();
    paintTabs();
    paintGrid();
    const wrap = h('div', { class: 'view view-achievements' }, head, h('div', { class: 'ach-toolbar' }, tabs, opts), grid);
    ui.live(wrap, 'ach:unlocked', () => {
      paintHead();
      paintGrid();
    });
    root.replaceChildren(wrap);
  };

  V.achievements = {
    DEFS,
    TIERS,
    unlocked: () => ({ ...unlocked }),
    progressOf,
    points,
    maxPoints,
    /** Для других модулей: отметить событие (например, «итоги просмотрены»). */
    mark(key, value = true) {
      setX(key, value);
    },
    add(key, n = 1) {
      setX(key, (Number(x[key]) || 0) + n);
    },
    unlockedIn(year) {
      const from = new Date(year, 0, 1).getTime();
      const to = new Date(year + 1, 0, 1).getTime();
      return DEFS.filter((d) => unlocked[d.id] >= from && unlocked[d.id] < to);
    },
    /** Сводка истории для статистики (не изменять). */
    agg: () => agg,
  };
})();
