'use strict';

/*
 * Вымышленный каталог для локального мок-сервера (только для автотестов).
 * Все исполнители, альбомы и треки придуманы.
 */

const HOST = process.env.MOCK_HOST || '127.0.0.1:8443';
const AUDIO_DUR = [154, 187, 203, 221, 176, 240, 198, 165];
const UID = 1000001;

const hash = (s) => {
  let x = 2166136261;
  for (const ch of String(s)) {
    x ^= ch.codePointAt(0);
    x = Math.imul(x, 16777619) >>> 0;
  }
  return x >>> 0;
};

const coverUri = (seed) => `${HOST}/covers/${encodeURIComponent(seed)}/%%`;

const ARTISTS = [
  { id: 1, name: 'Полярная ночь', genre: 'indie', listeners: 1843210, likes: 245100, desc: 'Инди-группа из Мурманска. Пишут о северном свете, долгих зимах и тепле, которое люди носят с собой. Первый альбом записали в арендованном лодочном ангаре.' },
  { id: 2, name: 'Марта Лис', genre: 'pop', listeners: 2650400, likes: 410230, desc: 'Поп-певица и автор песен. Дебютировала в 2019 году с синглом «Красные кеды».' },
  { id: 3, name: 'Северный экспресс', genre: 'rock', listeners: 963200, likes: 120400, desc: 'Рок-группа из Петрозаводска: гитары, дорога и песни о людях, которых встречаешь в пути.' },
  { id: 4, name: 'Лампы и провода', genre: 'electronics', listeners: 540900, likes: 70300, desc: 'Электронный дуэт, собирающий синтезаторы из старой советской аппаратуры.' },
  { id: 5, name: 'Ксения Ветер', genre: 'pop', listeners: 1204300, likes: 198700, desc: 'Певица и мультиинструменталистка. Акустика, тёплый вокал и тексты, которые хочется переслушивать.' },
  { id: 6, name: 'Тихий океан', genre: 'ambient', listeners: 311000, likes: 41200, desc: 'Эмбиент-проект композитора Андрея Волкова: полевые записи, фортепиано и много воздуха.' },
  { id: 7, name: 'Электросад', genre: 'electronics', listeners: 720450, likes: 95100, desc: 'Танцевальная электроника с живыми барабанами.' },
  { id: 8, name: 'Пульсар', genre: 'rap', listeners: 3120000, likes: 520300, desc: 'Рэп-исполнитель из Екатеринбурга.' },
  { id: 9, name: 'Город огней', genre: 'rock', listeners: 455800, likes: 60200, desc: 'Альтернативный рок с синтезаторами восьмидесятых.' },
  { id: 10, name: 'Лунный кот', genre: 'lofi', listeners: 830100, likes: 101000, desc: 'Лоу-фай-биты для учёбы, работы и отдыха.' },
  { id: 11, name: 'Ника Стерх', genre: 'jazz', listeners: 210300, likes: 33100, desc: 'Джазовая вокалистка. Стандарты и авторские песни на русском.' },
];

const SIMILAR_ARTISTS = { 1: [5, 3, 9, 6], 2: [5, 8, 7], 3: [9, 1], 4: [7, 6, 10], 5: [1, 2, 11], 6: [10, 4], 7: [4, 2, 10], 8: [2, 7], 9: [3, 1, 4], 10: [6, 4, 11], 11: [5, 10] };

