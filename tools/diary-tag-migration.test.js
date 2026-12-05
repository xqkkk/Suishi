'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Migration = require('../shared/diary-tag-migration');
const Model = require('../shared/sync-model');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
function fixture(t, stringDoc = false) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-tag-migration-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const doc = Model.createEmptyDoc();
    doc.diary.entries.note = { date: '2026-10-1', title: '测试', content: '  exact\r\n正文\t🤦‍♂️  ', tags: ['读书', '阅读', '其它随想'], images: ['image-fixture'], mood: '🙂', category: 'life', createdAt: 100, updatedAt: Date.now() + 100000,
        details: { format: 'markdown', location: { address: 'Fixture' }, preservedUnknown: ['unchanged'] }, detailsClocks: { 'details.location': 45, 'details.preservedUnknown': 67 },
        attachments: [{ id: 'image-fixture', kind: 'image', bytes: 123, sha256: 'f'.repeat(64) }] };
    for (const [order, name] of ['阅读', '读书', '其它', '其它随想'].entries()) doc.diary.tags[name] = { order, updatedAt: 50 };
    const storage = { marker: 'unrelated stays', syncDoc: stringDoc ? JSON.stringify(doc) : doc, window: { width: 1234 }, calendarData: { preserved: ['yes'] } };
    const dataFile = path.join(dir, 'calendar_storage.json'), preferencesFile = path.join(dir, 'ui-preferences.json'), pending = path.join(dir, 'pending-diary-tag-merges.json');
    const job = { version: 1, id: 'fixture_tags', merges: [{ from: ['读书'], to: '阅读' }, { from: ['其它随想'], to: '其它' }] };
    const before = JSON.stringify(storage, null, 2) + '\n', prefsBefore = '{\n  "theme": "dark",\n  "unknown": {"keep": true}\n}\n';
    fs.writeFileSync(dataFile, before); fs.writeFileSync(preferencesFile, prefsBefore); fs.writeFileSync(pending, JSON.stringify(job));
    return { dir, doc, storage, dataFile, preferencesFile, pending, job, before, prefsBefore, backup: path.join(dir, '_merge_backup', 'tag-merge-' + job.id) };
}
function document(storage) { return typeof storage.syncDoc === 'string' ? JSON.parse(storage.syncDoc) : storage.syncDoc; }

test('explicit tag job preserves exact original backup, raw diary fields and unrelated storage', t => {
    const f = fixture(t), report = Migration.applyPending(f.dir), updated = json(f.dataFile), doc = document(updated);
    assert.equal(report.status, 'applied'); assert.equal(read(path.join(f.backup, 'calendar_storage.json')), f.before);
    assert.equal(read(path.join(f.backup, 'ui-preferences.json')), f.prefsBefore);
    assert.deepEqual(doc.diary.entries, f.doc.diary.entries);
    const expected = { ...f.storage, syncDoc: updated.syncDoc }; assert.deepEqual(updated, expected);
    assert.deepEqual(Model.listDiaryTags(doc), ['阅读', '其它']);
    assert.equal(report.originalFileSha256, hash(f.before)); assert.equal(report.updatedFileSha256, hash(read(f.dataFile)));
    assert.equal(report.originalEntriesSha256, report.updatedEntriesSha256); assert.equal(report.entriesUnchanged, true);
    const preferences = json(f.preferencesFile); assert.equal(preferences.theme, 'dark'); assert.deepEqual(preferences.unknown, { keep: true });
    assert.equal(typeof preferences.pendingSyncTimestamp, 'string'); assert.ok(Number(preferences.pendingSyncTimestamp) > f.doc.diary.entries.note.updatedAt);
    assert.equal(fs.existsSync(f.pending), false); assert.deepEqual(json(path.join(f.backup, 'report.json')), report);
});

