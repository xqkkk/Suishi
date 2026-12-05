const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Model = require('../shared/sync-model');
const Engine = require('../shared/sync-engine');

const clone = (value) => JSON.parse(JSON.stringify(value));
const today = new Date();
const editKey = `${today.getFullYear()}-${today.getMonth() + 1}-1`;
const remoteKey = `${today.getFullYear()}-${today.getMonth() + 1}-2`;
const initial = () => ({ tables: { shared: {
  name: '测试日历',
  data: { [editKey]: { text: '原内容', color: 'red', tags: ['草稿标签'] } },
  todoData: {}, todos: []
} }, customTags: ['草稿标签'] });
const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail('测试初始化未完成');
}

function dom() {
  const nodes = new Map();
  const listeners = {};
  function node(tagName = 'div') {
    const classes = new Set();
    const result = {
      tagName: tagName.toUpperCase(), children: [], parentElement: null, style: {
        setProperty(name, value) { this[name] = String(value); },
        getPropertyValue(name) { return this[name] || ''; },
        removeProperty(name) { delete this[name]; }
      }, dataset: {}, value: '', textContent: '',
      classList: {
        add: (value) => classes.add(value), remove: (value) => classes.delete(value),
        contains: (value) => classes.has(value),
        toggle(value, force) {
          const add = force === undefined ? !classes.has(value) : force;
          if (add) classes.add(value); else classes.delete(value);
        }
      },
      appendChild(child) { if(child.parentElement)child.parentElement.children=child.parentElement.children.filter(item=>item!==child);child.parentElement=this;this.children.push(child);return child; },
      append(...children) { children.forEach(child=>this.appendChild(child)); },
      replaceChildren(...children) { this.children.forEach(child=>child.parentElement=null);this.children=[];this.append(...children); },
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; },
      contains(child) { return child === this || this.children.some(item=>item.contains?.(child)); },
      focus() {}, addEventListener() {},
      querySelectorAll(selector) { return descendants(this).filter(item=>matches(item,selector)); },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    };
    Object.defineProperty(result,'className',{get:()=>[...classes].join(' '),set(value){classes.clear();String(value).split(/\s+/).filter(Boolean).forEach(value=>classes.add(value));}});
    Object.defineProperty(result, 'innerHTML', { set() { result.replaceChildren(); } });
    return result;
  }
  function descendants(parent){return (parent.children||[]).flatMap(child=>[child,...descendants(child)]);}
  function matches(item,selector){
    if(selector.includes(' > ')){const [parent,child]=selector.split(' > ');return matches(item,child)&&Boolean(item.parentElement&&matches(item.parentElement,parent));}
    if(selector.includes(' ')){const [parent,child]=selector.split(/\s+/);let ancestor=item.parentElement;if(!matches(item,child))return false;while(ancestor){if(matches(ancestor,parent))return true;ancestor=ancestor.parentElement;}return false;}
    const attribute=/\[([\w-]+)\]/.exec(selector);if(attribute){const name=attribute[1],present=name.startsWith('data-')?Object.hasOwn(item.dataset,name.slice(5)):Boolean(item[name]);if(!present)return false;selector=selector.replace(attribute[0],'');}
    if(selector.startsWith('#'))return item.id===selector.slice(1);if(selector.startsWith('.'))return item.classList.contains(selector.slice(1));return item.tagName===selector.toUpperCase();
  }
  const document = {
    nodes, readyState: 'complete', hidden: false,
    body: node(), documentElement: node(), hasFocus: () => false,
    getElementById(id) { if (!nodes.has(id)) { const value=node();value.id=id;nodes.set(id,value);this.body.appendChild(value); }return nodes.get(id); },
    createElement: node, createTextNode: (text) => ({ textContent: text }),
    querySelectorAll(selector) { return this.body.querySelectorAll(selector); },
    querySelector(selector) { return this.body.querySelector(selector); },
    addEventListener(name, fn) { listeners[name] = fn; }
  };
  // Mirror the real mobile shell's pane/toolbar ownership, including moving
  // the toolbar into the filter panel during bindEvents. No production code
  // needs special handling for this isolated storage/sync fixture.
  const appBody=document.getElementById('appBody');appBody.className='app-body';
  for(const pane of ['Calendar','Todo','Diary','Memos','Usage','Review']){const value=document.getElementById('pane'+pane);value.className='pane';appBody.appendChild(value);}
  const toolbar=node();toolbar.className='todo-toolbar';document.getElementById('paneTodo').appendChild(toolbar);
  document.getElementById('todoFilterPanel');
  return document;
}

