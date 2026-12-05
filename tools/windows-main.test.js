'use strict';
// Runs the real main.js Windows branch against Electron doubles and temp data.
// No desktop app, native collector, production profile, network or login item opens.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {EventEmitter} = require('node:events');
const Runtime = require('../shared/desktop-runtime');
const root = path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function harness(t, {packaged = true, cloudSync = false, version = '7.8.9-test', desktopMode, testMode = true} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-win-main-'));
  const dataDir = path.join(dir, 'data'), resources = path.join(dir, 'application', 'resources');
  fs.mkdirSync(dataDir, {recursive: true});fs.mkdirSync(resources, {recursive: true});
  const savedSettings = {windowOpacity: .62, openAtLogin: false, cloudSync, bounds: {x: 80, y: 90, width: 1040, height: 700}, ...(desktopMode === undefined ? {} : {desktopMode})};
  fs.writeFileSync(path.join(dataDir, 'window-settings.json'), JSON.stringify(savedSettings));
  fs.writeFileSync(path.join(dataDir, 'calendar_storage.json'), 'synthetic diary sentinel');
  fs.mkdirSync(path.join(dataDir, '_pending_update'));
  fs.writeFileSync(path.join(dataDir, '_pending_update', 'main.js'), 'synthetic unapplied replacement');
  fs.writeFileSync(path.join(dataDir, 'notes.old'), 'synthetic unrelated old-suffix file');
  const application = path.dirname(resources);
  fs.mkdirSync(path.join(application, '_pending_update'));
  fs.writeFileSync(path.join(application, '_pending_update', 'main.js'), 'synthetic program-folder replacement');
  const events = [], windows = [], trays = [], registered = {}, requests = [], timers = new Set();
  const app = new EventEmitter();
  Object.assign(app, {isPackaged: packaged, setAppUserModelId: id => events.push(['app-id', id]),
    getPath: name => name === 'exe' ? path.join(dir, 'application', 'Suishi.exe') : path.join(dir, name),
    setPath: (name, value) => events.push(['set-path', name, value]), requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getVersion: () => version, getAppPath: () => root,
    setLoginItemSettings: value => events.push(['login-item', value]), quit: () => events.push(['quit'])});
  const ipcMain = new EventEmitter();ipcMain.handlers = new Map();ipcMain.handle = (name, action) => ipcMain.handlers.set(name, action);
  class BrowserWindow extends EventEmitter {
    constructor(options) {super();this.options=options;this.bounds={x:options.x,y:options.y,width:options.width,height:options.height};this.destroyed=false;this.visible=false;this.webContents=new EventEmitter();
      Object.assign(this.webContents, {send: (...value) => events.push(['web-send', ...value]),isDestroyed:()=>false,
        setWindowOpenHandler: action => {this.openHandler=action;},getZoomFactor:()=>1,
        executeJavaScript: text => {events.push(['execute',text]);return Promise.resolve();},toggleDevTools:()=>{}});
      windows.push(this);
    }
    getBounds(){return {...this.bounds};}getContentBounds(){return this.getBounds();}
    setBounds(value){this.bounds={...this.bounds,...value};events.push(['bounds',this.getBounds()]);}
    setPosition(x,y){this.setBounds({x,y});}setOpacity(value){this.opacity=value;events.push(['opacity',value]);}
    setBackgroundColor(value){this.background=value;}isDestroyed(){return this.destroyed;}
    isMinimized(){return false;}isMaximized(){return false;}isFullScreen(){return false;}
    isVisible(){return this.visible;}show(){this.visible=true;}showInactive(){this.visible=true;events.push(['show-inactive']);}
    hide(){this.visible=false;events.push(['hide']);}focus(){events.push(['focus']);}restore(){}minimize(){events.push(['minimize']);}reload(){}close(){}maximize(){}unmaximize(){}setFullScreen(){}
    setSkipTaskbar(value){this.skipTaskbar=value;events.push(['skip-taskbar',value]);}
    loadFile(file){this.loadedFile=file;events.push(['load',file]);return Promise.resolve();}
    static fromWebContents(sender){return windows.find(win=>win.webContents===sender);}
    static getAllWindows(){return windows.filter(win=>!win.destroyed);}
  }
  const Menu={buildFromTemplate: items => items,setApplicationMenu: menu=>{registered.menu=menu;}};
  class Tray extends EventEmitter {constructor(){super();trays.push(this);}setToolTip(value){this.tooltip=value;}setContextMenu(menu){this.menu=menu;}}
  const screen = new EventEmitter(), display={workArea:{x:0,y:0,width:1920,height:1080},workAreaSize:{width:1920,height:1080}};
  Object.assign(screen,{getPrimaryDisplay:()=>display,getAllDisplays:()=>[display],getDisplayNearestPoint:()=>display});
  const dialog={showMessageBox:async(_parent, options)=>{events.push(['message-box', options]);return {response:0};},showErrorBox:()=>{throw Error('Unexpected error dialog');}};
  const shell={openExternal:url=>events.push(['external',url]),openPath:dir=>events.push(['open-path',dir])};
  const electron={app,BrowserWindow,ipcMain,Menu,Tray,screen,shell,dialog,powerMonitor:new EventEmitter(),nativeImage:{createFromPath:()=>{throw Error('Mac image path must not run');}}};
  function registration(name){return {register: options=>{registered[name]=options;return {start:async()=>events.push([name+'-start']),stop:async()=>events.push([name+'-stop']),refreshSync:async()=>events.push([name+'-refresh'])};}};}
  const modules={electron,'./shared/desktop-runtime':{...Runtime,readMacSettings(){throw Error('Windows must not read Mac settings');},applyDesktopLayer(){throw Error('Windows must not load Mac native bridge');}},
    './shared/desktop-sync-settings':{register:options=>{registered.sync=options;}},
    './shared/journal-desktop-runtime':registration('journal'), './shared/desktop-memo-runtime':registration('memo'), './shared/desktop-usage-runtime':registration('usage'),
    './shared/diary-tag-migration':{applyPending(){}}, './shared/desktop-daily-routine-consolidation':{applyPending:()=>({status:'none'})}};
  const localRequire=id=>{requests.push(id);if(id in modules)return modules[id];if(id.includes('/native/')||id.endsWith('.node'))throw Error('Native module load forbidden: '+id);if(id.startsWith('./'))return require(path.join(root,id));return require(id);};
  const context=vm.createContext({require:localRequire,__dirname:root,__filename:path.join(root,'main.js'),Buffer,console,
    process:{platform:'win32',env:{CALENDAR_DATA_DIR:dataDir,...(testMode?{CALENDAR_TEST_MODE:'1'}:{})},execPath:path.join(dir,'application','Suishi.exe'),resourcesPath:resources,pid:process.pid},
    setTimeout:(fn,delay)=>{const id=setTimeout(()=>{timers.delete(id);fn();},delay);timers.add(id);return id;},clearTimeout:id=>{timers.delete(id);clearTimeout(id);}});
  vm.runInContext(mainSource,context,{filename:'main.js'});await tick();
  assert.equal(windows.length,1,'real main.js creates exactly one window');
  t.after(async()=>{app.emit('before-quit',{preventDefault(){}});await tick();app.emit('before-quit',{preventDefault(){}});windows[0].emit('closed');for(const id of timers)clearTimeout(id);fs.rmSync(dir,{recursive:true,force:true});});
  function ipc(name,...args){const event={sender:windows[0].webContents};ipcMain.emit(name,event,...args);return event.returnValue;}
  return {dir,dataDir,resources,savedSettings,events,registered,requests,app,ipcMain,ipc,window:windows[0],trays,context,version};
}

