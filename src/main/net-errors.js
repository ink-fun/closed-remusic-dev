'use strict';

/**
 * Понятные объяснения сетевых ошибок: коды Chromium (net::ERR_…) и Node.js (ENOTFOUND, …).
 * Без зависимостей от Electron — используется и клиентом API, и основным процессом.
 */

const KINDS = {
  dns: {
    what: 'DNS не находит адрес сервера',
    hint: 'Адреса Яндекса не находит или блокирует DNS — у провайдера, в роутере или в блокировщике рекламы (AdGuard, Pi-hole, NextDNS). Включите «Защищённый DNS» в настройках сети, а если не поможет — VPN.',
  },
  offline: {
    what: 'нет подключения к сети',
    hint: 'Компьютер не подключён к интернету или сеть только что переключилась. Проверьте подключение и повторите.',
  },
  proxy: {
    what: 'не отвечает прокси-сервер',
    hint: 'Проверьте адрес прокси или выберите «Напрямую, без прокси» в настройках сети. Если прокси прописала в системе программа VPN, которая сейчас выключена, — включите её или выберите «Напрямую».',
  },
  denied: {
    what: 'доступ в сеть запрещён',
    hint: 'Приложению не дают выходить в интернет брандмауэр или антивирус. Разрешите ReMusic доступ в сеть в их настройках.',
  },
  tls: {
    what: 'не удалось установить защищённое соединение',
    hint: 'Сертификат сервера не прошёл проверку. Так бывает, когда антивирус проверяет HTTPS-трафик, при фильтрации трафика провайдером или если на компьютере неверные дата и время.',
  },
  reset: {
    what: 'соединение сброшено',
    hint: 'Соединение обрывается сразу — так обычно выглядит блокировка провайдером, антивирусом или сетевым фильтром. Поможет VPN или прокси.',
  },
  refused: {
    what: 'сервер отклонил соединение',
    hint: 'Соединение отклоняется — возможно, адрес подменяет блокировщик (DNS-фильтр, файл hosts) или соединения закрывает брандмауэр.',
  },
  timeout: {
    what: 'сервер не отвечает',
    hint: 'Соединение не устанавливается — адрес может блокироваться провайдером, или сеть работает слишком медленно. Поможет VPN или прокси.',
  },
  other: {
    what: 'сетевая ошибка',
    hint: 'Проверьте интернет, VPN и настройки сети.',
  },
};

const RULES = [
  [/NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|DNS_|ENOTFOUND|EAI_AGAIN|EAI_NONAME/i, 'dns'],
  [/PROXY|TUNNEL_CONNECTION_FAILED|SOCKS/i, 'proxy'],
  [/INTERNET_DISCONNECTED|NETWORK_CHANGED|ENETUNREACH|ENETDOWN/i, 'offline'],
  [/NETWORK_ACCESS_DENIED|ERR_ACCESS_DENIED|BLOCKED_BY_ADMINISTRATOR|BLOCKED_BY_CLIENT|EACCES|EPERM/i, 'denied'],
  [/CERT|SSL|TLS|HANDSHAKE|SELF_SIGNED|UNABLE_TO_VERIFY|PINNING/i, 'tls'],
  [/CONNECTION_REFUSED|ECONNREFUSED/i, 'refused'],
  [/TIMED_OUT|TIMEOUT|ETIMEDOUT|ADDRESS_UNREACHABLE|EHOSTUNREACH/i, 'timeout'],
  [/CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_ABORTED|CONNECTION_FAILED|EMPTY_RESPONSE|HTTP2_PROTOCOL|QUIC_PROTOCOL|ECONNRESET|EPIPE|SOCKET|UND_ERR/i, 'reset'],
];

/** Текст исходной ошибки: «net::ERR_NAME_NOT_RESOLVED» или «fetch failed (ENOTFOUND)». */
function rawNetError(e) {
  if (!e) return '';
  const msg = String(e.message || e);
  const cause = e.cause && (e.cause.code || e.cause.message);
  return cause && !msg.includes(String(cause)) ? `${msg} (${cause})` : msg;
}

/** Код ошибки без префикса: ERR_NAME_NOT_RESOLVED, ENOTFOUND… */
function netCode(raw) {
  const s = String(raw || '');
  const m = s.match(/\b(ERR_[A-Z0-9_]+)\b/) || s.match(/\b(E[A-Z]{3,}|UND_ERR_[A-Z_]+)\b/);
  return m ? m[1] : '';
}

/** { kind, code, what, hint } для текста ошибки. */
function explainNetError(raw) {
  const s = String(raw || '');
  const code = netCode(s);
  const rule = RULES.find(([re]) => re.test(code || s));
  const kind = rule ? rule[1] : 'other';
  return { kind, code, ...KINDS[kind] };
}

/** Ошибка загрузки страницы (did-fail-load): код Chromium −105 и описание ERR_NAME_NOT_RESOLVED. */
function explainLoadError(code, desc) {
  const raw = String(desc || '') || `ERR_${code}`;
  return explainNetError(/^ERR_/.test(raw) ? `net::${raw}` : raw);
}

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return String(url || '').replace(/^https?:\/\//, '').split('/')[0];
  }
};

module.exports = { KINDS, rawNetError, netCode, explainNetError, explainLoadError, hostOf };