/** 所有云端请求只访问内存，既不读取用户配置文件也不联网。 */
function harness(t) {
  const state = { options: null, engine: null, startup: null, syncCalls: 0, listCalls:0, getCalls:0, remote: null };
  const published=new Map();let publishedRevision=0;
  const client = {
    ensureFolder: async () => true,
    list: async () => {state.listCalls++;return [...(state.remote ? [{ name: 'device-remote.json', etag: 'remote-1' }] : []),...[...published].map(([name,value])=>({name,etag:value.etag,etagRaw:'\"'+value.etag+'\"'}))];},
    get: async (name,etag) => {state.getCalls++;const value=published.get(name);if(value)return{status:200,...value};return { status: 200, content: JSON.stringify(state.remote), etag: 'remote-1' };},
    put: async (name,content) => {const etag='local-'+(++publishedRevision);published.set(name,{content,etag,etagRaw:'\"'+etag+'\"'});return{etag};}
  };
  state.Engine = { ...Engine, create(options) {
    state.options = options;
    const engine = Engine.create(options);
    const start = engine.start;
    const syncNow = engine.syncNow;
    engine.start = () => (state.startup = start());
    engine.syncNow = () => { state.syncCalls++; return syncNow(); };
    state.engine = engine;
    return engine;
  } };
  state.WebDAV = {
    create: () => client, createNodeTransport() {},
    createCapacitorTransport() {}, createFetchTransport() {}
  };
  state.receive = async () => {
    const remote = initial();
    remote.tables.shared.data[editKey] = { text: '远端同日内容', color: 'blue', tags: [] };
    remote.tables.shared.data[remoteKey] = { text: '远端新增日期', color: '', tags: [] };
    state.remote = Model.docFromLegacy(remote.tables, remote.customTags, Date.now() - 1);
    await state.engine.syncNow();
  };
  t.after(() => { if (state.engine) state.engine.stop(); });
  return state;
}

function context(document, h) {
  const listeners = {};
  const result = {
    document, CalendarSyncModel: Model, CalendarSyncEngine: h.Engine, CalendarWebDAV: h.WebDAV,
    ChronicleCalendarBooks: require('../shared/calendar-books'),
    // 与真实页面一样，界面语言模块先于页面脚本载入，提供全局 T()（默认中文）。
    ChronicleI18n: require('../shared/i18n'), T: require('../shared/i18n').t,
    console: { log() {}, warn() {}, error() {} },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    addEventListener(name, fn) { listeners[name] = fn; },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    listeners
  };
  result.window = result;
  return result;
}

