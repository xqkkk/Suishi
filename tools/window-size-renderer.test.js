'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/window-size.js'), 'utf8');

function fixture({ desktop = true, initialState = {} } = {}) {
  const classes = new Set(['content-overflow']);
  const elements = new Map(['windowHeightSlider', 'windowHeightValue', 'windowHeightMode', 'windowWidthSlider', 'windowWidthValue', 'windowWidthMode', 'windowWidthInput'].map(id => [id, {
    value: '', disabled: false, setAttribute(name, value) { this[name] = value; }
  }]));
  const calls = [], frames = [], events = {}, ipcEvents = {};
  let state = { mode: 'auto', height: 740, min: 480, max: 948, widthMode: 'auto', width: 1200, minWidth: 600, maxWidth: 1630, defaultWidth: 1200, ...initialState }, fits = 0;
  const ipcRenderer = {
    sendSync(channel, value) {
      calls.push([channel, value]);
      if (channel === 'set-window-height') state = { ...state, mode: 'manual', height: Math.min(state.max, Math.max(state.min, value)) };
      if (channel === 'set-window-width') state = { ...state, widthMode: 'manual', width: Math.min(state.maxWidth, Math.max(state.minWidth, value)) };
      if (channel === 'reset-window-width') state = { ...state, widthMode: 'auto', width: state.defaultWidth };
      if (channel === 'reset-window-height') state = { ...state, mode: 'auto' };
      return { ...state };
    },
    on(name, callback) { ipcEvents[name] = callback; }
  };
  const window = { requestAnimationFrame: callback => { frames.push(callback); return frames.length; },
    addEventListener(name, callback) { events[name] = callback; } };
  if (desktop) window.require = () => ({ ipcRenderer });
  const document = { getElementById: id => elements.get(id), body: { classList: {
    toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }, remove(name) { classes.delete(name); }
  } } };
  // T 是页面里 shared/i18n.js 提供的全局翻译函数（默认中文）。
  vm.runInNewContext(source, { window, document, scheduleWindowFit: () => fits++, T: require('../shared/i18n.js').t });
  return { window, document, elements, calls, classes, events, ipcEvents,
    fits: () => fits, flushFrames() { const pending = frames.splice(0); pending.forEach(callback => callback()); } };
}

test('高度控件从本机状态动态设置范围，手动状态填充工作区且恢复时重新适配', () => {
  const h = fixture();
  const slider = h.elements.get('windowHeightSlider');
  assert.equal(slider.min, '480'); assert.equal(slider.max, '948');
  assert.equal(h.elements.get('windowHeightValue').textContent, '740px');
  h.window.updateWindowHeight('900');
  assert.equal(h.classes.has('window-height-manual'), true);
  assert.equal(h.classes.has('content-overflow'), false);
  assert.equal(h.window.chronicleWindowSize.height, 900);
  assert.match(h.elements.get('windowHeightMode').textContent, /手动高度/);
  h.window.resetWindowHeight();
  assert.equal(h.classes.has('window-height-manual'), false);
  h.flushFrames();
  assert.equal(h.fits(), 1);
  assert.equal(h.elements.get('windowHeightMode').textContent, '自动适配');
});

test('原生resize事件更新实际高度和新的屏幕范围，非法值不发送IPC', () => {
  const h = fixture();
  h.ipcEvents['window-size-changed']({}, { mode: 'manual', height: 1050, min: 480, max: 1400 });
  assert.equal(h.elements.get('windowHeightSlider').max, '1400');
  assert.equal(h.elements.get('windowHeightValue').textContent, '1050px');
  const count = h.calls.length;
  h.window.updateWindowHeight('not a height');
  assert.equal(h.calls.length, count);
  h.events.resize(); h.events.resize(); h.flushFrames();
  assert.equal(h.calls.filter(call => call[0] === 'get-window-size').length, 2, '同一帧resize只查询一次');
});

test('纯浏览器下禁用原生高度控件，不写localStorage或同步数据', () => {
  const h = fixture({ desktop: false });
  assert.equal(h.elements.get('windowHeightSlider').disabled, true);
  assert.equal(h.elements.get('windowHeightValue').textContent, '桌面版可用');
  h.window.updateWindowHeight(800); h.window.resetWindowHeight();
  assert.deepEqual(h.calls, []);
});

