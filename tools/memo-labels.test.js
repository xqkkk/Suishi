'use strict';
// 备忘录的分类与标签：批量改名、合并、删除（模型、服务，含写到一半失败后重试），以及界面（标签小块、候选、筛选、管理）。
// 全部是合成数据，不读本机数据、不联网。
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), crypto = require('node:crypto');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/memo-model'), Store = require('../shared/memo-store'), Service = require('../shared/memo-service');
const ROOT = path.resolve(__dirname, '..');

const save = (doc, patch, deviceId = 'mac', now = 1000) => Model.save(doc, patch, { deviceId, now });
function seed() {
    let doc = Model.createDocument();
    doc = save(doc, { id: 'a', title: '周报', body: '合成正文 A', category: '工作', tags: ['想法', '灵感'] }, 'mac', 1000);
    doc = save(doc, { id: 'b', title: '会议', body: '合成正文 B', category: '工作', tags: ['灵感'] }, 'mac', 2000);
    doc = save(doc, { id: 'c', title: '菜谱', body: '合成正文 C', category: '生活', tags: ['清单'] }, 'mac', 3000);
    doc = save(doc, { id: 'd', title: '旧文', body: '合成正文 D', category: '工作日', tags: ['x', '灵感', 'y'] }, 'mac', 4000);
    return Model.trash(doc, 'b', { deviceId: 'mac', now: 5000 });
}
const at = (doc, id) => Model.get(doc, id);

test('改分类名：回收站里的一起改，“修改时间”不变，留下历史版本，名字相近的分类不受影响', () => {
    const doc = seed(), a0 = at(doc, 'a'), b0 = at(doc, 'b'), c0 = at(doc, 'c'), d0 = at(doc, 'd');
    const { doc: next, count } = Model.relabel(doc, { kind: 'category', from: '工作', to: '职场' }, { deviceId: 'mac', now: 9000 });
    assert.equal(count, 2);
    const a = at(next, 'a'), b = at(next, 'b');
    assert.equal(a.category, '职场'); assert.equal(b.category, '职场');
    assert.notEqual(b.deletedAt, null, '回收站里的仍在回收站');
    assert.equal(a.updatedAt, a0.updatedAt); assert.equal(b.updatedAt, b0.updatedAt);
    assert.equal(a.historyCount, a0.historyCount + 1, '改名是一次新版本，旧版本可恢复');
    assert.equal(a.title, '周报'); assert.equal(a.body, '合成正文 A'); assert.deepEqual(a.tags, ['想法', '灵感']);
    assert.equal(at(next, 'c').revision, c0.revision); assert.equal(at(next, 'd').revision, d0.revision);
    assert.equal(at(next, 'd').category, '工作日');
});

test('改标签名：位置不变；改成已有的名字就是合并，同一条里不会出现两个相同标签', () => {
    const renamed = Model.relabel(seed(), { kind: 'tag', from: '灵感', to: '火花' }, { deviceId: 'mac', now: 9000 });
    assert.equal(renamed.count, 3);
    assert.deepEqual(at(renamed.doc, 'd').tags, ['x', '火花', 'y']);
    const merged = Model.relabel(seed(), { kind: 'tag', from: '灵感', to: '想法' }, { deviceId: 'mac', now: 9000 });
    assert.equal(merged.count, 3);
    assert.deepEqual(at(merged.doc, 'a').tags, ['想法']);
    assert.deepEqual(at(merged.doc, 'b').tags, ['想法']);
    assert.deepEqual(at(merged.doc, 'c').tags, ['清单']);
});

test('删除：分类变为未分类，标签从备忘录上去掉，备忘录本身保留', () => {
    let { doc, count } = Model.relabel(seed(), { kind: 'category', from: '工作', to: '' }, { deviceId: 'mac', now: 9000 });
    assert.equal(count, 2); assert.equal(at(doc, 'a').category, ''); assert.equal(at(doc, 'a').body, '合成正文 A');
    ({ doc, count } = Model.relabel(doc, { kind: 'tag', from: '想法', to: '' }, { deviceId: 'mac', now: 9100 }));
    assert.equal(count, 1); assert.deepEqual(at(doc, 'a').tags, ['灵感']);
    assert.equal(Object.keys(doc.notes).length, 4);
});

