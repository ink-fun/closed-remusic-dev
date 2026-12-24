'use strict';

/*
 * «Умная пауза» (бета): узнаём, играет ли звук в других приложениях (видео в браузере, звонок в Discord…),
 * и сообщаем интерфейсу уровень — он сам приглушает или ставит музыку на паузу (src/renderer/js/smartpause.js).
 *
 *  - Windows: системный микшер (WASAPI). Фоновый PowerShell компилирует маленький C#-класс и 4 раза в секунду
 *    печатает активные аудиосессии: «pid:пик:процесс;…». Свои процессы (app.getAppMetrics — включая
 *    аудиосервис Chromium) отбрасываем. Ничего не записывается и не отправляется — только уровни громкости.
 *  - Linux: pactl (PulseAudio / PipeWire) — потоки других приложений, которые не на паузе (уровня там нет).
 *  - macOS: не поддерживается.
 */

const { app } = require('electron');
const { spawn, execFile } = require('child_process');

const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace ReMusicSmartPause {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
  }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }
  [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl(IntPtr guid, int flags, out IntPtr ctl);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr guid, int flags, out IntPtr vol);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e);
  }
  [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
  }
  [Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName(out IntPtr name);
    [PreserveSig] int SetDisplayName(IntPtr a, IntPtr b);
    [PreserveSig] int GetIconPath(out IntPtr a);
    [PreserveSig] int SetIconPath(IntPtr a, IntPtr b);
    [PreserveSig] int GetGroupingParam(out Guid g);
    [PreserveSig] int SetGroupingParam(IntPtr a, IntPtr b);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr a);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr a);
    [PreserveSig] int GetSessionIdentifier(out IntPtr a);
    [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr a);
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int SetDuckingPreference(bool b);
  }
  [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioMeterInformation {
    [PreserveSig] int GetPeakValue(out float peak);
  }

  public static class Meter {
    static void Emit(string s) {
      try { Console.Out.WriteLine(s); Console.Out.Flush(); }
      catch { Environment.Exit(0); }
    }
    public static void Run() {
      var names = new Dictionary<uint, string>();
      var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
      Guid iid = typeof(IAudioSessionManager2).GUID;
      IAudioSessionManager2 mgr = null;
      int tick = 0;
      while (true) {
        try {
          if (mgr == null || tick % 40 == 0) {
            IMMDevice dev;
            if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) throw new Exception("no output device");
            object o;
            if (dev.Activate(ref iid, 23, IntPtr.Zero, out o) != 0 || o == null) throw new Exception("activate failed");
            mgr = (IAudioSessionManager2)o;
          }
          tick++;
          IAudioSessionEnumerator se;
          if (mgr.GetSessionEnumerator(out se) != 0 || se == null) throw new Exception("no sessions");
          int n;
          se.GetCount(out n);
          var sb = new StringBuilder();
          for (int i = 0; i < n; i++) {
            object so;
            if (se.GetSession(i, out so) != 0 || so == null) continue;
            var ctl = so as IAudioSessionControl2;
            var meter = so as IAudioMeterInformation;
            if (ctl != null && meter != null) {
              int state;
              ctl.GetState(out state);
              if (state == 1 && ctl.IsSystemSoundsSession() != 0) {
                uint pid;
                ctl.GetProcessId(out pid);
                float peak;
                meter.GetPeakValue(out peak);
                string name;
                if (!names.TryGetValue(pid, out name)) {
                  try { name = Process.GetProcessById((int)pid).ProcessName; } catch { name = "?"; }
                  names[pid] = name;
                }
                sb.Append(pid).Append(':').Append(peak.ToString("0.000", CultureInfo.InvariantCulture)).Append(':')
                  .Append(name.Replace(";", "").Replace(":", "")).Append(';');
              }
            }
            Marshal.ReleaseComObject(so);
          }
          Marshal.ReleaseComObject(se);
          Emit("S " + sb.ToString());
        } catch (Exception ex) {
          mgr = null;
          Emit("E " + ex.Message.Replace("\r", " ").Replace("\n", " "));
          Thread.Sleep(2000);
        }
        Thread.Sleep(250);
      }
    }
  }
}
`;

const PS_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@
[ReMusicSmartPause.Meter]::Run()
`;

