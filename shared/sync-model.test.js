/**
 * 合并算法的正确性测试。直接用 node 运行：node shared/sync-model.test.js
 * 覆盖三端并发编辑里最容易出错的几种情况。
 */
const assert = require('assert');
const M = require('./sync-model.js');

let passed = 0;
const cases = [];
function test(name, fn) { cases.push({ name: name, fn: fn }); }

const clone = (v) => JSON.parse(JSON.stringify(v));
const legacy = (overrides) => Object.assign({
    name: '测试表',
    data: { '2025-10-17': { color: 'yellow', text: '原始内容' } },
    todoData: {},
    todos: [{ id: 'todo_a', text: '待办A', done: false }]
}, overrides || {});

// ---------------------------------------------------------------

/** 只比较界面真正关心的字段，忽略后补的默认值 */
const todoCore = (list) => list.map((t) => ({ id: t.id, text: t.text, done: t.done }));

test('旧数据转换后能原样还原', () => {
    const tables = { t1: legacy() };
    const tags = ['多巴胺上瘾期', '低动力期'];
    const doc = M.docFromLegacy(tables, tags, 1000);
    const back = M.docToLegacy(doc);

    assert.deepStrictEqual(back.tables.t1.data, tables.t1.data);
    assert.deepStrictEqual(todoCore(back.tables.t1.todos), todoCore(tables.t1.todos));
    assert.deepStrictEqual(back.customTags, tags);

    // 旧待办没有紧急/重要标记，应补成 false 而不是 undefined
    assert.strictEqual(back.tables.t1.todos[0].urgent, false);
    assert.strictEqual(back.tables.t1.todos[0].important, false);
});

test('归档表完整往返，旧表不被添加隐式恢复标记', () => {
    const tables = {
        t1: legacy({ archived: true, todoData: {
            '2025-10-18': [{ id: 'todo_dated', text: '日期待办', done: true }]
        } }),
        t2: legacy({ name: '恢复过的表', archived: false }),
        t3: legacy({ name: '旧端的表' })
    };
    const doc = M.docFromLegacy(tables, [], 100);
    assert.deepStrictEqual(doc.tables.t1.archive, { archived: true, updatedAt: 100 });
    assert.deepStrictEqual(doc.tables.t2.archive, { archived: false, updatedAt: 100 });
    assert.strictEqual(doc.tables.t3.archive, undefined);

    const back = M.docToLegacy(doc).tables;
    assert.strictEqual(Object.keys(back).length, 3, '归档表被过滤，回写时可能误删');
    assert.strictEqual(back.t1.archived, true);
    assert.strictEqual(back.t2.archived, false);
    assert.strictEqual(Object.hasOwn(back.t3, 'archived'), false);
    assert.deepStrictEqual(back.t1.data, tables.t1.data);
    assert.deepStrictEqual(todoCore(back.t1.todos), todoCore(tables.t1.todos));
    assert.deepStrictEqual(todoCore(back.t1.todoData['2025-10-18']), todoCore(tables.t1.todoData['2025-10-18']));
});

test('归档及恢复只更新时间戳独立的归档状态，重复保存不产生改动', () => {
    const doc = M.docFromLegacy({ t1: legacy() }, [], 100);
    const content = clone(doc.tables.t1);
    assert.strictEqual(M.applyLegacyChanges(doc, { t1: legacy({ archived: true }) }, [], 200), true);
    assert.deepStrictEqual(doc.tables.t1.archive, { archived: true, updatedAt: 200 });
    assert.strictEqual(M.applyLegacyChanges(doc, { t1: legacy({ archived: true }) }, [], 250), false);
    assert.strictEqual(doc.tables.t1.archive.updatedAt, 200);

    assert.strictEqual(M.applyLegacyChanges(doc, { t1: legacy({ archived: false }) }, [], 300), true);
    assert.deepStrictEqual(doc.tables.t1.archive, { archived: false, updatedAt: 300 });
    assert.strictEqual(M.applyLegacyChanges(doc, { t1: legacy({ archived: false }) }, [], 400), false);
    const after = clone(doc.tables.t1);
    delete after.archive;
    assert.deepStrictEqual(after, content, '归档操作改变了表格内容或名称/排序时间戳');
});

