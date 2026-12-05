const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../scripts/task-workspace.js'), 'utf8');

function fixture(options = {}) {
    const roots = [];
    let document;
    class Element {
        constructor(tag) {
            this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {};
            this.attributes = {}; this.style = {}; this.className = ''; this.id = '';
            this.value = ''; this.checked = false; this.disabled = false; this._text = '';
        }
        appendChild(node) { this.children.push(node); return node; }
        append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
        replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
        setAttribute(name, value) { this.attributes[name] = String(value); }
        getAttribute(name) { return this.attributes[name]; }
        contains(target) { return this === target || this.children.some(node => node.contains(target)); }
        focus() { document.activeElement = this; }
        setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
        set textContent(value) { this._text = String(value); this.children = []; }
        get textContent() { return this._text + this.children.map(node => node.textContent).join(''); }
        set innerHTML(value) { throw new Error('工作区不能用 innerHTML 写入数据'); }
    }
    function walk(nodes) { return nodes.flatMap(node => [node, ...walk(node.children)]); }
    document = {
        activeElement: null,
        createElement(tag) { return new Element(tag); },
        getElementById(id) { return walk(roots).find(node => node.id === id) || null; }
    };
    const host = new Element('section'); host.id = 'tasksWorkspace'; roots.push(host);
    ['upcomingFeatureToggle', 'overdueFeatureToggle'].forEach(id => {
        const node = new Element('input'); node.id = id; roots.push(node);
    });
    const tables = JSON.parse(JSON.stringify(options.tables || {
        a: { name: '生活', data: { original: { text: '保留日历' } }, todos: [
            { id: 'duplicate', text: '甲的普通待办', done: false, urgent: false, important: false, createdAt: 11 }
        ], todoData: { '2026-10-1': [
            { id: 'duplicate', text: '甲的日期待办', done: false, urgent: false, important: false, createdAt: 12 }
        ] } },
        b: { name: '<img src=x onerror=alert(1)>', data: {}, todos: [
            { id: 'duplicate', text: '<script>不可执行</script>', done: false, urgent: false, important: false, createdAt: 13 }
        ], todoData: {} },
        archived: { name: '已归档表', archived: true, data: {}, todos: [
            { id: 'archive-task', text: '归档任务不应显示', done: false }
        ], todoData: {} }
    }));
    const storage = options.storage || new Map();
    const calls = { save: 0, calendar: 0, todo: 0 };
    const now = options.now || new Date(2026, 9, 1, 12, 0, 0);
    class ClockDate extends Date {
        constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
        static now() { return now.getTime(); }
    }
    const context = {
        window: { ChronicleCalendarBooks: require('../shared/calendar-books.js') }, document, tables, currentTableId: 'a', Date: ClockDate,
        T: require('../shared/i18n.js').t,
        appStorage: { getItem(key) { return storage.has(key) ? storage.get(key) : null; }, setItem(key, value) { storage.set(key, String(value)); } },
        switchTable(id) { if (tables[id] && !tables[id].archived) context.currentTableId = id; },
        saveTables() { calls.save++; }, renderCalendar() { calls.calendar++; }, renderTodoPanel() { calls.todo++; }
    };
    vm.createContext(context); vm.runInContext(source, context);
    if (options.render !== false) { context.window.renderTaskWorkspace(); if (options.all) { const select=document.getElementById('taskWorkspaceTable'); select.value=''; select.onchange(); } }
    const all = () => walk([host]);
    const byClass = name => all().filter(node => node.className.split(' ').includes(name));
    const get = id => document.getElementById(id);
    const rows = () => byClass('task-workspace-row');
    const row = (tableId, dateKey = '') => rows().find(node => node.dataset.tableId === tableId && node.dataset.dateKey === dateKey);
    const descendant = (node, className) => walk(node.children).find(child => child.className.split(' ').includes(className));
    const filter = name => byClass('task-filter').find(node => node.dataset.filter === name);
    const tab = name => byClass('task-workspace-tab').find(node => node.dataset.tab === name);
    return { context, tables, storage, calls, document, host, get, all, byClass, rows, row, descendant, filter, tab };
}

