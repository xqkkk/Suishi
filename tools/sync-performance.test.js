'use strict';
// 同步与保存的性能回归：合并/规范化的快路径不能改变结果，整理一轮不能反复全量规范化，保存不必等同步的网络往返。
// 全部使用合成数据。
const test = require('node:test'), assert = require('node:assert/strict');
const Model = require('../shared/sync-model'), Engine = require('../shared/sync-engine'), Native = require('../shared/diary-native'), Ledger = require('../shared/calendar-native');
const clone = value => JSON.parse(JSON.stringify(value)), wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const stable = value => Model.stableStringify(value);
let unique = 0;

function synthetic(entries = 40) {
    const tag = 'p' + (++unique) + '-';
    const tables = { t1: { name: 'Daily Routine', data: {}, todoData: { '2026-10-3': [{ id: 'todo_a', text: '甲', done: false, urgent: true, important: false, createdAt: 5 }] }, todos: [{ id: 'todo_b', text: '乙', done: false, urgent: false, important: false, createdAt: 6 }], book: { id: 't1', name: '主表格' } } };
    for (let i = 0; i < 20; i++) tables.t1.data['2026-' + (1 + i % 12) + '-' + (1 + i)] = { text: tag + '格子' + i, color: ['green', '', 'blue'][i % 3] };
    const doc = Model.docFromLegacy(tables, ['生活'], 1000);
    for (let i = 0; i < entries; i++) {
        const day = new Date(2025, 0, 1 + i);
        Model.saveDiaryEntry(doc, { id: tag + 'e' + i, date: day.getFullYear() + '-' + (day.getMonth() + 1) + '-' + day.getDate(), title: i % 2 ? '标题' + i : '', content: tag + '正文'.repeat(20 + i), category: '', tags: i % 3 ? [] : ['生活'], mood: '', images: [],
            details: Native.createDetails({ now: day.getTime(), timeZone: 'Asia/Shanghai', device: { name: 'Synthetic' }, ...(i % 3 ? {} : { location: { address: '合成地址' + i, lat: 30, lon: 120 } }) }) });
    }
    for (const key of ['2026-01-01', '2026-02-02', '2026-03-03']) Model.saveCellMetadata(doc, 't1', key, { createdAt: 1700000000000, device: { name: 'Synthetic' }, location: { address: tag + '地点' } });
    return { doc: Model.normalizeDoc(doc), tag };
}
function shuffledKeys(value, seed = 7) {
    if (Array.isArray(value)) return value.map(item => shuffledKeys(item, seed));
    if (value === null || typeof value !== 'object') return value;
    const keys = Object.keys(value); let s = seed;
    for (let i = keys.length - 1; i > 0; i--) { s = (s * 1664525 + 1013904223) >>> 0; const j = s % (i + 1); [keys[i], keys[j]] = [keys[j], keys[i]]; }
    return Object.fromEntries(keys.map(key => [key, shuffledKeys(value[key], seed + 1)]));
}

test('日记规范化缓存按内容识别：换一批对象、换键顺序都命中，只有改过的那条重算', () => {
    const { doc, tag } = synthetic(30), count = Object.keys(doc.diary.entries).length;
    Model.normalizeDoc(doc);
    const before = Model.readCacheStats().misses;
    const copies = [clone(doc), JSON.parse(stable(doc)), shuffledKeys(doc), structuredClone(doc)];
    for (const copy of copies) assert.equal(stable(Model.normalizeDoc(copy)), stable(doc), '规范化结果与对象形态无关');
    assert.equal(Model.readCacheStats().misses, before, '内容没变的日记不重新规范化');
    const edited = clone(doc); edited.diary.entries[tag + 'e3'].title = '改过'; edited.diary.entries[tag + 'e3'].updatedAt += 1;
    Model.normalizeDoc(edited);
    assert.equal(Model.readCacheStats().misses, before + 1, '只重算改过的一条');
    assert.ok(count >= 30);
});

