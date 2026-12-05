'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Native = require('../shared/diary-native');
const Source = require('../shared/diary-import-source');
const Model = require('../shared/sync-model');
const clone = value => JSON.parse(JSON.stringify(value));
const when = Date.UTC(2026, 9, 1, 15, 47, 38, 123);

function imported() {
    const record = { uuid: 'synthetic-id', createTime: when, updateTime: when + 321, recordTime: null,
        content: '  Synthetic body\r\n第二行  ', title: 'Synthetic title', address: 'Synthetic place', latitude: -12.25,
        longitude: 123.5, weather: '晴', temperature: '21℃～26℃', device: 'Original synthetic device',
        color: '#F8F8F8', bt: 2, contentType: 1, top: when - 1000, unknown: { preserved: true } };
    const payload = { version: 1, sourceApp: '一本日记', batchId: 'synthetic-batch', recordId: record.uuid,
        record, catalogs: { categories: [{ deleted: true }], tags: [] }, presentation: [],
        assets: [{ id: 'img_1234567890abcdef', sourceName: 'synthetic.jpeg', filename: 'img_1234567890abcdef.jpg',
            mime: 'image/png', bytes: 42, width: 1200, height: 800, sha256: 'f'.repeat(64), thumbnail: 'img_1234567890abcdef_t.jpg', thumbnailBytes: 12, thumbnailSha256: 'e'.repeat(64) }] };
    const entry = { title: record.title, content: Source.pack(record.content, payload), date: '2026-10-1',
        tags: ['synthetic'], images: ['img_1234567890abcdef'], category: 'existing-cat', mood: '',
        createdAt: when, updatedAt: when + 10000 };
    const doc = Model.createEmptyDoc(); doc.diary.entries.imported = clone(entry);
    return { entry, record, payload, doc };
}
function save(doc, id, overrides = {}) {
    const existing = doc.diary.entries[id];
    return Model.saveDiaryEntry(doc, { ...existing, id, ...overrides });
}
// Frozen pre-native v2 contract: unknown extension fields are discarded and the
// entire content string is retained; updates replace the whole diary entry.
function legacyRoundtrip(doc) {
    const result = clone(doc);
    for (const [id, value] of Object.entries(result.diary.entries)) {
        if (value.deleted) { result.diary.entries[id] = { deleted: true, updatedAt: value.updatedAt }; continue; }
        result.diary.entries[id] = Object.fromEntries(['date', 'title', 'content', 'category', 'tags', 'images', 'mood', 'createdAt', 'updatedAt'].map(key => [key, value[key]]));
        result.diary.entries[id].title = String(value.title || '').trim().slice(0, 120);
        result.diary.entries[id].images = (value.images || []).slice(0, 20);
        result.diary.entries[id].mood = String(value.mood || '').slice(0, 8);
    }
    return result;
}

test('导入迁移纯克隆、全精度原生化，未编辑的正文与Source字节完全不变', () => {
    const f = imported(), original = clone(f.doc), next = Native.migrateDoc(f.doc), entry = next.diary.entries.imported;
    assert.deepEqual(f.doc, original);
    assert.equal(entry.content, f.entry.content);
    assert.equal(entry.createdAt, when);
    assert.deepEqual(entry.images, f.entry.images);
    assert.equal(entry.details.occurredAt, when);
    assert.equal(entry.details.recordedAt, null);
    assert.equal(entry.details.modifiedAt, f.record.updateTime);
    assert.equal(entry.details.device.name, f.record.device);
    assert.equal(entry.details.location.latitude, -12.25);
    assert.equal(entry.details.weather.temperature, f.record.temperature);
    assert.equal(entry.details.appearance.backgroundType, 2);
    assert.equal(entry.details.format, 'markdown');
    assert.equal(entry.details.pinnedAt, f.record.top);
    assert.equal(entry.attachments[0].width, 1200);
    assert.equal(entry.attachments[0].height, 800);
    assert.deepEqual(Native.unpackContent(entry.content).source.record, f.record);
    assert.ok(Object.values(entry.detailsClocks).every(value => value === 0));
    assert.deepEqual(Native.migrateDoc(next), next);
});