test('默认关闭到期功能、排除归档表，并以纯文本构建用户内容', () => {
    const f = fixture({ all: true });
    const before = JSON.stringify(f.tables);
    assert.equal(f.context.window.deadlineFeatureEnabled('upcoming'), false);
    assert.equal(f.context.window.deadlineFeatureEnabled('overdue'), false);
    assert.equal(f.filter('upcoming'), undefined);
    assert.equal(f.filter('overdue'), undefined);
    assert.equal(f.rows().length, 3);
    assert.equal(f.host.textContent.includes('归档任务不应显示'), false);
    assert.equal(f.get('taskWorkspaceTable').children.length, 3);
    assert.ok(f.host.textContent.includes('<script>不可执行</script>'));
    assert.ok(f.host.textContent.includes('<img src=x onerror=alert(1)>'));
    assert.equal(f.all().some(node => ['IMG', 'SCRIPT'].includes(node.tagName)), false);
    assert.equal(f.byClass('is-upcoming').length, 0);
    assert.equal(f.byClass('is-overdue').length, 0);
    assert.ok(f.byClass('task-due')[0].textContent.includes('10月1日'));
    f.context.window.renderTaskWorkspace();
    assert.equal(JSON.stringify(f.tables), before);
    assert.equal(f.calls.save, 0);
});

test('同 ID 在不同表、普通列表与日期列表中的操作都明确定位', () => {
    const f = fixture({ all: true });
    f.descendant(f.row('a', '2026-10-1'), 'urgent').onclick();
    assert.equal(f.tables.a.todoData['2026-10-1'][0].urgent, true);
    assert.equal(f.tables.a.todos[0].urgent, false);
    assert.equal(f.tables.b.todos[0].urgent, false);
    f.descendant(f.row('b'), 'important').onclick();
    assert.equal(f.tables.b.todos[0].important, true);
    assert.equal(f.tables.a.todos[0].important, false);
    const checkbox = f.descendant(f.row('b'), 'task-check');
    checkbox.checked = true; checkbox.onchange();
    assert.equal(f.tables.b.todos[0].done, true);
    assert.equal(f.tables.a.todos[0].done, false);
    assert.equal(f.tables.a.todoData['2026-10-1'][0].done, false);
    f.descendant(f.row('a'), 'task-delete').onclick();
    assert.equal(f.tables.a.todos.length, 0);
    assert.equal(f.tables.a.todoData['2026-10-1'].length, 1);
    f.descendant(f.row('a', '2026-10-1'), 'task-delete').onclick();
    assert.equal(Object.hasOwn(f.tables.a.todoData, '2026-10-1'), false);
    assert.equal(f.tables.b.todos.length, 1);
    assert.equal(f.context.currentTableId, 'a');
    assert.deepEqual(f.tables.a.data, { original: { text: '保留日历' } });
    assert.deepEqual(f.calls, { save: 5, calendar: 5, todo: 5 });
});

function dueTables(dates) {
    return { a: { name: '日期边界', data: {}, todos: [{ id: 'no-date', text: '无日期', done: false }], todoData:
        Object.fromEntries(dates.map(([date, id, done = false]) => [date, [{ id, text: id, done }]])) } };
}

