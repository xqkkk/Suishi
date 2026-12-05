'use strict';
// 日记阅读页（点开先看、点“编辑”才编辑）与日记页的搜索（只搜日记；日历的搜索见 calendar-reader.test.js）。电脑和手机各跑一遍，全部使用合成数据，不联网。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model');
const Native = require('../shared/diary-native');
const Search = require('../shared/calendar-search');
const root = path.resolve(__dirname, '..');
let server, browser, origin;

function makeData() {
    const tables = {
        sample: { name: '合成表', data: {
            '2026-9-20': { text: '合成格子 关键词 在这里\n第二行内容' },
            '2026-8-1': { text: '只在标签里', tags: ['关键词标签'] },
            '2026-7-7': { text: '完全无关' } }, todoData: {}, todos: [] },
        archived: { name: '已归档表', archived: true, data: { '2026-9-21': { text: '归档里的关键词不该被搜到' } }, todoData: {}, todos: [] }
    };
    const doc = Model.docFromLegacy(tables, []);
    const save = (id, date, title, content, format, tags = [], device) => {
        const [y, m, d] = date.split('-').map(Number), now = new Date(Date.UTC(y, m - 1, d, 12, 20)).getTime();
        const details = Native.createDetails({ now, timeZone: 'Asia/Shanghai', device }); details.format = format;
        Model.saveDiaryEntry(doc, { id, date, title, content, category: '', tags, images: [], details });
    };
    save('plain', '2026-9-30', '合成纯文本', '第一行\n第二行 关键词', 'plain', ['合成标签'], { name: '合成手机', platform: 'android', osVersion: '15', appVersion: '0.1.0' });
    save('md', '2026-9-29', '合成 Markdown', '## 小标题\n\n- 甲\n- **乙**\n\n<img src=x onerror="window.injected=1">', 'markdown');
    save('other', '2026-9-28', '另一篇', '合成正文', 'plain');
    return { tables, doc };
}

