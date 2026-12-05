'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const Importer = require('./import-yiben-diary');
const Source = require('../shared/diary-import-source');
const Model = require('../shared/sync-model');
const clone = value => JSON.parse(JSON.stringify(value));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function inputs() {
    const firstTime = Date.UTC(2026, 9, 1, 15, 59, 30, 123);
    const records = [
        { uuid: '00000000-0000-4000-8000-000000000001', year: 2026, monthOfYear: 10, dayOfMonth: 1,
            createTime: firstTime, updateTime: firstTime + 100, recordTime: firstTime,
            title: 'Synthetic title', content: '  SENSITIVE_SYNTHETIC_BODY_ABC\r\n第二行\r\n ',
            category: '', type: '工作', tag: '甲|乙', images: 'https://example.invalid/second.png|https://example.invalid/first.jpeg',
            latitude: 0, longitude: 0, weather: 'Synthetic weather', top: 0,
            unknownOriginal: { falseValue: false, zero: 0, empty: '', optional: null, nested: ['x', '🙂'] } },
        { uuid: '00000000-0000-4000-8000-000000000002', year: 2026, monthOfYear: 10, dayOfMonth: 2,
            createTime: firstTime + 60000, updateTime: firstTime + 60200, recordTime: null,
            title: '', content: 'Next-day synthetic body', category: '生活', type: '不使用此分类',
            tag: '', images: '', latitude: null, longitude: null, top: 0 }
    ];
    const assets = ['first.jpeg', 'second.png'].map((sourceName, index) => {
        const sha256 = hash('synthetic-original-' + index), id = 'img_' + sha256.slice(0, 16);
        return { sourceName, id, sha256, mime: index ? 'image/png' : 'image/jpeg', bytes: 20,
            filename: id + '.jpg', thumbnail: id + '_t.jpg', thumbnailSha256: hash('synthetic-thumb-' + index), thumbnailBytes: 10 };
    });
    return { records, categories: [{ name: '工作', isDeleted: false }, { name: '生活', isDeleted: false }, { name: '归档分类', isDeleted: true }],
        tags: [{ name: '甲', order: 0, deleted: false }, { name: '乙', order: 1, deleted: false }, { name: '旧标签', deleted: true }],
        models: [{ arbitrary: { retained: true } }], backupVersion: 3, assets, zipSha256: hash('synthetic-zip'),
        txtRecords: records.map(record => ({ datetime: Importer.shanghaiTime(record.createTime).slice(0, 16), body: [record.title, record.content].filter(Boolean).join('\n') })),
        sourceFiles: [{ name: 'synthetic.zip', sha256: hash('synthetic-zip') }] };
}

function originalStorage() {
    const doc = Model.createEmptyDoc();
    doc.tables.keep = { name: 'Existing table', order: 0, updatedAt: 10,
        days: { '2026-9-30': { text: 'Existing synthetic calendar text', color: 'blue', tags: [], updatedAt: 11 } },
        dayTodos: {}, todos: { keepTask: { text: 'Existing synthetic task', done: false, createdAt: 12, updatedAt: 13 } } };
    doc.usage = { originalDevice: { days: { '2026-10-1': 234 }, updatedAt: 20 } };
    Model.saveDiaryEntry(doc, { id: 'existing-diary', title: 'Original diary', content: 'Keep this original synthetic body',
        date: '2026-9-29', category: '', tags: [], images: [], createdAt: 1234567890 });
    return { calendarTables: '{"legacy":"original bytes unchanged"}', currentTableId: 'keep',
        customTags: '["synthetic"]', widgetOpacity: '0.5', syncDoc: JSON.stringify(doc), activeWorkspace: 'calendar' };
}

test('完整原记录和目录封存不丢字段，正文CRLF、毫秒与图片顺序精确保留', () => {
    const source = inputs(), plan = Importer.buildPlan(source);
    assert.equal(plan.entries.length, 2);
    assert.equal(plan.summary.originalImages, 2);
    for (let i = 0; i < source.records.length; i++) {
        const item = plan.entries[i], unpacked = Source.unpack(item.entry.content);
        assert.deepEqual(unpacked.source.record, source.records[i]);
        assert.deepEqual(unpacked.source.catalogs, { categories: source.categories, tags: source.tags,
            models: source.models, backupVersion: 3 });
        assert.equal(unpacked.body, source.records[i].content);
        assert.equal(item.entry.createdAt, source.records[i].createTime);
    }
    assert.equal(plan.entries[0].entry.date, '2026-10-1');
    assert.equal(plan.entries[1].entry.date, '2026-10-2', 'UTC转上海时间跨日必须正确');
    assert.equal(plan.entries[0].categoryName, '工作');
    assert.equal(plan.entries[1].categoryName, '生活');
    assert.deepEqual(plan.entries[0].entry.tags, ['甲', '乙']);
    assert.deepEqual(plan.entries[0].entry.images, [source.assets[1].id, source.assets[0].id]);
});

test('导入仅追加日记，不修改原日历、待办、同步其它字段和现有日记', () => {
    const storage = originalStorage(), original = clone(storage);
    const oldDoc = JSON.parse(storage.syncDoc);
    const result = Importer.importIntoStorage(storage, Importer.buildPlan(inputs()));
    assert.equal(result.added, 2); assert.equal(result.skipped, 0);
    assert.deepEqual(storage, original, '调用方storage不能被原地修改');
    for (const key of Object.keys(storage)) if (!['syncDoc', 'activeWorkspace'].includes(key)) {
        assert.equal(result.storage[key], storage[key]);
    }
    const nextDoc = JSON.parse(result.storage.syncDoc);
    for (const key of Object.keys(oldDoc)) if (key !== 'diary') assert.deepEqual(nextDoc[key], oldDoc[key]);
    assert.deepEqual(nextDoc.diary.entries['existing-diary'], oldDoc.diary.entries['existing-diary']);
});