test('有其他版本（冲突）的备忘录这次不改，冲突提示保留，记在 skipped 里；选好版本后再改就能改', () => {
    const copy = value => JSON.parse(JSON.stringify(value));
    const base = save(Model.createDocument(), { id: 'x', title: '原稿', body: '合成', category: '工作' }, 'mac', 1000), first = at(base, 'x').revision;
    const mac = save(save(copy(base), { id: 'x', title: '电脑改', body: '合成', category: '工作', baseRevision: first }, 'mac', 2000), { id: 'y', title: '另一条', body: '合成', category: '工作' }, 'mac', 2100);
    const phone = save(copy(base), { id: 'x', title: '手机改', body: '合成', category: '工作', baseRevision: first }, 'phone', 2000);
    const merged = Model.mergeDocuments(mac, phone);
    assert.equal(at(merged, 'x').conflicts.length, 1);
    // 不论在写过其中一个版本的设备上还是别的设备上改，都不会把冲突悄悄合掉。
    for (const deviceId of ['mac', 'phone', 'pad']) {
        const { doc, count, skipped } = Model.relabel(merged, { kind: 'category', from: '工作', to: '职场' }, { deviceId, now: 3000 });
        assert.equal(count, 1, deviceId); assert.equal(skipped, 1, deviceId);
        assert.equal(at(doc, 'y').category, '职场');
        assert.equal(at(doc, 'x').category, '工作'); assert.equal(at(doc, 'x').conflicts.length, 1, '冲突仍在，等用户选择');
    }
    const chosen = Model.restoreRevision(merged, 'x', at(merged, 'x').conflicts[0].revision, { deviceId: 'mac', now: 2500 });
    assert.equal(at(chosen, 'x').conflicts.length, 0);
    const after = Model.relabel(chosen, { kind: 'category', from: '工作', to: '职场' }, { deviceId: 'mac', now: 3000 });
    assert.deepEqual([after.count, after.skipped], [2, 0]); assert.equal(at(after.doc, 'x').category, '职场');
});

test('参数不对时什么都不改；名字没变或没有用到的不算修改', () => {
    const doc = seed(), before = Model.serialize(doc);
    for (const change of [null, { kind: 'folder', from: '工作', to: 'x' }, { kind: 'category', from: '', to: 'x' }, { kind: 'category', from: '  ', to: 'x' },
        { kind: 'tag', from: '想法', to: '甲，乙' }, { kind: 'tag', from: '想法', to: '甲,乙' }, { kind: 'tag', from: '想法', to: 'x'.repeat(201) }, { kind: 'category', from: '工作', to: 'x'.repeat(201) }])
        assert.throws(() => Model.relabel(doc, change, { deviceId: 'mac', now: 9000 }), undefined, JSON.stringify(change)?.slice(0, 60));
    assert.equal(Model.serialize(doc), before);
    assert.equal(Model.relabel(doc, { kind: 'category', from: '工作', to: '工作' }, { deviceId: 'mac', now: 9000 }).count, 0);
    assert.equal(Model.relabel(doc, { kind: 'tag', from: '不存在', to: 'x' }, { deviceId: 'mac', now: 9000 }).count, 0);
    assert.equal(Model.relabel(doc, { kind: 'category', from: ' 工作 ', to: ' 职场 ' }, { deviceId: 'mac', now: 9000 }).count, 2, '前后空格不算');
});

