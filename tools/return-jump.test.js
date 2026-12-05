'use strict';
// “回到今天”之后的“返回刚才的日期”：日历（电脑、手机）和日记按日期浏览（电脑、手机）。
// 时间轴的同一功能在 tools/usage-view.test.js。全部使用隔离浏览器里的合成数据，不读本机数据、不联网。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model');
const I18n = require('../shared/i18n.js');
const Jump = require('../shared/return-jump');
const root = path.resolve(__dirname, '..');
let desktopServer, mobileServer, browser, desktopOrigin, mobileOrigin;

function makeSeed() {
    const book = { id: 'book-main', name: '合成表格' };
    const tables = { a: { name: '第一页', book, data: { '2026-3-5': { text: '三月的合成格子' }, '2026-10-1': { text: '今天的合成格子' } }, todos: [], todoData: {} } };
    // 再加几页，让手机的页签行需要横向滚动。
    for (const name of ['第二页名字比较长', '第三页名字也比较长', '第四页', '第五页']) tables['p' + Object.keys(tables).length] = { name, book, data: {}, todos: [], todoData: {} };
    const doc = Model.docFromLegacy(tables, []);
    for (const [id, date, title] of [['e1', '2026-10-1', '今天的合成日记'], ['e2', '2026-9-20', '九月二十日的合成日记'], ['e3', '2026-9-12', '九月十二日的合成日记'], ['e4', '2025-12-31', '去年的合成日记']])
        Model.saveDiaryEntry(doc, { id, date, title, content: '合成正文', tags: [], images: [] });
    Model.applyLegacyChanges(doc, tables, []);
    return { tables, doc };
}

