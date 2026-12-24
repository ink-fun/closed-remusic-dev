'use strict';

/*
 * Распознавание текста на картинке — для «Плейлиста со скриншота» (перенос плейлистов).
 *  - Windows 10/11: встроенный распознаватель Windows.Media.Ocr (языки — из языков пользователя)
 *    через PowerShell, без установки чего-либо.
 *  - Linux: tesseract, если установлен (rus+eng).
 *  - macOS: пока не поддерживается.
 * Картинка пишется во временный файл и сразу удаляется. Наружу ничего не отправляется.
 */

const { app } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PS = (file) => `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime] | Out-Null
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('${file.replace(/'/g, "''")}')) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engines = @()
$profile = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($profile) { $engines += $profile }
foreach ($tag in @('ru', 'en-US')) {
  $lang = New-Object Windows.Globalization.Language $tag
  if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
    $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    if ($e -and -not ($engines | Where-Object { $_.RecognizerLanguage.LanguageTag -eq $e.RecognizerLanguage.LanguageTag })) { $engines += $e }
  }
}
if (-not $engines.Count) { throw 'no OCR languages' }
$best = $null; $bestScore = -1
foreach ($e in $engines) {
  $r = Await ($e.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $score = ($r.Lines | ForEach-Object { $_.Text.Length } | Measure-Object -Sum).Sum
  if ($score -gt $bestScore) { $best = $r; $bestScore = $score }
}
$best.Lines | ForEach-Object { $_.Text }
`;

function createOcr({ log }) {
  const supported = process.platform === 'win32' || process.platform === 'linux';

  function run(cmd, args, timeout = 60000) {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (e, out, err) => {
        if (e) {
          e.stderr = String(err || '');
          reject(e);
        } else {
          resolve(String(out || ''));
        }
      });
    });
  }

  async function recognize(dataUrl) {
    const m = /^data:image\/(png|jpe?g|webp|bmp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) throw new Error('Нужна картинка PNG, JPG или WebP');
    if (m[2].length > 30 * 1024 * 1024) throw new Error('Картинка слишком большая');
    if (!supported) throw new Error('Распознавание скриншотов пока работает только на Windows и Linux');
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const file = path.join(app.getPath('temp'), `remusic-ocr-${crypto.randomBytes(6).toString('hex')}.${ext}`);
    await fs.promises.writeFile(file, Buffer.from(m[2], 'base64'));
    try {
      let out;
      if (process.platform === 'win32') {
        const encoded = Buffer.from(PS(file), 'utf16le').toString('base64');
        out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]);
      } else {
        try {
          out = await run('tesseract', [file, 'stdout', '-l', 'rus+eng']);
        } catch (e) {
          if (e.code === 'ENOENT') throw new Error('Установите tesseract (пакеты tesseract-ocr, tesseract-ocr-rus), чтобы распознавать скриншоты');
          out = await run('tesseract', [file, 'stdout']);
        }
      }
      return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 400);
    } catch (e) {
      log && log.warn(`ocr failed: ${e && e.message} ${(e && e.stderr) || ''}`.slice(0, 500));
      throw new Error(e && /no OCR languages/.test(String(e.stderr || e.message)) ? 'В Windows не установлен ни один язык распознавания текста (Параметры → Время и язык → Язык)' : (e && e.message) || 'Не удалось распознать текст');
    } finally {
      fs.promises.unlink(file).catch(() => {});
    }
  }

  return { recognize, supported };
}

module.exports = { createOcr };