test('一本日记千倍坐标只在越界且整对换算合法时恢复，不改变Source和普通度数', () => {
    for (const [raw, expected] of [
        [[31171.051, 121529.182], [31.171051, 121.529182]],
        [[-12345.678, -98765.432], [-12.345678, -98.765432]],
        [[31.17, 121.52], [31.17, 121.52]], [[0, 0], [0, 0]],
        [[null, 121000], [null, 121000]], [[999999, 999999], [999999, 999999]],
        [[120, 200], [120, 200]], [[500, 100000], [500, 100000]]
    ]) assert.deepEqual(Native.sourceCoordinates(...raw), { latitude: expected[0], longitude: expected[1] });
    const f = imported(); f.payload.record.latitude = 31171.051; f.payload.record.longitude = 121529.182;
    f.doc.diary.entries.imported.content = Source.pack(f.payload.record.content, f.payload);
    const originalContent = f.doc.diary.entries.imported.content, migrated = Native.migrateDoc(f.doc).diary.entries.imported;
    assert.equal(migrated.content, originalContent);
    assert.equal(migrated.details.location.latitude, 31.171051);
    assert.equal(migrated.details.location.longitude, 121.529182);
    assert.deepEqual(Source.unpack(migrated.content).source.record, f.payload.record);
});

test('旧版已投影的千倍坐标仅修复来源相同的零clock字段，不覆盖显式用户编辑', () => {
    const f = imported(); f.payload.record.latitude = 31171.051; f.payload.record.longitude = 121529.182;
    f.doc.diary.entries.imported.content = Source.pack(f.payload.record.content, f.payload);
    const current = Native.migrateDoc(f.doc), entry = current.diary.entries.imported;
    entry.details.location.latitude = 31171.051; entry.details.location.longitude = 121529.182;
    const repaired = Native.migrateDoc(current).diary.entries.imported;
    assert.equal(repaired.details.location.latitude, 31.171051);
    assert.equal(repaired.detailsClocks['details.location'], 0);
    assert.equal(repaired.content, entry.content);
    entry.detailsClocks['details.location'] = when + 10000;
    assert.equal(Native.migrateDoc(current).diary.entries.imported.details.location.latitude, 31171.051, '显式编辑的字段不能被来源快照覆盖');
    entry.detailsClocks['details.location'] = 0; entry.details.location.latitude = 32;
    assert.equal(Native.migrateDoc(current).diary.entries.imported.details.location.latitude, 32, '不相等的旧坐标不猜测换算');
});

const decodedSourcePath = path.join(__dirname, '../.mac-build/yiben-import-audit/decoded/source.json');
test('现有537篇原备份的504对非空坐标全部恢复为合法度数，源记录不变', { skip: !fs.existsSync(decodedSourcePath) }, () => {
    const source = JSON.parse(fs.readFileSync(decodedSourcePath, 'utf8')), original = JSON.stringify(source);
    let pairs = 0, converted = 0;
    for (const record of source) {
        const details = Native.sourceDetails({ record });
        if (!Number.isFinite(record.latitude) || !Number.isFinite(record.longitude)) continue;
        pairs++;
        assert.ok(Math.abs(details.location.latitude) <= 90 && Math.abs(details.location.longitude) <= 180, '备份包含尚未解释的坐标编码');
        if (details.location.latitude !== record.latitude || details.location.longitude !== record.longitude) converted++;
    }
    assert.equal(source.length, 537); assert.equal(pairs, 504); assert.equal(converted, 504);
    assert.ok(JSON.stringify(source) === original, '源记录被修改');
});

