// 隔离浏览器集成测试：只从白名单读取程序源码；网络限于本地测试站点。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model');
const Native = require('../shared/diary-native');
const root = path.resolve(__dirname, '..');
let server, browser, origin;

before(async () => {
    server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        const allowed = pathname === '/index.html' || /^\/(styles|scripts|shared|vendor)\/[a-zA-Z0-9._-]+\.(css|js)$/.test(pathname);
        if (!allowed) { response.writeHead(404); response.end(); return; }
        try {
            const data = fs.readFileSync(path.join(root, pathname));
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

function seed() {
    const task = (id, done) => ({ id, text: id, done, urgent: false, important: false, createdAt: 1 });
    const tables = {
        visible: { name: '可见表', data: Object.fromEntries([
            ['2026-10-1', '今天记录'], ['2026-9-25', '七天边界'], ['2026-9-24', '七天以外'],
            ['2026-9-2', '三十天边界'], ['2026-9-1', '三十天以外'], ['2026-10-2', '未来记录'], ['2026-2-30', '非法日期']
        ].map(([date, text]) => [date, { text, color: '', tags: [] }])),
        todos: [task('已完成普通', true), task('未完成普通', false)],
        todoData: { '2026-12-1': [task('未来已完成', true), task('未来未完成', false)] } },
        archived: { name: '归档秘密仅为合成数据', archived: true,
            data: { '2026-10-1': { text: '归档记录', color: 'blue', tags: [] } },
            todos: [task('归档已完成', true), task('归档未完成', false)], todoData: {} }
    };
    const doc = Model.docFromLegacy(tables, []);
    const records = [
        ['one', '2026-10-1', '今天第一篇'], ['two', '2026-10-01', '今天第二篇'],
        ['edge7', '2026-9-25', '日记七天边界'], ['edge30', '2026-9-2', '日记三十天边界'],
        ['before30', '2026-9-1', '日记三十天以外'], ['future', '2026-10-2', '未来日记'],
        ['pastyear', '2025-10-1', '那年今日']
    ];
    records.forEach(([id, date, title]) => {
        Model.saveDiaryEntry(doc, { id, date, title, content: id === 'one' ? '可搜索的正文 alpha' : '合成正文',
            category: '', tags: ['测试'], images: [], mood: id === 'one' ? '晴' : '', createdAt: 1000,
            // Current persisted journals already have native metadata. Keep this
            // navigation/save test independent of legacy schema migration.
            details: Native.createDetails({ now: Date.parse(date.split('-').map((part,i)=>i?part.padStart(2,'0'):part).join('-')+'T12:00:00+08:00'), timeZone:'Asia/Shanghai' }) });
    });
    return { calendarTables: JSON.stringify(tables), currentTableId: 'visible', customTags: '[]',
        syncDoc: JSON.stringify(doc), globalFontSize: '13', cellAspectRatio: '2.25', activeWorkspace: 'calendar' };
}

async function fixture(t) {
    const context = await browser.newContext({ viewport: { width: 1250, height: 1050 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date('2026-10-01T04:00:00Z') });
    await page.addInitScript(values => { Object.entries(values).forEach(([key, value]) => localStorage.setItem(key, value)); }, seed());
    await page.goto(origin + '/index.html');
    await page.waitForFunction(() => window.activeWorkspace === 'calendar');
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    return page;
}

async function contentState(page) {
    return page.evaluate(() => ({ tables: localStorage.getItem('calendarTables'), diary: localStorage.getItem('syncDoc') }));
}
// 弹层已关闭：状态立即生效（内联 display 已经是 none）；没开“减少动态效果”时画面还带着 is-leaving 多留一小会儿播退场动画，
// 播完后画面上也确实不再显示、不留退场标记。
async function assertOverlayClosed(page, selector, message) {
    assert.equal(await page.locator(selector).evaluate(node => getComputedStyle(node).display === 'none' || (node.style.display === 'none' && node.classList.contains('is-leaving'))), true, message);
    await page.locator(selector).waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await page.locator(selector).evaluate(node => node.classList.contains('is-leaving') || node.hasAttribute('data-leaving-display')), false, '退场结束后不留退场标记');
}

test('六个同级工作区与键盘导航保持真实内容不变，归档不泄漏到待办或回顾', async t => {
    const page = await fixture(t);
    const before = await contentState(page);
    for (const workspace of ['journal', 'memos', 'tasks', 'usage', 'review', 'calendar']) {
        await page.locator(`.primary-navigation [data-workspace="${workspace}"]`).click();
        assert.equal(await page.locator('[data-workspace-panel]:visible').count(), 1);
        assert.equal(await page.locator('[data-workspace-panel]:visible').getAttribute('data-workspace-panel'), workspace);
        assert.equal(await page.locator('#todoPanel').count(), 0);
        if (workspace === 'tasks' || workspace === 'review') assert.equal((await page.locator('[data-workspace-panel]:visible').textContent()).includes('归档记录'), false);
    }
    await page.locator('#workspaceCalendarTab').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => window.activeWorkspace), 'journal');
    assert.equal(await page.locator('#workspaceJournalTab').getAttribute('aria-selected'), 'true');
    assert.deepEqual(await contentState(page), before);
});

test('日历日期入口匹配补零及非补零日期；搜索与清除日期过滤可组合', async t => {
    const page = await fixture(t);
    const before = await contentState(page);
    await page.evaluate(() => openDiaryForDate('2026-10-1'));
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), false);
    assert.equal(await page.locator('#diaryList .diary-card').count(), 2);
    assert.equal(await page.evaluate(() => getDiaryDateCounts()['2026-10-1']), 2);
    await page.locator('#diarySearch').fill('alpha');
    await page.waitForFunction(() => document.querySelectorAll('#diaryList .diary-card').length === 1);
    await page.locator('#diaryDateFilterClear').click();
    assert.equal(await page.locator('#diaryList .diary-card').count(), 1);
    await page.locator('#diarySearch').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#diaryList .diary-card').length === 7);
    assert.equal(await page.locator('#diaryDateFilterLabel').isVisible(), false);
    assert.deepEqual(await contentState(page), before);
});