test('合并幂等且与顺序无关；相同条目走快路径后结果不变，输入文档不被改写', () => {
    const { doc, tag } = synthetic(30), other = clone(doc);
    Model.saveDiaryEntry(other, { ...Model.listDiaryEntries(other).find(entry => entry.id === tag + 'e5'), id: tag + 'e5', content: '另一台设备改过的正文' });
    Model.trashDiaryEntry(other, tag + 'e7');
    other.tables.t1.days['2026-4-4'] = { text: '另一台设备的格子', color: '', tags: [], updatedAt: 1999999999999 };
    Model.saveCellMetadata(other, 't1', '2026-02-02', { location: { address: '改过的地点' } });
    const otherDoc = Model.normalizeDoc(other);
    assert.equal(stable(Model.mergeDocs([doc, doc])), stable(doc), '文档与自身合并仍是自身');
    assert.equal(stable(Model.mergeDocs([doc, clone(doc), shuffledKeys(doc)])), stable(doc));
    const merged = stable(Model.mergeDocs([doc, otherDoc]));
    assert.equal(stable(Model.mergeDocs([otherDoc, doc])), merged, '与合并顺序无关');
    assert.equal(stable(Model.mergeDocs([doc, otherDoc, doc, otherDoc])), merged);
    assert.equal(JSON.parse(merged).diary.entries[tag + 'e5'].content.includes('另一台设备改过的正文'), true);
    // 已规范化的文档可以免去再规范化，结果必须一致，且不改动传入的文档。
    const snapshot = [stable(doc), stable(otherDoc)];
    assert.equal(stable(Model.mergeDocs([doc, otherDoc], { normalized: true })), merged);
    assert.equal(stable(Model.mergeDocs([doc, otherDoc], { normalized: [true, false] })), merged);
    assert.equal(stable(Model.mergeDocs([otherDoc, clone(doc)], { normalized: [true, false] })), merged);
    assert.deepEqual([stable(doc), stable(otherDoc)], snapshot, '标记为已规范化的输入不能被改写');
    assert.equal(stable(Model.docToLegacy(doc, { normalized: true })), stable(Model.docToLegacy(doc)));
    assert.equal(stable(Ledger.mergeLedgers(doc.calendarMetadata, otherDoc.calendarMetadata, { normalized: true })), stable(Ledger.mergeLedgers(doc.calendarMetadata, otherDoc.calendarMetadata)));
    assert.deepEqual([stable(doc), stable(otherDoc)], snapshot);
});

test('整理一轮只完整规范化一遍：改一个格子或收到一个远端补丁，不会把全部日记重算好几遍', async () => {
    const { doc } = synthetic(120), count = Object.keys(doc.diary.entries).length, cloudBase = stable(doc);
    const legacy = Model.docToLegacy(doc), edited = clone(legacy);
    edited.tables.t1.data['2027-1-1'] = { text: '新格子', color: 'blue' };
    const change = [{ path: ['tables', 't1', 'days', '2027-1-1'], value: { text: '新格子', color: 'blue', tags: [] }, timestamp: Date.now() }];
    const request = extra => ({ incremental: true, cloudBase, localDocs: [clone(doc)], legacy: clone(edited), legacyChanges: change, legacyChangesComplete: true, remoteDocs: [], remoteNames: [], deviceId: 'perf', purgeTombstones: false, ...extra });
    let before = Model.readCacheStats().misses;
    const pushed = await Engine.reconcileDocs(request());
    assert.equal(pushed.doc.tables.t1.days['2027-1-1'].text, '新格子');
    assert.ok(pushed.publication, '本机改动生成增量');
    assert.equal(pushed.publication.targetCloud, pushed.serializedDoc, '发布后的云端基线就是本轮序列化结果');
    assert.ok(Model.readCacheStats().misses - before <= 2, '内容没变的日记全部命中缓存');
    const patch = { version: 2, tables: { t1: { name: 'Daily Routine', order: 0, updatedAt: 1, days: { '2027-2-2': { text: '远端格子', color: '', tags: [], updatedAt: Date.now() } }, todos: {}, dayTodos: {} } } };
    before = Model.readCacheStats().misses;
    const pulled = await Engine.reconcileDocs(request({ legacy: clone(legacy), legacyChanges: [], remoteDocs: [patch], remoteNames: ['device-other-change-1.json'] }));
    assert.equal(pulled.doc.tables.t1.days['2027-2-2'].text, '远端格子');
    assert.ok(Model.readCacheStats().misses - before <= 2);
    assert.equal(Object.keys(pulled.doc.diary.entries).length, count);
    // 没有待并入的本机改动时，结果就是原文档。
    const idle = await Engine.reconcileDocs(request({ localOnly: true, legacy: clone(legacy), legacyChanges: [] }));
    assert.equal(idle.serializedDoc, stable(doc));
});