// Названия треков: «Название|Версия».
const ALBUMS = [
  { id: 11, artist: 1, title: 'Северное сияние', year: 2025, date: '2025-02-14', genre: 'indie', label: 'Снег Рекордс', volumes: [
    ['Северное сияние', 'Полярная ночь', 'Тёплый свет', 'Мурманск — Москва', 'Ледокол', 'Спи, город', 'Звёзды над заливом', 'Последний паром'],
    ['Северное сияние|Acoustic', 'Ледокол|Live', 'Тёплый свет|Demo', 'Снег идёт'],
  ] },
  { id: 12, artist: 1, title: 'Тёплые окна', year: 2022, date: '2022-11-03', genre: 'indie', label: 'Снег Рекордс', volumes: [
    ['Тёплые окна', 'Ночной трамвай', 'Кофе в пять утра', 'Сугробы', 'Свитер', 'Огни на мосту', 'До весны', 'Ты не одна'],
  ] },
  { id: 13, artist: 1, title: 'Огни', type: 'single', year: 2024, date: '2024-06-21', genre: 'indie', label: 'Снег Рекордс', volumes: [['Огни']] },
  { id: 21, artist: 2, title: 'Лисьи тропы', year: 2025, date: '2025-03-28', genre: 'pop', label: 'Первое музыкальное', volumes: [
    ['Лисьи тропы', 'Танцуй со мной', 'Неон и мята', 'Сердце на репите', 'Без тебя ночь', 'Мармелад', 'Сто причин', 'Лето в кедах', 'Домой'],
  ] },
  { id: 22, artist: 2, title: 'Красные кеды', year: 2023, date: '2023-05-12', genre: 'pop', label: 'Первое музыкальное', volumes: [
    ['Красные кеды', 'Пятница', 'Ну и пусть', 'Красные кеды|Remix'],
  ] },
  { id: 31, artist: 3, title: 'Последний вагон', year: 2024, date: '2024-09-20', genre: 'rock', label: 'Железная дорога', volumes: [
    ['Последний вагон', 'Шпалы', 'Проводница', 'Станция Север', 'Дым', 'Встречный', 'Ночь в плацкарте', 'Семафор', 'До конечной'],
  ] },
  { id: 32, artist: 3, title: 'Станция Вечность', year: 2021, date: '2021-04-02', genre: 'rock', label: 'Железная дорога', volumes: [
    ['Станция Вечность', 'Рельсы', 'Тоннель', 'Перрон', 'Ветер в окно', 'Гудок', 'Обратный билет'],
  ] },
  { id: 41, artist: 4, title: 'Ток', year: 2025, date: '2025-01-17', genre: 'electronics', label: 'Схема', volumes: [
    ['Ток', 'Резистор', 'Напряжение', 'Лампа накаливания', 'Заземление', 'Короткое замыкание', 'Помехи', 'Ночной эфир'],
  ] },
  { id: 51, artist: 5, title: 'Бумажные самолёты', year: 2024, date: '2024-10-11', genre: 'pop', label: 'Ветер', volumes: [
    ['Бумажные самолёты', 'Ночь без сна', 'Маяк', 'Тише', 'Письмо себе', 'Акварель', 'Мой город', 'Колыбельная для взрослых'],
  ] },
  { id: 61, artist: 6, title: 'Глубина', year: 2023, date: '2023-08-08', genre: 'ambient', label: 'Тишина', volumes: [
    ['Прилив', 'Глубина', 'Медузы', 'Течение', 'Солёный ветер', 'Отлив'],
  ] },
  { id: 71, artist: 7, title: 'Ночные сады', year: 2025, date: '2025-04-04', genre: 'electronics', label: 'Схема', volumes: [
    ['Ночные сады', 'Оранжерея', 'Светлячки', 'Полночь в парке', 'Цветение'],
  ] },
  { id: 81, artist: 8, title: 'Сигнал', year: 2025, date: '2025-02-28', genre: 'rap', label: 'Бетон', explicit: true, volumes: [
    ['Сигнал', 'Район', 'Без фильтров', 'Высота', 'Ночь на бите', 'Эхо', 'Холодный город', 'Финал'],
  ] },
  { id: 91, artist: 9, title: 'Неон', year: 2022, date: '2022-03-18', genre: 'rock', label: 'Железная дорога', volumes: [
    ['Неон', 'Ночной проспект', 'Витрины', 'Такси', 'Город огней', 'Рассвет на крыше', 'Последний трамвай'],
  ] },
  { id: 101, artist: 10, title: 'Сны о лете', year: 2024, date: '2024-07-01', genre: 'lofi', label: 'Тишина', volumes: [
    ['Сны о лете', 'Дождь по крыше', 'Тёплый чай', 'Кот на подоконнике', 'Вечерняя лампа', 'Старые пластинки', 'Пятничный вечер', 'Ночь в библиотеке'],
  ] },
  { id: 111, artist: 11, title: 'Джаз на крыше', year: 2023, date: '2023-12-01', genre: 'jazz', label: 'Синяя нота', volumes: [
    ['Джаз на крыше', 'Осенний блюз', 'Ночь в Москве', 'Синяя нота', 'Танго дождя', 'Колыбельная'],
  ] },
];