test('日记取消和缺失日期不会写数据，保存只改当前日记并保留隐藏元数据', async t => {
    const page = await fixture(t);
    const before = await contentState(page);
    await page.evaluate(() => { switchWorkspace('journal'); openDiaryEditor('two'); saveCurrentDiary(); });
    assert.deepEqual(await contentState(page), before);
    await page.evaluate(() => { switchWorkspace('journal'); openDiaryEditor('one'); });
    await page.locator('#diaryTitle').fill('取消的更改');
    await page.keyboard.press('Escape');
    assert.deepEqual(await contentState(page), before);
    await page.evaluate(() => openDiaryEditor('one'));
    await page.locator('#diaryTitle').fill('标题修改');
    await page.locator('#diaryDate').fill('');
    await page.evaluate(() => saveCurrentDiary());
    assert.deepEqual(await contentState(page), before);
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    await page.locator('#diaryDate').fill('2026-10-01');
    await page.evaluate(() => saveCurrentDiary());
    const after = await contentState(page);
    const doc = JSON.parse(after.diary), original = JSON.parse(before.diary);
    assert.equal(doc.diary.entries.one.title, '标题修改');
    assert.equal(doc.diary.entries.one.mood, '晴');
    assert.equal(doc.diary.entries.one.createdAt, original.diary.entries.one.createdAt);
    assert.deepEqual(doc.diary.entries.two, original.diary.entries.two);
    assert.equal(after.tables, before.tables);
    await assertOverlayClosed(page, '#diaryEditorOverlay', '保存后编辑窗关闭');
});