test('新日记记录时间/首记设备并携带详情，真实变更才更新modifiedAt', () => {
    const doc = Model.createEmptyDoc(), details = Native.createDetails({ now: when, timeZone: 'Asia/Shanghai',
        device: { name: 'Synthetic Mac', platform: 'darwin', osVersion: 'Synthetic OS', appVersion: '1' } });
    const created = Model.saveDiaryEntry(doc, { id: 'native', date: 'wrong-date', title: 'Native note', content: 'Body',
        details, tags: [], images: [], mood: '平静' });
    assert.equal(created.changed, true);
    const entry = doc.diary.entries.native, firstModified = entry.details.modifiedAt;
    assert.equal(entry.date, '2026-10-1');
    assert.equal(entry.details.occurredAt, when);
    assert.equal(entry.details.recordedAt, when);
    assert.equal(entry.details.device.name, 'Synthetic Mac');
    assert.equal(Native.visibleBody(entry.content), 'Body');
    assert.ok(Native.unpackContent(entry.content).capsule);
    assert.equal(save(doc, 'native').changed, false);
    assert.equal(doc.diary.entries.native.details.modifiedAt, firstModified);
    save(doc, 'native', { content: Native.replaceBody(entry.content, 'Body edited') });
    assert.ok(doc.diary.entries.native.details.modifiedAt > firstModified);
    assert.equal(doc.diary.entries.native.details.device.name, 'Synthetic Mac');
});

test('新编辑器的details等于detailsBase时仍写入全部首记时间设备及初始附件', () => {
    const doc = Model.createEmptyDoc(), details = Native.createDetails({ now: when, timeZone: 'Asia/Shanghai', device: { name: 'Initial device', platform: 'android' } });
    const attachments = [{ id: 'initial-audio', kind: 'audio', mime: 'audio/mp4', name: 'initial.m4a', size: 42 }];
    Model.saveDiaryEntry(doc, { id: 'new-base', date: '2026-10-1', title: 'Initial', content: 'Body',
        details, detailsBase: clone(details), attachments, attachmentsBase: clone(attachments), mood: '安静', moodBase: '安静' });
    const entry = doc.diary.entries['new-base'];
    assert.equal(entry.details.occurredAt, when);
    assert.equal(entry.details.recordedAt, when);
    assert.equal(entry.details.device.name, 'Initial device');
    assert.equal(entry.details.device.platform, 'android');
    assert.deepEqual(entry.attachments, attachments);
    assert.equal(entry.mood, '安静');
    const restored = Model.normalizeDoc(legacyRoundtrip(doc)).diary.entries['new-base'];
    assert.equal(restored.details.occurredAt, when);
    assert.deepEqual(restored.attachments, attachments);
});

test('新详情经旧模型字段剥离与旧正文编辑后恢复，原始Source不能覆盖最新版', () => {
    const f = imported();
    save(f.doc, 'imported', { details: { weather: { condition: '雨', temperature: '18℃' }, pinnedAt: 0 }, mood: '新的心情🙂' });
    const edited = clone(f.doc.diary.entries.imported);
    const legacy = legacyRoundtrip(f.doc);
    assert.equal(legacy.diary.entries.imported.details, undefined);
    legacy.diary.entries.imported.content = legacy.diary.entries.imported.content.replace('Synthetic body', 'Legacy edited body');
    legacy.diary.entries.imported.mood = ''; // The old mobile editor omitted mood.
    legacy.diary.entries.imported.updatedAt = edited.updatedAt + 1000;
    const entry = Model.normalizeDoc(legacy).diary.entries.imported;
    assert.equal(entry.details.weather.condition, '雨');
    assert.equal(entry.details.pinnedAt, 0);
    assert.equal(entry.mood, '新的心情🙂');
    assert.equal(entry.details.modifiedAt, legacy.diary.entries.imported.updatedAt);
    assert.match(Native.visibleBody(entry.content), /Legacy edited body/);
    assert.deepEqual(Native.unpackContent(entry.content).source.record, f.record);
});

test('并发修改地点和天气按字段组合并，与合并顺序无关', () => {
    const { doc } = imported(), a = clone(doc), b = clone(doc);
    save(a, 'imported', { details: { location: { address: 'New place', latitude: 11, longitude: 22 } } });
    save(b, 'imported', { details: { weather: { condition: '阴', temperature: '20℃' } } });
    const ab = Model.mergeDocs([a, b]), ba = Model.mergeDocs([b, a]);
    assert.deepEqual(ab, ba);
    assert.equal(ab.diary.entries.imported.details.location.address, 'New place');
    assert.equal(ab.diary.entries.imported.details.weather.condition, '阴');
    assert.deepEqual(Model.mergeDocs([ab, a, b]), ab);
});

