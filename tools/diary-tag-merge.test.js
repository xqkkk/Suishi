'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../shared/sync-model');
const Native = require('../shared/diary-native');
const Source = require('../shared/diary-import-source');
const clone = value => JSON.parse(JSON.stringify(value));
const when = Date.UTC(2026, 9, 1, 14, 0, 0);

function fixture() {
    const doc = Model.createEmptyDoc();
    const record = { uuid: 'tag-merge-fixture', createTime: when, updateTime: when + 2, recordTime: when,
        title: 'Synthetic imported entry', content: '  ## 保留正文\r\n🤦‍♂️\t第二行  ', address: 'Fixture place', latitude: 31.2, longitude: 121.5,
        weather: '晴', temperature: '22℃', device: 'Fixture phone', color: '#f0f0f0', contentType: 1, unknown: { nested: ['exact', 0] } };
    const payload = { version: 1, sourceApp: '一本日记', batchId: 'fixture-only', recordId: record.uuid, record,
        catalogs: { categories: [], tags: [{ id: 'source-read', name: '读书' }] }, presentation: [], assets: [] };
    doc.diary.entries.imported = { date: '2026-10-1', title: record.title, content: Source.pack(record.content, payload),
        category: 'life', tags: ['读书', '阅读', '其它随想'], images: [], mood: '', createdAt: when, updatedAt: when + 2 };
    Model.saveDiaryEntry(doc, { id: 'native', date: '2026-10-1', title: 'Native', content: '原生正文\n- 第一项', category: 'work', tags: ['读书', '其它'], images: [], mood: '🙂',
        details: Native.createDetails({ now: when, device: { name: 'Fixture Mac', platform: 'darwin' } }),
        detailsPatch: { format: 'markdown', hidden: true, pinnedAt: when, location: { address: 'Local fixture', latitude: 1.25, longitude: 2.5 }, weather: { condition: 'cloudy', temperature: '23' } },
        attachments: [{ id: 'attachment_fixture', kind: 'file', name: 'exact.txt', mime: 'text/plain', bytes: 10, sha256: 'a'.repeat(64) }] });
    doc.diary.entries.plain = { date: '2026-10-1', title: 'Plain', content: 'plain unchanged', category: '', tags: ['其它随想'], images: [], mood: '', createdAt: when, updatedAt: when + 4 };
    for (const [order, name] of ['阅读', '读书', '其它', '其它随想', '工作'].entries()) doc.diary.tags[name] = { order, updatedAt: when };
    return { doc, payload, record };
}
function mergeTags(doc) { Model.mergeDiaryTags(doc, ['读书'], '阅读'); Model.mergeDiaryTags(doc, ['其它随想'], '其它'); return doc; }
function entry(doc, id) { return Model.listAllDiaryEntries(doc).find(value => value.id === id); }

test('merging requested tags only changes catalog and persistent alias map; wire entries remain byte-identical', () => {
    const { doc } = fixture(), raw = JSON.stringify(doc.diary.entries), categories = clone(doc.diary.categories), tables = clone(doc.tables);
    const first = Model.mergeDiaryTags(doc, ['读书'], '阅读');
    assert.equal(first.changed, true); assert.equal(first.affectedEntries, 2);
    Model.mergeDiaryTags(doc, ['其它随想'], '其它');
    assert.equal(JSON.stringify(doc.diary.entries), raw); assert.deepEqual(doc.diary.categories, categories); assert.deepEqual(doc.tables, tables);
    assert.deepEqual(Model.listDiaryTags(doc), ['阅读', '其它', '工作']);
    assert.deepEqual(entry(doc, 'imported').tags, ['阅读', '其它']);
    assert.deepEqual(entry(doc, 'plain').tags, ['其它']);
    assert.equal(Model.mergeDiaryTags(doc, ['读书'], '阅读').changed, false);
});

test('import source payload, exact body, source capsule and original times survive canonical read', () => {
    const { doc, payload, record } = fixture(), before = entry(doc, 'imported'); mergeTags(doc);
    const projected = entry(doc, 'imported'), parsed = Native.unpackContent(projected.content);
    assert.equal(Native.visibleBody(projected.content), record.content);
    assert.deepEqual(parsed.source, payload);
    assert.equal(parsed.sourceCapsule, Native.unpackContent(before.content).sourceCapsule);
    assert.equal(projected.updatedAt, before.updatedAt); assert.equal(projected.createdAt, before.createdAt);
    assert.deepEqual(projected.detailsClocks, before.detailsClocks); assert.deepEqual(projected.details, before.details);
    assert.deepEqual(projected.images, before.images); assert.deepEqual(projected.attachments, before.attachments);
});