test('回顾正确区分所选期间记录与全量当前完成数，排除未来及归档记录', async t => {
    const page = await fixture(t);
    const before = await contentState(page);
    await page.locator('#workspaceReviewTab').click();
    const values = () => page.locator('.review-card-value').allTextContents();
    assert.deepEqual(await values(), ['4', '4', '2', '2']);
    assert.match(await page.locator('.review-card').nth(2).getAttribute('title'), /当前未归档日历/);
    assert.equal(await page.locator('.review-card-note').nth(2).textContent(), '所有日历');
    assert.equal((await page.locator('.review-timeline').textContent()).includes('未来'), false);
    assert.equal((await page.locator('.review-timeline').textContent()).includes('归档'), false);
    assert.equal((await page.locator('.review-timeline').textContent()).includes('非法日期'), false);
    await page.locator('#reviewRange .review-range-option[data-range="7"]').click();
    assert.deepEqual(await values(), ['2', '3', '2', '2']);
    await page.locator('#reviewRange .review-range-option[data-range="90"]').click();
    assert.deepEqual(await values(), ['5', '5', '2', '2']);
    await page.locator('#reviewRange .review-range-option[data-range="all"]').click();
    assert.deepEqual(await values(), ['6', '6', '2', '2']);
    assert.deepEqual(await contentState(page), before);
});

test('同步更新刷新当前日记/回顾，却不覆盖尚未保存的日记输入', async t => {
    const page = await fixture(t);
    await page.evaluate(() => { switchWorkspace('journal'); openDiaryEditor('one'); });
    await page.locator('#diaryContent').fill('我的未保存草稿');
    await page.evaluate(() => {
        const remote = CalendarSyncModel.normalizeDoc(JSON.parse(JSON.stringify(loadDiaryDoc())));
        CalendarSyncModel.saveDiaryEntry(remote, { id: 'remote', date: '2026-10-1', title: '同步新记录', content: '来自另一个合成设备', tags: [], images: [] });
        setDiaryDoc(remote);
    });
    assert.equal(await page.locator('#diaryContent').inputValue(), '我的未保存草稿');
    assert.equal(await page.locator('#diaryList .diary-card').count(), 8);
    // Esc inside the textarea intentionally arms Tab-to-next-control, not close.
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    await page.locator('#diaryEditorOverlay').getByRole('button', { name: '取消', exact: true }).click();
    await page.locator('#workspaceReviewTab').click();
    assert.equal((await page.locator('.review-card-value').allTextContents())[1], '5');
    await page.evaluate(() => {
        const remote = CalendarSyncModel.normalizeDoc(JSON.parse(JSON.stringify(loadDiaryDoc())));
        CalendarSyncModel.saveDiaryEntry(remote, { id: 'remote2', date: '2026-9-30', title: '同步第二条记录', content: '合成内容', tags: [], images: [] });
        setDiaryDoc(remote);
    });
    await page.waitForFunction(() => document.querySelectorAll('.review-card-value')[1].textContent === '6');
    await page.evaluate(() => { tables.visible.archived = true; renderTodoPanel(); });
    await page.waitForFunction(() => document.querySelectorAll('.review-card-value')[2].textContent === '0');
    assert.equal((await page.locator('.review-timeline').textContent()).includes('今天记录'), false);
});

test('归档或删除到达后的旧入口不会重新打开数据或意外创建新日记', async t => {
    const page = await fixture(t);
    const before = await contentState(page);
    await page.locator('#workspaceReviewTab').click();
    await page.evaluate(() => {
        const oldRow = Array.from(document.querySelectorAll('.review-entry')).find(el => el.textContent.includes('今天记录'));
        tables.visible.archived = true;
        oldRow.click();
    });
    assert.equal(await page.evaluate(() => activeWorkspace), 'review');
    assert.equal((await page.locator('.review-timeline').textContent()).includes('今天记录'), false);
    await page.evaluate(() => {
        const remote = CalendarSyncModel.normalizeDoc(JSON.parse(JSON.stringify(loadDiaryDoc())));
        CalendarSyncModel.deleteDiaryEntry(remote, 'one');
        setDiaryDoc(remote);
        openDiaryEditor('one');
    });
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), false);
    assert.deepEqual(await contentState(page), before);
});

