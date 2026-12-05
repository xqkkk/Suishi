'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const Model = require('../shared/sync-model'), Diary = require('../shared/diary-native'), Source = require('../shared/diary-import-source'), Calendar = require('../shared/calendar-native');
const Metadata = require('../shared/desktop-routine-metadata'), Run = require('./routine-metadata-copy');
const clone = value => JSON.parse(JSON.stringify(value));
const T = Date.parse('2026-10-01T02:03:04.567Z');
function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-routine-metadata-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const tables = { routine: { name: 'Daily Routine', data: { '2026-10-1': { text: '已有日历正文', color: 'red', tags: ['原格标签'], custom: { keep: [1, null, true] } }, '2026-10-2': { text: '', color: 'green' } }, todoData: {}, todos: [] }, other: { name: 'Other', data: { '2026-10-1': { text: '其他日历', color: 'purple' } }, todoData: {}, todos: [] } };
    const doc = Model.docFromLegacy(tables, ['原格标签'], T - 1000); Model.saveDiaryCategory(doc, { id: 'routine-cat', name: 'daily routine' });
    const definitions = [
        { id: 'morning', date: '2026-10-1', at: T, title: '晨间记录', body: '蓝\n睡了八小时\n日记正文仍保留', address: '来源地点 A', condition: '晴', temperature: '23℃' },
        { id: 'night', date: '2026-10-1', at: T + 60000, title: '晚间记录', body: '第二份日记，不删除', address: '来源地点 B', condition: '阴', temperature: '24℃' },
        { id: 'next-day', date: '2026-10-2', at: T + 86400000, title: '', body: '别的日期完整保留', address: '来源地点 C', condition: '雨', temperature: '0℃' }
    ];
    for (const item of definitions) {
        const importPayload = { version: 1, sourceApp: '一本日记', batchId: 'synthetic-only', recordId: item.id, record: { content: item.body, createTime: item.at, recordTime: item.at - 1000, weather: item.condition, temperature: item.temperature, address: item.address, unknownOriginal: { all: [0, false, null, '保留'] } }, assets: [], presentation: [] };
        Model.saveDiaryEntry(doc, { id: item.id, date: item.date, title: item.title, content: Source.pack(item.body, importPayload), category: 'routine-cat', tags: ['原标签'], images: ['synthetic-image-' + item.id], mood: '平静',
            details: { ...Diary.createDetails({ now: item.at }), occurredAt: item.at, recordedAt: item.at - 1000, weather: { condition: item.condition, temperature: item.temperature, code: 7, capturedAt: item.at - 2000 }, location: { address: item.address, latitude: 0, longitude: 123.456, accuracy: 6, capturedAt: item.at - 1000 }, device: { name: 'Synthetic Mac', platform: 'darwin', osVersion: 'synthetic', appVersion: 'test' }, appearance: { color: 'blue', backgroundType: 2 }, extraNativeMetadata: { custom: [1, true, null] } } });
        doc.diary.entries[item.id].unknownDiaryField = { original: [false, null, '不删除'] };
    }
    doc.tables.routine.days['2026-10-1'].unknownCellField = { keep: true };
    Model.saveCellMetadata(doc, 'routine', '2026-10-1', { location: { address: '用户已有地点' }, weather: { temperature: '用户原温度' }, timeZone: 'Asia/Shanghai' });
    Model.saveCellMetadata(doc, 'routine', '2026-10-1', { weather: { temperature: '' } });
    doc.calendarMetadata.routine['2026-10-1'].opaqueRecordExtension = { keep: [1, false] };
    tables.routine.calendarMetadata = clone(doc.calendarMetadata.routine);
    const storage = { syncDoc: JSON.stringify(doc), calendarTables: JSON.stringify(tables), customTags: '["原格标签"]', unchangedPreference: { value: true } };
    const storagePath = path.join(dir, 'calendar_storage.json'), planPath = path.join(dir, 'plan.private.json'), preferencesPath = path.join(dir, 'ui-preferences.json');
    fs.writeFileSync(storagePath, JSON.stringify(storage)); fs.writeFileSync(preferencesPath, JSON.stringify({ opacity: 0.65, activeWorkspace: 'journal' }));
    const plan = Metadata.buildPlan(storage); fs.writeFileSync(planPath, JSON.stringify(plan));
    const options = Run.optionsFor(['--storage', storagePath, '--plan', planPath, '--preferences', preferencesPath]);
    return { dir, storagePath, planPath, preferencesPath, storage, doc, tables, plan, options,
        read: () => JSON.parse(fs.readFileSync(storagePath)), write: value => fs.writeFileSync(storagePath, JSON.stringify(value)),
        apply(dependencies = {}) { const context = Metadata.prepare(options); return Run.run({ ...options, apply: true, expectedStorageSHA: context.report.storageSha256 }, { getCommands: () => [], ...dependencies }); } };
}
test('pure metadata transform keeps every diary/body/color/unknown field, same-day sources and registered clears', t => {
    const f = fixture(t), input = clone(f.storage), result = Metadata.transform(f.storage, f.plan), doc = JSON.parse(result.storage.syncDoc), tables = JSON.parse(result.storage.calendarTables);
    assert.deepEqual(f.storage, input); assert.deepEqual(doc.diary, f.doc.diary); assert.deepEqual(doc.tables, f.doc.tables);
    assert.deepEqual(tables.routine.data, f.tables.routine.data); assert.deepEqual(tables.other, f.tables.other); assert.deepEqual(doc.tables.routine.days['2026-10-1'].unknownCellField, { keep: true });
    const record = Model.readCellMetadata(doc, 'routine', '2026-10-1'); assert.equal(record.details.location.address, '用户已有地点'); assert.equal(record.details.weather.temperature, ''); assert.equal(record.sources.length, 2);
    assert.equal(record.details.location.latitude, 0); assert.equal(record.details.weather.condition, '晴'); assert.equal(record.details.occurredAt, T); assert.equal(record.details.createdAt, T - 1000);
    for (const id of ['morning', 'night']) {
        const source = record.sources.find(source => source.entryId === id); assert.deepEqual(source.snapshot, f.doc.diary.entries[id]); assert.deepEqual(source.nativeDetails.extraNativeMetadata, { custom: [1, true, null] });
        assert.equal(source.snapshot.content, f.doc.diary.entries[id].content); assert.equal(Diary.unpackContent(source.snapshot.content).source.record.unknownOriginal.all[3], '保留'); assert.equal(source.nativeDetails.appearance.color, 'blue');
        assert.equal(source.snapshotSha256, Metadata.digest(source.snapshot)); assert.equal(source.facts.title, f.doc.diary.entries[id].title);
    }
    assert.deepEqual(doc.calendarMetadata.routine['2026-10-1'].opaqueRecordExtension, { keep: [1, false] }); assert.deepEqual(tables.routine.calendarMetadata, doc.calendarMetadata.routine);
    assert.equal(result.counts.sources, 3); assert.ok(result.counts.conflictsPreserved >= 2); assert.equal(result.counts.diaryChanged + result.counts.textChanged + result.counts.colorChanged, 0);
    // The import has lower field clocks than genuine user edits on other clients.
    assert.equal(record.clocks['["occurredAt"]'], 0); assert.ok(record.clocks['["location","address"]'] > 0);
});
test('same and fresh plans are idempotent; receipts never substitute for complete ledger sources', t => {
    const f = fixture(t), first = Metadata.transform(f.storage, f.plan), again = Metadata.transform(first.storage, f.plan), fresh = Metadata.transform(first.storage, Metadata.buildPlan(first.storage));
    assert.equal(again.changed, false); assert.equal(again.counts.alreadyApplied, 2); assert.deepEqual(again.storage, first.storage); assert.deepEqual(fresh.storage, first.storage);
    const missing = clone(first.storage), doc = JSON.parse(missing.syncDoc), tables = JSON.parse(missing.calendarTables); doc.calendarMetadata.routine['2026-10-2'].sources = []; tables.routine.calendarMetadata['2026-10-2'].sources = []; missing.syncDoc = JSON.stringify(doc); missing.calendarTables = JSON.stringify(tables);
    const repaired = Metadata.transform(missing, Metadata.buildPlan(missing)); assert.equal(repaired.counts.sources, 1); assert.equal(Model.readCellMetadata(JSON.parse(repaired.storage.syncDoc), 'routine', '2026-10-2').sources.length, 1);
});
test('later diary edits append immutable new version snapshots and keep previous primary', t => {
    const f = fixture(t), first = Metadata.transform(f.storage, f.plan), storage = clone(first.storage), doc = JSON.parse(storage.syncDoc), old = clone(doc.calendarMetadata.routine['2026-10-1'].sources.find(source => source.entryId === 'morning'));
    Model.saveDiaryEntry(doc, { ...doc.diary.entries.morning, id: 'morning', content: Diary.replaceBody(doc.diary.entries.morning.content, '用户后来编辑的新正文'), details: { location: { address: '后来修改地点' }, weather: { condition: '雪' } } }); storage.syncDoc = JSON.stringify(doc);
    const stale = Metadata.transform(storage, f.plan); assert.equal(stale.changed, false); assert.equal(stale.outcomes.find(day => day.date === '2026-10-01').reason, 'SOURCE_EDITED_SINCE_AUDIT');
    const next = Metadata.transform(storage, Metadata.buildPlan(storage)), updated = JSON.parse(next.storage.syncDoc), record = Model.readCellMetadata(updated, 'routine', '2026-10-1'), versions = record.sources.filter(source => source.entryId === 'morning');
    assert.equal(versions.length, 2); assert.deepEqual(versions.find(source => source.id === old.id), old); assert.equal(record.details.location.address, '用户已有地点');
    assert.equal(Diary.visibleBody(versions.find(source => source.id !== old.id).snapshot.content), '用户后来编辑的新正文'); assert.deepEqual(updated.diary, doc.diary);
});
test('metadata survives remote merge, legacy/full export and a later user diary purge', t => {
    const f = fixture(t), doc = JSON.parse(Metadata.transform(f.storage, f.plan).storage.syncDoc), remote = clone(f.doc); Model.saveCellMetadata(remote, 'routine', '2026-10-1', { location: { address: '另一设备的新地点' } });
    const merged = Model.mergeDocs([remote, doc]); assert.equal(Model.readCellMetadata(merged, 'routine', '2026-10-1').details.location.address, '另一设备的新地点'); assert.equal(Model.readCellMetadata(merged, 'routine', '2026-10-1').sources.length, 2);
    const ledger = clone(merged.calendarMetadata); for (const id of ['morning', 'night', 'next-day']) Model.permanentlyDeleteDiaryEntry(merged, id);
    const purged = Model.purgeTombstones(merged, Date.now() + 366 * 86400000); assert.deepEqual(purged.calendarMetadata, ledger);
    const legacy = Model.docToLegacy(purged); assert.deepEqual(legacy.tables.routine.calendarMetadata, ledger.routine);
    const restored = Model.docFromLegacy(legacy.tables, legacy.customTags, Date.now()); assert.equal(Model.readCellMetadata(restored, 'routine', '2026-10-1').sources.length, 2);
    const fullExport = JSON.parse(JSON.stringify(purged)); assert.equal(Model.readCellMetadata(fullExport, 'routine', '2026-10-2').sources[0].snapshotSha256, Metadata.digest(f.doc.diary.entries['next-day']));
    const images = Model.collectDiaryImages(Model.collectCellSourceEntries(fullExport)); assert.ok(images.includes('synthetic-image-morning')); assert.ok(images.includes('synthetic-image-next-day'));
});
test('excluded lifecycle entries remain exact; hidden normal diaries still copy and invalid dates are reported', t => {
    const f = fixture(t), doc = clone(f.doc);
    for (const [id, details] of [['trash', { trashedAt: T }], ['template', { template: true }], ['draft', { draft: true }], ['revision', { revisionOf: 'morning' }], ['event', { recordKind: 'event' }], ['hidden', { hidden: true }]]) Model.saveDiaryEntry(doc, { ...doc.diary.entries.morning, id, title: id, details });
    doc.diary.entries.deleted = { deleted: true, category: 'routine-cat', updatedAt: T }; doc.diary.entries.invalidDate = { ...clone(doc.diary.entries.morning), date: '2026-02-30' };
    const storage = { ...f.storage, syncDoc: JSON.stringify(doc) }, plan = Metadata.buildPlan(storage), result = Metadata.transform(storage, plan);
    assert.equal(plan.summary.entries, 4); assert.equal(plan.excluded.length, 7); assert.deepEqual(JSON.parse(result.storage.syncDoc).diary, doc.diary);
});
test('source member/metadata/identity changes hold safely without touching other days', t => {
    const f = fixture(t), storage = clone(f.storage), doc = JSON.parse(storage.syncDoc); Model.saveDiaryEntry(doc, { ...doc.diary.entries.morning, id: 'extra', title: '同日新增' }); storage.syncDoc = JSON.stringify(doc);
    const next = Metadata.transform(storage, f.plan); assert.equal(next.counts.skipped, 1); assert.equal(next.counts.applied, 1); assert.deepEqual(JSON.parse(next.storage.syncDoc).diary, doc.diary); assert.equal(Model.readCellMetadata(JSON.parse(next.storage.syncDoc), 'routine', '2026-10-1').sources.length, 0);
    const changed = clone(f.storage), c = JSON.parse(changed.syncDoc); Model.saveCellMetadata(c, 'routine', '2026-10-1', { device: { name: '用户后改设备' } }); changed.syncDoc = JSON.stringify(c); const held = Metadata.transform(changed, f.plan); assert.equal(held.outcomes[0].reason, 'TARGET_METADATA_CHANGED_SINCE_AUDIT');
    c.tables.routine.archive = { archived: true, updatedAt: T }; changed.syncDoc = JSON.stringify(c); assert.throws(() => Metadata.transform(changed, f.plan), error => error.code === 'TARGET_TABLE_ARCHIVED');
});
test('canonical/legacy divergence is held; legacy-only metadata and opaque extensions are preserved', t => {
    const f = fixture(t), storage = clone(f.storage), tables = JSON.parse(storage.calendarTables); tables.routine.calendarMetadata['2026-10-1'].values['["location","address"]'] = 'legacy另一地点'; tables.routine.calendarMetadata['2026-10-1'].details.location.address = 'legacy另一地点'; storage.calendarTables = JSON.stringify(tables);
    const held = Metadata.transform(storage, Metadata.buildPlan(storage)); assert.equal(held.outcomes[0].reason, 'TARGET_METADATA_PROJECTIONS_DIVERGED'); assert.equal(held.counts.applied, 1);
    const legacyOnly = clone(f.storage), doc = JSON.parse(legacyOnly.syncDoc); delete doc.calendarMetadata; legacyOnly.syncDoc = JSON.stringify(doc); const copied = Metadata.transform(legacyOnly, Metadata.buildPlan(legacyOnly)), result = JSON.parse(copied.storage.syncDoc);
    assert.equal(Model.readCellMetadata(result, 'routine', '2026-10-1').details.location.address, '用户已有地点'); assert.deepEqual(result.calendarMetadata.routine['2026-10-1'].opaqueRecordExtension, { keep: [1, false] });
});
test('old trash/strip plans, incomplete JSON and forged diary/primary edits are rejected', t => {
    const f = fixture(t), old = clone(f.plan); old.kind = 'daily-routine-consolidation-audit'; assert.throws(() => Metadata.transform(f.storage, old), error => error.code === 'INVALID_METADATA_ONLY_PLAN');
    const action = clone(f.plan); action.days[0].sourceEntries[0].action = 'migrate-and-trash'; assert.throws(() => Metadata.transform(f.storage, action), error => error.code === 'INVALID_METADATA_PLAN_ENTRY');
    const incomplete = clone(f.storage), doc = JSON.parse(incomplete.syncDoc); doc.diary.entries.morning.unknownDiaryField.bad = Infinity; incomplete.syncDoc = doc; assert.throws(() => Metadata.buildPlan(incomplete), error => error.code === 'INCOMPLETE_JSON_VALUE');
    const changed = Metadata.transform(f.storage, f.plan).storage, bodyDoc = JSON.parse(changed.syncDoc); bodyDoc.diary.entries.morning.content = '不得改正文'; const wrong = { ...changed, syncDoc: JSON.stringify(bodyDoc) }; assert.throws(() => Metadata.verifyMetadataOnly(f.storage, wrong, 'routine'), error => error.code === 'DIARY_OR_CALENDAR_DATA_CHANGED');
    const primary = JSON.parse(changed.syncDoc); primary.calendarMetadata.routine['2026-10-1'].values['["location","address"]'] = '不允许覆盖'; assert.throws(() => Metadata.verifyMetadataOnly(f.storage, { ...changed, syncDoc: JSON.stringify(primary) }, 'routine'), error => error.code === 'EXISTING_PRIMARY_CHANGED');
});
test('audit and dry-run never write storage, apply has complete private backup and exact source snapshots', t => {
    const f = fixture(t), before = fs.readFileSync(f.storagePath); assert.equal(Run.run(f.options).status, 'dry-run'); assert.deepEqual(fs.readFileSync(f.storagePath), before);
    const output = path.join(f.dir, 'new-plan.private.json'), report = Run.run(Run.optionsFor(['--storage', f.storagePath, '--plan', output, '--audit'])); assert.equal(report.summary.entries, 3); assert.equal(fs.statSync(output).mode & 0o777, 0o600); assert.deepEqual(fs.readFileSync(f.storagePath), before);
    assert.throws(() => Run.optionsFor([]), /EXPLICIT_STORAGE/); assert.throws(() => Run.optionsFor(['--storage', f.storagePath, '--plan', f.storagePath]), /DISTINCT/);
    const applied = f.apply(); assert.equal(applied.status, 'applied'); assert.deepEqual(fs.readFileSync(path.join(applied.backupDir, 'calendar_storage.before.json')), before);
    const result = JSON.parse(f.read().syncDoc); assert.deepEqual(result.diary, f.doc.diary); assert.deepEqual(result.tables, f.doc.tables);
    assert.ok(JSON.parse(fs.readFileSync(f.preferencesPath)).pendingSyncTimestamp); for (const name of ['calendar_storage.before.json', 'plan.private.json', 'ui-preferences.before.json']) assert.equal(fs.statSync(path.join(applied.backupDir, name)).mode & 0o777, 0o600);
    const after = fs.readFileSync(f.storagePath), repeat = f.apply(); assert.equal(repeat.changed, false); assert.equal(repeat.counts.alreadyApplied, 2); assert.deepEqual(fs.readFileSync(f.storagePath), after);
});
test('expected SHA, stopped-app guard, lock and final storage/plan/preferences CAS are mandatory', t => {
    const f = fixture(t), before = fs.readFileSync(f.storagePath); assert.throws(() => Run.run({ ...f.options, apply: true }, { getCommands: () => [] }), error => error.code === 'EXPECTED_STORAGE_SHA_REQUIRED_OR_CHANGED');
    assert.throws(() => f.apply({ getCommands: () => ['/Synthetic/Chronicle.app/Contents/MacOS/Chronicle'] }), /quit Chronicle/); assert.deepEqual(fs.readFileSync(f.storagePath), before);
    let external; assert.throws(() => f.apply({ beforeCommit: () => { const value = f.read(); value.concurrentWriter = true; external = Buffer.from(JSON.stringify(value)); fs.writeFileSync(f.storagePath, external); } }), error => error.code === 'STORAGE_CHANGED_BEFORE_COMMIT'); assert.deepEqual(fs.readFileSync(f.storagePath), external); assert(!fs.existsSync(f.storagePath + '.daily-routine-consolidation.lock'));
    fs.writeFileSync(f.storagePath, before); const plan = fs.readFileSync(f.planPath); assert.throws(() => f.apply({ beforeCommit: () => fs.appendFileSync(f.planPath, ' ') }), error => error.code === 'PLAN_CHANGED_BEFORE_COMMIT'); assert.deepEqual(fs.readFileSync(f.storagePath), before); fs.writeFileSync(f.planPath, plan);
    assert.throws(() => f.apply({ beforeCommit: () => fs.writeFileSync(f.preferencesPath, '{"concurrent":true}') }), error => error.code === 'PREFERENCES_CHANGED_BEFORE_COMMIT'); assert.deepEqual(fs.readFileSync(f.storagePath), before);
});
test('crash after atomic storage copy can retry sync signaling without adding/removing sources or changing diaries', t => {
    const f = fixture(t); assert.throws(() => f.apply({ afterStorageCommit: () => { throw Error('synthetic crash after storage commit'); } }), /synthetic crash/);
    const beforeRetry = fs.readFileSync(f.storagePath), doc = JSON.parse(f.read().syncDoc); assert.deepEqual(doc.diary, f.doc.diary); assert.equal(Model.readCellMetadata(doc, 'routine', '2026-10-1').sources.length, 2); assert(!JSON.parse(fs.readFileSync(f.preferencesPath)).pendingSyncTimestamp);
    const recovered = f.apply(); assert.equal(recovered.counts.alreadyApplied, 2); assert.deepEqual(fs.readFileSync(f.storagePath), beforeRetry); assert.ok(JSON.parse(fs.readFileSync(f.preferencesPath)).pendingSyncTimestamp);
    const failure = fs.readdirSync(path.join(f.dir, '_merge_backup')).map(name => path.join(f.dir, '_merge_backup', name, 'failure.json')).find(file => fs.existsSync(file)); assert.equal(JSON.parse(fs.readFileSync(failure)).storageCommitted, true);
});