function harness(t, config = {}) {
    const state = { doc: Model.docFromLegacy({ table: { name: 'Synthetic', data: {}, todoData: {}, todos: [] } }, [], 100), revision: 0, files: new Map(), counter: 0, gate: null, lists: 0, workers: 0 };
    state.legacy = Model.docToLegacy(state.doc);
    state.files.set('device-local.json', { etag: 'v0', content: JSON.stringify({ doc: state.doc }) });
    const client = { ensureFolder: async () => {}, list: async () => { state.lists++; if (state.gate) await state.gate; return [...state.files].map(([name, file]) => ({ name, etag: file.etag, size: file.content.length })); },
        get: async (name, etag) => { const file = state.files.get(name); if (!file) return { status: 404 }; if (etag === file.etag) return { status: 304, etag }; return { status: 200, etag: file.etag, content: file.content }; },
        put: async (name, content) => { const etag = 'v' + (++state.counter); state.files.set(name, { etag, content }); return { etag }; } };
    const engine = Engine.create({ deviceId: 'local', webdav: client, activeInterval: 60000, idleInterval: 120000, pushDebounceMs: 60000, resumeThrottleMs: 0,
        getLocalRevision: () => state.revision, loadLocalDoc: () => clone(state.doc), readLegacy: () => clone(state.legacy),
        saveLocalDoc: doc => { state.doc = clone(doc); }, writeLegacy: legacy => { state.legacy = clone(legacy); },
        reconcileAsync: async request => { state.workers++; return Engine.reconcileDocs(request); }, ...config });
    t.after(() => engine.stop());
    return { engine, state };
}
const settled = (promise, ms = 150) => Promise.race([promise.then(() => true), wait(ms).then(() => false)]);

test('保存不等同步的网络往返：没有待并入的改动时 flushLocal 立即返回', async t => {
    const { engine, state } = harness(t);
    await engine.start();
    // 先做一次真实改动并同步完，之后引擎处于“无待处理改动”的状态。
    Model.saveDiaryEntry(state.doc, { id: 'note', date: '2026-10-2', title: 'n', content: '合成' }); state.revision++; engine.notifyLocalChange();
    await engine.syncNow();
    let release; state.gate = new Promise(resolve => { release = resolve; });
    const flight = engine.syncNow();              // 检查请求挂在网络上
    assert.equal(await settled(engine.flushLocal()), true, '不必等这次网络检查结束');
    release(); state.gate = null; await flight;
});

test('连续保存日历格：改动已写进本机文档时，保存前不再整理也不等待；没写进文档的改动仍先整理', async t => {
    const { engine, state } = harness(t);
    await engine.start();
    state.legacy.tables.table.data['2026-10-1'] = { text: '第一格', color: 'blue' }; state.revision++; engine.notifyLocalChange();
    await engine.flushLocal();                    // 首次整理：之后修改账本完整可用
    assert.equal(state.doc.tables.table.days['2026-10-1'].text, '第一格');
    // 模拟日历格保存：界面数据和文档在同一次事务里写入，再通知引擎。
    const saveCell = (key, text) => { state.legacy.tables.table.data[key] = { text, color: '' }; state.doc.tables.table.days[key] = { text, color: '', tags: [], updatedAt: Model.nextTimestamp() }; state.revision++; engine.notifyLocalChange(); };
    saveCell('2026-10-2', '第二格');
    let workers = state.workers;
    let release; state.gate = new Promise(resolve => { release = resolve; });
    const flight = engine.syncNow();              // 同时有一次同步正卡在网络上
    assert.equal(await settled(engine.flushLocal({ forSave: true })), true, '改动已在文档里：不等待');
    assert.equal(state.workers, workers, '也不额外整理');
    release(); state.gate = null; await flight;
    assert.equal(state.doc.tables.table.days['2026-10-2'].text, '第二格', '稍后的同步照常处理这条改动');
    // 只改了界面数据（例如勾选待办）、文档里还没有：保存前必须先整理。
    state.legacy.tables.table.todos.push({ id: 'todo_x', text: '只在界面里的待办', done: false, urgent: false, important: false, createdAt: 9 }); state.revision++; engine.notifyLocalChange();
    workers = state.workers;
    await engine.flushLocal({ forSave: true });
    assert.ok(state.workers > workers, '未写进文档的改动仍先整理');
    assert.equal(Object.values(state.doc.tables.table.todos).some(item => item.text === '只在界面里的待办'), true);
    // 导出、备份不带 forSave：即使改动已在文档里，也先整理完（清掉账本）再返回。
    saveCell('2026-10-3', '第三格'); workers = state.workers;
    await engine.flushLocal();
    assert.ok(state.workers > workers);
});