test('晚来的旧Source快照及旧客户端正文写入不能回退新字段或软删除', () => {
    const { doc } = imported(), old = clone(doc), current = clone(doc);
    save(current, 'imported', { details: { weather: { condition: '新天气' }, location: null, pinnedAt: 0, hidden: true } });
    Model.trashDiaryEntry(current, 'imported');
    old.diary.entries.imported.title = 'Late legacy title';
    old.diary.entries.imported.updatedAt = current.diary.entries.imported.updatedAt + 1000;
    const entry = Model.mergeDocs([current, old]).diary.entries.imported;
    assert.equal(entry.title, 'Late legacy title');
    assert.equal(entry.details.weather.condition, '新天气');
    assert.equal(entry.details.location, null);
    assert.equal(entry.details.pinnedAt, 0);
    assert.equal(entry.details.hidden, true);
    assert.ok(entry.details.trashedAt > 0);
});

test('编辑器detailsBase防止未改字段用旧表单覆盖刚同步的详情', () => {
    const { doc } = imported();
    const opened = Native.detailsForEntry(doc.diary.entries.imported);
    save(doc, 'imported', { details: { weather: { condition: 'Remote weather' } } });
    const editedForm = clone(opened); editedForm.location.address = 'User place';
    save(doc, 'imported', { detailsBase: opened, details: editedForm });
    assert.equal(doc.diary.entries.imported.details.weather.condition, 'Remote weather');
    assert.equal(doc.diary.entries.imported.details.location.address, 'User place');
});

test('相同顶层时钟的三路合并仍满足交换、结合、幂等，不受详情载体大小影响', () => {
    const { doc } = imported(), branches = ['A', 'B', 'C'].map(name => {
        const branch = clone(doc);
        save(branch, 'imported', { title: name, details: { ['unknown' + name]: { value: name.repeat(20) } } });
        branch.diary.entries.imported.updatedAt = 9999999999999;
        return branch;
    });
    const a = Model.mergeDocs(branches);
    assert.deepEqual(a, Model.mergeDocs([...branches].reverse()));
    assert.deepEqual(a, Model.mergeDocs([Model.mergeDocs(branches.slice(0, 2)), branches[2]]));
    assert.deepEqual(a, Model.mergeDocs([branches[0], Model.mergeDocs(branches.slice(1))]));
    assert.deepEqual(a, Model.mergeDocs([a, a]));
});

test('附件与未知详情字段保留，旧模型往返和只改正文都不丢失', () => {
    const { doc } = imported();
    const attachments = [{ id: 'synthetic-audio', kind: 'audio', mime: 'audio/mp4', name: 'synthetic.m4a', size: 123,
        duration: 2.25, original: { path: 'synthetic.m4a', bytes: 123, future: { preserve: true } } }];
    save(doc, 'imported', { attachments, details: { futureDetail: { extra: ['a', 0, false, null] } } });
    const loaded = Model.normalizeDoc(legacyRoundtrip(doc));
    assert.deepEqual(loaded.diary.entries.imported.attachments, attachments);
    assert.deepEqual(loaded.diary.entries.imported.details.futureDetail, { extra: ['a', 0, false, null] });
    const base = clone(attachments);
    save(loaded, 'imported', { attachments: [...attachments, { id: 'next', kind: 'file', size: 4 }] });
    save(loaded, 'imported', { attachmentsBase: base, attachments: base, content: Native.replaceBody(loaded.diary.entries.imported.content, 'Body only') });
    assert.equal(loaded.diary.entries.imported.attachments.length, 2);
});