test('Windows main creates a resizable opaque-backed window, uses native whole-window opacity and external helper', async t=>{
  const f=await harness(t), win=f.window;
  assert.equal(win.options.transparent,false);assert.equal(win.options.resizable,true);assert.equal(win.options.backgroundColor,'#eeebe5');assert.equal(win.opacity,.62);
  assert.deepEqual(win.getBounds(),f.savedSettings.bounds);assert.equal(win.loadedFile,path.join(root,'index.html'));
  assert.equal(f.registered.usage.helperPath,path.join(f.resources,'native','usage-capture-windows.exe'));
  assert.equal(f.registered.usage.testMode,true);assert.equal(f.registered.memo.testMode,true);
  assert.equal(f.requests.some(id=>id.endsWith('.node')),false);assert.equal(f.events.some(row=>row[0]==='login-item'),false);
  assert.equal(f.ipc('set-window-opacity',.24),.24);assert.equal(win.opacity,.24);assert.equal(f.ipc('get-window-opacity'),.24);
  const before=win.getBounds();f.ipc('set-window-width',1300);f.ipc('set-window-height',850);assert.equal(win.getBounds().width,1300);assert.equal(win.getBounds().height,850);assert.equal(win.getBounds().x,before.x);
  win.emit('ready-to-show');assert.equal(win.visible,true);
  const foreign={sender:{}};f.ipcMain.emit('set-window-opacity',foreign,.1);assert.equal(foreign.returnValue,null);assert.equal(win.opacity,.24);
});