test('两个开关独立持久化，七天包含今天及后六天，排除已完成和无效日期', () => {
    const f = fixture({ tables: dueTables([
        ['2026-9-30', 'past'], ['2026-10-1', 'today'], ['2026-10-7', 'last'],
        ['2026-10-8', 'outside'], ['2026-10-2', 'done', true], ['2026-2-30', 'invalid']
    ]) });
    f.context.window.setDeadlineFeature('upcoming', true);
    assert.equal(f.storage.get('upcomingFeatureEnabled'), 'true');
    assert.equal(f.get('upcomingFeatureToggle').checked, true);
    assert.equal(f.get('overdueFeatureToggle').checked, false);
    assert.equal(f.filter('upcoming').textContent, '即将到期 2');
    assert.equal(f.filter('overdue'), undefined);
    f.filter('upcoming').onclick();
    assert.deepEqual(f.rows().map(row => row.dataset.todoId), ['today', 'last']);
    f.context.window.setDeadlineFeature('upcoming', false);
    assert.equal(f.filter('upcoming'), undefined);
    assert.equal(f.filter('all').getAttribute('aria-pressed'), 'true');
    assert.equal(f.rows().length, 6);
    assert.equal(f.byClass('is-upcoming').length, 0);
    f.context.window.setDeadlineFeature('overdue', true);
    assert.equal(f.filter('overdue').textContent, '逾期 1');
    f.filter('overdue').onclick();
    assert.deepEqual(f.rows().map(row => row.dataset.todoId), ['past']);
    f.tab('done').onclick();
    assert.equal(f.filter('overdue'), undefined);
    assert.equal(f.filter('all').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(f.rows().map(row => row.dataset.todoId), ['done']);
    assert.equal(f.byClass('is-overdue').length, 0);
    const reopened = fixture({ storage: f.storage, tables: f.tables });
    assert.equal(reopened.context.window.deadlineFeatureEnabled('upcoming'), false);
    assert.equal(reopened.context.window.deadlineFeatureEnabled('overdue'), true);
    assert.equal(reopened.filter('upcoming'), undefined);
    assert.equal(reopened.filter('overdue').textContent, '逾期 1');
    assert.equal(reopened.calls.save, 0);
});

test('日期分类跨年正确，只有字符串 true 开启功能', () => {
    const storage = new Map([['upcomingFeatureEnabled', '1'], ['overdueFeatureEnabled', 'false']]);
    const f = fixture({ storage, now: new Date(2026, 11, 29, 23, 59), tables: dueTables([
        ['2026-12-28', 'past'], ['2026-12-29', 'today'], ['2027-1-4', 'last'], ['2027-1-5', 'outside']
    ]) });
    assert.equal(f.filter('upcoming'), undefined);
    assert.equal(f.filter('overdue'), undefined);
    f.context.window.setDeadlineFeature('upcoming', true);
    f.filter('upcoming').onclick();
    assert.deepEqual(f.rows().map(row => row.dataset.todoId), ['today', 'last']);
    assert.equal(f.context.window.setDeadlineFeature('not-a-feature', true), false);
    assert.equal(f.context.window.setDeadlineFeature('toString', true), false);
    assert.equal(f.context.window.deadlineFeatureEnabled('__proto__'), false);
    assert.equal(storage.has('undefined'), false);
});

test('搜索、按表筛选与完成分页无数据写入，重新渲染保留输入光标', () => {
    const f = fixture();
    const select = f.get('taskWorkspaceTable'); select.value = 'a'; select.onchange();
    assert.equal(f.rows().length, 2);
    const search = f.get('taskWorkspaceSearch'); search.value = '日期'; search.selectionStart = search.selectionEnd = 2; search.focus(); search.oninput();
    assert.equal(f.rows().length, 1);
    assert.equal(f.rows()[0].dataset.dateKey, '2026-10-1');
    assert.equal(f.document.activeElement, f.get('taskWorkspaceSearch'));
    assert.equal(f.document.activeElement.selectionStart, 2);
    f.tab('done').onclick();
    assert.equal(f.rows().length, 0);
    assert.equal(f.calls.save, 0);
});

test('尚未打开待办工作区时，菜单开关也与重启前存储保持一致', () => {
    const storage = new Map([['upcomingFeatureEnabled', 'true'], ['overdueFeatureEnabled', 'false']]);
    const f = fixture({ storage, render: false });
    assert.equal(f.host.children.length, 0);
    assert.equal(f.get('upcomingFeatureToggle').checked, true);
    assert.equal(f.get('overdueFeatureToggle').checked, false);
    assert.equal(f.calls.save, 0);
});

test('中文搜索和新增草稿的输入法组合期间，远端刷新不替换输入控件', () => {
    const f = fixture();
    const search = f.get('taskWorkspaceSearch');
    search.focus(); search.oncompositionstart();
    search.value = 'ri'; search.oninput();
    assert.equal(f.get('taskWorkspaceSearch'), search);
    f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskWorkspaceSearch'), search);
    search.value = '日期'; search.oncompositionend();
    assert.notEqual(f.get('taskWorkspaceSearch'), search);
    assert.equal(f.rows().length, 1);
    assert.equal(f.get('taskWorkspaceSearch').value, '日期');

    const draft = f.get('taskDraftText');
    draft.focus(); draft.oncompositionstart();
    draft.value = '未完成的中文'; draft.oninput();
    let prevented = false;
    draft.onkeydown({ key: 'Enter', isComposing: true, preventDefault() { prevented = true; } });
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} });
    assert.equal(prevented, true);
    assert.equal(f.calls.save, 0);
    f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskDraftText'), draft);
    draft.oncompositionend();
    assert.equal(f.get('taskDraftText').value, '未完成的中文');
    assert.equal(f.calls.save, 0);
});

