'use strict';
// 在真实的 Electron 运行时里启动桌面版（合成数据、临时数据目录、不联网），验证数据库存储从导入到重启的全过程。
// 没有本机构建运行时（.mac-build/opacity-runtime）时跳过。
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sqlite = require('node:sqlite');
const Model = require('../shared/sync-model'), Storage = require('../shared/desktop-storage');
const ROOT = path.resolve(__dirname, '..'), RUNTIME = path.join(ROOT, '.mac-build/opacity-runtime/Electron.app/Contents/MacOS/Electron');
// Playwright 的位置：环境变量 CHRONICLE_PLAYWRIGHT，否则找当前这个 Node 自带的 node_modules；都没有就跳过这组测试。
const PLAYWRIGHT = process.env.CHRONICLE_PLAYWRIGHT || path.join(path.dirname(process.execPath), '..', 'node_modules', 'playwright');
const available = process.platform === 'darwin' && fs.existsSync(RUNTIME) && fs.existsSync(PLAYWRIGHT);

function fixtureData() {
    const tables = { main: { name: '合成表', data: { '2026-11-1': { text: '合成格子', color: 'blue' } }, todos: [{ id: 'todo-1', text: '合成待办', done: false, createdAt: 1 }], todoData: {} } };
    const doc = Model.docFromLegacy(tables, ['生活']);
    for (let index = 0; index < 40; index++) Model.saveDiaryEntry(doc, { id: 'entry-' + index, date: '2026-10-' + (1 + index % 28), title: '合成日记 ' + index, content: '合成正文 '.repeat(50) + index, tags: [], images: [] });
    return { tables, doc: JSON.parse(JSON.stringify(Model.normalizeDoc(doc))) };
}
function rows(database) {
    const db = new sqlite.DatabaseSync(database, { readOnly: true });
    try { return { records: db.prepare('SELECT doc,path,value FROM doc_records ORDER BY id').all(), roots: db.prepare('SELECT doc,value FROM doc_roots').all(), kv: db.prepare('SELECT key,value FROM kv').all() }; }
    finally { db.close(); }
}
async function launch(directory) {
    const { _electron } = require(PLAYWRIGHT);
    const env = { ...process.env, CALENDAR_DATA_DIR: directory, CALENDAR_DISABLE_SYNC: '1', CALENDAR_TEST_MODE: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({ executablePath: RUNTIME, args: [ROOT], env, timeout: 60000 });
    const page = await app.firstWindow({ timeout: 60000 }), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => typeof appStorage !== 'undefined' && typeof tables === 'object' && Object.keys(tables).length > 0 && typeof loadDiaryDoc === 'function', null, { timeout: 60000 });
    return { app, page, errors };
}

test('桌面版真实运行时：旧数据导入数据库，保存只写变了的行，重启后数据完整', { skip: !available && '没有本机 Electron 运行时', timeout: 180000 }, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-db-runtime-')), data = fixtureData();
    const legacy = path.join(directory, 'calendar_storage.json'), database = path.join(directory, 'chronicle.db');
    const original = JSON.stringify({ syncDoc: JSON.stringify(data.doc), calendarTables: JSON.stringify(data.tables), customTags: '["生活"]', currentTableId: 'main', macSyncDeviceId: 'mac-synthetic' });
    fs.writeFileSync(legacy, original);
    let session = null;
    t.after(async () => { try { await session?.app.close(); } catch (_) { /* 已退出 */ } fs.rmSync(directory, { recursive: true, force: true }); });

    session = await launch(directory);
    let { page } = session;
    const first = await page.evaluate(() => ({ mode: appStorage.mode, path: appStorage.path, tables: Object.keys(tables), cell: tables.main.data['2026-11-1'].text, entries: Object.keys(loadDiaryDoc().diary.entries).length, device: appStorage.getItem('macSyncDeviceId'), node: process.versions.node }));
    assert.equal(first.mode, 'file'); assert.equal(first.path, database, '数据存进数据库');
    assert.deepEqual(first.tables, ['main']); assert.equal(first.cell, '合成格子'); assert.equal(first.entries, 40); assert.equal(first.device, 'mac-synthetic');
    assert.equal(fs.existsSync(legacy), false); assert.equal(fs.readFileSync(path.join(directory, 'calendar_storage.before-sqlite.json'), 'utf8'), original, '旧文件原样留存');
    const imported = rows(database);
    assert.equal(imported.records.filter(row => row.doc === 'syncDoc' && row.path.startsWith('["diary","entries"')).length, 40, '每篇日记一行');

    // 保存一篇日记：只动那一行。
    await page.evaluate(() => { const doc = loadDiaryDoc(); CalendarSyncModel.saveDiaryEntry(doc, { ...doc.diary.entries['entry-7'], id: 'entry-7', content: '运行时里改过的正文' }); saveDiaryDoc(); });
    const afterDiary = rows(database), before = new Map(imported.records.map(row => [row.doc + row.path, row.value]));
    const changed = afterDiary.records.filter(row => before.get(row.doc + row.path) !== row.value).map(row => row.doc + ' ' + row.path);
    assert.deepEqual(changed, ['syncDoc ["diary","entries","entry-7"]']);
    assert.equal(afterDiary.records.length, imported.records.length);
    assert.match(afterDiary.records.find(row => row.path === '["diary","entries","entry-7"]').value, /运行时里改过的正文/);

    // 保存一个日历格（界面数据）：日记各行不变。
    await page.evaluate(() => { tables.main.data['2026-11-20'] = { text: '运行时新格子', color: '' }; saveTables(); });
    const afterCell = rows(database);
    assert.deepEqual(afterCell.records.filter(row => row.doc === 'syncDoc'), afterDiary.records.filter(row => row.doc === 'syncDoc'), '改界面数据不动同步文档的行');
    assert.match(afterCell.roots.find(row => row.doc === 'calendarTables').value, /运行时新格子/);

    // 主进程的只读读取（导出备份用）与界面看到的一致。
    const snapshot = Storage.readFile(fs, legacy);
    assert.equal(JSON.parse(snapshot.syncDoc).diary.entries['entry-7'].content, '运行时里改过的正文'); assert.equal(JSON.parse(snapshot.calendarTables).main.data['2026-11-20'].text, '运行时新格子');
    assert.deepEqual(session.errors, []);
    await session.app.close();

    // 重启：从数据库读回，内容完整。
    session = await launch(directory); page = session.page;
    const second = await page.evaluate(() => ({ cell: tables.main.data['2026-11-20']?.text, old: tables.main.data['2026-11-1']?.text, entry: loadDiaryDoc().diary.entries['entry-7'].content, entries: Object.keys(loadDiaryDoc().diary.entries).length, todo: tables.main.todos[0]?.text }));
    assert.deepEqual(second, { cell: '运行时新格子', old: '合成格子', entry: '运行时里改过的正文', entries: 40, todo: '合成待办' });
    assert.deepEqual(session.errors, []);
    assert.deepEqual(fs.readdirSync(directory).filter(name => name.startsWith('calendar_storage')), ['calendar_storage.before-sqlite.json']);
});