test('刚有改动后前台检查更勤，过了这段时间恢复原来的节奏', async t => {
    const lists = async config => {
        const { engine, state } = harness(t, { activeInterval: 900, pushDebounceMs: 10, ...config });
        await engine.start();
        Model.saveDiaryEntry(state.doc, { id: 'burst', date: '2026-10-2', title: 'b', content: '合成改动' }); state.revision++; engine.notifyLocalChange();
        await wait(120);                           // 去抖后上传完成，记为“刚有改动”
        const start = state.lists; await wait(1250); const during = state.lists - start;
        engine.stop(); return during;
    };
    const [burst, steady] = await Promise.all([lists({ activityWindowMs: 5000, activityMinIntervalMs: 100 }), lists({ activityWindowMs: 0 })]);
    assert.ok(burst >= 3, '活跃期内每 300 毫秒左右检查一次，实际 ' + burst);
    assert.ok(steady <= 2, '没有活跃加速时按 900 毫秒的节奏，实际 ' + steady);
});

// ---- 请求额度：定时检查不能把真正的上传下载挤到“等几分钟” ----
const Budget = require('../shared/sync-request-budget');

test('请求额度：目录检查最多用 130 个名额，上传下载还能用到 180；名额过期后检查自动恢复', () => {
    let now = 1800000000000; const state = Budget.normalize({}, now);
    for (let i = 0; i < Budget.POLL_LIMIT; i++) { assert.equal(Budget.admission(state, now, true, true).deferred, undefined); Budget.reserve(state, now, true); now += 1000; }
    const poll = Budget.admission(state, now, true, true);
    assert.equal(poll.deferred, true); assert.equal(poll.reason, 'request-budget');
    assert.equal(poll.retryAt, state.requests[0] + Budget.WINDOW_MS + 1000, '最早的请求过期后恢复检查');
    for (let i = Budget.POLL_LIMIT; i < Budget.LIMIT; i++) { assert.equal(Budget.admission(state, now, true, false).deferred, undefined, '上传下载仍可进行'); Budget.reserve(state, now, true); now += 1000; }
    assert.equal(Budget.admission(state, now, true, false).deferred, true, '总额度用尽后一起等待');
    const later = Budget.normalize(state, state.requests[0] + Budget.WINDOW_MS + 60000);
    assert.equal(Budget.admission(later, state.requests[0] + Budget.WINDOW_MS + 60000, true, false).deferred, undefined);
    assert.equal(Budget.isPoll('propfind'), true); assert.equal(Budget.isPoll('PUT'), false);
});

function incrementalHarness(t) {
    const base = Model.docFromLegacy({ a: { name: 'Synthetic', data: { '2026-10-9': { text: 'Initial', color: 'blue' } }, todos: [], todoData: {} } }, [], 100);
    const files = new Map(), state = { doc: clone(base), legacy: Model.docToLegacy(base), rev: 0, lists: 0, puts: [], deferList: false };
    let count = 0;
    const add = (name, doc) => { const content = JSON.stringify({ version: 2, doc }), etag = 'v' + (++count); files.set(name, { content, etag, etagRaw: '"' + etag + '"' }); };
    add('device-old.json', base);
    const client = { listLimit: null, ensureFolder: async () => {},
        list: async () => { state.lists++; if (state.deferList) throw Budget.deferred({ retryAt: Date.now() + 420000, reason: 'request-budget', httpStatus: 0 }); return [...files].map(([name, file]) => ({ name, etag: file.etag, etagRaw: file.etagRaw, size: file.content.length })); },
        get: async (name, etag) => { const file = files.get(name); if (!file) return { status: 404 }; if (etag && etag === file.etag) return { status: 304, etag }; return { status: 200, content: file.content, etag: file.etag, etagRaw: file.etagRaw }; },
        put: async (name, content) => { state.puts.push(name); const etag = 'v' + (++count); files.set(name, { content, etag, etagRaw: '"' + etag + '"' }); return { etag, etagRaw: '"' + etag + '"' }; },
        remove: async name => { files.delete(name); return { status: 204 }; } };
    const engine = Engine.create({ incremental: true, deviceId: 'local', webdav: client, getLocalRevision: () => state.rev, loadLocalDoc: () => state.doc, readLegacy: () => state.legacy,
        saveLocalDoc: doc => { state.doc = clone(doc); }, writeLegacy: legacy => { state.legacy = clone(legacy); }, activeInterval: 60000, idleInterval: 120000, pushDebounceMs: 60000, resumeThrottleMs: 0 });
    t.after(() => engine.stop());
    const edit = text => { state.legacy.tables.a.data['2026-10-9'].text = text; state.rev++; engine.notifyLocalChange(); };
    return { engine, state, files, edit };
}

