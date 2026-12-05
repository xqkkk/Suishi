'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const Migration = require('./migrate-native-diary');
const Source = require('../shared/diary-import-source');
const Native = require('../shared/diary-native');
const Model = require('../shared/sync-model');
const clone = value => JSON.parse(JSON.stringify(value));
const when = Date.UTC(2026, 9, 1, 14, 32, 41, 321);
function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-migration-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const original = Buffer.from('synthetic original bytes'), thumb = Buffer.from('synthetic thumbnail');
    const hash = Migration.sha256(original), id = 'img_' + hash.slice(0, 16);
    const asset = { id, sourceName: 'synthetic.png', filename: id + '.jpg', sha256: hash, mime: 'image/png', bytes: original.length, width: 1200, height: 800,
        thumbnail: id + '_t.jpg', thumbnailSha256: Migration.sha256(thumb), thumbnailBytes: thumb.length };
    const record = { uuid: 'synthetic-entry', title: 'Synthetic title', content: 'PRIVATE_SYNTHETIC_SENTINEL\r\n  body  ',
        createTime: when, updateTime: when + 1, recordTime: null, address: 'Synthetic location', latitude: 0, longitude: 0,
        weather: '晴', temperature: '21℃～26℃', device: 'Synthetic phone', color: '#f8f8f8', bt: 2, contentType: 1, top: when };
    const source = { version: 1, sourceApp: '一本日记', batchId: 'synthetic-batch', recordId: record.uuid,
        record, presentation: [], assets: [asset], catalogs: { categories: [], tags: [] } };
    const doc = Model.createEmptyDoc();
    doc.customUnknown = { preserve: ['all', 0, false] };
    doc.tables.keep = { arbitrary: 'keep non-normalized calendar exactly' };
    doc.diary.unknown = { keep: true };
    doc.diary.entries.imported = { date: '2026-10-1', title: record.title, content: Source.pack(record.content, source),
        category: '', tags: ['one', 'two'], images: [id], mood: '', createdAt: when, updatedAt: when + 100, unknown: [1, 2] };
    doc.diary.entries.deleted = { deleted: true, updatedAt: when - 1, extra: 'preserved tombstone' };
    const storage = { syncDoc: JSON.stringify(doc), journalAutoContext: 'off', calendarTables: 'raw legacy data', custom: [1, false] };
    const options = Migration.argumentsFor(['--storage', path.join(dir, 'calendar_storage.json')]);
    fs.mkdirSync(options.mediaDir);
    fs.writeFileSync(path.join(options.mediaDir, asset.filename), original);
    fs.writeFileSync(path.join(options.mediaDir, asset.thumbnail), thumb);
    fs.writeFileSync(options.storagePath, JSON.stringify(storage, null, 2) + '\n');
    return { dir, doc, storage, asset, options, original, source };
}
test('迁移原生详情完整、原正文Source和所有既有字段精确保持，二次零变化', t => {
    const f = fixture(t), copy = clone(f.storage), first = Migration.migrateStorage(f.storage);
    assert.deepEqual(f.storage, copy);
    assert.equal(first.counts.changedEntries, 1);
    assert.equal(first.counts.sourceOnlyContentUnchanged, 1);
    assert.equal(first.counts.nativeWithoutSourcePanel, 1);
    assert.equal(first.counts.nullableRecordedAt, 1);
    assert.equal(first.counts.coordinates, 1, '零经纬度不是缺失值');
    assert.equal(first.counts.imageAttachmentsWithDimensions, 1);
    for (const key of ['markdown', 'pinned', 'imageAttachments', 'device', 'weather', 'location', 'exactOccurredAt']) assert.equal(first.counts[key], 1);
    const entry = first.doc.diary.entries.imported;
    assert.deepEqual(Source.unpack(entry.content).source, f.source);
    assert.equal(entry.details.occurredAt, when);
    assert.equal(entry.details.recordedAt, null);
    assert.equal(entry.details.weather.temperature, '21℃～26℃');
    assert.deepEqual(first.doc.customUnknown, f.doc.customUnknown);
    assert.deepEqual(first.doc.tables, f.doc.tables);
    assert.deepEqual(first.doc.diary.unknown, f.doc.diary.unknown);
    assert.deepEqual(first.doc.diary.entries.deleted, f.doc.diary.entries.deleted);
    assert.deepEqual(Migration.migrateStorage(first.storage).storage, first.storage);
    assert.equal(Migration.migrateStorage(first.storage).counts.changedEntries, 0);
    assert.equal(Migration.migrateStorage(first.storage).changed, false);
});
test('最新原生详情优先、无需来源面板；增加兼容载体不改可见正文', t => {
    const f = fixture(t), storage = clone(f.storage), doc = JSON.parse(storage.syncDoc);
    const native = Native.normalizeEntry(doc.diary.entries.imported);
    native.details.device.name = 'Edited device';
    native.detailsClocks['details.device'] = when + 1000;
    doc.diary.entries.imported = native; storage.syncDoc = JSON.stringify(doc);
    const result = Migration.migrateStorage(storage);
    assert.equal(result.doc.diary.entries.imported.details.device.name, 'Edited device');
    assert.equal(result.counts.contentChanged, 1);
    assert.equal(Native.visibleBody(result.doc.diary.entries.imported.content), f.source.record.content);
    assert.equal(Migration.migrateStorage(result.storage).changed, false);
});
test('dry-run只写0600审计快照，业务数据和全量原件均不变', t => {
    const f = fixture(t), before = fs.readFileSync(f.options.storagePath), media = Migration.hashMediaDirectory(f.options.mediaDir);
    const report = Migration.run(f.options);
    assert.equal(report.status, 'validated_dry_run');
    assert.equal(report.media.originalImages, 1); assert.equal(report.media.previews, 1);
    assert.equal(report.media.expectedHashVerified, 2);
    assert.deepEqual(fs.readFileSync(f.options.storagePath), before);
    assert.deepEqual(Migration.hashMediaDirectory(f.options.mediaDir), media);
    for (const file of [f.options.snapshot, f.options.report, f.options.report + '.media.json']) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.ok(!fs.readFileSync(f.options.report, 'utf8').includes('PRIVATE_SYNTHETIC_SENTINEL'));
    assert.ok(!fs.existsSync(path.join(f.dir, '_merge_backup')));
});
test('规范化会裁剪标题、标签或丢条目时提前拒绝，绝不写预览或业务数据', t => {
    const f = fixture(t);
    for (const patch of [{ title: 'long'.repeat(40) }, { tags: ['same', 'SAME'] }, { createdAt: 0 }]) {
        const storage = clone(f.storage), doc = JSON.parse(storage.syncDoc);
        Object.assign(doc.diary.entries.imported, patch); storage.syncDoc = JSON.stringify(doc);
        fs.writeFileSync(f.options.storagePath, JSON.stringify(storage));
        const before = fs.readFileSync(f.options.storagePath);
        assert.throws(() => Migration.run(f.options), /Normalization would change/);
        assert.deepEqual(fs.readFileSync(f.options.storagePath), before);
        assert.ok(!fs.existsSync(f.options.snapshot));
    }
});
test('原图篡改、缺失、路径穿越或媒体符号链接均拒绝', t => {
    const f = fixture(t), originalFile = path.join(f.options.mediaDir, f.asset.filename);
    fs.writeFileSync(originalFile, 'corrupt');
    assert.throws(() => Migration.run(f.options), /SHA256 mismatch/);
    fs.unlinkSync(originalFile);
    assert.throws(() => Migration.run(f.options), /missing/);
    fs.symlinkSync(f.options.storagePath, originalFile);
    assert.throws(() => Migration.run(f.options), /symlinks/);
    assert.throws(() => Migration.mediaRequirements(f.doc, [{ ...f.asset, filename: '../escape.jpg' }]), /Unsafe/);
});
test('apply强制expected SHA和程序停止，错误时原文件不变', t => {
    const f = fixture(t), plan = Migration.build(f.options), before = fs.readFileSync(f.options.storagePath);
    const stopped = { getCommands: () => [] };
    assert.throws(() => Migration.applyMigration(f.options, plan, stopped), /expected-sha/);
    assert.throws(() => Migration.applyMigration({ ...f.options, expectedSha: '0'.repeat(64) }, plan, stopped), /SHA256/);
    assert.throws(() => Migration.applyMigration({ ...f.options, expectedSha: plan.report.storageSha256 }, plan,
        { getCommands: () => ['/Applications/Chronicle.app/Contents/MacOS/Chronicle'] }), /quit Chronicle/);
    assert.deepEqual(fs.readFileSync(f.options.storagePath), before);
    assert.ok(!fs.existsSync(path.join(f.dir, '_merge_backup')));
});
test('正式apply保存完整before+媒体hash后原子替换，重跑不写业务文件', t => {
    const f = fixture(t), plan = Migration.build(f.options), backupDir = path.join(f.dir, 'backup'), media = Migration.hashMediaDirectory(f.options.mediaDir);
    const report = Migration.applyMigration({ ...f.options, expectedSha: plan.report.storageSha256, backupDir }, plan, { getCommands: () => [] });
    assert.equal(report.status, 'applied');
    assert.deepEqual(fs.readFileSync(path.join(backupDir, 'calendar_storage.before.json')), plan.before);
    assert.deepEqual(fs.readFileSync(f.options.storagePath), plan.after);
    assert.deepEqual(Migration.hashMediaDirectory(f.options.mediaDir), media);
    assert.equal(fs.statSync(f.options.storagePath).mode & 0o777, 0o600);
    const next = Migration.build(f.options), originalInode = fs.statSync(f.options.storagePath).ino;
    assert.equal(next.result.counts.changedEntries, 0);
    const repeated = Migration.applyMigration({ ...f.options, expectedSha: next.report.storageSha256 }, next, { getCommands: () => [] });
    assert.equal(repeated.status, 'unchanged');
    assert.equal(fs.statSync(f.options.storagePath).ino, originalInode);
});
test('最后提交前程序重启或原图变化，中止并保留原文件', t => {
    for (const kind of ['restart', 'media']) {
        const f = fixture(t), plan = Migration.build(f.options); let calls = 0;
        const getCommands = () => {
            if (++calls === 2) {
                if (kind === 'restart') return ['/other/我的日历.app/Contents/MacOS/我的日历'];
                fs.writeFileSync(path.join(f.options.mediaDir, f.asset.filename), 'changed meanwhile');
            }
            return [];
        };
        assert.throws(() => Migration.applyMigration({ ...f.options, expectedSha: plan.report.storageSha256 }, plan, { getCommands }));
        assert.deepEqual(fs.readFileSync(f.options.storagePath), plan.before);
        assert.ok(!fs.existsSync(f.options.storagePath + '.native-migration.lock'));
    }
});
test('dry-run输出不能通过路径或父层符号链接覆盖输入和媒体', t => {
    const f = fixture(t);
    for (const snapshot of [f.options.storagePath, path.join(f.options.mediaDir, 'new.json')]) {
        assert.throws(() => Migration.run({ ...f.options, snapshot }), /Output must/);
    }
    fs.symlinkSync(f.dir, path.join(f.dir, 'alias'));
    assert.throws(() => Migration.run({ ...f.options, snapshot: path.join(f.dir, 'alias', 'calendar_storage.json') }), /Output must/);
});
test('CLI失败不输出私人正文，进程检查覆盖Mac与Windows主进程', t => {
    const f = fixture(t), result = spawnSync(process.execPath, [__filename.replace('.test.js', '.js'), '--storage', f.options.storagePath, '--apply'], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.ok(!result.stderr.includes('PRIVATE_SYNTHETIC_SENTINEL'));
    for (const processName of ['/tmp/Chronicle.app/Contents/MacOS/Chronicle', '/tmp/Electron.app/Contents/MacOS/Electron .',
        'C:\\Programs\\Chronicle.exe --flag', 'C:\\Programs\\electron.exe .']) assert.equal(Migration.appIsRunning([processName]), true);
    assert.equal(Migration.appIsRunning(['/Applications/Notes.app/Contents/MacOS/Notes', '/tmp/Electron.app/Contents/MacOS/Electron --type=renderer', '/usr/bin/node tools/migrate-native-diary.js']), false);
});