test('超过20张图片不被截断，旧端裁剪后从附件载体恢复，新版删除仍生效', () => {
    const doc = Model.createEmptyDoc();
    const attachments = Array.from({ length: 27 }, (_, i) => ({ id: 'synthetic-image-' + i, kind: 'image', mime: 'image/png', name: i + '.png', size: i + 1 }));
    Model.saveDiaryEntry(doc, { id: 'many', date: '2026-10-1', title: 'Many images', content: 'Images body',
        details: Native.createDetails({ now: when }), attachments, images: attachments.map(x => x.id) });
    assert.equal(doc.diary.entries.many.images.length, 27);
    const old = legacyRoundtrip(doc);
    assert.equal(old.diary.entries.many.images.length, 20);
    const restored = Model.normalizeDoc(old);
    assert.equal(restored.diary.entries.many.images.length, 27);
    const kept = attachments.filter((_, index) => index !== 22);
    save(restored, 'many', { attachments: kept, images: kept.map(x => x.id) });
    const repeated = Model.normalizeDoc(legacyRoundtrip(restored));
    assert.equal(repeated.diary.entries.many.images.length, 26);
    assert.equal(repeated.diary.entries.many.images.includes(attachments[22].id), false);
    const plain = Model.createEmptyDoc();
    Model.saveDiaryEntry(plain, { id: 'plain', date: '2026-10-1', title: 'Plain legacy', content: 'Body', images: attachments.map(x => x.id) });
    assert.equal(Model.normalizeDoc(plain).diary.entries.plain.images.length, 27);
});

test('日期时间跨时区一致，未改保留秒毫秒，仅改日期也保留秒毫秒', () => {
    const china = Native.dateTimeParts(when, 'Asia/Shanghai');
    assert.equal(china.date, '2026-10-1'); assert.equal(china.time, '23:47');
    assert.equal(Native.timestampForDateTime('2026-10-01', '23:47', 'Asia/Shanghai', when), when);
    const nextDay = Native.timestampForDateTime('2026-10-02', '23:47', 'Asia/Shanghai', when);
    assert.equal(nextDay - when, 86400000);
    const changedTime = Native.timestampForDateTime('2026-10-01', '23:48', 'Asia/Shanghai', when);
    assert.equal(Native.dateTimeParts(changedTime, 'Asia/Shanghai').second, 0);
    assert.equal(changedTime % 1000, 0);
    const nearMidnight = Date.UTC(2026, 9, 1, 23, 30);
    assert.equal(Native.dateKeyForTimestamp(nearMidnight, 'Asia/Shanghai'), '2026-10-2');
    assert.equal(Native.dateKeyForTimestamp(nearMidnight, 'America/New_York'), '2026-10-1');
    assert.throws(() => Native.timestampForDateTime('2026-3-8', '02:30', 'America/New_York'), RangeError);
    assert.throws(() => Native.timestampForDateTime('2026-2-30', '12:00', 'Asia/Shanghai'), RangeError);
});

test('一端跨日改时间、旧端稍后只改正文时，日期仍跟随最新occurredAt', () => {
    const { doc } = imported();
    const a = clone(doc), old = legacyRoundtrip(doc);
    const moved = Native.timestampForDateTime('2026-10-02', '23:47', 'Asia/Shanghai', when);
    save(a, 'imported', { details: { occurredAt: moved } });
    old.diary.entries.imported.content = old.diary.entries.imported.content.replace('Synthetic body', 'Legacy later body');
    old.diary.entries.imported.updatedAt = a.diary.entries.imported.updatedAt + 1000;
    const merged = Model.mergeDocs([a, old]);
    assert.equal(merged.diary.entries.imported.date, '2026-10-2');
    assert.equal(merged.diary.entries.imported.details.occurredAt, moved);
    assert.match(Native.visibleBody(merged.diary.entries.imported.content), /Legacy later body/);
    assert.deepEqual(merged, Model.mergeDocs([old, a]));
    assert.deepEqual(merged, Model.mergeDocs([merged, a, old]));
});