// Совместные треки, недоступные треки, тексты.
const FEATS = { 2102: [8], 5102: [1], 4108: [5], 8104: [2] };
const BG_VIDEOS = { 1201: 'bg.mp4', 1202: 'hls/index.m3u8' };
const UNAVAILABLE = new Set(['3207']);
const NO_LYRICS_ARTISTS = new Set([4, 6, 7, 10]);
const TEXT_ONLY_ALBUMS = new Set([22]);

const artistById = new Map(ARTISTS.map((a) => [a.id, a]));

function artistObj(id) {
  const a = artistById.get(id);
  return {
    id: a.id,
    name: a.name,
    various: false,
    composer: false,
    cover: { type: 'from-artist-photos', uri: coverUri(`artist-${a.id}`), prefix: `artist-${a.id}` },
    genres: [a.genre],
    ogImage: coverUri(`artist-${a.id}`),
  };
}

const albumById = new Map();
const trackById = new Map();
const tracksByAlbum = new Map();

function albumMeta(al) {
  const artists = al.artist ? [artistObj(al.artist)] : [{ id: 171, name: 'Сборник', various: true, composer: false }];
  const trackCount = al.volumes ? al.volumes.reduce((s, v) => s + v.length, 0) : (al.trackIds || []).length;
  const o = {
    id: al.id,
    title: al.title,
    metaType: al.type === 'compilation' ? 'compilation' : 'music',
    year: al.year,
    releaseDate: `${al.date}T00:00:00+03:00`,
    coverUri: coverUri(`album-${al.id}`),
    ogImage: coverUri(`album-${al.id}`),
    genre: al.genre,
    trackCount,
    likesCount: 1200 + (hash(al.title) % 48000),
    recent: al.year === 2025,
    veryImportant: false,
    artists,
    labels: [{ id: 900 + al.id, name: al.label }],
    available: true,
    availableForPremiumUsers: true,
    availableForMobile: true,
    availablePartially: false,
  };
  if (al.type) o.type = al.type;
  if (al.explicit) o.contentWarning = 'explicit';
  return o;
}

for (const al of ALBUMS) {
  const meta = albumMeta(al);
  albumById.set(String(al.id), { def: al, meta });
  const ids = [];
  let n = 0;
  al.volumes.forEach((vol, vi) => {
    vol.forEach((raw, ii) => {
      n += 1;
      const [title, version] = raw.split('|');
      const id = `${al.id}${String(n).padStart(2, '0')}`;
      const dur = AUDIO_DUR[Number(id) % 8];
      const artists = [al.artist, ...(FEATS[id] || [])].map(artistObj);
      const hasLyrics = !NO_LYRICS_ARTISTS.has(al.artist) || FEATS[id];
      const sync = hasLyrics && !TEXT_ONLY_ALBUMS.has(al.id) && version !== 'Remix';
      const t = {
        id,
        realId: id,
        title,
        trackSource: 'OWN',
        major: { id: 1, name: 'MOCK' },
        available: !UNAVAILABLE.has(id),
        availableForPremiumUsers: !UNAVAILABLE.has(id),
        availableFullWithoutPermission: false,
        durationMs: dur * 1000,
        fileSize: 0,
        artists,
        albums: [{ ...meta, trackPosition: { volume: vi + 1, index: ii + 1 } }],
        coverUri: meta.coverUri,
        ogImage: meta.coverUri,
        lyricsAvailable: !!hasLyrics,
        lyricsInfo: { hasAvailableSyncLyrics: !!sync, hasAvailableTextLyrics: !!hasLyrics },
        type: 'music',
        rememberPosition: false,
        trackSharingFlag: 'COVER_ONLY',
      };
      if (version) t.version = version;
      if (al.explicit || id === '9103') t.contentWarning = 'explicit';
      // Видео исполнителя для полноэкранного режима: mp4 и HLS.
      if (BG_VIDEOS[id]) t.backgroundVideoUri = `https://${HOST}/video/${BG_VIDEOS[id]}`;
      trackById.set(id, t);
      ids.push(id);
    });
  });
  tracksByAlbum.set(String(al.id), ids);
}

// Сборник с треками разных исполнителей.
const COMPILATION = { id: 201, artist: null, title: 'Хиты весны 2025', type: 'compilation', year: 2025, date: '2025-04-18', genre: 'pop', label: 'Мок Мьюзик', trackIds: ['2102', '1101', '8101', '5101', '7101', '4101', '3101', '9101', '1201', '2101'] };
{
  const meta = albumMeta(COMPILATION);
  albumById.set('201', { def: COMPILATION, meta });
  tracksByAlbum.set('201', COMPILATION.trackIds);
}