test('旧复选框不会撤销先到达的远端完成状态，并沿用后装的同步保存钩子', () => {
    const f = fixture({ all: true });
    const oldCheck = f.descendant(f.row('b'), 'task-check');
    const oldFlag = f.descendant(f.row('b'), 'important');
    // 模拟同步替换了数组条目，但用户手上的旧 DOM 还没刷新。
    f.tables.b.todos[0] = { ...f.tables.b.todos[0], done: true, important: true };
    oldCheck.checked = true; oldCheck.onchange();
    oldFlag.onclick();
    assert.equal(f.tables.b.todos[0].done, true);
    assert.equal(f.tables.b.todos[0].important, true);
    assert.equal(f.calls.save, 0);

    let syncNotifications = 0;
    const previousSave = f.context.saveTables;
    f.context.saveTables = () => { previousSave(); syncNotifications++; };
    f.descendant(f.row('a'), 'urgent').onclick();
    assert.equal(f.tables.a.todos[0].urgent, true);
    assert.equal(syncNotifications, 1);
    assert.equal(f.calls.save, 1);
});

test('添加可选截止日期写入目标表，原日期与其他数据保持不变', () => {
    const f = fixture({ all: true });
    const beforeA = JSON.stringify(f.tables.a);
    f.get('taskDraftText').value = '带日期新任务';
    f.get('taskDraftTable').value = 'b'; f.get('taskDraftTable').onchange();
    f.get('taskDraftDate').value = '2026-10-07';
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} });
    const added = f.tables.b.todoData['2026-10-7'][0];
    assert.equal(added.text, '带日期新任务');
    assert.equal(added.done, false);
    assert.ok(added.createdAt > 0);
    assert.equal(Object.hasOwn(added, 'completedAt'), false);
    assert.equal(JSON.stringify(f.tables.a), beforeA);
    assert.equal(f.get('taskDraftDate').value, '');
    assert.equal(f.get('taskDraftText').value, '');
    f.get('taskDraftText').value = '不带日期新任务';
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} });
    assert.equal(f.tables.b.todos.at(-1).text, '不带日期新任务');
    assert.equal(f.context.currentTableId, 'a');
    assert.equal(f.calls.save, 2);
});

test('远端归档后旧按钮失效，单日历回退可用日历，全部归档时禁用新增', () => {
    const f = fixture();
    const select = f.get('taskWorkspaceTable'); select.value = 'b'; select.onchange();
    const stale = f.descendant(f.row('b'), 'task-check');
    f.tables.b.archived = true;
    stale.onchange();
    assert.equal(f.tables.b.todos[0].done, false);
    assert.equal(f.get('taskWorkspaceTable').value, 'a');
    assert.equal(f.rows().every(row => row.dataset.tableId === 'a'), true);
    f.tables.a.archived = true;
    f.context.window.renderTaskWorkspace();
    assert.equal(f.rows().length, 0);
    assert.equal(f.get('taskDraftText').disabled, true);
    assert.equal(f.calls.save, 0);
});

test('默认当前日历隐藏来源与目标，全部才显示且不改变当前日历', () => {
    const f = fixture();
    assert.equal(f.get('taskWorkspaceTable').value, 'a');
    assert.equal(f.rows().length, 2); assert.equal(f.get('taskDraftTable'), null);
    assert.equal(f.byClass('task-source').length, 0);
    assert.equal(f.byClass('task-workspace-meta').length, 1, '单表无日期行不留空来源行');
    assert.match(f.byClass('workspace-subtitle')[0].textContent, /2 项未完成 · 0 项已完成/);
    const select = f.get('taskWorkspaceTable'); select.value = ''; select.onchange();
    assert.equal(f.context.currentTableId, 'a'); assert.equal(f.rows().length, 3);
    assert.equal(f.byClass('task-source').length, 3); assert.ok(f.get('taskDraftTable'));
    assert.match(f.byClass('workspace-subtitle')[0].textContent, /3 项未完成 · 0 项已完成/);
});