test('日历格编辑框的“当天待办”可直接添加，格子里同时显示，并通过兼容钩子刷新独立待办', async t => {
    const page = await fixture(t);
    // 不再有“待办页 / 返回日历页”切换；当天待办在每一页的编辑框里。
    assert.equal(await page.locator('#todoPanel, #todoList, #todoInput, #pageToggleBtn').count(), 0);
    await page.evaluate(() => { currentDate = new Date(2026, 9, 1); renderCalendar(); openEditor(2026, 9, 3); });
    await page.locator('#calendarDayTodoInput').fill('日格新事项');
    await page.locator('#calendarDayTodoInput').press('Enter');
    assert.match(await page.locator('#calendarDayTodoList').textContent(), /日格新事项/);
    assert.match(await page.locator('#daysContainer [data-date="2026-10-3"]').textContent(), /日格新事项/, '格子同时显示文字和当天待办');
    await page.evaluate(() => closeEditor());
    await page.locator('#workspaceTasksTab').click();
    const added = page.locator('.task-workspace-row').filter({ hasText: '日格新事项' });
    assert.equal(await added.count(), 1);
    assert.equal(await added.getAttribute('data-date-key'), '2026-10-3');
    // 完成后该行会立即离开“未完成”列表，用点击后的模型状态确认动作。
    await added.locator('.task-check').click();
    assert.equal(await page.evaluate(() => tables.visible.todoData['2026-10-3'][0].done), true);

    await page.evaluate(() => {
        tables.visible.todos.push({ id: 'remote-compat', text: '兼容刷新新增', done: false, urgent: false, important: false, createdAt: 1 });
        renderTodoPanel();
    });
    await page.waitForFunction(() => document.getElementById('tasksWorkspace').textContent.includes('兼容刷新新增'));
    await page.evaluate(() => { toggleTodoPanel(); loadTodoPanelState(); addPlainTodo(); fitWindowToContent(); });
    assert.equal(await page.locator('#todoPanel').count(), 0);
});