test('检查被额度推迟时，本机改动照样整理并上传；额度恢复后正常检查，不重复上传', async t => {
    const h = incrementalHarness(t);
    await h.engine.start();
    assert.equal(h.engine.status().state, 'ok'); assert.equal(h.state.puts.length, 0);
    h.state.deferList = true;
    h.edit('额度紧张时的修改');
    await h.engine.syncNow();
    assert.equal(h.engine.status().state, 'deferred', '检查仍显示稍后继续');
    assert.equal(h.state.puts.length, 1, '但本机改动已经上传');
    assert.match(h.state.puts[0], /^device-local-change-[a-f0-9]{64}\.json$/);
    const uploaded = JSON.parse(h.files.get(h.state.puts[0]).content).doc;
    assert.equal(uploaded.tables.a.days['2026-10-9'].text, '额度紧张时的修改');
    h.edit('第二次修改');
    await h.engine.syncNow();
    assert.equal(h.state.puts.length, 2, '推迟期间的后续改动也能上传');
    h.state.deferList = false;
    // 推迟到期前不再发检查请求；这里直接把推迟清掉后再同步一次。
    const lists = h.state.lists; await h.engine.syncNow(); assert.equal(h.state.lists, lists, '推迟期内不重复发检查');
});

test('刚有改动后的加查有上限：每次改动后最多 3 次，持续改动也不会一直高频检查', async t => {
    const { engine, state } = harness(t, { activeInterval: 600, pushDebounceMs: 10, activityWindowMs: 60000, activityMinIntervalMs: 60 });
    await engine.start();
    Model.saveDiaryEntry(state.doc, { id: 'cap', date: '2026-10-2', title: 'c', content: '合成改动' }); state.revision++; engine.notifyLocalChange();
    await wait(100);
    const start = state.lists; await wait(1500);
    const during = state.lists - start;
    // 3 次加查（每 200 毫秒）后回到 600 毫秒的节奏：1.5 秒内约 3 + 1～2 次；若不设上限会有 7 次以上。
    assert.ok(during >= 3 && during <= 6, '实际 ' + during);
});

// ---- 2.43.0：序列化快路径、校验值复用、后台线程里“记住上一次见过的记录” ----
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
/** 旧的逐层实现，作为对照：快路径的结果必须与它逐字相同。 */
function referenceStable(value) {
    if (Array.isArray(value)) return '[' + value.map(referenceStable).join(',') + ']';
    if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + referenceStable(value[key])).join(',') + '}';
    return JSON.stringify(value === undefined ? null : value);
}
/** 像后台线程那样，把同步内核装进一个独立的运行环境；privateCaches 为真时启用线程专用缓存。 */
function isolatedEngine(privateCaches) {
    const context = vm.createContext({ console, TextEncoder, TextDecoder, crypto: require('node:crypto').webcrypto, structuredClone, setTimeout, clearTimeout, Intl, Date, Buffer });
    for (const name of ['diary-import-source.js', 'diary-native.js', 'calendar-journal.js', 'calendar-native.js', 'sync-plan.js', 'sync-model.js', 'sync-delta.js', 'sync-engine.js'])
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared', name), 'utf8'), context, { filename: name });
    // adopt：把数据变成这个运行环境自己的对象（真实的后台线程收到的消息就是这样）；外面环境建的对象原型不同，会被当作“不是普通对象”而不走缓存。
    const api = { Engine: vm.runInContext('CalendarSyncEngine', context), Model: vm.runInContext('CalendarSyncModel', context), context, adopt: vm.runInContext('(text => JSON.parse(text))', context) };
    const adopt = api.adopt; api.adopt = value => adopt(JSON.stringify(value));
    if (privateCaches) api.Engine.enablePrivateCaches();
    return api;
}