test('桌面编辑时立即接入远端数据，实际保存操作保留远端日期及本地草稿', async (t) => {
  const h = harness(t);
  const document = dom();
  const ctx = context(document, h);
  const legacy = initial();
  const memory = new Map([['syncDoc', JSON.stringify(Model.docFromLegacy(legacy.tables, legacy.customTags, 1))]]);
  Object.assign(ctx, {
    tables: legacy.tables, customTags: legacy.customTags, currentTableId: 'shared',
    dayData: legacy.tables.shared.data, currentEditDay: editKey,
    tempColor: 'red', tempTags: ['草稿标签'], process: { platform: 'darwin' },
    appStorage: { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) },
    normalizeTables() {}, renderCalendar() {}, renderTableTabs() {}, renderTodoPanel() {},
    require(name) {
      if (name === 'path') return path;
      if (name === 'fs') return {
        existsSync: () => true,
        readFileSync: () => JSON.stringify({ enabled: true, username: 'fixture', password: 'fixture', activeInterval: 60000 })
      };
      if (name === 'electron') return { ipcRenderer: {
        sendSync: (channel) => channel === 'get-cloud-sync-enabled' ? true : '/fixture', on() {}
      } };
      throw new Error('禁止访问未模拟模块');
    }
  });
  vm.createContext(ctx);
  // 使用真实编辑保存和持久化函数，仅省略无关的窗口布局与初始化。
  const calendar = source('scripts/calendar.js');
  for (const name of ['visibleTableIds', 'ensureCurrentVisibleTable', 'normalizeTagName', 'normalizeTagList', 'saveTables', 'saveData',
    'saveCurrentTableId', 'saveCustomTags', 'saveEdit', 'closeEditor']) {
    const start = calendar.indexOf(`function ${name}(`);
    const end = calendar.indexOf('\n}', start) + 2;
    assert.ok(start >= 0 && end > start);
    vm.runInContext(calendar.slice(start, end), ctx);
  }
  document.getElementById('editOverlay').style.display = 'block';
  document.getElementById('textInput').value = '本地未保存草稿';
  document.getElementById('fontSizeSlider').value = '15';
  vm.runInContext(source('scripts/sync-desktop.js'), ctx);
  await h.startup;
  await h.receive();
  assert.equal(h.options.readLegacy().tables.shared.data[remoteKey].text, '远端新增日期');
  assert.equal(document.getElementById('textInput').value, '本地未保存草稿');
  assert.equal(ctx.tempColor, 'red');
  assert.deepEqual(ctx.tempTags, ['草稿标签']);
  ctx.saveEdit();
  await h.engine.syncNow();
  const result = h.options.readLegacy().tables.shared.data;
  assert.equal(result[editKey].text, '本地未保存草稿');
  assert.equal(result[editKey].color, 'red');
  assert.deepEqual(clone(result[editKey].tags), ['草稿标签']);
  assert.equal(result[remoteKey].text, '远端新增日期');
  ctx.closeEditor();
  assert.equal(h.options.readLegacy().tables.shared.data[editKey].text, '本地未保存草稿');
});

test('同步回写沿用本机单格字号：远端改同一格或其他格时字号都不丢', async (t) => {
  const h = harness(t);
  const document = dom();
  const ctx = context(document, h);
  const legacy = initial();
  const quietKey = `${today.getFullYear()}-${today.getMonth() + 1}-3`;
  legacy.tables.shared.data[editKey].fontSize = 22;
  legacy.tables.shared.data[quietKey] = { text: '本机大字', color: '', tags: [], fontSize: 9 };
  const memory = new Map([['syncDoc', JSON.stringify(Model.docFromLegacy(legacy.tables, legacy.customTags, 1))]]);
  let saves = 0;
  Object.assign(ctx, {
    tables: legacy.tables, customTags: legacy.customTags, currentTableId: 'shared', dayData: legacy.tables.shared.data,
    process: { platform: 'darwin' },
    appStorage: { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) },
    normalizeTables() {}, ensureCurrentVisibleTable() { ctx.dayData = ctx.tables[ctx.currentTableId].data; },
    saveTables() { saves++; }, saveCustomTags() {}, renderCalendar() {}, renderTableTabs() {}, renderTodoPanel() {},
    require(name) {
      if (name === 'path') return path;
      if (name === 'fs') return { existsSync: () => true, readFileSync: () => JSON.stringify({ enabled: true, username: 'fixture', password: 'fixture' }) };
      if (name === 'electron') return { ipcRenderer: { sendSync: (channel) => channel === 'get-cloud-sync-enabled' ? true : '/fixture', on() {} } };
      throw new Error('禁止访问未模拟模块');
    }
  });
  vm.createContext(ctx);
  vm.runInContext(source('scripts/sync-desktop.js'), ctx);
  await h.startup;
  const settled = ctx.tables;
  assert.equal(settled.shared.data[editKey].fontSize, 22);
  assert.equal(settled.shared.data[quietKey].fontSize, 9);
  await h.receive();
  const result = ctx.tables.shared.data;
  assert.equal(result[editKey].text, '远端同日内容');
  assert.equal(result[editKey].fontSize, 22);
  assert.equal(result[quietKey].fontSize, 9);
  assert.equal(result[remoteKey].text, '远端新增日期');
  assert.equal(Object.hasOwn(result[remoteKey], 'fontSize'), false);
  assert.equal(ctx.dayData, result);
  assert.ok(saves >= 1);
  const doc = JSON.parse(memory.get('syncDoc'));
  assert.equal(Object.hasOwn(doc.tables.shared.days[editKey], 'fontSize'), false);
});

