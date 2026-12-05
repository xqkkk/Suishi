// 合成导入记录的两端 UI 集成测试；不读取真实日记、媒体或同步配置。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model');
const Source = require('../shared/diary-import-source');
const Native = require('../shared/diary-native');
const root = path.resolve(__dirname, '..');
let server, browser, origin;

function payload(id = 'original', withCatalogs = true) {
    const source = { version: 1, sourceApp: '一本日记', batchId: 'synthetic-ui-test', recordId: id,
        record: { id, unknownField: { nested: [1, false, null] }, unsafeText: '<img src=x onerror=alert(1)>', mood: '晴朗' },
        presentation: [{ label: '原始时间', value: '2025-10-01 13:45' }, { label: '天气', value: '晴 · 21℃' },
            { label: '地点', value: '<script>仅文本</script>' }], assets: [] };
    if (withCatalogs) source.catalogs = { categories: [{ name: '原来删除的分类', isDeleted: true }], tags: [], models: [], backupVersion: 3 };
    return source;
}

function initialData() {
    const tables = { example: { name: '合成表格', data: {}, todos: [], todoData: {} } };
    const doc = Model.docFromLegacy(tables, []);
    const content = Source.pack('第一行\n\n保留原换行\n', payload());
    Model.saveDiaryEntry(doc, { id: 'imported', date: '2026-10-1', title: '导入示例', content, mood: '平静', tags: [], images: [] });
    Model.saveDiaryEntry(doc, { id: 'past', date: '2025-10-1', title: '', content: Source.pack('', payload('past', false)), tags: [], images: [] });
    Model.saveDiaryEntry(doc, { id: 'ordinary', date: '2026-10-1', title: '普通日记', content: '普通正文', tags: [], images: [] });
    return { tables, doc, content };
}

before(async () => {
    server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        const mobile = pathname.startsWith('/mobile/www/');
        const resource = mobile ? pathname.slice('/mobile/www'.length) : pathname;
        const allowed = resource === '/index.html' || /^\/(styles|scripts|shared|vendor|css|js(?:\/shared)?)\/[a-zA-Z0-9._-]+\.(css|js)$/.test(resource);
        if (!allowed) { response.writeHead(404); response.end(); return; }
        try {
            let file = path.join(root, pathname);
            // 移动 shared 文件由构建复制；测试读取同一份源码，无需修改发布目录。
            if (pathname.startsWith('/mobile/www/js/shared/')) file = path.join(root, 'shared', path.basename(pathname));
            let data = fs.readFileSync(file);
            if (pathname === '/mobile/www/index.html') data = Buffer.from(data.toString().replace(/<script src="js\/app\.js"><\/script>/, ''));
            response.setHeader('Content-Type', pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.js') ? 'text/javascript' : 'text/html');
            response.end(data);
        } catch (error) { response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHRONICLE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
});

async function fixture(t, mobile) {
    const data = initialData();
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 900 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date('2026-10-01T04:00:00Z') });
    await page.addInitScript(data => {
        localStorage.setItem('calendarTables', JSON.stringify(data.tables));
        localStorage.setItem('currentTableId', 'example');
        localStorage.setItem('customTags', '[]');
        localStorage.setItem('syncDoc', JSON.stringify(data.doc));
        localStorage.setItem('activeWorkspace', 'journal');
    }, data);
    await page.goto(origin + (mobile ? '/mobile/www/index.html' : '/index.html'));
    if (mobile) {
        await page.evaluate(doc => {
            window.testDoc = doc; window.testSaves = 0;
            MobileDiary.init({ onSave() { window.testSaves++; } });
            MobileDiary.setDoc(doc);
        }, data.doc);
    } else await page.waitForFunction(() => activeWorkspace === 'journal');
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    return { page, data };
}

