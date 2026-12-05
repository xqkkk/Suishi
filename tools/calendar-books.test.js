// 表格与页面（单表格多页）：共用模块、一次性整理、同步字段 book 的合并与增量。全部使用合成数据。
const test = require('node:test');
const assert = require('node:assert/strict');
const Books = require('../shared/calendar-books.js');
const Model = require('../shared/sync-model.js');
const Delta = require('../shared/sync-delta.js');
const Engine = require('../shared/sync-engine.js');

const todo = (id, text, extra = {}) => ({ id, text, done: false, urgent: false, important: false, createdAt: 1700000000000, ...extra });
function fixture() {
    return {
        routine: { name: 'Daily Routine', data: { '2026-11-1': { color: 'green', text: '早起' } },
            todoData: { '2026-11-10': [todo('d1', '准备材料', { important: true })], '2026-11-18': [todo('d2', '交作业')] },
            todos: [todo('t1', '读论文'), todo('t2', '打电话', { done: true })] },
        blank: { name: 'Blank', data: {}, todoData: {}, todos: [] },
        old: { name: 'Todo Calendar', archived: true, data: { '2026-1-1': { color: '', text: '旧' } }, todoData: {}, todos: [] }
    };
}
const clone = value => JSON.parse(JSON.stringify(value));

test('没有 book 的页面单独成表；表格按第一页的位置排序，全部归档的表格算已归档', () => {
    const tables = fixture();
    assert.deepEqual(Books.bookOf(tables, 'blank'), { id: 'blank', name: 'Blank', explicit: false });
    assert.deepEqual(Books.list(tables).map(book => book.id), ['routine', 'blank']);
    const all = Books.list(tables, { includeArchived: true });
    assert.deepEqual(all.map(book => [book.id, book.archived]), [['routine', false], ['blank', false], ['old', true]]);
    assert.equal(Books.label(tables, 'blank'), 'Blank');
    assert.equal(Books.bookOf(tables, 'missing'), null);
});

test('一次性整理：Daily Routine → 主表格两页，带日期待办和普通待办全部移到“待办”页，内容不丢', () => {
    const tables = fixture(), before = clone(tables);
    const result = Books.migrateRoutine(tables, { currentId: 'routine', page: 'todo' });
    assert.equal(result.changed, true);
    assert.equal(result.todoPageId, 'routine-todo');
    assert.equal(result.currentId, 'routine-todo', '原来停在待办页的，当前页改为新的待办页');
    assert.deepEqual(Object.keys(tables), ['routine', 'routine-todo', 'blank', 'old'], '新页面紧跟在原页面后面');
    assert.deepEqual(tables.routine.book, { id: 'routine', name: '主表格' });
    assert.deepEqual(tables['routine-todo'].book, { id: 'routine', name: '主表格' });
    assert.equal(tables.routine.name, 'Daily Routine');
    assert.equal(tables['routine-todo'].name, '待办');
    assert.deepEqual(tables.routine.data, before.routine.data, '格子内容原样保留');
    assert.deepEqual(tables.routine.todoData, {});
    assert.deepEqual(tables.routine.todos, []);
    assert.deepEqual(tables['routine-todo'].todoData, before.routine.todoData);
    assert.deepEqual(tables['routine-todo'].todos, before.routine.todos);
    assert.deepEqual(tables.blank, before.blank, '其它表格不动');
    assert.deepEqual(tables.old, before.old);
    const books = Books.list(tables);
    assert.deepEqual(books.map(book => [book.name, book.visible]), [['主表格', ['routine', 'routine-todo']], ['Blank', ['blank']]]);
    assert.equal(Books.label(tables, 'routine-todo'), '主表格 · 待办');
});

test('整理只做一次；停在日历页时当前页不变；已归档或改过名的表不整理', () => {
    const tables = fixture();
    assert.equal(Books.migrateRoutine(tables, { currentId: 'routine', page: 'calendar' }).currentId, 'routine');
    const after = clone(tables);
    assert.equal(Books.migrateRoutine(tables, { currentId: 'routine', page: 'todo' }).changed, false, '已写入 book 后不再整理');
    assert.deepEqual(tables, after);
    const archived = fixture(); archived.routine.archived = true;
    assert.equal(Books.migrateRoutine(archived).changed, false);
    const renamed = fixture(); renamed.routine.name = '日常';
    assert.equal(Books.migrateRoutine(renamed).changed, false);
});

