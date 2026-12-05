/* 电脑：日历里“这一天”的展示页，以及日历页自己的搜索。
 * 展示页的内容和排版在 shared/calendar-reader.js，搜索在 shared/calendar-search.js（都与手机共用）；
 * 这里只说明电脑上的数据在哪、编辑和跳转怎么做：
 * · 点月历里写了内容的格子先看展示页，点“编辑”才打开原来的编辑框；空格子照旧直接编辑；
 * · 搜索框在月份旁边，输入后结果占月历的位置；点一条结果先看展示页，要去那一天再点“跳到这一天”；
 * · 回顾里的日历记录也先看展示页。 */
(function () {
    'use strict';
    const Reader = window.ChronicleCalendarReader, Search = window.ChronicleCalendarSearch;
    if (!Reader) return;
    const $ = id => document.getElementById(id);
    const partsOf = key => String(key).split('-').map(Number);
    let reader = null, panel = null;

    const searching = () => Boolean(panel && panel.keyword());
    const journalLocked = () => Boolean(window.ChronicleJournalSettings?.isLocked?.());
    /** 这一天是不是就在眼前的月历里（同一页、同一个月，而且月历正显示着）。 */
    function shown(target) {
        const [y, m] = partsOf(target.dateKey);
        return window.activeWorkspace === 'calendar' && !searching() && target.tableId === currentTableId && currentDate.getFullYear() === y && currentDate.getMonth() === m - 1;
    }
    /** 把月历翻到那一页、那个月：编辑框和“清空这一天”只认眼前这一页（编辑框是盖在上面的弹层，从回顾里编辑时不用离开回顾）。页面已归档或不存在时返回 false。 */
    function showMonth(target) {
        if (!tables[target.tableId] || tables[target.tableId].archived === true) return false;
        const [y, m] = partsOf(target.dateKey);
        if (target.tableId !== currentTableId) switchTable(target.tableId);
        if (currentDate.getFullYear() !== y || currentDate.getMonth() !== m - 1) { currentDate = new Date(y, m - 1, 1); renderCalendar(); }
        return true;
    }
    /** 打开这一天的编辑框（展示页留在下面，编辑框关掉后回到展示页）。 */
    function edit(target, focusTodos) {
        if (!showMonth(target)) return;
        const [y, m, d] = partsOf(target.dateKey);
        if (focusTodos) openEditorTodos(y, m - 1, d); else window.openEditor(y, m - 1, d);
    }
    /** 跳到日历里的这一天：收起搜索结果，翻到那一页那个月，把那一格框出来一会儿。 */
    function jump(target) {
        if (panel && panel.keyword()) panel.clear();
        return window.openCalendarCell(target.tableId, target.dateKey);
    }
    /** 展示页的“更多”：和格子右键菜单同一组操作（“编辑”已经在展示页上）。 */
    function menu(target) {
        const [y, m, d] = partsOf(target.dateKey), text = String(tables[target.tableId]?.data?.[target.dateKey]?.text || '');
        const diaryCount = (window.getDiaryDateCounts ? getDiaryDateCounts() : {})[target.dateKey] || 0;
        return [
            { label: T('添加当天待办'), action: () => edit(target, true) },
            { label: T('写当天日记'), action: () => { switchWorkspace('journal'); openDiaryEditor(null, target.dateKey); } },
            diaryCount ? { label: T('查看当天日记'), hint: T('{n} 篇', { n: diaryCount }), action: () => window.openDiaryForDate?.(target.dateKey) } : null,
            { label: T('复制文字'), disabled: !text.trim(), action: () => navigator.clipboard?.writeText(text) },
            '-',
            { label: T('清空这一天…'), danger: true, action: () => { if (showMonth(target)) clearCalendarDay(y, m - 1, d); } }
        ];
    }
    function journals(dateKey) {
        if (journalLocked()) return { locked: true, entries: [] };
        const Markdown = window.ChronicleDiaryMarkdown, Native = window.ChronicleDiaryNative;
        const entries = window.ChronicleCalendarJournal?.listForDate(loadDiaryDoc(), dateKey) || [];
        return { locked: false, entries: entries.map(entry => ({ id: entry.id, title: entry.title || (Markdown && Native ? Markdown.summary(Native.visibleBody(entry.content), entry.details?.format, 60) : '') })) };
    }
    async function memos(dateKey) {
        const Memos = window.ChronicleCalendarMemos;
        const list = Memos ? await Memos.load(window.ChronicleMemoAdapter, dateKey) : [];
        return (list || []).map(memo => ({ id: memo.id, title: Memos.titleOf(memo), preview: Memos.preview(memo, 80) }));
    }
    function ensure() {
        if (!reader) reader = Reader.create({
            getTables: () => tables,
            getDoc: () => loadDiaryDoc(),
            journals, loadMemos: memos, isShown: shown,
            onEdit: target => edit(target, false),
            onJump: jump, menu,
            onToggleTodo: (target, id) => updateTodoAtReference({ tableId: target.tableId, dateKey: target.dateKey, id }, 'done'),
            onOpenJournal: id => openDiaryEntry(id),
            // 去备忘录：切换工作区时这一页会自己关掉（见 scripts/workspace.js）。
            onOpenMemo: async id => { await Promise.resolve(switchWorkspace('memos')); await window.ChronicleMemoWorkspace?.open?.(id); },
            onUnlock: () => window.ChronicleJournalSettings.requestUnlock()
        });
        return reader;
    }
    /** 打开某一页某一天的展示页；这一格没有可看的内容时返回 false。 */
    function open(tableId, dateKey) {
        if (!ensure()) return false;
        if (typeof closeMenu === 'function') closeMenu();
        return reader.open({ tableId, dateKey });
    }
    /** 点月历里的一格：写了内容的先看，空的直接编辑。点的是格子里的链接时只打开链接。 */
    function openDay(year, month, day, event) {
        if (event && event.target && event.target.closest && event.target.closest('a')) return;
        const key = `${year}-${month + 1}-${day}`;
        if (Reader.hasContent(dayData[key]) && open(currentTableId, key)) return;
        window.openEditor(year, month, day, event);
    }
    /** 回顾里的日历记录：先看展示页；那一格已经没有内容了就直接跳过去。页面已归档或不存在时返回 false。 */
    function show(tableId, dateKey) {
        if (!tables[tableId] || tables[tableId].archived === true) return false;
        return open(tableId, dateKey) || window.openCalendarCell(tableId, dateKey);
    }

    // ---------- 日历页自己的搜索 ----------
    const input = $('calendarSearchInput'), clear = $('calendarSearchClear'), results = $('calendarSearchResults'), page = $('calendarWorkspace');
    function setSearching(active) {
        if (active === page.classList.contains('is-searching')) return;
        // 结果列表占月历原来的位置，窗口高度不跟着变。
        if (active) results.style.height = Math.max(240, page.offsetHeight) + 'px';
        page.classList.toggle('is-searching', active); results.hidden = !active; clear.hidden = !active;
        if (!active) results.style.height = '';
        if (typeof scheduleWindowFit === 'function') scheduleWindowFit();
    }
    if (Search && Search.panel && input && results && page) {
        panel = Search.panel({ input, host: results, getTables: () => tables,
            onOpen: hit => { if (!open(hit.tableId, hit.dateKey)) jump(hit); },
            onState: state => setSearching(Boolean(state.keyword)) });
        clear.onclick = () => { panel.clear(); input.focus(); };
        input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.value) { event.preventDefault(); event.stopPropagation(); panel.clear(); } });
    }

    window.openCalendarDay = openDay;
    window.ChronicleCalendarDesktop = {
        open, show, openDay,
        isOpen: () => Boolean(reader && reader.isOpen()),
        closeReader() { if (reader) reader.close(); },
        clearSearch() { if (panel && panel.keyword()) panel.clear(); },
        isSearching: searching,
        /** 月历重画之后（保存、勾待办、同步）：展示页和搜索结果跟着更新。 */
        refresh() { if (reader) reader.refresh(); if (searching()) panel.refresh(); },
        /** 编辑框关掉之后：回到展示页，显示最新内容（这一格清空了展示页就自己关掉），键盘焦点也放回展示页。 */
        afterEditor() { if (!reader) return; reader.refresh(); if (reader.isOpen()) reader.focus(); }
    };
})();