test('重复导入全部skipped，已编辑的导入条目不会被原始正文覆盖', () => {
    const plan = Importer.buildPlan(inputs());
    const first = Importer.importIntoStorage(originalStorage(), plan);
    const second = Importer.importIntoStorage(first.storage, plan);
    assert.deepEqual(second.storage, first.storage); assert.equal(second.added, 0); assert.equal(second.skipped, 2);
    const edited = clone(first.storage), doc = JSON.parse(edited.syncDoc), id = plan.entries[0].id;
    doc.diary.entries[id] = { ...doc.diary.entries[id], title: 'User edited synthetic title',
        content: Source.replaceBody(doc.diary.entries[id].content, 'User edited synthetic body'),
        tags: ['User tag'], images: [], category: '', mood: '🙂', updatedAt: Date.now() + 10000 };
    edited.syncDoc = JSON.stringify(doc);
    const again = Importer.importIntoStorage(edited, plan);
    assert.equal(again.added, 0); assert.equal(again.skipped, 2); assert.deepEqual(again.storage, edited);
});

test('已有ID冲突或已删除记录时拒绝覆盖、复活，输入storage保持不变', () => {
    const plan = Importer.buildPlan(inputs());
    for (const existing of [{ deleted: true, updatedAt: 100 }, { title: 'Other record', content: 'No matching provenance', updatedAt: 100 }]) {
        const storage = originalStorage(), doc = JSON.parse(storage.syncDoc);
        doc.diary.entries[plan.entries[0].id] = existing; storage.syncDoc = JSON.stringify(doc);
        const before = clone(storage);
        assert.throws(() => Importer.importIntoStorage(storage, plan));
        assert.deepEqual(storage, before);
    }
});

test('会被模型截断的标题、图数、标签和缺附件在计划阶段失败', () => {
    for (const mutate of [
        data => { data.records[0].title = 'x'.repeat(121); },
        data => { data.records[0].images = Array(21).fill('https://example.invalid/first.jpeg').join('|'); },
        data => { data.records[0].tag = 'unmapped-tag'; },
        data => { data.records[0].images = 'https://example.invalid/missing.jpeg'; },
        data => { data.records[1].uuid = data.records[0].uuid; }
    ]) {
        const data = inputs(); mutate(data);
        assert.throws(() => Importer.buildPlan(data));
    }
});

function cliFixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yiben-import-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const dataDir = path.join(directory, 'data'), audit = path.join(directory, 'audit'),
        decoded = path.join(audit, 'decoded'), sourceDir = path.join(directory, 'source');
    for (const dir of [dataDir, decoded, sourceDir]) fs.mkdirSync(dir, { recursive: true });
    const data = inputs(), write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
    fs.writeFileSync(path.join(sourceDir, 'synthetic.zip'), 'synthetic-zip');
    write(path.join(audit, 'inventory.json'), { sources: data.sourceFiles });
    const files = {};
    for (const [name, value] of Object.entries({ 'source.json': data.records, 'category.json': data.categories,
        'tag.json': data.tags, 'model.json': data.models, version: 3 })) {
        const bytes = JSON.stringify(value); fs.writeFileSync(path.join(decoded, name), bytes);
        files[name] = { ciphertextRoundtripVerified: true, sha256: hash(bytes) };
    }
    write(path.join(decoded, 'decode-report.json'), { files });
    write(path.join(audit, 'asset-manifest.json'), data.assets);
    write(path.join(audit, 'txt-records-private.json'), data.txtRecords);
    const storageFile = path.join(dataDir, 'calendar_storage.json');
    write(storageFile, originalStorage());
    const args = [path.join(__dirname, 'import-yiben-diary.js'), '--data-dir', dataDir, '--audit', audit, '--source-dir', sourceDir];
    return { dataDir, audit, storageFile, args, data, write };
}

test('CLI默认仅生成预览，不改变生产storage或创建imports/media目录', t => {
    const f = cliFixture(t), before = fs.readFileSync(f.storageFile);
    const result = spawnSync(process.execPath, f.args, { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readFileSync(f.storageFile), before);
    assert.deepEqual(fs.readdirSync(f.dataDir), ['calendar_storage.json']);
    assert.ok(fs.existsSync(path.join(f.audit, 'staged-calendar-storage.json')));
    assert.equal((result.stdout + result.stderr).includes('SENSITIVE_SYNTHETIC_BODY_ABC'), false);
});

test('CLI文本校验失败在写预览前停止且日志不包含正文diff', t => {
    const f = cliFixture(t), before = fs.readFileSync(f.storageFile);
    f.data.txtRecords[0].body = 'Different synthetic body';
    f.write(path.join(f.audit, 'txt-records-private.json'), f.data.txtRecords);
    const result = spawnSync(process.execPath, f.args, { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1);
    assert.deepEqual(fs.readFileSync(f.storageFile), before);
    assert.equal(fs.existsSync(path.join(f.audit, 'import-plan.json')), false);
    assert.equal((result.stdout + result.stderr).includes('SENSITIVE_SYNTHETIC_BODY_ABC'), false,
        'CLI错误信息不能输出私人正文差异');
});

test('CLI apply的原storage哈希不符时，在任何写入前停止', t => {
    const f = cliFixture(t), before = fs.readFileSync(f.storageFile);
    const result = spawnSync(process.execPath, [...f.args, '--apply', '--expected-storage-sha', '0'.repeat(64)],
        { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1);
    assert.deepEqual(fs.readFileSync(f.storageFile), before);
    assert.deepEqual(fs.readdirSync(f.dataDir), ['calendar_storage.json']);
});
