'use strict';
// 用替身运行真正的 main.js 的 Mac 分支，检查两种窗口模式（桌面模式 / 普通窗口）下窗口、程序坞和菜单的行为。
// 不打开应用、不载入原生模块、不联网、不登记开机启动；数据都在临时目录里。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const Runtime = require('../shared/desktop-runtime');
const root = path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function harness(t, { settings = null, testMode = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suishi-mac-main-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const settingsFile = path.join(dataDir, 'mac-settings.json');
  if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const events = [], windows = [], trays = [], registered = {}, requests = [];
  // main.js 自己的定时器和时钟由测试掌握，用来走“图标刚出现在程序坞就马上收回”的那段等待。
  let now = 1_800_000_000_000, timerSeq = 0;
  const timers = new Map();
  class FakeDate extends Date { static now() { return now; } }
  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: true, getPath: name => path.join(dir, name), setPath: () => {}, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getVersion: () => '0.0.0-test', getAppPath: () => root, getLocale: () => 'zh-CN',
    setLoginItemSettings: value => events.push(['login-item', value]), quit: () => events.push(['quit']),
    focus: () => events.push(['app-focus']),
    setActivationPolicy: policy => events.push(['activation-policy', policy]),
    dock: { show: () => { events.push(['dock-show']); return Promise.resolve(); } }
  });
  const ipcMain = new EventEmitter();
  ipcMain.handlers = new Map();
  ipcMain.handle = (name, action) => ipcMain.handlers.set(name, action);
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options; this.destroyed = false; this.visible = false; this.minimized = false;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.webContents = new EventEmitter();
      Object.assign(this.webContents, { send: (...value) => events.push(['web-send', ...value]), isDestroyed: () => false,
        setWindowOpenHandler() {}, getZoomFactor: () => 1, executeJavaScript: () => Promise.resolve(), toggleDevTools() {} });
      windows.push(this);
    }
    getBounds() { return { ...this.bounds }; } getContentBounds() { return this.getBounds(); }
    setBounds(value) { this.bounds = { ...this.bounds, ...value }; } setPosition(x, y) { this.setBounds({ x, y }); }
    setOpacity(value) { this.opacity = value; } isDestroyed() { return this.destroyed; }
    isMinimized() { return this.minimized; } isMaximized() { return false; } isFullScreen() { return false; } isVisible() { return this.visible; }
    getNativeWindowHandle() { return Buffer.alloc(8); }
    setAlwaysOnTop(value) { events.push(['always-on-top', value]); } setFocusable(value) { events.push(['focusable', value]); }
    show() { this.visible = true; events.push(['show']); } showInactive() { this.visible = true; events.push(['show-inactive']); }
    hide() { this.visible = false; events.push(['hide']); } focus() { events.push(['focus']); }
    minimize() { this.minimized = true; events.push(['minimize']); } restore() { this.minimized = false; events.push(['restore']); }
    close() { const event = { prevented: false, preventDefault() { this.prevented = true; } }; this.emit('close', event); }
    reload() {} maximize() {} unmaximize() {} setFullScreen() {} setSkipTaskbar() { throw new Error('Mac 不应去动任务栏'); }
    loadFile(file) { this.loadedFile = file; return Promise.resolve(); }
    static fromWebContents(sender) { return windows.find(win => win.webContents === sender); }
    static getAllWindows() { return windows.filter(win => !win.destroyed); }
  }
  const Menu = { buildFromTemplate: items => items, setApplicationMenu: menu => { registered.menu = menu; } };
  class Tray extends EventEmitter { constructor() { super(); trays.push(this); } setToolTip(value) { this.tooltip = value; } setContextMenu(menu) { this.menu = menu; } }
  const screen = new EventEmitter(), display = { workArea: { x: 0, y: 0, width: 1920, height: 1080 }, workAreaSize: { width: 1920, height: 1080 } };
  Object.assign(screen, { getPrimaryDisplay: () => display, getAllDisplays: () => [display], getDisplayNearestPoint: () => display });
  const dialog = { showMessageBox: async () => ({ response: 0 }), showErrorBox: () => { throw new Error('不应出现错误对话框'); } };
  const shell = { openExternal() {}, openPath() {} };
  const electron = { app, BrowserWindow, ipcMain, Menu, Tray, screen, shell, dialog, powerMonitor: new EventEmitter(),
    nativeImage: { createFromPath: () => ({ setTemplateImage() {} }) } };
  const registration = name => ({ register: options => { registered[name] = options; return { start: async () => {}, stop: async () => {}, refreshSync: async () => {} }; } });
  const modules = {
    electron,
    './shared/desktop-runtime': { ...Runtime,
      readWindowSettings() { throw new Error('Mac 不应读取 Windows 的窗口设置'); },
      applyDesktopLayer: () => { events.push(['desktop-layer']); },
      applyNormalLayer: () => { events.push(['normal-layer']); } },
    './native/mac-desktop.node': { inspectWindow: () => ({ pressedMouseButtons: 0 }) },
    './shared/desktop-sync-settings': { register: options => { registered.sync = options; }, seedBuiltinAccount() { throw new Error('测试里不应写入内置账号'); } },
    './shared/journal-desktop-runtime': registration('journal'), './shared/desktop-memo-runtime': registration('memo'), './shared/desktop-usage-runtime': registration('usage'),
    './shared/diary-tag-migration': { applyPending() {} }, './shared/desktop-daily-routine-consolidation': { applyPending: () => ({ status: 'none' }) }
  };
  const localRequire = id => {
    requests.push(id);
    if (id in modules) return modules[id];
    if (id.includes('/native/') || id.endsWith('.node')) throw new Error('不应载入原生模块：' + id);
    return id.startsWith('./') ? require(path.join(root, id)) : require(id);
  };
  const env = { CALENDAR_DATA_DIR: dataDir, ...(testMode ? { CALENDAR_TEST_MODE: '1' } : {}) };
  const context = vm.createContext({ require: localRequire, __dirname: root, __filename: path.join(root, 'main.js'), Buffer, console: { ...console, error() {}, warn() {} }, Date: FakeDate,
    process: { platform: 'darwin', env, execPath: path.join(dir, 'application', 'Suishi.app', 'Contents', 'MacOS', 'Suishi'), resourcesPath: path.join(dir, 'resources'), pid: process.pid },
    setTimeout: (fn, delay) => { const id = ++timerSeq; timers.set(id, { fn, at: now + (delay || 0) }); return id; },
    clearTimeout: id => { timers.delete(id); } });
  vm.runInContext(mainSource, context, { filename: 'main.js' });
  await tick();
  assert.equal(windows.length, 1, 'main.js 应当只建一个窗口');
  t.after(() => { windows[0].emit('closed'); timers.clear(); fs.rmSync(dir, { recursive: true, force: true }); });
  const win = windows[0], tray = trays[0];
  const ipc = (name, ...args) => { const event = { sender: win.webContents }; ipcMain.emit(name, event, ...args); return event.returnValue; };
  // 把时钟拨快，并执行到点的定时器。
  const advance = ms => { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.fn(); };
  const since = mark => events.slice(mark).map(row => row[0]);
  const item = (menu, label) => menu.find(entry => entry.label === label);
  const modeMenu = menu => Object.fromEntries(item(menu, '窗口模式').submenu.map(entry => [entry.label, entry]));
  const viewMenu = () => item(registered.menu, '视图').submenu;
  return { dir, dataDir, settingsFile, events, registered, requests, app, ipc, win, tray, timers, advance, since, item, modeMenu, viewMenu };
}
const DESKTOP_LABEL = '桌面模式（贴在桌面，不占程序坞）', APP_LABEL = '普通窗口（显示在程序坞）';

