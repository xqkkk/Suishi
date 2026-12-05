const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model');
const root = path.resolve(__dirname, '..');
let server, browser, origin;

function makeData() {
    const tables = { sample: { name: '合成表', data: {}, todoData: {}, todos: [] } };
    const doc = Model.docFromLegacy(tables, []);
    doc.diary.categories = { active: { name: '工作', order: 0, updatedAt: 1 }, removed: { deleted: true, updatedAt: 2 } };
    [
        ['named', '2025-10-1', '工作', 'active'],
        ['empty', '2026-10-1', '空类别 关键词', ''],
        ['missing', '2024-10-1', '缺失类别', 'missing-category'],
        ['deleted', '2026-10-1', '已删除类别 关键词', 'removed'],
        ['other', '2025-9-30', '另一天', 'active']
    ].forEach(([id, date, title, category]) => Model.saveDiaryEntry(doc, { id, date, title, category, content: '合成正文', tags: [], images: [] }));
    return { tables, doc };
}

before(async () => {
    server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        const resource = pathname.startsWith('/mobile/www/') ? pathname.slice('/mobile/www'.length) : pathname;
        if (resource !== '/index.html' && !/^\/(styles|scripts|shared|vendor|css|js(?:\/shared)?)\/[a-zA-Z0-9._-]+\.(css|js)$/.test(resource)) {
            response.writeHead(404); response.end(); return;
        }
        try {
            const file = pathname.startsWith('/mobile/www/js/shared/')
                ? path.join(root, 'shared', path.basename(pathname)) : path.join(root, pathname);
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
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 940 }, timezoneId: 'Asia/Shanghai' });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date('2026-10-01T04:00:00Z') });
    await page.addInitScript(data => {
        if (!localStorage.getItem('syncDoc')) {
            localStorage.setItem('calendarTables', JSON.stringify(data.tables));
            localStorage.setItem('currentTableId', 'sample');
            localStorage.setItem('customTags', '[]');
            localStorage.setItem('syncDoc', JSON.stringify(data.doc));
            localStorage.setItem('activeWorkspace', 'journal');
        }
    }, makeData());
    async function initialize() {
        if (mobile) await page.evaluate(() => {
            document.body.classList.add('compact');
            document.querySelectorAll('.pane').forEach(el => el.classList.toggle('visible', el.id === 'paneDiary'));
            window.testDoc = JSON.parse(localStorage.getItem('syncDoc')); window.testSaves = 0;
            MobileDiary.init({ onSave() { window.testSaves++; } });
            MobileDiary.setDoc(window.testDoc);
            document.getElementById('diaryFilters').open = true;
        });
        else await page.waitForFunction(() => activeWorkspace === 'journal');
        await page.addStyleTag({ path: path.join(root, mobile ? 'mobile/www/css/diary-browsing.css' : 'styles/diary-browsing.css') });
    }
    await page.goto(origin + (mobile ? '/mobile/www/index.html' : '/index.html'));
    await initialize();
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    return { page, reload: async () => { await page.reload(); await initialize(); } };
}

async function dataSnapshot(page, mobile) {
    return page.evaluate(mobile => ({ doc: JSON.stringify(mobile ? window.testDoc : loadDiaryDoc()),
        stored: localStorage.getItem('syncDoc'), tables: localStorage.getItem('calendarTables') }), mobile);
}

