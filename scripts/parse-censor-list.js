'use strict';
/*
 * Разово: превращает README списка FckCensor в модуль «Антицензуры».
 *   node scripts/parse-censor-list.js <путь до README.md>
 * Результат — src/renderer/js/censor.js (данные + проверка трека).
 */
const fs = require('fs');
const path = require('path');

const src = process.argv[2];
if (!src) {
  console.error('укажите путь до README.md списка FckCensor');
  process.exit(1);
}
const md = fs.readFileSync(src, 'utf8');
const cut = (name) => {
  const at = md.indexOf('## ' + name);
  const next = md.indexOf('## ', at + 3);
  return md.slice(at, next === -1 ? md.length : next);
};
const ids = (text, kind) => {
  const out = new Set();
  const re = new RegExp('music\\.yandex\\.ru/' + kind + '/(\\d+)', 'g');
  let m;
  while ((m = re.exec(text))) out.add(Number(m[1]));
  return [...out].sort((a, b) => a - b);
};
const data = {
  v: 1,
  t: ids(cut('Автоматически подменяемые треки'), 'track'),
  a: ids(cut('Автоматически подменяемые исполнители'), 'artist'),
  al: ids(cut('Автоматически подменяемые альбомы'), 'album'),
};
const outPath = path.join(__dirname, '..', 'src', 'renderer', 'js', 'censor.js');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
const body = `'use strict';

/* «Антицензура» (бета): список сообщества FckCensor — треки, исполнители и альбомы, у которых
 * в Яндекс Музыке включена цензура. Если функция включена, вместо зацензуренной версии автоматически
 * звучит неподцензурная с выбранной в «Других платформах» площадки (если автоподмена выключена —
 * с SoundCloud). Данные собирает scripts/parse-censor-list.js из README списка FckCensor
 * (github.com/Hazzz895/FckCensor); обновляются вместе с версиями приложения. */
(function () {
  const V = (window.V = window.V || {});
  const DATA = ${JSON.stringify(data)};
  const TRACKS = new Set(DATA.t);
  const ARTISTS = new Set(DATA.a);
  const ALBUMS = new Set(DATA.al);
  const counts = () => ({ tracks: DATA.t.length, artists: DATA.a.length, albums: DATA.al.length });
  const on = () => {
    const s = V.settings && V.settings.get('censor');
    return !!(s && s.on);
  };
  /** Трек подлежит подмене: сам трек, его альбом или исполнитель целиком. */
  const has = (t) => {
    if (!t) return false;
    if (TRACKS.has(Number(t.id))) return true;
    const al = Array.isArray(t.albums) && t.albums[0];
    if (al && ALBUMS.has(Number(al.id))) return true;
    return Array.isArray(t.artists) && t.artists.some((a) => ARTISTS.has(Number(a.id)));
  };
  V.censor = { has, counts, on };
})();
`;
fs.writeFileSync(outPath, body);
console.log(`треков: ${data.t.length}, исполнителей: ${data.a.length}, альбомов: ${data.al.length} → ${outPath}`);