test('桌面版真实运行时：没开同步时启动即把旧写法日记换成正文插图，旧版本进编辑历史；重启后不再改', { skip: !available && '没有本机 Electron 运行时', timeout: 180000 }, async t => {
    const Native = require('../shared/diary-native');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-old-images-')), legacy = path.join(directory, 'calendar_storage.json'), database = path.join(directory, 'chronicle.db');
    const A = 'img_' + 'a'.repeat(16), B = 'img_' + 'b'.repeat(16), token = id => '![](chronicle-asset:' + id + ')';
    const image = id => ({ id, kind: 'image', mime: 'image/jpeg', name: id + '.jpg', size: 3 }), details = extra => ({ ...Native.createDetails({ now: Date.parse('2026-10-01T09:00:00+08:00') }), ...extra });
    const tables = { main: { name: '合成表', data: {}, todos: [], todoData: {} } }, doc = Model.docFromLegacy(tables, []);
    Model.saveDiaryEntry(doc, { id: 'old-md', date: '2026-10-1', title: '旧 Markdown 插图', content: '托福首战\n\n' + token(A) + '\n\n', images: [A], attachments: [image(A)], tags: [], details: details({ format: 'markdown' }) });
    Model.saveDiaryEntry(doc, { id: 'old-loose', date: '2026-10-2', title: '旧附件图片', content: '导入的正文', images: [B], attachments: [image(B)], tags: [], details: details({}) });
    Model.saveDiaryEntry(doc, { id: 'old-trash', date: '2026-10-3', title: '回收站', content: '回收站里的', images: [B], attachments: [image(B)], tags: [], details: details({ trashedAt: Date.parse('2026-10-04T09:00:00+08:00') }) });
    fs.writeFileSync(legacy, JSON.stringify({ syncDoc: JSON.stringify(Model.normalizeDoc(doc)), calendarTables: JSON.stringify(tables), customTags: '[]', currentTableId: 'main', macSyncDeviceId: 'mac-synthetic' }));
    let session = null;
    t.after(async () => { try { await session?.app.close(); } catch (_) { /* 已退出 */ } fs.rmSync(directory, { recursive: true, force: true }); });

    session = await launch(directory);
    await session.page.waitForFunction(() => ChronicleDiaryNative.detailsForEntry(loadDiaryDoc().diary.entries['old-md']).format === 'plain', null, { timeout: 30000 });
    const stored = () => JSON.parse(Storage.readFile(fs, legacy).syncDoc), body = (value, id) => Native.visibleBody(value.diary.entries[id].content);
    let saved = stored();
    assert.equal(body(saved, 'old-md'), '托福首战\n' + token(A)); assert.equal(Native.detailsForEntry(saved.diary.entries['old-md']).format, 'plain');
    assert.equal(body(saved, 'old-loose'), '导入的正文\n' + token(B));
    assert.equal(body(saved, 'old-trash'), '回收站里的', '回收站里的不动');
    assert.equal(Model.listDiaryRevisions(saved, 'old-md').length, 1); assert.equal(Native.visibleBody(Model.listDiaryRevisions(saved, 'old-md')[0].content), '托福首战\n\n' + token(A) + '\n\n', '旧版本在编辑历史里');
    assert.equal(Model.listDiaryRevisions(saved, 'old-loose').length, 1);
    assert.deepEqual(session.errors, []);
    const settled = rows(database).records.filter(row => row.doc === 'syncDoc');
    await session.app.close();

    // 重启：已经换好，不再改动任何一行。
    session = await launch(directory);
    await session.page.waitForTimeout(1500);
    assert.equal(await session.page.evaluate(() => convertOldDiaryImages()), 0);
    assert.deepEqual(rows(database).records.filter(row => row.doc === 'syncDoc'), settled);
    assert.deepEqual(session.errors, []);
});