test('序列化快路径：键已排好序时直接用原生序列化，结果与逐层实现逐字相同；不满足条件的输入仍走原路', () => {
    const sorted = { a: 1, b: { c: [1, 'x', null, true, { d: 1, e: '合成😀 "\\' }], f: -0, g: 1e21 }, z: [] };
    const nullProto = Object.assign(Object.create(null), { a: 1, b: 2 });
    const cases = [sorted, shuffledKeys(sorted), nullProto, [], {}, [[]], null, 'text', 3, true,
        { 2: 'b', 10: 'a', 1: 'c' },                       // 数字样的键：对象里按数值排，排序后按字典序
        { a: undefined, b: 1 }, [undefined, 1], { a: [undefined] },   // undefined：对象里写成 null
        { a: NaN, b: Infinity, c: -Infinity },
        { a: new Date(0), b: 1 }, { a: new Map([[1, 2]]) },  // 非普通对象：按没有可枚举键的对象处理
        { a: { toJSON() { return 'custom'; } } }, { toJSON: 'not a function', a: 1 },
        { '': 1, ' ': 2, 'a\u0000': 3, '😀': 4, é: 5 }, { b: { y: 1, x: 2 }, a: 1 }, { a: { x: 1, y: { q: 1, p: 2 } } }];
    for (const value of cases) assert.equal(Model.stableStringify(value), referenceStable(value));
    for (const { doc } of [synthetic(12), synthetic(3)]) for (const value of [doc, shuffledKeys(doc), clone(doc), JSON.parse(stable(doc))])
        assert.equal(Model.stableStringify(value), referenceStable(value));
    assert.equal(Model.stableStringify(undefined), 'null');
    // 稀疏数组不满足条件（空位读出来是 undefined），不能走快路径。
    const sparse = [1, , 3]; assert.equal(Model.stableStringify({ a: sparse }), referenceStable({ a: sparse }));
});

test('规范化后的日记条目键名有序：内容与未缓存的结果相同，且能直接用原生序列化', () => {
    const { doc } = synthetic(10), shuffled = shuffledKeys(doc), normalized = Model.normalizeDoc(shuffled);
    for (const entry of Object.values(normalized.diary.entries)) assert.equal(JSON.stringify(entry), referenceStable(entry), '缓存取出的条目各层键名已排好序');
    assert.equal(stable(normalized), stable(Model.normalizeDoc(doc)));
    assert.equal(stable(Model.normalizeDoc(normalized)), stable(normalized), '再规范化一遍结果不变');
});

test('后台线程专用缓存：一串修改之后每一步的结果都与不启用时逐字相同，请求不被改写', async () => {
    const plain = isolatedEngine(false), cached = isolatedEngine(true), { doc: base, tag } = synthetic(30);
    let localA = clone(base), localB = clone(base), cloudA = null, cloudB = null;const stamp = 5000000000000;
    const legacyOf = (api, doc) => api.Engine.snapshotLegacy(api.Model.docToLegacy(api.Model.normalizeDoc(api.adopt(doc))));
    let legacyA = clone(legacyOf(plain, base)), legacyB = clone(legacyOf(cached, base));
    const steps = [
        { mode: 'local' }, { mode: 'full' }, { mode: 'full' },
        { mode: 'local', edit: doc => { doc.diary.entries[tag + 'e3'].title = '改标题'; doc.diary.entries[tag + 'e3'].updatedAt = stamp + 1; } },
        { mode: 'full', cell: ['2027-1-1', { text: '新格子', color: 'blue', tags: [] }] },
        { mode: 'full', edit: doc => { delete doc.diary.entries[tag + 'e5']; doc.diary.entries[tag + 'new'] = { date: '2027-1-2', title: '新', content: '新日记', tags: [], images: [], createdAt: stamp + 2, updatedAt: stamp + 3 }; } },
        { mode: 'full', remote: { version: 2, tables: {}, diary: { entries: { [tag + 'e7']: { ...clone(base.diary.entries[tag + 'e7']), title: '别的设备改的', updatedAt: 6000000000000 } } } } },
        { mode: 'local', edit: doc => { doc.calendarMetadata.t1['2026-1-1'].updatedAt = stamp + 4; doc.calendarMetadata.t1['2026-1-1'].sources = [{ id: 'src', snapshot: { content: '合成来源' }, importedAt: stamp + 5 }]; }, shuffle: true },
        { mode: 'plain' }, { mode: 'full', cell: ['2027-1-1', null] }, { mode: 'full' }
    ];
    for (const [index, step] of steps.entries()) {
        const run = async (api, local, legacy, cloudBase) => {
            if (step.edit) step.edit(local);
            if (step.shuffle) local = shuffledKeys(local, 11 + index);
            const changes = [];
            if (step.cell) { const [day, value] = step.cell; legacy.tables.t1.data = { ...legacy.tables.t1.data }; if (value) legacy.tables.t1.data[day] = { text: value.text, color: value.color, tags: [] }; else delete legacy.tables.t1.data[day]; changes.push({ path: ['tables', 't1', 'days', day], value, timestamp: 5500000000000 + index }); }
            const incremental = step.mode !== 'plain', localOnly = step.mode === 'local', remotes = step.remote && !localOnly ? [structuredClone(step.remote)] : [];
            const request = api.adopt({ incremental, localOnly, cloudEmpty: incremental && !localOnly && cloudBase === null && !remotes.length, cloudBase, localDocs: [local], legacy, legacyChanges: changes, legacyChangesComplete: true,
                remoteDocs: remotes, remoteNames: remotes.map(() => 'device-other-change-' + index + '.json'), deviceId: 'dev', now: 5600000000000 + index, localChangeTimestamp: 5500000000000 + index, purgeTombstones: true, baseFingerprint: null });
            const before = JSON.stringify(request), result = await api.Engine.reconcileDocs(request);
            assert.equal(JSON.stringify(request), before, '请求不被改写（第 ' + index + ' 步）');
            return result;
        };
        const a = await run(plain, localA, legacyA, cloudA), b = await run(cached, localB, legacyB, cloudB);
        for (const key of ['serializedDoc', 'fingerprint', 'payload', 'cloudSerialized', 'cloudFingerprint', 'ownFingerprint', 'legacyChanged', 'changed'])
            assert.equal(b[key], a[key], key + ' 第 ' + index + ' 步');
        assert.equal(JSON.stringify(b.sectionFingerprints), JSON.stringify(a.sectionFingerprints));
        assert.equal(referenceStable(b.legacy), referenceStable(a.legacy)); assert.equal(referenceStable(b.doc), referenceStable(a.doc));
        assert.equal(referenceStable(b.publication || null), referenceStable(a.publication || null));
        localA = clone(a.doc); localB = clone(b.doc); legacyA = clone(a.legacy); legacyB = clone(b.legacy);
        if (step.mode === 'full') { cloudA = a.publication ? a.publication.targetCloud : a.cloudSerialized; cloudB = b.publication ? b.publication.targetCloud : b.cloudSerialized; }
    }
});

