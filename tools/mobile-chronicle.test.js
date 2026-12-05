'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
let chromium;
try { ({ chromium } = require('./playwright-i18n.cjs')); }
catch (_) {
    const runtimeRequire = createRequire(path.join(path.dirname(process.execPath), '../node_modules/.runtime.cjs'));
    ({ chromium } = runtimeRequire('playwright'));
}
const root = path.resolve(__dirname, '..');
const source = name => fs.readFileSync(path.join(root, name), 'utf8');
const todo = (id, done = false) => ({ id, text: id, done, createdAt: 1 });
const seed = { customTags: ['测试'], tables: {
    current: { name: '当前表格', data: {}, todos: [todo('无日期')], todoData: {
        '2026-9-30': [todo('昨天截止')], '2026-10-1': [todo('今天截止')],
        '2026-10-7': [todo('第七天截止')], '2026-10-8': [todo('第八天截止')],
        '2026-9-29': [todo('已完成旧事项', true)]
    } },
    archived: { name: '已归档表格', archived: true, data: {}, todos: [],
        todoData: { '2026-10-1': [todo('归档事项不可显示')] } }
} };

test('Chronicle 手机端同级日记导航、可选日期分类及本机 Preferences 持久化', async t => {
    const launch = { headless: true, args: ['--disable-background-networking'] };
    if (process.env.CALENDAR_TEST_CHROME) launch.executablePath = process.env.CALENDAR_TEST_CHROME;
    else if (!fs.existsSync(chromium.executablePath())) launch.executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const browser = await chromium.launch(launch);
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 412, height: 950 },
        timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.clock.install({ time: new Date('2026-10-01T04:00:00Z') });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bootstrap = `
        if (!localStorage.getItem('prefs:legacyData')) {
            localStorage.setItem('prefs:legacyData', ${JSON.stringify(JSON.stringify(seed))});
            localStorage.setItem('prefs:currentTableId', 'current');
            localStorage.setItem('prefs:syncConfig', JSON.stringify({ enabled: true, username: 'synthetic', password: 'synthetic', folder: 'fixture' }));
        }
        window.Capacitor = { isNativePlatform: () => true, Plugins: { Preferences: {
            async get({ key }) { return { value: localStorage.getItem('prefs:' + key) }; },
            async set({ key, value }) { localStorage.setItem('prefs:' + key, value); }
        } } };
        window.MobileDiary = { init() {}, setDoc() {}, dateCounts() { return {}; } };
        window.CalendarWebDAV = { createFetchTransport() { return {}; }, create() { return {}; } };
        window.fixtureStarts = 0;
        window.CalendarSyncEngine = { create(options) {
            window.fixtureEngine = options;
            return { deviceFileName: 'synthetic.json', async start() { window.fixtureStarts++; },
                stop() {}, setMode() {}, async syncNow() {}, status() { return { state: 'idle' }; },
                notifyLocalChange() {} };
        } };
    `;
    const html = source('mobile/www/index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace('</body>', '<script src="/diary-native.js"></script><script src="/diary-context.js"></script><script src="/calendar-native.js"></script><script src="/calendar-metadata-ui.js"></script><script src="/model.js"></script><script src="/bootstrap.js"></script><script src="/policy.js"></script><script src="/menu.js"></script><script src="/task-editor.js"></script><script src="/books.js"></script><script src="/context-menu.js"></script><script src="/app.js"></script></body>');
    const resources = new Map([
        ['/', { body: html, contentType: 'text/html' }],
        ['/model.js', { body: source('shared/sync-model.js'), contentType: 'text/javascript' }],
        ...['task-editor','diary-native','diary-context','calendar-native','calendar-metadata-ui'].map(name => ['/' + name + '.js', { body: source('shared/' + name + '.js'), contentType: 'text/javascript' }]),
        ['/bootstrap.js', { body: bootstrap, contentType: 'text/javascript' }],
        ['/app.js', { body: source('mobile/www/js/app.js'), contentType: 'text/javascript' }],
        ['/books.js', { body: source('shared/calendar-books.js'), contentType: 'text/javascript' }],
        ['/context-menu.js', { body: source('shared/context-menu.js'), contentType: 'text/javascript' }],
        ['/menu.js', { body: source('mobile/www/js/settings-menu.js'), contentType: 'text/javascript' }],
        ['/policy.js', { body: source('shared/sync-policy.js'), contentType: 'text/javascript' }],
        ['/css/settings-menu.css', { body: source('mobile/www/css/settings-menu.css'), contentType: 'text/css' }],
        ['/css/mobile.css', { body: source('mobile/www/css/mobile.css'), contentType: 'text/css' }],
        ['/css/mobile-workspaces.css', { body: source('mobile/www/css/mobile-workspaces.css'), contentType: 'text/css' }],
        ['/css/refined.css', { body: source('mobile/www/css/refined.css'), contentType: 'text/css' }]
    ]);
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        const resource = url.origin === 'https://calendar.test' && resources.get(url.pathname);
        return resource ? route.fulfill(resource) : route.abort();
    });
    const pref = key => page.evaluate(k => localStorage.getItem('prefs:' + k), key);
    const todoTexts = () => page.locator('#todoList .todo-text').allTextContents();
    const feature = key => page.locator('#' + key + 'FeatureEnabled');
    const filter = key => page.locator('[data-filter="' + key + '"]');
    const openSettings = () => page.locator('#settingsBtn').click();
    const closeSettings = async () => { await page.locator('#settingsCloseBtn').click(); if (await page.locator('#todoFilters > summary').isVisible() && !await page.locator('#todoFilters').evaluate(el => el.open)) await page.locator('#todoFilters > summary').click(); };

    await page.goto('https://calendar.test/');
    await page.waitForFunction(() => Boolean(window.fixtureEngine));
    const originalData = await pref('legacyData');
    const originalConfig = await pref('syncConfig');
    assert.equal(await page.title(), '岁时');
    assert.match(await page.locator('.app-brand').textContent(), /岁时/);
    assert.equal(await page.locator('.nav-item').count(), 6);
    assert.deepEqual(await page.locator('.nav-item').evaluateAll(items => items.map(item => item.dataset.pane)), ['calendar', 'diary', 'todo', 'memos', 'usage', 'review']);
    await page.locator('[data-pane="usage"]').click();
    assert.equal(await page.locator('#paneUsage').isVisible(), true);
    await page.locator('[data-pane="diary"]').click();
    assert.equal(await page.locator('#paneDiary').isVisible(), true);
    assert.equal(await page.locator('#tableTabs').isVisible(), false, '全局日记不借用当前表格导航');
    assert.equal(await page.locator('[data-pane="diary"]').getAttribute('aria-current'), 'page');
    await page.locator('[data-pane="todo"]').click();
    assert.equal(await page.locator('#paneTodo').isVisible(), true);
    assert.equal((await todoTexts()).length, 5);
    assert.equal(await filter('upcoming').isVisible(), false);
    assert.equal(await filter('overdue').isVisible(), false);
    assert.equal(await page.locator('.todo-due-state').count(), 0);

    await openSettings();
    assert.equal(await feature('upcoming').isChecked(), false);
    assert.equal(await feature('overdue').isChecked(), false);
    await feature('upcoming').check();
    assert.equal(await pref('upcomingFeatureEnabled'), 'true');
    assert.equal(await pref('overdueFeatureEnabled'), null, '独立开关不影响另一个默认值');
    await closeSettings();
    assert.equal(await filter('upcoming').isVisible(), true);
    assert.equal(await filter('overdue').isVisible(), false);
    await filter('upcoming').click();
    assert.deepEqual(await todoTexts(), ['10/1今天截止即将到期', '10/7第七天截止即将到期']);
    assert.doesNotMatch((await todoTexts()).join(''), /归档|第八天|昨天|已完成/);

    await page.reload();
    await page.waitForFunction(() => Boolean(window.fixtureEngine));
    await page.locator('[data-pane="todo"]').click();
    assert.equal(await filter('upcoming').getAttribute('class').then(v => v.includes('active')), true);
    assert.equal((await todoTexts()).length, 2, '重启后保留已启用分类和筛选');
    await openSettings();
    assert.equal(await feature('upcoming').isChecked(), true);
    await feature('overdue').check();
    await closeSettings();
    if (!await page.locator('#todoFilters').evaluate(el => el.open)) await page.locator('#todoFilters > summary').click();
    await filter('overdue').click();
    assert.deepEqual(await todoTexts(), ['9/30昨天截止逾期']);
    await page.locator('.todo-tab[data-tab="done"]').click();
    assert.deepEqual(await todoTexts(), ['9/29已完成旧事项']);
    assert.equal(await pref('todoFilter'), 'all', '已完成页退出未完成日期分类');
    if (!await page.locator('#todoFilters').evaluate(el => el.open)) await page.locator('#todoFilters > summary').click();
    await filter('overdue').click();
    assert.deepEqual(await todoTexts(), ['9/30昨天截止逾期']);

    await openSettings();
    await feature('overdue').uncheck();
    assert.equal(await pref('todoFilter'), 'all', '关闭当前分类自动回到全部');
    assert.equal(await pref('upcomingFeatureEnabled'), 'true');
    await feature('upcoming').uncheck();
    await closeSettings();
    assert.equal((await todoTexts()).length, 5);
    assert.equal(await page.locator('.todo-due-state').count(), 0);
    assert.equal(await pref('legacyData'), originalData, '开关和筛选不改日历、日期或归档内容');
    assert.equal(await pref('syncConfig'), originalConfig, '开关不改同步配置');
    assert.equal(await page.evaluate(() => window.fixtureStarts), 1, '开关不重启同步引擎');

    await page.reload();
    await page.waitForFunction(() => Boolean(window.fixtureEngine));
    await page.locator('[data-pane="todo"]').click();
    assert.equal(await filter('upcoming').isVisible(), false);
    assert.equal(await filter('overdue').isVisible(), false);
    assert.equal(await page.locator('.todo-due-state').count(), 0);
    assert.equal(await pref('upcomingFeatureEnabled'), 'false');
    assert.equal(await pref('overdueFeatureEnabled'), 'false');

    for (const viewport of [{ width: 320, height: 740 }, { width: 412, height: 950 }, { width: 830, height: 740 }]) {
        await page.setViewportSize(viewport);
        await openSettings();
        assert.equal(await page.locator('#settingsSheet').evaluate(el => el.scrollWidth <= el.clientWidth), true);
        assert.equal(await page.locator('.app-bar').evaluate(el => el.scrollWidth <= el.clientWidth), true);
        await closeSettings();
        await page.locator('[data-pane="diary"]').click();
        assert.equal(await page.locator('#paneDiary').isVisible(), true);
        for (const button of await page.locator('.nav-item').all()) {
            assert.equal(await button.evaluate(el => el.getBoundingClientRect().height >= 44), true,
                `${viewport.width}px 导航 ${await button.textContent()} 高度 ${await button.evaluate(el => el.getBoundingClientRect().height)}`);
        }
    }
    assert.deepEqual(errors, []);
});
