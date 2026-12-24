'use strict';
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { idlePlayer } = require('../src/main/idle-player');
const renderer = (file) => fs.readFileSync(path.join(__dirname, '../src/renderer/js', file), 'utf8');

test('stopped external engine releases; pause never releases; new track cancels release', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let released = 0;
    const idle = idlePlayer(() => released++);
    idle.command('pause');
    mock.timers.tick(60000);
    assert.equal(released, 0);
    idle.command('stop');
    mock.timers.tick(14999);
    assert.equal(released, 0);
    idle.command('load');
    mock.timers.tick(60000);
    assert.equal(released, 0);
    idle.command('stop');
    mock.timers.tick(15000);
    assert.equal(released, 1);
    idle.command('stop');
    idle.command('play');
    mock.timers.tick(60000);
    assert.equal(released, 1);
    idle.command('stop');
    idle.cancel();
    mock.timers.tick(60000);
    assert.equal(released, 1);
  } finally { mock.timers.reset(); }
});

test('native minimize/hide and document visibility combine; restore does not override document hidden', () => {
  let native;
  let changed;
  const events = [];
  const classes = new Set();
  const document = {
    hidden: false,
    body: { classList: { toggle: (name, value) => value ? classes.add(name) : classes.delete(name) } },
    addEventListener: (_, cb) => { changed = cb; },
  };
  const V = { bus: { emit: (name, hidden) => events.push([name, hidden]) } };
  const window = { V, yrm: { onWindowVisibility: (cb) => { native = cb; } } };
  vm.runInNewContext(renderer('perf.js'), { window, document });
  assert.equal(V.perf.hidden, false);
  native(false);
  assert.equal(V.perf.hidden, true);
  assert.equal(classes.has('perf-hidden'), true);
  native(false);
  assert.equal(events.length, 1);
  document.hidden = true;
  changed();
  native(true);
  assert.equal(V.perf.hidden, true);
  document.hidden = false;
  changed();
  assert.equal(V.perf.hidden, false);
  assert.equal(classes.has('perf-hidden'), false);
  assert.deepEqual(events, [['perf:visibility', true], ['perf:visibility', false]]);
});

test('settings parse cache preserves defaults, mutable copies, direct writes and malformed JSON fallback', () => {
  const storage = new Map();
  const localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) };
  const window = {};
  class CustomEvent extends Event { constructor(name, opts) { super(name); this.detail = opts.detail; } }
  vm.runInNewContext(renderer('core.js'), { window, localStorage, EventTarget, CustomEvent, console });
  const s = window.V.settings;
  const a = s.get('fs');
  a.size = 999;
  assert.equal(s.get('fs').size, 40);
  s.set('fs', { size: 55 });
  assert.equal(s.get('fs').size, 55);
  assert.equal(s.get('fs').blur, 70);
  const b = s.get('fs');
  b.size = 999;
  assert.equal(s.get('fs').size, 55);
  s.set('eqGains', [1, 2, 3]);
  const gains = s.get('eqGains');
  gains[0] = 999;
  assert.equal(s.get('eqGains')[0], 1);
  storage.set('yrm.fs', '{"size":60}');
  assert.equal(s.get('fs').size, 60);
  storage.set('yrm.fs', '{broken');
  assert.equal(s.get('fs').size, 40);
  storage.delete('yrm.fs');
  assert.equal(s.get('fs').size, 40);
  s.patch('fs', { dim: 80 });
  assert.equal(s.get('fs').dim, 80);
  assert.equal(s.get('fs').size, 40);
  s.set('volume', 0);
  assert.equal(s.get('volume'), 0);
  s.set('muted', false);
  assert.equal(s.get('muted'), false);
});