function mobile(t, { savedConfig, holdConfig = false, nativeRuntime = false } = {}) {
  const h = harness(t);
  const document = dom();
  const ctx = context(document, h);
  const legacy = initial();
  const memory = new Map([
    ['legacyData', JSON.stringify(legacy)], ['currentTableId', 'shared'],
    ['syncDoc', JSON.stringify(Model.docFromLegacy(legacy.tables, legacy.customTags, 1))]
  ]);
  if (savedConfig) memory.set('syncConfig', JSON.stringify(savedConfig));
  let releaseConfig;
  let configCommitted = false;
  ctx.Capacitor = { isNativePlatform: () => true, Plugins: {
    Preferences: {
      get: async ({ key }) => ({ value: memory.get(key) || null }),
      async set({ key, value }) {
        if (key === 'syncConfig' && holdConfig) {
          await new Promise((resolve) => { releaseConfig = resolve; });
        }
        memory.set(key, value);
        if (key === 'syncConfig') configCommitted = true;
      }
    }
  } };
  if(nativeRuntime)ctx.Capacitor.Plugins.CalendarWidget={
    readSyncState:async()=>Object.fromEntries(memory),
    writeSyncState:async({key,value})=>memory.set(key,value),
    writeSyncStateBatch:async({values})=>{for(const [key,value]of Object.entries(values))memory.set(key,value);},
    writeSyncDocument:async({value})=>memory.set('syncDoc',value),refresh:async()=>{}
  };
  ctx.ChronicleTaskEditor = require('../shared/task-editor');
  ctx.MobileDiary = { init() {}, setDoc() {}, dateCounts: () => ({}) };
  ctx.ChronicleCalendarJournal = require('../shared/calendar-journal');
  // This suite isolates storage/sync from layout. Real metadata rendering and
  // persistence are exercised by calendar-metadata-ui.test.js.
  ctx.ChronicleCalendarMetadataUI = { create: () => ({
    begin() {}, end() {}, readPatch: () => ({}), prepareSave: async () => ({}),
    hasUserChanges: () => false, hasMetadata: () => false
  }) };
  vm.createContext(ctx);
  vm.runInContext(source('mobile/www/js/app.js'), ctx);
  return {
    h, ctx, document, memory,
    configReady: () => configCommitted,
    waitingConfig: () => Boolean(releaseConfig),
    releaseConfig: () => releaseConfig(),
    async ready() {
      await until(() => h.startup);await h.startup;
      assert.ok(document.getElementById('todoFilterPanel').querySelector('.todo-toolbar'),'真实初始化把待办工具栏移入筛选面板');
      assert.equal(document.querySelector('#paneTodo > .todo-toolbar'),null);
      assert.equal(document.getElementById('paneCalendar').classList.contains('visible'),true);
    }
  };
}

test('手机原生首次启动持久化空配置，未设置账户时不启动同步', async (t) => {
  const m = mobile(t, { holdConfig: true });
  await until(m.waitingConfig);
  assert.equal(m.h.engine, null);
  assert.equal(m.configReady(), false);
  m.releaseConfig();
  await until(m.configReady);
  const config = JSON.parse(m.memory.get('syncConfig'));
  assert.equal(config.enabled, false);
  assert.equal(config.username, '');
  assert.equal(config.password, '');
  assert.ok(Boolean(config.baseUrl) && Boolean(config.folder));
  assert.equal(m.h.engine, null, '新安装不带默认账户，也不访问云端');
});

test('手机已配置账户先等待配置持久化，再启动同步', async (t) => {
  const m = mobile(t, { holdConfig: true, savedConfig: {
    enabled: true, username: 'fixture-user', password: 'fixture-pass', activeInterval: 60000
  } });
  await until(m.waitingConfig);
  assert.equal(m.h.engine, null);
  m.releaseConfig();
  await m.ready();
  assert.equal(m.configReady(), true);
  assert.ok(m.h.engine);
});