test('日历auto-fit在手动高度模式下不测量内容、不发送反向resize', () => {
  const code = fs.readFileSync(path.join(__dirname, '../scripts/calendar.js'), 'utf8');
  const start = code.indexOf('function fitWindowToContent()');
  const end = code.indexOf('\n}', start) + 2;
  let removed = false;
  const context = vm.createContext({ window: { chronicleWindowSize: { mode: 'manual' } },
    document: { querySelector: () => ({}), body: { classList: { remove: name => { removed = name === 'content-overflow'; } } } },
    measureContentHeight: () => { throw new Error('手动模式不能反向测量'); } });
  vm.runInContext(code.slice(start, end), context);
  context.fitWindowToContent();
  assert.equal(removed, true);
});


test('宽度range和number共用动态范围，同步窗口实际值且独立于高度', () => {
  const h = fixture(), slider = h.elements.get('windowWidthSlider'), input = h.elements.get('windowWidthInput');
  assert.equal(slider.min, '600'); assert.equal(input.max, '1630'); assert.equal(input.value, '1200');
  h.window.updateWindowWidth('1450');
  assert.equal(slider.value, '1450'); assert.equal(input.value, '1450'); assert.equal(h.elements.get('windowWidthValue').textContent, '1450px');
  assert.equal(h.classes.has('window-width-manual'), true); assert.equal(h.classes.has('window-height-manual'), false);
  h.window.updateWindowHeight('900'); h.window.resetWindowWidth();
  assert.equal(input.value, '1200'); assert.equal(h.classes.has('window-width-manual'), false); assert.equal(h.classes.has('window-height-manual'), true);
  h.flushFrames(); assert.equal(h.fits(), 0, '只重置宽度不覆盖手动高度');
});

test('空或非法数值不改宽度，输入超界使用实际夹值，原生resize同步控件', () => {
  const h = fixture(), input = h.elements.get('windowWidthInput');
  const count = h.calls.length;
  for (const value of ['', '  ', 'invalid', '-1', Infinity]) h.window.updateWindowWidth(value);
  assert.equal(h.calls.length, count);
  h.document.activeElement = input; input.value = '2500'; h.window.updateWindowWidth(input.value); assert.equal(input.value, '1630');
  h.document.activeElement = null;
  h.ipcEvents['window-size-changed']({}, { mode: 'auto', height: 740, min: 480, max: 948, widthMode: 'manual', width: 1800, minWidth: 600, maxWidth: 2300 });
  assert.equal(input.value, '1800'); assert.equal(h.elements.get('windowWidthSlider').max, '2300');
});

test('浏览器中宽度两输入禁用，reset无原生写入', () => {
  const h = fixture({ desktop: false });
  assert.equal(h.elements.get('windowWidthSlider').disabled, true); assert.equal(h.elements.get('windowWidthInput').disabled, true);
  h.window.updateWindowWidth(900); h.window.resetWindowWidth(); assert.deepEqual(h.calls, []);
});


test('历史窗口大于安全调整上限时所有宽度读数一致，只在主动调整时夹值', () => {
  const h = fixture({ initialState: { width: 1710, maxWidth: 1629 } });
  const slider = h.elements.get('windowWidthSlider'), input = h.elements.get('windowWidthInput');
  assert.equal(slider.max, '1710'); assert.equal(slider.value, '1710');
  assert.equal(input.max, '1710'); assert.equal(input.value, '1710');
  assert.equal(h.elements.get('windowWidthValue').textContent, '1710px');
  assert.match(slider['aria-valuetext'], /^1710 像素/);
  assert.match(h.elements.get('windowWidthMode').textContent, /调整上限 1629px/);
  assert.equal(h.window.chronicleWindowSize.maxWidth, 1629, '只扩显示范围，不改主进程安全上限');
  assert.equal(h.calls.filter(call => call[0] === 'set-window-width').length, 0, '打开控件不能擅自缩窗');
  h.window.updateWindowWidth('1700');
  assert.equal(slider.max, '1629'); assert.equal(slider.value, '1629'); assert.equal(input.value, '1629');
  assert.equal(h.elements.get('windowWidthValue').textContent, '1629px');
  assert.doesNotMatch(h.elements.get('windowWidthMode').textContent, /部分位于屏外/);
});