test('Windows source/dev helper remains local, cloud preferences feed all runtimes and tray switches refresh them', async t=>{
  const f=await harness(t,{packaged:false});assert.equal(f.registered.usage.helperPath,path.join(root,'native','usage-capture-windows.exe'));
  assert.equal(f.ipc('get-cloud-sync-enabled'),false);assert.equal(f.registered.sync.allowed(),false);assert.equal(f.registered.usage.cloudEnabled(),false);assert.equal(f.registered.memo.cloudEnabled(),false);
  const menu=f.trays[0].menu;assert.equal(menu.find(item=>item.label==='登录时自动启动').checked,false);
  menu.find(item=>item.label==='坚果云自动同步').click({checked:true});await tick();
  assert.equal(f.ipc('get-cloud-sync-enabled'),true);assert.equal(f.registered.usage.cloudEnabled(),true);assert.equal(f.registered.memo.cloudEnabled(),true);
  assert.ok(f.events.some(row=>row[0]==='usage-refresh'));assert.ok(f.events.some(row=>row[0]==='memo-refresh'));
  assert.ok(f.events.some(row=>row[0]==='web-send'&&row[1]==='cloud-sync-enabled-changed'));
});

test('Windows About, IPC and entry page expose the actual release and six current workspaces',async t=>{
  const f=await harness(t,{version:'8.9.10'}),info=f.ipc('get-app-info');
  assert.equal(info.name,'Suishi');assert.equal(info.version,f.version);assert.equal(info.platform,'win32');
  const foreign={sender:{}};f.ipcMain.emit('get-app-info',foreign);assert.equal(foreign.returnValue,null);
  const about=f.registered.menu.find(item=>item.label==='帮助').submenu.find(item=>item.label==='关于');await about.click();
  const value=f.events.find(row=>row[0]==='message-box')[1];assert.equal(value.message,'岁时 '+f.version);assert.equal(f.registered.usage.appVersion,f.version);
  assert.equal(value.detail,'日历 · 日记 · 待办 · 备忘录 · 时间轴 · 回顾');
  const html=fs.readFileSync(f.window.loadedFile,'utf8');for(const pane of ['Calendar','Journal','Memos','Tasks','Usage','Review'])assert.ok(html.includes('id="workspace'+pane+'Tab"'),'missing workspace '+pane);
  assert.ok(html.includes('src="shared/app-info-view.js"'));
  const appended=[];const host={append:value=>appended.push(value)};
  const document={getElementById:id=>id==='menuPanelTools'?host:null,createElement:()=>({}),addEventListener(){}};
  const window={require:()=>({ipcRenderer:{sendSync:f.ipc,send:f.ipc}}),ChronicleAppTheme:{THEMES:[{id:'fixture',paper:'#f1f2f3'}]},ChronicleTheme:{current:()=>'fixture'}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'shared/app-info-view.js'),'utf8'),{window,document,Object});
  assert.equal(appended.length,1);assert.equal(appended[0].textContent,'岁时 '+f.version);assert.equal(f.window.background,'#f1f2f3');
});

test('Windows startup leaves legacy pending updates, unrelated suffix files and data untouched',async t=>{
  const f=await harness(t);
  assert.equal(fs.readFileSync(path.join(f.dataDir,'_pending_update','main.js'),'utf8'),'synthetic unapplied replacement');
  assert.equal(fs.readFileSync(path.join(path.dirname(f.resources),'_pending_update','main.js'),'utf8'),'synthetic program-folder replacement');
  assert.equal(fs.existsSync(path.join(path.dirname(f.resources),'main.js')),false);
  assert.equal(fs.readFileSync(path.join(f.dataDir,'notes.old'),'utf8'),'synthetic unrelated old-suffix file');
  assert.equal(fs.readFileSync(path.join(f.dataDir,'calendar_storage.json'),'utf8'),'synthetic diary sentinel');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dataDir,'window-settings.json'),'utf8')),f.savedSettings);
  assert.equal(fs.existsSync(path.join(f.dataDir,'mac-settings.json')),false);
});