test('归档和恢复按独立时间戳合并，结果不依赖合并顺序', () => {
    const archived = M.docFromLegacy({ t1: legacy({ archived: true }) }, [], 200);
    const restored = clone(archived);
    M.applyLegacyChanges(restored, { t1: legacy({ archived: false }) }, [], 300);
    [ [archived, restored], [restored, archived] ].forEach((docs) => {
        assert.strictEqual(M.docToLegacy(M.mergeDocs(docs)).tables.t1.archived, false);
    });

    const rearchived = clone(restored);
    M.applyLegacyChanges(rearchived, { t1: legacy({ archived: true }) }, [], 400);
    const merged = M.mergeDocs([rearchived, archived, restored]);
    assert.deepStrictEqual(merged.tables.t1.archive, { archived: true, updatedAt: 400 });
    assert.deepStrictEqual(M.mergeDocs([merged, restored, rearchived]), merged);
});

test('三端并发归档、重命名和修改内容均保留', () => {
    const base = M.docFromLegacy({ t1: legacy() }, [], 100);
    const archived = clone(base);
    M.applyLegacyChanges(archived, { t1: legacy({ archived: true }) }, [], 200);
    const renamed = clone(base);
    M.applyLegacyChanges(renamed, { t1: legacy({ name: '另一端改的名字' }) }, [], 300);
    const edited = clone(base);
    M.applyLegacyChanges(edited, { t1: legacy({ data: {
        '2025-10-17': { color: 'blue', text: '另一端改的内容' }
    } }) }, [], 400);

    const merged = M.mergeDocs([archived, renamed, edited]);
    assert.deepStrictEqual(M.mergeDocs([edited, renamed, archived]), merged);
    const table = M.docToLegacy(merged).tables.t1;
    assert.strictEqual(table.archived, true);
    assert.strictEqual(table.name, '另一端改的名字');
    assert.strictEqual(table.data['2025-10-17'].text, '另一端改的内容');
    assert.deepStrictEqual(todoCore(table.todos), todoCore(legacy().todos));
});

test('旧端或 Java 缺少归档字段不会自动恢复，非法布尔值也不触发写入', () => {
    const doc = M.docFromLegacy({ t1: legacy({ archived: true }) }, [], 100);
    [undefined, null, 0, 1, 'false', 'true'].forEach((value) => {
        const oldTable = legacy();
        if (value !== undefined) oldTable.archived = value;
        assert.strictEqual(M.applyLegacyChanges(doc, { t1: oldTable }, [], 500), false);
        assert.deepStrictEqual(doc.tables.t1.archive, { archived: true, updatedAt: 100 });
        const oldDoc = M.docFromLegacy({ t1: oldTable }, [], 600);
        assert.strictEqual(oldDoc.tables.t1.archive, undefined);
        assert.strictEqual(M.docToLegacy(M.mergeDocs([doc, oldDoc])).tables.t1.archived, true);
        assert.strictEqual(M.docToLegacy(M.mergeDocs([oldDoc, doc])).tables.t1.archived, true);
    });
});

test('归档记录规范化保持显式 false，且观察独立时间戳', () => {
    const doc = M.docFromLegacy({ t1: legacy(), t2: legacy() }, [], 100);
    const future = Date.now() + 3600000;
    doc.tables.t1.archive = { archived: false, updatedAt: future };
    doc.tables.t2.archive = { archived: 'false', updatedAt: future + 1 };
    const normalized = M.normalizeDoc(doc);
    assert.deepStrictEqual(normalized.tables.t1.archive, { archived: false, updatedAt: future });
    assert.strictEqual(normalized.tables.t2.archive, undefined);
    assert.ok(M.nextTimestamp() > future);
});

test('归档与同时间戳恢复仍确定性收敛', () => {
    const archived = M.docFromLegacy({ t1: legacy({ archived: true }) }, [], 100);
    const restored = M.docFromLegacy({ t1: legacy({ archived: false }) }, [], 100);
    assert.deepStrictEqual(M.mergeDocs([archived, restored]), M.mergeDocs([restored, archived]));
    assert.deepStrictEqual(M.mergeDocs([M.mergeDocs([archived, restored]), archived]), M.mergeDocs([archived, restored]));
});

