'use strict';
// 在真实的 Electron 运行时里启动桌面版（合成数据、临时数据目录、不联网），验证左右拖动切换工作区（滚轮轻扫、按住鼠标拖动、日历上翻月），以及日历“这一天”的展示页和日历页搜索：
// 页面里的脚本接线（shared/pane-swipe.js、scripts/pane-swipe.js）、switchWorkspace 以及离开备忘录前的保存流程都是真的。
// 没有本机构建运行时（.mac-build/opacity-runtime）时跳过。
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const Model = require('../shared/sync-model');
const ROOT = path.resolve(__dirname, '..'), RUNTIME = path.join(ROOT, '.mac-build/opacity-runtime/Electron.app/Contents/MacOS/Electron');
// Playwright 的位置：环境变量 CHRONICLE_PLAYWRIGHT，否则找当前这个 Node 自带的 node_modules；都没有就跳过这组测试。
const PLAYWRIGHT = process.env.CHRONICLE_PLAYWRIGHT || path.join(path.dirname(process.execPath), '..', 'node_modules', 'playwright');
const available = process.platform === 'darwin' && fs.existsSync(RUNTIME) && fs.existsSync(PLAYWRIGHT);
const ORDER = ['calendar', 'journal', 'tasks', 'memos', 'usage', 'review'];
// 触控板扫一下：手指越来越快，松手后惯性越来越慢。每个数字是一次滚轮事件的横向位移。
const FLING = [4, 9, 16, 25, 34, 40, 44, 45, 43, 41, 38, 35, 32, 29, 26, 23, 20, 17, 14, 11, 8, 6, 4, 3, 2, 1, 1];

