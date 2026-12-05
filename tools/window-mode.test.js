'use strict';
// 窗口模式（桌面模式 / 普通窗口）：主进程的切换逻辑（shared/window-mode.js）和界面上的那一半（scripts/window-mode.js）。
// 只用替身和内存里的设置，不打开窗口、不写任何文件。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { MODES, createWindowModeController, registerWindowModeIpc } = require('../shared/window-mode');

function controller({ settings = {}, save = () => {}, apply = () => {}, platform = 'darwin' } = {}) {
  const calls = [], errors = [];
  const mode = createWindowModeController({
    settings, platform,
    saveSettings: value => { calls.push(['save', value.desktopMode]); save(value); },
    apply: desktop => { calls.push(['apply', desktop]); apply(desktop); },
    onChanged: state => calls.push(['changed', state.mode]),
    onError: error => errors.push(error.message)
  });
  return { mode, settings, calls, errors };
}

test('没有这项设置时是桌面模式；模式只有两种', () => {
  assert.deepEqual(MODES, ['desktop', 'app']);
  for (const settings of [{}, { desktopMode: true }, { desktopMode: undefined }, { desktopMode: null }]) {
    const f = controller({ settings });
    assert.equal(f.mode.isDesktop(), true);
    assert.deepEqual(f.mode.state(), { mode: 'desktop', platform: 'darwin' });
  }
  const app = controller({ settings: { desktopMode: false }, platform: 'win32' });
  assert.equal(app.mode.isDesktop(), false);
  assert.deepEqual(app.mode.state(), { mode: 'app', platform: 'win32' });
});

test('切换时先保存再让窗口生效，然后通知；重复选同一种或给了别的值什么都不做', () => {
  const f = controller();
  assert.deepEqual(f.mode.set('app'), { mode: 'app', platform: 'darwin' });
  assert.equal(f.settings.desktopMode, false);
  assert.deepEqual(f.calls, [['save', false], ['apply', false], ['changed', 'app']]);
  f.calls.length = 0;
  assert.deepEqual(f.mode.set('app'), { mode: 'app', platform: 'darwin' });
  for (const value of ['window', '', undefined, null, true, false, 1, {}]) assert.deepEqual(f.mode.set(value), { mode: 'app', platform: 'darwin' });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.mode.set('desktop'), { mode: 'desktop', platform: 'darwin' });
  assert.equal(f.settings.desktopMode, true);
  assert.deepEqual(f.calls, [['save', true], ['apply', true], ['changed', 'desktop']]);
  assert.deepEqual(f.errors, []);
});

test('设置没存上：模式和窗口都保持原样，并把实际的模式通知出去', () => {
  for (const initial of [{}, { desktopMode: true }]) {
    const f = controller({ settings: { ...initial }, save: () => { throw new Error('模拟磁盘写入失败'); } });
    assert.deepEqual(f.mode.set('app'), { mode: 'desktop', platform: 'darwin' });
    assert.deepEqual(f.settings, initial, '设置对象恢复成原来的样子（原来没有这一项就还是没有）');
    assert.deepEqual(f.calls, [['save', false], ['changed', 'desktop']], '没有去动窗口');
    assert.deepEqual(f.errors, ['模拟磁盘写入失败']);
  }
  const back = controller({ settings: { desktopMode: false }, save: () => { throw new Error('模拟磁盘写入失败'); } });
  assert.deepEqual(back.mode.set('desktop'), { mode: 'app', platform: 'darwin' });
  assert.equal(back.settings.desktopMode, false);
});