test('归档不是删除，清理过期墓碑仍完整保留表格和日记', () => {
    const doc = M.docFromLegacy({ t1: legacy({ todoData: {
        '2025-10-18': [{ id: 'todo_dated', text: '保留的日期待办', done: false }]
    } }) }, ['保留的标签'], 100);
    doc.diary.entries.diary_1 = {
        date: '2025-10-17', title: '保留的日记', content: '日记正文', category: '', tags: [],
        images: ['photo_1'], mood: '', createdAt: 100, updatedAt: 100
    };
    const before = M.normalizeDoc(doc);
    const next = M.docToLegacy(doc);
    next.tables.t1.archived = true;
    M.applyLegacyChanges(doc, next.tables, next.customTags, 200);
    const merged = M.mergeDocs([doc, before]);
    M.purgeTombstones(merged, M.TOMBSTONE_TTL_MS + 10000, M.TOMBSTONE_TTL_MS);
    assert.deepStrictEqual(merged.tables.t1.archive, { archived: true, updatedAt: 200 });
    const unmarked = clone(merged);
    delete unmarked.tables.t1.archive;
    assert.deepStrictEqual(unmarked, before, '归档或清理过程丢失了内容');
});

test('合并与顺序无关（交换律）', () => {
    const a = M.docFromLegacy({ t1: legacy({ data: { '2025-01-01': { color: 'red', text: 'A' } } }) }, [], 100);
    const b = M.docFromLegacy({ t1: legacy({ data: { '2025-01-02': { color: 'blue', text: 'B' } } }) }, [], 200);

    assert.strictEqual(
        M.stableStringify(M.mergeDocs([a, b])),
        M.stableStringify(M.mergeDocs([b, a])),
        '合并结果依赖顺序，三端会收敛到不同状态'
    );
});

test('两端改不同格子，两边的改动都保留', () => {
    const base = M.docFromLegacy({ t1: legacy({ data: {} }) }, [], 100);

    const deviceA = clone(base);
    M.applyLegacyChanges(deviceA, { t1: legacy({ data: { '2025-01-01': { color: 'red', text: '电脑写的' } } }) }, [], 200);

    const deviceB = clone(base);
    M.applyLegacyChanges(deviceB, { t1: legacy({ data: { '2025-01-02': { color: 'blue', text: '手机写的' } } }) }, [], 210);

    const merged = M.docToLegacy(M.mergeDocs([deviceA, deviceB]));
    assert.strictEqual(merged.tables.t1.data['2025-01-01'].text, '电脑写的');
    assert.strictEqual(merged.tables.t1.data['2025-01-02'].text, '手机写的');
});

test('两端改同一格子，时间晚的赢', () => {
    const base = M.docFromLegacy({ t1: legacy() }, [], 100);

    const early = clone(base);
    M.applyLegacyChanges(early, { t1: legacy({ data: { '2025-10-17': { color: 'red', text: '早改的' } } }) }, [], 200);

    const late = clone(base);
    M.applyLegacyChanges(late, { t1: legacy({ data: { '2025-10-17': { color: 'blue', text: '晚改的' } } }) }, [], 300);

    const merged = M.docToLegacy(M.mergeDocs([early, late]));
    assert.strictEqual(merged.tables.t1.data['2025-10-17'].text, '晚改的');
});

test('一端删除的待办不会被另一端复活', () => {
    const base = M.docFromLegacy({ t1: legacy() }, [], 100);

    // A 删掉了 todo_a
    const deviceA = clone(base);
    M.applyLegacyChanges(deviceA, { t1: legacy({ todos: [] }) }, [], 200);

    // B 完全没动，本地还留着 todo_a
    const deviceB = clone(base);

    const merged = M.docToLegacy(M.mergeDocs([deviceA, deviceB]));
    assert.strictEqual(merged.tables.t1.todos.length, 0, '被删的待办又活过来了');
});

test('删除之后又在另一端编辑，编辑晚于删除则保留', () => {
    const base = M.docFromLegacy({ t1: legacy() }, [], 100);

    const deleted = clone(base);
    M.applyLegacyChanges(deleted, { t1: legacy({ todos: [] }) }, [], 200);

    const edited = clone(base);
    M.applyLegacyChanges(edited, { t1: legacy({ todos: [{ id: 'todo_a', text: '改过的待办', done: true }] }) }, [], 300);

    const merged = M.docToLegacy(M.mergeDocs([deleted, edited]));
    assert.strictEqual(merged.tables.t1.todos.length, 1);
    assert.strictEqual(merged.tables.t1.todos[0].text, '改过的待办');
});