function serve(resolveFile) {
    return new Promise(resolve => {
        const server = http.createServer((request, response) => {
            const pathname = new URL(request.url, 'http://localhost').pathname, file = pathname.includes('..') ? null : resolveFile(pathname);
            if (!file) { response.writeHead(404); response.end(); return; }
            try { response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream'); response.end(fs.readFileSync(file)); }
            catch (_) { response.writeHead(404); response.end(); }
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

before(async () => {
    desktopServer = await serve(pathname => pathname === '/index.html' || /^\/(styles|scripts|shared|vendor)\/[a-zA-Z0-9._/-]+$/.test(pathname) ? path.join(root, pathname) : null);
    // 手机页面：js/shared 和从 shared/ 复制来的样式直接读源文件，不依赖是否刚运行过 copy-shared。
    mobileServer = await serve(pathname => {
        if (pathname === '/index.html') return path.join(root, 'mobile/www/index.html');
        if (!/^\/(js|css|vendor|styles)\/[a-zA-Z0-9_./-]+$/.test(pathname)) return null;
        if (pathname.startsWith('/js/shared/')) return path.join(root, 'shared', path.basename(pathname));
        if (pathname.startsWith('/css/') && fs.existsSync(path.join(root, 'shared', path.basename(pathname)))) return path.join(root, 'shared', path.basename(pathname));
        return path.join(root, 'mobile/www', pathname);
    });
    desktopOrigin = 'http://127.0.0.1:' + desktopServer.address().port;
    mobileOrigin = 'http://127.0.0.1:' + mobileServer.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHRONICLE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
after(async () => { await browser?.close(); for (const server of [desktopServer, mobileServer]) if (server) await new Promise(resolve => server.close(resolve)); I18n.setLanguage('zh'); });

async function open(t, { mobile, viewport, now = '2026-10-01T04:00:00Z', workspace = 'calendar' }) {
    const origin = mobile ? mobileOrigin : desktopOrigin;
    const context = await browser.newContext({ viewport: viewport || (mobile ? { width: 390, height: 844 } : { width: 1200, height: 900 }), timezoneId: 'Asia/Shanghai', locale: 'zh-CN', hasTouch: Boolean(mobile) });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date(now) });
    await page.addInitScript(({ seed, mobile, workspace }) => {
        if (localStorage.getItem('syncDoc')) return;
        localStorage.setItem('syncDoc', JSON.stringify(seed.doc));
        if (mobile) {
            localStorage.setItem('legacyData', JSON.stringify({ tables: seed.tables, customTags: [] })); localStorage.setItem('currentTableId', 'a');
            localStorage.setItem('syncConfig', JSON.stringify({ enabled: false, username: 'fixture', password: 'fixture' }));
            window.Capacitor = { isNativePlatform: () => false, Plugins: { JournalContext: { async getDevice() { return { name: '测试手机', platform: 'Android', osVersion: '14', appVersion: '0.0.0' }; }, async locate() { return { status: 'denied' }; }, async getPreferences() { return { privacyLock: false, reminderEnabled: false, reminderHour: 21, reminderMinute: 0 }; }, async authenticate() { return { status: 'ok' }; }, async setPrivacyLock() { return { status: 'ok' }; }, async setReminder() { return { status: 'ok' }; }, async saveDocument() { return { status: 'ok' }; }, async requestMicrophone() { return { status: 'denied' }; }, async openMap() { return { status: 'ok' }; } }, App: { addListener() { return Promise.resolve({ remove() {} }); } } } };
        } else {
            localStorage.setItem('calendarTables', JSON.stringify(seed.tables)); localStorage.setItem('currentTableId', 'a');
            localStorage.setItem('customTags', '[]'); localStorage.setItem('activeWorkspace', workspace);
        }
    }, { seed: makeSeed(), mobile: Boolean(mobile), workspace });
    await page.goto(origin + '/index.html');
    if (mobile) await page.waitForFunction(() => window.MobileChronicle && window.MobileDiary.getDoc()?.diary && window.MobileLayoutFit);
    else await page.waitForFunction(workspace => window.activeWorkspace === workspace && document.getElementById('monthYear').textContent, workspace);
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    return page;
}
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const box = locator => locator.evaluate(node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; });
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const label = locator => locator.evaluate(node => node.textContent.trim());

test('记住按“今天”之前的位置：本来就在今天不记；回到那里后不再显示；可以清除', () => {
    const tracker = Jump.tracker();
    assert.equal(tracker.visible('2026-10'), false);
    tracker.leave('2026-10', '2026-10'); assert.equal(tracker.target, '', '本来就在今天，不记');
    tracker.leave('', '2026-10'); assert.equal(tracker.target, '', '没有位置，不记');
    tracker.leave('2026-3', '2026-10'); assert.equal(tracker.target, '2026-3');
    assert.equal(tracker.visible('2026-10'), true); assert.equal(tracker.visible('2026-9'), true); assert.equal(tracker.visible('2026-3'), false, '已经在那里，不显示');
    tracker.leave('2026-10', '2026-10'); assert.equal(tracker.target, '2026-3', '在今天再按一次“今天”，不会把记住的位置冲掉');
    tracker.leave('2025-12', '2026-10'); assert.equal(tracker.target, '2025-12', '记住的是最近一次');
    tracker.clear(); assert.equal(tracker.visible('2026-10'), false);
});

test('按钮上的写法：今年只写月份或月日，其他年份带年份；英文同样', () => {
    const now = new Date(2026, 9, 1);
    I18n.setLanguage('zh');
    assert.equal(Jump.monthText('2026-3', now), '3月'); assert.equal(Jump.monthText('2025-3', now), '2025年3月');
    assert.equal(Jump.monthLabel('2026-3'), '回到刚才的 2026年3月');
    assert.equal(Jump.dayText('2026-11-05', now), '11月5日'); assert.equal(Jump.dayText('2025-12-31', now), '2025年12月31日');
    assert.equal(Jump.dayLabel('2026-9-20'), '回到刚才的 2026年9月20日'); assert.equal(Jump.dayShort('2026-11-05'), '11/5');
    I18n.addDictionary('en', require('../shared/i18n-en.js'));
    I18n.setLanguage('en');
    try {
        assert.equal(Jump.monthText('2026-3', now), 'Mar'); assert.equal(Jump.monthText('2025-3', now), 'March 2025');
        assert.equal(Jump.monthLabel('2026-3'), 'Back to March 2026');
        assert.equal(Jump.dayText('2026-11-05', now), 'Nov 5'); assert.equal(Jump.dayLabel('2025-12-31'), 'Back to Dec 31, 2025');
    } finally { I18n.setLanguage('zh'); }
});

test('电脑日历：按“今天”后旁边出现“返回刚才的月份”，两边可以来回切换；只是翻页，不改数据', async t => {
    const page = await open(t, { mobile: false });
    const title = () => page.locator('#monthYear').textContent(), back = page.locator('#calendarReturnBtn');
    const today = page.locator('.calendar-period .today-btn:not(.return-btn)'), prev = page.locator('.calendar-period button[aria-label="上个月"]'), next = page.locator('.calendar-period button[aria-label="下个月"]');
    const stored = () => page.evaluate(() => localStorage.getItem('syncDoc') + localStorage.getItem('calendarTables'));
    const before = await stored();
    assert.equal(await title(), '2026年 10月'); assert.equal(await back.isHidden(), true, '一开始没有返回按钮');
    await today.click(); assert.equal(await back.isHidden(), true, '本来就在本月，按“今天”不出现返回');
    for (let i = 0; i < 7; i++) await prev.click();
    assert.equal(await title(), '2026年 3月'); assert.equal(await back.isHidden(), true, '只是翻月份，不出现返回');
    await today.click();
    assert.equal(await title(), '2026年 10月'); assert.equal(await back.isVisible(), true);
    assert.equal(await label(back), '3月'); assert.equal(await back.getAttribute('aria-label'), '回到刚才的 2026年3月'); assert.equal(await back.getAttribute('title'), '回到刚才的 2026年3月');
    assert.equal(await back.locator('svg.return-jump-icon').count(), 1, '返回箭头是内联图标');
    const todayBox = await box(today), backBox = await box(back);
    assert.ok(backBox.left >= todayBox.right && backBox.left - todayBox.right <= 12 && Math.abs(backBox.top - todayBox.top) <= 1, '紧挨在“今天”右边、同一行');
    await back.click();
    assert.equal(await title(), '2026年 3月'); assert.equal(await back.isHidden(), true, '回到那个月后按钮收起');
    assert.match(await page.locator('#daysContainer').textContent(), /三月的合成格子/);
    await today.click(); assert.equal(await title(), '2026年 10月'); assert.equal(await label(back), '3月', '再按“今天”又出现，可以反复来回');
    await next.click(); assert.equal(await title(), '2026年 11月'); assert.equal(await back.isVisible(), true, '手动翻到别的月份，仍然可以回去');
    for (let i = 0; i < 13; i++) await prev.click();
    assert.equal(await title(), '2025年 10月'); await today.click();
    assert.equal(await label(back), '2025年10月', '记住最近一次；不是今年的带年份');
    await back.click(); assert.equal(await title(), '2025年 10月');
    assert.equal(await stored(), before, '来回跳转不改任何数据');
    // 切到别的工作区再回来，记住的位置还在；窄窗口不溢出。
    await today.click(); await page.evaluate(() => { switchWorkspace('tasks'); switchWorkspace('calendar'); });
    assert.equal(await label(back), '2025年10月');
    await page.setViewportSize({ width: 600, height: 800 }); await settle(page);
    assert.equal(await back.isVisible(), true); assert.ok(await noOverflow(page), '600px 宽不出现横向滚动');
    assert.ok((await box(back)).right <= 600, '按钮在窗口内');
});

test('手机日历：页签行右端的胶囊——不在本月时是“今天”，回到本月后变成“返回刚才的月份”', async t => {
    const page = await open(t, { mobile: true });
    await page.locator('[data-pane=calendar]').click(); await settle(page);
    const title = () => page.locator('#monthTitle').textContent(), pill = page.locator('#calendarJumpBtn'), tabs = page.locator('#tableTabs');
    const stored = () => page.evaluate(() => localStorage.getItem('syncDoc') + localStorage.getItem('legacyData'));
    const before = await stored(), plainHeight = (await box(tabs)).height;
    assert.equal(await title(), '2026年10月'); assert.equal(await pill.isHidden(), true, '在本月、没按过“今天”：不出现');
    await page.locator('#prevMonthBtn').click(); await page.locator('#prevMonthBtn').click();
    assert.equal(await title(), '2026年8月'); assert.equal(await pill.isVisible(), true); assert.equal(await label(pill), '今天');
    assert.equal(await pill.getAttribute('aria-label'), '回到今天');
    // 胶囊在页签行里、贴右边、不把页签行撑高，点按区域至少 40px 高。
    const tabsBox = await box(tabs), pillBox = await box(pill);
    assert.ok(Math.abs(tabsBox.height - plainHeight) <= 1, '页签行高度不变');
    assert.ok(pillBox.top >= tabsBox.top && pillBox.bottom <= tabsBox.bottom && pillBox.right <= tabsBox.right + 1 && pillBox.right >= 390 - 24, '在页签行右端');
    assert.ok(await pill.evaluate(node => { const hit = getComputedStyle(node, '::after'); return node.getBoundingClientRect().height - parseFloat(hit.top) - parseFloat(hit.bottom) >= 39.5; }), '点按区域 ≥ 40px');
    // 页签很多、横向滚到最左和最右，胶囊都固定在右边看得见。
    assert.ok(await tabs.evaluate(node => node.scrollWidth > node.clientWidth), '合成数据的页签需要横向滚动');
    for (const position of [0, 9999]) { await tabs.evaluate((node, left) => { node.scrollLeft = left; }, position); await settle(page); const now = await box(pill); assert.ok(now.right <= 390 + 1 && now.right >= 390 - 24 && now.left > 200, '滚动位置 ' + position + ' 时仍在右端'); }
    assert.equal(await page.evaluate(() => { const pill = document.getElementById('calendarJumpBtn').getBoundingClientRect(), hit = document.elementFromPoint(pill.left + pill.width / 2, pill.top + pill.height / 2); return hit?.closest('#calendarJumpBtn') ? 'pill' : hit?.className; }), 'pill', '胶囊盖在滑到下面的页签之上');
    await pill.tap();
    assert.equal(await title(), '2026年10月'); assert.equal(await label(pill), '8月'); assert.equal(await pill.getAttribute('aria-label'), '回到刚才的 2026年8月');
    assert.equal(await pill.locator('svg.return-jump-icon').count(), 1);
    await pill.tap(); assert.equal(await title(), '2026年8月'); assert.equal(await label(pill), '今天', '回去以后又是“今天”，可以反复来回');
    // 点月份标题也是回到今天，同样记住刚才的月份。
    await page.locator('#nextMonthBtn').click(); assert.equal(await title(), '2026年9月');
    await page.locator('#monthTitle').click(); assert.equal(await title(), '2026年10月'); assert.equal(await label(pill), '9月');
    // 换页面（页签行重画）后还在；切到别的页再回来也在。
    await page.locator('#tableTabs .table-tab', { hasText: '第四页' }).click(); await settle(page);
    assert.equal(await label(pill), '9月'); assert.equal(await tabs.evaluate(node => node.lastElementChild.id), 'calendarJumpBtn');
    await page.locator('[data-pane=diary]').click(); await page.locator('[data-pane=calendar]').click(); await settle(page);
    assert.equal(await pill.isVisible(), true); await pill.tap(); assert.equal(await title(), '2026年9月');
    assert.equal(await stored(), before, '来回跳转不改任何数据'); assert.ok(await noOverflow(page));
});

test('手机日历：31 号翻月份不会跳过较短的月份', async t => {
    const page = await open(t, { mobile: true, now: '2026-10-31T04:00:00Z' });
    await page.locator('[data-pane=calendar]').click();
    const title = () => page.locator('#monthTitle').textContent(), seen = [await title()];
    for (let i = 0; i < 9; i++) { await page.locator('#prevMonthBtn').click(); seen.push(await title()); }
    assert.deepEqual(seen, ['2026年10月', '2026年9月', '2026年8月', '2026年7月', '2026年6月', '2026年5月', '2026年4月', '2026年3月', '2026年2月', '2026年1月']);
    for (let i = 0; i < 2; i++) await page.locator('#nextMonthBtn').click();
    assert.equal(await title(), '2026年3月', '1 月往后翻两次是 3 月，中间的 2 月没有被跳过');
});

for (const mobile of [false, true]) {
    const platform = mobile ? '手机' : '电脑';
    test(platform + '日记按日期浏览：按“今天”后可以返回刚才选的那一天', async t => {
        const page = await open(t, { mobile, workspace: 'journal' });
        if (mobile) { await page.locator('[data-pane=diary]').click(); await settle(page); }
        const nav = page.locator(mobile ? '#diaryDateNavigation' : '#diaryOverlay .diary-date-navigation'), steps = nav.locator('.diary-date-steps'), summary = nav.locator('.diary-date-fold > summary');
        const todayStep = steps.locator('.diary-date-today'), backStep = steps.locator('.diary-date-return');
        const pick = async key => { if (!await nav.locator('.diary-date-fold').evaluate(node => node.open)) await summary.click(); await nav.locator(`.diary-date-day[data-date="${key}"]`).click(); };
        const stored = () => page.evaluate(() => localStorage.getItem('syncDoc'));
        const before = await stored();
        // 九月要先翻到上个月。
        if (!await nav.locator('.diary-date-fold').evaluate(node => node.open)) await summary.click();
        await nav.locator('.diary-date-toolbar button[aria-label="上个月"]').click();
        await pick('2026-9-20');
        assert.match(await summary.textContent(), /2026 \/ 9 \/ 20 · 1 篇/);
        assert.equal(await label(todayStep), '今天');
        if (mobile) assert.equal(await backStep.count(), 0, '手机这一行不加按钮'); else assert.equal(await backStep.isHidden(), true);
        const rowTop = mobile ? (await box(steps)).top : 0;
        await todayStep.click();
        assert.match(await summary.textContent(), /2026 \/ 10 \/ 1 · 1 篇/);
        const back = mobile ? todayStep : backStep;
        assert.equal(await back.isVisible(), true); assert.equal(await back.locator('svg.return-jump-icon').count(), 1);
        assert.equal(await back.getAttribute('aria-label'), '回到刚才的 2026年9月20日'); assert.equal(await back.getAttribute('title'), '回到刚才的 2026年9月20日');
        if (mobile) {
            assert.equal(await label(todayStep), '', '“今天”这一格变成返回箭头');
            const summaryBox = await box(summary), stepsBox = await box(steps);
            assert.ok(Math.abs(stepsBox.top - rowTop) <= 1 && stepsBox.top < summaryBox.bottom && stepsBox.bottom > summaryBox.top, '仍和日期在同一行，没有被挤到下一行');
            assert.ok((await box(todayStep)).height >= 39.5, '点按高度');   // 量出来偶尔是 39.99999
        } else {
            assert.equal(await label(todayStep), '今天', '电脑端“今天”还在，返回是它右边单独的一格');
            assert.equal(await steps.locator('button').evaluateAll(nodes => nodes.filter(node => !node.hidden).every(node => node.scrollWidth <= node.clientWidth + 1)), true, '五个按钮的文字都没有被挤成省略号');
        }
        assert.ok(await noOverflow(page));
        await back.click();
        assert.match(await summary.textContent(), /2026 \/ 9 \/ 20 · 1 篇/);
        assert.equal(await label(todayStep), '今天'); if (!mobile) assert.equal(await backStep.isHidden(), true, '回到那一天后收起');
        assert.match(await page.locator('#diaryList .diary-card.is-date-target').first().textContent(), /九月二十日的合成日记/);
        // 再来一轮：今天 → 返回；然后退出日期定位，记住的日期一并清掉。
        await todayStep.click(); assert.equal(await back.getAttribute('aria-label'), '回到刚才的 2026年9月20日');
        await steps.locator('button[aria-label="退出日期定位"]').click();
        assert.equal(await steps.isHidden(), true);
        await pick('2026-10-1');
        assert.equal(await label(todayStep), '今天'); if (!mobile) assert.equal(await backStep.isHidden(), true, '退出后重新选日期，不再带着上次的返回');
        assert.equal(await stored(), before, '只是浏览，不改数据');
    });
}