test('统一selector调用真实switchTable重绑dayData，单表新增不会使用隐藏旧目标', () => {
    const f = fixture({ all: true });
    const calendar = fs.readFileSync(path.join(__dirname, '../scripts/calendar.js'), 'utf8');
    const start = calendar.indexOf('function switchTable(tableId)');
    const end = calendar.indexOf('\n}', start) + 2;
    assert.ok(start >= 0 && end > start);
    f.context.dayData = { original: { text: 'A尚未回填的日历内容' } };
    f.tables.b.data = { original: { text: 'B的日历内容' } };
    f.context.saveCurrentTableId = () => f.storage.set('currentTableId', f.context.currentTableId);
    f.context.renderTableTabs = () => {};
    f.context.rememberBookPage = id => f.storage.set('rememberedPage', id);
    vm.runInContext(calendar.slice(start, end), f.context);
    const target = f.get('taskDraftTable'); target.value = 'a'; target.onchange();
    f.get('taskDraftText').value = '应当写入B'; f.get('taskDraftText').oninput();
    f.get('taskDraftDate').value = '2026-10-09'; f.get('taskDraftDate').oninput();
    const select = f.get('taskWorkspaceTable'); select.value = 'b'; select.onchange();
    assert.equal(f.context.currentTableId, 'b'); assert.equal(f.storage.get('currentTableId'), 'b');
    assert.equal(f.context.dayData, f.tables.b.data);
    assert.equal(f.tables.a.data.original.text, 'A尚未回填的日历内容');
    assert.equal(f.tables.b.data.original.text, 'B的日历内容');
    assert.equal(f.get('taskDraftTable'), null); assert.equal(f.get('taskDraftText').value, '应当写入B');
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} });
    assert.equal(f.tables.b.todoData['2026-10-9'][0].text, '应当写入B');
    assert.equal(f.tables.a.todoData['2026-10-9'], undefined);
    assert.equal(f.tables.b.data.original.text, 'B的日历内容');
});

test('外部正常切换当前日历后范围跟随，筛选计数不混入其它表', () => {
    const f = fixture(); f.tables.b.todos[0].done = true;
    f.context.currentTableId = 'b'; f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskWorkspaceTable').value, 'b'); assert.equal(f.rows().length, 0);
    assert.match(f.byClass('workspace-subtitle')[0].textContent, /0 项未完成 · 1 项已完成/);
    f.tab('done').onclick(); assert.equal(f.rows().length, 1); assert.equal(f.rows()[0].dataset.tableId, 'b');
    assert.equal(f.byClass('task-source').length, 0); assert.equal(f.calls.save, 0);
});

test('单表草稿目标远端失效时保留输入，明确使用当前日历后才写入', () => {
    const f = fixture(); f.get('taskDraftText').value = '保留失效草稿'; f.get('taskDraftText').oninput();
    f.get('taskDraftDate').value = '2026-10-10'; f.get('taskDraftDate').oninput();
    const oldForm = f.byClass('task-workspace-add')[0];
    f.tables.a.archived = true; f.context.currentTableId = 'b';
    oldForm.onsubmit({ preventDefault() {} });
    assert.equal(f.calls.save, 0); assert.equal(f.get('taskDraftText').value, '保留失效草稿');
    assert.equal(f.get('taskDraftDate').value, '2026-10-10');
    assert.equal(f.byClass('task-primary')[0].disabled, true);
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} });
    assert.equal(f.calls.save, 0);
    f.byClass('task-confirm-calendar')[0].onclick();
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} });
    assert.equal(f.calls.save, 1); assert.equal(f.tables.b.todoData['2026-10-10'][0].text, '保留失效草稿');
    assert.equal(f.tables.a.todoData['2026-10-10'], undefined);
});