test('没改动的条目不会刷新时间戳（不会顶掉别人的新数据）', () => {
    const doc = M.docFromLegacy({ t1: legacy() }, [], 100);
    const changed = M.applyLegacyChanges(doc, { t1: legacy() }, [], 999);

    assert.strictEqual(changed, false, '内容没变却报告有改动');
    assert.strictEqual(doc.tables.t1.days['2025-10-17'].updatedAt, 100, '时间戳被无故刷新');
});

test('三端并发：各改各的，合并后全部保留', () => {
    const base = M.docFromLegacy({ t1: legacy({ data: {}, todos: [] }) }, [], 100);

    const pc1 = clone(base);
    M.applyLegacyChanges(pc1, { t1: legacy({ data: { '2025-03-01': { color: 'red', text: '台式机' } }, todos: [] }) }, [], 200);

    const pc2 = clone(base);
    M.applyLegacyChanges(pc2, { t1: legacy({ data: {}, todos: [{ id: 'todo_x', text: '笔记本加的', done: false }] }) }, [], 210);

    const phone = clone(base);
    M.applyLegacyChanges(phone, { t1: legacy({ data: {}, todos: [] }) }, ['手机加的标签'], 220);

    const merged = M.docToLegacy(M.mergeDocs([pc1, pc2, phone]));
    assert.strictEqual(merged.tables.t1.data['2025-03-01'].text, '台式机');
    assert.strictEqual(merged.tables.t1.todos[0].text, '笔记本加的');
    assert.deepStrictEqual(merged.customTags, ['手机加的标签']);
});

test('反复合并保持稳定（幂等）', () => {
    const a = M.docFromLegacy({ t1: legacy() }, ['标签1'], 100);
    const b = M.docFromLegacy({ t2: legacy({ name: '第二张表' }) }, ['标签2'], 200);

    const once = M.mergeDocs([a, b]);
    const twice = M.mergeDocs([once, a, b, once]);
    assert.strictEqual(M.stableStringify(once), M.stableStringify(twice), '重复合并结果发生漂移');
});

test('过期墓碑会被清理，未过期的保留', () => {
    const doc = M.docFromLegacy({ t1: legacy() }, [], 100);
    M.applyLegacyChanges(doc, { t1: legacy({ todos: [] }) }, [], 1000);
    assert.ok(doc.tables.t1.todos.todo_a.deleted, '删除没有留下墓碑');

    const ttl = 60 * 24 * 60 * 60 * 1000;
    M.purgeTombstones(doc, 1000 + ttl - 1, ttl);
    assert.ok(doc.tables.t1.todos.todo_a, '墓碑被提前清掉了，删除可能被复活');

    M.purgeTombstones(doc, 1000 + ttl + 1, ttl);
    assert.strictEqual(doc.tables.t1.todos.todo_a, undefined, '过期墓碑没有被清理');
});

test('Lamport 时钟保证本地新时间戳总能胜出', () => {
    M.resetClock();
    const future = Date.now() + 60 * 60 * 1000;   // 模拟另一台设备时间快一小时
    M.observeTimestamp(future);
    assert.ok(M.nextTimestamp() > future, '本机时间偏慢时改动永远赢不过对方');
});

test('标签重命名（删旧加新）能正确合并', () => {
    const doc = M.docFromLegacy({ t1: legacy() }, ['旧名字'], 100);
    M.applyLegacyChanges(doc, { t1: legacy() }, ['新名字'], 200);

    const back = M.docToLegacy(doc);
    assert.deepStrictEqual(back.customTags, ['新名字']);
    assert.ok(doc.tags['旧名字'].deleted, '旧标签名没有留墓碑，会被别的设备复活');
});

