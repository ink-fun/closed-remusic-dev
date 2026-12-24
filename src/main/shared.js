'use strict';

/**
 * Общая логика входа и настроек сети без Electron: её используют главный процесс
 * на компьютере (main.js) и версия для Android (src/android/backend.js).
 */

const { ApiError } = require('./yandex-api');

const serializeError = (e) => ({
  message: (e && e.message) || String(e),
  status: (e && e.status) || 0,
  code: (e && e.code) || '',
  details: e && e.details && typeof e.details === 'string' ? e.details.slice(0, 300) : '',
  hint: (e && typeof e.hint === 'string' && e.hint) || '',
  host: (e && e.host) || '',
  netCode: (e && e.netCode) || '',
  netKind: (e && e.netKind) || '',
});
const errInfo = (e) => ({ status: (e && e.status) || 0, code: (e && e.code) || '', message: (e && e.message) || String(e), details: (e && e.details) || undefined, netCode: (e && e.netCode) || undefined });
const invalidToken = () => new ApiError('Токен недействителен или устарел.', { status: 401, code: 'invalid-token' });

function summarizeAccount(status, info) {
  const a = (status && status.account) || {};
  const name =
    a.displayName ||
    a.fullName ||
    [a.firstName, a.secondName].filter(Boolean).join(' ') ||
    (info && (info.display_name || info.real_name)) ||
    a.login ||
    'Слушатель';
  return {
    uid: a.uid,
    login: a.login || (info && info.login) || '',
    name,
    hasPlus: !!(status && status.plus && status.plus.hasPlus),
    avatarUrl:
      info && info.default_avatar_id && !info.is_avatar_empty
        ? `https://avatars.yandex.net/get-yapic/${info.default_avatar_id}/islands-200`
        : null,
  };
}

/**
 * Проверка токена и данные аккаунта.
 * - 401 от API Музыки — токен недействителен (проверка токена идёт раньше проверки региона);
 * - 451 — токен рабочий, но Яндекс Музыка недоступна из региона пользователя: вход
 *   всё равно выполняем (uid берём из Яндекс ID), а интерфейс подскажет про прокси/VPN;
 * - ответ без uid (так бывает за рубежом) — uid берём из Яндекс ID (login.yandex.ru);
 * - нет сети, тайм-аут, 5xx — показываем настоящую причину.
 */
async function loadAccount(api, log) {
  let status = null;
  let statusErr = null;
  try {
    status = await api.accountStatus();
  } catch (e) {
    if (e && e.status === 401) {
      log.warn('account/status: 401', errInfo(e));
      throw invalidToken();
    }
    statusErr = e;
  }
  const regionBlocked = !!(statusErr && statusErr.status === 451);
  if (statusErr && !regionBlocked) {
    log.error('account/status failed', errInfo(statusErr));
    throw statusErr;
  }
  let info = null;
  try {
    info = await api.loginInfo({ strict: true });
  } catch (e) {
    log.warn('login.yandex.ru/info failed', errInfo(e));
    // Без uid и без ответа Яндекс ID проверить токен нечем.
    if (!api.uid && !regionBlocked) {
      if (e && e.status === 401) throw invalidToken();
      throw e;
    }
  }
  if (!api.uid && info && /^\d+$/.test(String(info.id || ''))) api.uid = Number(info.id);
  const a = (status && status.account) || {};
  const account = { ...summarizeAccount(status, info), uid: api.uid || null, regionBlocked, serviceAvailable: a.serviceAvailable !== false, region: a.region || null };
  log.info('account loaded', { uid: !!account.uid, regionBlocked, serviceAvailable: account.serviceAvailable, region: account.region, hasPlus: account.hasPlus, viaLoginInfo: !a.uid && !!info });
  return account;
}

/**
 * Токен, вставленный вручную: принимаем и «чистый» токен, и весь адрес страницы
 * с #access_token=…, и строку вида «OAuth y0_…» — лишнее отрезаем.
 */
function normalizeToken(raw) {
  let s = String(raw || '').trim().replace(/^["'«“]+|["'»”]+$/g, '').trim();
  const m = s.match(/[#?&]access_token=([^&#\s]+)/);
  if (m) {
    try { s = decodeURIComponent(m[1]); } catch { s = m[1]; }
  }
  s = s.replace(/^(?:OAuth|Bearer)\s+/i, '').trim();
  if (/\s/.test(s)) throw new ApiError('Это не похоже на токен: в нём не должно быть пробелов. Вставьте только сам токен или адрес страницы с access_token=…', { code: 'bad-token-format' });
  return s;
}

/** Режимы сети: как в системе, напрямую, через свой прокси. */
const NET_MODES = ['system', 'direct', 'custom'];
const MODE_TEXT = { system: 'как в системе', direct: 'напрямую, без прокси', custom: 'через прокси' };

/** Проверка строки прокси в формате Chromium (proxyRules). Возвращает текст ошибки или ''. */
function proxyProblem(v) {
  if (!v) return '';
  if (/@/.test(v)) return 'Прокси с логином и паролем не поддерживается. Используйте прокси без авторизации или VPN.';
  const parts = v.split(/[;,]/).map((p) => p.trim()).filter(Boolean);
  const okPart = (part) => {
    const p = part.includes('=') ? part.slice(part.indexOf('=') + 1) : part;
    if (/^direct:\/\/$/i.test(p)) return true;
    return /^(?:(?:socks[45]?|https?|quic):\/\/)?(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?\/?$/i.test(p);
  };
  if (!parts.length || !parts.every(okPart)) return 'Неверный адрес прокси. Пример: socks5://127.0.0.1:1080 или http://192.168.1.10:3128';
  return '';
}

function normalizeNetConfig(input) {
  const c = input && typeof input === 'object' ? input : {};
  const mode = NET_MODES.includes(c.mode) ? c.mode : 'system';
  const proxy = String(c.proxy || '').trim();
  if (mode === 'custom') {
    if (!proxy) throw new ApiError('Укажите адрес прокси-сервера, например socks5://127.0.0.1:1080', { code: 'bad-proxy' });
    const bad = proxyProblem(proxy);
    if (bad) throw new ApiError(bad, { code: 'bad-proxy' });
  }
  return { mode, proxy: mode === 'custom' ? proxy : proxyProblem(proxy) ? '' : proxy, secureDns: c.secureDns !== false, yandexOnly: mode === 'custom' ? !!c.yandexOnly : false };
}

module.exports = {
  serializeError,
  errInfo,
  invalidToken,
  summarizeAccount,
  loadAccount,
  normalizeToken,
  NET_MODES,
  MODE_TEXT,
  proxyProblem,
  normalizeNetConfig,
};
