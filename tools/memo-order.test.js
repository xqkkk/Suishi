'use strict';
// 备忘录排序（2.50.0）：排序方式、拖动调整顺序（灵活排序）、顺序的保存与同步。全部用合成数据，不读本机数据、不联网。
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs/promises'), os = require('node:os'), crypto = require('node:crypto');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/memo-model'), Sync = require('../shared/memo-sync'), Desktop = require('../shared/desktop-memo-store'), Service = require('../shared/memo-service');
const ROOT = path.resolve(__dirname, '..');
const clone = value => JSON.parse(JSON.stringify(value));
const save = (doc, patch, deviceId = 'mac', now = 1000) => Model.save(doc, patch, { deviceId, now });

test('调整顺序只记位置：不产生新版本、不改修改时间；彻底删除时一并去掉；没排过序时序列化与以前逐字相同', () => {
    let doc = save(Model.createDocument(), { id: 'a', title: '甲', body: '合成一' }, 'mac', 1000);
    doc = save(doc, { id: 'b', title: '乙', body: '合成二' }, 'mac', 2000);
    const plain = Model.serialize(doc);
    assert.equal(JSON.parse(plain).order, undefined, '没有手动顺序时不写 order 字段');
    const before = Model.get(doc, 'a');
    doc = Model.reorder(doc, [{ id: 'a', pos: 1024 }, { id: 'b', pos: 2048 }], { deviceId: 'mac', now: 5000 });
    const after = Model.get(doc, 'a');
    assert.equal(after.revision, before.revision); assert.equal(after.updatedAt, 1000); assert.equal(after.historyCount, before.historyCount);
    assert.equal(after.position, 1024); assert.equal(Model.get(doc, 'b').position, 2048);
    assert.deepEqual(Model.list(doc).map(n => [n.id, n.position]), [['b', 2048], ['a', 1024]], '列表仍按修改时间，同时带上位置');
    const roundtrip = Model.parse(Model.serialize(doc));
    assert.deepEqual(roundtrip.order.a, { pos: 1024, at: 5000, device: 'mac' });
    doc = Model.purge(Model.trash(doc, 'a', { deviceId: 'mac', now: 6000 }), 'a', { now: 6100 });
    assert.equal(doc.order.a, undefined, '彻底删除后不留位置'); assert.equal(doc.order.b.pos, 2048);
    assert.throws(() => Model.reorder(doc, [{ id: 'missing', pos: 1 }], { deviceId: 'mac', now: 7000 }), /备忘录不存在/);
    assert.throws(() => Model.reorder(doc, [{ id: 'b', pos: Infinity }], { deviceId: 'mac', now: 7000 }), /顺序记录无效/);
    assert.throws(() => Model.parse(JSON.stringify({ ...JSON.parse(Model.serialize(doc)), order: { b: { pos: 'x', at: 1, device: 'mac' } } })), /顺序记录无效/);
});

test('两台设备同时调整顺序：每条按最后一次调整为准，合并顺序无关；与正文修改互不冲突', () => {
    let base = save(Model.createDocument(), { id: 'a', body: '甲' }, 'mac', 1); base = save(base, { id: 'b', body: '乙' }, 'mac', 2);
    const mac = Model.reorder(base, [{ id: 'a', pos: 10 }, { id: 'b', pos: 20 }], { deviceId: 'mac', now: 100 });
    let phone = Model.reorder(base, [{ id: 'a', pos: 30 }], { deviceId: 'phone', now: 200 });
    phone = save(phone, { id: 'b', baseRevision: Model.get(phone, 'b').revision, body: '乙（手机改过）' }, 'phone', 300);
    const left = Model.mergeDocuments(mac, phone), right = Model.mergeDocuments(phone, mac);
    assert.equal(Model.serialize(left), Model.serialize(right));
    assert.equal(Model.get(left, 'a').position, 30, '手机后调整的 a 以手机为准');
    assert.equal(Model.get(left, 'b').position, 20, 'b 只有 Mac 调整过');
    assert.equal(Model.get(left, 'b').body, '乙（手机改过）'); assert.equal(Model.get(left, 'b').conflicts.length, 0, '调整顺序不会和正文修改冲突');
});

