/* Chronicle 的一级导航。沿用原数据与同步模型，只改变查看入口。 */
(function () {
    'use strict';
    const names = { calendar: T('日历'), journal: T('日记'), memos: T('备忘录'), tasks: T('待办'), usage: T('时间轴'), review: T('回顾') };
    let refreshPending = false;
    let reviewRange = '30';

    function switchWorkspace(name, options = {}) {
        if (window.activeWorkspace === 'memos' && name !== 'memos' && !options.memoFlushed) {
            return Promise.resolve(window.ChronicleMemoWorkspace?.beforeLeave() ?? true).then(ok => { if (ok) return switchWorkspace(name, { memoFlushed: true }); });
        }
        if (!Object.hasOwn(names, name)) name = 'calendar';
        // 离开日记工作区时，开着的日记阅读页一起关掉，不盖在别的工作区上。
        if (name !== 'journal' && typeof closeDiaryReader === 'function') closeDiaryReader();
        // 日历“这一天”的展示页同理：去别的工作区时关掉（回顾里打开的那一页，留在回顾时不动）。
        if (name !== 'calendar' && name !== window.activeWorkspace) window.ChronicleCalendarDesktop?.closeReader();
        // 切换的方向（shared/motion.css 据此决定新工作区从哪边淡入）：按顶部导航里的先后，往右边的去是 forward。同一个工作区不改。
        const order = Array.from(document.querySelectorAll('.primary-navigation [data-workspace]'), el => el.dataset.workspace);
        const direction = window.ChronicleMotion?.direction(order.indexOf(window.activeWorkspace), order.indexOf(name));
        if (direction) document.body.dataset.motionDirection = direction;
        window.activeWorkspace = name;
        appStorage.setItem('activeWorkspace', name);
        document.body.dataset.workspace = name;
        document.querySelectorAll('[data-workspace-panel]').forEach(el => {
            el.hidden = el.dataset.workspacePanel !== name;
        });
        document.querySelectorAll('.primary-navigation [data-workspace]').forEach(el => {
            const selected = el.dataset.workspace === name;
            el.classList.toggle('active', selected);
            el.setAttribute('aria-selected', String(selected));
            el.tabIndex = selected ? 0 : -1;
        });
        setContextBar(name);
        window.ChronicleUsageWorkspace?.setVisible(name === 'usage');
        window.ChronicleMemoWorkspace?.setVisible(name === 'memos');
        closeMenu();
        renderTodoPanel();
        renderWorkspace(name);
        // 日记里的图片：切换过去时补传、提前下载缩略图（会联网，所以只在真的切换过去时做，拖动途中先显示出来的那一下不做）。
        if (name === 'journal') prefetchDiaryImages();
        scheduleWindowFit();
    }
    /** 页头行（只有日历显示）里的东西按工作区摆好：日历是月份、搜索、页签。拖动换页把日历先显示出来时也用（scripts/pane-swipe.js）。 */
    function setContextBar(name) {
        if (!Object.hasOwn(names, name)) name = 'calendar';
        document.getElementById('monthYear').hidden = name !== 'calendar';
        document.querySelector('.month-navigation').hidden = name !== 'calendar';
        document.getElementById('calendarTableControls').hidden = name !== 'calendar';
        document.getElementById('calendarSearch').hidden = name !== 'calendar';
        const heading = document.getElementById('workspaceHeading');
        heading.hidden = name === 'calendar';
        heading.textContent = names[name];
        document.querySelector('.workspace-primary-action').textContent = name === 'tasks' ? T('新建待办') : T('写日记');
        document.querySelector('.workspace-primary-action').hidden = name === 'usage' || name === 'memos';
    }
    /** 把某个工作区的内容画成最新的：切换过去时用；拖动换页时，还没打开过的工作区在显示出来之前也先画一遍（scripts/pane-swipe.js）。
     *  只读本机已有的数据、不联网。时间轴和备忘录在自己显示时刷新，不在这里。 */
    function renderWorkspace(name) {
        if (name === 'calendar') renderCalendar();
        if (name === 'journal') renderDiaryList();
        if (name === 'tasks') window.renderTaskWorkspace();
        if (name === 'review') renderReviewWorkspace();
    }

    function workspacePrimaryAction() {
        if (window.activeWorkspace === 'memos') {
            window.ChronicleMemoWorkspace?.newNote();
        } else if (window.activeWorkspace === 'tasks') {
            const input = document.querySelector('.task-draft-text');
            if (input) { input.scrollIntoView({ block: 'nearest' }); input.focus(); }
        } else {
            switchWorkspace('journal');
            openDiaryEditor(null, todayDateKey());
        }
    }

    // 同步和原视图的重绘可能连续触发；合并成一帧，避免重置输入焦点。
    function refreshChronicleWorkspace() {
        if (refreshPending) return;
        refreshPending = true;
        requestAnimationFrame(() => {
            refreshPending = false;
            if (window.activeWorkspace === 'tasks') window.renderTaskWorkspace();
            if (window.activeWorkspace === 'review') renderReviewWorkspace();
        });
    }

    // 数据整理和渲染在 shared/review-timeline.js，与手机端共用；这里只提供桌面端的数据来源和跳转。
    function openReviewEntry(entry) {
        if (entry.kind === 'diary') { switchWorkspace('journal'); openDiaryEntry(entry.id); return; }
        // 日历记录先看那一天的展示页（要去日历再点“跳到这一天”）。旧时间线行可能正好撞上远端归档；归档后不再通过旧入口导航。
        const Calendar = window.ChronicleCalendarDesktop;
        if (!(Calendar ? Calendar.show(entry.tableId, entry.dateKey) : openCalendarCell(entry.tableId, entry.dateKey))) renderReviewWorkspace();
    }
    /** 跳到某个页面的某一天（展示页的“跳到这一天”用）：切到那个月，并把那一格框出来一会儿。页面已归档或不存在时返回 false。 */
    function openCalendarCell(tableId, key) {
        if (!tables[tableId] || tables[tableId].archived === true) return false;
        const parts = key.split('-').map(Number);
        currentDate = new Date(parts[0], parts[1] - 1, 1);
        switchTable(tableId);
        switchWorkspace('calendar');
        const cell = Array.from(document.querySelectorAll('#daysContainer [data-date]')).find(el => el.dataset.date === key);
        if (cell) { cell.scrollIntoView({ block: 'nearest' }); cell.classList.add('review-highlight'); setTimeout(() => cell.classList.remove('review-highlight'), 1800); }
        return true;
    }
    window.openCalendarCell = openCalendarCell;

    function renderReviewWorkspace() {
        const host = document.getElementById('reviewWorkspace'), Review = window.ChronicleReviewTimeline;
        if (!host || !Review) return;
        const doc = loadDiaryDoc();
        const data = Review.collect({ entries: diaryEntries(), tables, range: reviewRange, todayKey: todayDateKey(), describe(entry) {
            const isEvent = Boolean(window.ChronicleDiaryEvents?.isEvent(entry));
            return { isEvent, summary: isEvent ? window.ChronicleDiaryEvents.summarizeEvent(entry, doc)
                : window.ChronicleDiaryMarkdown.summary(window.ChronicleDiaryNative.visibleBody(entry.content), window.ChronicleDiaryNative.detailsForEntry(entry).format, 220) };
        } });
        Review.render(host, { data, range: reviewRange, todayKey: todayDateKey(), open: openReviewEntry,
            onRange(value) { reviewRange = value; renderReviewWorkspace(); },
            onWrite() { switchWorkspace('journal'); openDiaryEditor(null, todayDateKey()); } });
    }

    window.switchWorkspace = switchWorkspace;
    // 拖动换页（scripts/pane-swipe.js）把旁边那一页先显示出来时用。
    window.ChronicleWorkspaceShell = { setContextBar, render: renderWorkspace };
    window.workspacePrimaryAction = workspacePrimaryAction;
    window.refreshChronicleWorkspace = refreshChronicleWorkspace;
    window.renderReviewWorkspace = renderReviewWorkspace;
    document.querySelector('.primary-navigation').addEventListener('keydown', event => {
        const buttons = Array.from(document.querySelectorAll('.primary-navigation [data-workspace]'));
        const index = buttons.indexOf(event.target);
        if (index < 0) return;
        let next;
        if (event.key === 'ArrowRight') next = (index + 1) % buttons.length;
        if (event.key === 'ArrowLeft') next = (index + buttons.length - 1) % buttons.length;
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = buttons.length - 1;
        if (next === undefined) return;
        event.preventDefault();
        switchWorkspace(buttons[next].dataset.workspace);
        buttons[next].focus();
    });
    switchWorkspace(appStorage.getItem('activeWorkspace') || 'calendar');

    // 弹层退场（shared/motion.js）：日期编辑框、快速跳转、当天待办、日记编辑器、图片查看靠内联 display 开关，“偏好与工具”靠 show 类。
    // 关闭时状态照常立即生效，只是多画一小段退场动画。日记阅读页等动态创建的弹层由它们自己登记。
    if (window.ChronicleMotion) {
        document.querySelectorAll('.overlay, .diary-overlay').forEach(overlay => window.ChronicleMotion.watchDisplay(overlay));
        window.ChronicleMotion.watch(document.getElementById('menuDropdown'));
    }
})();
