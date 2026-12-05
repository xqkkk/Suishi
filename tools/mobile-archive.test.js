const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

// 只在独立临时浏览器上下文中使用合成数据，所有请求由内存路由提供。
// 可用 NODE_PATH 指向已安装的 Playwright；不使用个人浏览器配置或日历数据。
let chromium;
try {
    ({ chromium } = require('./playwright-i18n.cjs'));
} catch (error) {
    const runtimeRequire = createRequire(path.join(path.dirname(process.execPath), '../node_modules/.runtime.cjs'));
    ({ chromium } = runtimeRequire('playwright'));
}

const root = path.resolve(__dirname, '..');
const source = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const hostileName = '<img src=x onerror="window.unexpectedMarkup=true">';
const table = (name, archived = false) => ({
    name, archived,
    data: { '2026-10-1': { text: name + ' 日历内容', color: 'green' } },
    todoData: { '2026-10-1': [{ id: 'todo-day-' + name, text: '按日待办', done: false }] },
    todos: [{ id: 'todo-' + name, text: '长期待办', done: false }]
});
const seed = {
    tables: {
        calendar: table('Calendar'),
        target: table('Todo Calendar'),
        archived: table(hostileName, true)
    },
    customTags: ['测试标签']
};

test('手机端归档、恢复、远端归档及重启均保留数据并隐藏已归档表格', async (t) => {
    const launch = { headless: true, args: ['--disable-background-networking'] };
    if (process.env.CALENDAR_TEST_CHROME) launch.executablePath = process.env.CALENDAR_TEST_CHROME;
    else if (!fs.existsSync(chromium.executablePath()) && fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) {
        launch.executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    }
    const browser = await chromium.launch(launch);
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 412, height: 950 }, serviceWorkers: 'block' });
    const errors = [];
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const bootstrap = `
        if (!localStorage.getItem('legacyData')) {
            localStorage.setItem('legacyData', ${JSON.stringify(JSON.stringify(seed))});
            localStorage.setItem('currentTableId', 'target');
        }
        localStorage.setItem('syncConfig', JSON.stringify({ enabled: true, username: 'synthetic', password: 'synthetic' }));
        window.MobileDiary = { init() {}, setDoc() {}, dateCounts() { return {}; } };
        window.CalendarWebDAV = { createFetchTransport() { return {}; }, create() { return {}; } };
        window.testNotifications = [];
        window.CalendarSyncEngine = { create(options) {
            window.testEngineOptions = options;
            return {
                deviceFileName: 'synthetic.json', async start() {}, stop() {}, setMode() {}, async syncNow() {},
                status() { return { state: 'idle' }; },
                notifyLocalChange() { window.testNotifications.push(options.readLegacy()); }
            };
        } };
    `;
    const html = source('mobile/www/index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace('</body>', '<script src="/native.js"></script><script src="/context.js"></script><script src="/calendar-native.js"></script><script src="/model.js"></script><script src="/metadata-ui.js"></script><script src="/bootstrap.js"></script><script src="/policy.js"></script><script src="/task-editor.js"></script><script src="/menu.js"></script><script src="/books.js"></script><script src="/context-menu.js"></script><script src="/app.js"></script></body>');
    const resources = new Map([
        ['/', { body: html, contentType: 'text/html' }],
        // 待办行自 2.25.0 起用共享待办编辑器渲染说明预览，最小页面也必须加载它。
        ['/task-editor.js', { body: source('shared/task-editor.js'), contentType: 'text/javascript' }],
        ['/native.js', { body: source('shared/diary-native.js'), contentType: 'text/javascript' }],
        ['/context.js', { body: source('shared/diary-context.js'), contentType: 'text/javascript' }],
        ['/calendar-native.js', { body: source('shared/calendar-native.js'), contentType: 'text/javascript' }],
        ['/metadata-ui.js', { body: source('shared/calendar-metadata-ui.js'), contentType: 'text/javascript' }],
        ['/model.js', { body: source('shared/sync-model.js'), contentType: 'text/javascript' }],
        ['/bootstrap.js', { body: bootstrap, contentType: 'text/javascript' }],
        ['/app.js', { body: source('mobile/www/js/app.js'), contentType: 'text/javascript' }],
        ['/books.js', { body: source('shared/calendar-books.js'), contentType: 'text/javascript' }],
        ['/context-menu.js', { body: source('shared/context-menu.js'), contentType: 'text/javascript' }],
        ['/menu.js', { body: source('mobile/www/js/settings-menu.js'), contentType: 'text/javascript' }],
        ['/policy.js', { body: source('shared/sync-policy.js'), contentType: 'text/javascript' }],
        ['/css/settings-menu.css', { body: source('mobile/www/css/settings-menu.css'), contentType: 'text/css' }],
        ['/css/mobile.css', { body: source('mobile/www/css/mobile.css'), contentType: 'text/css' }],
        ['/css/refined.css', { body: source('mobile/www/css/refined.css'), contentType: 'text/css' }]
    ]);
    await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        const resource = url.origin === 'https://calendar.test' && resources.get(url.pathname);
        return resource ? route.fulfill(resource) : route.abort();
    });
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('legacyData')));
    const current = () => page.evaluate(() => localStorage.getItem('currentTableId'));
    // 日历上方只显示当前表格的页面（不含“＋”“⋯”）；表格列表在 设置 → 通用 → 表格。
    const tabs = () => page.locator('#tableTabs button.table-tab:not(.table-tab-tool)').allTextContents();
    const books = () => page.locator('#bookSettingsList .book-row').evaluateAll(rows => rows.map(row => row.dataset.bookId));
    const remote = (data) => page.evaluate((legacy) => window.testEngineOptions.writeLegacy(legacy), data);

    await page.goto('https://calendar.test/');
    await page.waitForFunction(() => Boolean(window.testEngineOptions));
    assert.deepEqual(await tabs(), ['Todo Calendar']);
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-section=general]').click();
    assert.deepEqual(await books(), ['calendar', 'target']);
    assert.equal(await page.locator('#archivedTablesList img').count(), 0, '表名必须按文本渲染');
    assert.equal(await page.locator('#archivedTablesList span').textContent(), hostileName);
    await page.getByRole('button', { name: '归档表格 Todo Calendar', exact: true }).click();
    assert.deepEqual(await tabs(), ['Calendar']);
    assert.deepEqual(await books(), ['calendar']);
    assert.equal(await current(), 'calendar');
    const afterArchive = await stored();
    assert.deepEqual(afterArchive.tables.target, { ...seed.tables.target, archived: true });
    assert.equal(Object.keys(afterArchive.tables).length, 3, '归档不可删除表格');
    assert.equal(await page.getByRole('button', { name: '归档表格 Calendar', exact: true }).isDisabled(), true, '禁止归档最后一张显示表格');
    assert.equal(await page.getByRole('button', { name: '删除表格 Calendar', exact: true }).isDisabled(), true, '禁止删除最后一张显示表格');
    assert.equal(await page.evaluate(() => window.testNotifications.at(-1).tables.target.archived), true, '完整归档数据交给同步引擎');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('widgetData')).tableName), 'Calendar');

    await page.getByRole('button', { name: '恢复表格 Todo Calendar', exact: true }).click();
    assert.deepEqual(await tabs(), ['Todo Calendar'], '恢复后切到该表格');
    assert.deepEqual(await books(), ['calendar', 'target']);
    assert.deepEqual((await stored()).tables.target, seed.tables.target, '恢复后日历、两类待办均不变');
    assert.equal(await page.evaluate(() => window.testNotifications.at(-1).tables.target.archived), false);
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#daysGrid .day:not(.empty)').first().click();
    assert.equal(await page.locator('#editorMask').isVisible(), true);
    await page.locator('#editorText').fill('远端归档时保留的草稿');
    const remoteArchive = await stored();
    remoteArchive.tables.target.archived = true;
    await remote(remoteArchive);
    assert.equal(await current(), 'calendar');
    assert.equal(await page.locator('#editorMask').isVisible(), true, '远端归档原表后保留可复制的文字草稿');
    assert.equal(await page.locator('#editorText').inputValue(), '远端归档时保留的草稿');
    assert.equal(await page.locator('#editorSaveBtn').isDisabled(), true, '禁止把草稿保存到替代表');
    await page.evaluate(() => document.getElementById('editorSaveBtn').onclick());
    assert.deepEqual((await stored()).tables.calendar, remoteArchive.tables.calendar, '程序调用也不能把草稿误写替代表');
    await page.locator('#editorCancelBtn').click();
    assert.deepEqual(await tabs(), ['Calendar']);

    await page.evaluate(() => localStorage.setItem('currentTableId', 'target'));
    await page.reload();
    await page.waitForFunction(() => Boolean(window.testEngineOptions));
    assert.equal(await current(), 'calendar', '启动时选中的已归档表应切换到可见表');

    const allArchived = await stored();
    Object.values(allArchived.tables).forEach((item) => { item.archived = true; });
    await remote(allArchived);
    assert.deepEqual(await tabs(), []);
    assert.equal(await current(), '');
    assert.equal(Object.keys((await stored()).tables).length, 3, '全部归档时不可擅自新建或恢复表格');
    assert.match(await page.locator('#daysGrid').textContent(), /从设置中恢复/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('widgetData')).tableName), '');
    await page.locator('#settingsBtn').click();await page.locator('[data-settings-section=general]').click();
    await page.getByRole('button', { name: '恢复表格 Todo Calendar', exact: true }).click();
    assert.equal(await current(), 'target');
    assert.deepEqual(await tabs(), ['Todo Calendar']);
    assert.deepEqual((await stored()).tables.target, seed.tables.target);

    for (const viewport of [{ width: 412, height: 950 }, { width: 830, height: 740 }]) {
        await page.setViewportSize(viewport);
        assert.equal(await page.locator('#settingsSheet').evaluate((element) => element.scrollWidth <= element.clientWidth), true, '设置面板在折叠及展开屏幕不能横向溢出');
        assert.equal(await page.getByRole('button', { name: '归档表格 Todo Calendar', exact: true }).evaluate((element) => element.getBoundingClientRect().height >= 44), true, '表格操作按钮便于点按');
    }
    assert.equal(await page.evaluate(() => Boolean(window.unexpectedMarkup)), false);
    assert.deepEqual(errors, []);
});