test('后台线程专用缓存：没变的记录直接复用同一个冻结对象，改过的那条重新处理；想就地修改会立刻报错', async () => {
    const isolated = isolatedEngine(true), Private = isolated.Engine, { doc: base, tag } = synthetic(20);
    const request = local => isolated.adopt({ incremental: true, localOnly: true, localDocs: [local], legacy: null, legacyChanges: [], legacyChangesComplete: true, deviceId: 'dev', now: 1, localChangeTimestamp: 1, baseFingerprint: null });
    const first = await Private.reconcileDocs(request(base)), second = await Private.reconcileDocs(request(base));
    const ids = Object.keys(first.doc.diary.entries);
    assert.ok(ids.length >= 20);
    for (const id of ids) assert.equal(second.doc.diary.entries[id], first.doc.diary.entries[id], '内容没变：复用同一个对象');
    for (const date of Object.keys(first.doc.calendarMetadata.t1)) assert.equal(second.doc.calendarMetadata.t1[date], first.doc.calendarMetadata.t1[date]);
    assert.ok(Object.isFrozen(first.doc.diary.entries[ids[0]]) && Object.isFrozen(first.doc.diary.entries[ids[0]].tags));
    // （对象来自另一个运行环境，按错误信息判断。）
    assert.throws(() => { first.doc.diary.entries[ids[0]].title = '想改缓存'; }, /read only|Cannot assign/);
    assert.throws(() => { first.doc.diary.entries[ids[0]].tags.push('x'); }, /not extensible|Cannot add/);
    // 改一条：只有它换成新对象，内容是新的；其余仍是原来的对象。
    const edited = clone(base); edited.diary.entries[tag + 'e4'].title = '改过'; edited.diary.entries[tag + 'e4'].updatedAt = 9000000000000;
    const third = await Private.reconcileDocs(request(edited));
    assert.notEqual(third.doc.diary.entries[tag + 'e4'], first.doc.diary.entries[tag + 'e4']); assert.equal(third.doc.diary.entries[tag + 'e4'].title, '改过');
    for (const id of ids) if (id !== tag + 'e4') assert.equal(third.doc.diary.entries[id], first.doc.diary.entries[id]);
    assert.notEqual(third.serializedDoc, first.serializedDoc); assert.notEqual(third.sectionFingerprints.diary, first.sectionFingerprints.diary);
    assert.equal(third.sectionFingerprints.calendarMetadata, first.sectionFingerprints.calendarMetadata);
    // 再送回原来的内容：结果回到最初那份。
    const fourth = await Private.reconcileDocs(request(base));
    assert.equal(fourth.serializedDoc, first.serializedDoc); assert.equal(fourth.fingerprint, first.fingerprint);
    // 主线程直接使用（不启用）时，结果是各自独立的可修改对象，行为与以前一样。
    const mine = Model.normalizeDoc(clone(base)), again = Model.normalizeDoc(clone(base));
    assert.notEqual(mine.diary.entries[ids[0]], again.diary.entries[ids[0]]); assert.equal(Object.isFrozen(mine.diary.entries[ids[0]]), false);
});