const allTracks = () => [...trackById.values()];
const artistTracks = (id) => allTracks().filter((t) => t.artists.some((a) => a.id === Number(id)));
const albumsOfArtist = (id) => ALBUMS.filter((a) => a.artist === Number(id)).map((a) => albumById.get(String(a.id)).meta);

function albumWithTracks(id) {
  const rec = albumById.get(String(id));
  if (!rec) return null;
  const { def, meta } = rec;
  let volumes;
  if (def.volumes) {
    const ids = tracksByAlbum.get(String(id));
    let k = 0;
    volumes = def.volumes.map((v) => v.map(() => trackById.get(ids[k++])));
  } else {
    volumes = [def.trackIds.map((tid) => trackById.get(tid))];
  }
  return { ...meta, volumes, bests: volumes.flat().slice(0, 3).map((t) => Number(t.id)), duplicates: [], pager: undefined };
}

// ---------- Плейлисты ----------

const OWNER_ME = { uid: UID, login: 'ivan.petrov', name: 'Иван Петров', sex: 'male', verified: false };
const OWNER_YA = { uid: 103372440, login: 'music-blog', name: 'Яндекс Музыка', sex: 'unknown', verified: true };
const OWNER_GEN = { uid: 503646255, login: 'yamusic-daily', name: 'Яндекс Музыка', sex: 'unknown', verified: true };

const COVER_LABELS = {
  'pl-daily': 'Плейлист дня',
  'pl-dejavu': 'Дежавю',
  'pl-premiere': 'Премьера',
  'pl-origin': 'Тайник',
  'pl-2001': 'Утренний кофе',
  'pl-2002': 'Инди на русском',
  'pl-2003': 'Фокус',
  'pl-2004': 'Рок-н-ролл жив',
  'pl-2005': 'Лето в городе',
  'pl-2006': 'Тихий вечер',
};

const playlists = new Map(); // `${uid}:${kind}` -> playlist (с массивом trackKeys)

function pick(seed, n, filter) {
  const pool = allTracks().filter((t) => t.available && (!filter || filter(t)));
  return pool
    .map((t) => [hash(seed + t.id), t])
    .sort((a, b) => a[0] - b[0])
    .slice(0, n)
    .map(([, t]) => t.id);
}

function addPlaylist(p) {
  playlists.set(`${p.owner.uid}:${p.kind}`, p);
  return p;
}

const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();

addPlaylist({ owner: OWNER_GEN, kind: 1001, title: 'Плейлист дня', description: 'Обновляется каждый день: любимые треки вперемешку с новыми открытиями', generatedPlaylistType: 'playlistOfTheDay', ids: pick('daily', 18), cover: { type: 'pic', uri: coverUri('pl-daily'), custom: true }, likesCount: 0, onlyIds: true });
addPlaylist({ owner: OWNER_GEN, kind: 1002, title: 'Дежавю', description: 'Музыка, которую вы ещё не слышали, но она вам понравится', generatedPlaylistType: 'neverHeard', ids: pick('dejavu', 15), cover: { type: 'pic', uri: coverUri('pl-dejavu'), custom: true }, onlyIds: true });
addPlaylist({ owner: OWNER_GEN, kind: 1003, title: 'Премьера', description: 'Новинки ваших любимых исполнителей', generatedPlaylistType: 'recentTracks', ids: pick('premiere', 12, (t) => t.albums[0].year === 2025), cover: { type: 'pic', uri: coverUri('pl-premiere'), custom: true }, onlyIds: true });
addPlaylist({ owner: OWNER_GEN, kind: 1004, title: 'Тайник', description: 'Редкие треки любимых исполнителей', generatedPlaylistType: 'missedLikes', ids: pick('origin', 14), cover: { type: 'pic', uri: coverUri('pl-origin'), custom: true }, onlyIds: true });