test('默认是桌面模式：不占程序坞、窗口贴在桌面层，和以前一样', async t => {
  const f = await harness(t);
  assert.equal(f.win.options.type, 'desktop');
  assert.deepEqual(f.events.filter(row => row[0] === 'activation-policy'), [['activation-policy', 'accessory']]);
  assert.equal(f.events.some(row => row[0] === 'dock-show'), false);
  assert.equal(f.events.filter(row => row[0] === 'desktop-layer').length, 1, '建好窗口就先放到桌面层');
  const mark = f.events.length;
  f.win.emit('ready-to-show');
  assert.deepEqual(f.since(mark), ['show-inactive', 'desktop-layer']);
  assert.deepEqual(f.ipc('get-window-mode'), { mode: 'desktop', platform: 'darwin' });
  assert.ok(f.item(f.tray.menu, '回到桌面层'));
  assert.ok(f.item(f.viewMenu(), '回到桌面层'));
  const modes = f.modeMenu(f.tray.menu);
  assert.deepEqual(Object.keys(modes), [DESKTOP_LABEL, APP_LABEL]);
  assert.deepEqual([modes[DESKTOP_LABEL].checked, modes[APP_LABEL].checked, modes[DESKTOP_LABEL].type], [true, false, 'radio']);
  assert.ok(f.modeMenu(f.viewMenu())[DESKTOP_LABEL].checked);
  // “隐藏岁时”：桌面模式没有程序坞图标可以收进去，所以是隐藏。
  const before = f.events.length;
  f.ipc('window-minimize');
  assert.deepEqual(f.since(before), ['hide']);
  // 打开来编辑，失去焦点后回到桌面层。
  const editing = f.events.length;
  f.item(f.tray.menu, '打开岁时').click();
  assert.deepEqual(f.since(editing), ['always-on-top', 'focusable', 'show', 'focus']);
  const blur = f.events.length;
  f.win.emit('blur');
  assert.deepEqual(f.since(blur), ['desktop-layer']);
  assert.equal(f.events.some(row => row[0] === 'login-item'), false, '测试模式不登记开机启动');
  assert.equal(fs.existsSync(f.settingsFile), false, '什么都没改时不写设置文件');
});