test('手机保留个人配置，编辑期间接收远端更新后保存不会误删远端日期', async (t) => {
  const custom = {
    enabled: true, username: 'fixture-user', password: 'fixture-pass',
    baseUrl: 'https://fixture.invalid/dav', folder: 'PersonalCalendar', activeInterval: 60000
  };
  const m = mobile(t, { savedConfig: custom });
  await m.ready();
  const persisted = JSON.parse(m.memory.get('syncConfig'));
  for (const key of Object.keys(custom)) assert.equal(persisted[key] === custom[key], true, `保留个人配置字段 ${key}`);
  assert.ok(persisted.idleInterval > 0, '补全缺省设置');
  const firstDay = m.document.getElementById('daysGrid').children.find((child) => typeof child.onclick === 'function');
  firstDay.onclick();
  m.document.getElementById('editorText').value = '手机未保存草稿';
  await m.h.receive();
  assert.equal(m.h.options.readLegacy().tables.shared.data[remoteKey].text, '远端新增日期');
  assert.equal(m.document.getElementById('editorText').value, '手机未保存草稿');
  assert.equal(m.document.getElementById('editorMask').classList.contains('show'), true);
  await m.document.getElementById('editorSaveBtn').onclick();
  await m.h.engine.syncNow();
  const result = m.h.options.readLegacy().tables.shared.data;
  assert.equal(result[editKey].text, '手机未保存草稿');
  assert.equal(result[editKey].color, 'blue', '未改的颜色采用同步后的最新值');
  assert.deepEqual(clone(result[editKey].tags || []), [], '未改的标签采用同步后的最新值');
  assert.equal(result[remoteKey].text, '远端新增日期');
  m.document.getElementById('editorCancelBtn').onclick();
  assert.equal(m.h.options.readLegacy().tables.shared.data[editKey].text, '手机未保存草稿');
  const listCalls=m.h.listCalls,getCalls=m.h.getCalls;
  await m.ctx.listeners.online();
  assert.equal(m.h.listCalls,listCalls+1,'网络恢复立即轻探查');
  assert.equal(m.h.getCalls,getCalls,'ETag不变时无需重新下载正文');
});


test('手机延后同步的逐项时间先落盘，导出前本地物化不触网且保存后清除ledger',async t=>{
 const m=mobile(t,{savedConfig:{enabled:true,username:'fixture',password:'fixture',activeInterval:60000}});await m.ready();
 const cell=m.document.getElementById('daysGrid').children.find(child=>typeof child.onclick==='function');cell.onclick();m.document.getElementById('editorText').value='需要立即包含在离线备份的修改';await m.document.getElementById('editorSaveBtn').onclick();
 await until(()=>Number(m.memory.get('pendingSyncTimestamp'))>0&&JSON.parse(m.memory.get('pendingLegacyChanges')||'[]').length>0);
 const ledger=JSON.parse(m.memory.get('pendingLegacyChanges'));assert.ok(ledger.some(change=>change.path.join('/')==='tables/shared/days/'+editKey&&change.value.text==='需要立即包含在离线备份的修改'));const requests=[m.h.listCalls,m.h.getCalls];
 const doc=await m.ctx.MobileChronicle.flushLocal();assert.equal(doc.tables.shared.days[editKey].text,'需要立即包含在离线备份的修改');assert.deepEqual([m.h.listCalls,m.h.getCalls],requests);assert.equal(JSON.parse(m.memory.get('syncDoc')).tables.shared.days[editKey].text,'需要立即包含在离线备份的修改');
 await until(()=>m.memory.get('pendingSyncTimestamp')==='0'&&m.memory.get('pendingLegacyChanges')==='[]');
});


