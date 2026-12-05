'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Runtime = require('../shared/desktop-runtime');
const { createWindowLayoutController } = require('../shared/window-geometry');
const { readWindowHeightPreference, readWindowWidthPreference, heightLimits, widthLimits, clampWindowHeight, clampWindowWidth, createWindowSizeController, registerWindowSizeIpc } = require('../shared/window-size');

function fixture(settings = { windowOpacity: 0.7 }) {
  let bounds = { x: 80, y: 69, width: 1200, height: 740 };
  let area = { x: 0, y: 34, width: 1710, height: 983 };
  const writes = [], changes = [], messages = [], timers = new Map();
  let nextTimer = 0;
  const window = { isDestroyed: () => false, getBounds: () => ({ ...bounds }),
    setBounds(value) { bounds = { ...value }; changes.push({ ...value }); },
    webContents: { send(...args) { messages.push(args); } } };
  const controller = createWindowSizeController({ getWindow: () => window, getWorkArea: () => area, settings,
    saveSettings: value => writes.push({ ...value }),
    schedule: callback => { const id = ++nextTimer; timers.set(id, callback); return id; }, cancel: id => timers.delete(id) });
  return { controller, window, settings, writes, changes, messages,
    setBounds(value) { bounds = { ...bounds, ...value }; }, setArea(value) { area = value; },
    tick() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback()); } };
}

test('高度范围随工作区与当前位置变化，正常位置不会把底部推到屏外', () => {
  const area = { x: 0, y: 34, width: 1710, height: 983 };
  assert.deepEqual(heightLimits(area, { y: 69 }), { min: 480, max: 948 });
  assert.deepEqual(heightLimits(area, { y: -30 }), { min: 480, max: 983 });
  assert.deepEqual(heightLimits(area, { y: 950 }), { min: 480, max: 983 });
  assert.deepEqual(heightLimits({ ...area, height: 360 }, { y: 34 }), { min: 360, max: 360 });
  assert.deepEqual(heightLimits({ ...area, height: 1800 }, { y: 34 }), { min: 480, max: 1800 });
  assert.equal(clampWindowHeight(250, { min: 480, max: 948 }), 480);
  assert.equal(clampWindowHeight(9999, { min: 480, max: 948 }), 948);
  for (const value of ['800', null, NaN, Infinity]) assert.equal(clampWindowHeight(value, { min: 480, max: 948 }), null);
});

test('默认自动，滑块改变高度即转手动，只改height且合并保存本机偏好', () => {
  const h = fixture();
  assert.equal(h.controller.isAutomatic(), true);
  h.controller.setHeight(800); h.controller.setHeight(900);
  assert.equal(h.controller.isAutomatic(), false);
  assert.deepEqual(h.window.getBounds(), { x: 80, y: 69, width: 1200, height: 900 });
  assert.deepEqual(h.writes, []);
  h.tick();
  assert.deepEqual(h.writes, [{ windowOpacity: 0.7, windowHeightMode: 'manual', windowHeight: 900 }]);
  h.controller.setHeight('invalid');
  assert.equal(h.changes.length, 2);
});

test('原生边缘resize在开始即关闭自动，释放保留最终高度而程序resize不切模式', () => {
  const h = fixture();
  h.setBounds({ height: 780 }); h.controller.onResize();
  assert.equal(h.controller.isAutomatic(), true);
  h.controller.beginNativeResize({ height: 860 });
  assert.equal(h.controller.isAutomatic(), false);
  assert.equal(h.changes.length, 0, '拖动中不能由控制器抢先重设尺寸');
  h.setBounds({ height: 910 }); h.controller.onResize(); h.controller.endNativeResize(); h.tick();
  assert.equal(h.settings.windowHeight, 910);
  assert.equal(h.window.getBounds().height, 910);
  assert.equal(h.changes.length, 0);
});

test('手动resize超过上限后只校正高度，保留用户原生调整后的x/y/width', () => {
  const h = fixture();
  h.controller.beginNativeResize({ height: 1200 });
  h.setBounds({ x: 110, y: 80, width: 1180, height: 1200 });
  h.controller.onResize(); h.controller.endNativeResize();
  assert.deepEqual(h.window.getBounds(), { x: 110, y: 80, width: 1180, height: 937 });
});