const WIN_DESKTOP = '桌面模式（不占任务栏）', WIN_APP = '普通窗口（显示在任务栏）';
const modeMenu = menu => Object.fromEntries(menu.find(item => item.label === '窗口模式').submenu.map(item => [item.label, item]));

test('Windows 默认是桌面模式（不占任务栏）；从托盘切到普通窗口后出现在任务栏，可以切回', async t => {
  const f = await harness(t), win = f.window;
  assert.equal(win.options.skipTaskbar, true);
  assert.deepEqual(f.ipc('get-window-mode'), {mode: 'desktop', platform: 'win32'});
  let modes = modeMenu(f.trays[0].menu);
  assert.deepEqual(Object.keys(modes), [WIN_DESKTOP, WIN_APP]);
  assert.deepEqual([modes[WIN_DESKTOP].checked, modes[WIN_APP].checked, modes[WIN_APP].type], [true, false, 'radio']);
  const mark = f.events.length;
  modes[WIN_APP].click();
  assert.deepEqual(f.events.slice(mark), [['skip-taskbar', false], ['web-send', 'window-mode-changed', {mode: 'app', platform: 'win32'}]]);
  assert.deepEqual(f.ipc('get-window-mode'), {mode: 'app', platform: 'win32'});
  modes = modeMenu(f.trays[0].menu);
  assert.deepEqual([modes[WIN_DESKTOP].checked, modes[WIN_APP].checked], [false, true]);
  assert.ok(modeMenu(f.registered.menu.find(item => item.label === '视图').submenu)[WIN_APP].checked);
  // 两种模式下“最小化 / 隐藏岁时”在 Windows 上都是最小化；关闭窗口只是收到托盘。
  const minimize = f.events.length;
  f.ipc('window-minimize');
  assert.deepEqual(f.events.slice(minimize), [['minimize']]);
  assert.deepEqual(f.ipc('set-window-mode', 'desktop'), {mode: 'desktop', platform: 'win32'});
  assert.deepEqual(f.events.at(-2), ['skip-taskbar', true]);
  assert.equal(f.ipc('set-window-mode', 'other').mode, 'desktop');
  const foreign = {sender: {}}; f.ipcMain.emit('set-window-mode', foreign, 'app');
  assert.equal(foreign.returnValue, null); assert.equal(f.ipc('get-window-mode').mode, 'desktop');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dataDir, 'window-settings.json'), 'utf8')), f.savedSettings, '测试模式不保存设置');
});

test('Windows 设置里已经是普通窗口：窗口一建出来就在任务栏', async t => {
  const f = await harness(t, {desktopMode: false});
  assert.equal(f.window.options.skipTaskbar, false);
  assert.deepEqual(f.ipc('get-window-mode'), {mode: 'app', platform: 'win32'});
  assert.equal(modeMenu(f.trays[0].menu)[WIN_APP].checked, true);
  assert.equal(f.events.some(row => row[0] === 'skip-taskbar'), false, '启动时不需要再切一次');
});

test('Windows 正式运行时切换会写进本机设置，其他设置不动；写不进去时保持原样', async t => {
  const f = await harness(t, {testMode: false}), file = path.join(f.dataDir, 'window-settings.json');
  assert.deepEqual(f.ipc('set-window-mode', 'app'), {mode: 'app', platform: 'win32'});
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {...f.savedSettings, cloudSync: false, desktopMode: false});
  assert.equal(Runtime.readWindowSettings(f.dataDir).desktopMode, false, '下次启动读到的就是普通窗口');
  const blocker = file + '.tmp-' + process.pid, before = fs.readFileSync(file, 'utf8'), mark = f.events.length;
  fs.mkdirSync(blocker);
  const logError = console.error; console.error = () => {};
  try { assert.deepEqual(f.ipc('set-window-mode', 'desktop'), {mode: 'app', platform: 'win32'}); }
  finally { console.error = logError; fs.rmdirSync(blocker); }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(f.events.slice(mark), [['web-send', 'window-mode-changed', {mode: 'app', platform: 'win32'}]], '任务栏没有动');
  assert.equal(modeMenu(f.trays[0].menu)[WIN_APP].checked, true);
  assert.deepEqual(f.ipc('set-window-mode', 'desktop'), {mode: 'desktop', platform: 'win32'});
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).desktopMode, true);
});