for (const mobile of [false, true]) {
    const platform = mobile ? '手机' : '桌面';
    test(platform + '预览/那年今日/编辑正文不展示封存，用原生详情且不暴露原始记录', async t => {
        const { page, data } = await fixture(t, mobile);
        assert.equal((await page.locator('#diaryList').textContent()).includes('ChronicleSource'), false);
        assert.equal((await page.locator('#diaryList').textContent()).includes('unknownField'), false);
        assert.equal((await page.locator('#diaryOnThisDay').textContent()).includes('ChronicleSource'), false);
        assert.match(await page.locator('#diaryOnThisDay').textContent(), /无标题/);
        await page.evaluate(mobile => mobile ? MobileDiary.openEditor('imported') : openDiaryEditor('imported'), mobile);
        assert.equal(await page.locator('#diaryContent').inputValue(), Native.visibleBody(data.content));
        assert.equal(await page.locator('#diarySourceDetails, .diary-source-raw').count(), 0);
        assert.equal(await page.locator('#journalTime').count(), 1);
        assert.equal(await page.locator('#journalMood').inputValue(), '平静');
        assert.equal(await page.locator('img[src="x"]').count(), 0);
        assert.equal((await page.locator('#diaryCategoryChips').textContent()).includes('原来删除的分类'), false);
        await page.evaluate(mobile => mobile ? document.getElementById('diaryCancelBtn').click() : closeDiaryEditor(), mobile);
        await page.evaluate(mobile => mobile ? MobileDiary.openEditor('past') : openDiaryEditor('past'), mobile);
        assert.equal(await page.locator('#diarySourceDetails, .diary-source-raw').count(), 0);
        await page.evaluate(mobile => mobile ? document.getElementById('diaryCancelBtn').click() : closeDiaryEditor(), mobile);
        await page.evaluate(mobile => mobile ? MobileDiary.openEditor('ordinary') : openDiaryEditor('ordinary'), mobile);
        assert.equal(await page.locator('#diarySourceDetails').count(), 0);
        assert.equal(await page.locator('#diaryContent').inputValue(), '普通正文');
    });

    test(platform + '保存正文逐字节保留打开时的来源封存，远端更新不覆盖编辑中来源和草稿', async t => {
        const { page, data } = await fixture(t, mobile);
        await page.evaluate(mobile => mobile ? MobileDiary.openEditor('imported') : openDiaryEditor('imported'), mobile);
        await page.locator('#diaryContent').fill('修改后的正文\n\n第二段');
        const remotePayload = payload('remote-version');
        await page.evaluate(({ mobile, remotePayload }) => {
            const remote = CalendarSyncModel.normalizeDoc(JSON.parse(JSON.stringify(mobile ? window.testDoc : loadDiaryDoc())));
            remote.diary.entries.imported.content = ChronicleDiarySource.pack('远端正文', remotePayload);
            if (mobile) { window.testDoc = remote; MobileDiary.setDoc(remote); }
            else setDiaryDoc(remote);
        }, { mobile, remotePayload });
        assert.equal(await page.locator('#diaryContent').inputValue(), '修改后的正文\n\n第二段');
        assert.equal(await page.locator('#diarySourceDetails, .diary-source-raw').count(), 0);
        await page.evaluate(mobile => mobile ? document.getElementById('diarySaveBtn').click() : saveCurrentDiary(), mobile);
        const saved = await page.evaluate(mobile => (mobile ? window.testDoc : JSON.parse(localStorage.getItem('syncDoc'))).diary.entries.imported, mobile);
        assert.equal(Native.visibleBody(saved.content), '修改后的正文\n\n第二段');
        assert.equal(Source.unpack(saved.content).capsule, Source.unpack(data.content).capsule);
        assert.equal(saved.mood, '平静');
        assert.deepEqual(Source.unpack(saved.content).source.record, payload().record);
    });
}