test('窗口没能切过去：设置改回去并重新保存，窗口按原来的模式再摆一次', () => {
  let failing = true;
  const f = controller({ settings: { desktopMode: true }, apply: desktop => { if (failing && desktop === false) throw new Error('模拟原生调用失败'); } });
  assert.deepEqual(f.mode.set('app'), { mode: 'desktop', platform: 'darwin' });
  assert.equal(f.settings.desktopMode, true);
  assert.deepEqual(f.calls, [['save', false], ['apply', false], ['save', true], ['apply', true], ['changed', 'desktop']]);
  assert.deepEqual(f.errors, ['模拟原生调用失败']);
  // 故障排除后可以照常切换。
  failing = false; f.calls.length = 0;
  assert.deepEqual(f.mode.set('app'), { mode: 'app', platform: 'darwin' });
  assert.deepEqual(f.calls, [['save', false], ['apply', false], ['changed', 'app']]);
});

test('只有主窗口自己的页面能读取和切换窗口模式', () => {
  const f = controller();
  const ipcMain = new EventEmitter(), webContents = {}, window = { isDestroyed: () => false, webContents };
  let current = window;
  registerWindowModeIpc(ipcMain, () => current, f.mode);
  const send = (channel, sender, ...args) => { const event = { sender }; ipcMain.emit(channel, event, ...args); return event.returnValue; };
  assert.deepEqual(send('get-window-mode', webContents), { mode: 'desktop', platform: 'darwin' });
  assert.equal(send('get-window-mode', {}), null);
  assert.equal(send('set-window-mode', {}, 'app'), null);
  assert.equal(f.mode.isDesktop(), true, '别的页面发来的切换不生效');
  assert.deepEqual(send('set-window-mode', webContents, 'app'), { mode: 'app', platform: 'darwin' });
  current = { isDestroyed: () => true, webContents };
  assert.equal(send('set-window-mode', webContents, 'desktop'), null);
  current = null;
  assert.equal(send('get-window-mode', webContents), null);
  assert.equal(f.mode.isDesktop(), false);
});

// ---------- 界面上的那一半 ----------
const rendererSource = fs.readFileSync(path.join(__dirname, '../scripts/window-mode.js'), 'utf8');
function renderer({ desktopApp = true, initial = { mode: 'desktop', platform: 'darwin' }, reply } = {}) {
  const classes = new Set(), calls = [], ipcEvents = {};
  const elements = new Map(['windowModeSelect', 'windowModeHint', 'windowControls', 'menuHideWindowLabel'].map(id => [id, { value: '', disabled: false, hidden: true, textContent: '' }]));
  let state = initial;
  const ipcRenderer = {
    sendSync(channel, value) {
      calls.push([channel, value]);
      if (channel === 'set-window-mode') state = reply ? reply(value, state) : { ...state, mode: value };
      return state;
    },
    on(name, callback) { ipcEvents[name] = callback; }
  };
  const window = {};
  if (desktopApp) window.require = () => ({ ipcRenderer });
  const document = { getElementById: id => elements.get(id), body: { classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); } } } };
  vm.runInNewContext(rendererSource, { window, document, T: require('../shared/i18n.js').t });
  return { window, elements, classes, calls, ipcEvents, get: id => elements.get(id) };
}

test('界面：桌面模式下没有顶栏窗口按钮，说明文字按 Mac 写', () => {
  const r = renderer();
  assert.deepEqual(r.calls, [['get-window-mode', undefined]]);
  assert.equal(r.get('windowModeSelect').value, 'desktop');
  assert.equal(r.get('windowControls').hidden, true);
  assert.equal(r.classes.has('window-mode-app'), false);
  assert.equal(r.get('menuHideWindowLabel').textContent, '隐藏岁时');
  assert.match(r.get('windowModeHint').textContent, /程序坞/);
  assert.doesNotMatch(r.get('windowModeHint').textContent, /任务栏/);
});