test('native clocks, location, weather, flags and attachment descriptors remain intact after retag', () => {
    const { doc } = fixture(), before = entry(doc, 'native'); mergeTags(doc);
    const after = entry(doc, 'native');
    assert.deepEqual(after.tags, ['阅读', '其它']);
    for (const field of ['details', 'detailsClocks', 'attachments', 'images', 'mood', 'createdAt', 'updatedAt']) assert.deepEqual(after[field], before[field], field);
    assert.equal(Native.visibleBody(after.content), Native.visibleBody(before.content));
    assert.deepEqual(Native.normalizeEntry(after), after);
});

test('opening and saving canonical entries without edits does not touch wire body or edit clocks', () => {
    const { doc } = fixture(); mergeTags(doc);
    for (const id of Object.keys(doc.diary.entries)) {
        const before = clone(doc.diary.entries[id]), visible = entry(doc, id);
        assert.equal(Model.saveDiaryEntry(doc, visible).changed, false, id);
        assert.deepEqual(doc.diary.entries[id], before, id);
    }
});

test('old device without alias metadata cannot resurrect merged names even with newer catalog clocks', () => {
    const { doc } = fixture(), old = clone(doc); mergeTags(doc);
    delete old.diary.tagMerges;
    for (const name of ['读书', '其它随想']) old.diary.tags[name] = { order: 99, updatedAt: Model.nextTimestamp() + 99999 };
    old.diary.entries.plain.tags = ['读书', '其它随想']; old.diary.entries.plain.updatedAt = Model.nextTimestamp() + 200000;
    for (const docs of [[doc, old], [old, doc]]) {
        const merged = Model.mergeDocs(docs);
        assert.ok(merged.diary.tagMerges['读书']);
        assert.ok(!Model.listDiaryTags(merged).includes('读书'));
        assert.ok(!Model.listDiaryTags(merged).includes('其它随想'));
        assert.deepEqual(entry(merged, 'plain').tags, ['阅读', '其它']);
    }
});

test('alias survives tombstone expiry and repeated cross-device merge without mutating source body', () => {
    const { doc } = fixture(), old = clone(doc); mergeTags(doc);
    const future = Date.now() + Model.TOMBSTONE_TTL_MS * 3;
    Model.purgeTombstones(doc, future);
    assert.ok(doc.diary.tagMerges['读书']);
    let merged = Model.mergeDocs([old, doc]);
    for (let i = 0; i < 4; i++) merged = Model.mergeDocs([old, merged]);
    assert.deepEqual(entry(merged, 'imported').tags, ['阅读', '其它']);
    assert.equal(Native.visibleBody(entry(merged, 'imported').content), Native.visibleBody(old.diary.entries.imported.content));
    assert.deepEqual(Native.unpackContent(entry(merged, 'imported').content).source, Native.unpackContent(old.diary.entries.imported.content).source);
});

test('new saves and tag filters use canonical names while leaving visible content exact', () => {
    const { doc } = fixture(); mergeTags(doc);
    const current = entry(doc, 'imported'), body = Native.visibleBody(current.content);
    const result = Model.saveDiaryEntry(doc, { ...current, title: 'Edited title', tags: ['读书', '阅读', '其它随想', '其它'] });
    assert.equal(result.changed, true); assert.deepEqual(doc.diary.entries.imported.tags, ['阅读', '其它']);
    assert.equal(Native.visibleBody(doc.diary.entries.imported.content), body);
    const read = Model.searchDiary(Model.listAllDiaryEntries(doc), { tag: '阅读' });
    assert.ok(read.some(value => value.id === 'imported'));
    assert.ok(!Model.listDiaryTags(doc).includes('读书'));
});

test('retagged read snapshots are isolated and alias changes invalidate their effective tags', () => {
    const { doc } = fixture();
    entry(doc, 'imported'); mergeTags(doc);
    const first = entry(doc, 'imported'); first.tags.push('UI-only'); first.details.location.address = 'UI-only';
    assert.deepEqual(entry(doc, 'imported').tags, ['阅读', '其它']);
    assert.notEqual(entry(doc, 'imported').details.location.address, 'UI-only');
    Model.mergeDiaryTags(doc, ['阅读'], '学习');
    assert.deepEqual(entry(doc, 'imported').tags, ['学习', '其它']);
    assert.ok(!Model.listDiaryTags(doc).includes('读书'));
    assert.ok(!Model.listDiaryTags(doc).includes('阅读'));
});