test('“待办”页已存在但 book 丢失（旧版客户端上传）时重新归组，按 id 合并不重复', () => {
    const tables = fixture();
    Books.migrateRoutine(tables);
    delete tables.routine.book; delete tables['routine-todo'].book;
    tables.routine.todos = [todo('t1', '读论文'), todo('t9', '新加的')];
    const result = Books.migrateRoutine(tables);
    assert.equal(result.changed, true);
    assert.deepEqual(tables['routine-todo'].todos.map(item => item.id), ['t1', 't2', 't9']);
    assert.deepEqual(tables.routine.todos, []);
    assert.equal(Object.keys(tables).filter(id => tables[id].name === '待办').length, 1);
});

test('新建页面、重命名表格与页面、移动和删除表格', () => {
    const tables = fixture();
    const page = Books.addPage(tables, 'blank', { name: '第二页', now: 42 });
    assert.equal(page, 'table_42');
    assert.deepEqual(tables.blank.book, { id: 'blank', name: 'Blank' }, '单页表格第一次加页时写入 book');
    assert.deepEqual(Books.pagesOf(tables, 'blank'), ['blank', 'table_42']);
    assert.equal(Books.renameBook(tables, 'blank', '  项目   资料 '), true);
    assert.deepEqual([tables.blank.book.name, tables.table_42.book.name, tables.blank.name], ['项目 资料', '项目 资料', 'Blank'], '多页表格改的是表格名，不改页面名');
    assert.equal(Books.renamePage(tables, 'table_42', '资料'), true);
    assert.equal(Books.movePage(tables, 'table_42', -1), true);
    assert.deepEqual(Books.pagesOf(tables, 'blank'), ['table_42', 'blank']);
    assert.equal(Books.movePage(tables, 'table_42', -1), false, '已在最左边');
    const single = Books.addBook(tables, { name: '旅行', now: 43 });
    assert.equal(Books.renameBook(tables, single, '出行'), true);
    assert.equal(tables[single].name, '出行', '单页且没有 book 的表格直接改页面名');
    assert.equal(tables[single].book, undefined);
    assert.equal(Books.setArchived(tables, 'blank', true), true);
    assert.equal(Books.find(tables, 'blank').archived, true);
    assert.equal(Books.setArchived(tables, 'blank', false), true);
    assert.deepEqual(Books.removeBook(tables, 'blank').sort(), ['blank', 'table_42']);
    assert.equal(Books.find(tables, 'blank'), null);
});

test('切换表格回到上次的页面；新待办默认放进待办最多的一页', () => {
    const tables = fixture();
    Books.migrateRoutine(tables);
    assert.equal(Books.pageToOpen(tables, 'routine', 'routine-todo'), 'routine-todo');
    assert.equal(Books.pageToOpen(tables, 'routine', 'gone'), 'routine');
    assert.equal(Books.todoTarget(tables, 'routine', { fallback: 'routine' }), 'routine-todo');
    assert.equal(Books.todoTarget(tables, 'routine', { preferred: 'routine', fallback: 'routine' }), 'routine', '记住的选择优先');
    tables['routine-todo'].archived = true;
    assert.equal(Books.todoTarget(tables, 'routine', { preferred: 'routine-todo' }), 'routine', '归档的页面不能作为目标');
});

test('同步文档保留 book：旧结构往返、合并取较新者、缺失不算移出', () => {
    Model.resetClock?.();
    const tables = fixture();
    Books.migrateRoutine(tables);
    const doc = Model.docFromLegacy(tables, [], 100);
    assert.deepEqual(doc.tables.routine.book, { id: 'routine', name: '主表格', updatedAt: 100 });
    const back = Model.docToLegacy(doc).tables;
    assert.deepEqual(back['routine-todo'].book, { id: 'routine', name: '主表格' });
    assert.equal(back.blank.book, undefined);

    const renamed = clone(doc); renamed.tables.routine.book = { id: 'routine', name: '日常表格', updatedAt: 200 };
    const oldClient = clone(doc); delete oldClient.tables.routine.book;
    for (const docs of [[doc, renamed, oldClient], [oldClient, renamed, doc], [renamed, oldClient, doc]]) {
        assert.equal(Model.mergeDocs(docs).tables.routine.book.name, '日常表格', '与合并顺序无关');
    }
    assert.equal(Model.mergeDocs([oldClient, doc]).tables.routine.book.name, '主表格', '旧客户端丢掉字段不能撤销归组');

    const local = clone(doc);
    const legacy = Model.docToLegacy(local).tables;
    delete legacy.routine.book;
    assert.equal(Model.applyLegacyChanges(local, legacy, [], 300), false, '界面缺字段时保持原样');
    legacy.routine.book = { id: 'routine', name: '主表格（新）' };
    assert.equal(Model.applyLegacyChanges(local, legacy, [], 400), true);
    assert.deepEqual(local.tables.routine.book, { id: 'routine', name: '主表格（新）', updatedAt: 400 });
    const bad = clone(doc); bad.tables.routine.book = { id: '__proto__', name: 'x', updatedAt: 999 };
    assert.equal(Model.normalizeDoc(bad).tables.routine.book, undefined, '非法 id 丢弃');
});

