'use strict';

/**
 * Журнал приложения: userData/logs/yrm.log (до ~1 МБ, затем yrm.old.log).
 * Нужен, чтобы разобраться с проблемами входа и сети. Токены вырезаются.
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const MAX = 1024 * 1024;
const dir = () => path.join(app.getPath('userData'), 'logs');
const file = () => path.join(dir(), 'yrm.log');

function redact(s) {
  return String(s)
    .replace(/(OAuth\s+)[^\s"',;]+/gi, '$1***')
    .replace(/(access_token=|token=|"token"\s*:\s*")[^&\s"',;]+/gi, '$1***')
    .replace(/\b(y[0-9]_[A-Za-z0-9_-]{16,}|AQAAAA[A-Za-z0-9_-]{16,})/g, '***');
}

function write(level, msg, extra) {
  try {
    let line = `${new Date().toISOString()} ${level} ${msg}`;
    if (extra !== undefined) {
      let s;
      try {
        s = typeof extra === 'string' ? extra : JSON.stringify(extra);
      } catch {
        s = String(extra);
      }
      line += ` ${s}`;
    }
    line = redact(line).slice(0, 4000);
    fs.mkdirSync(dir(), { recursive: true });
    try {
      if (fs.statSync(file()).size > MAX) fs.renameSync(file(), path.join(dir(), 'yrm.old.log'));
    } catch {
      /* файла ещё нет */
    }
    fs.appendFileSync(file(), line + '\n');
  } catch {
    /* журнал не должен ломать приложение */
  }
}

module.exports = {
  info: (msg, extra) => write('INFO', msg, extra),
  warn: (msg, extra) => write('WARN', msg, extra),
  error: (msg, extra) => write('ERROR', msg, extra),
  dir,
  file,
  redact,
};
