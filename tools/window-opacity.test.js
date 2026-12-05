'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Runtime = require('../shared/desktop-runtime');
const {
  clampWindowOpacity, createWindowOpacityController, registerWindowOpacityIpc
} = require('../shared/window-opacity');

function directory(t) {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-opacity-'));
  t.after(() => fs.rmSync(value, { recursive: true, force: true }));
  return value;
}

function harness(settings = { windowOpacity: 1 }, saveSettings) {
  const changes = [];
  const sent = [];
  const writes = [];
  const timers = new Map();
  let nextTimer = 0;
  let destroyed = false;
  const window = {
    isDestroyed: () => destroyed,
    setOpacity: opacity => changes.push(opacity),
    webContents: { send: (...args) => sent.push(args) }
  };
  const controller = createWindowOpacityController({
    getWindow: () => window, settings,
    saveSettings: saveSettings || (value => writes.push({ ...value })),
    schedule: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
    cancel: id => timers.delete(id)
  });
  return { window, controller, changes, sent, writes, settings,
    setDestroyed(value) { destroyed = value; },
    tick() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(fn => fn()); },
    pending: () => timers.size };
}

test('整体不透明度限定5%–100%，非法输入不会被强制转换成数字', () => {
  for (const [input, expected] of [[-1, 0.05], [0, 0.05], [0.01, 0.05], [0.05, 0.05], [0.42, 0.42], [1, 1], [2, 1]]) {
    assert.equal(clampWindowOpacity(input), expected);
  }
  for (const value of [undefined, null, NaN, Infinity, -Infinity, '0.5', true, {}, []]) {
    assert.equal(clampWindowOpacity(value), null);
    assert.equal(clampWindowOpacity(value, 1), 1);
  }
});

test('Mac旧偏好缺省100%，读回时保留窗口位置和同步设置', t => {
  const folder = directory(t);
  const old = { desktopMode: true, cloudSync: false, openAtLogin: true,
    bounds: { x: 80, y: 60, width: 1400, height: 900 } };
  Runtime.saveMacSettings(folder, old);
  const settings = Runtime.readMacSettings(folder);
  assert.deepEqual(settings, { ...old, windowOpacity: 1 });
  const h = harness(settings, value => Runtime.saveMacSettings(folder, value));
  h.controller.set(0.3);
  h.controller.flush();
  assert.deepEqual(Runtime.readMacSettings(folder), { ...old, windowOpacity: 0.3 });
  const reopened = harness(Runtime.readMacSettings(folder));
  reopened.controller.applySaved();
  assert.deepEqual(reopened.changes, [0.3]);
  assert.deepEqual(reopened.writes, [], '启动恢复不能改写已有偏好');
});

test('Windows独立偏好持久化并恢复，不改共享日历数据', t => {
  const folder = directory(t);
  const dataPath = path.join(folder, 'calendar_storage.json');
  fs.writeFileSync(dataPath, '{"calendarTables":"unchanged"}');
  assert.deepEqual(Runtime.readWindowSettings(folder), { windowOpacity: 1, openAtLogin: true, cloudSync: true, desktopMode: true });
  const h = harness(Runtime.readWindowSettings(folder), value => Runtime.saveWindowSettings(folder, value));
  h.controller.set(0.15);
  h.tick();
  assert.deepEqual(Runtime.readWindowSettings(folder), { windowOpacity: 0.15, openAtLogin: true, cloudSync: true, desktopMode: true });
  assert.equal(fs.readFileSync(dataPath, 'utf8'), '{"calendarTables":"unchanged"}');
  assert.deepEqual(fs.readdirSync(folder).sort(), ['calendar_storage.json', 'window-settings.json']);
  const reopened = harness(Runtime.readWindowSettings(folder));
  reopened.controller.applySaved();
  assert.deepEqual(reopened.changes, [0.15]);
});

test('本机偏好中的越界值被钳制，非法值恢复100%', t => {
  const folder = directory(t);
  for (const [value, expected] of [[0, 0.05], [-2, 0.05], [5, 1], ['0.2', 1], [null, 1]]) {
    Runtime.saveMacSettings(folder, { windowOpacity: value });
    Runtime.saveWindowSettings(folder, { windowOpacity: value });
    assert.equal(Runtime.readMacSettings(folder).windowOpacity, expected);
    assert.equal(Runtime.readWindowSettings(folder).windowOpacity, expected);
  }
});

test('连续拖动实时调用native opacity、仅持久化最后值，退出flush不丢值', () => {
  const h = harness();
  for (const value of [0.8, 0.6, 0.2]) h.controller.set(value);
  assert.deepEqual(h.changes, [0.8, 0.6, 0.2]);
  assert.equal(h.pending(), 1);
  assert.deepEqual(h.writes, []);
  h.tick();
  assert.deepEqual(h.writes, [{ windowOpacity: 0.2 }]);
  h.controller.set(0.5);
  h.controller.flush();
  assert.equal(h.pending(), 0);
  assert.deepEqual(h.writes, [{ windowOpacity: 0.2 }, { windowOpacity: 0.5 }]);
  assert.deepEqual(h.sent.at(-1), ['window-opacity-changed', 0.5]);
  h.controller.set('0.1');
  assert.equal(h.changes.length, 4, '非法输入不能改变native opacity');
});

test('读写IPC仅接受当前主窗口sender，拒绝其它窗口与已销毁窗口', () => {
  const h = harness({ windowOpacity: 0.6 });
  const handlers = new Map();
  registerWindowOpacityIpc({ on: (name, handler) => handlers.set(name, handler) }, () => h.window, h.controller);
  function invoke(name, sender, value) {
    const event = { sender };
    handlers.get(name)(event, value);
    return event.returnValue;
  }
  assert.equal(invoke('get-window-opacity', {}), null);
  assert.equal(invoke('set-window-opacity', {}, 0.1), null);
  assert.deepEqual(h.changes, []);
  assert.equal(invoke('get-window-opacity', h.window.webContents), 0.6);
  assert.equal(invoke('set-window-opacity', h.window.webContents, 0), 0.05);
  assert.equal(invoke('set-window-opacity', h.window.webContents, NaN), 0.05);
  assert.deepEqual(h.changes, [0.05]);
  h.setDestroyed(true);
  assert.equal(invoke('get-window-opacity', h.window.webContents), null);
  assert.equal(invoke('set-window-opacity', h.window.webContents, 1), null);
  assert.deepEqual(h.changes, [0.05]);
});

test('原生恢复入口把近乎透明的窗口恢复100%、立即保存并显示', () => {
  const h = harness({ windowOpacity: 0.05 });
  let shown = false;
  let focused = false;
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = source.indexOf('function restoreFullWindowOpacity()');
  const end = source.indexOf('\n}', start) + 2;
  assert.ok(start >= 0 && end > start);
  const context = { mainWindow: h.window, windowOpacity: h.controller,
    showCalendarForEditing: () => { shown = true; }, isMac: true,
    app: { focus: () => { focused = true; } } };
  vm.runInNewContext(source.slice(start, end) + '\nrestoreFullWindowOpacity();', context);
  assert.deepEqual(h.changes, [1]);
  assert.deepEqual(h.writes, [{ windowOpacity: 1 }]);
  assert.equal(shown, true);
  assert.equal(focused, true);
});