test('手动模式取消尚未执行的auto-fit，恢复自动后再次按内容适配', () => {
  const h = fixture();
  const callbacks = new Map(); let next = 0;
  const layout = createWindowLayoutController({ getBounds: () => h.window.getBounds(), setBounds: value => h.window.setBounds(value),
    getWorkAreas: () => [{ x: 0, y: 34, width: 1710, height: 983 }], getPreferredArea: () => ({ x: 0, y: 34, width: 1710, height: 983 }),
    canAutoFit: () => h.controller.isAutomatic(),
    schedule: callback => { const id = ++next; callbacks.set(id, callback); return id; }, cancel: id => callbacks.delete(id) });
  layout.beginInteraction(); layout.requestFit(650);
  h.controller.setHeight(910);
  const pending = [...callbacks.values()]; callbacks.clear(); pending.forEach(callback => callback());
  layout.requestFit(600);
  assert.equal(h.window.getBounds().height, 910);
  h.controller.resetAutomatic(); layout.requestFit(700);
  assert.equal(h.window.getBounds().height, 700);
  assert.equal(h.settings.windowHeight, undefined);
  assert.equal(h.settings.windowHeightMode, 'auto');
});

test('重启与显示器变化恢复手动高度，不改变位置，也不覆盖透明度', () => {
  const h = fixture({ windowOpacity: 0.4, windowHeightMode: 'manual', windowHeight: 920 });
  h.controller.applySaved();
  assert.deepEqual(h.window.getBounds(), { x: 80, y: 69, width: 1200, height: 920 });
  h.setArea({ x: 0, y: 34, width: 1200, height: 720 }); h.controller.workAreaChanged();
  assert.equal(h.window.getBounds().height, 685);
  assert.equal(h.settings.windowHeight, 920, '小屏临时限制不能擦除用户偏好的大屏高度');
  assert.equal(h.settings.windowOpacity, 0.4);
});

test('Mac/Windows本机偏好读写保留高度与原字段，恢复自动不写同步文档', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-window-size-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calendarPath = path.join(dir, 'calendar_storage.json'); fs.writeFileSync(calendarPath, '{"synthetic":"unchanged"}');
  for (const [save, read] of [[Runtime.saveMacSettings, Runtime.readMacSettings], [Runtime.saveWindowSettings, Runtime.readWindowSettings]]) {
    save(dir, { windowOpacity: 0.6, windowHeightMode: 'manual', windowHeight: 880, cloudSync: false });
    const value = read(dir);
    assert.deepEqual(readWindowHeightPreference(value), { mode: 'manual', height: 880 });
    assert.equal(value.windowOpacity, 0.6);
    save(dir, { ...value, windowHeightMode: 'auto' });
    assert.equal(readWindowHeightPreference(read(dir)).mode, 'auto');
  }
  assert.equal(fs.readFileSync(calendarPath, 'utf8'), '{"synthetic":"unchanged"}');
});

test('高度IPC只接受主窗口sender，非法数值不触发尺寸或偏好变化', () => {
  const h = fixture(), handlers = new Map();
  registerWindowSizeIpc({ on: (name, handler) => handlers.set(name, handler) }, () => h.window, h.controller);
  function ipc(name, sender, value) { const event = { sender }; handlers.get(name)(event, value); return event.returnValue; }
  assert.equal(ipc('set-window-height', {}, 800), null);
  assert.equal(ipc('get-window-size', {}), null);
  assert.equal(ipc('reset-window-height', {}), null);
  assert.equal(ipc('set-window-height', h.window.webContents, NaN).mode, 'auto');
  assert.equal(h.changes.length, 0);
  assert.equal(ipc('set-window-height', h.window.webContents, 850).mode, 'manual');
  assert.equal(ipc('get-window-size', h.window.webContents).height, 850);
  assert.equal(ipc('reset-window-height', h.window.webContents).mode, 'auto');
});


test('宽度范围按当前显示器和剩余右侧空间裁剪，非法值不改变窗口', () => {
  const area = { x: 0, y: 34, width: 1710, height: 983 };
  assert.deepEqual(widthLimits(area, { x: 80 }), { min: 600, max: 1630 });
  assert.deepEqual(widthLimits({ ...area, x: -1920, width: 1920 }, { x: -1800 }), { min: 600, max: 1800 });
  assert.deepEqual(widthLimits({ ...area, width: 500 }, { x: 0 }), { min: 500, max: 500 });
  assert.equal(clampWindowWidth(819.7, { min: 600, max: 1630 }), 820);
  for (const value of ['800', null, NaN, Infinity]) assert.equal(clampWindowWidth(value, { min: 600, max: 1630 }), null);
  assert.equal(readWindowWidthPreference({ windowWidthMode: 'manual', windowWidth: NaN }).mode, 'auto');
});

test('宽度slider只改width，保存且保留高度模式/位置/透明度', () => {
  const h = fixture({ windowOpacity: 0.6, windowHeightMode: 'manual', windowHeight: 740 });
  h.controller.setWidth(9999);
  assert.deepEqual(h.window.getBounds(), { x: 80, y: 69, width: 1630, height: 740 });
  assert.equal(h.controller.state().widthMode, 'manual');
  assert.equal(h.controller.state().mode, 'manual');
  h.tick();
  assert.deepEqual(h.writes.at(-1), { windowOpacity: 0.6, windowHeightMode: 'manual', windowHeight: 740, windowWidthMode: 'manual', windowWidth: 1630 });
  h.controller.setWidth(NaN); assert.equal(h.changes.length, 1);
});