const EDITORIAL = [
  [2001, 'Утренний кофе', 'Мягкий старт дня: акустика, лоу-фай и немного джаза', (t) => ['lofi', 'jazz', 'pop'].includes(t.albums[0].genre)],
  [2002, 'Инди на русском', 'Самые тёплые инди-песни этого сезона', (t) => ['indie', 'rock'].includes(t.albums[0].genre)],
  [2003, 'Электроника для фокуса', 'Ровный ритм без слов — для работы и учёбы', (t) => ['electronics', 'ambient', 'lofi'].includes(t.albums[0].genre)],
  [2004, 'Рок-н-ролл жив', 'Гитары, дорога и драйв', (t) => t.albums[0].genre === 'rock'],
  [2005, 'Лето в городе', 'Песни для долгих прогулок', (t) => ['pop', 'indie', 'electronics'].includes(t.albums[0].genre)],
  [2006, 'Тихий вечер', 'Спокойная музыка, чтобы выдохнуть', (t) => ['ambient', 'jazz', 'lofi'].includes(t.albums[0].genre)],
];
for (const [kind, title, description, f] of EDITORIAL) {
  addPlaylist({ owner: OWNER_YA, kind, title, description, ids: pick(`ed${kind}`, 16, f), cover: { type: 'pic', uri: coverUri(`pl-${kind}`), custom: true }, likesCount: 5000 + (hash(title) % 90000) });
}

addPlaylist({ owner: OWNER_ME, kind: 1005, title: 'В дорогу', description: '', visibility: 'public', ids: ['3101', '3104', '9102', '1104', '2108', '3109', '9104', '1203', '7104', '3201', '9101', '2101'] });
addPlaylist({ owner: OWNER_ME, kind: 1006, title: 'Для работы', description: '', visibility: 'private', ids: ['4101', '4103', '10101', '10102', '6102', '7102', '10106', '4106', '6104'] });
addPlaylist({ owner: OWNER_ME, kind: 1007, title: 'Вечерний вайб', description: 'Когда за окном темно и хочется тишины', visibility: 'public', ids: ['5101', '11101', '1206', '5108', '11103', '6101', '1107'] });

let createdSeq = 0;
for (const p of playlists.values()) {
  createdSeq += 1;
  p.revision = 3 + (hash(p.title) % 20);
  p.visibility = p.visibility || 'public';
  p.created = iso(1000 * 3600 * 24 * (40 + createdSeq * 9));
  p.modified = iso(1000 * 3600 * (5 + createdSeq * 7));
  p.playlistUuid = `00000000-0000-4000-8000-${String(p.kind).padStart(12, '0')}`;
}

function playlistCover(p) {
  if (p.cover) return p.cover;
  const items = [];
  for (const id of p.ids) {
    const t = trackById.get(id);
    const c = t && t.albums[0].coverUri;
    if (c && !items.includes(c)) items.push(c);
    if (items.length === 4) break;
  }
  if (!items.length) return { type: 'mosaic', itemsUri: [], custom: false };
  return { type: 'mosaic', itemsUri: items, custom: false };
}

function playlistMeta(p) {
  const durationMs = p.ids.reduce((s, id) => s + ((trackById.get(id) || {}).durationMs || 0), 0);
  const cover = playlistCover(p);
  const o = {
    owner: p.owner,
    uid: p.owner.uid,
    kind: p.kind,
    title: p.title,
    description: p.description || '',
    descriptionFormatted: p.description || '',
    revision: p.revision,
    snapshot: p.revision,
    trackCount: p.ids.length,
    visibility: p.visibility,
    collective: false,
    created: p.created,
    modified: p.modified,
    available: true,
    isBanner: false,
    isPremiere: false,
    durationMs,
    cover,
    ogImage: cover.uri || (cover.itemsUri && cover.itemsUri[0]) || undefined,
    tags: [],
    likesCount: p.likesCount || 0,
    playlistUuid: p.playlistUuid,
  };
  if (p.generatedPlaylistType) o.generatedPlaylistType = p.generatedPlaylistType;
  return o;
}

function playlistFull(p) {
  const meta = playlistMeta(p);
  meta.tracks = p.ids.map((id, i) => {
    const t = trackById.get(id);
    const albumId = t ? t.albums[0].id : undefined;
    const ts = iso(1000 * 3600 * (i + 1) * 13);
    return p.onlyIds ? { id: Number(id), albumId, timestamp: ts } : { id: Number(id), originalIndex: i, timestamp: ts, track: t, recent: false };
  });
  return meta;
}

// ---------- Медиатека ----------

