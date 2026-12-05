'use strict';
// 流量与额度面板：隔离页面 + 实际共享脚本 + 合成 Native 桥；固定时钟，不访问网络。
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { chromium } = require('./playwright-i18n.cjs');
const root = path.resolve(__dirname, '..'), output = path.join(root, '.mac-build/sync-plan-20261109/ui'); fs.mkdirSync(output, { recursive: true });
const section = fs.readFileSync(path.join(root, 'index.html'), 'utf8').match(/<section id="syncTrafficPanel"[\s\S]*?<\/section>/)[0];
assert.equal(section, fs.readFileSync(path.join(root, 'mobile/www/index.html'), 'utf8').match(/<section id="syncTrafficPanel"[\s\S]*?<\/section>/)[0], '电脑与手机的流量面板结构一致');
const scripts = ['sync-plan.js', 'sync-traffic.js', 'sync-traffic-ui.js'], results = [];
const at = text => new Date(text + '+08:00').getTime();
(async () => {
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    const page = await context.newPage(); let unexpectedNetwork = 0;
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'http://localhost') { unexpectedNetwork++; return route.abort(); }
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/sync-traffic.css"><style>body{font-family:system-ui;margin:12px;font-size:16px}</style></head><body>${section}${scripts.map(name => `<script src="/${name}"></script>`).join('')}</body></html>` });
        const name = url.pathname.slice(1); if (![...scripts, 'sync-traffic.css'].includes(name)) { unexpectedNetwork++; return route.abort(); }
        return route.fulfill({ contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, 'shared', name), 'utf8') });
    });
    await page.clock.setFixedTime(new Date(at('2026-11-09T02:30:00')));
    await page.addInitScript(() => {
        const disk = new Map();
        function store() { return window.__nativeStore ||= window.CalendarSyncTraffic.createStore({ read: scope => disk.get(scope), write: (scope, raw) => disk.set(scope, raw) }); }
        window.__calls = [];
        window.Capacitor = { Plugins: { CalendarWidget: {
            async readTrafficReport(input) { window.__calls.push(['read', input.username]); const report = await store().readReport(input); if (window.__slowRead === input.username) return new Promise(resolve => window.__resolveRead = () => resolve({ report })); return { report }; },
            async calibrateTraffic(input) { window.__calls.push(['calibrate', input.username, Object.keys(input.account || {}).sort()]); if (window.__failCalibrate) throw Error('synthetic failure'); return { report: await store().calibrate(input) }; }
        } } };
    });
    await page.goto('http://localhost/');
    const identity = username => ({ baseUrl: 'https://synthetic.invalid/dav', username });
    const endpoint = username => ({ endpoint: 'https://synthetic.invalid/dav', username });
    const configure = username => page.evaluate(value => { window.ChronicleTrafficSettings.configure(value); }, username ? identity(username) : null);
    const render = () => page.evaluate(() => window.ChronicleTrafficSettings.render());
    const text = async selector => (await page.locator(selector).innerText()).replace(/ /g, ' ');
    const account = username => page.evaluate(async value => (await window.__nativeStore.readReport(value)).account, endpoint(username));
    async function check(name, action) { await action(); results.push({ name, passed: true }); }

    await check('未填账号时仍显示写死的免费版规则，不编造用量', async () => {
        await configure(null);
        assert.equal(await text('[data-traffic-plan]'), '免费版');
        assert.equal(await text('[data-traffic-quota]'), '每月上传 1 GB · 下载 3 GB · 每月 3 日 0:00 清零');
        assert.equal(await page.locator('[data-traffic-sources]').isVisible(), false);
        for (const gone of ['[data-traffic-cycle-used]', '[data-traffic-reset]', '[data-traffic-meter]']) assert.equal(await page.locator(gone).count(), 0, '本周期用量与倒计时只在同步总览显示');
        assert.equal(await page.locator('[data-traffic-save]').isDisabled(), true);
        assert.equal(await page.locator('[data-traffic-alert]').isVisible(), false);
    });

    await check('只统计本周期上传；上个周期的服务器提示与网页记录不再显示', async () => {
        await page.evaluate(async ({ id, times }) => {
            const store = window.__nativeStore || (await window.Capacitor.Plugins.CalendarWidget.readTrafficReport(id), window.__nativeStore);
            await store.record({ ...id, bytes: 5 * 1024 ** 2, source: 'usage', at: times.old });
            await store.record({ ...id, bytes: 3 * 1024 ** 2, source: 'usage', at: times.now });
            await store.record({ ...id, bytes: 1024 ** 2, source: 'memo', at: times.now });
            await store.observeQuota({ ...id, account: { remainingBytes: 121, requiredBytes: 62719, capturedAt: times.warned, observedAt: times.warned, source: 'server-403', serverTimeKnown: true } });
            await store.calibrate({ ...id, account: { displaySnapshot: { source: 'account-screenshot', observedAt: times.shot, observedDate: '2026-10-10', uploadUsed: '1.00 GB', uploadLimit: '1.00 GB', uploadRemaining: '3.20 KB', downloadUsed: '3.00 GB', downloadLimit: '3.00 GB', downloadRemaining: '2.72 MB', resetInDays: 23, estimatedResetDate: '2026-11-02' } } });
        }, { id: endpoint('synthetic-A'), times: { old: at('2026-10-20T10:00:00'), now: at('2026-11-05T10:00:00'), warned: at('2026-11-02T23:35:46'), shot: at('2026-10-10T16:52:04') } });
        await configure('synthetic-A'); await render();
        assert.equal(await page.locator('[data-traffic-alert]').isVisible(), false);
        assert.equal(await page.locator('[data-traffic-account]').isVisible(), false);
        const chips = await page.locator('.traffic-chip').allInnerTexts();
        assert.deepEqual(chips.map(value => value.replace(/ /g, ' ')), ['时间轴 3.0 MB', '备忘录 1.0 MB']);
        assert((await text('[data-traffic-total]')).startsWith('累计 9.0 MB · 3 次成功上传 · 自 '));
        const panel = await text('#syncTrafficPanel');
        for (const stale of ['121', '2026-10-10', '3.20 KB', '待更新', '待确认']) assert(!panel.includes(stale), stale);
    });

    await check('本周期内的流量不足提示与网页读数会显示，保存时只提交改动的读数', async () => {
        await page.evaluate(async ({ id, warned }) => { await window.__nativeStore.observeQuota({ ...id, account: { remainingBytes: Math.round(1.2 * 1024 ** 2), requiredBytes: 2 * 1024 ** 2, capturedAt: warned, observedAt: warned, source: 'server-403', serverTimeKnown: true } }); }, { id: endpoint('synthetic-A'), warned: at('2026-11-08T21:10:00') });
        await render();
        const alert = await text('[data-traffic-alert]');
        for (const part of ['11 月 8 日 21:10', '剩 1.2 MB', '12 月 3 日 0:00']) assert(alert.includes(part), alert);
        await page.locator('.traffic-record > summary').click();
        assert.equal(await page.locator('[data-traffic-upload-used-input]').inputValue(), '', '上个周期的网页记录不预填');
        await page.locator('[data-traffic-upload-used-input]').fill('860');
        await page.locator('[data-traffic-save]').click();
        await page.waitForFunction(() => document.querySelector('[data-traffic-calibration-status]').textContent === '已保存。');
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call => call[0] === 'calibrate').at(-1)[2]), ['uploadUsedBytes']);
        const saved = await account('synthetic-A');
        assert.equal(saved.uploadUsedBytes, 860 * 1024 ** 2); assert.equal(saved.downloadUsedBytes, null); assert.equal(saved.remainingBytes, Math.round(1.2 * 1024 ** 2));
        assert.equal(await text('[data-traffic-account]'), '坚果云网页（11 月 9 日记录）：已用上传 860.0 MB / 1 GB');
        await page.locator('[data-traffic-save]').click();
        await page.waitForFunction(() => document.querySelector('[data-traffic-calibration-status]').textContent === '记录已是最新。');
    });

    await check('清零后上个周期的读数自动失效：不显示、不预填，原记录仍保留', async () => {
        await page.locator('.traffic-record').evaluate(node => { node.open = false; });
        await page.clock.setFixedTime(new Date(at('2026-12-03T00:00:05')));
        await render();
        assert.equal(await page.locator('[data-traffic-account]').isVisible(), false);
        assert.equal(await page.locator('[data-traffic-alert]').isVisible(), false);
        assert.equal(await page.locator('[data-traffic-sources]').isVisible(), false, '新周期还没有上传');
        assert.equal(await page.locator('[data-traffic-upload-used-input]').inputValue(), '');
        assert.equal((await account('synthetic-A')).uploadUsedBytes, 860 * 1024 ** 2);
        await page.clock.setFixedTime(new Date(at('2026-11-09T02:30:00')));
        await render();
    });

    await check('切换账号会丢弃上一账号未保存的输入，只保存新账号的读数', async () => {
        await page.locator('.traffic-record > summary').click(); await page.locator('[data-traffic-download-used-input]').fill('777');
        await configure('synthetic-B'); await render();
        assert.equal(await page.locator('.traffic-record').evaluate(node => node.open), false);
        assert.equal(await page.locator('[data-traffic-download-used-input]').inputValue(), '');
        assert.equal(await page.locator('[data-traffic-upload-used-input]').inputValue(), '');
        await page.locator('.traffic-record > summary').click(); await page.locator('[data-traffic-download-used-input]').fill('10'); await page.locator('[data-traffic-save]').click();
        await page.waitForFunction(() => document.querySelector('[data-traffic-calibration-status]').textContent === '已保存。');
        assert.equal((await account('synthetic-B')).downloadUsedBytes, 10 * 1024 ** 2);
        assert.equal((await account('synthetic-A')).downloadUsedBytes, null);
    });

    await check('上一账号迟到的统计不会覆盖当前账号', async () => {
        await page.evaluate(() => window.__slowRead = 'synthetic-A'); await configure('synthetic-A'); await page.waitForFunction(() => !!window.__resolveRead);
        await configure('synthetic-B'); await render(); await page.evaluate(() => { window.__slowRead = null; window.__resolveRead(); });
        await page.waitForTimeout(30);
        assert((await text('[data-traffic-account]')).includes('已用下载 10.0 MB / 3 GB'));
        assert.equal(await page.locator('[data-traffic-sources]').isVisible(), false);
    });

    await check('保存失败时保留原读数并可重试', async () => {
        await page.locator('.traffic-record').evaluate(node => { node.open = true; });
        assert.equal(await page.locator('[data-traffic-download-used-input]').inputValue(), '10', '本周期读数预填');
        await page.locator('[data-traffic-download-used-input]').fill('99'); await page.evaluate(() => window.__failCalibrate = true); await page.locator('[data-traffic-save]').click();
        await page.waitForFunction(() => document.querySelector('[data-traffic-calibration-status]').textContent.includes('未保存'));
        assert((await text('[data-traffic-account]')).includes('10.0 MB')); assert.equal((await account('synthetic-B')).downloadUsedBytes, 10 * 1024 ** 2);
        await page.evaluate(() => window.__failCalibrate = false); await page.locator('[data-traffic-save]').click();
        await page.waitForFunction(() => document.querySelector('[data-traffic-calibration-status]').textContent === '已保存。');
        assert((await text('[data-traffic-account]')).includes('99.0 MB'));
    });

    await check('Native 与前台计数合并后仍按本周期显示', async () => {
        await page.evaluate(async id => { await window.__nativeStore.record({ ...id, bytes: 8, source: 'widget' }); await window.CalendarSyncTraffic.getAdapter().record({ ...id, bytes: 3, source: 'calendar' }); }, endpoint('synthetic-B'));
        await render();
        assert((await text('[data-traffic-total]')).startsWith('累计 11 B · 2 次成功上传'));
        assert.deepEqual((await page.locator('.traffic-chip').allInnerTexts()).map(value => value.replace(/ /g, ' ')), ['小组件 8 B', '日历/日记/待办 3 B']);
    });

    for (const [width, font] of [[320, 16], [320, 32], [390, 32], [840, 16], [1500, 16]]) await check(`宽 ${width}、字号 ${font} 时控件完整且无横向溢出`, async () => {
        await page.setViewportSize({ width, height: 1000 }); await page.evaluate(font => document.body.style.fontSize = font + 'px', font); await page.locator('.traffic-record').evaluate(node => node.open = true);
        const dimensions = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth })); assert(dimensions.width <= dimensions.viewport + 1, JSON.stringify(dimensions));
        for (const selector of ['[data-traffic-upload-used-input]', '[data-traffic-download-used-input]']) assert((await page.locator(selector).boundingBox()).width >= 140, selector);
        assert(await page.locator('[data-traffic-save]').isVisible()); assert(await page.locator('[data-traffic-refresh]').isVisible());
        if (width === 390 || width === 1500) await page.screenshot({ path: path.join(output, `${width}-${font}-synthetic.png`), fullPage: true });
    });
    assert.equal(unexpectedNetwork, 0); results.push({ name: '所有请求都被拦截，未访问外部网络', passed: true });
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ source: 'isolated HTML and actual shared traffic scripts; Native bridge is synthetic; fixed clock', results, unexpectedNetwork }, null, 2));
    console.log(`${results.length}/${results.length} UI scenarios passed (synthetic Native bridge, fixed clock, no network)`); await browser.close();
})().catch(error => { console.error(error.stack || error.message); process.exit(1); });