test('单表格多页：右上新建页并改名、右键移动；菜单里新建/改名/归档表格；Daily Routine 整理成主表格两页', async t => {
    const page = await fixture(t);
    const tabs = () => page.locator('#tableTabs .table-tab > span:first-child').allTextContents();
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('calendarTables')));
    assert.deepEqual(await tabs(), ['可见表'], '右上只显示当前表格的页面');
    assert.equal(await page.locator('#pageToggleBtn').count(), 0);
    await page.locator('.add-table-btn').click();
    await page.locator('#tableTabs .table-name-input').fill('第二页');
    await page.locator('#tableTabs .table-name-input').press('Enter');
    assert.deepEqual(await tabs(), ['可见表', '第二页']);
    let saved = await stored();
    const second = Object.keys(saved).find(id => saved[id].name === '第二页');
    assert.deepEqual(saved[second].book, { id: 'visible', name: '可见表' });
    assert.deepEqual(saved.visible.book, { id: 'visible', name: '可见表' });
    assert.deepEqual(saved.visible.todos.map(item => item.id), ['已完成普通', '未完成普通'], '加页不动原页内容');
    await page.locator('#tableTabs .table-tab').nth(1).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '向左移' }).click();
    assert.deepEqual(await tabs(), ['第二页', '可见表']);

    await page.locator('#menuToggleBtn').click();
    await page.evaluate(() => selectMenuTab('tools'));
    const rows = () => page.locator('#bookSettingsList .book-row').evaluateAll(list => list.map(row => row.querySelector('strong').textContent + '|' + row.querySelector('small').textContent));
    assert.deepEqual(await rows(), ['可见表|2 页 · 当前']);
    await page.getByRole('button', { name: '重命名表格 可见表', exact: true }).click();
    await page.locator('#bookRenameInput').fill('主要');
    await page.locator('#bookRenameInput').press('Enter');
    assert.deepEqual(await rows(), ['主要|2 页 · 当前']);
    assert.deepEqual(await tabs(), ['第二页', '可见表'], '改表格名不改页面名');
    await page.locator('.book-new-btn').click();
    await page.locator('#bookRenameInput').fill('旅行');
    await page.locator('#bookRenameInput').press('Enter');
    assert.deepEqual(await tabs(), ['旅行']);
    assert.deepEqual(await rows(), ['主要|2 页', '旅行|1 页 · 当前']);
    await page.getByRole('button', { name: '归档表格 旅行', exact: true }).click();
    assert.deepEqual(await tabs(), ['第二页', '可见表']);
    assert.match(await page.locator('#archivedTablesList').textContent(), /旅行/);

    const result = await page.evaluate(() => {
        tables.routine = { name: 'Daily Routine', data: { '2026-10-3': { text: '早起', color: '', tags: [] } },
            todoData: { '2026-10-5': [{ id: 'm1', text: '迁移的待办', done: false, urgent: false, important: false, createdAt: 1 }] },
            todos: [{ id: 'm2', text: '迁移的普通待办', done: false, urgent: false, important: false, createdAt: 1 }] };
        saveTables(); switchTable('routine'); localStorage.setItem('calendarPage', 'todo');
        return [migrateCalendarPages(), currentTableId, migrateCalendarPages()];
    });
    assert.deepEqual(result, [true, 'routine-todo', false]);
    assert.deepEqual(await tabs(), ['Daily Routine', '待办']);
    saved = await stored();
    assert.deepEqual([saved.routine.book.name, saved['routine-todo'].book.name], ['主表格', '主表格']);
    assert.deepEqual(saved.routine.data, { '2026-10-3': { text: '早起', color: '', tags: [] } });
    assert.deepEqual([saved.routine.todos, saved.routine.todoData], [[], {}]);
    assert.deepEqual(saved['routine-todo'].todoData['2026-10-5'].map(item => item.id), ['m1']);
    assert.deepEqual(saved['routine-todo'].todos.map(item => item.id), ['m2']);
    assert.equal(await page.evaluate(() => localStorage.getItem('calendarPage')), null);
});