const likes = {
  tracks: ['1101', '2102', '8101', '5101', '1203', '3101', '7101', '4108', '1104', '9101', '2101', '5102', '11101', '10101', '1206', '3104', '2104', '6102', '8104', '1107', '5108', '9105', '1201', '2106', '3109', '4101', '7103', '1110', '11103', '10104', '2201', '5103', '9102', '8102', '1102', '3203', '6101', '2108'],
  dislikes: ['8106'],
  albums: ['11', '21', '61', '101'],
  artists: ['1', '5', '2', '9', '11'],
  playlists: ['103372440:2002', '103372440:2006'],
  revision: 412,
};

// ---------- Станции ----------

const STATIONS = [
  ['user', 'onyourwave', 'Моя волна', '#ff6a3d', 'wave'],
  ['genre', 'pop', 'Поп', '#ff4f7b', 'mic'],
  ['genre', 'rock', 'Рок', '#e0453a', 'bolt'],
  ['genre', 'indie', 'Инди', '#8a6cff', 'star'],
  ['genre', 'electronics', 'Электроника', '#18b7d9', 'pulse'],
  ['genre', 'rap', 'Хип-хоп', '#f2a516', 'mic'],
  ['genre', 'jazz', 'Джаз', '#3f7fe0', 'note'],
  ['genre', 'ambient', 'Эмбиент', '#2cae8e', 'moon'],
  ['genre', 'lofi', 'Лоу-фай', '#b9783e', 'headphones'],
  ['mood', 'calm', 'Спокойное', '#58a6c9', 'moon'],
  ['mood', 'energetic', 'Бодрое', '#ef6e2f', 'bolt'],
  ['mood', 'happy', 'Весёлое', '#f0b928', 'sun'],
  ['mood', 'sad', 'Грустное', '#6578a8', 'drop'],
  ['activity', 'work-background', 'Работа', '#4d8f6a', 'focus'],
  ['activity', 'run', 'Бег', '#e2543f', 'run'],
  ['activity', 'sleep', 'Сон', '#3e4f9e', 'moon'],
  ['activity', 'party', 'Вечеринка', '#d64bb2', 'star'],
  ['activity', 'road-trip', 'В дороге', '#7c8a35', 'road'],
  ['epoch', 'seventies', '70-е', '#c86d2d', 'note'],
  ['epoch', 'eighties', '80-е', '#c2369b', 'pulse'],
  ['epoch', 'nineties', '90-е', '#2b8fd6', 'star'],
  ['epoch', 'zeroes', '2000-е', '#6b49c9', 'headphones'],
  ['local', 'russia', 'Русская музыка', '#d94a4a', 'heart'],
];

const GENRE_OF_STATION = {
  pop: ['pop'], rock: ['rock'], indie: ['indie'], electronics: ['electronics'], rap: ['rap'], jazz: ['jazz'], ambient: ['ambient'], lofi: ['lofi'],
  calm: ['ambient', 'jazz', 'lofi'], energetic: ['rock', 'rap', 'electronics'], happy: ['pop', 'electronics'], sad: ['indie', 'jazz'],
  'work-background': ['electronics', 'ambient', 'lofi'], run: ['rock', 'rap', 'electronics'], sleep: ['ambient', 'lofi'], party: ['pop', 'electronics', 'rap'], 'road-trip': ['rock', 'indie'],
};

function stationObj([type, tag, name, color, glyph]) {
  return {
    id: { type, tag },
    name,
    icon: { backgroundColor: color, imageUrl: `${HOST}/icons/${glyph}/%%` },
    mtsIcon: { backgroundColor: color, imageUrl: `${HOST}/icons/${glyph}/%%` },
    fullImageUrl: `${HOST}/icons/${glyph}/%%`,
    idForFrom: tag,
    restrictions2: {},
    parentId: type === 'genre' ? undefined : { type: 'genre', tag: 'all' },
  };
}

const stationItem = (s) => ({
  station: stationObj(s),
  settings2: { language: 'any', diversity: 'default', moodEnergy: 'all' },
  adParams: {},
  rupTitle: s[2],
  rupDescription: `Станция «${s[2]}»`,
});

module.exports = {
  HOST, UID, AUDIO_DUR, hash, coverUri,
  ARTISTS, SIMILAR_ARTISTS, artistById, artistObj,
  ALBUMS, albumById, trackById, tracksByAlbum, allTracks, artistTracks, albumsOfArtist, albumWithTracks,
  OWNER_ME, playlists, playlistMeta, playlistFull, COVER_LABELS,
  likes, STATIONS, GENRE_OF_STATION, stationItem, stationObj, NO_LYRICS_ARTISTS,
};