test('从菜单栏图标切到普通窗口：出现在程序坞，窗口回到普通层级，不再回桌面层', async t => {
  const f = await harness(t);
  f.win.emit('ready-to-show');
  const mark = f.events.length;
  f.modeMenu(f.tray.menu)[APP_LABEL].click();
  assert.deepEqual(f.since(mark), ['dock-show', 'always-on-top', 'focusable', 'normal-layer', 'show', 'focus', 'web-send']);
  assert.deepEqual(f.events.at(-1), ['web-send', 'window-mode-changed', { mode: 'app', platform: 'darwin' }]);
  assert.deepEqual(f.ipc('get-window-mode'), { mode: 'app', platform: 'darwin' });
  // 菜单跟着换：没有“回到桌面层”，单选落在普通窗口上。
  assert.equal(f.item(f.tray.menu, '回到桌面层'), undefined);
  assert.equal(f.item(f.viewMenu(), '回到桌面层'), undefined);
  assert.ok(f.item(f.tray.menu, '打开岁时') && f.item(f.tray.menu, '隐藏岁时'));
  const modes = f.modeMenu(f.tray.menu);
  assert.deepEqual([modes[DESKTOP_LABEL].checked, modes[APP_LABEL].checked], [false, true]);
  // 失去焦点不再回桌面层；原生对话框结束后也不回。
  const blur = f.events.length;
  f.win.emit('blur');
  assert.deepEqual(f.since(blur), []);
  for (const name of ['memo', 'usage', 'journal']) assert.equal(await f.registered[name].withDialog(async () => 'done'), 'done');
  assert.equal(f.events.slice(blur).some(row => row[0] === 'desktop-layer' || row[0] === 'show-inactive'), false);
  // “最小化”是真的最小化；点程序坞图标恢复。
  const minimize = f.events.length;
  f.ipc('window-minimize');
  assert.deepEqual(f.since(minimize), ['minimize']);
  const reopen = f.events.length;
  f.app.emit('activate');
  assert.deepEqual(f.since(reopen), ['restore', 'always-on-top', 'focusable', 'normal-layer', 'show', 'focus']);
  // 关闭窗口只是收起来，程序还在；点程序坞图标再打开。
  const close = f.events.length;
  f.ipc('window-close');
  assert.deepEqual(f.since(close), ['hide']);
  f.app.emit('activate');
  assert.equal(f.win.visible, true);
  assert.equal(f.events.filter(row => row[0] === 'activation-policy').length, 1, '只有启动时那一次收起程序坞图标');
  assert.equal(fs.existsSync(f.settingsFile), false, '测试模式不保存设置');
});