test('手机canonical拒写后不清逐项ledger，重试确实落盘后才确认',async t=>{
 const m=mobile(t,{savedConfig:{enabled:true,username:'fixture',password:'fixture',activeInterval:60000}});await m.ready();
 const prefs=m.ctx.Capacitor.Plugins.Preferences,set=prefs.set.bind(prefs);let fail=true;prefs.set=async value=>{if(value.key==='syncDoc'&&fail){fail=false;throw new Error('synthetic disk rejection');}return set(value);};
 // Exercise the legacy bridge directly: current calendar editors now save canonical documents.
 m.ctx.MobileChronicle.getTables().shared.data[editKey].text='拒写后保留的修改';m.ctx.MobileChronicle.saveTables(false);
 await assert.rejects(m.ctx.MobileChronicle.flushLocal(),/尚未保存/);assert.ok(Number(m.memory.get('pendingSyncTimestamp'))>0);assert.ok(JSON.parse(m.memory.get('pendingLegacyChanges')).length>0);
 await m.ctx.MobileChronicle.flushLocal();assert.equal(JSON.parse(m.memory.get('syncDoc')).tables.shared.days[editKey].text,'拒写后保留的修改');await until(()=>m.memory.get('pendingSyncTimestamp')==='0'&&m.memory.get('pendingLegacyChanges')==='[]');
});


test('手机legacy拒写时保留待处理时钟，重试后两份本机状态一致',async t=>{
 const m=mobile(t,{savedConfig:{enabled:true,username:'fixture',password:'fixture',activeInterval:60000}});await m.ready();
 const prefs=m.ctx.Capacitor.Plugins.Preferences,set=prefs.set.bind(prefs);let fail=true;prefs.set=async value=>{if(value.key==='legacyData'&&fail)throw new Error('synthetic legacy rejection');return set(value);};
 m.ctx.MobileChronicle.getTables().shared.data[editKey].text='日历拒写后恢复';m.ctx.MobileChronicle.saveTables(false);
 await assert.rejects(m.ctx.MobileChronicle.flushLocal(),/尚未保存/);assert.ok(Number(m.memory.get('pendingSyncTimestamp'))>0);fail=false;await m.ctx.MobileChronicle.flushLocal();assert.equal(JSON.parse(m.memory.get('legacyData')).tables.shared.data[editKey].text,'日历拒写后恢复');assert.equal(JSON.parse(m.memory.get('syncDoc')).tables.shared.days[editKey].text,'日历拒写后恢复');await until(()=>m.memory.get('pendingSyncTimestamp')==='0');
});


test('原生时间与ledger原子提交暂时失败后可重试，不永久阻塞本机保存',async t=>{
 const m=mobile(t,{savedConfig:{enabled:true,username:'fixture',password:'fixture',activeInterval:60000},nativeRuntime:true});await m.ready();const widget=m.ctx.Capacitor.Plugins.CalendarWidget,write=widget.writeSyncStateBatch;let rejected=false;
 widget.writeSyncStateBatch=async args=>{if(!rejected&&Number(args.values.pendingSyncTimestamp)>0){rejected=true;throw new Error('synthetic atomic state rejection');}return write(args);};
 m.document.getElementById('daysGrid').children.find(child=>typeof child.onclick==='function').onclick();m.document.getElementById('editorText').value='时钟写入失败后重试';await m.document.getElementById('editorSaveBtn').onclick();
 await m.ctx.MobileChronicle.flushLocal();assert.equal(rejected,true);assert.equal(JSON.parse(m.memory.get('syncDoc')).tables.shared.days[editKey].text,'时钟写入失败后重试');assert.equal(JSON.parse(m.memory.get('legacyData')).tables.shared.data[editKey].text,'时钟写入失败后重试');await until(()=>m.memory.get('pendingSyncTimestamp')==='0'&&m.memory.get('pendingLegacyChanges')==='[]');
});