test('completed job is idempotent and string syncDoc retains its original representation', t => {
    const f = fixture(t, true); Migration.applyPending(f.dir);
    const after = read(f.dataFile), preferences = read(f.preferencesFile); assert.equal(typeof json(f.dataFile).syncDoc, 'string');
    assert.deepEqual(Migration.applyPending(f.dir), { status: 'none' }); assert.equal(read(f.dataFile), after); assert.equal(read(f.preferencesFile), preferences);
    fs.writeFileSync(f.pending, JSON.stringify(f.job)); const retry = Migration.applyPending(f.dir);
    assert.ok(retry.results.every(value => value.changed === false)); assert.equal(read(f.dataFile), after);
    assert.equal(read(path.join(f.backup, 'calendar_storage.json')), f.before); assert.equal(retry.originalFileSha256, hash(f.before));
});

test('invalid jobs are rejected before touching calendar, preferences or backups', t => {
    const f = fixture(t);
    const jobs = ['{', JSON.stringify({ ...f.job, id: '../escape' }), JSON.stringify({ ...f.job, version: 3 }), JSON.stringify({ ...f.job, merges: [] }), JSON.stringify({ ...f.job, merges: [{ from: ['读书'], to: '' }] }), JSON.stringify({ ...f.job, merges: [null] })];
    for (const text of jobs) {
        fs.writeFileSync(f.pending, text); assert.throws(() => Migration.applyPending(f.dir));
        assert.equal(read(f.dataFile), f.before); assert.equal(read(f.preferencesFile), f.prefsBefore); assert.equal(read(f.pending), text);
        assert.equal(fs.existsSync(path.join(f.dir, '_merge_backup')), false);
    }
});

test('invalid preferences are validated before any calendar change', t => {
    const f = fixture(t);
    for (const text of ['{', '[]', 'null', '"not an object"']) {
        fs.writeFileSync(f.preferencesFile, text); assert.throws(() => Migration.applyPending(f.dir));
        assert.equal(read(f.dataFile), f.before); assert.equal(read(f.preferencesFile), text); assert.equal(fs.existsSync(f.pending), true);
        assert.equal(fs.existsSync(path.join(f.dir, '_merge_backup')), false);
    }
});

test('crash after calendar commit retries safely with original backup and pending sync marker', t => {
    const f = fixture(t), rename = fs.renameSync;
    try {
        fs.renameSync = (from, to) => { if (to === f.preferencesFile) throw new Error('simulated interrupted preferences rename'); return rename(from, to); };
        assert.throws(() => Migration.applyPending(f.dir), /simulated/);
    } finally { fs.renameSync = rename; }
    assert.equal(fs.existsSync(f.pending), true); assert.equal(read(f.preferencesFile), f.prefsBefore);
    const committed = read(f.dataFile); assert.notEqual(committed, f.before); assert.equal(read(path.join(f.backup, 'calendar_storage.json')), f.before);
    const report = Migration.applyPending(f.dir);
    assert.ok(report.results.every(value => !value.changed)); assert.equal(read(f.dataFile), committed);
    assert.equal(report.originalFileSha256, hash(f.before)); assert.equal(report.attemptFileSha256, hash(committed));
    assert.ok(Number(json(f.preferencesFile).pendingSyncTimestamp) > 0); assert.equal(fs.existsSync(f.pending), false);
    assert.deepEqual(document(json(f.dataFile)).diary.entries, f.doc.diary.entries);
});

test('existing original backups are never overwritten and invalid backups stop before mutation', t => {
    const f = fixture(t); fs.mkdirSync(f.backup, { recursive: true }); fs.writeFileSync(path.join(f.backup, 'calendar_storage.json'), '{broken');
    assert.throws(() => Migration.applyPending(f.dir)); assert.equal(read(f.dataFile), f.before); assert.equal(read(f.preferencesFile), f.prefsBefore);
    assert.equal(read(path.join(f.backup, 'calendar_storage.json')), '{broken');
    fs.writeFileSync(path.join(f.backup, 'calendar_storage.json'), f.before);
    Migration.applyPending(f.dir); assert.equal(read(path.join(f.backup, 'calendar_storage.json')), f.before);
});

test('missing preferences file is created with a sync marker and original empty backup', t => {
    const f = fixture(t); fs.unlinkSync(f.preferencesFile); Migration.applyPending(f.dir);
    assert.equal(read(path.join(f.backup, 'ui-preferences.json')), '{}'); assert.ok(Number(json(f.preferencesFile).pendingSyncTimestamp) > 0);
});