test('电脑端存储：顺序单独存一个小文件，调整顺序不改写备忘录正文文件，重启后还在', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chronicle-memo-order-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const quietSync = { create: () => ({ start() {}, async stop() {}, markDirty() {}, getStatus: () => ({ status: 'disabled' }), async syncNow() { return { status: 'disabled' }; } }) };
    const make = () => Service.create({ store: Desktop.create({ dataDir: dir, deviceId: 'test-desktop' }), Model, Sync: quietSync, getConfig: async () => ({ enabled: false }), transport: async () => { throw new Error('no network in tests'); }, autoStart: false });
    const api = make();
    await api.save({ id: 'one', title: '一', body: '合成正文一' }); await api.save({ id: 'two', title: '二', body: '合成正文二' });
    const noteBefore = await fs.readFile(path.join(dir, 'memos-v1/note-one.0.json'), 'utf8');
    const updatedBefore = (await api.get('one')).updatedAt;
    assert.deepEqual(await api.reorder([{ id: 'one', pos: 2048 }, { id: 'two', pos: 1024 }]), { status: 'ok' });
    assert.equal(await fs.readFile(path.join(dir, 'memos-v1/note-one.0.json'), 'utf8'), noteBefore, '正文文件不变');
    assert.ok((await fs.readdir(path.join(dir, 'memos-v1'))).some(name => /^order\.[01]\.json$/.test(name)));
    await api.stop();
    const reopened = make(), one = await reopened.get('one');
    assert.equal(one.position, 2048); assert.equal(one.updatedAt, updatedBefore); assert.equal((await reopened.get('two')).position, 1024);
    await reopened.stop();
});

function memoryStore(deviceId) {
    let doc = Model.createDocument(), syncState = {};
    return { deviceId, async read() { return clone(doc); }, async merge(incoming) { doc = Model.mergeDocuments(doc, incoming); return clone(doc); },
        async getSyncState() { return clone(syncState); }, async setSyncState(value) { syncState = clone(value); },
        apply(fn) { doc = fn(doc); }, current: () => clone(doc) };
}
function cloud() {
    const files = new Map(), requests = []; let serial = 0;
    return { files, requests, async transport(request) {
        requests.push(clone(request)); const { url, method, headers } = request, file = files.get(url);
        if (method === 'MKCOL') return { status: 201 };
        if (method === 'PROPFIND') return { status: 207, body: '<d:multistatus>' + [...files.entries()].filter(([key]) => key.startsWith(url)).map(([key, item]) => '<d:response><d:href>' + key + '</d:href><d:getetag>' + item.etag + '</d:getetag><d:getcontentlength>' + item.body.length + '</d:getcontentlength></d:response>').join('') + '</d:multistatus>' };
        if (method === 'GET') { if (!file) return { status: 404 }; if (headers['If-None-Match'] === file.etag) return { status: 304 }; return { status: 200, body: file.body, headers: { etag: file.etag } }; }
        if (method === 'PUT') { if ((headers['If-None-Match'] === '*' && file) || (file && headers['If-Match'] !== file.etag)) return { status: 412 }; files.set(url, { body: request.body, etag: 'tag' + (++serial) }); return { status: 201, headers: { etag: files.get(url).etag } }; }
        throw new Error('Unexpected HTTP ' + method);
    } };
}
const engine = (store, server) => Sync.create({ store, getConfig: async () => ({ enabled: true, username: 'fixture', password: 'fixture', baseUrl: 'https://test.invalid/dav', folder: 'Tests' }), transport: server.transport });

test('同步：手机上调整的顺序传到电脑；没调整过顺序的设备上传的索引里没有 order 字段', async () => {
    const server = cloud(), mac = memoryStore('mac'), phone = memoryStore('phone'), a = engine(mac, server), b = engine(phone, server);
    mac.apply(doc => save(save(doc, { id: 'x', body: '合成 X' }, 'mac', 1), { id: 'y', body: '合成 Y' }, 'mac', 2));
    assert.equal((await a.syncNow()).status, 'ok');
    const macIndex = JSON.parse(server.files.get('https://test.invalid/dav/Tests/memos-v1/device-mac.json').body);
    assert.equal(macIndex.order, undefined);
    assert.equal((await b.syncNow()).status, 'ok');
    phone.apply(doc => Model.reorder(doc, [{ id: 'y', pos: 1 }, { id: 'x', pos: 2 }], { deviceId: 'phone', now: 50 }));
    b.markDirty(); assert.equal((await b.syncNow()).status, 'ok');
    assert.equal((await a.syncNow()).status, 'ok');
    assert.equal(Model.get(mac.current(), 'y').position, 1); assert.equal(Model.get(mac.current(), 'x').position, 2);
    const before = server.requests.length; await a.syncNow(); await b.syncNow();
    assert.ok(server.requests.slice(before).every(r => r.method !== 'PUT'), '顺序同步完成后不再反复上传');
});