test('桌面版真实运行时：触控板两指轻扫、按住鼠标拖动按顶部页签的顺序切换工作区（含离开备忘录），日历上先翻月，竖向滚动不切换，数据不变；日历格子先看后改、日历页搜索在真实存储上走通', { skip: !available && '没有本机 Electron 运行时', timeout: 180000 }, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-swipe-runtime-'));
    const tables = { main: { name: '合成表', data: { '2026-11-1': { text: '合成格子', color: 'blue' } }, todos: [{ id: 'todo-1', text: '合成待办', done: false, createdAt: 1 }], todoData: {} } };
    const doc = Model.docFromLegacy(tables, ['生活']);
    for (let index = 0; index < 12; index++) Model.saveDiaryEntry(doc, { id: 'entry-' + index, date: '2026-10-' + (1 + index), title: '合成日记 ' + index, content: '合成正文 '.repeat(30) + index, tags: [], images: [] });
    fs.writeFileSync(path.join(directory, 'calendar_storage.json'), JSON.stringify({ syncDoc: JSON.stringify(JSON.parse(JSON.stringify(Model.normalizeDoc(doc)))), calendarTables: JSON.stringify(tables), customTags: '["生活"]', currentTableId: 'main', macSyncDeviceId: 'mac-synthetic' }));
    let app = null;
    t.after(async () => { try { await app?.close(); } catch (_) { /* 已退出 */ } fs.rmSync(directory, { recursive: true, force: true }); });

    const { _electron } = require(PLAYWRIGHT);
    const env = { ...process.env, CALENDAR_DATA_DIR: directory, CALENDAR_DISABLE_SYNC: '1', CALENDAR_TEST_MODE: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: RUNTIME, args: [ROOT], env, timeout: 60000 });
    const page = await app.firstWindow({ timeout: 60000 }), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => typeof appStorage !== 'undefined' && typeof tables === 'object' && Object.keys(tables).length > 0 && typeof switchWorkspace === 'function' && Boolean(window.ChronicleDesktopPaneSwipe) && Boolean(window.activeWorkspace), null, { timeout: 60000 });
    assert.deepEqual(await page.evaluate(() => [window.ChronicleDesktopPaneSwipe.order(), typeof window.ChroniclePaneSwipe.attach]), [ORDER, 'function'], '滑动的先后就是顶部页签的先后');
    await page.evaluate(() => switchWorkspace('calendar'));
    const content = () => page.evaluate(() => JSON.stringify([tables, loadDiaryDoc().diary.entries]));
    const before = await content();

    const cdp = await page.context().newCDPSession(page);
    // 当前工作区里一个可以起手的位置：不在输入框、时间条上，也不在能横向滚动的区域里。
    const spot = () => page.evaluate(() => {
        const shell = document.querySelector('.app-shell'), panel = shell.querySelector('[data-workspace-panel]:not([hidden])'), box = panel.getBoundingClientRect();
        const sideways = node => { for (let el = node; el && el !== shell; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true; return false; };
        for (const fy of [0.5, 0.3, 0.7, 0.15, 0.85]) for (const fx of [0.5, 0.25, 0.75, 0.1, 0.9]) {
            const x = Math.round(box.left + box.width * fx), y = Math.round(Math.min(innerHeight - 6, box.top + box.height * fy)), el = document.elementFromPoint(x, y);
            if (el && panel.contains(el) && !el.closest(ChroniclePaneSwipe.BLOCK) && !sideways(el)) return { x, y };
        }
        return null;
    });
    let clock = Date.now() / 1000;
    async function sweep(deltas) {
        const point = await spot(); assert.ok(point, '当前工作区里找得到可以起手的位置');
        clock += 1;
        for (const delta of deltas) { const [dx, dy = 0] = [].concat(delta); await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX: dx, deltaY: dy, timestamp: clock }); clock += 0.016; }
        // 监听是被动的：等页面把这一串滚轮事件处理完。
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 30))));
    }
    const settled = async name => {
        await page.waitForFunction(name => window.activeWorkspace === name, name, { timeout: 10000 });
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.app-shell [data-workspace-panel]:not([hidden])')].map(panel => panel.dataset.workspacePanel)), [name]);
        assert.equal(await page.locator('.primary-navigation [data-workspace="' + name + '"]').getAttribute('aria-selected'), 'true');
    };

    for (const name of ORDER.slice(1)) { await sweep(FLING); await settled(name); assert.equal(await page.evaluate(() => document.body.dataset.motionDirection), 'forward'); }
    await sweep(FLING); await settled('review');
    for (const name of ORDER.slice(0, -1).reverse()) { await sweep(FLING.map(value => -value)); await settled(name); assert.equal(await page.evaluate(() => document.body.dataset.motionDirection), 'back'); }
    // 已经回到日历（眼前是本月）。再往前扫是翻到上一个月；往后扫先翻回本月。
    const idle = () => page.waitForFunction(() => !window.ChronicleDesktopPaneSwipe.sliding() && !document.body.classList.contains('pane-swiping') && !document.querySelector('.app-shell [data-workspace-panel]:not([hidden])').style.transform && !document.getElementById('daysContainer').style.transform && !document.querySelector('.calendar-month-peer, .pane-swipe-peer'), null, { timeout: 10000 });
    const monthIndex = () => page.evaluate(() => currentDate.getFullYear() * 12 + currentDate.getMonth());
    await idle();
    const thisMonth = await monthIndex();
    assert.equal(thisMonth, await page.evaluate(() => { const now = new Date(); return now.getFullYear() * 12 + now.getMonth(); }), '刚打开时月历在本月');
    await sweep(FLING.map(value => -value)); await idle(); await settled('calendar');
    assert.equal(await monthIndex(), thisMonth - 1, '日历上往前扫：上一个月');
    await sweep(FLING); await idle(); await settled('calendar');
    assert.equal(await monthIndex(), thisMonth, '还没到本月时往后扫：下一个月');
    await sweep(FLING.map(value => [0, value])); await settled('calendar');
    await sweep(FLING.map(value => [value, value])); await settled('calendar');
    await idle();
    // 按住鼠标左右拖动（真实运行时里的鼠标事件）：本月往后拖换到日记，日记往前拖回日历，日历往前拖是上一个月。
    async function mouseDrag(dx) {
        const point = await spot(); assert.ok(point, '当前工作区里找得到可以起手的位置');
        const from = { x: dx < 0 ? Math.max(point.x, 420) : Math.min(point.x, 520), y: point.y };
        await page.mouse.move(from.x, from.y); await page.mouse.down();
        for (let i = 1; i <= 8; i++) { await page.mouse.move(from.x + dx * i / 8, from.y + (i % 2)); await page.waitForTimeout(16); }
        await page.mouse.up(); await idle();
    }
    await mouseDrag(-320); await settled('journal');
    await mouseDrag(320); await settled('calendar');
    assert.equal(await monthIndex(), thisMonth, '从日记拖回日历，月份不变');
    await mouseDrag(320); await settled('calendar');
    assert.equal(await monthIndex(), thisMonth - 1, '日历上按住鼠标往右拖：上一个月');
    await mouseDrag(-320); await settled('calendar');
    assert.equal(await monthIndex(), thisMonth, '再往左拖：回到本月');
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.calendar-reader.show')) || getComputedStyle(document.getElementById('editOverlay')).display !== 'none'), false, '拖动不会顺手点开格子');
    assert.equal(await content(), before, '滑动只是切换，不改内容');

    // 同一个真实运行时里再走一遍日历的“先看后改”和日历页搜索（数据存在临时目录的数据库里）。
    await page.evaluate(() => { currentDate = new Date(2026, 10, 1); renderCalendar(); });
    const cell = page.locator('#daysContainer [data-date="2026-11-1"]'), reader = page.locator('.calendar-reader.show');
    const editorOpen = () => page.evaluate(() => { const node = document.getElementById('editOverlay'); return getComputedStyle(node).display !== 'none' && !node.classList.contains('is-leaving'); });
    const editorGone = () => page.waitForFunction(() => { const node = document.getElementById('editOverlay'); return getComputedStyle(node).display === 'none' && !node.classList.contains('is-leaving'); }, null, { timeout: 10000 });
    await cell.locator('.day-number').click();
    await reader.waitFor({ state: 'visible' });
    assert.equal(await editorOpen(), false, '写了内容的格子先看展示页');
    assert.equal((await reader.locator('.diary-reader-text').innerText()).trim(), '合成格子');
    assert.equal(await reader.locator('.diary-reader-date').textContent(), '2026年11月1日 周日');
    assert.equal(await content(), before, '打开展示页不写数据');
    await reader.locator('.diary-reader-edit').click();
    assert.equal(await editorOpen(), true);
    await page.locator('#textInput').fill('合成格子\n真实运行时里改过');
    await page.locator('#editOverlay .modal-buttons .confirm').click();
    await editorGone();
    await page.waitForFunction(() => document.querySelector('.calendar-reader.show .diary-reader-text')?.innerText.replace(/\s+/g, ' ').trim() === '合成格子 真实运行时里改过', null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => tables.main.data['2026-11-1'].text), '合成格子\n真实运行时里改过');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.calendar-reader.show'));
    // 空格子直接编辑。
    await page.locator('#daysContainer [data-date="2026-11-2"] .day-number').click();
    assert.equal(await editorOpen(), true);
    assert.equal(await page.locator('.calendar-reader.show').count(), 0);
    await page.evaluate(() => closeEditor());
    await editorGone();
    // 搜索：结果占月历的位置；点结果先看展示页；翻到别的月份后再搜，展示页上有“跳到这一天”。
    await page.evaluate(() => nextMonth());
    await page.locator('#calendarSearchInput').fill('真实运行时');
    await page.locator('#calendarSearchResults .calendar-search-hit').waitFor();
    assert.equal(await page.locator('#daysContainer').isVisible(), false);
    await page.locator('#calendarSearchResults .calendar-search-hit').click();
    await reader.waitFor({ state: 'visible' });
    await reader.locator('.calendar-reader-jump').click();
    await page.waitForFunction(() => !document.querySelector('.calendar-reader.show') && document.querySelector('#daysContainer [data-date="2026-11-1"]')?.classList.contains('review-highlight'));
    assert.equal(await page.locator('#calendarSearchInput').inputValue(), '');
    assert.equal(await page.evaluate(() => currentDate.getMonth() + 1), 11);
    assert.deepEqual(errors, []);
});