// ---- 服务：一次排队写完；写到一半失败时的恢复 ----
function memoryFiles() {
    const map = new Map(); let budget = Infinity;
    return { map, failAfter(n) { budget = n; }, heal() { budget = Infinity; },
        async read(name) { return map.has(name) ? map.get(name) : null; },
        async write(name, text) { if (name.startsWith('note-') && budget-- <= 0) throw new Error('synthetic disk full'); map.set(name, text); },
        async list() { return [...map.keys()]; }, async remove(name) { map.delete(name); } };
}
function service(files, marks = [], updates = []) {
    const quietSync = { create: () => ({ start() {}, async stop() {}, markDirty() { marks.push('dirty'); }, getStatus: () => ({ status: 'disabled' }), async syncNow() { return { status: 'disabled' }; } }) };
    const store = Store.create({ Model, files, deviceId: 'test-desktop', hash: async text => crypto.createHash('sha256').update(text).digest('hex'), randomId: () => crypto.randomUUID() });
    return Service.create({ store, Model, Sync: quietSync, getConfig: async () => ({ enabled: false }), transport: async () => { throw new Error('no network in tests'); }, autoStart: false, onUpdate: value => updates.push(value) });
}

test('服务：写到一半磁盘出错时，已写好的几条完整保留并照常同步；再做一次把剩下的改完，重开后仍是新名字', async () => {
    const files = memoryFiles(), marks = [], updates = [], api = service(files, marks, updates);
    for (const id of ['n1', 'n2', 'n3', 'n4']) await api.save({ id, title: '合成 ' + id, body: '正文 ' + id, category: '工作', tags: ['旧标签'] });
    const before = Object.fromEntries((await api.list({})).map(n => [n.id, n.updatedAt]));
    const marked = marks.length, notified = updates.length;
    files.failAfter(2);
    await assert.rejects(api.relabel({ kind: 'category', from: '工作', to: '职场' }), /synthetic disk full/);
    const partial = await api.list({});
    assert.equal(partial.filter(n => n.category === '职场').length, 2, '已写好的两条是新名字');
    assert.equal(partial.filter(n => n.category === '工作').length, 2, '没写成的两条保持原样');
    assert.ok(marks.length > marked && updates.length > notified, '已写好的改动照常同步、界面会刷新');
    assert.equal((await service(files).list({})).filter(n => n.category === '职场').length, 2, '磁盘上与内存里一致');
    files.heal();
    assert.deepEqual(await api.relabel({ kind: 'category', from: '工作', to: '职场' }), { status: 'ok', count: 2, skipped: 0 });
    assert.deepEqual(await api.relabel({ kind: 'category', from: '工作', to: '职场' }), { status: 'unchanged', count: 0, skipped: 0 });
    await api.stop();
    const final = await service(files).list({});
    assert.equal(final.length, 4);
    for (const n of final) { assert.equal(n.category, '职场'); assert.equal(n.updatedAt, before[n.id], '修改时间不变'); assert.deepEqual(n.tags, ['旧标签']); }
});

test('电脑端：主进程登记了 memo-relabel（只认主窗口），页面里的接口也能调用', async t => {
    const Runtime = require('../shared/desktop-memo-runtime'), fs = require('node:fs/promises'), os = require('node:os'), vm = require('node:vm');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chronicle-memo-labels-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const handles = new Map(), win = { webContents: { send() {} }, isDestroyed: () => false };
    const runtime = Runtime.register({ dataDir: dir, testMode: true, getWindow: () => win, ipcMain: { handle: (name, fn) => handles.set(name, fn) }, dialog: {} });
    assert.ok(handles.has('memo-relabel'));
    await runtime.save({ id: 'one', title: '合成', body: '合成正文', category: '工作' });
    await assert.rejects(handles.get('memo-relabel')({ sender: {} }, { kind: 'category', from: '工作', to: '职场' }), '别的窗口不能改');
    assert.deepEqual(await handles.get('memo-relabel')({ sender: win.webContents }, { kind: 'category', from: '工作', to: '职场' }), { status: 'ok', count: 1, skipped: 0 });
    assert.equal((await runtime.get('one')).category, '职场');
    await runtime.stop();
    const invoked = [], sandbox = { window: {}, require: () => ({ ipcRenderer: { invoke: async (...args) => { invoked.push(args); return { status: 'ok' }; }, on() {}, removeListener() {}, send() {} } }) };
    vm.runInNewContext(await fs.readFile(path.join(ROOT, 'scripts/memo-adapter.js'), 'utf8'), sandbox);
    await sandbox.window.ChronicleMemoAdapter.relabel({ kind: 'tag', from: '甲', to: '乙' });
    assert.deepEqual(invoked, [['memo-relabel', { kind: 'tag', from: '甲', to: '乙' }]]);
});