function createSmartPause({ getMain, log }) {
  let proc = null;
  let linuxTimer = null;
  let running = false;
  let lastError = '';
  let ownPids = new Set();
  let ownAt = 0;

  const supported = process.platform === 'win32' || process.platform === 'linux';

  function refreshOwn() {
    const now = Date.now();
    if (now - ownAt < 5000) return;
    ownAt = now;
    try {
      ownPids = new Set(app.getAppMetrics().map((m) => m.pid));
      ownPids.add(process.pid);
    } catch {
      ownPids = new Set([process.pid]);
    }
  }

  function send(level) {
    const w = getMain();
    if (w && !w.isDestroyed()) w.webContents.send('smart-pause:level', level);
  }

  /** sessions: [{ pid, peak, name }] → самый громкий «чужой» звук. */
  function report(sessions) {
    refreshOwn();
    let peak = 0;
    let who = '';
    for (const s of sessions) {
      if (!s || ownPids.has(s.pid)) continue;
      if (/^(remusic|yandex remusic|electron)$/i.test(s.name || '')) continue;
      if (s.peak > peak) {
        peak = s.peak;
        who = s.name || '';
      }
    }
    send({ peak, who });
  }

  function startWindows() {
    const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
    proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line.startsWith('S ')) {
          lastError = '';
          const sessions = line.slice(2).split(';').filter(Boolean).map((x) => {
            const [pid, peak, name] = x.split(':');
            return { pid: Number(pid), peak: Number(peak) || 0, name };
          });
          report(sessions);
        } else if (line.startsWith('E ')) {
          lastError = line.slice(2);
        }
      }
    });
    let err = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    proc.on('exit', (code) => {
      if (running) {
        lastError = err.trim().split('\n').pop() || `код ${code}`;
        log && log.warn(`smart-pause: helper exited (${lastError})`);
      }
      proc = null;
      running = false;
      send({ peak: 0, who: '', stopped: true, error: lastError });
    });
  }

  function pollLinux() {
    execFile('pactl', ['-f', 'json', 'list', 'sink-inputs'], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (e, out) => {
      if (!running) return;
      if (e) {
        lastError = e.code === 'ENOENT' ? 'не найден pactl (PulseAudio / PipeWire)' : String(e.message || e).slice(0, 200);
      } else {
        try {
          const list = JSON.parse(out || '[]');
          lastError = '';
          report(list.map((x) => {
            const pr = (x && x.properties) || {};
            return {
              pid: Number(pr['application.process.id']) || 0,
              peak: x && x.corked === false && x.mute !== true ? 1 : 0,
              name: String(pr['application.process.binary'] || pr['application.name'] || ''),
            };
          }));
        } catch (err) {
          lastError = 'pactl не поддерживает -f json (нужен PulseAudio 16+ или PipeWire)';
        }
      }
      linuxTimer = setTimeout(pollLinux, 700);
    });
  }

  function start() {
    if (!supported || running) return status();
    running = true;
    lastError = '';
    try {
      if (process.platform === 'win32') startWindows();
      else pollLinux();
      log && log.info('smart-pause: started');
    } catch (e) {
      running = false;
      lastError = String(e && e.message || e);
    }
    return status();
  }

  function stop() {
    running = false;
    clearTimeout(linuxTimer);
    linuxTimer = null;
    if (proc) {
      try { proc.kill(); } catch { /* ignore */ }
      proc = null;
    }
    return status();
  }

  function status() {
    return { supported, running, error: lastError, platform: process.platform };
  }

  app.on('before-quit', stop);

  return { start, stop, status };
}

module.exports = { createSmartPause };
