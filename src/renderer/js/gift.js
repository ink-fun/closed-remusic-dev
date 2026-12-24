'use strict';

/*
 * «Подарить плейлист»: красивая страница-открытка с вашим сообщением и треками. Друг открывает каждый трек
 * в своём сервисе — Яндекс Музыка, Spotify, Apple Music, YouTube Music или SoundCloud.
 * Сервера нет: весь плейлист сжат прямо в ссылку (после #), страница — статическая на GitHub Pages
 * (community/gift/index.html → https://ink-fun.github.io/yandex-remusic/gift/).
 */
(function () {
  const V = window.V;
  const { ui, settings } = V;
  const { h } = ui;

  const DEFAULT_BASE = 'https://ink-fun.github.io/yandex-remusic/gift/';
  const MAX_TRACKS = 100;
  const base = () => String((settings.get('giftBase') || '').trim() || DEFAULT_BASE);

  /** Обложка без https:// и с %% — так короче, страница подставит размер сама. */
  const shortCover = (t) => String(ui.trackCover(t) || '').replace(/^https?:\/\//, '');

  async function encode(data) {
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const buf = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function linkFor({ title, message, from, tracks }) {
    const k = tracks.slice(0, MAX_TRACKS).map((t) => {
      const ya = !t.external && /^\d+$/.test(String(t.id)) ? String(t.id) : '';
      const ext = t.external && t.external.url ? String(t.external.url) : '';
      return [String(t.title || ''), ui.artistsText(t), ya, ext, t.external ? String(t.external.cover || '').replace(/^https?:\/\//, '') : shortCover(t)];
    });
    const hash = await encode({ v: 1, t: String(title || 'Плейлист').slice(0, 120), m: String(message || '').slice(0, 600), f: String(from || '').slice(0, 60), k });
    return `${base()}#${hash}`;
  }

  function open(title, tracks) {
    const list = (tracks || []).filter(Boolean);
    if (!list.length) {
      ui.toast('В плейлисте нет треков', 'error');
      return;
    }
    const acc = V.lib && V.lib.account;
    const name = h('input', { class: 'input', type: 'text', value: title || '', maxlength: '120', 'aria-label': 'Название' });
    const from = h('input', { class: 'input', type: 'text', value: (acc && acc.name) || '', maxlength: '60', 'aria-label': 'От кого' });
    const msg = h('textarea', { class: 'input gift-msg', rows: '4', maxlength: '600', placeholder: 'Пара слов для друга: почему этот плейлист — для него' });
    const out = h('div', { class: 'gift-link muted' });
    let link = '';
    const build = ui.debounce(async () => {
      link = await linkFor({ title: name.value, message: msg.value, from: from.value, tracks: list });
      out.textContent = `${link.length > 90 ? `${link.slice(0, 90)}…` : link}`;
    }, 200);
    for (const i of [name, from, msg]) i.addEventListener('input', build);
    build();
    ui.modal({
      title: 'Подарить плейлист',
      width: 520,
      cls: 'gift-modal',
      body: h('div', { class: 'gift-body' },
        h('p', { class: 'muted' }, `Друг откроет страницу-открытку и послушает ${list.length > MAX_TRACKS ? `первые ${MAX_TRACKS} треков` : ui.tracksCount(list.length)} в своём сервисе: Яндекс Музыка, Spotify, Apple Music, YouTube Music или SoundCloud.`),
        h('label', { class: 'gift-field' }, h('span', null, 'Название'), name),
        h('label', { class: 'gift-field' }, h('span', null, 'От кого'), from),
        h('label', { class: 'gift-field' }, h('span', null, 'Сообщение'), msg),
        out),
      actions: [
        { label: 'Открыть открытку', onClick: async () => {
          if (!link) link = await linkFor({ title: name.value, message: msg.value, from: from.value, tracks: list });
          window.yrm.openExternal(link);
          return false;
        } },
        { label: 'Скопировать ссылку', primary: true, onClick: async () => {
          if (!link) link = await linkFor({ title: name.value, message: msg.value, from: from.value, tracks: list });
          await window.yrm.copyText(link);
          ui.toast('Ссылка на подарок скопирована — отправьте её другу');
          if (V.achievements) V.achievements.add('gifts', 1);
        } },
      ],
    });
  }

  function headerButton(title, getTracks) {
    return ui.iconButton('gift', 'Подарить плейлист', () => open(title, getTracks()), { cls: 'btn-round gift-header-btn' });
  }

  V.gift = { open, linkFor, headerButton, DEFAULT_BASE };
})();
