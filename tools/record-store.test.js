'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const Records = require('../shared/record-store'), Model = require('../shared/sync-model');

// 固定种子的伪随机数：失败可以复现。
function random(seed) { let state = seed >>> 0; return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; }; }
function sampleDoc(rand, size = 12) {
    const text = () => ['合成', 'text', '"quote"', 'a/b\\c', ' ', '😀', ''][Math.floor(rand() * 7)] + Math.floor(rand() * 1000);
    const tables = {};
    for (let index = 0; index < 1 + Math.floor(rand() * 3); index++) {
        const data = {};
        for (let day = 0; day < size; day++) if (rand() < 0.6) data['2026-' + (1 + day % 12) + '-' + (1 + day)] = { text: text(), color: rand() < 0.5 ? 'blue' : '', tags: [text()] };
        tables['table-' + index] = { name: text(), data, todos: [{ id: 't' + index, text: text(), done: rand() < 0.5, createdAt: index }], todoData: {} };
    }
    const doc = Model.docFromLegacy(tables, [text()]);
    for (let index = 0; index < size; index++) Model.saveDiaryEntry(doc, { id: 'entry-' + index, date: '2026-1-' + (1 + index % 28), title: text(), content: text().repeat(1 + Math.floor(rand() * 20)), tags: [text()], images: [] });
    doc.calendarMetadata = {};
    for (const id of Object.keys(tables)) { doc.calendarMetadata[id] = {}; for (let day = 0; day < size; day++) if (rand() < 0.4) doc.calendarMetadata[id]['2026-2-' + (1 + day)] = { version: 1, values: {}, details: {}, clocks: {}, sources: [{ id: text(), snapshot: { content: text() }, importedAt: day }], updatedAt: day }; }
    return JSON.parse(JSON.stringify(Model.normalizeDoc(doc)));
}
const roundTrip = (value, name) => Records.materialize(Records.snapshot(value, Records.layout(name)));

test('规则：同步文档按日记、日历记录信息、表格拆行；界面数据按日历记录信息拆行', () => {
    const doc = sampleDoc(random(1)), parts = Records.split(doc, Records.layout('syncDoc'));
    const kinds = new Set(parts.records.map(([path]) => path.slice(0, path[0] === 'diary' ? 2 : 1).join('.')));
    assert.deepEqual([...kinds].sort(), ['calendarMetadata', 'diary.entries', 'tables']);
    assert.equal(parts.records.filter(([path]) => path[0] === 'diary').length, Object.keys(doc.diary.entries).length);
    assert.equal(parts.records.filter(([path]) => path[0] === 'tables').length, Object.keys(doc.tables).length);
    assert.deepEqual(parts.root.diary.entries, {}, '装记录的那层对象留在根里，是空的');
    assert.deepEqual(parts.root.tables, {});
    assert.deepEqual(parts.root.diary.categories, doc.diary.categories, '其余内容留在根里');
    assert.ok(Object.keys(doc.diary.entries).length > 0 && Object.keys(doc.tables).length > 0);
    const desktop = { a: { name: 'A', data: { '2026-1-1': { text: 'x' } }, calendarMetadata: { '2026-1-1': { version: 1 } } } };
    assert.deepEqual(Records.split(desktop, Records.layout('calendarTables')).records, [[['a', 'calendarMetadata', '2026-1-1'], { version: 1 }]]);
    assert.deepEqual(Records.split({ tables: desktop, customTags: ['t'] }, Records.layout('legacyData')).records, [[['tables', 'a', 'calendarMetadata', '2026-1-1'], { version: 1 }]]);
    assert.equal(Records.layout('unknown'), null);
});

test('拆了再还原，内容与原文档逐项相同；拆分不改动传入的对象', () => {
    for (let seed = 1; seed <= 40; seed++) {
        const doc = sampleDoc(random(seed)), before = JSON.stringify(doc);
        assert.deepEqual(roundTrip(doc, 'syncDoc'), doc, 'seed ' + seed);
        assert.equal(JSON.stringify(doc), before, '传入对象不变');
        const legacy = Model.docToLegacy(Model.normalizeDoc(doc));
        const desktop = JSON.parse(JSON.stringify(legacy.tables)), mobile = JSON.parse(JSON.stringify({ tables: legacy.tables, customTags: legacy.customTags }));
        assert.deepEqual(roundTrip(desktop, 'calendarTables'), desktop);
        assert.deepEqual(roundTrip(mobile, 'legacyData'), mobile);
        // 还原后的整份文档经同步模型规范化，结果与原文档规范化后逐字节一致。
        assert.equal(Model.stableStringify(Model.normalizeDoc(roundTrip(doc, 'syncDoc'))), Model.stableStringify(Model.normalizeDoc(doc)));
    }
});

