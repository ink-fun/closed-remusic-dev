'use strict';

/*
 * «Все версии трека» (меню трека → «Все версии…»): ремиксы, live, slowed, sped up, nightcore, акустика,
 * инструменталы и каверы со всех площадок — Яндекс Музыка, SoundCloud, YouTube — в одном окне.
 * Любую версию можно сразу включить или поставить вместо трека (подмена).
 */
(function () {
  const V = window.V;
  const { ui } = V;
  const { h } = ui;

  const TYPES = [
    ['all', 'Все'],
    ['original', 'Оригинал'],
    ['remix', 'Ремиксы'],
    ['live', 'Live'],
    ['slowed', 'Slowed'],
    ['sped', 'Sped up'],
    ['nightcore', 'Nightcore'],
    ['acoustic', 'Акустика'],
    ['instrumental', 'Инструментал'],
    ['cover', 'Каверы'],
  ];
  const TYPE_RE = {
    slowed: /slowed|замедл|\breverb\b/i,
    sped: /sped\s*up|speed\s*up|ускор|\bfast(er)?\s+version/i,
    nightcore: /nightcore/i,
    remix: /remix|ремикс|\brmx\b|\bedit\b|bootleg|\bflip\b|\bvip\b|\bmashup\b/i,
    live: /\blive\b|концерт|\bunplugged\b.*live/i,
    acoustic: /acoustic|акустик|unplugged/i,
    instrumental: /instrumental|инструментал|минус|karaoke|караоке|\btype beat\b/i,
  };
  const SRC = { yandex: ['Яндекс', 'yandex'], soundcloud: ['SoundCloud', 'soundcloud'], youtube: ['YouTube', 'youtube'] };

  const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`’.,!?:;()[\]{}|/\\-]/g, ' ').replace(/\s+/g, ' ').trim();
  const coreTitle = (s) => norm(String(s || '').replace(/\(.*?\)|\[.*?\]/g, ' ').split(/\s[-–—|]\s/)[0]);

  function typesOf(item, origArtists) {
    const text = `${item.title} ${item.version || ''} ${item.rawTitle || ''}`;
    const out = Object.keys(TYPE_RE).filter((k) => TYPE_RE[k].test(text));
    const artist = norm(item.artist);
    const same = origArtists.some((a) => a && (artist.includes(a) || norm(item.rawTitle || '').includes(a)));
    if (!same && !out.includes('remix')) out.push('cover');
    if (!out.length) out.push('original');
    return out;
  }

  function fromYandex(t) {
    const al = (t.albums && t.albums[0]) || null;
    return {
      source: 'yandex',
      id: String(t.id),
      albumId: al ? String(al.id) : '',
      title: ui.fullTitle(t),
      version: t.version || '',
      artist: ui.artistsText(t),
      artists: (t.artists || []).map((a) => a && a.name).filter(Boolean),
      duration: t.durationMs || 0,
      cover: ui.trackCover(t) || '',
      url: al ? `https://music.yandex.ru/album/${al.id}/track/${t.id}` : `https://music.yandex.ru/track/${t.id}`,
      track: t,
    };
  }

  async function collect(t) {
    const title = coreTitle(t.title);
    const artist = (t.artists && t.artists[0] && t.artists[0].name) || '';
    const origArtists = (t.artists || []).map((a) => norm(a.name)).filter(Boolean);
    const jobs = [
      V.call('search', `${artist} ${t.title}`, 'track', 0).then((r) => ((r && r.tracks && r.tracks.results) || []).map(fromYandex)).catch(() => []),
      V.call('search', t.title, 'track', 0).then((r) => ((r && r.tracks && r.tracks.results) || []).map(fromYandex)).catch(() => []),
    ];
    if (V.ext && window.yrm && window.yrm.ext) {
      for (const q of [`${artist} ${t.title}`, `${t.title} slowed`, `${t.title} sped up`, `${t.title} remix`]) {
        jobs.push(V.ext('search', 'soundcloud', q, 20).catch(() => []));
      }
      for (const q of [`${artist} ${t.title}`, `${artist} ${t.title} live`, `${t.title} cover`]) {
        jobs.push(V.ext('search', 'youtube', q, 15).catch(() => []));
      }
    }
    const lists = await Promise.all(jobs);
    const seen = new Set();
    const items = [];
    for (const list of lists) {
      for (const x of list || []) {
        if (!x || x.blocked) continue;
        const key = `${x.source}:${x.id}`;
        if (seen.has(key)) continue;
        // Только то, что похоже на эту песню: совпадает основное название.
        const ct = coreTitle(x.rawTitle || x.title);
        if (!title || !(ct.includes(title) || title.includes(ct)) || !ct) continue;
        if (x.source === 'yandex' && String(x.id) === String(t.id)) continue;
        seen.add(key);
        items.push({ ...x, types: typesOf(x, origArtists) });
      }
    }
    return items;
  }

  function open(t) {
    if (!t) return;
    let filter = 'all';
    let items = null;
    const chips = h('div', { class: 'ver-chips' });
    const list = h('div', { class: 'ver-list' }, ui.spinner('Ищу версии на всех площадках…'));
    const paintChips = () => {
      const counts = {};
      for (const x of items || []) for (const k of x.types) counts[k] = (counts[k] || 0) + 1;
      chips.replaceChildren(...TYPES.filter(([k]) => k === 'all' || counts[k]).map(([k, label]) => h('button', {
        type: 'button',
        class: 'chip' + (filter === k ? ' active' : ''),
        onclick: () => {
          filter = k;
          paintChips();
          paintList();
        },
      }, k === 'all' ? `${label} · ${(items || []).length}` : `${label} · ${counts[k]}`)));
    };
    const play = (x) => {
      const tr = x.source === 'yandex' ? x.track : V.replace.asTrack(x);
      V.player.playList([tr], 0, { type: 'versions', key: `ver:${t.id}`, title: `Версии «${t.title}»` });
    };
    const useIt = (x) => {
      if (!V.replace || t.external) return;
      const { track, types, ...ref } = x;
      V.replace.remember(t, ref);
      ui.toast(`«${t.title}» теперь звучит как «${x.title}» ${V.replace.from(x.source)}`);
      if (V.player.current && String(V.player.current.id) === String(t.id)) V.player.reloadStream();
    };
    const paintList = () => {
      const shown = (items || []).filter((x) => filter === 'all' || x.types.includes(filter));
      if (!shown.length) {
        list.replaceChildren(ui.emptyState('layers', 'Версий не нашлось', 'Попробуйте позже или поищите вручную'));
        return;
      }
      list.replaceChildren(...shown.map((x) => {
        const [srcName, srcIcon] = SRC[x.source] || [x.source, 'music'];
        return h('div', { class: 'ver-row' },
          x.cover ? h('img', { class: 'ver-cover', src: x.source === 'yandex' ? ui.cover(x.cover, 100) : x.cover, alt: '', loading: 'lazy' }) : h('div', { class: 'ver-cover' }, ui.icon(srcIcon, 18)),
          h('div', { class: 'ver-text', translate: 'no' }, h('b', null, x.title), h('span', null, x.artist)),
          h('div', { class: 'ver-tags' }, x.types.map((k) => h('span', { class: `ver-tag ver-${k}` }, (TYPES.find(([id]) => id === k) || [k, k])[1]))),
          h('span', { class: 'ver-src', title: srcName }, ui.icon(srcIcon, 16)),
          h('span', { class: 'ver-dur' }, x.duration ? ui.fmtMs(x.duration) : ''),
          ui.iconButton('play', 'Включить', () => play(x), { size: 18 }),
          !t.external ? ui.iconButton('swap', 'Поставить вместо трека', () => useIt(x), { size: 18 }) : null);
      }));
    };
    ui.modal({
      title: `Все версии: ${t.title}`,
      width: 760,
      cls: 'ver-modal',
      body: h('div', { class: 'ver-body' }, h('p', { class: 'muted ver-lead', translate: 'no' }, ui.artistsText(t)), chips, list),
      actions: [],
    });
    collect(t).then((res) => {
      items = res;
      paintChips();
      paintList();
    }).catch((e) => {
      list.replaceChildren(ui.errorState(e, () => open(t)));
    });
  }

  V.versions = { open, collect, typesOf };
})();
