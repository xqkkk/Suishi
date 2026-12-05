/* Chronicle 的跨表待办视图；沿用原待办结构，不复制或迁移用户数据。
 * “当前表格”范围汇总该表格全部页面的待办（见 shared/calendar-books.js），新待办放进选定的一页。 */
(function () {
    'use strict';

    const DAY_MS = 86400000;
    const featureKeys = {
        upcoming: 'upcomingFeatureEnabled',
        overdue: 'overdueFeatureEnabled'
    };
    const state = {
        tab: 'active', scope: 'current', search: '', filter: 'all',
        draftText: '', draftTableId: '', draftDate: '', lastScopeId: '', confirmDraftCalendar: false, blockedDraftTableId: '', draftTableExplicit: false
    };
    let composingControl = null;

    function isDeadlineFeature(name) {
        return Object.prototype.hasOwnProperty.call(featureKeys, name);
    }

    function deadlineFeatureEnabled(name) {
        return isDeadlineFeature(name) && appStorage.getItem(featureKeys[name]) === 'true';
    }

    function syncFeatureControls() {
        Object.keys(featureKeys).forEach(function (name) {
            const control = document.getElementById(name + 'FeatureToggle');
            if (control) control.checked = deadlineFeatureEnabled(name);
        });
    }

    function setDeadlineFeature(name, enabled) {
        if (!isDeadlineFeature(name)) return false;
        appStorage.setItem(featureKeys[name], enabled === true ? 'true' : 'false');
        if (!deadlineFeatureEnabled(name) && state.filter === name) state.filter = 'all';
        syncFeatureControls();
        renderTaskWorkspace();
        return true;
    }

    function visibleIds() {
        return Object.keys(tables || {}).filter(function (id) {
            return tables[id] && tables[id].archived !== true;
        });
    }
    const Books = () => window.ChronicleCalendarBooks;
    function visibleBooks() { return Books().list(tables); }
    function bookIdOf(pageId) { const book = Books().bookOf(tables, pageId); return book ? book.id : ''; }
    /** 当前表格（当前页面所在的表格；不可用时取第一个未归档的表格）。 */
    function scopeBook(books) {
        const list = books || visibleBooks(), id = bookIdOf(currentTableId);
        return list.some(book => book.id === id) ? id : (list[0] ? list[0].id : '');
    }
    function bookPages(bookId) { return bookId ? Books().pagesOf(tables, bookId) : []; }
    function pageLabel(id) { return Books().label(tables, id) || T('未命名表格'); }
    // 每个表格新待办默认放进哪一页，只记在本机。
    function readTargets() {
        try { const value = JSON.parse(appStorage.getItem('todoTargetPages') || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
        catch (error) { return {}; }
    }
    function rememberTarget(pageId) {
        const book = bookIdOf(pageId), targets = readTargets();
        if (!book || targets[book] === pageId) return;
        targets[book] = pageId;
        appStorage.setItem('todoTargetPages', JSON.stringify(targets));
    }
    function defaultTarget(bookId) { return bookId ? Books().todoTarget(tables, bookId, { preferred: readTargets()[bookId], fallback: currentTableId }) : ''; }
    function hasDraft() { return Boolean(state.draftText.trim() || state.draftDate); }
    function chooseCalendar(value) {
        const books = visibleBooks();
        if (!books.length || (value !== '' && !books.some(book => book.id === value))) return;
        const preservedTarget = state.confirmDraftCalendar ? state.blockedDraftTableId : '';
        state.confirmDraftCalendar = false;
        state.blockedDraftTableId = '';
        if (value === '') {
            state.scope = 'all'; state.draftTableId = preservedTarget || defaultTarget(scopeBook(books)); state.lastScopeId = '';
            state.draftTableExplicit = Boolean(preservedTarget);
        } else {
            state.scope = 'current'; state.lastScopeId = value;
            state.draftTableExplicit = false;
            // 日历同时切到这个表格（回到它上次停留的页面）。只改 ID 会让之后的保存写错页面，
            // 所以必须走日历自己的切换函数，它会同时换掉 dayData。
            if (bookIdOf(currentTableId) !== value) {
                if (typeof switchBook === 'function') switchBook(value);
                else switchTable(Books().pageToOpen(tables, value));
            }
            state.draftTableId = defaultTarget(value);
        }
        renderTaskWorkspace();
    }
    function createCalendarSelect(books) {
        const select = element('select', 'task-workspace-table');
        select.id = 'taskWorkspaceTable'; select.setAttribute('aria-label', T('待办所在表格')); select.title = T('选择查看和添加待办的表格');
        books.forEach(book => option(select, book.id, book.name || T('未命名表格')));
        option(select, '', T('全部表格'));
        select.value = state.scope === 'all' ? '' : scopeBook(books);
        select.disabled = books.length === 0;
        select.onchange = () => { if (!select.disabled && document.getElementById(select.id) === select) chooseCalendar(select.value); };
        return select;
    }

    // 用日期的序号比较，避免时区解析和夏令时把“今天”或七天边界算错。
    function dateParts(key) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
        if (!match) return null;
        const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
        if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
        return { year: year, month: month, day: day, ordinal: date.getTime() / DAY_MS };
    }

    function todayOrdinal() {
        const now = new Date();
        return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS;
    }

    function dueCategory(entry, today) {
        if (entry.todo.done) return '';
        const date = dateParts(entry.dateKey);
        if (!date) return '';
        if (date.ordinal < today) return 'overdue';
        if (date.ordinal < today + 7) return 'upcoming';
        return '';
    }

    function collectEntries(ids) {
        const entries = [];
        ids.forEach(function (tableId) {
            const table = tables[tableId];
            function add(list, dateKey) {
                (Array.isArray(list) ? list : []).forEach(function (todo) {
                    if (!todo || !todo.id || !String(todo.text || '').trim()) return;
                    entries.push({ tableId: tableId, tableName: pageLabel(tableId), pageName: String(table.name || T('未命名页面')), dateKey: dateKey, todo: todo });
                });
            }
            add(table.todos, null);
            Object.keys(table.todoData || {}).forEach(function (dateKey) { add(table.todoData[dateKey], dateKey); });
        });
        return entries;
    }

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = String(text);
        return node;
    }

    function button(className, text, onClick) {
        const node = element('button', className, text);
        node.type = 'button';
        node.onclick = onClick;
        return node;
    }

    function option(select, value, text) {
        const node = element('option', '', text);
        node.value = value;
        select.appendChild(node);
    }

    function findEntry(reference) {
        const table = tables[reference.tableId];
        if (!table || table.archived === true) return null;
        const list = reference.dateKey === null
            ? table.todos
            : table.todoData && table.todoData[reference.dateKey];
        if (!Array.isArray(list)) return null;
        const index = list.findIndex(function (todo) { return todo && todo.id === reference.id; });
        return index < 0 ? null : { table: table, list: list, index: index };
    }

    function commitChange() {
        saveTables();
        if (typeof renderTodoPanel === 'function') renderTodoPanel();
        if (typeof renderCalendar === 'function') renderCalendar();
        renderTaskWorkspace();
    }

    function updateTask(reference, action, nextValue) {
        const found = findEntry(reference);
        if (!found) { renderTaskWorkspace(); return; }
        if (action === 'delete') {
            found.list.splice(found.index, 1);
            if (reference.dateKey !== null && found.list.length === 0) delete found.table.todoData[reference.dateKey];
        } else if (['done', 'urgent', 'important'].indexOf(action) >= 0) {
            const todo = found.list[found.index];
            // 旧行可能在点击前刚收到远端状态；按用户选中的目标值写入，避免反向撤销。
            if (Boolean(todo[action]) === nextValue) { renderTaskWorkspace(); return; }
            todo[action] = nextValue;
        } else {
            return;
        }
        commitChange();
    }

    function captureFocus(host) {
        const active = document.activeElement;
        if (!active || !host.contains(active) || !active.id) return null;
        return { id: active.id, start: active.selectionStart, end: active.selectionEnd };
    }

    function restoreFocus(saved) {
        if (!saved) return;
        const node = document.getElementById(saved.id);
        if (!node || typeof node.focus !== 'function') return;
        node.focus({ preventScroll: true });
        if (typeof saved.start === 'number' && typeof node.setSelectionRange === 'function') {
            try { node.setSelectionRange(saved.start, saved.end); } catch (error) { /* 日期/选择控件没有文字光标。 */ }
        }
    }

    function preserveComposition(input, onValue) {
        input.oncompositionstart = function () { composingControl = input.id; };
        input.oncompositionend = function () {
            composingControl = null;
            onValue(input.value);
            renderTaskWorkspace();
        };
        input.onkeydown = function (event) {
            if (event.key === 'Enter' && (event.isComposing || composingControl === input.id || event.keyCode === 229)) {
                event.preventDefault();
            }
        };
    }

    function createToolbar() {
        const toolbar = element('div', 'workspace-toolbar task-workspace-search-box');
        const search = element('input', 'task-workspace-search');
        search.id = 'taskWorkspaceSearch';
        search.type = 'search';
        search.placeholder = T('搜索待办事项');
        search.setAttribute('aria-label', T('搜索待办事项'));
        search.value = state.search;
        search.oninput = function () { state.search = search.value; renderTaskWorkspace(); };
        preserveComposition(search, function (value) { state.search = value; });
        toolbar.append(search);
        return toolbar;
    }

    function matchesFilter(entry, filter, today) {
        if (filter === 'urgent' || filter === 'important') return Boolean(entry.todo[filter]);
        if (filter === 'upcoming' || filter === 'overdue') return deadlineFeatureEnabled(filter) && dueCategory(entry, today) === filter;
        return true;
    }

    function createFilters(entries, today) {
        const host = element('div', 'task-workspace-filters');
        const filters = [['all', T('全部')], ['urgent', T('紧急')], ['important', T('重要')]];
        if (state.tab === 'active') {
            if (deadlineFeatureEnabled('upcoming')) filters.push(['upcoming', T('即将到期')]);
            if (deadlineFeatureEnabled('overdue')) filters.push(['overdue', T('逾期')]);
        }
        filters.forEach(function (filter) {
            const count = entries.filter(function (entry) { return matchesFilter(entry, filter[0], today); }).length;
            const node = button('task-filter' + (state.filter === filter[0] ? ' active' : ''), filter[1] + ' ' + count, function () {
                state.filter = filter[0]; renderTaskWorkspace();
            });
            node.setAttribute('aria-pressed', String(state.filter === filter[0]));
            node.dataset.filter = filter[0];
            if (filter[0] === 'upcoming') node.title = T('未来七天（含今天）到期的未完成事项');
            host.appendChild(node);
        });
        return host;
    }

    function createAddForm(ids, renderedBook, pages) {
        const all = state.scope === 'all', choices = all ? ids : pages;
        const form = element('form', 'task-workspace-add' + (all || choices.length > 1 ? ' is-all-calendars' : ''));
        const input = element('input', 'task-draft-text');
        input.id = 'taskDraftText'; input.type = 'text'; input.maxLength = 500;
        input.placeholder = T('添加一件想做的事'); input.value = state.draftText;
        input.setAttribute('aria-label', T('新待办内容'));
        input.oninput = function () { state.draftText = input.value; };
        preserveComposition(input, function (value) { state.draftText = value; });
        let select = null;
        // 全部表格，或当前表格有多页时，选择新待办放进哪里。
        if (all || choices.length > 1) {
            select = element('select', 'task-draft-table');
            select.id = 'taskDraftTable'; select.setAttribute('aria-label', all ? T('添加到表格') : T('添加到哪一页')); select.required = true;
            if (!choices.includes(state.draftTableId)) option(select, '', all ? T('请选择添加位置') : T('请选择页面'));
            choices.forEach(id => option(select, id, T('添加到：{name}', { name: all ? pageLabel(id) : (tables[id].name || T('未命名页面')) })));
            select.value = choices.includes(state.draftTableId) ? state.draftTableId : '';
            select.onchange = function () {
                if (document.getElementById(select.id) !== select || !choices.includes(select.value) || !visibleIds().includes(select.value)) return;
                state.draftTableId = select.value; state.draftTableExplicit = true;
                if (!all) rememberTarget(select.value);
            };
        }
        const targetId = () => select ? select.value : (choices[0] || '');
        const date = element('input', 'task-draft-date');
        date.id = 'taskDraftDate'; date.type = 'date'; date.value = state.draftDate;
        date.title = T('截止日期（选填）'); date.setAttribute('aria-label', T('截止日期（选填）'));
        date.oninput = function () { state.draftDate = date.value; };
        date.onchange = date.oninput;
        const submit = element('button', 'task-primary', T('添加'));
        submit.type = 'submit';
        input.disabled = date.disabled = ids.length === 0;
        submit.disabled = ids.length === 0 || state.confirmDraftCalendar;
        if (select) select.disabled = ids.length === 0;
        form.append(input);
        if (select) form.append(select);
        form.append(date, submit);
        const detailed=button('task-edit-button task-add-details',T('更多选项'),()=>{const tableId=targetId();if(!tableId||state.confirmDraftCalendar||!visibleIds().includes(tableId))return;window.openNewTaskEditor?.(tableId,date.value||null,{text:input.value,onSaved:()=>{if(state.draftText===input.value){state.draftText='';state.draftDate='';renderTaskWorkspace();}}});});
        detailed.disabled=ids.length===0||state.confirmDraftCalendar;form.append(detailed);
        if (state.confirmDraftCalendar) {
            const notice = element('div', 'task-calendar-notice', T('原表格已不可用，草稿已保留。'));
            notice.setAttribute('role', 'status');
            const confirm = button('task-confirm-calendar', T('使用当前表格'), () => {
                const target = scopeBook();
                if (!target || document.getElementById(input.id) !== input) return;
                if (target !== renderedBook) { renderTaskWorkspace(); return; }
                state.confirmDraftCalendar = false; state.blockedDraftTableId = ''; renderTaskWorkspace();
            });
            confirm.disabled = ids.length === 0; notice.append(confirm);
            form.append(notice);
        }
        form.onsubmit = function (event) {
            event.preventDefault();
            if (document.getElementById(input.id) !== input) return;
            if (composingControl) return;
            const text = input.value.trim();
            state.draftText = input.value; state.draftDate = date.value;
            if (state.confirmDraftCalendar) return;
            const tableId = targetId();
            // A detached/older form must not follow a remote calendar change
            // and silently submit a draft under a different calendar.
            if ((state.scope === 'all') !== all || (!all && (scopeBook() !== renderedBook || !bookPages(renderedBook).includes(tableId)))) { renderTaskWorkspace(); return; }
            const table = tables[tableId];
            const due = date.value ? dateParts(date.value) : null;
            if (!text) { input.focus(); return; }
            if (!table || table.archived === true || (date.value && !due)) { renderTaskWorkspace(); return; }
            const todo = typeof createTodoItem === 'function' ? createTodoItem(text) : {
                id: 'todo_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
                text: text, done: false, urgent: false, important: false, createdAt: Date.now()
            };
            if (due) {
                const key = due.year + '-' + due.month + '-' + due.day;
                if (!table.todoData) table.todoData = {};
                if (!Array.isArray(table.todoData[key])) table.todoData[key] = [];
                table.todoData[key].push(todo);
            } else {
                if (!Array.isArray(table.todos)) table.todos = [];
                table.todos.push(todo);
            }
            state.draftText = ''; state.draftDate = ''; state.draftTableId = tableId;
            if (!all && select) rememberTarget(tableId);
            state.tab = 'active'; state.filter = 'all'; state.search = '';
            commitChange();
            const next = document.getElementById('taskDraftText');
            if (next) next.focus({ preventScroll: true });
        };
        return form;
    }

    function createRow(entry, today, showPage) {
        const todo = entry.todo;
        const reference = { tableId: entry.tableId, id: todo.id, dateKey: entry.dateKey };
        const category = dueCategory(entry, today);
        const showCategory = category && deadlineFeatureEnabled(category);
        const row = element('article', 'task-workspace-row' + (todo.done ? ' done' : '') + (showCategory ? ' is-' + category : '') + (todo.urgent || todo.important ? ' has-flag' : ''));
        row.dataset.tableId = entry.tableId; row.dataset.todoId = todo.id;
        row.dataset.dateKey = entry.dateKey === null ? '' : entry.dateKey;
        const checkbox = element('input', 'task-check');
        checkbox.type = 'checkbox'; checkbox.checked = Boolean(todo.done);
        checkbox.setAttribute('aria-label', todo.done ? T('标记为未完成：{text}', { text: todo.text }) : T('完成：{text}', { text: todo.text }));
        checkbox.onchange = function () { updateTask(reference, 'done', checkbox.checked); };
        const content = element('div', 'task-workspace-content');
        const title = button('task-title task-title-button', todo.text,()=>window.openTaskEditor?.(reference));
        title.setAttribute('aria-label',T('编辑待办：{text}',{text:todo.text}));
        const meta = element('div', 'task-workspace-meta');
        if (todo.urgent) meta.appendChild(element('span', 'task-badge urgent', T('紧急')));
        if (todo.important) meta.appendChild(element('span', 'task-badge important', T('重要')));
        window.ChronicleTaskEditor?.appendImageBadge?.(meta, todo);
        if (state.scope === 'all') meta.appendChild(element('span', 'task-source', entry.tableName));
        else if (showPage) meta.appendChild(element('span', 'task-source', entry.pageName));
        if (entry.dateKey) {
            const parsed = dateParts(entry.dateKey);
            const now = new Date();
            const label = parsed
                ? (parsed.year === now.getFullYear() ? T('{m|month}月{d}日', { m: parsed.month, d: parsed.day }) : T('{y}年{m|month}月{d}日', { y: parsed.year, m: parsed.month, d: parsed.day }))
                : String(entry.dateKey);
            const due = element('span', 'task-due' + (showCategory ? ' is-' + category : ''), showCategory ? (category === 'overdue' ? T('逾期 · {date}', { date: label }) : T('即将到期 · {date}', { date: label })) : label);
            due.title = T('截止日期：{date}', { date: String(entry.dateKey) });
            meta.appendChild(due);
        }
        content.append(title);
        window.ChronicleTaskEditor?.appendNotes(content,todo);
        if (meta.children.length) content.append(meta);
        const actions = element('div', 'task-workspace-actions');
        [['urgent', T('紧急'), T('取消紧急'), T('标记紧急')], ['important', T('重要'), T('取消重要'), T('标记重要')]].forEach(function (flag) {
            const nextValue = !Boolean(todo[flag[0]]);
            const node = button('task-flag ' + flag[0] + (todo[flag[0]] ? ' on' : ''), flag[1], function () { updateTask(reference, flag[0], nextValue); });
            node.setAttribute('aria-pressed', String(Boolean(todo[flag[0]])));
            node.title = todo[flag[0]] ? flag[2] : flag[3];
            actions.appendChild(node);
        });
        const edit=button('task-edit-button',T('编辑'),()=>window.openTaskEditor?.(reference));edit.setAttribute('aria-label',T('编辑待办：{text}',{text:todo.text}));actions.append(edit);
        const remove = button('task-delete', T('删除'), function () { updateTask(reference, 'delete'); });
        remove.setAttribute('aria-label', T('删除待办：{text}', { text: todo.text }));
        actions.appendChild(remove);
        row.append(checkbox, content, actions);
        // 右键：与行内按钮相同的操作；删除立即生效（与“删除”按钮一致）。
        if (typeof window.todoMenu === 'function') window.ChronicleContextMenu?.bind(row, function () {
            return window.todoMenu(todo, { edit: function () { window.openTaskEditor?.(reference); }, toggle: function () { updateTask(reference, 'done', !todo.done); },
                flag: function (flag) { updateTask(reference, flag, !todo[flag]); }, remove: function () { updateTask(reference, 'delete'); } });
        }, { label: T('待办操作') });
        return row;
    }

    function renderTaskWorkspace() {
        syncFeatureControls();
        const host = document.getElementById('tasksWorkspace');
        if (!host) return;
        if (composingControl) {
            const input = document.getElementById(composingControl);
            // 同步推送可以刷新数据，但不能拆掉正在拼音输入的原生编辑控件。
            if (input && document.activeElement === input && host.contains(input)) return;
            composingControl = null;
        }
        const focus = captureFocus(host);
        const ids = visibleIds(), books = visibleBooks();
        const bookId = scopeBook(books), pages = bookPages(bookId);
        if (state.scope === 'current') {
            if (state.lastScopeId && state.lastScopeId !== bookId && !books.some(book => book.id === state.lastScopeId) && hasDraft()) {
                if (!state.confirmDraftCalendar) state.blockedDraftTableId = state.draftTableId || state.lastScopeId;
                state.confirmDraftCalendar = true;
            }
            state.lastScopeId = bookId;
            if (!pages.includes(state.draftTableId) || (!hasDraft() && !state.draftTableExplicit)) { state.draftTableId = defaultTarget(bookId); state.draftTableExplicit = false; }
        } else if (!state.draftTableId || (!hasDraft() && !state.draftTableExplicit)) state.draftTableId = defaultTarget(bookId);
        if ((state.filter === 'upcoming' || state.filter === 'overdue') &&
            (state.tab === 'done' || !deadlineFeatureEnabled(state.filter))) state.filter = 'all';
        const query = state.search.trim().toLocaleLowerCase();
        const scoped = collectEntries(state.scope === 'all' ? ids : pages).filter(function (entry) {
            return !query || (String(entry.todo.text) + '\n' + String(entry.todo.notes||'') + '\n' + entry.tableName).toLocaleLowerCase().indexOf(query) >= 0;
        });
        const doneCount = scoped.filter(function (entry) { return Boolean(entry.todo.done); }).length;
        const activeCount = scoped.length - doneCount;
        const today = todayOrdinal();
        const entries = scoped.filter(function (entry) { return Boolean(entry.todo.done) === (state.tab === 'done'); });
        const shown = entries.filter(function (entry) { return matchesFilter(entry, state.filter, today); });
        const header = element('div', 'task-workspace-header');
        const heading = element('div', 'task-workspace-heading');
        const headingLine = element('div', 'task-workspace-heading-line');
        headingLine.append(createCalendarSelect(books), element('span', 'workspace-subtitle', T('{active} 项未完成 · {done} 项已完成', { active: activeCount, done: doneCount })));
        heading.append(headingLine);
        const tabs = element('div', 'task-workspace-tabs');
        tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', T('待办状态'));
        [['active', T('未完成')], ['done', T('已完成')]].forEach(function (tab) {
            const node = button('task-workspace-tab' + (state.tab === tab[0] ? ' active' : ''), tab[1], function () { state.tab = tab[0]; renderTaskWorkspace(); });
            node.dataset.tab = tab[0]; node.setAttribute('aria-pressed', String(state.tab === tab[0]));
            tabs.appendChild(node);
        });
        header.append(heading, tabs);
        const list = element('div', 'task-workspace-list');
        if (!shown.length) {
            const text = !ids.length ? T('还没有可用的表格。可以在 菜单 → 通用 → 表格 里恢复已归档的表格，或新建一个。')
                : query || state.filter !== 'all' ? T('没有符合条件的待办。')
                : state.tab === 'done' ? T('完成的待办会出现在这里。') : T('还没有待办。在上面写下第一件想做的事吧。');
            list.appendChild(element('p', 'task-workspace-empty', text));
        } else {
            // 当前表格的待办来自不止一页时，在每条下面注明页面。
            const showPage = state.scope !== 'all' && new Set(scoped.map(entry => entry.tableId)).size > 1;
            shown.forEach(function (entry) { list.appendChild(createRow(entry, today, showPage)); });
        }
        const controls = element('div', 'task-workspace-controls');
        controls.append(createFilters(entries, today), createToolbar());
        host.replaceChildren(header, createAddForm(ids, bookId, pages), controls, list);
        restoreFocus(focus);
    }

    window.renderTaskWorkspace = renderTaskWorkspace;
    window.setDeadlineFeature = setDeadlineFeature;
    window.deadlineFeatureEnabled = deadlineFeatureEnabled;
    // 即使启动后一直停留在日历，菜单也应显示持久化后的真实开关状态。
    syncFeatureControls();
})();