test('旧端实际修改日期时映射occurredAt并保时分秒毫秒，不回退用户日期', () => {
    const { doc } = imported();
    save(doc, 'imported', { details: { weather: { condition: 'Native weather' } } });
    const old = legacyRoundtrip(doc);
    old.diary.entries.imported.date = '2026-10-3';
    old.diary.entries.imported.updatedAt += 1000;
    const merged = Model.mergeDocs([doc, old]), entry = merged.diary.entries.imported;
    assert.equal(entry.date, '2026-10-3');
    assert.equal(entry.details.occurredAt, when + 2 * 86400000);
    assert.equal(entry.details.weather.condition, 'Native weather');
    assert.deepEqual(merged, Model.mergeDocs([old, doc]));
    assert.deepEqual(merged, Model.mergeDocs([merged, old]));
});

test('stale编辑器未改日期时detailsBase保住刚同步的新日期', () => {
    const { doc } = imported(), opened = clone(doc.diary.entries.imported);
    const detailsBase = Native.detailsForEntry(opened);
    save(doc, 'imported', { details: { occurredAt: when + 86400000 } });
    Model.saveDiaryEntry(doc, { ...opened, id: 'imported', detailsBase, details: detailsBase,
        content: Native.replaceBody(opened.content, 'Body from stale editor') });
    assert.equal(doc.diary.entries.imported.date, '2026-10-2');
    assert.equal(doc.diary.entries.imported.details.occurredAt, when + 86400000);
});

test('隐藏、模板、草稿、回收站默认不混入日记，软删不丢全文附件且可恢复', () => {
    const doc = Model.createEmptyDoc();
    for (const [id, details] of [['normal', {}], ['hidden', { hidden: true }], ['draft', { draft: true }]]) {
        Model.saveDiaryEntry(doc, { id, title: id, content: 'Synthetic ' + id, date: '2026-10-1', details: { ...Native.createDetails({ now: when }), ...details } });
    }
    Model.saveTemplate(doc, { id: 'template', title: 'Template', content: 'Template body', date: '2026-10-1' });
    assert.deepEqual(Model.listDiaryEntries(doc).map(x => x.id), ['normal']);
    assert.equal(Model.listDiaryEntries(doc, { includeHidden: true }).length, 2);
    assert.equal(Model.listTemplates(doc)[0].id, 'template');
    assert.equal(Model.listDrafts(doc)[0].id, 'draft');
    const before = Native.visibleBody(doc.diary.entries.normal.content);
    Model.trashDiaryEntry(doc, 'normal');
    assert.equal(Model.listDiaryEntries(doc).length, 0);
    assert.equal(doc.diary.entries.normal.deleted, undefined);
    assert.equal(Native.visibleBody(doc.diary.entries.normal.content), before);
    const roundtrip = Model.normalizeDoc(legacyRoundtrip(doc));
    assert.ok(roundtrip.diary.entries.normal.details.trashedAt);
    Model.restoreDiaryEntry(roundtrip, 'normal');
    assert.deepEqual(Model.listDiaryEntries(roundtrip).map(x => x.id), ['normal']);
    assert.equal(Model.listAllDiaryEntries(roundtrip).length, 4);
});

test('历史仅在真实修改时保存，独立修订不嵌套，可恢复且永久删除覆盖修订', () => {
    const { doc } = imported(), id = 'imported';
    assert.equal(Model.saveDiaryEntryWithHistory(doc, { ...doc.diary.entries[id], id }).changed, false);
    assert.equal(Model.listDiaryRevisions(doc, id).length, 0);
    const initialBody = Native.visibleBody(doc.diary.entries[id].content);
    const first = Model.saveDiaryEntryWithHistory(doc, { ...doc.diary.entries[id], id,
        content: Native.replaceBody(doc.diary.entries[id].content, 'First edit') });
    assert.ok(first.revisionId);
    assert.equal(Native.visibleBody(doc.diary.entries[first.revisionId].content), initialBody);
    const duplicate = Model.saveDiaryRevision(doc, id);
    assert.equal(Model.saveDiaryRevision(doc, id).id, duplicate.id);
    assert.equal(Model.saveDiaryRevision(doc, id).changed, false);
    Model.saveDiaryEntryWithHistory(doc, { ...doc.diary.entries[id], id,
        content: Native.replaceBody(doc.diary.entries[id].content, 'Second edit') });
    const revisions = Model.listDiaryRevisions(doc, id);
    assert.equal(revisions.length, 2);
    assert.ok(revisions.every(entry => entry.details.revisionOf === id && !entry.history));
    assert.equal(Model.listDiaryEntries(doc).length, 1);
    Model.restoreDiaryRevision(doc, first.revisionId);
    assert.equal(Native.visibleBody(doc.diary.entries[id].content), initialBody);
    assert.equal(doc.diary.entries[id].details.revisionOf, null);
    assert.ok(Model.listDiaryRevisions(doc, id).length >= 3);
    Model.permanentlyDeleteDiaryEntry(doc, id);
    assert.equal(Model.listAllDiaryEntries(doc).length, 0);
});