// ---- 界面 ----
let browser;
test.before(async () => { browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }); });
test.after(() => browser?.close());

async function fixture(t, { width = 1280, touch = false } = {}) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
    t.after(() => context.close());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message)); t.after(() => assert.deepEqual(errors, []));
    await context.route('**/*', route => route.abort());
    await page.setContent('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;padding:20px;font-family:system-ui;box-sizing:border-box"><main id="memos" style="height:840px"></main></body>');
    for (const file of ['shared/context-menu.css', 'shared/memo-view.css']) await page.addStyleTag({ path: path.join(ROOT, file) });
    for (const file of ['shared/context-menu.js', 'shared/memo-images.js', 'shared/text-indent.js', 'shared/emoji-picker.js', 'shared/markdown-editor.js', 'shared/memo-model.js', 'shared/memo-view.js']) await page.addScriptTag({ path: path.join(ROOT, file) });
    await page.evaluate(() => {
        const M = ChronicleMemoModel; let doc = M.createDocument();
        // 合成数据：修改时间与创建时间故意不同序，便于区分各种排序。
        const seed = [['a', '甲 合成', 100, 400], ['b', '乙 合成', 200, 300], ['c', '丙 合成', 300, 200], ['d', '丁 合成', 400, 100]];
        for (const [id, title, created] of seed) doc = M.save(doc, { id, title, body: title + ' 正文' }, { deviceId: 'fixture', now: created });
        for (const [id, , , updated] of seed) { const note = M.get(doc, id); doc = M.save(doc, { id, title: note.title, body: note.body + '。', baseRevision: note.revision }, { deviceId: 'fixture', now: 1000 + updated }); }
        window.memoDoc = doc; window.calls = []; window.prefs = new Map();
        const storage = { getItem: key => prefs.has(key) ? prefs.get(key) : null, setItem: (key, value) => prefs.set(key, String(value)) };
        window.adapter = { list: async args => M.list(memoDoc, args), get: async id => M.get(memoDoc, id), save: async patch => { memoDoc = M.save(memoDoc, patch, { deviceId: 'fixture', now: Date.now() }); return M.get(memoDoc, patch.id); },
            reorder: async entries => { calls.push(['reorder', structuredClone(entries)]); memoDoc = M.reorder(memoDoc, entries, { deviceId: 'fixture', now: Date.now() }); return { status: 'ok' }; },
            history: async () => [], saveDraft: async () => {}, getDraft: async () => null, listDrafts: async () => [], clearDraft: async () => {}, subscribe: () => () => {}, syncNow: async () => {}, status: async () => ({}),
            trash: async patch => { memoDoc = M.trash(memoDoc, patch.id, { deviceId: 'fixture', now: Date.now() }); return M.get(memoDoc, patch.id); } };
        window.makeView = () => { window.view = ChronicleMemoView.create(document.getElementById('memos'), adapter, { contextMenu: true, preferences: storage }); view.setVisible(true); };
        makeView();
    });
    await page.waitForFunction(() => document.querySelectorAll('.memo-note-card').length === 4);
    return page;
}
const order = page => page.evaluate(() => [...document.querySelectorAll('.memo-note-card')].map(card => card.dataset.id));

const sortBy = async (page, label) => { await page.locator('.memo-view-button').click(); await page.getByRole('menuitemradio', { name: label, exact: true }).click(); };
const sortOf = page => page.locator('.memo-view-button').getAttribute('data-sort');

