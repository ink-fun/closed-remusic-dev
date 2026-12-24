'use strict';

/*
 * «Слушать вместе»: комната, где у всех синхронно играет одно и то же. Без своего сервера:
 * участники обмениваются короткими сообщениями через бесплатный публичный MQTT-брокер
 * (HiveMQ, запасные — EMQX и Mosquitto). Через брокер идут только «что играет и с какой секунды»:
 * id трека, позиция, пауза. Звук каждый слушает сам из своего источника.
 *
 * Темы: remusic/v1/<КОД>/state (ведущий, сохраняется на брокере — новый слушатель сразу видит трек),
 *       remusic/v1/<КОД>/hi (слушатели: «я здесь», раз в 20 с), /ask (предложить трек в очередь),
 *       /ping и /pong (сверка часов).
 * Код комнаты — 6 символов; знает только тот, кому вы его дали. Кнопка «Слушать вместе» в Discord
 * ведёт на страницу-приглашение (community/join), которая открывает remusic://join/КОД.
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
  const JOIN_PAGE = 'https://ink-fun.github.io/yandex-remusic/join/';
  const ROOT = 'remusic/v1';
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  // ---------- Минимальный MQTT 3.1.1 поверх WebSocket (QoS 0) ----------

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const str = (s) => {
    const b = enc.encode(s);
    return [b.length >> 8, b.length & 255, ...b];
  };
  const varLen = (n) => {
    const out = [];
    do {
      let d = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) d |= 128;
      out.push(d);
    } while (n > 0);
    return out;
  };
  const packet = (type, body) => new Uint8Array([type, ...varLen(body.length), ...body]);

  function mqtt(url, clientId, onMessage, onState) {
    let ws;
    let ping = 0;
    let buf = new Uint8Array(0);
    let pid = 1;
    const subs = new Set();
    let ready = false;
    const send = (p) => {
      if (ws && ws.readyState === 1) ws.send(p);
    };
    const api = {
      publish(topic, payload, retain = false) {
        const body = [...str(topic), ...enc.encode(typeof payload === 'string' ? payload : JSON.stringify(payload))];
        send(packet(0x30 | (retain ? 1 : 0), body));
      },
      subscribe(topic) {
        subs.add(topic);
        if (!ready) return;
        pid = (pid % 65535) + 1;
        send(packet(0x82, [pid >> 8, pid & 255, ...str(topic), 0]));
      },
      close() {
        clearInterval(ping);
        try {
          send(new Uint8Array([0xe0, 0]));
          ws.close();
        } catch {
          /* ignore */
        }
      },
      get ready() {
        return ready;
      },
    };
    function parse() {
      for (;;) {
        if (buf.length < 2) return;
        let mul = 1;
        let len = 0;
        let i = 1;
        let byte;
        do {
          if (i >= buf.length) return;
          byte = buf[i++];
          len += (byte & 127) * mul;
          mul *= 128;
        } while (byte & 128);
        if (buf.length < i + len) return;
        const type = buf[0];
        const body = buf.subarray(i, i + len);
        buf = buf.slice(i + len);
        if ((type & 0xf0) === 0x20) {
          ready = true;
          onState('open');
          for (const t of subs) {
            pid = (pid % 65535) + 1;
            send(packet(0x82, [pid >> 8, pid & 255, ...str(t), 0]));
          }
        } else if ((type & 0xf0) === 0x30) {
          const tl = (body[0] << 8) | body[1];
          const topic = dec.decode(body.subarray(2, 2 + tl));
          const qos = (type >> 1) & 3;
          const payload = dec.decode(body.subarray(2 + tl + (qos ? 2 : 0)));
          onMessage(topic, payload);
        }
      }
    }
    try {
      ws = new WebSocket(url, 'mqtt');
    } catch (e) {
      setTimeout(() => onState('error'), 0);
      return api;
    }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const body = [...str('MQTT'), 4, 0x02, 0, 60, ...str(clientId)];
      send(packet(0x10, body));
      ping = setInterval(() => send(new Uint8Array([0xc0, 0])), 25000);
    };
    ws.onmessage = (e) => {
      const chunk = new Uint8Array(e.data);
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf);
      next.set(chunk, buf.length);
      buf = next;
      parse();
    };
    ws.onerror = () => onState('error');
    ws.onclose = () => {
      clearInterval(ping);
      ready = false;
      onState('closed');
    };
    return api;
  }

  // ---------- Комната ----------

  const me = Math.random().toString(36).slice(2, 10);
  const myName = () => (V.lib && V.lib.account && V.lib.account.name) || 'Слушатель';
  let room = null; // { code, host, client, listeners: Map, offset, lastState, hiTimer, beatTimer, brokerIdx }

  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHA[b % ALPHA.length]).join('');
  const topic = (code, t) => `${ROOT}/${code}/${t}`;
  const inviteUrl = () => (room ? `${JOIN_PAGE}#${room.code}` : '');

  function trackRef(t) {
    if (!t) return null;
    if (t.external) return { ext: t.external, title: t.title, artist: ui.artistsText(t) };
    const al = (t.albums && t.albums[0]) || null;
    return { id: String(t.id), albumId: al ? String(al.id) : '', title: t.title, artist: ui.artistsText(t) };
  }
  const refKey = (r) => (!r ? '' : r.ext ? `ext:${r.ext.source}:${r.ext.id}` : `ym:${r.id}`);

  function hostState() {
    const p = V.player;
    return {
      v: 1,
      host: me,
      hostName: myName(),
      track: trackRef(p.current),
      pos: p.currentTime || 0,
      at: Date.now(),
      paused: !!p.paused || !p.current,
      rate: (p.audio && p.audio.playbackRate) || 1,
    };
  }

  function publishState() {
    if (!room || !room.host || !room.client) return;
    room.client.publish(topic(room.code, 'state'), hostState(), true);
  }

  function connect(code, host) {
    leave(true);
    room = { code, host, client: null, listeners: new Map(), offset: 0, lastState: null, brokerIdx: 0, status: 'connecting', applying: false };
    open();
    bus.emit('together:changed', status());
  }

  function open() {
    if (!room) return;
    const r = room;
    const url = BROKERS[r.brokerIdx % BROKERS.length];
    r.client = mqtt(url, `remusic-${me}-${Math.random().toString(36).slice(2, 6)}`, onMessage, (st) => {
      if (room !== r) return;
      if (st === 'open') {
        r.status = 'open';
        if (r.host) publishState();
        else sayHi();
        bus.emit('together:changed', status());
      } else if (st === 'error' || st === 'closed') {
        if (r.status === 'left') return;
        r.status = 'reconnecting';
        bus.emit('together:changed', status());
        r.brokerIdx += 1;
        setTimeout(() => {
          if (room === r) open();
        }, 2000);
      }
    });
    const c = r.client;
    for (const t of ['state', 'hi', 'ask', 'ping', 'pong']) c.subscribe(topic(r.code, t));
  }

  function sayHi() {
    if (!room || !room.client) return;
    room.client.publish(topic(room.code, 'hi'), { id: me, name: myName(), at: Date.now() });
    room.client.publish(topic(room.code, 'ping'), { id: me, t0: Date.now() });
  }

  function onMessage(t, payload) {
    if (!room) return;
    let d;
    try {
      d = payload ? JSON.parse(payload) : null;
    } catch {
      return;
    }
    const kind = t.split('/').pop();
    if (kind === 'hi' && d && d.id !== me) {
      room.listeners.set(d.id, { name: String(d.name || 'Слушатель').slice(0, 40), at: Date.now() });
      bus.emit('together:changed', status());
      if (room.host) publishState();
    } else if (kind === 'ping' && room.host && d && d.id !== me) {
      room.client.publish(topic(room.code, 'pong'), { id: d.id, t0: d.t0, hostNow: Date.now() });
    } else if (kind === 'pong' && !room.host && d && d.id === me) {
      const t1 = Date.now();
      // Смещение часов ведущего относительно наших: середина пути туда-обратно.
      room.offset = d.hostNow - (d.t0 + t1) / 2;
    } else if (kind === 'ask' && room.host && d && d.track) {
      addAsked(d);
    } else if (kind === 'state' && !room.host) {
      if (!d) {
        ui.toast('Ведущий закрыл комнату');
        leave();
        return;
      }
      room.lastState = d;
      follow(d);
      bus.emit('together:changed', status());
    }
  }

  // ---------- Слушатель: повторяем за ведущим ----------

  async function trackFromRef(r) {
    if (r.ext) return V.replace.asTrack(r.ext);
    const list = await V.call('tracks', [r.albumId ? `${r.id}:${r.albumId}` : r.id]);
    return (list || [])[0] || null;
  }

  async function follow(s) {
    if (!room || room.applying) return;
    const p = V.player;
    const want = refKey(s.track);
    const have = refKey(trackRef(p.current));
    const hostNow = Date.now() + (room.offset || 0);
    const target = s.paused ? s.pos : s.pos + ((hostNow - s.at) / 1000) * (s.rate || 1);
    if (!s.track) return;
    room.applying = true;
    try {
      if (want !== have) {
        const t = await trackFromRef(s.track);
        if (!t || !room) return;
        p.playList([t], 0, { type: 'together', key: `together:${room.code}`, title: `Вместе · ${s.hostName || ''}`.trim() });
        await new Promise((res) => setTimeout(res, 900));
        if (!room) return;
        p.seek(Math.max(0, target + 0.9));
      } else if (Math.abs((p.currentTime || 0) - target) > 1.5) {
        p.seek(Math.max(0, target));
      }
      if (s.paused && !p.paused) p.pause();
      else if (!s.paused && p.paused && p.current) p.resume();
    } catch (e) {
      console.warn('together: follow', e);
    } finally {
      room.applying = false;
    }
  }

  // ---------- Ведущий: очередь от слушателей ----------

  async function addAsked(d) {
    try {
      const t = await trackFromRef(d.track);
      if (!t) return;
      V.player.playNext([t]);
      ui.toast(`${String(d.name || 'Слушатель').slice(0, 30)} предлагает: «${t.title}» — играет следующим`);
    } catch {
      /* ignore */
    }
  }

  function ask(t) {
    if (!room || room.host || !room.client) return;
    room.client.publish(topic(room.code, 'ask'), { id: me, name: myName(), track: trackRef(t) });
    ui.toast('Трек отправлен ведущему');
  }

  // ---------- Жизненный цикл ----------

  function leave(silent) {
    if (!room) return;
    const r = room;
    r.status = 'left';
    if (r.host && r.client) r.client.publish(topic(r.code, 'state'), '', true); // убрать сохранённое состояние
    setTimeout(() => r.client && r.client.close(), 150);
    room = null;
    if (!silent) bus.emit('together:changed', status());
    if (V.discordRpc && V.discordRpc.push) V.discordRpc.push(true);
  }

  function status() {
    if (!room) return { active: false };
    const now = Date.now();
    for (const [id, x] of room.listeners) if (now - x.at > 60000) room.listeners.delete(id);
    return {
      active: true,
      code: room.code,
      host: room.host,
      state: room.status,
      listeners: [...room.listeners.values()].map((x) => x.name),
      hostName: room.lastState ? room.lastState.hostName : '',
    };
  }

  // Ведущий шлёт состояние при каждом событии плеера и раз в 5 с; слушатель — «я здесь» раз в 20 с.
  const pushSoon = ui.debounce(publishState, 150);
  bus.on('player:track', () => room && room.host && pushSoon());
  bus.on('player:state', () => room && room.host && pushSoon());
  bus.on('player:time', () => room && room.host && pushSoon());
  setInterval(() => {
    if (!room) return;
    if (room.host) publishState();
  }, 5000);
  setInterval(() => {
    if (room && !room.host) sayHi();
  }, 20000);
  // Слушатель сам перемотал — вернём к ведущему при следующем состоянии; дрейф поправляем раз в 7 с.
  setInterval(() => {
    if (room && !room.host && room.lastState && !room.lastState.paused) follow(room.lastState);
  }, 7000);

  // ---------- Окно ----------

  function dialog() {
    const st = status();
    const body = h('div', { class: 'tg-body' });
    const paint = () => {
      const s = status();
      if (!s.active) {
        const code = h('input', { class: 'input tg-code-input', type: 'text', maxlength: '8', placeholder: 'КОД', autocapitalize: 'characters', spellcheck: 'false' });
        body.replaceChildren(
          h('p', { class: 'muted' }, 'Создайте комнату — у всех, кто в неё войдёт, будет синхронно играть то же, что у вас. Слушатели могут предлагать треки в очередь. Свой сервер не нужен.'),
          h('div', { class: 'tg-actions' },
            ui.button('Создать комнату', 'users', () => {
              connect(newCode(), true);
              paint();
              if (V.achievements) V.achievements.add('roomsHosted', 1);
            }, 'primary')),
          h('div', { class: 'tg-or' }, 'или войдите по коду'),
          h('div', { class: 'tg-actions' }, code, ui.button('Войти', 'login', () => {
            const c = code.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            if (c.length < 4) {
              ui.toast('Введите код комнаты', 'error');
              return;
            }
            connect(c, false);
            paint();
          })));
        return;
      }
      body.replaceChildren(
        h('div', { class: 'tg-room' },
          h('small', null, s.host ? 'Вы ведущий · код комнаты' : `Вы в комнате ${s.hostName ? `у ${s.hostName}` : ''}`),
          h('div', { class: 'tg-code' }, s.code),
          h('div', { class: 'tg-state muted' }, s.state === 'open' ? (s.host ? `Слушателей: ${s.listeners.length}${s.listeners.length ? ` — ${s.listeners.join(', ')}` : ''}` : 'Синхронизировано с ведущим') : 'Подключаюсь…')),
        h('div', { class: 'tg-actions' },
          s.host ? ui.button('Скопировать приглашение', 'copy', () => {
            window.yrm.copyText(`Залетай слушать музыку вместе в ReMusic: ${inviteUrl()} (код ${s.code})`);
            ui.toast('Приглашение скопировано');
          }, 'primary') : null,
          ui.button('Выйти из комнаты', 'logout', () => {
            leave();
            paint();
          })),
        s.host ? h('p', { class: 'muted tg-note' }, 'Включите «RPC транслятор» в бета-функциях — в вашем статусе Discord появится кнопка «Слушать вместе».') : h('p', { class: 'muted tg-note' }, 'Чтобы предложить трек ведущему: меню трека «⋯» → «Предложить в комнату».'));
    };
    paint();
    const m = ui.modal({ title: 'Слушать вместе', width: 460, body, actions: [] });
    const off = bus.on('together:changed', () => {
      if (!m.box.isConnected) {
        off();
        return;
      }
      paint();
    });
    return st;
  }

  // Ссылки remusic://join/КОД (приглашения и кнопка в Discord).
  const T = window.yrm && window.yrm.together;
  if (T) {
    T.onJoin((code) => {
      if (!code) return;
      connect(code, false);
      dialog();
    });
    setTimeout(() => {
      T.pending().then((code) => {
        if (code) {
          connect(code, false);
          dialog();
        }
      }).catch(() => {});
    }, 3000);
  }

  V.together = { dialog, status, ask, leave, inviteUrl, active: () => !!room, isGuest: () => !!room && !room.host, _connect: connect, _mqtt: mqtt };
})();