test('键的先后顺序保持：记录按写入顺序还原', () => {
    const doc = { diary: { entries: { b: { n: 1 }, a: { n: 2 }, c: { n: 3 } }, tags: {} }, tables: {}, version: 2 };
    assert.equal(JSON.stringify(roundTrip(doc, 'syncDoc')), JSON.stringify(doc));
});

test('形状不规整的数据不拆、不丢、不报错', () => {
    const layout = Records.layout('syncDoc');
    for (const odd of [null, 7, 'text', [], [1, { diary: 1 }], {}, { diary: null }, { diary: [] }, { diary: { entries: [] } }, { diary: { entries: 'x' } }, { tables: null, calendarMetadata: { a: [] } }, { calendarMetadata: { a: 'x', b: { '2026-1-1': null } } }]) {
        const state = Records.snapshot(odd, layout);
        assert.deepEqual(Records.materialize(state), odd);
    }
    // 记录的值可以是任何 JSON 值。
    const mixed = { diary: { entries: { a: null, b: 0, c: '', d: [], e: false } } };
    assert.equal(Records.snapshot(mixed, layout).records.size, 5);
    assert.deepEqual(roundTrip(mixed, 'syncDoc'), mixed);
});

test('恶意或特殊的键只当普通数据，不污染原型', () => {
    const hostile = JSON.parse('{"diary":{"entries":{"__proto__":{"polluted":true},"constructor":{"x":1},"toString":{"y":2},"*":{"z":3}}},"tables":{"__proto__":{"name":"t"}},"__proto__":{"top":1}}');
    const state = Records.snapshot(hostile, Records.layout('syncDoc')), back = Records.materialize(state);
    assert.equal(JSON.stringify(back), JSON.stringify(hostile));
    assert.equal({}.polluted, undefined); assert.equal({}.name, undefined); assert.equal({}.top, undefined);
    assert.equal(Object.getPrototypeOf(back.diary.entries), Object.prototype);
    assert.ok(Object.prototype.hasOwnProperty.call(back.diary.entries, '__proto__'));
    assert.equal(state.records.size, 5);
});

test('比较：只列出变了、新增、删除的记录；根没变时不写根', () => {
    const layout = Records.layout('syncDoc'), doc = sampleDoc(random(7), 30), before = Records.snapshot(doc, layout);
    assert.deepEqual(Records.diff(before, Records.snapshot(JSON.parse(JSON.stringify(doc)), layout)), { rootText: null, upserts: [], deletes: [], changed: false });
    const next = JSON.parse(JSON.stringify(doc)), ids = Object.keys(next.diary.entries);
    next.diary.entries[ids[3]].content = '改过的正文'; delete next.diary.entries[ids[5]]; next.diary.entries['new-entry'] = { id: 'new-entry', content: '新日记' };
    let change = Records.diff(before, Records.snapshot(next, layout));
    assert.equal(change.rootText, null, '只动日记时根不变');
    assert.deepEqual(change.upserts.map(([key]) => key), [Records.pathKey(['diary', 'entries', ids[3]]), Records.pathKey(['diary', 'entries', 'new-entry'])]);
    assert.deepEqual(change.deletes, [Records.pathKey(['diary', 'entries', ids[5]])]);
    assert.equal(JSON.parse(change.upserts[0][1]).content, '改过的正文');
    assert.equal(change.changed, true);
    // 改一个日历格：只有那一个表格的行变。
    const cell = JSON.parse(JSON.stringify(doc)), tableId = Object.keys(cell.tables)[0];
    cell.tables[tableId].days['2030-1-1'] = { text: '新格子', updatedAt: 1 };
    change = Records.diff(before, Records.snapshot(cell, layout));
    assert.deepEqual(change.upserts.map(([key]) => key), [Records.pathKey(['tables', tableId])]); assert.equal(change.rootText, null); assert.deepEqual(change.deletes, []);
    // 改根里的内容：只写根。
    const tags = JSON.parse(JSON.stringify(doc)); tags.diary.tags.added = { order: 1, updatedAt: 2 };
    change = Records.diff(before, Records.snapshot(tags, layout));
    assert.deepEqual([change.upserts.length, change.deletes.length], [0, 0]); assert.equal(JSON.parse(change.rootText).diary.tags.added.order, 1);
    // 第一次保存（库里还没有）：全部写入。
    change = Records.diff(null, before);
    assert.equal(change.upserts.length, before.records.size); assert.equal(change.rootText, before.rootText); assert.deepEqual(change.deletes, []);
});