test('永久删除本体与历史墓碑长期保留，超TTL离线旧端同步不能复活', () => {
    const { doc } = imported(), id = 'imported';
    Model.saveDiaryEntryWithHistory(doc, { ...doc.diary.entries[id], id,
        content: Native.replaceBody(doc.diary.entries[id].content, 'Edit before deletion') });
    const offline = clone(doc), ids = Object.keys(doc.diary.entries);
    Model.permanentlyDeleteDiaryEntry(doc, id);
    const latest = Math.max(...Object.values(doc.diary.entries).map(entry => entry.updatedAt));
    doc.tables.old = { deleted: true, updatedAt: latest };
    Model.purgeTombstones(doc, latest + Model.TOMBSTONE_TTL_MS * 100);
    assert.equal(doc.tables.old, undefined, '日历旧清理策略保持');
    for (const entryId of ids) {
        assert.equal(doc.diary.entries[entryId].deleted, true);
        assert.deepEqual(Object.keys(doc.diary.entries[entryId]).sort(), ['deleted', 'updatedAt']);
    }
    for (const versions of [[doc, offline], [offline, doc]]) {
        const merged = Model.mergeDocs(versions);
        assert.equal(Model.listAllDiaryEntries(merged).length, 0);
        assert.ok(ids.every(entryId => merged.diary.entries[entryId].deleted));
    }
});

test('可见正文与双载体分离，损坏载体不被静默删除，搜索不命中内部JSON', () => {
    const { doc } = imported();
    save(doc, 'imported', { details: { location: { address: 'Synthetic secret metadata' } } });
    const content = doc.diary.entries.imported.content, parsed = Native.unpackContent(content);
    assert.ok(parsed.capsule && parsed.sourceCapsule);
    assert.equal(Native.replaceBody(content, 'New visible body'), 'New visible body' + parsed.capsule + parsed.sourceCapsule);
    assert.equal(Model.searchDiary(Model.listDiaryEntries(doc), { keyword: 'ChronicleDetails' }).length, 0);
    const broken = content.replace(/(ChronicleDetails:v1:[^:]+:)[a-f0-9]{8}/, '$100000000');
    assert.equal(Native.unpackContent(broken).capsule, '');
    assert.match(Native.replaceBody(broken, 'Edited visible'), /ChronicleDetails:v1:/);
});

test('浏览器UMD加载顺序可用，无Node依赖可创建及恢复原生详情', () => {
    const context = vm.createContext({ TextEncoder, TextDecoder,
        btoa: value => Buffer.from(value, 'binary').toString('base64'), atob: value => Buffer.from(value, 'base64').toString('binary') });
    for (const file of ['diary-import-source.js', 'diary-native.js', 'sync-model.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared', file), 'utf8'), context);
    }
    const result = vm.runInContext(`(()=>{const d=CalendarSyncModel.createEmptyDoc();CalendarSyncModel.saveDiaryEntry(d,{id:'browser',date:'2026-10-1',title:'Browser',content:'正文',details:ChronicleDiaryNative.createDetails({now:${when},timeZone:'Asia/Shanghai',device:{name:'Synthetic Android'}})});const e=CalendarSyncModel.listDiaryEntries(d)[0];return {body:ChronicleDiaryNative.visibleBody(e.content),device:e.details.device.name,ts:e.details.occurredAt};})()`, context);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { body: '正文', device: 'Synthetic Android', ts: when });
});