test('真实数据文件能完整往返', () => {
    const fs = require('fs');
    const path = 'D:/我的日历/calendar_storage.json';
    if (!fs.existsSync(path)) { console.log('  (跳过：找不到真实数据文件)'); return; }

    const store = JSON.parse(fs.readFileSync(path, 'utf8'));
    const tables = JSON.parse(store.calendarTables || '{}');
    const tags = JSON.parse(store.customTags || '[]');

    const doc = M.docFromLegacy(tables, tags, 1000);
    const back = M.docToLegacy(doc);

    assert.strictEqual(Object.keys(back.tables).length, Object.keys(tables).length);
    Object.keys(tables).forEach((id) => {
        assert.strictEqual(
            Object.keys(back.tables[id].data).length,
            Object.keys(tables[id].data || {}).length,
            `表格 ${id} 的日期条目数量对不上`
        );
        assert.deepStrictEqual(todoCore(back.tables[id].todos), todoCore(tables[id].todos || []));
    });
    assert.deepStrictEqual(back.customTags, tags);

    const merged = M.mergeDocs([doc, doc]);
    assert.strictEqual(M.stableStringify(merged), M.stableStringify(M.normalizeDoc(doc)), '自我合并改变了数据');
    console.log(`  (真实数据：${Object.keys(tables).length} 张表，往返一致)`);
});

// --- 紧急 / 重要标记 -------------------------------------------

test('紧急、重要标记能往返保存', () => {
    const tables = {
        t1: {
            name: '测试表', data: {}, todoData: {},
            todos: [
                { id: 'todo_a', text: '又急又重要', done: false, urgent: true, important: true },
                { id: 'todo_b', text: '只是重要', done: false, urgent: false, important: true },
                { id: 'todo_c', text: '普通', done: false }
            ]
        }
    };
    const back = M.docToLegacy(M.docFromLegacy(tables, [], 1000));
    const todos = back.tables.t1.todos;

    assert.deepStrictEqual(
        todos.map((t) => [t.urgent, t.important]),
        [[true, true], [false, true], [false, false]]
    );
});

test('两端分别加不同标记，合并后都保留', () => {
    const base = M.docFromLegacy({
        t1: {
            name: '测试表', data: {}, todoData: {},
            todos: [
                { id: 'todo_a', text: '甲', done: false },
                { id: 'todo_b', text: '乙', done: false }
            ]
        }
    }, [], 100);

    const pc = clone(base);
    M.applyLegacyChanges(pc, {
        t1: {
            name: '测试表', data: {}, todoData: {},
            todos: [
                { id: 'todo_a', text: '甲', done: false, urgent: true },
                { id: 'todo_b', text: '乙', done: false }
            ]
        }
    }, [], 200);

    const phone = clone(base);
    M.applyLegacyChanges(phone, {
        t1: {
            name: '测试表', data: {}, todoData: {},
            todos: [
                { id: 'todo_a', text: '甲', done: false },
                { id: 'todo_b', text: '乙', done: false, important: true }
            ]
        }
    }, [], 210);

    const merged = M.docToLegacy(M.mergeDocs([pc, phone]));
    const byId = {};
    merged.tables.t1.todos.forEach((t) => { byId[t.id] = t; });

    assert.strictEqual(byId.todo_a.urgent, true, '电脑加的「紧急」丢了');
    assert.strictEqual(byId.todo_b.important, true, '手机加的「重要」丢了');
});

test('只改标记也算改动（会被同步出去）', () => {
    const doc = M.docFromLegacy({
        t1: { name: '表', data: {}, todoData: {}, todos: [{ id: 'todo_a', text: '甲', done: false }] }
    }, [], 100);

    const changed = M.applyLegacyChanges(doc, {
        t1: { name: '表', data: {}, todoData: {}, todos: [{ id: 'todo_a', text: '甲', done: false, urgent: true }] }
    }, [], 200);

    assert.strictEqual(changed, true, '加了紧急标记却没被识别成改动');
    assert.strictEqual(doc.tables.t1.todos.todo_a.urgent, true);
});

test('创建时间缺失时能从 id 还原', () => {
    const id = 'todo_' + (1700000000000).toString(36) + '_abcde';
    assert.strictEqual(M.createdAtFromId(id), 1700000000000);
    assert.strictEqual(M.createdAtFromId('todo_a'), 0, '不合法的 id 不该硬解析出时间');
});

// --- 筛选与排序 -------------------------------------------------

const viewItems = () => ([
    { id: 'a', text: '无日期·早加的', done: false, urgent: false, important: false, createdAt: 100, date: null, order: 0 },
    { id: 'b', text: '3月截止·紧急', done: false, urgent: true, important: false, createdAt: 300, date: '2026-3-1', order: 1 },
    { id: 'c', text: '1月截止·重要', done: false, urgent: false, important: true, createdAt: 200, date: '2026-1-1', order: 2 },
    { id: 'd', text: '已完成的', done: true, urgent: true, important: true, createdAt: 400, date: '2026-2-1', order: 3 },
    { id: 'e', text: '无日期·晚加的', done: false, urgent: true, important: true, createdAt: 500, date: null, order: 4 }
]);