test('只横向原生拖动保存宽度而高度仍自动，程序适配不写成手动宽度', () => {
  const h = fixture();
  h.setBounds({ width: 1000 }); h.controller.onResize(); assert.equal(h.controller.state().widthMode, 'auto');
  h.controller.beginNativeResize({ ...h.window.getBounds(), width: 1050 });
  assert.equal(h.controller.isAutomatic(), true);
  assert.equal(h.controller.state().widthMode, 'manual');
  h.setBounds({ width: 1120 }); h.controller.onResize(); h.controller.endNativeResize(); h.tick();
  assert.equal(h.settings.windowWidth, 1120); assert.equal(h.settings.windowHeightMode, undefined);
  assert.equal(h.changes.length, 0, '边缘拖动时不抢夺原生窗口尺寸');
});

test('原生拖角同时保存两轴，超屏只缩尺寸且保留原生左上角', () => {
  const h = fixture();
  h.controller.beginNativeResize({ x: 100, y: 80, width: 1800, height: 1200 });
  h.setBounds({ x: 100, y: 80, width: 1800, height: 1200 }); h.controller.onResize(); h.controller.endNativeResize();
  assert.deepEqual(h.window.getBounds(), { x: 100, y: 80, width: 1610, height: 937 });
  assert.equal(h.settings.windowWidth, 1610); assert.equal(h.settings.windowHeight, 937);
});

test('宽度恢复默认与高度恢复自动相互独立', () => {
  const h = fixture(); h.controller.setHeight(900); h.controller.setWidth(1500);
  h.controller.resetWidth();
  assert.deepEqual(h.window.getBounds(), { x: 80, y: 69, width: 1200, height: 900 });
  assert.equal(h.controller.isAutomatic(), false); assert.equal(h.settings.windowWidth, undefined);
  h.controller.setWidth(1400); h.controller.resetAutomatic();
  assert.equal(h.window.getBounds().width, 1400); assert.equal(h.settings.windowWidth, 1400); assert.equal(h.controller.isAutomatic(), true);
});

test('重启恢复宽度，屏幕暂时变小只夹实际尺寸而保留大屏偏好', () => {
  const h = fixture({ windowWidthMode: 'manual', windowWidth: 1550, windowHeightMode: 'manual', windowHeight: 900 });
  h.controller.applySaved(); assert.equal(h.window.getBounds().width, 1550);
  h.setArea({ x: 0, y: 34, width: 1200, height: 983 }); h.controller.workAreaChanged();
  assert.equal(h.window.getBounds().width, 1120); assert.equal(h.settings.windowWidth, 1550);
  h.setArea({ x: 0, y: 34, width: 1710, height: 983 }); h.controller.workAreaChanged();
  assert.equal(h.window.getBounds().width, 1550); assert.equal(h.window.getBounds().height, 900);
});

test('Mac和Windows宽度偏好持久化仅写本机settings，独立重置不丢高度', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-window-width-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [save, read] of [[Runtime.saveMacSettings, Runtime.readMacSettings], [Runtime.saveWindowSettings, Runtime.readWindowSettings]]) {
    save(dir, { windowOpacity: 0.7, windowHeightMode: 'manual', windowHeight: 800, windowWidthMode: 'manual', windowWidth: 1450 });
    const saved = read(dir); assert.deepEqual(readWindowWidthPreference(saved), { mode: 'manual', width: 1450 });
    assert.deepEqual(readWindowHeightPreference(saved), { mode: 'manual', height: 800 });
    save(dir, { ...saved, windowWidthMode: 'auto' });
    assert.equal(readWindowWidthPreference(read(dir)).mode, 'auto'); assert.equal(read(dir).windowHeight, 800);
  }
  assert.equal(fs.existsSync(path.join(dir, 'calendar_storage.json')), false);
});

test('宽度IPC仅主窗口可写，resetWidth不切高度auto', () => {
  const h = fixture(), handlers = new Map();
  registerWindowSizeIpc({ on: (name, handler) => handlers.set(name, handler) }, () => h.window, h.controller);
  const send = (name, sender, width) => { const event = { sender }; handlers.get(name)(event, width); return event.returnValue; };
  assert.equal(send('set-window-width', {}, 900), null); assert.equal(send('reset-window-width', {}), null);
  h.controller.setHeight(900); assert.equal(send('set-window-width', h.window.webContents, 1100).width, 1100);
  assert.equal(send('set-window-width', h.window.webContents, '1200').width, 1100);
  const restored = send('reset-window-width', h.window.webContents); assert.equal(restored.width, 1200); assert.equal(restored.mode, 'manual');
});