for (const mobile of [false, true]) {
    const platform = mobile ? '手机' : '桌面';
    test(platform + '未分类包含空、缺失、已删除类别，支持正文搜索且不修改日记', async t => {
        const { page } = await fixture(t, mobile);
        const before = await dataSnapshot(page, mobile);
        assert.equal(await page.locator('#diaryList .diary-card').count(), 5);
        await page.locator('#diaryCategoryChips').getByRole('button', { name: '未分类', exact: true }).click();
        assert.equal(await page.locator('#diaryList .diary-card').count(), 3);
        assert.equal(await page.locator('#diaryCategoryChips').getByRole('button', { name: '未分类', exact: true }).getAttribute('aria-pressed'), 'true');
        await page.locator('#diarySearch').fill('关键词');
        await page.waitForFunction(() => document.querySelectorAll('#diaryList .diary-card').length === 2);
        await page.locator('#diarySearch').fill('');
        await page.waitForFunction(() => document.querySelectorAll('#diaryList .diary-card').length === 3);
        await page.locator('#diaryCategoryChips').getByRole('button', { name: '未分类', exact: true }).click();
        assert.equal(await page.locator('#diaryList .diary-card').count(), 5);
        await page.locator('#diaryCategoryChips').getByRole('button', { name: '工作', exact: true }).click();
        assert.equal(await page.locator('#diaryList .diary-card').count(), 2);
        assert.deepEqual(await dataSnapshot(page, mobile), before);
    });

    test(platform + '那年今日默认收起，可展开关闭重开，状态重启保留且不进入同步文档', async t => {
        const { page, reload } = await fixture(t, mobile);
        const before = await dataSnapshot(page, mobile);
        assert.equal(await page.locator('#diaryOnThisDay').isVisible(), true);
        assert.equal(await page.locator('#diaryMemoryList').isVisible(), false);
        assert.equal(await page.locator('.diary-memory-toggle').getAttribute('aria-expanded'), 'false');
        if (mobile) assert.equal(await page.locator('#diaryOnThisDayShowBtn').isChecked(), true);
        else assert.equal(await page.locator('#diaryOnThisDayShowBtn').getAttribute('aria-pressed'), 'true');
        assert.ok((await page.locator('#diaryOnThisDay').boundingBox()).height < 70);
        if (mobile) await page.locator('#diaryFiltersDone').click();
        await page.locator('.diary-memory-toggle').click();
        assert.equal(await page.locator('#diaryMemoryList .diary-onthisday-item:visible').count(), 2);
        // 按日历上的年份：1 年前写“去年”，2 年前写“前年”（再早的写“N 年前”）。
        assert.deepEqual(await page.locator('#diaryMemoryList .diary-years-badge').allTextContents(), ['去年', '前年']);
        await page.locator('.diary-memory-close').click();
        assert.equal(await page.locator('#diaryOnThisDay').isVisible(), false);
        if (mobile) await page.locator('#diaryFilters > summary').click();
        assert.equal(await page.locator('#diaryOnThisDayShowBtn').isVisible(), true);
        if (mobile) assert.equal(await page.locator('#diaryOnThisDayShowBtn').isChecked(), false);
        else assert.equal(await page.locator('#diaryOnThisDayShowBtn').getAttribute('aria-pressed'), 'false');
        assert.equal(await page.evaluate(() => localStorage.getItem('diaryOnThisDayState')), 'hidden');
        await reload();
        assert.equal(await page.locator('#diaryOnThisDay').isVisible(), false);
        await page.locator('#diaryOnThisDayShowBtn').click();
        if (mobile) assert.equal(await page.locator('#diaryOnThisDayShowBtn').isChecked(), true);
        assert.equal(await page.locator('#diaryMemoryList .diary-onthisday-item:visible').count(), 2);
        assert.equal(await page.evaluate(() => localStorage.getItem('diaryOnThisDayState')), 'expanded');
        await reload();
        assert.equal(await page.locator('#diaryMemoryList').isVisible(), true);
        if (mobile) await page.locator('#diaryFiltersDone').click();
        await page.locator('.diary-memory-toggle').click();
        await reload();
        assert.equal(await page.locator('#diaryMemoryList').isVisible(), false);
        assert.equal(await page.evaluate(() => localStorage.getItem('diaryOnThisDayState')), 'collapsed');
        assert.deepEqual(await dataSnapshot(page, mobile), before);
    });

    test(platform + '没有往年同日记录时，回忆面板及恢复入口都不占空白', async t => {
        const { page } = await fixture(t, mobile);
        await page.evaluate(mobile => {
            const doc = CalendarSyncModel.normalizeDoc(JSON.parse(JSON.stringify(mobile ? window.testDoc : loadDiaryDoc())));
            Object.values(doc.diary.entries).forEach(entry => { if (!entry.deleted) entry.date = '2026-10-1'; });
            if (mobile) { window.testDoc = doc; MobileDiary.setDoc(doc); }
            else setDiaryDoc(doc);
        }, mobile);
        assert.equal(await page.locator('#diaryOnThisDay').isVisible(), false);
        assert.equal(await page.locator('#diaryOnThisDayShowBtn').isVisible(), false);
        assert.equal(await page.locator('#diaryOnThisDay').boundingBox(), null);
    });
}