test('后台线程不把重复的大段文本传回界面：云端基线没变、发布后的基线等于文档文本时只打记号，界面一侧还原后与完整结果相同', async () => {
    // 用假的 Worker 把 sync-worker.js 和 sync-worker-client.js 接起来；消息用 structuredClone 模拟跨线程复制。
    const workerContext = vm.createContext({ console, TextEncoder, TextDecoder, crypto: require('node:crypto').webcrypto, structuredClone, setTimeout, clearTimeout, Intl, Date, Buffer });
    const posted = [];
    workerContext.self = workerContext; workerContext.postMessage = message => posted.push(structuredClone(message));
    workerContext.importScripts = (...names) => { for (const name of names) vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared', name), 'utf8'), workerContext, { filename: name }); };
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared/sync-worker.js'), 'utf8'), workerContext, { filename: 'sync-worker.js' });
    class FakeWorker { postMessage(message) { const before = posted.length; workerContext.onmessage({ data: structuredClone(message) }); const poll = () => posted.length > before ? this.onmessage({ data: structuredClone(posted[posted.length - 1]) }) : setTimeout(poll, 1); poll(); } terminate() {} }
    const clientRoot = { Worker: FakeWorker, setTimeout, clearTimeout, URL };
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared/sync-worker-client.js'), 'utf8'), vm.createContext(Object.assign(clientRoot, { globalThis: clientRoot })), { filename: 'sync-worker-client.js' });
    const client = clientRoot.CalendarSyncWorker.create({ url: 'memory://sync-worker.js', idleMs: 100000 });
    const { doc } = synthetic(10);
    // 云端基线总是引擎上一轮自己给出的文本：先跑一轮“云端还是空的”，把它发布的结果当作基线。
    const seed = await client.reconcile({ incremental: true, localOnly: false, cloudEmpty: true, cloudBase: null, localDocs: [clone(doc)], legacy: null, legacyChanges: [], legacyChangesComplete: true, remoteDocs: [], remoteNames: [], deviceId: 'dev', now: 1, localChangeTimestamp: 1, baseFingerprint: null });
    const cloudBase = seed.publication.targetCloud; assert.equal(cloudBase, seed.serializedDoc); assert.equal(posted[posted.length - 1].result.publication.targetCloud, null);
    const base = { incremental: true, localOnly: false, cloudEmpty: false, cloudBase, localDocs: [clone(seed.doc)], legacy: null, legacyChanges: [], legacyChangesComplete: true, remoteDocs: [], remoteNames: [], deviceId: 'dev', now: 1, localChangeTimestamp: 1, baseFingerprint: null };
    const unchanged = await client.reconcile(base);
    assert.equal(posted[posted.length - 1].result.cloudSerialized, null, '云端基线没变：不传回');
    assert.equal(unchanged.cloudSerialized, cloudBase); assert.equal(unchanged.publication, null); assert.equal('__same' in unchanged, false);
    const edited = clone(seed.doc), id = Object.keys(edited.diary.entries)[0]; edited.diary.entries[id].title = '有改动要发布'; edited.diary.entries[id].updatedAt = 9100000000000;
    const changed = await client.reconcile({ ...base, localDocs: [edited] });
    const wire = posted[posted.length - 1].result;
    assert.equal(wire.publication.targetCloud, null, '发布后的基线就是文档文本：不重复传'); assert.equal(wire.cloudSerialized, null);
    assert.equal(changed.publication.targetCloud, changed.serializedDoc); assert.equal(changed.cloudSerialized, cloudBase);
    const fresh = isolatedEngine(false), direct = await fresh.Engine.reconcileDocs(fresh.adopt({ ...base, localDocs: [edited] }));
    for (const key of ['serializedDoc', 'fingerprint', 'cloudSerialized', 'cloudFingerprint']) assert.equal(changed[key], direct[key], key);
    assert.equal(referenceStable(changed.publication), referenceStable(direct.publication));
    client.dispose();
});