async function clickDiaryBackdrop(page) {
    await page.locator('#diaryEditorOverlay').click({ position: { x: 2, y: 2 } });
}
// 编辑窗已关闭：状态立即生效（内联 display 已经是 none）；没开“减少动态效果”时画面还带着 is-leaving 多留一小会儿播退场动画，
// 播完后画面上也确实不再显示、不留退场标记。
async function assertEditorClosed(page, message) {
    const overlay = page.locator('#diaryEditorOverlay');
    assert.equal(await overlay.evaluate(node => node.style.display), 'none', message);
    await overlay.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await overlay.evaluate(node => node.classList.contains('is-leaving') || node.hasAttribute('data-leaving-display')), false, '退场结束后不留退场标记');
}

test('桌面点击外部保存退出且保留来源封存，内部/拖选/取消不保存', async t => {
    const { page, data } = await fixture(t, false);
    await page.evaluate(() => openDiaryEditor('imported'));
    await page.locator('#diaryContent').fill('空白处保存的正文');
    await page.locator('#diaryEditorTitle').click();
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    await page.evaluate(() => {
        document.getElementById('diaryContent').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        document.getElementById('diaryEditorOverlay').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    await clickDiaryBackdrop(page);
    await assertEditorClosed(page, '点空白处保存并关闭');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('syncDoc')).diary.entries.imported);
    assert.equal(Native.visibleBody(saved.content), '空白处保存的正文');
    assert.equal(Source.unpack(saved.content).capsule, Source.unpack(data.content).capsule);
    await page.evaluate(() => openDiaryEditor('imported'));
    await page.locator('#diaryContent').fill('取消的草稿');
    await page.locator('#diaryEditorOverlay').getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('syncDoc')).diary.entries.imported), saved);
});

test('桌面空白新日记外点只关闭，无效日期的已有草稿保持打开', async t => {
    const { page } = await fixture(t, false);
    const before = await page.evaluate(() => localStorage.getItem('syncDoc'));
    await page.evaluate(() => openDiaryEditor(null));
    await clickDiaryBackdrop(page);
    await assertEditorClosed(page, '空白的新日记点空白处直接关闭');
    assert.equal(await page.evaluate(() => localStorage.getItem('syncDoc')), before);
    await page.evaluate(() => openDiaryEditor('imported'));
    await page.locator('#diaryDate').fill('');
    await clickDiaryBackdrop(page);
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('syncDoc')), before);
});

async function pickPendingImage(page) {
    await page.evaluate(() => {
        diaryMedia = {
            addImage: () => new Promise(resolve => { window.finishTestImage = () => resolve({ id: 'synthetic-image', 存储大小: 50 }); }),
            budgetLeft: () => 10000, budgetTotal: () => 10000,
            thumbUrlFor: () => Promise.resolve(''), flushUploads: () => Promise.resolve({})
        };
        onDiaryImagePicked({ target: { files: [new File(['fake'], 'image.png')], value: 'image.png' } });
    });
}

test('桌面外点等待本地图片完成后才保存，取消后回调不污染下一篇', async t => {
    const { page } = await fixture(t, false);
    await page.evaluate(() => openDiaryEditor('ordinary'));
    await pickPendingImage(page);
    await clickDiaryBackdrop(page);
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    await page.evaluate(() => window.finishTestImage());
    await page.waitForFunction(() => document.getElementById('diaryEditorOverlay').style.display === 'none');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('syncDoc')).diary.entries.ordinary.images), ['synthetic-image']);
    await page.evaluate(() => openDiaryEditor('ordinary'));
    await pickPendingImage(page);
    await page.locator('#diaryEditorOverlay').getByRole('button', { name: '取消', exact: true }).click();
    await page.evaluate(() => { openDiaryEditor('imported'); window.finishTestImage(); });
    await page.evaluate(() => Promise.resolve());
    assert.equal(await page.evaluate(() => diaryEditing.id), 'imported');
    assert.deepEqual(await page.evaluate(() => diaryEditing.images), []);
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
});