// ---- 界面 ----
let browser;
test.before(async () => { browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }); });
test.after(() => browser?.close());

async function fixture(t, { seeded = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Shanghai' }); t.after(() => context.close());
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message)); t.after(() => assert.deepEqual(errors, []));
    await context.route('**/*', route => route.abort());
    await page.setContent('<body style="margin:0;padding:20px;background:#f1f5f2;font-family:system-ui;box-sizing:border-box"><main id="memos" style="height:840px"></main></body>');
    // 备忘录的阅读区（shared/diary-reader.js）和正文工具条（shared/writing-tools.js）是共用模块，要一起加载，否则走降级分支。
    for (const file of ['shared/markdown-editor.css', 'shared/emoji-picker.css', 'shared/writing-tools.css', 'shared/diary-markdown.css', 'shared/diary-reader.css', 'shared/memo-view.css', 'shared/context-menu.css']) await page.addStyleTag({ path: path.join(ROOT, file) });
    for (const file of ['shared/context-menu.js', 'shared/memo-images.js', 'vendor/marked.min.js', 'vendor/dompurify/purify.min.js', 'shared/diary-markdown.js', 'shared/diary-reader.js', 'shared/text-indent.js', 'shared/emoji-picker.js', 'shared/writing-tools.js', 'shared/markdown-editor.js', 'shared/memo-model.js', 'shared/memo-view.js'])
        await page.addScriptTag({ path: path.join(ROOT, file) });
    await page.evaluate(seededDoc => {
        const M = ChronicleMemoModel; let sequence = 0;
        window.memoDoc = M.createDocument(); window.drafts = new Map(); window.calls = []; window.failRelabel = false;
        window.confirmAnswer = true; window.confirmCalls = []; window.confirm = message => { confirmCalls.push(message); return confirmAnswer; };
        const stamp = () => Date.now() + (++sequence);
        if (seededDoc) for (const [i, note] of [['a', '周报', '工作', ['想法', '灵感']], ['b', '会议', '工作', ['灵感']], ['c', '菜谱', '生活', ['清单']]].entries())
            memoDoc = M.save(memoDoc, { id: note[0], title: note[1], body: '合成正文 ' + note[0], category: note[2], tags: note[3] }, { deviceId: 'fixture', now: 1700000000000 + i * 1000 });
        window.adapter = {
            list: async args => M.list(memoDoc, args), get: async id => M.get(memoDoc, id), history: async id => M.history(memoDoc, id),
            save: async patch => { calls.push(['save', structuredClone(patch)]); memoDoc = M.save(memoDoc, patch, { deviceId: 'fixture', now: stamp() }); return M.get(memoDoc, patch.id); },
            trash: async patch => { memoDoc = M.trash(memoDoc, patch.id, { deviceId: 'fixture', baseRevision: patch.baseRevision, now: stamp() }); return M.get(memoDoc, patch.id); },
            restore: async patch => { memoDoc = M.restore(memoDoc, patch.id, { deviceId: 'fixture', baseRevision: patch.baseRevision, now: stamp() }); return M.get(memoDoc, patch.id); },
            relabel: async change => {
                calls.push(['relabel', structuredClone(change)]);
                if (window.failRelabel) { window.failRelabel = false; throw new Error('synthetic disk full'); }
                const result = M.relabel(memoDoc, change, { deviceId: 'fixture', now: stamp() }); memoDoc = result.doc;
                return { status: result.count ? 'ok' : 'unchanged', count: result.count, skipped: result.skipped };
            },
            saveDraft: async draft => drafts.set(draft.id, structuredClone(draft)), getDraft: async id => drafts.get(id), listDrafts: async () => [...drafts.values()],
            clearDraft: async ({ id, savedAt }) => { if (drafts.get(id)?.savedAt <= savedAt) drafts.delete(id); }, subscribe: () => () => {}, syncNow: async () => {}
        };
        window.view = ChronicleMemoView.create(document.getElementById('memos'), adapter); view.setVisible(true);
    }, seeded);
    await page.waitForFunction(seededDoc => document.querySelectorAll('.memo-note-card').length === (seededDoc ? 3 : 0), seeded);
    return page;
}
const chips = p => p.locator('.memo-tag-chip > span').allTextContents();
const options = p => p.locator('.memo-suggest:not([hidden]) [role=option] span').allTextContents();
const titles = p => p.locator('.memo-note-card strong').allTextContents();
const stored = (p, id) => p.evaluate(value => { const note = ChronicleMemoModel.get(memoDoc, value) || ChronicleMemoModel.list(memoDoc)[0]; return { category: note.category, tags: note.tags, updatedAt: note.updatedAt }; }, id);
async function filterBy(p, name) { await p.locator('.memo-label-button').click(); await p.getByRole('menuitemradio', { name: new RegExp('^' + name) }).click(); }
async function openManager(p) { await p.locator('.memo-label-button').click(); await p.getByRole('menuitem', { name: '管理分类和标签…' }).click(); return p.getByRole('dialog', { name: '管理分类和标签' }); }
const statusOf = p => p.locator('.memo-labels-status');
// 先看后改：点卡片先进阅读页（分类、标签排在标题下面），点顶栏“编辑”才出现分类、标签输入框。
const modeOf = p => p.evaluate(() => view.mode());
const readerLabels = p => p.locator('.memo-reading :is(.diary-reader-category, .diary-reader-tag)').allTextContents();
async function openCard(p, title) { await p.locator('.memo-note-card', { hasText: title }).click(); await p.locator('.memo-reading .diary-reader-title', { hasText: title }).waitFor(); }
async function startEdit(p) { await p.locator('.memo-edit-button:visible').click(); await p.waitForFunction(() => view.mode() === 'editor'); }

