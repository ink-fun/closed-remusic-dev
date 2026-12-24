'use strict';

/**
 * Проверка соединения: интернет, DNS, серверы Яндекса и понятный итог.
 * Без Electron — работает и на компьютере (main.js), и на Android (src/android/backend.js).
 * Зависимости от платформы передаются снаружи:
 *   resolveHost(host) → адреса; resolveProxy(url) → «DIRECT» или «PROXY host:port».
 */

const { KINDS, hostOf } = require('./net-errors');
const { MODE_TEXT } = require('./shared');

function createDiagnostics({ api, netConfig, resolveHost, resolveProxy, probeUrls, appLine, osLine, log, timeoutMs }) {
  const NET_PROBE_URLS = probeUrls && probeUrls.length ? probeUrls : ['https://www.gstatic.com/generate_204', 'https://1.1.1.1/cdn-cgi/trace'];
  const PROBE_TIMEOUT_MS = timeoutMs || 10000;
  const isIpHost = (host) => /^\[?[0-9a-f:.]+\]?(?::\d+)?$/i.test(host) && /[.:]/.test(host);
  const bareHost = (host) => String(host).replace(/:\d+$/, '').replace(/^\[|\]$/g, '');

  /** Адрес, который отдают DNS-блокировщики вместо настоящего: 0.0.0.0, 127.0.0.1, адреса локальной сети. */
  function spoofedAddress(a) {
    const s = String(a || '').toLowerCase();
    if (s === '::' || s === '::1' || /^f[cd][0-9a-f]{2}:|^fe[89ab][0-9a-f]:/.test(s)) return true;
    const m = s.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
    if (!m) return false;
    const [a1, a2] = [Number(m[1]), Number(m[2])];
    return a1 === 0 || a1 === 127 || a1 === 10 || (a1 === 192 && a2 === 168) || (a1 === 172 && a2 >= 16 && a2 <= 31) || (a1 === 169 && a2 === 254);
  }

  const failText = (e) => {
    if (!e) return 'нет ответа';
    if (e.code === 'timeout') return `${e.host || 'сервер'} не ответил за ${PROBE_TIMEOUT_MS / 1000} с`;
    if (e.code === 'network') return `${e.host}: ${(KINDS[e.netKind] || KINDS.other).what}${e.netCode ? ` (${e.netCode})` : ''}`;
    return e.message || String(e);
  };

  async function probe(url, headers) {
    const t0 = Date.now();
    try {
      const { res, text } = await api._send(url, { method: 'GET', headers }, PROBE_TIMEOUT_MS);
      let json = null;
      try { json = JSON.parse(text); } catch { json = null; }
      return { url, status: res.status, json, ms: Date.now() - t0 };
    } catch (e) {
      return { url, error: e, ms: Date.now() - t0 };
    }
  }

  /** Проверяем все адреса сразу; результат — первый по порядку, который ответил (любым HTTP-статусом). */
  async function probeFirst(urls, headers) {
    const tried = await Promise.all(urls.map((url) => probe(url, headers)));
    const answered = tried.find((r) => !r.error);
    return { ...(answered || tried[0]), first: tried[0], tried };
  }

  /** Пометка, что сработал запасной адрес. */
  function viaFallback(r) {
    if (!r.first || r.first.url === r.url || !r.first.error) return '';
    return ` — через запасной адрес ${hostOf(r.url)} (${hostOf(r.first.url)} недоступен: ${r.first.error.netCode || r.first.error.code})`;
  }

  function describeProbe(kind, r) {
    if (r.error) return { ok: false, text: `нет связи — ${failText(r.error)}`, netKind: r.error.netKind || r.error.code || 'other', netCode: r.error.netCode || '' };
    const st = r.status;
    const via = viaFallback(r);
    if (kind === 'oauth') return { ok: st > 0 && st < 500, text: st >= 500 ? `отвечает с ошибкой HTTP ${st}` : via ? `доступен${via}` : `доступен (${hostOf(r.url)})` };
    if (kind === 'id') {
      if (st === 200) return { ok: true, text: `токен принят${r.json && r.json.login ? ` — ${r.json.login}` : ''}` };
      if (st === 401) return { ok: !api.token, text: api.token ? 'токен не принят (HTTP 401)' : 'доступен (вход не выполнен)' };
      return { ok: false, text: `ошибка HTTP ${st}` };
    }
    if (kind === 'account') {
      if (st === 451) return { ok: false, text: `недоступен из вашего региона (HTTP 451)${via}` };
      if (st === 401) return { ok: false, text: 'токен не принят (HTTP 401)' };
      if (st !== 200) return { ok: false, text: `ошибка HTTP ${st}` };
      const acc = (r.json && r.json.result && r.json.result.account) || {};
      const plus = !!(r.json && r.json.result && r.json.result.plus && r.json.result.plus.hasPlus);
      const parts = [`регион ${acc.region != null ? acc.region : '?'}`, `сервис ${acc.serviceAvailable === false ? 'недоступен' : 'доступен'}`];
      if (api.token) parts.push(acc.uid ? 'аккаунт распознан' : 'аккаунт не распознан', plus ? 'Плюс есть' : 'без Плюса');
      return { ok: acc.serviceAvailable !== false, text: parts.join(', ') + via };
    }
    if (st === 451) return { ok: false, text: `каталог недоступен из вашего региона (HTTP 451)${via}` };
    if (st === 200) return { ok: true, text: `каталог доступен${via}` };
    return { ok: st > 0 && st < 500 && st !== 401, text: `HTTP ${st}` };
  }

  async function checkInternet() {
    const t0 = Date.now();
    const tries = await Promise.all(NET_PROBE_URLS.map((u) => probe(u, { 'User-Agent': api.userAgent })));
    const okOne = tries.find((r) => !r.error && r.status > 0);
    const base = { kind: 'internet', name: 'Интернет (сайты не Яндекса)', ms: Date.now() - t0 };
    if (okOne) return { ...base, ok: true, status: okOne.status, text: `работает — ${hostOf(okOne.url)} отвечает` };
    const e = tries[0] && tries[0].error;
    return { ...base, ok: false, status: 0, text: `не работает — ${failText(e)}`, netKind: (e && (e.netKind || e.code)) || 'other', netCode: (e && e.netCode) || '' };
  }

  /** DNS: находит ли приложение адреса серверов Яндекса и не подменены ли они. */
  async function checkDns() {
    const t0 = Date.now();
    const hosts = [...new Set([...api.oauthBases, api.loginInfoUrl, api.apiBases[0]].map(hostOf))].filter((x) => x && !isIpHost(x));
    const base = { kind: 'dns', name: 'DNS — адреса серверов Яндекса' };
    if (!hosts.length) return { ...base, ok: true, status: 1, text: 'серверы заданы IP-адресами — DNS не нужен', ms: 0, lines: [] };
    const rows = await Promise.all(hosts.map(async (host) => {
      try {
        const addrs = (await resolveHost(bareHost(host))) || [];
        return { host, addrs, spoofed: addrs.length > 0 && addrs.every(spoofedAddress) };
      } catch (e) {
        return { host, error: (e && e.message) || String(e) };
      }
    }));
    const lines = rows.map((r) => (r.error ? `${r.host} — ${r.error.replace(/^net::/, '')}` : `${r.host} → ${r.addrs.join(', ')}${r.spoofed ? ' (подменён)' : ''}`));
    const failed = rows.filter((r) => r.error);
    const spoofed = rows.filter((r) => r.spoofed);
    const ms = Date.now() - t0;
    if (!failed.length && !spoofed.length) return { ...base, ok: true, status: 1, text: `адреса находятся (${rows.length} из ${rows.length})`, ms, lines };
    const parts = [];
    if (failed.length) parts.push(`не находятся: ${failed.map((r) => r.host).join(', ')} (${failed[0].error.replace(/^net::/, '')})`);
    if (spoofed.length) parts.push(`подменены: ${spoofed.map((r) => `${r.host} → ${r.addrs[0]}`).join(', ')}`);
    return { ...base, ok: false, status: 0, text: parts.join('; '), ms, lines, spoofed: spoofed.length > 0, failedAll: failed.length + spoofed.length === rows.length };
  }

  function verdictOf(items, cfg, viaProxy) {
    const by = Object.fromEntries(items.map((r) => [r.kind, r]));
    const services = ['oauth', 'id', 'account', 'catalog'].map((k) => by[k]).filter(Boolean);
    const noAnswer = services.filter((r) => !r.status);
    const kinds = new Set(noAnswer.map((r) => r.netKind).filter(Boolean));
    const codes = [...new Set(noAnswer.map((r) => r.netCode).filter(Boolean))].join(', ');
    const bad = (text) => ({ ok: false, text });
    const browserVpn = 'Если в браузере Яндекс открывается через VPN-расширение, оно работает только внутри браузера — включите VPN для всей системы или укажите прокси в настройках сети.';

    if (services.every((r) => r.ok)) {
      const notes = [];
      if (services.some((r) => /запасной адрес/.test(r.text))) notes.push('Часть серверов Яндекса недоступна напрямую, приложение работает через запасные адреса.');
      return { ok: true, text: ['Всё в порядке: серверы Яндекса и Яндекс Музыка доступны.', ...notes].join(' ') };
    }
    if (noAnswer.length === services.length) {
      if (kinds.has('proxy') || (by.internet && by.internet.netKind === 'proxy')) {
        return bad(cfg.mode === 'custom'
          ? 'Не отвечает прокси-сервер из настроек приложения. Проверьте его адрес или выберите «Напрямую, без прокси».'
          : 'Не отвечает прокси-сервер, прописанный в настройках системы, — возможно, его оставила выключенная программа VPN. Включите её или выберите в настройках сети «Напрямую, без прокси».');
      }
      if (by.internet && !by.internet.ok) {
        if (by.internet.netKind === 'offline') return bad('Компьютер не подключён к интернету.');
        return bad(`У приложения нет доступа в интернет: не открываются ни серверы Яндекса, ни другие сайты (${codes || by.internet.netCode || 'нет ответа'}). Если браузер при этом работает, значит: приложению закрыл выход в сеть брандмауэр или антивирус — разрешите ReMusic доступ в интернет; или браузер работает через VPN-расширение, которое действует только внутри браузера, — включите VPN для всей системы.`);
      }
      if (by.dns && !by.dns.ok && !viaProxy) {
        return bad(`Интернет работает, но ${by.dns.spoofed ? 'DNS подменяет адреса Яндекса' : 'DNS не находит адреса Яндекса'} — их блокирует провайдер, роутер или блокировщик рекламы. ${cfg.secureDns ? 'Защищённый DNS включён, но не помог: включите VPN или укажите прокси.' : 'Включите «Защищённый DNS» в настройках сети, а если не поможет — VPN.'}`);
      }
      if (kinds.has('tls')) return bad(`Интернет работает, но защищённое соединение с Яндексом перехватывается (${codes}). Так бывает, когда антивирус проверяет HTTPS-трафик или провайдер фильтрует трафик. Отключите проверку HTTPS в антивирусе или проверьте дату и время на компьютере.`);
      return bad(`Интернет работает, но серверы Яндекса для приложения недоступны (${codes || 'нет ответа'}). Похоже на блокировку Яндекса провайдером, антивирусом или родительским контролем — поможет VPN или прокси. ${browserVpn}`);
    }
    if (services.some((r) => r.status === 451)) return bad('Серверы Яндекса доступны, но Яндекс Музыка недоступна из вашего региона (HTTP 451). Нужен VPN или прокси в стране, где сервис работает.');
    if (by.account && by.account.status === 401) return bad('Токен не принят — выйдите из аккаунта и войдите снова.');
    if (by.oauth && !by.oauth.ok) return bad(`Сервер входа Яндекса недоступен (${by.oauth.netCode || 'нет ответа'}), поэтому войти не получится — включите VPN или прокси. ${browserVpn}`);
    if (noAnswer.length) return bad(`Часть серверов Яндекса недоступна (${noAnswer.map((r) => r.name).join(', ')}). Подробности ниже. ${browserVpn}`);
    return bad('Есть проблемы — подробности ниже.');
  }

  async function diagnostics() {
    const cfg = netConfig();
    const ua = { 'User-Agent': api.userAgent };
    const auth = api.token ? { Authorization: `OAuth ${api.token}` } : {};
    // Адреса проверяем в исходном порядке: в отчёте должно быть видно, доступен ли основной.
    const apiBases = api.apiBases;
    const checks = [
      ['oauth', 'Сервер входа (OAuth)', api.oauthBases.map((b) => `${b}/token`), ua],
      ['id', `Яндекс ID (${hostOf(api.loginInfoUrl)})`, [`${api.loginInfoUrl}?format=json`], { ...ua, ...auth }],
      ['account', 'API Музыки — аккаунт', apiBases.map((b) => `${b}/account/status`), api._headers(true)],
      ['catalog', 'API Музыки — каталог', apiBases.map((b) => `${b}/search/suggest?part=music`), api._headers(true)],
    ];
    const [internet, dns, proxyUsed, ...services] = await Promise.all([
      checkInternet(),
      checkDns(),
      Promise.resolve().then(() => resolveProxy(`${api.apiBase}/`)).catch(() => ''),
      ...checks.map(async ([kind, name, urls, headers]) => {
        const r = await probeFirst(urls, headers);
        return { kind, name, ms: r.ms, status: r.status || 0, ...describeProbe(kind, r) };
      }),
    ]);
    const results = [internet, dns, ...services];
    const via = String(proxyUsed || '').trim();
    const viaProxy = !!via && !/^DIRECT$/i.test(via);
    const proxyText = cfg.mode === 'custom' ? `через прокси ${cfg.proxy}` : `${MODE_TEXT[cfg.mode]}${via ? ` (сейчас: ${viaProxy ? via : 'напрямую'})` : ''}`;
    const report = {
      at: new Date().toISOString(),
      app: appLine,
      os: osLine,
      proxy: proxyText,
      secureDns: cfg.secureDns,
      network: { mode: cfg.mode, viaProxy, via },
      loggedIn: !!api.token,
      regionBlocked: results.some((r) => r.status === 451),
      hosts: { oauth: hostOf(api.oauthBase), api: hostOf(api.apiBase) },
      dnsLines: dns.lines || [],
      results,
    };
    report.verdict = verdictOf(results, cfg, viaProxy);
    log.info('diagnostics', report);
    return report;
  }

  return { diagnostics, verdictOf };
}

module.exports = { createDiagnostics };