test('排序并入“显示与排序”菜单（不多一个框）：修改时间、创建时间（新→旧、旧→新）、标题；选择记在本机；列表底部不再有“数据”下拉框', async t => {
    const page = await fixture(t);
    assert.equal(await page.locator('.memo-filters > *').count(), 2, '筛选行仍是两个：显示与排序、分类');
    assert.equal(await page.locator('.memo-data-menu, select[aria-label="备忘录备份与导入"]').count(), 0);
    const button = page.locator('.memo-view-button');
    assert.match(await button.getAttribute('aria-label'), /显示与排序：全部备忘录，修改时间（新→旧）/);
    assert.equal((await button.textContent()).trim(), '全部备忘录修改时间↓');
    await button.click();
    const menu = page.getByRole('menu', { name: '显示与排序' });
    assert.deepEqual(await menu.locator('.chronicle-context-heading').allTextContents(), ['显示', '排序']);
    assert.deepEqual(await menu.getByRole('menuitemradio').allTextContents(), ['✓全部备忘录', '置顶', '有其他版本', '回收站', '✓修改时间（新→旧）', '修改时间（旧→新）', '创建时间（新→旧）', '创建时间（旧→新）', '标题（A→Z）', '灵活排序']);
    await page.keyboard.press('Escape');
    assert.equal(await sortOf(page), 'updated-desc'); assert.deepEqual(await order(page), ['a', 'b', 'c', 'd']);
    await sortBy(page, '修改时间（旧→新）'); assert.deepEqual(await order(page), ['d', 'c', 'b', 'a']);
    assert.equal((await button.textContent()).trim(), '全部备忘录修改时间↑');
    await sortBy(page, '创建时间（新→旧）'); assert.deepEqual(await order(page), ['d', 'c', 'b', 'a']);
    await sortBy(page, '创建时间（旧→新）'); assert.deepEqual(await order(page), ['a', 'b', 'c', 'd']);
    await sortBy(page, '标题（A→Z）'); assert.equal((await order(page)).length, 4);
    await sortBy(page, '创建时间（新→旧）');
    assert.equal(await page.evaluate(() => prefs.get('chronicleMemoSort')), 'created-desc');
    await page.evaluate(() => { view.dispose?.(); document.getElementById('memos').replaceChildren(); makeView(); });
    await page.waitForFunction(() => document.querySelectorAll('.memo-note-card').length === 4);
    assert.equal(await sortOf(page), 'created-desc'); assert.deepEqual(await order(page), ['d', 'c', 'b', 'a']);
    // 范围也在同一个菜单里：选“置顶”后列表为空，范围显示在按钮上。
    await sortBy(page, '置顶'); assert.equal(await page.locator('.memo-view-button').getAttribute('data-scope'), 'pinned');
    assert.equal(await page.locator('.memo-note-card').count(), 0);
});

async function mouseDrag(page, fromId, toId, below = true) {
    const from = await page.locator(`.memo-note-card[data-id="${fromId}"]`).boundingBox(), to = await page.locator(`.memo-note-card[data-id="${toId}"]`).boundingBox();
    await page.mouse.move(from.x + 40, from.y + from.height / 2); await page.mouse.down();
    const targetY = below ? to.y + to.height * 0.85 : to.y + to.height * 0.15;
    for (let step = 1; step <= 8; step++) await page.mouse.move(from.x + 40, from.y + from.height / 2 + (targetY - from.y - from.height / 2) * step / 8);
    await page.mouse.up();
}

test('电脑上按住拖动：放下后改为灵活排序，第一次给全部备忘录编号，之后只保存挪动的那条；拖完不会打开备忘录', async t => {
    const page = await fixture(t);
    const opened = await page.evaluate(() => document.querySelector('.memo-title')?.value || '');
    await mouseDrag(page, 'a', 'c');
    assert.deepEqual(await order(page), ['b', 'c', 'a', 'd']);
    assert.equal(await sortOf(page), 'manual');
    assert.equal(await page.evaluate(() => prefs.get('chronicleMemoSort')), 'manual');
    const first = await page.evaluate(() => calls.filter(c => c[0] === 'reorder'));
    assert.equal(first.length, 1); assert.equal(first[0][1].length, 4, '第一次拖动按眼前顺序给 4 条都编号');
    assert.equal(await page.evaluate(() => document.querySelector('.memo-title')?.value || ''), opened, '拖动结束的那次点击没有打开被拖的备忘录');
    await mouseDrag(page, 'd', 'b', false);
    assert.deepEqual(await order(page), ['d', 'b', 'c', 'a']);
    const second = await page.evaluate(() => calls.filter(c => c[0] === 'reorder')[1][1]);
    assert.deepEqual(second.map(entry => entry.id), ['d'], '之后只保存挪动的那一条');
    // 数据里也是这个顺序：重新渲染后不变。
    await page.evaluate(() => view.refresh(false)); assert.deepEqual(await order(page), ['d', 'b', 'c', 'a']);
    // 键盘：Alt+↓ 下移一位。
    await page.locator('.memo-note-card[data-id="d"]').focus(); await page.keyboard.press('Alt+ArrowDown');
    await page.waitForFunction(() => document.querySelector('.memo-note-card')?.dataset.id === 'b');
    assert.deepEqual(await order(page), ['b', 'd', 'c', 'a']);
});