test('时间轴不再单设设置入口，统一菜单记录页可打开重开且外部点击可关闭', async t => {
    // Exercise the real workspace and shared menu without a page-level shortcut.
    const page = await fixture(t);
    const before = await contentState(page);
    await page.locator('#workspaceUsageTab').click();
    assert.equal(await page.locator('#usageWorkspace').getByRole('button', { name: '记录设置', exact: true }).count(), 0);
    assert.equal(await page.locator('#usageWorkspace .ut-status button').count(), 0);
    assert.equal(await page.evaluate(() => ChronicleJournalSettings.isLocked()), false);
    await page.locator('#menuToggleBtn').click();
    await page.locator('#menuTabRecord').click();
    await page.waitForFunction(() => document.getElementById('menuDropdown').classList.contains('show') && !document.getElementById('menuPanelRecord').hidden);
    await page.clock.runFor(400);
    assert.equal(await page.locator('#menuDropdown').evaluate(node => node.classList.contains('show')), true);
    assert.equal(await page.locator('#menuPanelRecord').isVisible(), true);
    assert.equal(await page.locator('#menuTabRecord').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#menuToggleBtn').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.jls-overlay:visible').count(), 0, '没有 PIN 时直接打开记录页，不出现解锁弹窗');
    // This also proves the production outside-click listener is installed.
    await page.locator('#usageWorkspace .ut-hero-label').click();
    assert.equal(await page.locator('#menuDropdown').evaluate(node => node.classList.contains('show')), false);
    await page.locator('#menuToggleBtn').click();
    await page.waitForFunction(() => document.getElementById('menuDropdown').classList.contains('show'));
    await page.clock.runFor(400);
    assert.equal(await page.locator('#menuPanelRecord').isVisible(), true, '再次点击也不会被同一事件立即关闭');
    assert.deepEqual(await contentState(page), before);
});

test('右键日历格：菜单项随内容变化；清空前二次确认，取消不改数据，确认后与编辑框保存走同一路径', async t => {
    const page = await fixture(t);
    const cell = page.locator('#daysContainer [data-date="2026-10-1"]'), menu = page.getByRole('menu', { name: '日期操作' });
    await cell.click({ button: 'right' });
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['编辑这一天', '添加当天待办', '写当天日记', '查看当天日记2 篇', '复制文字', '清空这一天…']);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape'); assert.equal(await menu.count(), 0);
    await page.locator('#daysContainer [data-date="2026-10-20"]').click({ button: 'right' });
    assert.equal(await menu.getByRole('menuitem', { name: '清空这一天…' }).isDisabled(), true, '空白日期不能清空');
    assert.equal(await menu.getByRole('menuitem', { name: '复制文字' }).isDisabled(), true);
    await page.keyboard.press('Escape');
    const before = await contentState(page), messages = [];
    page.once('dialog', dialog => { messages.push(dialog.message()); dialog.dismiss(); });
    await cell.click({ button: 'right' }); await menu.getByRole('menuitem', { name: '清空这一天…' }).click();
    await page.waitForFunction(() => !document.querySelector('.chronicle-context-menu'));
    assert.match(messages[0], /清空 10月1日 的文字、颜色和标签？日历格没有回收站/); assert.deepEqual(await contentState(page), before, '取消后不改数据');
    page.once('dialog', dialog => dialog.accept());
    await cell.click({ button: 'right' }); await menu.getByRole('menuitem', { name: '清空这一天…' }).click();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('calendarTables')).visible.data['2026-10-1']?.text);
    await assertOverlayClosed(page, '#editOverlay', '编辑框已保存并关闭');
    assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('calendarTables')))).visible.data['2026-9-25'].text, '七天边界', '其他日期不受影响');
    await cell.click({ button: 'right' }); await menu.getByRole('menuitem', { name: '编辑这一天' }).click();
    await page.locator('#editOverlay').waitFor({ state: 'visible' }); assert.equal(await page.locator('#textInput').inputValue(), '');
});

test('右键待办：完成、紧急、删除都立即生效，并与行内按钮一致', async t => {
    const page = await fixture(t);
    await page.evaluate(() => switchWorkspace('tasks'));
    const row = page.locator('.task-workspace-row', { hasText: '未完成普通' }).first(), menu = page.getByRole('menu', { name: '待办操作' });
    await row.click({ button: 'right' });
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['编辑', '标记为已完成', '标记为紧急', '标记为重要', '复制文字', '删除']);
    await menu.getByRole('menuitem', { name: '标记为紧急' }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('calendarTables')).visible.todos.find(t => t.id === '未完成普通').urgent === true);
    await page.locator('.task-workspace-row', { hasText: '未完成普通' }).first().click({ button: 'right' });
    assert.equal(await menu.getByRole('menuitem').nth(2).textContent(), '取消紧急');
    await menu.getByRole('menuitem', { name: '删除' }).click();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('calendarTables')).visible.todos.some(t => t.id === '未完成普通'));
    assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('calendarTables')))).archived.todos.length, 2, '归档表不受影响');
});