test('全部模式目标失效后保留placeholder，不把草稿转存第一张表', () => {
    const f = fixture({ all: true });
    f.get('taskDraftText').value = '原目标为B'; f.get('taskDraftText').oninput();
    const target = f.get('taskDraftTable'); target.value = 'b'; target.onchange();
    f.tables.b.archived = true; f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskDraftTable').value, ''); assert.equal(f.get('taskDraftText').value, '原目标为B');
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} }); assert.equal(f.calls.save, 0);
    const next = f.get('taskDraftTable'); next.value = 'a'; next.onchange();
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} });
    assert.equal(f.tables.a.todos.at(-1).text, '原目标为B'); assert.equal(f.tables.b.todos.length, 1);
});

test('跨scope旧form不能保存，也不能覆盖用户在新form刚输入的草稿', () => {
    const f = fixture(); f.get('taskDraftText').value = '旧A草稿'; f.get('taskDraftText').oninput();
    const oldForm = f.byClass('task-workspace-add')[0];
    const select = f.get('taskWorkspaceTable'); select.value = 'b'; select.onchange();
    f.get('taskDraftText').value = '刚输入的B草稿'; f.get('taskDraftText').oninput();
    oldForm.onsubmit({ preventDefault() {} });
    assert.equal(f.calls.save, 0); assert.equal(f.get('taskDraftText').value, '刚输入的B草稿');
});

test('失效旧selector不能解除重新选择草稿目的地的保护', () => {
    const f = fixture(), oldSelect = f.get('taskWorkspaceTable');
    f.get('taskDraftText').value = '目标失效草稿'; f.get('taskDraftText').oninput();
    f.tables.a.archived = true; f.context.currentTableId = 'b'; f.context.window.renderTaskWorkspace();
    assert.equal(f.byClass('task-confirm-calendar').length, 1);
    oldSelect.value = 'a'; oldSelect.onchange();
    assert.equal(f.byClass('task-confirm-calendar').length, 1);
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} }); assert.equal(f.calls.save, 0);
});

test('没有任何可用日历时不能确认一个不存在的草稿目标', () => {
    const f = fixture(); f.get('taskDraftText').value = '暂时不能保存的草稿'; f.get('taskDraftText').oninput();
    f.tables.a.archived = true; f.tables.b.archived = true; f.context.currentTableId = ''; f.context.window.renderTaskWorkspace();
    const confirm = f.byClass('task-confirm-calendar')[0]; assert.ok(confirm);
    if (!confirm.disabled) confirm.onclick();
    f.tables.b.archived = false; f.context.currentTableId = 'b'; f.context.window.renderTaskWorkspace();
    assert.equal(f.byClass('task-confirm-calendar').length, 1);
    f.byClass('task-workspace-add')[0].onsubmit({ preventDefault() {} }); assert.equal(f.calls.save, 0);
});

test('原草稿日历失效再恢复后，切全部保留原目标，不隐式挪到回退日历', () => {
    const f = fixture();
    f.get('taskDraftText').value = '仍属于甲的草稿'; f.get('taskDraftText').oninput();
    f.tables.a.archived = true; f.context.currentTableId = 'b'; f.context.window.renderTaskWorkspace();
    assert.equal(f.byClass('task-confirm-calendar').length, 1);
    f.tables.a.archived = false; f.context.window.renderTaskWorkspace();
    const scope = f.get('taskWorkspaceTable'); scope.value = ''; scope.onchange();
    assert.equal(f.get('taskDraftTable').value, 'a');
    f.byClass('task-workspace-add')[0].onsubmit({preventDefault() {}});
    assert.equal(f.tables.a.todos.at(-1).text, '仍属于甲的草稿');
    assert.equal(f.tables.b.todos.some(item => item.text === '仍属于甲的草稿'), false);
    assert.equal(f.context.currentTableId, 'b');
});

test('全部日历的默认新增目标只在无草稿且未手动指定时跟随当前日历', () => {
    const f = fixture({all:true});
    assert.equal(f.get('taskDraftTable').value,'a');
    f.context.currentTableId='b';f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskDraftTable').value,'b');
    f.get('taskDraftText').value='属于乙的草稿';f.get('taskDraftText').oninput();
    f.context.currentTableId='a';f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskDraftTable').value,'b');
    f.get('taskDraftText').value='';f.get('taskDraftText').oninput();f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskDraftTable').value,'a');
    const target=f.get('taskDraftTable');target.value='b';target.onchange();
    f.context.window.renderTaskWorkspace();
    assert.equal(f.get('taskDraftTable').value,'b');
});