before(async () => {
    server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        const resource = pathname.startsWith('/mobile/www/') ? pathname.slice('/mobile/www'.length) : pathname;
        if (resource !== '/index.html' && !/^\/(styles|scripts|shared|vendor|css|js(?:\/shared)?)\/[a-zA-Z0-9._/-]+\.(css|js)$/.test(resource)) { response.writeHead(404); response.end(); return; }
        try {
            const file = pathname.startsWith('/mobile/www/js/shared/') ? path.join(root, 'shared', path.basename(pathname)) : path.join(root, pathname);
            let data = fs.readFileSync(file);
            if (pathname === '/mobile/www/index.html') data = Buffer.from(data.toString().replace(/<script src="js\/app\.js"><\/script>/, ''));
            response.setHeader('Content-Type', pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.js') ? 'text/javascript' : 'text/html');
            response.end(data);
        } catch (_) { response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHRONICLE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
after(async () => { if (browser) await browser.close(); if (server) await new Promise(resolve => server.close(resolve)); });

async function fixture(t, mobile) {
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 940 }, timezoneId: 'Asia/Shanghai' });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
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
    await page.goto(origin + (mobile ? '/mobile/www/index.html' : '/index.html'));
    if (mobile) await page.evaluate(() => {
        document.body.classList.add('compact');
        document.querySelectorAll('.pane').forEach(el => el.classList.toggle('visible', el.id === 'paneDiary'));
        window.testDoc = JSON.parse(localStorage.getItem('syncDoc')); window.testSaves = 0; window.testOpened = [];
        // 这个页面没有载入 app.js：日历页面数据和“跳到日历”用合成的替身。
        window.MobileChronicle = { getTables: () => JSON.parse(localStorage.getItem('calendarTables')), openDate: (tableId, key) => window.testOpened.push([tableId, key]), switchPane() {} };
        MobileDiary.init({ onSave() { window.testSaves++; } });
        MobileDiary.setDoc(window.testDoc);
    });
    else await page.waitForFunction(() => activeWorkspace === 'journal');
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    return page;
}
const snapshot = (page, mobile) => page.evaluate(mobile => JSON.stringify(mobile ? window.testDoc : loadDiaryDoc()), mobile);
// 编辑器是否开着：看状态，不看画面——关闭立即生效，没开“减少动态效果”时画面还带着 is-leaving 多留一小会儿播退场动画。
const editorOpen = (page, mobile) => page.evaluate(mobile => {
    const node = document.getElementById(mobile ? 'diaryEditor' : 'diaryEditorOverlay');
    return mobile ? node.classList.contains('show') : getComputedStyle(node).display !== 'none' && !node.classList.contains('is-leaving');
}, mobile);
// 退场动画播完后画面上也确实不再显示（没有卡在退场状态）。
const editorGone = (page, mobile) => page.waitForFunction(mobile => {
    const node = document.getElementById(mobile ? 'diaryEditor' : 'diaryEditorOverlay');
    return getComputedStyle(node).display === 'none' && !node.classList.contains('is-leaving');
}, mobile, { timeout: 5000 });
const readerOpen = page => page.evaluate(() => Boolean(document.querySelector('.diary-reader.show')));
const card = (page, title) => page.locator('#diaryList .diary-card', { hasText: title });

for (const mobile of [false, true]) {
    const platform = mobile ? '手机' : '电脑';

    test(platform + '：点开日记先进阅读页（Markdown 渲染出来），不进编辑器；只看不改数据；Esc / 关闭回到列表', async t => {
        const page = await fixture(t, mobile), before = await snapshot(page, mobile);
        await card(page, '合成 Markdown').click();
        assert.equal(await readerOpen(page), true, '阅读页打开');
        assert.equal(await editorOpen(page, mobile), false, '没有直接进编辑器');
        const reader = page.locator('.diary-reader.show');
        assert.equal(await reader.locator('.diary-reader-title').textContent(), '合成 Markdown');
        assert.equal(await reader.locator('.diary-reader-date').textContent(), '2026年9月29日 周二');
        assert.equal(await reader.locator('.diary-reader-text h2').textContent(), '小标题', 'Markdown 标题渲染出来');
        assert.deepEqual(await reader.locator('.diary-reader-text li').allTextContents(), ['甲', '乙']);
        assert.equal(await reader.locator('.diary-reader-text li strong').textContent(), '乙');
        assert.doesNotMatch(await reader.locator('.diary-reader-text').textContent(), /##|\*\*/, '不显示 Markdown 源码');
        assert.equal(await page.evaluate(() => window.injected), undefined, '正文里的脚本不会执行');
        assert.equal(await reader.locator('.diary-reader-text img[onerror]').count(), 0);
        if (mobile) await reader.locator('.diary-reader-close').click(); else await page.keyboard.press('Escape');
        assert.equal(await readerOpen(page), false);
        // 纯文本：换行保留，标签显示出来。
        await card(page, '合成纯文本').click();
        assert.equal(await reader.locator('.diary-reader-text').evaluate(node => getComputedStyle(node).whiteSpace), 'pre-wrap');
        assert.equal(await reader.locator('.diary-reader-text').textContent(), '第一行\n第二行 关键词');
        assert.deepEqual(await reader.locator('.diary-reader-tag').allTextContents(), ['#合成标签']);
        // 最后一行：记录时间，以及记录这篇日记的设备（名字 · 系统）。没记设备的那篇不写。
        assert.match(await reader.locator('.diary-reader-stamps').textContent(), /^创建：.+ · 设备：合成手机 · Android 15$/);
        await reader.locator('.diary-reader-close').click();
        assert.equal(await readerOpen(page), false);
        assert.equal(await snapshot(page, mobile), before, '只看不改数据');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });

    test(platform + '：阅读页点“编辑”进编辑器，保存后回到阅读页并显示新内容；删除后阅读页一起关掉', async t => {
        const page = await fixture(t, mobile);
        await card(page, '合成纯文本').click();
        await page.locator('.diary-reader.show .diary-reader-edit').click();
        assert.equal(await editorOpen(page, mobile), true, '点“编辑”进入编辑器');
        assert.equal(await page.locator('#diaryTitle').inputValue(), '合成纯文本');
        await page.locator('#diaryTitle').fill('改过的标题');
        if (mobile) await page.locator('#diarySaveBtn').click(); else await page.evaluate(() => saveCurrentDiary());
        await page.waitForFunction(mobile => mobile ? !document.getElementById('diaryEditor').classList.contains('show') : getComputedStyle(document.getElementById('diaryEditorOverlay')).display === 'none', mobile);
        assert.equal(await readerOpen(page), true, '保存后回到阅读页');
        assert.equal(await page.locator('.diary-reader.show .diary-reader-title').textContent(), '改过的标题', '阅读页显示保存后的内容');
        assert.match(await snapshot(page, mobile), /改过的标题/);
        // 取消编辑：回到阅读页，内容不变。
        await page.locator('.diary-reader.show .diary-reader-edit').click();
        await page.locator('#diaryTitle').fill('不保存的标题');
        if (mobile) await page.locator('#diaryCancelBtn').click(); else await page.evaluate(() => closeDiaryEditor());
        assert.equal(await readerOpen(page), true);
        assert.equal(await page.locator('.diary-reader.show .diary-reader-title').textContent(), '改过的标题');
        // 删除（移入回收站）：编辑器和阅读页都关掉，列表里不再有它。
        await page.locator('.diary-reader.show .diary-reader-edit').click();
        await page.locator('#diaryDeleteBtn').click();
        await page.waitForFunction(() => !document.querySelector('.diary-reader.show'));
        assert.equal(await editorOpen(page, mobile), false, '删除后编辑器立即关掉');
        await editorGone(page, mobile);
        assert.equal(await card(page, '改过的标题').count(), 0);
        assert.equal(await page.locator('#diaryList .diary-card').count(), 2);
    });

    test(platform + '：阅读页的“更多”与卡片菜单是同一份（去掉“打开”“编辑”）；置顶后阅读页跟着显示，移入回收站后阅读页一起关掉', async t => {
        const page = await fixture(t, mobile);
        await card(page, '另一篇').click();
        const reader = page.locator('.diary-reader.show'), more = reader.locator('.diary-reader-more'), menu = page.getByRole('menu', { name: '更多操作' });
        const pinned = () => page.evaluate(mobile => Number(ChronicleDiaryNative.detailsForEntry((mobile ? window.testDoc : loadDiaryDoc()).diary.entries.other).pinnedAt) > 0, mobile);
        assert.deepEqual(await reader.locator('.diary-reader-header button').evaluateAll(nodes => nodes.map(node => /diary-reader-(close|more|edit)/.exec(node.className)[1])), ['close', 'more', 'edit'], '“更多”在“编辑”前面');
        assert.deepEqual([await more.getAttribute('aria-label'), await more.getAttribute('aria-haspopup')], ['更多操作', 'menu']);
        if (mobile) {
            assert.equal(await more.locator('svg.chronicle-more-icon circle').count(), 3, '手机是三个点的图标按钮');
            assert.equal((await more.textContent()).trim(), '');
        } else assert.equal(await more.textContent(), '更多', '电脑是文字按钮');
        await more.click();
        assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['置顶', '隐藏只在“隐藏日记”里显示', '复制正文', '移入回收站']);
        assert.equal(await readerOpen(page), true, '点开菜单不关阅读页');
        await menu.getByRole('menuitem', { name: '置顶', exact: true }).click();
        await reader.locator('.diary-reader-pin').waitFor();
        assert.equal(await reader.locator('.diary-reader-pin').textContent(), '置顶', '阅读页跟着显示置顶标记');
        assert.equal(await pinned(), true, '置顶已经写进日记数据');
        await more.click();
        assert.equal(await menu.getByRole('menuitem').first().textContent(), '取消置顶', '菜单按最新的状态给出');
        // 移入回收站（页面上的确认框自动点“确定”）：阅读页一起关掉，列表里不再有它。
        await menu.getByRole('menuitem', { name: '移入回收站', exact: true }).click();
        await page.waitForFunction(() => !document.querySelector('.diary-reader.show'));
        assert.equal(await card(page, '另一篇').count(), 0);
        assert.equal(await page.locator('#diaryList .diary-card').count(), 2);
    });

    test(platform + '：日记页的搜索只搜日记（日历的搜索在日历页自己那里）；格子里才有的词不列出来；不改数据', async t => {
        const page = await fixture(t, mobile), before = await snapshot(page, mobile), tablesBefore = await page.evaluate(() => localStorage.getItem('calendarTables'));
        assert.equal(await page.locator('#diarySearch').getAttribute('placeholder'), '搜索日记…');
        await page.locator('#diarySearch').fill('关键词');
        await page.waitForFunction(() => document.querySelectorAll('#diaryList .diary-card').length === 1);
        assert.equal(await page.locator('#diarySearchScope').count(), 0, '没有“日记 / 日历”切换');
        assert.equal(await page.locator('.calendar-search-hit').count(), 0, '不列日历格子里的结果');
        // 只有日历格子里有的词：日记里没有，给出提示。
        await page.locator('#diarySearch').fill('格子');
        await page.waitForFunction(() => document.querySelectorAll('#diaryList .diary-card').length === 0);
        assert.match(await page.locator(mobile ? '#paneDiary' : '#diaryOverlay').textContent(), /日记里没有找到“格子”。/);
        assert.equal(await page.locator('.calendar-search-hit').count(), 0);
        if (mobile) assert.deepEqual(await page.evaluate(() => window.testOpened), [], '没有跳去日历');
        // 清空搜索：回到全部日记。
        await page.locator('#diarySearch').fill('');
        await page.waitForFunction(() => document.querySelectorAll('#diaryList .diary-card').length === 3);
        assert.equal(await snapshot(page, mobile), before);
        assert.equal(await page.evaluate(() => localStorage.getItem('calendarTables')), tablesBefore, '搜索不改日历数据');
    });
}

test('阅读页里的小字：记录设备写成“名字 · 系统”，什么都没记就不写；“那年今日”按年份写去年、前年、N 年前', () => {
    const DiaryReader = require('../shared/diary-reader');
    assert.equal(DiaryReader.deviceText({ name: 'MacBook Air', platform: 'darwin', osVersion: '26.2', appVersion: '0.1.0' }), 'MacBook Air · macOS 26.2');
    assert.equal(DiaryReader.deviceText({ name: '', platform: 'win32', osVersion: '' }), 'Windows');
    assert.equal(DiaryReader.deviceText({ name: '只有名字' }), '只有名字');
    for (const empty of [null, undefined, {}, { name: '', platform: '', osVersion: '', appVersion: '0.1.0' }, '手机']) assert.equal(DiaryReader.deviceText(empty), '');
    assert.deepEqual([1, 2, 3, 4, 10].map(DiaryReader.yearsAgoLabel), ['去年', '前年', '3 年前', '4 年前', '10 年前']);
    // 整理日记时带上设备；没有设备信息的日记落款里不出现“设备”。
    const details = Native.createDetails({ now: Date.UTC(2026, 8, 30, 4), timeZone: 'Asia/Shanghai', device: { name: '合成电脑', platform: 'windows', osVersion: '11' } });
    const entry = { id: 'x', date: '2026-9-30', title: '题', content: '文', tags: [], images: [], details };
    assert.match(DiaryReader.describe(entry, null).stamps, /设备：合成电脑 · Windows 11$/);
    assert.doesNotMatch(DiaryReader.describe({ ...entry, details: Native.createDetails({ now: Date.UTC(2026, 8, 30, 4), timeZone: 'Asia/Shanghai' }) }, null).stamps, /设备/);
});

test('日历搜索：不分大小写，按日期从新到旧，超过上限时报告总数；空关键词、坏数据不出错', () => {
    const tables = { a: { name: '甲', data: { '2026-1-2': { text: 'Hello World' }, '2026-1-3': { text: 'hello again', tags: ['x'] }, 'bad-key': { text: 'hello' }, '2026-2-30': { text: 'hello' }, '2026-1-4': null } },
        b: { name: '乙', archived: true, data: { '2026-1-5': { text: 'hello' } } }, c: null, d: { name: '丁' } };
    const found = Search.search(tables, 'HELLO');
    assert.deepEqual(found.hits.map(hit => hit.dateKey), ['2026-1-3', '2026-1-2']);
    assert.equal(found.total, 2);
    assert.deepEqual(found.hits[1].snippet, { before: '', match: 'Hello', after: ' World' });
    assert.deepEqual(Search.search(tables, '  '), { hits: [], total: 0 });
    assert.deepEqual(Search.search(null, 'x'), { hits: [], total: 0 });
    const many = { a: { name: '甲', data: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['2026-1-' + (i % 28 + 1) + '', { text: '词' }]).concat(Array.from({ length: 28 }, (_, i) => ['2025-1-' + (i + 1), { text: '很长的前文'.repeat(20) + '词' + '后文'.repeat(60) }]))) } };
    const limited = Search.search(many, '词', { limit: 10 });
    assert.equal(limited.hits.length, 10); assert.equal(limited.total, 56);
    const long = Search.search(many, '词').hits.find(hit => hit.dateKey === '2025-1-1').snippet;
    assert.ok(long.before.startsWith('…') && long.after.endsWith('…') && long.before.length <= 30 && long.after.length <= 58, '长文字只留关键词前后一小段');
});