test('日历从周日开始：第一列周日、最后一列周六；周末没标颜色的格子默认带浅底，标了颜色的仍按所标颜色', async t => {
    const page = await fixture(t);
    assert.deepEqual(await page.locator('#calendarWorkspace .weekdays .weekday').allTextContents(), ['日', '一', '二', '三', '四', '五', '六']);
    // 2026 年 10 月 1 日是周四：前面空 4 格。
    assert.equal(await page.evaluate(() => { const cells = [...document.querySelectorAll('#daysContainer .day')]; return cells.findIndex(cell => cell.dataset.date === '2026-10-1'); }), 4);
    const info = await page.evaluate(() => {
        const cell = date => document.querySelector('#daysContainer [data-date="' + date + '"]');
        const bg = date => getComputedStyle(cell(date)).backgroundColor;
        return { sat: cell('2026-10-3').classList.contains('weekend'), sun: cell('2026-10-4').classList.contains('weekend'), mon: cell('2026-10-5').classList.contains('weekend'),
            weekend: bg('2026-10-10'), weekday: bg('2026-10-6'), empty: getComputedStyle(document.querySelector('#daysContainer .day.empty')).backgroundColor };
    });
    assert.deepEqual([info.sat, info.sun, info.mon], [true, true, false]);
    assert.notEqual(info.weekend, info.weekday, '周末格子有浅底'); assert.notEqual(info.weekend, info.empty, '和月外的空白格分得开');
    // 标了颜色的周末格子仍是所标颜色。
    await page.evaluate(() => { dayData['2026-10-11'] = { text: '标色的周日', color: 'green', tags: [] }; renderCalendar(); });
    const colored = await page.evaluate(() => [getComputedStyle(document.querySelector('[data-date="2026-10-11"]')).backgroundColor, getComputedStyle(document.querySelector('[data-date="2026-10-10"]')).backgroundColor]);
    assert.notEqual(colored[0], colored[1]);
});

