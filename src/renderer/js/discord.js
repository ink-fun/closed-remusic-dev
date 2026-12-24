'use strict';

/*
 * Discord RPC (бета): гоним в Discord, что играет.
 * Формат (см. src/main/discord-rpc.js):
 *   details — lyrics вкл: «Артист — Песня», выкл: «Песня»;
 *   state   — lyrics вкл: строка текста, что играет сейчас (нет синхротекста — артист), выкл: артист;
 *   largeImageText — lyrics вкл: следующая строка текста, выкл: ничего.
 * Отправляем только при смене строки/трека и на паузе/плей — Discord сам показывает время с метки старта.
 */
(function () {
  const V = window.V;
  const { bus, settings } = V;

  let lastSent = '';
  let throttled = 0;

  const cfg = () => settings.get('rpcDiscord') || {};

  const clip = (s, n = 120) => {
    const t = String(s || '').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };

  /** Текущая и следующая строки синхротекста — ровно то, что рисует панель (включая «Свой текст» и перевод).
   * До первой строки — «…», на паузах между строками — нота ♪ (как показывает панель текста). */
  function lyricLines(t) {
    if (!t) return [null, null];
    let data = V.lyrics && V.lyrics.peek(t);
    // Панель текста не открывали — кэша нет: грузим сами (как это делает панель), после загрузки обновим.
    if (!data && V.lyrics && V.lyrics.get) {
      V.lyrics.get(t).then(() => push(true)).catch(() => {});
      return [null, null];
    }
    if (!data || (!data.lines && !data.plain)) return [null, null];
    // Как в летающем тексте: применяем перевод/латиницу, если включены.
    const v = V.lyricsTr ? V.lyricsTr.view(t, data) : null;
    let lines = data.lines || null;
    if (v && v.lines && (v.latin || v.state === 'ready')) lines = v.lines;
    if (!lines || !lines.length) return [null, null];
    const i = V.lyrics.indexAt(lines, (V.player.currentTime || 0) + 0.25);
    // Ещё не пели — точки вместо артиста.
    if (i < 0) return ['…', lines[0] && lines[0].text ? lines[0].text : '♪'];
    const line = lines[i];
    // Пауза между строками (инструментал) — нота, как в панели.
    const cur = line && line.text ? line.text : '♪';
    const next = lines[i + 1] && lines[i + 1].text ? lines[i + 1].text : null;
    return [cur, next];
  }

  function activity() {
    const c = cfg();
    const t = V.player.current;
    if (!c.on || !t) return null;
    const title = V.ui.fullTitle(t);
    const artist = V.ui.artistsText(t);
    const [cur, next] = c.lyrics ? lyricLines(t) : [null, null];
    const a = {
      // type 2 — «Слушает с …» (как в nowcast; 0 дал бы «Играет в»).
      type: 2,
      details: c.lyrics && artist ? clip(`${artist} — ${title}`) : clip(title),
      // Синхротекста нет — вместо строки текста показываем артиста.
      state: cur ? clip(cur) : clip(artist || ''),
      largeImageText: next ? clip(next) : '',
      start: V.player.paused ? 0 : Math.round(Date.now() - (V.player.currentTime || 0) * 1000),
      // Конец трека: durationMs уже в миллисекундах, вычитаем пройденное (currentTime в секундах → ×1000).
      end: !V.player.paused && t.durationMs > 0 && t.durationMs <= 2 * 3600 * 1000
        ? Math.round(Date.now() + (t.durationMs - (V.player.currentTime || 0) * 1000))
        : 0,
      // Реальный URL обложки (coverUri — шаблон с %%, подставляем размер).
      cover: t ? (V.ui.cover && V.ui.cover(V.ui.trackCover(t), 400) || '') : '',
      src: t && t.external && t.external.source ? t.external.source : 'yandex',
      // «Слушать вместе»: кнопка в статусе ведёт на страницу-приглашение в вашу комнату.
      joinUrl: V.together && V.together.active() && !V.together.isGuest() ? V.together.inviteUrl() : '',
    };
    return a;
  }

  const stats = { calls: 0, keys: [], early: 0 };
  // На Android Discord RPC нет (window.yrm.discordRpc не определён).
  const rpc = () => (window.yrm && window.yrm.discordRpc) || null;
  function push(force = false) {
    if (!rpc()) return;
    if (!cfg().on) { stats.early++; return; }
    const a = activity();
    const key = a ? JSON.stringify([a.details, a.state, a.largeImageText, a.start ? '' : 'p', a.joinUrl]) : 'off';
    if (!force && key === lastSent) return;
    if (!force && Date.now() < throttled) return;
    throttled = Date.now() + 500; // не чаще 2 р/с
    lastSent = key;
    stats.calls++;
    stats.keys.push((a && a.state || 'off').slice(0, 20));
    window.yrm.discordRpc.activity(a).catch(() => {});
  }

  const apply = () => {
    if (!rpc()) return;
    lastSent = '';
    window.yrm.discordRpc.set(cfg()).then(() => push(true)).catch(() => {});
  };

  // Синхронизация: player:time срабатывает только на перемотке/загрузке, поэтому тикаем сами.
  let tick = 0;
  const stopTick = () => { if (tick) { clearInterval(tick); tick = 0; } };
  const startTick = () => {
    if (tick) return;
    tick = setInterval(() => {
      if (V.player.paused || !V.player.current || document.hidden) return stopTick();
      push();
    }, 300);
  };

  bus.on('player:track', () => { push(true); startTick(); });
  bus.on('player:state', () => { push(true); if (V.player.paused) stopTick(); else startTick(); });
  bus.on('settings', ({ key }) => {
    if (key === 'rpcDiscord') apply();
  });
  bus.on('lyrics:changed', () => push(true));

  // Старт: применяем (подключение), затем первая активность и тик, когда плеер готов.
  setTimeout(apply, 2500);
  setTimeout(() => { push(true); startTick(); }, 6000);

  V.discordRpc = { push, apply, stats };
})();