test('两台设备各自整理同一份数据，合并后只有一个“待办”页，待办不重复不丢失', () => {
    Model.resetClock?.();
    const base = fixture(), baseDoc = Model.docFromLegacy(base, [], 10);
    const devices = [1000, 2000].map(time => {
        const doc = clone(baseDoc), tables = Model.docToLegacy(doc).tables;
        Books.migrateRoutine(tables, { currentId: 'routine', page: 'todo' });
        Model.applyLegacyChanges(doc, tables, [], time);
        return doc;
    });
    const merged = Model.docToLegacy(Model.mergeDocs(devices)).tables;
    assert.equal(Object.keys(merged).filter(id => merged[id].name === '待办').length, 1);
    assert.deepEqual(Object.values(merged['routine-todo'].todoData).flat().map(item => item.id).sort(), ['d1', 'd2']);
    assert.deepEqual(merged['routine-todo'].todos.map(item => item.id).sort(), ['t1', 't2']);
    assert.deepEqual(merged.routine.todoData, {});
    assert.deepEqual(merged.routine.todos, []);
    assert.deepEqual(merged.routine.data, base.routine.data);
    assert.equal(merged.routine.book.name, '主表格');
});

test('整理之后别的设备的新修改不会被整理覆盖：同步过的数据不再整理', () => {
    Model.resetClock?.();
    const doc = Model.docFromLegacy(fixture(), [], 10);
    const tables = Model.docToLegacy(doc).tables;
    Books.migrateRoutine(tables);
    Model.applyLegacyChanges(doc, tables, [], 1000);
    // 另一台设备随后在“待办”页勾选完成一条待办。
    const later = Model.docToLegacy(doc).tables;
    later['routine-todo'].todoData['2026-11-10'][0].done = true;
    Model.applyLegacyChanges(doc, later, [], 2000);
    // 这台设备同步后拿到的是已整理的数据：book 已存在，整理不会再动它。
    const synced = Model.docToLegacy(doc).tables;
    assert.equal(Books.migrateRoutine(synced).changed, false);
    assert.equal(synced['routine-todo'].todoData['2026-11-10'][0].done, true);
});

test('增量同步：book 是已知字段，不触发整份上传，变更会进入增量', () => {
    Model.resetClock?.();
    const base = Model.docFromLegacy(fixture(), [], 10), latest = clone(base);
    latest.tables.routine.book = { id: 'routine', name: '主表格', updatedAt: 20 };
    const result = Delta.createDelta(base, latest, { model: Model });
    assert.equal(result.stats.fullFallback, false);
    assert.equal(result.mode, 'delta');
    assert.deepEqual(result.patch.tables.routine.book, { id: 'routine', name: '主表格', updatedAt: 20 });
    assert.equal(result.stats.tableMetadata, 1);
    assert.equal(Model.mergeDocs([base, result.patch]).tables.routine.book.name, '主表格');
});

test('本地修改账本：tables/<id>/book 路径合法并写入文档；值为 null 不算移出', async () => {
    Model.resetClock?.();
    const tables = fixture(), doc = Model.docFromLegacy(tables, [], 10);
    Books.migrateRoutine(tables);
    const legacy = { tables, customTags: [] };
    const changes = [
        { path: ['tables', 'routine', 'book'], value: { id: 'routine', name: '主表格' }, timestamp: 500 },
        { path: ['tables', 'routine-todo'], value: { name: '待办', order: 1 }, timestamp: 500 },
        { path: ['tables', 'routine-todo', 'book'], value: { id: 'routine', name: '主表格' }, timestamp: 500 }
    ];
    const result = await Engine.reconcileDocs({ localDocs: [JSON.stringify(doc)], legacy, legacyChanges: changes, legacyChangesComplete: true, remoteDocs: [], deviceId: 'synthetic', purgeTombstones: false });
    assert.deepEqual(result.doc.tables.routine.book, { id: 'routine', name: '主表格', updatedAt: 500 });
    assert.deepEqual(result.doc.tables['routine-todo'].book, { id: 'routine', name: '主表格', updatedAt: 500 });
    const cleared = await Engine.reconcileDocs({ localDocs: [JSON.stringify(result.doc)], legacy: { tables: Model.docToLegacy(result.doc).tables, customTags: [] },
        legacyChanges: [{ path: ['tables', 'routine', 'book'], value: null, timestamp: 600 }], legacyChangesComplete: true, remoteDocs: [], deviceId: 'synthetic', purgeTombstones: false });
    assert.equal(cleared.doc.tables.routine.book.name, '主表格');
});