test('左右滑动切换工作区：触控板两指轻扫按页签顺序一页一页切，最后一页不越界；在日历上往前扫是上一个月、还没到本月时往后扫是下一个月；菜单、弹层开着或指针在输入框上时不切；不改任何内容', async t => {
    const page = await fixture(t);
    const before = await contentState(page);
    const cdp = await page.context().newCDPSession(page);
    const ORDER = ['calendar', 'journal', 'tasks', 'memos', 'usage', 'review'];
    assert.deepEqual(await page.locator('.primary-navigation [data-workspace]').evaluateAll(tabs => tabs.map(tab => tab.dataset.workspace)), ORDER, '滑动的先后就是顶部页签的先后');
    // 触控板扫一下：手指越来越快，松手后惯性越来越慢。每个数字是一次滚轮事件的横向位移。
    const FLING = [4, 9, 16, 25, 34, 40, 44, 45, 43, 41, 38, 35, 32, 29, 26, 23, 20, 17, 14, 11, 8, 6, 4, 3, 2, 1, 1];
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
    async function sweep(deltas, point) {
        point = point || await spot(); assert.ok(point, '当前工作区里找得到可以起手的位置');
        clock += 1;
        for (const dx of deltas) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX: dx, deltaY: 0, timestamp: clock }); clock += 0.016; }
        // 监听是被动的：等页面把这一串滚轮事件处理完。
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 30))));
    }
    const settled = async name => {
        await page.waitForFunction(name => window.activeWorkspace === name, name, { timeout: 5000 });
        assert.equal(await page.locator('[data-workspace-panel]:visible').count(), 1);
        assert.equal(await page.locator('[data-workspace-panel]:visible').getAttribute('data-workspace-panel'), name);
        assert.equal(await page.locator('.primary-navigation [data-workspace="' + name + '"]').getAttribute('aria-selected'), 'true');
    };
    // 向右滚（两指向左扫）：一页一页往后，到最后一页为止。
    for (const name of ORDER.slice(1)) {
        await sweep(FLING); await settled(name);
        assert.equal(await page.evaluate(() => document.body.dataset.motionDirection), 'forward', '新工作区从右边进入');
        assert.equal(await page.evaluate(() => document.querySelector('.app-shell').contains(document.querySelector('[data-workspace-panel]:not([hidden])'))), true);
    }
    await sweep(FLING); await settled('review');
    // 向左滚：一页一页往回，到第一页为止。
    for (const name of ORDER.slice(0, -1).reverse()) { await sweep(FLING.map(value => -value)); await settled(name); assert.equal(await page.evaluate(() => document.body.dataset.motionDirection), 'back'); }
    // 已经回到日历（眼前是本月：2026 年 10 月）。再往前扫不是“越界”，而是翻到上一个月；往后扫先翻回本月，到了本月再往后才换到日记。
    const shownMonth = () => page.evaluate(() => [window.activeWorkspace, currentDate.getFullYear() + '-' + (currentDate.getMonth() + 1), document.querySelectorAll('.calendar-month-peer, .pane-swipe-peer').length]);
    const idle = () => page.waitForFunction(() => !window.ChronicleDesktopPaneSwipe.sliding() && !document.body.classList.contains('pane-swiping') && !document.querySelector('[data-workspace-panel]:not([hidden])').style.transform && !document.getElementById('daysContainer').style.transform);
    await idle();
    assert.deepEqual(await shownMonth(), ['calendar', '2026-10', 0]);
    await sweep(FLING.map(value => -value)); await idle();
    assert.deepEqual(await shownMonth(), ['calendar', '2026-9', 0], '日历上往前扫：上一个月');
    assert.equal(await page.locator('#monthYear').textContent(), '2026年 9月');
    assert.equal(await page.locator('#daysContainer [data-date="2026-9-1"]').count(), 1, '月历画的是九月');
    await sweep(FLING); await idle();
    assert.deepEqual(await shownMonth(), ['calendar', '2026-10', 0], '还没到本月时往后扫：下一个月');
    await settled('calendar');
    // 竖向滚动不切换。
    const calendarSpot = await spot();
    clock += 1; for (const dy of FLING) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: calendarSpot.x, y: calendarSpot.y, deltaX: 0, deltaY: dy, timestamp: clock }); clock += 0.016; }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 30)))); await settled('calendar');
    // “偏好与工具”菜单开着：不切换。
    await page.evaluate(() => toggleMenu());
    await sweep(FLING, calendarSpot); await settled('calendar');
    await page.evaluate(() => closeMenu());
    await page.locator('#menuDropdown').waitFor({ state: 'hidden' });
    // “这一天”的展示页、日期编辑框开着：不切换（弹层盖住了页面）。写了内容的格子点开先是展示页，点“编辑”才是编辑框。
    await page.locator('#daysContainer [data-date="2026-10-1"]').click();
    await page.locator('.calendar-reader.show').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#editOverlay').isVisible(), false, '有内容的格子先看展示页，不直接进编辑框');
    await sweep(FLING, calendarSpot); await settled('calendar');
    await page.locator('.calendar-reader .diary-reader-edit').click();
    await page.locator('#editOverlay').waitFor({ state: 'visible' });
    await sweep(FLING, calendarSpot); await settled('calendar');
    await page.evaluate(() => closeEditor());
    await assertOverlayClosed(page, '#editOverlay', '日期编辑框已关闭');
    assert.equal(await page.locator('.calendar-reader.show').isVisible(), true, '编辑框关掉后回到展示页');
    await page.locator('.calendar-reader .diary-reader-close').click();
    await page.locator('.calendar-reader.show').waitFor({ state: 'hidden' });
    // 指针在输入框上：不切换（待办页的新建输入框）。
    await page.locator('.primary-navigation [data-workspace="tasks"]').click(); await settled('tasks');
    await page.locator('#taskDraftText').waitFor({ state: 'visible' });
    const field = await page.evaluate(() => { const box = document.getElementById('taskDraftText').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });
    assert.equal(await page.evaluate(point => document.elementFromPoint(point.x, point.y).id, field), 'taskDraftText');
    await sweep(FLING, field); await settled('tasks');
    await sweep(FLING); await settled('memos');
    assert.deepEqual(await contentState(page), before, '滑动只是切换，不改内容');
});