test('标签小块：逗号或回车确认，重复的不再加，× 和退格删除；输入到一半就保存也算上', async t => {
    const p = await fixture(t);
    await p.getByRole('button', { name: '＋ 新建', exact: true }).click();
    await p.getByLabel('备忘录标题').fill('合成笔记');
    const input = p.getByLabel('备忘录标签', { exact: true });
    await input.fill('写作，想法');
    assert.deepEqual(await chips(p), ['写作']); assert.equal(await input.inputValue(), '想法');
    await input.press('Enter');
    assert.deepEqual(await chips(p), ['写作', '想法']); assert.equal(await input.inputValue(), '');
    await input.pressSequentially('写作,');
    assert.deepEqual(await chips(p), ['写作', '想法'], '重复的不再加'); assert.equal(await input.inputValue(), '');
    assert.equal(await p.evaluate(() => view.flush()), true);
    assert.deepEqual((await stored(p)).tags, ['写作', '想法']);
    await input.press('Backspace');
    assert.deepEqual(await chips(p), ['写作']);
    await p.getByRole('button', { name: '移除标签 写作' }).click();
    assert.deepEqual(await chips(p), []);
    await input.fill('还没确认');
    assert.equal(await p.evaluate(() => view.flush()), true);
    assert.deepEqual((await stored(p)).tags, ['还没确认']);
    // 打开别的备忘录时，输入框里没确认的那个变成小块后一并保存。
    await p.getByRole('button', { name: '＋ 新建', exact: true }).click();
    assert.deepEqual(await chips(p), []);
});

