'use strict';

/* Сеть и диагностика: режим подключения, защищённый DNS, проверка соединения, баннер «недоступно в регионе». */
(function () {
  const V = window.V;
  const { ui, bus } = V;
  const { h } = ui;

  const REGION_HELP = 'Вход выполнен, но Яндекс Музыка не отдаёт музыку в вашу страну (HTTP 451). За рубежом сервис обычно работает только с подпиской Плюс, а в некоторых странах недоступен совсем. Включите VPN или укажите прокси в стране, где сервис работает.';

  // ---------- Проверка соединения ----------

  /** Вывод по результатам проверки: основной процесс присылает готовый, здесь — запасной вариант. */
  function verdict(report) {
    if (report.verdict && report.verdict.text) return report.verdict;
    const all = report.results.every((r) => r.ok);
    if (report.regionBlocked) return { ok: false, text: 'Серверы Яндекса доступны, но Яндекс Музыка недоступна из вашего региона (HTTP 451). Нужен VPN или прокси в стране, где сервис работает.' };
    return all ? { ok: true, text: 'Всё в порядке: серверы Яндекса и Яндекс Музыка доступны.' } : { ok: false, text: 'Есть проблемы — подробности ниже.' };
  }

  function reportText(report) {
    const v = verdict(report);
    return [
      report.app,
      report.os ? `Система: ${report.os}` : null,
      `Время: ${report.at}`,
      `Подключение: ${report.proxy}`,
      report.secureDns !== undefined ? `Защищённый DNS: ${report.secureDns ? 'включён' : 'выключен'}` : null,
      report.hosts ? `Адреса: вход ${report.hosts.oauth}, API ${report.hosts.api}` : null,
      `Вход выполнен: ${report.loggedIn ? 'да' : 'нет'}`,
      `Итог: ${v.text}`,
      ...report.results.map((r) => `${r.ok ? '✓' : '✗'} ${r.name}: ${r.text}${r.ms ? ` (${r.ms} мс)` : ''}`),
      ...(report.dnsLines && report.dnsLines.length ? ['DNS:', ...report.dnsLines.map((l) => `  ${l}`)] : []),
    ].filter(Boolean).join('\n');
  }

  function renderReport(out, report) {
    const v = verdict(report);
    out.replaceChildren(
      h('p', { class: 'diag-verdict ' + (v.ok ? 'ok' : 'bad') }, v.text),
      h('ul', { class: 'diag-list' }, report.results.map((r) =>
        h('li', { class: 'diag-item ' + (r.ok ? 'ok' : 'bad') },
          h('span', { class: 'diag-mark', 'aria-hidden': 'true' }, ui.icon(r.ok ? 'check' : 'close', 16)),
          h('span', { class: 'diag-name' }, r.name),
          h('span', { class: 'diag-text' }, r.text)))),
      h('p', { class: 'diag-meta' }, `${report.app} · ${report.proxy}${report.secureDns !== undefined ? ` · защищённый DNS ${report.secureDns ? 'включён' : 'выключен'}` : ''}`),
      h('div', { class: 'diag-actions' },
        ui.linkBtn('Скопировать отчёт', () => window.yrm.copyText(reportText(report)).then(() => ui.toast('Отчёт скопирован'))),
        ui.linkBtn('Открыть журнал', () => window.yrm.openLogs())));
  }

  async function runChecks(out) {
    out.replaceChildren(ui.spinner('Проверяем соединение…'));
    const r = await window.yrm.net.diagnostics().catch((e) => ({ ok: false, error: { message: String(e) } }));
    if (!r || !r.ok) {
      out.replaceChildren(h('p', { class: 'diag-verdict bad' }, (r && r.error && r.error.message) || 'Не удалось выполнить проверку'));
      return null;
    }
    renderReport(out, r.data);
    bus.emit('net:checked', r.data);
    return r.data;
  }

  function diagnosticsDialog() {
    const out = h('div', { class: 'diag-out' });
    ui.modal({
      title: 'Проверка соединения',
      width: 620,
      body: out,
      actions: [
        { label: 'Настройки сети', onClick: () => { setTimeout(() => networkDialog(), 0); } },
        { label: 'Повторить', onClick: async () => { await runChecks(out); return false; } },
        { label: 'Готово', primary: true },
      ],
    });
    runChecks(out);
  }

  // ---------- Настройки сети ----------

  const MODE_LABEL = { system: 'Как в системе', direct: 'Напрямую, без прокси', custom: 'Через прокси' };

  /** Короткое описание текущих настроек для страницы настроек. */
  function describeConfig(c) {
    if (!c) return '';
    const mode = c.mode === 'custom' ? `Через прокси ${c.proxy}${c.yandexOnly ? ' (только Яндекс)' : ''}` : MODE_LABEL[c.mode] || MODE_LABEL.system;
    return `${mode} · защищённый DNS ${c.secureDns ? 'включён' : 'выключен'}`;
  }

  /**
   * Диалог настроек сети. onApplied(report, config) вызывается после сохранения и проверки;
   * closeOnSuccess — закрыть диалог, если после сохранения всё заработало.
   */
  function networkDialog({ onApplied, closeOnSuccess = false } = {}) {
    const group = `net-mode-${Math.random().toString(36).slice(2, 8)}`;
    const option = (value, title, desc, extra) => {
      const input = h('input', { type: 'radio', name: group, value, 'aria-label': title });
      const row = h('div', { class: 'net-option' },
        h('label', { class: 'net-option-head' },
          input,
          h('span', { class: 'net-option-text' }, h('b', null, title), desc ? h('span', null, desc) : null)),
        extra || null);
      row.addEventListener('click', (e) => {
        if (e.target === row && !input.checked) {
          input.checked = true;
          input.dispatchEvent(new Event('change'));
        }
      });
      return { input, row };
    };
    const proxyInput = h('input', { class: 'input', type: 'text', placeholder: 'socks5://127.0.0.1:1080', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Прокси-сервер' });
    const opts = {
      system: option('system', 'Как в системе', 'Прокси и VPN из настроек системы — так же, как в браузере.'),
      direct: option('direct', 'Напрямую, без прокси', 'Если в системе остался адрес прокси от выключенной программы VPN.'),
      custom: option('custom', 'Через прокси-сервер', 'Формат: socks5://адрес:порт или http://адрес:порт.', proxyInput),
    };
    const dohInput = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Защищённый DNS' });
    dohInput.checked = true;
    const doh = h('label', { class: 'net-doh' },
      h('span', { class: 'net-option-text' },
        h('b', null, 'Защищённый DNS (DNS-over-HTTPS)'),
        h('span', null, 'Адреса серверов узнаются через зашифрованный DNS Cloudflare и Google в обход DNS провайдера. Помогает, если Яндекс блокируется через DNS.')),
      h('span', { class: 'switch' }, dohInput, h('span', { class: 'switch-track', 'aria-hidden': 'true' })));
    const yaOnlyInput = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Прокси только для Яндекса' });
    yaOnlyInput.checked = false;
    const yaOnly = h('label', { class: 'net-doh net-ya-only' },
      h('span', { class: 'net-option-text' },
        h('b', null, 'Прокси только для Яндекса'),
        h('span', null, 'Через прокси идут только запросы к Яндексу — SoundCloud, YouTube, Spotify и другие платформы ходят напрямую.')),
      h('span', { class: 'switch' }, yaOnlyInput, h('span', { class: 'switch-track', 'aria-hidden': 'true' })));
    const mode = () => Object.keys(opts).find((k) => opts[k].input.checked) || 'system';
    const sync = () => {
      for (const k of Object.keys(opts)) opts[k].row.classList.toggle('active', opts[k].input.checked);
    };
    for (const k of Object.keys(opts)) opts[k].input.addEventListener('change', sync);
    proxyInput.addEventListener('focus', () => {
      if (!opts.custom.input.checked) {
        opts.custom.input.checked = true;
        sync();
      }
    });
    opts.system.input.checked = true;
    sync();
    window.yrm.net.getConfig().then((c) => {
      if (!c) return;
      (opts[c.mode] || opts.system).input.checked = true;
      if (!proxyInput.value) proxyInput.value = c.proxy || '';
      dohInput.checked = c.secureDns !== false;
      yaOnlyInput.checked = !!c.yandexOnly;
      sync();
    }).catch(() => {});

    const out = h('div', { class: 'diag-out' });
    let busy = false;
    let dialog = null;
    const save = async () => {
      if (busy) return false;
      busy = true;
      try {
        const r = await window.yrm.net.setConfig({ mode: mode(), proxy: proxyInput.value, secureDns: dohInput.checked, yandexOnly: yaOnlyInput.checked });
        if (!r || !r.ok) {
          out.replaceChildren(h('p', { class: 'diag-verdict bad' }, (r && r.error && r.error.message) || 'Не удалось применить настройки сети'));
          if (mode() === 'custom') proxyInput.focus();
          return false;
        }
        ui.toast('Настройки сети сохранены');
        const report = await runChecks(out);
        bus.emit('net:config', r.data);
        if (onApplied) onApplied(report, r.data);
        if (closeOnSuccess && report && report.verdict && report.verdict.ok && dialog) setTimeout(() => dialog.close(), 700);
      } finally {
        busy = false;
      }
      return false;
    };
    proxyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        save();
      }
    });
    dialog = ui.modal({
      title: 'Настройки сети',
      width: 600,
      body: h('div', { class: 'net-dialog' },
        h('p', { class: 'modal-text' }, `Приложение выходит в интернет само, а не через браузер: VPN-расширения браузера на него не действуют. Если Яндекс у вас открывается только через такое расширение, включите VPN ${V.isAndroid ? 'для всего телефона' : 'для всей системы'} или укажите прокси.`),
        h('div', { class: 'net-options', role: 'radiogroup', 'aria-label': 'Подключение' }, opts.system.row, opts.direct.row, opts.custom.row),
        doh,
        yaOnly,
        out),
      actions: [
        { label: 'Проверить соединение', onClick: async () => { await runChecks(out); return false; } },
        { label: 'Сохранить и проверить', primary: true, onClick: save },
      ],
    });
    return dialog;
  }

  // ---------- Баннер «недоступно в регионе» ----------

  let banner = null;
  let dismissed = false;

  function hideRegionBanner() {
    if (banner) banner.remove();
    banner = null;
  }

  function showRegionBanner() {
    const main = document.getElementById('main-screen');
    if (dismissed || !main || main.hidden) return;
    if (banner && banner.isConnected) return;
    banner = h('div', { class: 'region-banner', role: 'status' },
      h('span', { class: 'rb-icon', 'aria-hidden': 'true' }, ui.icon('globe', 22)),
      h('div', { class: 'rb-text' },
        h('b', null, 'Яндекс Музыка недоступна из вашего региона'),
        h('span', null, REGION_HELP)),
      h('div', { class: 'rb-actions' },
        ui.button('Настроить прокси', 'settings', () => networkDialog(), 'primary'),
        ui.button('Проверить', 'globe', () => diagnosticsDialog())),
      ui.iconButton('close', 'Скрыть', () => {
        dismissed = true;
        hideRegionBanner();
      }, { cls: 'rb-close', size: 18 }));
    const center = document.getElementById('center');
    const topbar = document.getElementById('topbar');
    if (center && topbar) center.insertBefore(banner, topbar.nextSibling);
  }

  bus.on('region:blocked', showRegionBanner);
  // Прокси или VPN помогли — перезапускаем интерфейс, чтобы заново загрузить медиатеку.
  bus.on('net:checked', (report) => {
    if (!report || report.regionBlocked || !banner) return;
    if (verdict(report).ok) {
      hideRegionBanner();
      ui.toast('Яндекс Музыка доступна — обновляем данные');
      setTimeout(() => location.reload(), 900);
    }
  });

  V.support = { networkDialog, diagnosticsDialog, showRegionBanner, hideRegionBanner, describeConfig, REGION_HELP, reportText };
})();