test('把比较结果依次套用到“库”上，任意一串修改之后还原出来的都是最新文档', () => {
    const layout = Records.layout('syncDoc'), rand = random(99);
    let doc = sampleDoc(rand, 20), stored = null; const rows = new Map(); let rootText = null;
    for (let step = 0; step < 60; step++) {
        const next = Records.snapshot(doc, layout), change = Records.diff(stored, next);
        // 模拟数据库：按结果写行、删行。
        if (change.rootText !== null) rootText = change.rootText;
        for (const [key, text] of change.upserts) rows.set(key, text);
        for (const key of change.deletes) assert.equal(rows.delete(key), true);
        stored = next;
        assert.deepEqual(Records.materialize({ rootText, records: rows }), doc, 'step ' + step);
        assert.equal(rows.size, next.records.size);
        // 随机改一处。
        doc = JSON.parse(JSON.stringify(doc));
        const ids = Object.keys(doc.diary.entries), pick = ids[Math.floor(rand() * ids.length)], roll = rand();
        if (roll < 0.3 && ids.length > 2) delete doc.diary.entries[pick];
        else if (roll < 0.6) doc.diary.entries['added-' + step] = { id: 'added-' + step, content: '第 ' + step + ' 步' };
        else if (roll < 0.8 && pick) doc.diary.entries[pick].content = '改 ' + step;
        else if (roll < 0.9) { const id = Object.keys(doc.tables)[0]; doc.tables[id].days['2031-1-' + (1 + step % 28)] = { text: '格 ' + step }; }
        else { const id = Object.keys(doc.calendarMetadata)[0]; if (id) doc.calendarMetadata[id]['2031-2-' + (1 + step % 28)] = { version: 1, values: {}, updatedAt: step }; }
    }
});

test('原生层导出的内容：还原出文档，并得到之后用于比较的文本', () => {
    const layout = Records.layout('syncDoc'), doc = sampleDoc(random(5)), parts = Records.split(doc, layout);
    // 原生层的 JSON 写法可能不同（空格、转义、键的顺序），解析后内容相同即可。
    const dump = JSON.parse(JSON.stringify({ generation: 3, root: parts.root, records: parts.records }, null, 1));
    const loaded = Records.fromDump(dump);
    assert.deepEqual(loaded.value, doc);
    assert.deepEqual(Records.diff(loaded.state, Records.snapshot(doc, layout)), { rootText: null, upserts: [], deletes: [], changed: false }, '刚读入的文档不应被判成“有改动”');
    for (const bad of [null, [], { root: {} }, { root: {}, records: [['x', 1]] }, { root: {}, records: [[[], 1]] }, { root: {}, records: [[[1], 1]] }, { root: {}, records: [[['a']]] }])
        assert.throws(() => Records.fromDump(bad), TypeError);
    // 记录的上级位置在根里缺失：补出来，不丢记录；被别的类型占着：报错，不覆盖。
    assert.deepEqual(Records.fromDump({ root: {}, records: [[['diary', 'entries', 'a'], { n: 1 }]] }).value, { diary: { entries: { a: { n: 1 } } } });
    assert.throws(() => Records.fromDump({ root: { diary: [] }, records: [[['diary', 'entries', 'a'], 1]] }), /上级不是对象/);
    assert.throws(() => Records.fromDump({ root: [], records: [[['a'], 1]] }), /上级不是对象/);
});

test('规则本身的校验：互相包含的规则被拒绝', () => {
    assert.throws(() => Records.compile([['a'], ['a', 'b']]), /互相包含/);
    assert.throws(() => Records.compile([['a', 'b'], ['a']]), /互相包含/);
    assert.throws(() => Records.compile([['a', '*'], ['a', '*', 'c']]), /互相包含/);
    assert.throws(() => Records.compile([[]]), /无效/);
    assert.throws(() => Records.compile([['a', 1]]), /无效/);
    assert.doesNotThrow(() => Records.compile([['a', 'b'], ['a', 'c'], ['d', '*', 'e']]));
    for (const rules of Object.values(Records.LAYOUTS)) assert.doesNotThrow(() => Records.compile(rules));
});

test('给安卓原生层的还原对照样例与当前实现一致（改了拆分逻辑要重新生成）', () => {
    const fs = require('node:fs'), Vectors = require('./record-assembly-vectors');
    assert.equal(fs.readFileSync(Vectors.TARGET, 'utf8'), Vectors.build(), '运行 node tools/record-assembly-vectors.js --write 重新生成');
    const data = JSON.parse(Vectors.build());
    for (const vector of data.vectors) {
        if (vector.records.length || (vector.expected !== null && typeof vector.expected === 'object')) assert.deepEqual(Records.materialize({ rootText: vector.root, records: new Map(vector.records) }), vector.expected, vector.name);
    }
    for (const vector of data.rejected) assert.throws(() => Records.materialize({ rootText: vector.root, records: new Map(vector.records) }), TypeError, vector.name);
});