test('电脑上按住卡片横着拖不是调整顺序（那是左右拖动换页，见 tools/pane-swipe.test.js）：不改顺序、不进入拖动状态；斜着往下拖仍是调整顺序', async t => {
    const page = await fixture(t);
    const box = await page.locator('.memo-note-card[data-id="b"]').boundingBox(), y = box.y + box.height / 2;
    await page.mouse.move(box.x + 40, y); await page.mouse.down();
    let reordering = false;
    for (let step = 1; step <= 8; step++) { await page.mouse.move(box.x + 40 + step * 25, y + (step % 2)); reordering = reordering || await page.evaluate(() => Boolean(document.querySelector('.memo-list.is-reordering, .memo-note-card.is-dragging'))); }
    await page.mouse.up();
    assert.equal(reordering, false, '横着拖不进入拖动排序');
    assert.deepEqual(await order(page), ['a', 'b', 'c', 'd']);
    assert.equal(await page.evaluate(() => calls.filter(c => c[0] === 'reorder').length), 0, '没有保存新的顺序');
    // 斜着往下拖（竖向为主）：照常调整顺序。
    const from = await page.locator('.memo-note-card[data-id="a"]').boundingBox(), to = await page.locator('.memo-note-card[data-id="c"]').boundingBox();
    await page.mouse.move(from.x + 40, from.y + from.height / 2); await page.mouse.down();
    const targetY = to.y + to.height * 0.85;
    for (let step = 1; step <= 8; step++) await page.mouse.move(from.x + 40 + step * 4, from.y + from.height / 2 + (targetY - from.y - from.height / 2) * step / 8);
    await page.mouse.up();
    assert.deepEqual(await order(page), ['b', 'c', 'a', 'd'], '竖向为主的拖动照常调整顺序');
});

test('搜索时和回收站里不能拖；置顶的始终在前，拖动只在同一组里换位置', async t => {
    const page = await fixture(t);
    await page.evaluate(async () => { const note = await adapter.get('d'); await adapter.save({ ...note, pinned: true, baseRevision: note.revision }); await view.refresh(false); });
    assert.deepEqual(await order(page), ['d', 'a', 'b', 'c']);
    await mouseDrag(page, 'c', 'd', false);
    assert.equal((await order(page))[0], 'd', '普通备忘录拖不到置顶的上面');
    await page.getByRole('searchbox').fill('合成'); await page.waitForTimeout(200);
    const before = await page.evaluate(() => calls.length);
    await mouseDrag(page, 'a', 'b');
    assert.equal(await page.evaluate(() => calls.length), before, '搜索结果里拖动不改顺序');
});

test('手机上长按：原地松手弹出菜单；按住移动手指则拖动调整顺序，不弹菜单', async t => {
    const page = await fixture(t, { width: 390, touch: true });
    await page.clock.install({ time: new Date('2026-11-23T04:00:00Z') });
    const press = async (id, { dy = 0, hold = 520 } = {}) => {
        const box = await page.locator(`.memo-note-card[data-id="${id}"]`).boundingBox(), x = box.x + 30, y = box.y + box.height / 2;
        const fire = (type, py) => page.evaluate(({ id, type, x, py }) => {
            const card = document.querySelector(`.memo-note-card[data-id="${id}"]`);
            card.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: py, buttons: type === 'pointerup' ? 0 : 1 }));
        }, { id, type, x, py });
        await fire('pointerdown', y); await page.clock.runFor(hold);
        // 真实浏览器里卡片在列表中换位置会收回指针捕获（lostpointercapture），拖动必须照常继续。
        if (dy) for (let step = 1; step <= 6; step++) { await fire('pointermove', y + dy * step / 6); if (step === 1) await fire('lostpointercapture', y + dy / 6); }
        await fire('pointerup', y + dy);
        await page.evaluate(id => document.querySelector(`.memo-note-card[data-id="${id}"]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })), id);
    };
    await press('b');
    assert.equal(await page.locator('.chronicle-context-menu.is-sheet').count(), 1, '原地松手弹出菜单');
    await page.keyboard.press('Escape');
    const step = await page.evaluate(() => { const cards = document.querySelectorAll('.memo-note-card'); return cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().top; });
    await press('a', { dy: step * 2.2 });
    assert.equal(await page.locator('.chronicle-context-menu').count(), 0, '拖动时不弹菜单');
    assert.deepEqual(await order(page), ['b', 'c', 'a', 'd']);
    assert.equal(await sortOf(page), 'manual');
    assert.equal(await page.locator('.memo-note-card.is-lifted, .memo-note-card.is-dragging').count(), 0, '松手后恢复原样');
});