test('界面：选了普通窗口后出现“最小化”“关闭窗口”，菜单里的“隐藏岁时”改叫“最小化”；托盘里切换时跟着变', () => {
  const r = renderer();
  r.window.updateWindowMode('app');
  assert.deepEqual(r.calls.at(-1), ['set-window-mode', 'app']);
  assert.equal(r.get('windowModeSelect').value, 'app');
  assert.equal(r.get('windowControls').hidden, false);
  assert.equal(r.classes.has('window-mode-app'), true);
  assert.equal(r.get('menuHideWindowLabel').textContent, '最小化');
  // 托盘菜单里切回桌面模式：主进程发来通知。
  r.ipcEvents['window-mode-changed']({}, { mode: 'desktop', platform: 'darwin' });
  assert.equal(r.get('windowModeSelect').value, 'desktop');
  assert.equal(r.get('windowControls').hidden, true);
  assert.equal(r.classes.has('window-mode-app'), false);
  assert.equal(r.get('menuHideWindowLabel').textContent, '隐藏岁时');
  // 页面只会发出两种值。
  r.window.updateWindowMode('别的');
  assert.deepEqual(r.calls.at(-1), ['set-window-mode', 'desktop']);
});

test('界面：主进程没能切换时，选项回到实际的模式', () => {
  const r = renderer({ reply: (_value, state) => state });
  r.get('windowModeSelect').value = 'app';
  r.window.updateWindowMode('app');
  assert.equal(r.get('windowModeSelect').value, 'desktop');
  assert.equal(r.get('windowControls').hidden, true);
});

test('界面：Windows 上的说明讲任务栏和托盘，不提程序坞', () => {
  const r = renderer({ initial: { mode: 'app', platform: 'win32' } });
  assert.equal(r.get('windowModeSelect').value, 'app');
  assert.equal(r.get('windowControls').hidden, false);
  assert.match(r.get('windowModeHint').textContent, /任务栏/);
  assert.match(r.get('windowModeHint').textContent, /托盘/);
  assert.doesNotMatch(r.get('windowModeHint').textContent, /程序坞|贴在桌面/);
});

test('界面：主进程没给出状态（旧的测试桩、浏览器预览）时按桌面模式显示，不报错', () => {
  for (const initial of [null, '', undefined]) {
    const r = renderer({ initial });
    assert.equal(r.get('windowModeSelect').value, 'desktop');
    assert.equal(r.get('windowControls').hidden, true);
  }
  const browser = renderer({ desktopApp: false });
  assert.equal(browser.get('windowModeSelect').disabled, true);
  assert.equal(browser.get('windowModeHint').textContent, '桌面版可用');
  assert.equal(typeof browser.window.updateWindowMode, 'function');
  browser.window.updateWindowMode('app');
  assert.deepEqual(browser.calls, []);
  assert.equal(browser.get('windowControls').hidden, true);
});

test('页面里有窗口模式的选项和顶栏按钮，两种说明文字和菜单文字都有英文', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(html, /<select id="windowModeSelect"[^>]*onchange="updateWindowMode\(this\.value\)"><option value="desktop">桌面模式<\/option><option value="app">普通窗口<\/option><\/select>/);
  assert.match(html, /<div class="window-controls" id="windowControls" hidden>.*onclick="minimizeWindow\(\)".*onclick="closeWindow\(\)"/);
  assert.match(html, /<span id="menuHideWindowLabel">隐藏岁时<\/span>/);
  assert.ok(html.indexOf('scripts/window-mode.js') > html.indexOf('scripts/window-size.js'));
  const I18n = require('../shared/i18n.js');
  require('../shared/i18n-en.js');
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const texts = [...rendererSource.matchAll(/T\('([^']+)'\)/g), ...main.matchAll(/T\('((?:窗口模式|桌面模式|普通窗口)[^']*)'\)/g)].map(match => match[1]);
  assert.ok(texts.length >= 9, '找到的文字太少：' + texts.length);
  I18n.setLanguage('en');
  try { for (const text of ['窗口模式', '桌面模式', '普通窗口', '关闭窗口', ...texts]) assert.equal(I18n.has(text), true, '缺英文：' + text); }
  finally { I18n.setLanguage('zh'); }
});