test('筛选：只看紧急 / 只看重要', () => {
    const urgent = M.arrangeTodos(viewItems(), { filter: 'urgent' }).map((t) => t.id);
    assert.deepStrictEqual(urgent.sort(), ['b', 'e'], '紧急筛选结果不对');

    const important = M.arrangeTodos(viewItems(), { filter: 'important' }).map((t) => t.id);
    assert.deepStrictEqual(important.sort(), ['c', 'e'], '重要筛选结果不对');

    const all = M.arrangeTodos(viewItems(), { filter: 'all' }).map((t) => t.id);
    assert.strictEqual(all.length, 4, '未完成的应该有 4 条');
});

test('筛选不会串到已完成列表', () => {
    const done = M.arrangeTodos(viewItems(), { filter: 'all', done: true }).map((t) => t.id);
    assert.deepStrictEqual(done, ['d']);
});

test('按截止时间排序：有日期的在前且按先后，无日期的垫底', () => {
    // 无日期的 a 和 e 同属末尾一组，组内继续按紧急/重要程度排，所以 e 在 a 前
    const ids = M.arrangeTodos(viewItems(), { sort: 'deadline' }).map((t) => t.id);
    assert.deepStrictEqual(ids, ['c', 'b', 'e', 'a'], '实际顺序：' + ids.join(','));
});

test('按添加时间排序：最新添加的在最前', () => {
    const ids = M.arrangeTodos(viewItems(), { sort: 'created' }).map((t) => t.id);
    assert.deepStrictEqual(ids, ['e', 'b', 'c', 'a'], '实际顺序：' + ids.join(','));
});

test('同一天截止时，紧急重要的排在前面', () => {
    const items = [
        { id: 'x', text: '普通', done: false, urgent: false, important: false, createdAt: 1, date: '2026-5-1', order: 0 },
        { id: 'y', text: '紧急', done: false, urgent: true, important: false, createdAt: 2, date: '2026-5-1', order: 1 },
        { id: 'z', text: '又急又重要', done: false, urgent: true, important: true, createdAt: 3, date: '2026-5-1', order: 2 }
    ];
    const ids = M.arrangeTodos(items, { sort: 'deadline' }).map((t) => t.id);
    assert.deepStrictEqual(ids, ['z', 'y', 'x'], '实际顺序：' + ids.join(','));
});

test('筛选和排序可以叠加使用', () => {
    const ids = M.arrangeTodos(viewItems(), { filter: 'urgent', sort: 'created' }).map((t) => t.id);
    assert.deepStrictEqual(ids, ['e', 'b']);
});

test('各筛选条件的计数正确', () => {
    const counts = M.countTodos(viewItems());
    assert.deepStrictEqual(counts, { all: 4, urgent: 2, important: 2, done: 1 });
});

test('排序不改变底层存储顺序（不会被当成数据改动）', () => {
    const doc = M.docFromLegacy({
        t1: {
            name: '表', data: {}, todoData: {},
            todos: [
                { id: 'todo_a', text: '甲', done: false },
                { id: 'todo_b', text: '乙', done: false }
            ]
        }
    }, [], 100);

    // 界面按别的方式排序显示，但回写时仍是原始顺序
    const legacyBack = M.docToLegacy(doc);
    M.arrangeTodos(
        legacyBack.tables.t1.todos.map((t) => Object.assign({ date: null, order: 0 }, t)),
        { sort: 'created' }
    );

    const changed = M.applyLegacyChanges(doc, legacyBack.tables, legacyBack.customTags, 999);
    assert.strictEqual(changed, false, '仅仅切换排序方式就被当成了数据改动');
});

// ---------------------------------------------------------------

cases.forEach(({ name, fn }) => {
    try {
        M.resetClock();
        fn();
        passed++;
        console.log(`  通过  ${name}`);
    } catch (error) {
        console.error(`  失败  ${name}\n        ${error.message}`);
        process.exitCode = 1;
    }
});
console.log(`\n${passed}/${cases.length} 项通过`);