test('切回桌面模式：窗口马上回桌面层；程序坞图标刚出现时隔一会儿再收，中途又切走就不收', async t => {
  const f = await harness(t);
  f.win.emit('ready-to-show');
  assert.deepEqual(f.ipc('set-window-mode', 'app'), { mode: 'app', platform: 'darwin' });
  const mark = f.events.length;
  assert.deepEqual(f.ipc('set-window-mode', 'desktop'), { mode: 'desktop', platform: 'darwin' });
  assert.deepEqual(f.since(mark), ['show-inactive', 'desktop-layer', 'web-send'], '图标刚出现，先不收');
  assert.ok(f.item(f.tray.menu, '回到桌面层'));
  f.advance(1000);
  assert.equal(f.events.slice(mark).some(row => row[0] === 'activation-policy'), false);
  f.advance(600);
  assert.deepEqual(f.events.at(-1), ['activation-policy', 'accessory']);
  // 再来一遍，但在等待期间又切到普通窗口：之前排着的“收起图标”作废。
  f.ipc('set-window-mode', 'app');
  f.ipc('set-window-mode', 'desktop');
  f.ipc('set-window-mode', 'app');
  const settled = f.events.length;
  f.advance(5000);
  assert.deepEqual(f.since(settled), []);
  assert.deepEqual(f.ipc('get-window-mode'), { mode: 'app', platform: 'darwin' });
  // 图标出现已经很久了，这时切回桌面模式立刻收起。
  const late = f.events.length;
  f.ipc('set-window-mode', 'desktop');
  assert.deepEqual(f.since(late), ['activation-policy', 'show-inactive', 'desktop-layer', 'web-send']);
  // 最小化着的时候切回桌面模式：先恢复再贴回桌面。
  f.ipc('set-window-mode', 'app'); f.ipc('window-minimize');
  const minimized = f.events.length;
  f.ipc('set-window-mode', 'desktop');
  assert.deepEqual(f.since(minimized).filter(name => name !== 'activation-policy'), ['restore', 'show-inactive', 'desktop-layer', 'web-send']);
});

test('设置里已经是普通窗口：启动就出现在程序坞，窗口直接按普通窗口打开', async t => {
  const f = await harness(t, { settings: { desktopMode: false, cloudSync: true, openAtLogin: true, windowOpacity: 1 } });
  assert.equal(f.events.some(row => row[0] === 'activation-policy'), false);
  assert.equal(f.events.filter(row => row[0] === 'dock-show').length, 1);
  assert.equal(f.events.some(row => row[0] === 'desktop-layer'), false);
  const mark = f.events.length;
  f.win.emit('ready-to-show');
  assert.deepEqual(f.since(mark), ['always-on-top', 'focusable', 'normal-layer', 'show', 'focus']);
  assert.equal(f.item(f.tray.menu, '回到桌面层'), undefined);
  assert.deepEqual(f.ipc('get-window-mode'), { mode: 'app', platform: 'darwin' });
  assert.equal(f.win.options.type, 'desktop', '窗口的建法不变，这样两种模式可以随时互换');
});

test('正式运行时切换会写进本机设置，其他设置不动；写不进去时模式、窗口和菜单都保持原样', async t => {
  const saved = { desktopMode: true, cloudSync: false, openAtLogin: false, windowOpacity: 0.8, bounds: { x: 30, y: 40, width: 1100, height: 760 } };
  const f = await harness(t, { settings: saved, testMode: false });
  f.win.emit('ready-to-show');
  assert.deepEqual(f.ipc('set-window-mode', 'app'), { mode: 'app', platform: 'darwin' });
  assert.deepEqual(JSON.parse(fs.readFileSync(f.settingsFile, 'utf8')), { ...saved, desktopMode: false });
  assert.deepEqual(Runtime.readMacSettings(f.dataDir), { ...saved, desktopMode: false }, '下次启动读到的就是普通窗口');
  // 让保存失败：临时文件的位置被一个文件夹占住。
  const blocker = f.settingsFile + '.tmp-' + process.pid;
  fs.mkdirSync(blocker);
  const mark = f.events.length, before = fs.readFileSync(f.settingsFile, 'utf8');
  const logError = console.error, logged = [];
  console.error = (...args) => logged.push(args);
  try {
    assert.deepEqual(f.ipc('set-window-mode', 'desktop'), { mode: 'app', platform: 'darwin' });
  } finally { console.error = logError; fs.rmdirSync(blocker); }
  assert.equal(logged.length, 1, '失败原因记进日志');
  assert.equal(fs.readFileSync(f.settingsFile, 'utf8'), before, '设置文件原样保留');
  assert.deepEqual(f.since(mark), ['web-send'], '窗口和程序坞都没有动，只把实际的模式告诉界面');
  assert.deepEqual(f.events.at(-1), ['web-send', 'window-mode-changed', { mode: 'app', platform: 'darwin' }]);
  assert.equal(f.modeMenu(f.tray.menu)[APP_LABEL].checked, true);
  assert.equal(f.item(f.tray.menu, '回到桌面层'), undefined);
  // 故障排除后可以正常切回去。
  assert.deepEqual(f.ipc('set-window-mode', 'desktop'), { mode: 'desktop', platform: 'darwin' });
  assert.equal(JSON.parse(fs.readFileSync(f.settingsFile, 'utf8')).desktopMode, true);
  assert.deepEqual(fs.readdirSync(f.dataDir).filter(name => name.startsWith('mac-settings')), ['mac-settings.json'], '没有留下临时文件');
});