test('候选：点进输入框列出已有的标签和分类（用得多的在前、已加的不列），点选或用方向键加回车选中，Esc 收起', async t => {
    const p = await fixture(t, { seeded: true });
    await openCard(p, '菜谱');
    const tagInput = p.getByLabel('备忘录标签', { exact: true });
    // 阅读页只显示分类和标签；输入框（和候选）要点“编辑”才有。
    assert.equal(await modeOf(p), 'reader'); assert.deepEqual(await readerLabels(p), ['生活', '#清单']);
    assert.equal(await tagInput.isVisible(), false, '阅读页里没有标签输入框');
    await startEdit(p);
    await tagInput.focus();
    assert.deepEqual(await options(p), ['#灵感', '#想法']);
    await p.locator('.memo-suggest:not([hidden]) [role=option]').first().click();
    assert.deepEqual(await chips(p), ['清单', '灵感']);
    assert.deepEqual(await options(p), ['#想法'], '加过的不再出现');
    assert.equal(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), '备忘录标签', '点选后焦点留在输入框');
    await tagInput.press('Escape');
    assert.equal(await p.locator('.memo-suggest:not([hidden])').count(), 0);
    const category = p.getByLabel('备忘录分类', { exact: true });
    await category.focus();
    assert.deepEqual(await options(p), ['工作'], '刚点进来时列出其他分类');
    await category.fill('工');
    await category.press('ArrowDown'); await category.press('Enter');
    assert.equal(await category.inputValue(), '工作');
    assert.equal(await p.evaluate(() => view.flush()), true);
    assert.deepEqual(await stored(p, 'c'), { category: '工作', tags: ['清单', '灵感'], updatedAt: (await stored(p, 'c')).updatedAt });
    // “完成”回到阅读页，标题下面是新的分类和标签。
    await p.locator('.memo-done-button:visible').click(); await p.waitForFunction(() => view.mode() === 'reader');
    assert.deepEqual(await readerLabels(p), ['工作', '#清单', '#灵感']);
});

test('筛选：按分类、按标签，可以叠加；卡片上显示 #标签；按钮写出当前筛选', async t => {
    const p = await fixture(t, { seeded: true });
    const button = p.locator('.memo-label-button');
    assert.equal(await button.textContent(), '分类与标签'); assert.equal(await button.getAttribute('data-active'), 'false');
    assert.deepEqual(await p.locator('.memo-note-card', { hasText: '周报' }).locator('.memo-card-tag').allTextContents(), ['#想法', '#灵感']);
    await filterBy(p, '#灵感');
    assert.deepEqual(await titles(p), ['会议', '周报']);
    await filterBy(p, '工作');
    assert.equal(await button.textContent(), '工作 · #灵感'); assert.equal(await button.getAttribute('data-active'), 'true');
    await filterBy(p, '#想法');
    assert.deepEqual(await titles(p), ['周报']);
    await filterBy(p, '全部标签');
    assert.deepEqual(await titles(p), ['会议', '周报']);
    await filterBy(p, '全部分类');
    assert.deepEqual(await titles(p), ['菜谱', '会议', '周报']);
    assert.equal(await button.textContent(), '分类与标签');
    await p.locator('.memo-label-button').click();
    assert.deepEqual(await p.locator('.chronicle-context-menu [role=menuitemradio]').evaluateAll(nodes => nodes.map(node => [node.querySelector('span:not(.chronicle-context-check)').textContent, node.querySelector('small')?.textContent || ''])),
        [['全部分类', ''], ['未分类', '0'], ['工作', '2'], ['生活', '1'], ['全部标签', ''], ['#灵感', '2'], ['#清单', '1'], ['#想法', '1']]);
});