test('关闭同步时legacy暂时拒写可在下次离线导出前恢复，不被旧Promise阻塞',async t=>{
 const m=mobile(t,{savedConfig:{enabled:false,username:'fixture',password:'fixture'}});await until(()=>typeof m.document.getElementById('editorSaveBtn').onclick==='function');const prefs=m.ctx.Capacitor.Plugins.Preferences,set=prefs.set.bind(prefs);let fail=true;prefs.set=async value=>{if(value.key==='legacyData'&&fail)throw new Error('synthetic offline legacy rejection');return set(value);};
 m.document.getElementById('daysGrid').children.find(child=>typeof child.onclick==='function').onclick();m.document.getElementById('editorText').value='离线拒写后仍可导出';await m.document.getElementById('editorSaveBtn').onclick();await assert.rejects(m.ctx.MobileChronicle.flushLocal(),/尚未保存/);fail=false;
 await m.ctx.MobileChronicle.flushLocal();assert.equal(JSON.parse(m.memory.get('legacyData')).tables.shared.data[editKey].text,'离线拒写后仍可导出');assert.equal(JSON.parse(m.memory.get('syncDoc')).tables.shared.days[editKey].text,'离线拒写后仍可导出');assert.equal(m.h.listCalls,0);
});


test('日记关联正文投影不覆盖尚未flush的待办、另一日期、颜色与标签',async t=>{
 const m=mobile(t,{savedConfig:{enabled:true,username:'fixture',password:'fixture',activeInterval:60000}});await m.ready();const Links=require('../shared/calendar-journal');const result=Links.setLinked(m.ctx.MobileChronicle.getDoc(),{tableId:'shared',dateKey:editKey,enabled:true});m.ctx.MobileChronicle.saveDoc(result);await m.h.engine.flushLocal();
 const legacy=m.ctx.MobileChronicle.getTables();legacy.shared.todos.push({id:'pending-task',text:'未flush待办',done:false,createdAt:1});legacy.shared.data[remoteKey]={text:'未flush的另一天',color:'purple'};m.ctx.MobileChronicle.saveTables(false);
 const changed=Model.saveDiaryEntryWithHistory(m.ctx.MobileChronicle.getDoc(),{...clone(m.ctx.MobileChronicle.getDoc().diary.entries[result.id]),id:result.id,content:'日记修改后的格正文'});m.ctx.MobileChronicle.saveDoc(changed);
 assert.equal(legacy.shared.todos[0].text,'未flush待办');assert.equal(legacy.shared.data[remoteKey].text,'未flush的另一天');assert.equal(legacy.shared.data[editKey].text,'日记修改后的格正文');assert.equal(legacy.shared.data[editKey].color,'red');assert.deepEqual(clone(legacy.shared.data[editKey].tags),['草稿标签']);
 await m.h.engine.flushLocal();const doc=m.ctx.MobileChronicle.getDoc();assert.equal(doc.tables.shared.todos['pending-task'].text,'未flush待办');assert.equal(doc.tables.shared.days[remoteKey].text,'未flush的另一天');assert.equal(doc.tables.shared.days[editKey].text,'日记修改后的格正文');
});


test('较晚的日记正文投影不抬日历整格时间，不覆盖远端真正更新的颜色',async t=>{
 const m=mobile(t,{savedConfig:{enabled:true,username:'fixture',password:'fixture',activeInterval:60000}});await m.ready();const Links=require('../shared/calendar-journal'),link=Links.setLinked(m.ctx.MobileChronicle.getDoc(),{tableId:'shared',dateKey:editKey,enabled:true});m.ctx.MobileChronicle.saveDoc(link);await m.h.engine.flushLocal();
 const remote=clone(m.ctx.MobileChronicle.getDoc());remote.tables.shared.days[editKey].color='blue';remote.tables.shared.days[editKey].updatedAt=Model.nextTimestamp();
 const changed=Model.saveDiaryEntryWithHistory(m.ctx.MobileChronicle.getDoc(),{...clone(m.ctx.MobileChronicle.getDoc().diary.entries[link.id]),id:link.id,content:'较晚的日记正文'});assert.equal(Model.mergeDocs([m.ctx.MobileChronicle.getDoc(),remote]).tables.shared.days[editKey].color,'blue');m.ctx.MobileChronicle.saveDoc(changed);m.h.remote=remote;await m.h.engine.syncNow();
 assert.equal(m.ctx.MobileChronicle.getTables().shared.data[editKey].color,'blue');assert.equal(m.ctx.MobileChronicle.getTables().shared.data[editKey].text,'较晚的日记正文');assert.equal(m.ctx.MobileChronicle.getDoc().tables.shared.days[editKey].updatedAt,remote.tables.shared.days[editKey].updatedAt);
});