test('管理：改名、合并、删除都先确认（取消就不改）；改完列表、筛选和打开着的备忘录都更新，“修改时间”不变', async t => {
    const p = await fixture(t, { seeded: true });
    await openCard(p, '周报');
    assert.deepEqual(await readerLabels(p), ['工作', '#想法', '#灵感']);
    const before = await p.evaluate(() => Object.fromEntries(ChronicleMemoModel.list(memoDoc).map(n => [n.id, n.updatedAt])));
    await filterBy(p, '#灵感');
    const dialog = await openManager(p);
    // 改分类名：不需要确认。
    await dialog.getByRole('button', { name: '改名：工作' }).click();
    await dialog.getByLabel('工作 的新名字').fill('职场'); await dialog.getByLabel('工作 的新名字').press('Enter');
    await statusOf(p).filter({ hasText: '已修改 2 条备忘录。' }).waitFor();
    // 打开着的备忘录跟着更新：阅读页上看得到；还没显示出来的编辑框也是新值（之后点“编辑”保存时不会把旧名字写回去）。
    assert.deepEqual(await readerLabels(p), ['职场', '#想法', '#灵感'], '阅读页跟着更新');
    assert.equal(await p.getByLabel('备忘录分类', { exact: true }).inputValue(), '职场', '编辑框里也是新分类');
    assert.equal(await modeOf(p), 'reader');
    assert.equal(await p.evaluate(() => confirmCalls.length), 0);
    // 合并：先问；取消就不改。
    await p.evaluate(() => { window.confirmAnswer = false; });
    await dialog.getByRole('button', { name: '改名：#想法' }).click();
    await dialog.getByLabel('#想法 的新名字').fill('灵感'); await dialog.getByLabel('#想法 的新名字').press('Enter');
    assert.match(await p.evaluate(() => confirmCalls.at(-1)), /“#灵感”已经有了/);
    assert.equal(await p.evaluate(() => calls.filter(c => c[0] === 'relabel').length), 1, '取消后没有改');
    assert.equal(await dialog.getByLabel('#想法 的新名字').inputValue(), '灵感', '取消后停在改名，可以换个名字');
    await p.evaluate(() => { window.confirmAnswer = true; });
    await dialog.getByLabel('#想法 的新名字').press('Enter');
    await statusOf(p).filter({ hasText: '已修改 1 条备忘录。' }).waitFor();
    assert.deepEqual(await readerLabels(p), ['职场', '#灵感'], '同一条里合并成一个');
    assert.deepEqual(await chips(p), ['灵感'], '编辑框里的标签小块也合并了');
    assert.equal(await dialog.getByRole('button', { name: '改名：#想法' }).count(), 0);
    // 删除正在筛选的标签：筛选回到全部。
    await dialog.getByRole('button', { name: '删除：#灵感' }).click();
    assert.match(await p.evaluate(() => confirmCalls.at(-1)), /删除标签“#灵感”？会从 2 条备忘录上去掉它/);
    await statusOf(p).filter({ hasText: '已修改 2 条备忘录。' }).waitFor();
    assert.equal(await p.locator('.memo-label-button').textContent(), '分类与标签');
    assert.deepEqual(await titles(p), ['菜谱', '会议', '周报']);
    assert.deepEqual(await readerLabels(p), ['职场']); assert.deepEqual(await chips(p), []);
    const after = await p.evaluate(() => Object.fromEntries(ChronicleMemoModel.list(memoDoc).map(n => [n.id, n.updatedAt])));
    assert.deepEqual(after, before, '修改时间不变，列表顺序不变');
    // 改名时按 Esc 只取消改名；再按 Esc 关掉对话框，焦点回到按钮。
    await dialog.getByRole('button', { name: '改名：生活' }).click();
    await dialog.getByLabel('生活 的新名字').press('Escape');
    assert.equal(await dialog.count(), 1);
    await p.keyboard.press('Escape');
    assert.equal(await dialog.count(), 0);
    assert.equal(await p.evaluate(() => document.activeElement.classList.contains('memo-label-button')), true);
    // 改完之后再编辑这一条并保存：存下的是新分类，删掉的标签不会被写回去。
    await startEdit(p);
    assert.equal(await p.getByLabel('备忘录分类', { exact: true }).inputValue(), '职场'); assert.deepEqual(await chips(p), []);
    await p.getByLabel('备忘录正文', { exact: true }).fill('改名之后接着写的合成正文');
    assert.equal(await p.evaluate(() => view.flush()), true);
    const edited = await stored(p, 'a');
    assert.deepEqual([edited.category, edited.tags], ['职场', []]);
});

test('管理：正在编辑且有没保存的输入时，先把输入保存好再改；没保存成就不改；改完仍在编辑页，正文还在、分类跟着更新', async t => {
    const p = await fixture(t, { seeded: true });
    // 合成的保存失败开关：只影响这个测试页面里的假存储。
    await p.evaluate(() => { const save = adapter.save; window.failSave = false; adapter.save = async patch => { if (window.failSave) { calls.push(['save-failed', patch.id]); throw new Error('synthetic disk full'); } return save(patch); }; });
    await openCard(p, '周报'); await startEdit(p);
    const body = p.getByLabel('备忘录正文', { exact: true }), category = p.getByLabel('备忘录分类', { exact: true });
    await p.evaluate(() => { window.failSave = true; });
    await body.fill('还没保存的合成正文');
    const dialog = await openManager(p);
    const rename = async () => { await dialog.getByRole('button', { name: '改名：工作' }).click(); await dialog.getByLabel('工作 的新名字').fill('职场'); await dialog.getByLabel('工作 的新名字').press('Enter'); };
    await rename();
    await statusOf(p).filter({ hasText: '正在编辑的备忘录还没保存好，请稍后再试。' }).waitFor();
    assert.equal(await p.evaluate(() => calls.filter(c => c[0] === 'relabel').length), 0, '输入没保存成时不改名');
    assert.equal(await body.inputValue(), '还没保存的合成正文', '输入还在'); assert.equal((await stored(p, 'a')).category, '工作');
    assert.equal(await p.evaluate(() => drafts.get('a')?.body), '还没保存的合成正文', '草稿也还在');
    await p.evaluate(() => { window.failSave = false; });
    await rename();
    await statusOf(p).filter({ hasText: '已修改 2 条备忘录。' }).waitFor();
    assert.equal(await modeOf(p), 'editor', '仍在编辑页');
    assert.equal(await body.inputValue(), '还没保存的合成正文'); assert.equal(await category.inputValue(), '职场');
    const note = await p.evaluate(() => ChronicleMemoModel.get(memoDoc, 'a'));
    assert.equal(note.body, '还没保存的合成正文', '改名之前先保存了正在写的内容'); assert.equal(note.category, '职场');
    const order = await p.evaluate(() => calls.map(c => c[0]).filter(name => name === 'save' || name === 'relabel'));
    assert.deepEqual(order.slice(-2), ['save', 'relabel'], '先保存，再改名：' + JSON.stringify(order));
});

test('管理：没能改完时提示可以再试，原来的名字还在；空名字不提交', async t => {
    const p = await fixture(t, { seeded: true });
    const dialog = await openManager(p);
    await dialog.getByRole('button', { name: '改名：生活' }).click();
    await dialog.getByLabel('生活 的新名字').fill('  '); await dialog.getByLabel('生活 的新名字').press('Enter');
    assert.match(await statusOf(p).textContent(), /名字不能为空/);
    assert.equal(await p.evaluate(() => calls.filter(c => c[0] === 'relabel').length), 0);
    await p.evaluate(() => { window.failRelabel = true; });
    await dialog.getByLabel('生活 的新名字').fill('家务'); await dialog.getByLabel('生活 的新名字').press('Enter');
    await statusOf(p).filter({ hasText: '没能全部改完' }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '改名：生活' }).count(), 1, '原来的名字还在');
    await dialog.getByRole('button', { name: '改名：生活' }).click();
    await dialog.getByLabel('生活 的新名字').fill('家务'); await dialog.getByLabel('生活 的新名字').press('Enter');
    await statusOf(p).filter({ hasText: '已修改 1 条备忘录。' }).waitFor();
    assert.equal((await stored(p, 'c')).category, '家务');
});
