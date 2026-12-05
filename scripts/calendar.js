// ========================================
// 配置和全局变量
// ========================================

// 配置 marked（Markdown 渲染）。
// 这里必须容错：以前这行是直接调用 marked.setOptions()，marked 又是从 CDN 加载的，
// 一旦网络不通就抛异常，整个脚本终止——日历连一个格子都渲染不出来。
// 现在 marked 随程序发布，即便万一缺失也只是退化成纯文本显示。
const hasMarked = typeof marked !== 'undefined' && marked && typeof marked.parse === 'function';
if (hasMarked) {
    marked.setOptions({
        breaks: true,  // 单个换行符即换行
        gfm: true      // 启用GitHub风格的Markdown
    });
} else {
    console.warn('Markdown 渲染库未加载，单元格内容将按纯文本显示');
}

/** 把文本渲染成 HTML；没有 marked 时退化为转义后的纯文本 */
function renderMarkdown(text) {
    if (hasMarked) return marked.parse(text);
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');
}

let currentDate = new Date();
// “今天”旁边的“返回刚才的月份”：按“今天”时记下之前看的月份，规则见 shared/return-jump.js。
const calendarReturn = window.ChronicleReturnJump ? window.ChronicleReturnJump.tracker() : null;
const calendarMonthKey = date => date.getFullYear() + '-' + (date.getMonth() + 1);
let currentEditDay = null;
let dayData = {};
let tempColor = '';
let tempTags = [];
let tagManageMode = false;
let currentTableId = '';
let tables = {};
let customTags = [];

// 表格由若干页面组成（见 shared/calendar-books.js）；currentTableId 是当前页面的 id。
// 每一页都同时有格子内容和当天待办，不再区分“日历页 / 待办页”。
const CalendarBooks = window.ChronicleCalendarBooks;
// 当天编辑框里“当天待办”所属的页面（打开编辑框时的当前页面）。
let editorTodoTableId = '';
// 下方待办区当前分页：'active' 未完成 / 'done' 已完成
let todoTab = 'active';
// 待办的筛选（all / urgent / important）与排序（default / deadline / created）。
// 这两个只影响本机的查看方式，属于设备本地设置，不参与同步。
let todoFilter = 'all';
let todoSort = 'default';
let currentTodoEditDate = null;
let currentTodoEditTableId = null;

// ========================================
// 持久化存储适配层
// 优先把数据保存到「程序所在目录」的 JSON 文件（每个程序副本各自独立、互不干扰）；
// 非 Electron 环境（如直接用浏览器打开 index.html）则回退到 localStorage。
// 对外暴露与 localStorage 相同的 getItem / setItem / removeItem 接口。
// ========================================
const appStorage = (function () {
    const browserStore = window['localStorage'];

    let fs = null;
    let dataFile = null;

    // 仅在 Electron 环境下启用「文件存储」
    try {
        if (window.require) {
            fs = window.require('fs');
            const path = window.require('path');
            const { ipcRenderer } = window.require('electron');
            const dir = ipcRenderer.sendSync('get-data-dir');
            if (dir) {
                dataFile = path.join(dir, 'calendar_storage.json');
            }
        }
    } catch (e) {
        fs = null;
        dataFile = null;
    }

    if (fs && dataFile && window.ChronicleDesktopStorage) return window.ChronicleDesktopStorage.create({ fs, dataFile, browserStore });

    // 文件模式：内存缓存 + 同步落盘
    if (fs && dataFile) {
        let cache = {};

        // 读取已存在的数据文件
        try {
            if (fs.existsSync(dataFile)) {
                cache = JSON.parse(fs.readFileSync(dataFile, 'utf8')) || {};
            }
        } catch (e) {
            cache = {};
        }

        const flush = () => {
            try {
                fs.writeFileSync(dataFile, JSON.stringify(cache), 'utf8');
            } catch (e) {
                console.error('保存数据失败：', e);
            }
        };

        // 首次迁移：数据文件还没有日历数据，但旧的 localStorage 里有，则自动搬过来
        try {
            if (!cache.calendarTables && browserStore && browserStore.getItem('calendarTables')) {
                ['calendarTables', 'currentTableId', 'globalFontSize', 'widgetOpacity', 'cellAspectRatio', 'customTags']
                    .forEach((k) => {
                        const v = browserStore.getItem(k);
                        if (v !== null) cache[k] = v;
                    });
                flush();
            }
        } catch (e) { /* 迁移失败不影响正常使用 */ }

        return {
            mode: 'file',
            path: dataFile,
            getItem(key) {
                return Object.prototype.hasOwnProperty.call(cache, key) ? cache[key] : null;
            },
            setItem(key, value) {
                cache[key] = String(value);
                flush();
            },
            removeItem(key) {
                delete cache[key];
                flush();
            }
        };
    }

    // Browser previews use the same change/revision contract.
    const revisions = new Map();
    return {
        mode: 'localStorage',
        getItem(key) { return browserStore.getItem(key); },
        setItem(key, value) { const text=String(value);if(browserStore.getItem(key)===text)return false;browserStore.setItem(key,text);revisions.set(key,(revisions.get(key)||0)+1);return true; },
        removeItem(key) { if(browserStore.getItem(key)===null)return false;browserStore.removeItem(key);revisions.set(key,(revisions.get(key)||0)+1);return true; },
        batch(action) { return action(); },
        getRevision(key) { return revisions.get(key)||0; }
    };
})();

// ========================================
// 数据存储管理
// ========================================

/**
 * 新建一个空表格。
 * data     —— 日历页单元格内容
 * todoData —— 按日期存放的当天待办（显示在日期格里）
 * todos    —— 日历下方待办区里的普通待办（不带日期）
 */
function createEmptyTable(name) {
    return { name: name, data: {}, todoData: {}, todos: [] };
}

/**
 * 补齐旧数据缺失的字段，保证新老数据都能正常使用。
 */
function normalizeTables(sourceTables) {
    Object.values(sourceTables || {}).forEach((table) => {
        if (!table) return;
        if (!table.data || typeof table.data !== 'object') table.data = {};
        if (!table.todoData || typeof table.todoData !== 'object') table.todoData = {};
        if (!Array.isArray(table.todos)) table.todos = [];

        // 清理无效的待办事项，并补齐缺失的 id
        Object.keys(table.todoData).forEach((dateKey) => {
            const items = normalizeTodoList(table.todoData[dateKey]);
            if (items.length > 0) {
                table.todoData[dateKey] = items;
            } else {
                delete table.todoData[dateKey];
            }
        });
        table.todos = normalizeTodoList(table.todos);
    });
}

/**
 * 规范化待办事项列表：去掉空项，补齐 id 与完成状态。
 */
function normalizeTodoList(items) {
    if (!Array.isArray(items)) return [];

    return items
        .map((item) => {
            if (!item) return null;
            const text = String(item.text || '').trim();
            if (!text) return null;
            const id = item.id || createTodoId();
            return {
                id: id,
                text: text,
                ...(Object.hasOwn(item,'notes')?{notes:String(item.notes||''),notesUpdatedAt:Number(item.notesUpdatedAt)||0}:{}),
                ...(window.CalendarSyncModel?.normalizeTodoImages?.(item)||{}),
                done: Boolean(item.done),
                urgent: Boolean(item.urgent),
                important: Boolean(item.important),
                // 旧数据没有创建时间，但 id 里带着，能还原出来
                createdAt: Number(item.createdAt) || createdAtFromTodoId(id)
            };
        })
        .filter(Boolean);
}

function createTodoId() {
    return 'todo_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

/** id 里藏着创建时刻，用于给旧数据补上创建时间 */
function createdAtFromTodoId(id) {
    const model = window.CalendarSyncModel;
    return model && model.createdAtFromId ? model.createdAtFromId(id) : 0;
}

/** 新建一条待办 */
function createTodoItem(text) {
    return {
        id: createTodoId(),
        text: text,
        done: false,
        urgent: false,
        important: false,
        createdAt: Date.now()
    };
}

/**
 * 当前表格的待办数据访问器（统一走这里，避免持有失效的引用）
 */
function visibleTableIds() {
    return Object.keys(tables).filter((id) => tables[id] && tables[id].archived !== true);
}

function ensureCurrentVisibleTable() {
    const previous = currentTableId;
    if (!tables[currentTableId] || tables[currentTableId].archived === true) {
        currentTableId = visibleTableIds()[0] || '';
    }
    dayData = currentTableId ? tables[currentTableId].data : {};
    if (previous !== currentTableId) saveCurrentTableId();
}

function getCurrentTable() {
    return tables[currentTableId];
}

function getDayTodoMap() {
    const table = getCurrentTable();
    if (!table) return {};
    if (!table.todoData) table.todoData = {};
    return table.todoData;
}

function getDayTodos(dateKey) {
    return getDayTodoMap()[dateKey] || [];
}

function getPlainTodos() {
    const table = getCurrentTable();
    if (!table) return [];
    if (!Array.isArray(table.todos)) table.todos = [];
    return table.todos;
}

/**
 * 加载表格列表
 */
function loadTables() {
    // 数据库存储可以直接给出对象，省去“拼成整段文本再解析”；其他存储方式仍走文本。
    const stored = typeof appStorage.getDocument === 'function' ? appStorage.getDocument('calendarTables') : undefined;
    if (stored !== undefined) {
        if (stored) tables = stored;
    } else {
        const savedTables = appStorage.getItem('calendarTables');
        if (savedTables) tables = JSON.parse(savedTables);
    }

    normalizeTables(tables);

    // 如果没有表格，创建一个默认表格
    if (Object.keys(tables).length === 0) {
        const defaultId = 'table_' + Date.now();
        tables[defaultId] = createEmptyTable(T('默认表格'));
        currentTableId = defaultId;
        saveTables();
        saveCurrentTableId();
    }
    
    // 加载上次使用的表格
    if (!currentTableId) {
        const lastTableId = appStorage.getItem('currentTableId');
        if (lastTableId && tables[lastTableId] && tables[lastTableId].archived !== true) {
            currentTableId = lastTableId;
        } else {
            currentTableId = visibleTableIds()[0] || '';
        }
    }
    
    // 归档表保留数据，但不作为当前可见表格。
    ensureCurrentVisibleTable();
    renderTableTabs();
}

/**
 * 保存表格列表
 */
function saveTables() {
    // 数据库存储按记录比较，只写变了的行；不必先把全部表格转成一整段文本。
    if (typeof appStorage.setDocument === 'function') appStorage.setDocument('calendarTables', tables);
    else appStorage.setItem('calendarTables', JSON.stringify(tables));
}

/**
 * 保存当前表格数据
 */
function saveData() {
    if (currentTableId && tables[currentTableId]) {
        tables[currentTableId].data = dayData;
        saveTables();
    }
}

/**
 * 保存当前表格ID
 */
function saveCurrentTableId() {
    appStorage.setItem('currentTableId', currentTableId);
}

/**
 * 规范化标签名称：去除多余空白，并限制长度。
 */
function normalizeTagName(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 20);
}

/**
 * 标签列表去空、去重，并保留用户定义的顺序。
 */
function normalizeTagList(tags) {
    if (!Array.isArray(tags)) return [];

    const result = [];
    const seen = new Set();
    tags.forEach((tag) => {
        const name = normalizeTagName(tag);
        const key = name.toLocaleLowerCase();
        if (name && !seen.has(key)) {
            seen.add(key);
            result.push(name);
        }
    });
    return result;
}

/**
 * 从所有表格的日期数据中收集已使用的标签，兼容旧数据或外部导入。
 */
function collectTagsFromTables(sourceTables) {
    const tags = [];
    Object.values(sourceTables || {}).forEach((table) => {
        Object.values((table && table.data) || {}).forEach((data) => {
            if (data && Array.isArray(data.tags)) {
                tags.push(...data.tags);
            }
        });
    });
    return normalizeTagList(tags);
}

/**
 * 加载并保存全局自定义标签库。
 */
function loadCustomTags() {
    let savedTags = [];
    try {
        savedTags = JSON.parse(appStorage.getItem('customTags') || '[]');
    } catch (error) {
        savedTags = [];
    }

    customTags = normalizeTagList([
        ...normalizeTagList(savedTags),
        ...collectTagsFromTables(tables)
    ]);
    saveCustomTags();
}

function saveCustomTags() {
    appStorage.setItem('customTags', JSON.stringify(customTags));
}

// ========================================
// 日历渲染
// ========================================

/**
 * 渲染日历
 */
function renderCalendar() {
    if (window.refreshChronicleWorkspace) window.refreshChronicleWorkspace();
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    
    document.getElementById('monthYear').textContent = T('{y}年 {m|month}月', { y: year, m: month + 1 });
    renderCalendarReturn();
    
    const daysContainer = document.getElementById('daysContainer');
    if (!getCurrentTable()) {
        daysContainer.innerHTML = '';
        const message = document.createElement('p');
        message.className = 'archive-empty';
        message.style.gridColumn = '1 / -1';
        message.textContent = T('没有未归档的表格。可在菜单 → 通用 → 表格中恢复或新建。');
        daysContainer.appendChild(message);
        scheduleWindowFit();
        return;
    }
    fillCalendarMonth(daysContainer, year, month);

    // 编辑框开着时，同步或别处的改动也要刷新里面的“当天待办”。
    if (editorTodoTableId) renderEditorTodos();
    // 开着的“这一天”展示页、日历搜索结果跟着更新。
    window.ChronicleCalendarDesktop?.refresh();
    scheduleWindowFit();
}

/**
 * 把当前页面某一个月的格子画进 daysContainer（先清空）。
 * renderCalendar 画眼前的这个月；拖动翻月时旁边那个月也用它画在一份临时的月历里（calendarMonthSlide）。
 */
function fillCalendarMonth(daysContainer, year, month) {
    daysContainer.innerHTML = '';
    const firstDay = new Date(year, month, 1).getDay();
    // 每周从周日开始（第一列周日、最后一列周六），getDay() 本来就是 0=周日。
    const firstDayAdjusted = firstDay;
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    // 添加空白格子
    for (let i = 0; i < firstDayAdjusted; i++) {
        const emptyDiv = document.createElement('div');
        emptyDiv.className = 'day empty';
        daysContainer.appendChild(emptyDiv);
    }
    
    // 哪些日期写过日记，用于在格子上打点
    const diaryCounts = window.getDiaryDateCounts ? getDiaryDateCounts() : {};

    // 添加日期格子
    for (let day = 1; day <= daysInMonth; day++) {
        const dayDiv = document.createElement('div');
        dayDiv.className = 'day';
        // 周六、周日：格子默认带一点浅色底（标了颜色的格子仍按所标颜色）。
        const weekday = new Date(year, month, day).getDay();
        if (weekday === 0 || weekday === 6) dayDiv.classList.add('weekend');
        const today = new Date();
        if (year === today.getFullYear() && month === today.getMonth() && day === today.getDate()) {
            dayDiv.classList.add('today');
            dayDiv.setAttribute('aria-current', 'date');
        }
        
        const key = `${year}-${month + 1}-${day}`;
        dayDiv.dataset.date = key;

        const data = dayData[key] || { color: '', text: '', fontSize: undefined };
        
        if (data.color) {
            dayDiv.classList.add(data.color);
        }
        
        const dayNumber = document.createElement('div');
        dayNumber.className = 'day-number';
        dayNumber.textContent = day;
        dayDiv.appendChild(dayNumber);

        const cellTags = normalizeTagList(data.tags);
        if (cellTags.length > 0) {
            const tagsContainer = document.createElement('div');
            tagsContainer.className = 'day-tags';
            tagsContainer.title = ChronicleI18n.list(cellTags);

            const visibleTags = cellTags.slice(0, 3);
            visibleTags.forEach((tag) => {
                const tagElement = document.createElement('span');
                tagElement.className = 'day-tag';
                tagElement.textContent = tag;
                tagsContainer.appendChild(tagElement);
            });

            if (cellTags.length > visibleTags.length) {
                const moreElement = document.createElement('span');
                moreElement.className = 'day-tag day-tag-more';
                moreElement.textContent = `+${cellTags.length - visibleTags.length}`;
                tagsContainer.appendChild(moreElement);
            }

            dayDiv.appendChild(tagsContainer);
        }
        
        if (data.text) {
            const dayText = document.createElement('div');
            dayText.className = 'day-text';
            // 关联了日记的格子，文字里可能有日记正文里插入的图片：格子里写作“[图片]”（原文不改）。
            // 预处理：将Markdown链接中的空格编码，使其能被正确解析
            let processedText = data.text.replace(/!\[(?:[^\]\\\n]|\\.)*\]\(chronicle-asset:[A-Za-z0-9][A-Za-z0-9_-]{0,180}\)/g, () => T('[图片]')).replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, text, url) => {
                // 将URL中的空格替换为 %20
                const encodedUrl = url.replace(/ /g, '%20');
                return `[${text}](${encodedUrl})`;
            });
            // 使用marked库将Markdown转换为HTML（缺库时退化为纯文本）
            let html = renderMarkdown(processedText);
            // 在每个<br>后面添加额外的间距
            html = html.replace(/<br>/g, '<br><span class="line-spacer"></span>');
            // 给所有链接添加在新窗口打开的属性和自定义预览属性
            html = html.replace(/<a href="([^"]+)"([^>]*)>/g, (match, url, rest) => {
                // 尝试解码URL，如果解码失败则使用原URL
                let decodedUrl = url;
                try {
                    decodedUrl = decodeURIComponent(url);
                } catch (e) {
                    decodedUrl = url;
                }
                return `<a href="${url}" target="_blank" rel="noopener noreferrer" data-link-preview="${decodedUrl}"${rest}>`;
            });
            dayText.innerHTML = html;
            // 只有当单元格有明确设置的字体大小时才使用内联样式
            // 否则使用全局字体大小（通过CSS变量--global-font-size）
            if (data.fontSize !== undefined) {
                dayText.style.fontSize = data.fontSize + 'px';
            }
            // 如果没有设置fontSize，则依赖CSS的var(--global-font-size)
            dayDiv.appendChild(dayText);
        }

        // 当天待办（原“待办页”的内容）显示在文字下方，可直接勾选。
        renderDayTodoCell(dayDiv, key);
        if (data.text && getDayTodos(key).length) dayDiv.classList.add('has-text-and-todos');
        
        // 这天写过日记就打个点，点它直接进日记
        const diaryCount = diaryCounts[key];
        if (diaryCount) {
            const dot = document.createElement('span');
            dot.className = 'diary-dot';
            dot.textContent = diaryCount > 1 ? diaryCount : '';
            dot.title = T('这天有 {n} 条记录', { n: diaryCount });
            dot.onclick = (event) => {
                event.stopPropagation();
                if (window.openDiaryForDate) openDiaryForDate(key);
            };
            dayDiv.appendChild(dot);
        }

        // 写了内容的格子先看展示页，空格子直接编辑（scripts/calendar-reader.js）。
        dayDiv.onclick = (e) => window.openCalendarDay ? window.openCalendarDay(year, month, day, e) : openEditor(year, month, day, e);
        window.ChronicleContextMenu?.bind(dayDiv, () => calendarDayMenu(year, month, day), { label: T('日期操作') });
        
        daysContainer.appendChild(dayDiv);
    }
    
    // 添加月末的空白格子，使其填充满整个网格（7列的倍数）
    const totalCells = firstDayAdjusted + daysInMonth;
    const remainingCells = totalCells % 7;
    if (remainingCells !== 0) {
        const emptyCellsAtEnd = 7 - remainingCells;
        for (let i = 0; i < emptyCellsAtEnd; i++) {
            const emptyDiv = document.createElement('div');
            emptyDiv.className = 'day empty';
            daysContainer.appendChild(emptyDiv);
        }
    }
}

/**
 * 拖动翻月（scripts/pane-swipe.js 在日历页先问这里）：direction 1 是下一个月，-1 是上一个月。
 * 规则（用户 2026-12-03）：往前总是上一个月；往后，眼前的月份还没到本月时是下一个月，已经是本月（或更晚）就不翻月——
 * 交给外面换到下一个页面（日记）。搜索结果占着月历的位置时不翻月。
 * 返回 shared/pane-swipe.js 要的“目标”：旁边那个月先画在一份临时的月历里，盖在原来的位置上，跟着手滑进来；
 * 滑到位后才真的翻月（renderCalendar），临时的那份拿掉。
 */
function calendarMonthSlide(direction) {
    const grid = document.getElementById('daysContainer'), page = document.getElementById('calendarWorkspace');
    if (!grid || !page || page.hidden || !getCurrentTable() || page.classList.contains('is-searching')) return null;
    const today = new Date(), shown = currentDate.getFullYear() * 12 + currentDate.getMonth();
    if (direction > 0 && shown >= today.getFullYear() * 12 + today.getMonth()) return null;
    const next = new Date(currentDate.getFullYear(), currentDate.getMonth() + (direction > 0 ? 1 : -1), 1);
    const shownKey = calendarMonthKey(currentDate) + '|' + currentTableId;
    let ghost = null;
    return {
        key: 'month:' + calendarMonthKey(next),
        // 两个月之间留一点空，不贴在一起。
        width: page.clientWidth + 24,
        from: [grid],
        enter() {
            ghost = document.createElement('div');
            ghost.className = 'days calendar-month-peer';
            ghost.setAttribute('aria-hidden', 'true');
            // 刚点过“上个月 / 下个月”的那一下淡入还没播完的话先停掉，不然它会盖住跟手的位移。
            grid.classList.remove('calendar-month-enter');
            fillCalendarMonth(ghost, next.getFullYear(), next.getMonth());
            // 格子的比例是写在月历上的样式变量（菜单里的“格子比例”）：临时的那份要和它一样。
            ghost.style.cssText = grid.style.cssText; ghost.style.transform = ''; ghost.style.willChange = ''; ghost.style.transition = '';
            ghost.style.left = grid.offsetLeft + 'px'; ghost.style.top = grid.offsetTop + 'px'; ghost.style.width = grid.offsetWidth + 'px';
            // 手动窗口高度时月历占满剩下的高度（格子随之伸缩）：临时的那份和它一样高。
            if (document.body.classList.contains('window-height-manual')) ghost.style.height = grid.offsetHeight + 'px';
            page.classList.add('is-month-sliding');
            page.appendChild(ghost);
            return [ghost];
        },
        leave() { if (ghost) ghost.remove(); ghost = null; page.classList.remove('is-month-sliding'); },
        // 滑到位之前别处已经翻了月、换了页面（比如点了“今天”）：以那一次为准，这一次不算。
        commit() { if (calendarMonthKey(currentDate) + '|' + currentTableId !== shownKey) return false; currentDate = next; renderCalendar(); return true; }
    };
}
window.calendarMonthSlide = calendarMonthSlide;

/**
 * 上一个月
 */
function prevMonth() {
    currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1);
    renderCalendar();
    animateCalendarTransition('prev');
}

/**
 * 下一个月
 */
function nextMonth() {
    currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
    renderCalendar();
    animateCalendarTransition('next');
}

// ========================================
// 编辑器功能
// ========================================

/**
 * 打开编辑器
 */
function openEditor(year, month, day, event) {
    // 如果点击的是超链接，不打开编辑器
    if (event && event.target && event.target.tagName === 'A') {
        return;
    }
    
    currentEditDay = `${year}-${month + 1}-${day}`;
    const data = dayData[currentEditDay] || { color: '', text: '', tags: [], fontSize: undefined };
    // 标题直接写出日期；今年省略年份。
    const editTitle = document.getElementById('editDateTitle');
    const titleDate = { y: year, m: month + 1, d: day, w: new Date(year, month, day).getDay() };
    if (editTitle) editTitle.textContent = year === new Date().getFullYear() ? T('{m|month}月{d}日 周{w|weekday}', titleDate) : T('{y}年{m|month}月{d}日 周{w|weekday}', titleDate);
    
    // 设置临时颜色为当前颜色
    tempColor = data.color;
    tempTags = normalizeTagList(data.tags);
    
    // 获取当前全局字体大小
    const globalFontSize = window.ChronicleFonts?.get().calendar ?? parseInt(appStorage.getItem('globalFontSize') || '15');
    // 如果单元格没有特定字体大小，使用全局字体大小
    const cellFontSize = (data.fontSize !== undefined) ? data.fontSize : globalFontSize;
    
    // 设置文字和字体大小
    document.getElementById('textInput').value = data.text;
    document.getElementById('fontSizeSlider').value = cellFontSize;
    document.getElementById('fontSizeValue').textContent = cellFontSize + 'px';
    
    const overlay = document.getElementById('editOverlay');
    
    overlay.style.display = 'grid';
    
    // 更新颜色选项的选中状态
    updateColorSelection(tempColor);
    // 默认收起管理选项；还没有任何标签时自动展开，便于直接新建
    tagManageMode = customTags.length === 0;
    renderTagSelector();
    document.getElementById('tagNameInput').value = '';

    editorTodoTableId = currentTableId;
    const todoInput = document.getElementById('calendarDayTodoInput');
    if (todoInput) todoInput.value = '';
    renderEditorTodos();
    // 只记待办的页面（例如“待办”页）打开时直接把光标放进“添加当天待办”。
    const page = getCurrentTable();
    const todoPage = page && !data.text && Object.keys(page.data || {}).length === 0 && Object.keys(page.todoData || {}).length > 0;
    (todoPage && todoInput ? todoInput : document.getElementById('textInput')).focus({ preventScroll: true });
}

/** 编辑框里的“当天待办”：勾选、添加、删除立即保存，与编辑框的“保存/取消”无关。 */
function renderEditorTodos() {
    const list = document.getElementById('calendarDayTodoList');
    if (!list) return;
    list.replaceChildren();
    const table = tables[editorTodoTableId];
    const todos = table && table.archived !== true && currentEditDay ? ((table.todoData || {})[currentEditDay] || []) : [];
    if (!todos.length) {
        const empty = document.createElement('p');
        empty.className = 'todo-empty-state calendar-day-todo-empty';
        empty.textContent = T('这一天还没有待办');
        list.appendChild(empty);
        return;
    }
    todos.forEach((todo) => {
        const reference = { tableId: editorTodoTableId, dateKey: currentEditDay, id: todo.id };
        list.appendChild(createTodoItemElement(todo, {
            onToggle: () => updateTodoAtReference(reference, 'done', !todo.done),
            onDelete: () => updateTodoAtReference(reference, 'delete'),
            onEdit: () => openTaskEditor(reference),
            onFlag: flag => updateTodoAtReference(reference, flag, !todo[flag])
        }));
    });
}

function addEditorTodo() {
    const input = document.getElementById('calendarDayTodoInput');
    if (!input) return;
    const text = input.value.trim(), table = tables[editorTodoTableId];
    if (!text || !currentEditDay || !table || table.archived === true) { input.focus(); return; }
    const map = table.todoData || (table.todoData = {});
    if (!Array.isArray(map[currentEditDay])) map[currentEditDay] = [];
    map[currentEditDay].push(createTodoItem(text));
    input.value = '';
    saveTables();
    renderCalendar();
    renderTodoPanel();
    input.focus();
}

function handleEditorTodoKeydown(event) {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        addEditorTodo();
    }
}

/** “详细添加”：用待办编辑器（说明、图片、紧急/重要）新建当天待办。 */
function openEditorTaskDetails() {
    const input = document.getElementById('calendarDayTodoInput'), text = input ? input.value : '';
    if (!editorTodoTableId || !currentEditDay) return;
    openNewTaskEditor(editorTodoTableId, currentEditDay, { text, onSaved: () => { if (input && input.value === text) input.value = ''; } });
}

/** 打开某天的编辑框并把光标放进“添加当天待办”。 */
function openEditorTodos(year, month, day) {
    window.openEditor(year, month, day);
    document.getElementById('calendarDayTodoInput')?.focus({ preventScroll: true });
}

/**
 * 选择颜色
 */
function selectColorInEdit(color) {
    tempColor = color;
    updateColorSelection(color);
}

/**
 * 更新颜色选择状态
 */
function updateColorSelection(color) {
    // 移除所有选中状态
    document.querySelectorAll('.color-option').forEach(option => {
        if (option.classList.contains('white')) {
            option.style.border = '3px solid #dee2e6';
        } else {
            option.style.border = '3px solid transparent';
        }
    });
    
    // 添加选中状态
    const colorClass = color === '' ? 'white' : color;
    const selectedOption = document.querySelector(`.color-option.${colorClass}`);
    if (selectedOption) {
        selectedOption.style.border = '3px solid #333';
    }
}

/**
 * 渲染标签选择器。
 */
function renderTagSelector() {
    const container = document.getElementById('customTagOptions');
    if (!container) return;

    container.innerHTML = '';

    const section = document.getElementById('tagEditorSection');
    if (section) {
        section.classList.toggle('manage-mode', tagManageMode);
    }
    const toggleButton = document.getElementById('tagManageToggle');
    if (toggleButton) {
        toggleButton.textContent = tagManageMode ? T('完成') : T('管理');
        toggleButton.title = tagManageMode ? T('收起管理选项') : T('新建、重命名或删除标签');
    }

    if (customTags.length === 0) {
        const emptyState = document.createElement('div');
        emptyState.className = 'tag-empty-state';
        emptyState.textContent = tagManageMode ? T('暂无标签，请在右侧新建') : T('暂无标签，点“管理”新建');
        container.appendChild(emptyState);
        return;
    }

    customTags.forEach((tag) => {
        const selected = tempTags.includes(tag);
        const option = document.createElement('div');
        option.className = 'tag-option' + (selected ? ' selected' : '');
        option.setAttribute('role', 'button');
        option.setAttribute('tabindex', '0');
        option.setAttribute('aria-pressed', selected ? 'true' : 'false');
        option.onclick = () => toggleTagInEdit(tag);
        option.onkeydown = (event) => {
            if (event.target === option && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                toggleTagInEdit(tag);
            }
        };

        const name = document.createElement('span');
        name.className = 'tag-option-name';
        name.textContent = tag;
        option.appendChild(name);

        // 重命名与删除属于管理操作，只在展开管理模式后显示
        if (tagManageMode) {
            name.ondblclick = (event) => {
                event.stopPropagation();
                startEditingTagName(tag, name);
            };

            const renameButton = document.createElement('button');
            renameButton.type = 'button';
            renameButton.className = 'tag-rename-btn';
            renameButton.textContent = '✏️';
            renameButton.title = T('重命名此标签');
            renameButton.setAttribute('aria-label', T('重命名标签 {tag}', { tag }));
            renameButton.onclick = (event) => {
                event.stopPropagation();
                startEditingTagName(tag, name);
            };
            option.appendChild(renameButton);

            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.className = 'tag-delete-btn';
            deleteButton.textContent = '×';
            deleteButton.title = T('删除此标签');
            deleteButton.setAttribute('aria-label', T('删除标签 {tag}', { tag }));
            deleteButton.onclick = (event) => {
                event.stopPropagation();
                deleteCustomTag(tag);
            };
            option.appendChild(deleteButton);
        }

        container.appendChild(option);
    });
}

/**
 * 展开或收起标签管理选项。
 */
function toggleTagManageMode() {
    tagManageMode = !tagManageMode;
    renderTagSelector();

    if (tagManageMode) {
        const input = document.getElementById('tagNameInput');
        if (input) input.focus();
    }
}

/**
 * 就地编辑标签名称：回车或失焦保存，Esc 取消。
 */
function startEditingTagName(tag, nameSpan) {
    const parent = nameSpan.parentElement;
    if (!parent || parent.querySelector('.tag-rename-input')) return;

    const input = document.createElement('input');
    input.type = 'text';
    input.value = tag;
    input.maxLength = 20;
    input.className = 'tag-rename-input';
    input.onclick = (event) => event.stopPropagation();
    input.ondblclick = (event) => event.stopPropagation();

    parent.replaceChild(input, nameSpan);
    input.focus();
    input.select();

    let finished = false;
    const finishEditing = () => {
        if (finished) return;
        finished = true;
        renameCustomTag(tag, input.value);
    };

    input.onblur = finishEditing;
    input.onkeydown = (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
            event.preventDefault();
            finishEditing();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            finished = true;
            renderTagSelector();
        }
    };
}

/**
 * 重命名标签，并同步更新所有表格中已使用该标签的日期。
 */
function renameCustomTag(oldTag, newValue) {
    const newTag = normalizeTagName(newValue);

    if (!newTag || newTag === oldTag) {
        renderTagSelector();
        return;
    }

    const conflictTag = customTags.find(
        (item) => item !== oldTag && item.toLocaleLowerCase() === newTag.toLocaleLowerCase()
    );
    if (conflictTag) {
        alert(T('标签“{tag}”已存在，请换一个名称。', { tag: conflictTag }));
        renderTagSelector();
        return;
    }

    customTags = customTags.map((item) => (item === oldTag ? newTag : item));
    tempTags = normalizeTagList(tempTags.map((item) => (item === oldTag ? newTag : item)));

    Object.values(tables).forEach((table) => {
        Object.values((table && table.data) || {}).forEach((data) => {
            if (!data || !Array.isArray(data.tags)) return;

            const updatedTags = normalizeTagList(
                data.tags.map((item) => (normalizeTagName(item) === oldTag ? newTag : item))
            );
            if (updatedTags.length > 0) {
                data.tags = updatedTags;
            } else {
                delete data.tags;
            }
        });
    });

    saveCustomTags();
    saveTables();
    renderTagSelector();
    renderCalendar();
}

/**
 * 为当前日期选择或取消一个标签。
 */
function toggleTagInEdit(tag) {
    if (tempTags.includes(tag)) {
        tempTags = tempTags.filter((item) => item !== tag);
    } else {
        tempTags.push(tag);
    }
    renderTagSelector();
}

/**
 * 新建自定义标签；新建后自动选中到当前日期。
 */
function addCustomTag() {
    const input = document.getElementById('tagNameInput');
    const tagName = normalizeTagName(input.value);
    if (!tagName) {
        input.focus();
        return;
    }

    const existingTag = customTags.find(
        (tag) => tag.toLocaleLowerCase() === tagName.toLocaleLowerCase()
    );
    const finalTagName = existingTag || tagName;

    if (!existingTag) {
        customTags.push(finalTagName);
        saveCustomTags();
    }
    if (!tempTags.includes(finalTagName)) {
        tempTags.push(finalTagName);
    }

    input.value = '';
    renderTagSelector();
    input.focus();
}

function handleTagInputKeydown(event) {
    if (event.key === 'Enter') {
        event.preventDefault();
        addCustomTag();
    }
}

/**
 * 删除标签定义，同时从所有日期中移除该标签。
 */
function deleteCustomTag(tag) {
    let usedCount = 0;
    Object.values(tables).forEach((table) => {
        Object.values((table && table.data) || {}).forEach((data) => {
            if (data && normalizeTagList(data.tags).includes(tag)) {
                usedCount++;
            }
        });
    });

    const usageText = usedCount > 0
        ? '\n' + T('该标签已用于 {n} 个日期，删除后会从这些日期中一并移除。', { n: usedCount })
        : '';
    if (!confirm(T('确定删除标签“{tag}”吗？', { tag }) + usageText)) {
        return;
    }

    customTags = customTags.filter((item) => item !== tag);
    tempTags = tempTags.filter((item) => item !== tag);

    Object.values(tables).forEach((table) => {
        Object.values((table && table.data) || {}).forEach((data) => {
            if (!data || !Array.isArray(data.tags)) return;

            const remainingTags = normalizeTagList(data.tags)
                .filter((item) => item !== tag);
            if (remainingTags.length > 0) {
                data.tags = remainingTags;
            } else {
                delete data.tags;
            }
        });
    });

    saveCustomTags();
    saveTables();
    renderTagSelector();
    renderCalendar();
}

/**
 * 保存编辑
 */
function saveEdit() {
    const text = document.getElementById('textInput').value;
    const fontSize = parseInt(document.getElementById('fontSizeSlider').value);
    const globalFontSize = window.ChronicleFonts?.get().calendar ?? parseInt(appStorage.getItem('globalFontSize') || '15');
    
    if (!dayData[currentEditDay]) {
        dayData[currentEditDay] = { color: '', text: '', tags: [], fontSize: undefined };
    }
    dayData[currentEditDay].color = tempColor;
    dayData[currentEditDay].text = text;
    if (tempTags.length > 0) {
        dayData[currentEditDay].tags = normalizeTagList(tempTags);
    } else {
        delete dayData[currentEditDay].tags;
    }
    // 只有当字体大小与全局字体大小不同时才保存
    if (fontSize !== globalFontSize) {
        dayData[currentEditDay].fontSize = fontSize;
    } else {
        // 如果相同，删除fontSize属性，使用全局字体大小
        delete dayData[currentEditDay].fontSize;
    }
    saveData();
    closeEditor();
    renderCalendar();
}

/**
 * 关闭编辑器
 */
function closeEditor() {
    document.getElementById('editOverlay').style.display = 'none';
    currentEditDay = null;
    editorTodoTableId = '';
    tempColor = '';
    tempTags = [];
    // 从展示页进的编辑框：关掉后回到展示页，显示最新内容（这一格清空了就关掉展示页）。
    window.ChronicleCalendarDesktop?.afterEditor();
}

/**
 * 应用Markdown格式
 */
function applyFormat(format) {
    const textarea = document.getElementById('textInput');
    let start = textarea.selectionStart;
    let end = textarea.selectionEnd;
    const fullText = textarea.value;
    let selectedText = fullText.substring(start, end);
    
    // 如果没有选中文字，则选中光标所在的整行
    if (selectedText === '') {
        // 找到光标所在行的开始位置
        let lineStart = start;
        while (lineStart > 0 && fullText[lineStart - 1] !== '\n') {
            lineStart--;
        }
        // 找到光标所在行的结束位置
        let lineEnd = end;
        while (lineEnd < fullText.length && fullText[lineEnd] !== '\n') {
            lineEnd++;
        }
        
        // 如果整行都是空的，不做任何操作
        if (lineStart === lineEnd) {
            return;
        }
        
        start = lineStart;
        end = lineEnd;
        selectedText = fullText.substring(start, end);
    }
    
    let newStart = start;
    let newEnd = end;
    let formattedText = '';
    
    switch(format) {
        case 'bold':
            // 检查选区前后是否有 **
            const hasBoldBefore = start >= 2 && fullText.substring(start - 2, start) === '**';
            const hasBoldAfter = end + 2 <= fullText.length && fullText.substring(end, end + 2) === '**';
            
            if (hasBoldBefore && hasBoldAfter) {
                // 去除粗体：删除前后的 **
                newStart = start - 2;
                newEnd = end + 2;
                formattedText = selectedText;
            } else if (selectedText.startsWith('**') && selectedText.endsWith('**') && selectedText.length > 4) {
                // 选中的文字本身包含 **
                formattedText = selectedText.substring(2, selectedText.length - 2);
            } else {
                // 添加粗体
                formattedText = `**${selectedText}**`;
            }
            break;
            
        case 'italic':
            // 检查选区前后是否有 *（但不是 **）
            const hasItalicBefore = start >= 1 && fullText[start - 1] === '*' && 
                                   !(start >= 2 && fullText[start - 2] === '*');
            const hasItalicAfter = end + 1 <= fullText.length && fullText[end] === '*' && 
                                  !(end + 2 <= fullText.length && fullText[end + 1] === '*');
            
            if (hasItalicBefore && hasItalicAfter) {
                // 去除斜体：删除前后的 *
                newStart = start - 1;
                newEnd = end + 1;
                formattedText = selectedText;
            } else if (selectedText.startsWith('*') && selectedText.endsWith('*') && selectedText.length > 2 &&
                      !(selectedText.startsWith('**') && selectedText.endsWith('**'))) {
                // 选中的文字本身包含 *
                formattedText = selectedText.substring(1, selectedText.length - 1);
            } else {
                // 添加斜体
                formattedText = `*${selectedText}*`;
            }
            break;
            
        case 'strikethrough':
            // 检查选区前后是否有 ~~
            const hasStrikeBefore = start >= 2 && fullText.substring(start - 2, start) === '~~';
            const hasStrikeAfter = end + 2 <= fullText.length && fullText.substring(end, end + 2) === '~~';
            
            if (hasStrikeBefore && hasStrikeAfter) {
                // 去除删除线：删除前后的 ~~
                newStart = start - 2;
                newEnd = end + 2;
                formattedText = selectedText;
            } else if (selectedText.startsWith('~~') && selectedText.endsWith('~~') && selectedText.length > 4) {
                // 选中的文字本身包含 ~~
                formattedText = selectedText.substring(2, selectedText.length - 2);
            } else {
                // 添加删除线
                formattedText = `~~${selectedText}~~`;
            }
            break;
    }
    
    // 替换选中的文字，使用 execCommand 以支持撤销
    if (formattedText !== '') {
        textarea.focus();
        textarea.setSelectionRange(newStart, newEnd);
        
        // 使用 insertText 命令，这样可以被撤销栈记录
        document.execCommand('insertText', false, formattedText);
    }
}

/**
 * 在光标所在行的行首添加勾
 */
function addCheckmark() {
    const textarea = document.getElementById('textInput');
    const start = textarea.selectionStart;
    const text = textarea.value;
    
    // 找到光标所在行的开始位置
    let lineStart = start;
    while (lineStart > 0 && text[lineStart - 1] !== '\n') {
        lineStart--;
    }
    
    // 找到光标所在行的结束位置
    let lineEnd = start;
    while (lineEnd < text.length && text[lineEnd] !== '\n') {
        lineEnd++;
    }
    
    // 获取当前行的内容
    const lineText = text.substring(lineStart, lineEnd);
    
    // 检查行首是否已经有"✓ "
    let newLineText;
    if (lineText.startsWith('✓ ')) {
        // 如果已经有勾，则移除它
        newLineText = lineText.substring(2);
    } else {
        // 如果没有勾，则添加
        newLineText = '✓ ' + lineText;
    }
    
    // 替换整行文字
    textarea.focus();
    textarea.setSelectionRange(lineStart, lineEnd);
    document.execCommand('insertText', false, newLineText);
    
    // 光标定位到行尾
    const newCursorPos = lineStart + newLineText.length;
    textarea.setSelectionRange(newCursorPos, newCursorPos);
}

/**
 * 添加或移除链接
 */
function addLink() {
    const textarea = document.getElementById('textInput');
    let start = textarea.selectionStart;
    let end = textarea.selectionEnd;
    const fullText = textarea.value;
    let selectedText = fullText.substring(start, end);
    
    // 如果没有选中文字，则选中光标所在的整行
    if (selectedText === '') {
        // 找到光标所在行的开始位置
        let lineStart = start;
        while (lineStart > 0 && fullText[lineStart - 1] !== '\n') {
            lineStart--;
        }
        // 找到光标所在行的结束位置
        let lineEnd = end;
        while (lineEnd < fullText.length && fullText[lineEnd] !== '\n') {
            lineEnd++;
        }
        
        // 如果整行都是空的，不做任何操作
        if (lineStart === lineEnd) {
            return;
        }
        
        start = lineStart;
        end = lineEnd;
        selectedText = fullText.substring(start, end);
    }
    
    // 先检查选中的文字本身是否就是完整的链接格式（允许空括号）
    // 修改正则：括号内可以为空 (.+?) 改为 (.*?)
    const linkPattern = /^\[(.+?)\]\((.*?)\)$/;
    const directMatch = selectedText.match(linkPattern);
    
    if (directMatch) {
        // 去除链接格式，只保留文字
        const linkText = directMatch[1];
        textarea.focus();
        textarea.setSelectionRange(start, end);
        document.execCommand('insertText', false, linkText);
        return;
    }
    
    // 扩展选区，检查是否在链接内部
    // 向前查找最近的 [ 或 换行符
    let expandedStart = start;
    while (expandedStart > 0 && fullText[expandedStart - 1] !== '\n' && fullText[expandedStart - 1] !== '[') {
        expandedStart--;
    }
    
    // 如果找到了 [，检查是否构成完整链接
    if ((expandedStart > 0 && fullText[expandedStart - 1] === '[') || 
        (expandedStart === 0 && fullText[expandedStart] === '[')) {
        // 调整 expandedStart 到 [ 的位置
        if (expandedStart > 0 && fullText[expandedStart - 1] === '[') {
            expandedStart--;
        }
        
        // 从 [ 开始查找完整的链接格式（允许空括号）
        const afterOpenBracket = fullText.substring(expandedStart);
        const linkMatch = afterOpenBracket.match(/^\[(.+?)\]\((.*?)\)/);
        
        if (linkMatch) {
            const fullLinkLength = linkMatch[0].length;
            const linkEnd = expandedStart + fullLinkLength;
            
            // 检查选中的部分是否在这个链接范围内
            if (start >= expandedStart && end <= linkEnd) {
                // 选中的内容在链接内，去除整个链接格式，只保留文字
                const linkText = linkMatch[1];
                textarea.focus();
                textarea.setSelectionRange(expandedStart, linkEnd);
                document.execCommand('insertText', false, linkText);
                return;
            }
        }
    }
    
    // 添加新链接：直接在文本中创建 [文字]()，光标定位到括号内
    const linkText = `[${selectedText}]()`;
    textarea.focus();
    textarea.setSelectionRange(start, end);
    document.execCommand('insertText', false, linkText);
    
    // 将光标定位到括号内，方便用户输入链接
    const newCursorPos = start + selectedText.length + 3; // [文字](|) 光标在这里
    textarea.setSelectionRange(newCursorPos, newCursorPos);
}

// ========================================
// 日期选择器功能
// ========================================

/**
 * 打开日期选择器
 */
function openDatePicker(event) {
    const overlay = document.getElementById('datePickerOverlay');
    const modalBox = overlay.querySelector('.modal-box');
    const yearSelect = document.getElementById('yearSelect');
    const monthSelect = document.getElementById('monthSelect');
    
    // 初始化年份选项（从1900年到2100年）
    yearSelect.innerHTML = '';
    for (let year = 1900; year <= 2100; year++) {
        const option = document.createElement('option');
        option.value = year;
        option.textContent = T('{y}年', { y: year });
        yearSelect.appendChild(option);
    }
    
    // 设置当前年月
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    yearSelect.value = year;
    monthSelect.value = month;
    
    overlay.style.display = 'block';
    
    // 根据点击位置定位弹窗
    positionModal(modalBox, event);
}

/**
 * 关闭日期选择器
 */
function closeDatePicker() {
    document.getElementById('datePickerOverlay').style.display = 'none';
}

/**
 * 跳转到选中的日期
 */
function jumpToSelectedDate() {
    const year = parseInt(document.getElementById('yearSelect').value);
    const month = parseInt(document.getElementById('monthSelect').value);
    
    currentDate = new Date(year, month, 1);
    renderCalendar();
    closeDatePicker();
    animateCalendarTransition();
}

/**
 * 定位编辑器弹窗
 */
function positionModal(modalBox, event) {
    // 等待下一帧，确保modalBox已经渲染
    setTimeout(() => {
        const rect = event.target.getBoundingClientRect();
        const modalWidth = modalBox.offsetWidth;
        const modalHeight = modalBox.offsetHeight;
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        
        // 默认显示在单元格右侧
        let left = rect.right + 10;
        let top = rect.top;
        
        // 如果右侧空间不够，显示在左侧
        if (left + modalWidth > viewportWidth) {
            left = rect.left - modalWidth - 10;
        }
        
        // 如果左侧也不够，居中显示
        if (left < 0) {
            left = (viewportWidth - modalWidth) / 2;
        }
        
        // 如果下方空间不够，调整到上方
        if (top + modalHeight > viewportHeight) {
            top = viewportHeight - modalHeight - 20;
        }
        
        // 确保不超出顶部
        if (top < 20) {
            top = 20;
        }
        
        modalBox.style.left = left + 'px';
        modalBox.style.top = top + 'px';
    }, 0);
}

// ========================================
// 数据导入导出
// ========================================

/**
 * 导出数据到JSON文件（导出所有表格）
 */
let exportDataInProgress = false;
async function exportData() {
    if (exportDataInProgress) return;
    exportDataInProgress = true;
    try {
        // 保存当前表格的最新数据
        if (currentTableId && tables[currentTableId]) {
            tables[currentTableId].data = dayData;
        }
    
        // 导出完整的数据结构，包括所有表格
        const exportData = {
            version: '1.2',
            currentTableId: currentTableId,
            tables: tables,
            customTags: customTags
        };
    
        const dataStr = JSON.stringify(exportData, null, 2);
        // 生成包含日期和时间（精确到分钟）的文件名
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const timestamp = `${year}-${month}-${day}_${hours}-${minutes}`;
    
        const filename = `calendar_data_${timestamp}.json`;

        if (window.require) {
            const { ipcRenderer } = window.require('electron');
            const result = await ipcRenderer.invoke('export-calendar-backup', {
                filename, data: dataStr
            });
            if (result && result.status === 'error' && !result.notified) {
                alert(T('备份未保存：{error}', { error: result.error || T('请重试。') }));
            } else if (result && result.status === 'saved' && !result.notified) {
                alert(T('备份已保存：\n{path}', { path: result.filePath }));
            }
            return;
        }

        // Modern browsers can also let the user choose a destination. Only report
        // success after the writable handle has closed successfully.
        if (typeof window.showSaveFilePicker === 'function') {
            const handle = await window.showSaveFilePicker({
                suggestedName: filename,
                types: [{ description: T('日历备份（JSON）'), accept: { 'application/json': ['.json'] } }]
            });
            const writable = await handle.createWritable();
            await writable.write(dataStr);
            await writable.close();
            alert(T('备份已保存：{name}', { name: handle.name }));
            return;
        }

        const url = URL.createObjectURL(new Blob([dataStr], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        alert(T('已向浏览器发起备份下载。请在浏览器下载列表中确认保存是否成功及文件位置。'));
    } catch (error) {
        if (error.name !== 'AbortError') alert(T('备份未保存：{error}', { error: error.message || T('请重试。') }));
    } finally {
        exportDataInProgress = false;
    }
}

/**
 * 从JSON文件导入数据（导入所有表格）
 */
function importData(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const importedData = JSON.parse(e.target.result);
            
            // 检查导入的数据格式
            let importedTables, importedCurrentTableId, importedCustomTags;
            
            if (importedData.version && importedData.tables) {
                // 新格式：包含所有表格
                importedTables = importedData.tables;
                importedCurrentTableId = importedData.currentTableId;
                importedCustomTags = normalizeTagList(importedData.customTags);
            } else {
                // 旧格式：只有单个表格数据，转换为新格式
                const newTableId = 'table_' + Date.now();
                importedTables = {};
                importedTables[newTableId] = Object.assign(
                    createEmptyTable(T('导入的表格')),
                    { data: importedData }
                );
                importedCurrentTableId = newTableId;
                importedCustomTags = [];
            }

            normalizeTables(importedTables);

            importedCustomTags = normalizeTagList([
                ...importedCustomTags,
                ...collectTagsFromTables(importedTables)
            ]);
            
            // 询问用户是覆盖还是合并数据
            const shouldMerge = confirm(T('是否与现有表格合并？\n点击"确定"：合并表格（保留现有表格）\n点击"取消"：覆盖所有表格'));
            
            const importedTableCount = Object.keys(importedTables).length;
            let addedCount = 0;
            let overwrittenCount = 0;
            
            if (shouldMerge) {
                // 合并表格
                // 如果导入的表格ID已存在，询问是否覆盖
                for (let tableId in importedTables) {
                    if (tables[tableId]) {
                        const shouldOverwrite = confirm(T('表格"{name}"已存在，是否覆盖？\n点击"确定"覆盖\n点击"取消"保留现有表格', { name: importedTables[tableId].name }));
                        if (shouldOverwrite) {
                            tables[tableId] = importedTables[tableId];
                            overwrittenCount++;
                        }
                    } else {
                        tables[tableId] = importedTables[tableId];
                        addedCount++;
                    }
                }
            } else {
                // 覆盖所有表格
                tables = importedTables;
                currentTableId = importedCurrentTableId;
                overwrittenCount = importedTableCount;
                
                // 如果导入的当前表格ID不存在，使用第一个表格
                if (!tables[currentTableId]) {
                    currentTableId = Object.keys(tables)[0];
                }
            }

            customTags = shouldMerge
                ? normalizeTagList([
                    ...customTags,
                    ...importedCustomTags,
                    ...collectTagsFromTables(tables)
                ])
                : normalizeTagList([
                    ...importedCustomTags,
                    ...collectTagsFromTables(tables)
                ]);
            
            // 导入数据中的归档表不会自动重新显示。
            ensureCurrentVisibleTable();
            
            saveTables();
            saveCurrentTableId();
            saveCustomTags();
            renderTableTabs();
            renderCalendar();
            renderTodoPanel();
            
            // 生成导入结果信息
            let resultMessage = T('数据导入成功！') + '\n';
            if (shouldMerge) {
                if (addedCount > 0) {
                    resultMessage += T('新增了 {n} 个表格', { n: addedCount }) + '\n';
                }
                if (overwrittenCount > 0) {
                    resultMessage += T('覆盖了 {n} 个表格', { n: overwrittenCount }) + '\n';
                }
                resultMessage += T('当前共有 {n} 个表格', { n: Object.keys(tables).length });
            } else {
                resultMessage += T('导入了 {n} 个表格', { n: importedTableCount });
            }
            alert(resultMessage);
        } catch (error) {
            console.error('导入错误：', error);
            alert(T('导入失败：文件格式不正确！'));
        }
    };
    reader.readAsText(file);
    
    // 重置input，允许重复导入同一文件
    event.target.value = '';
}

// ========================================
// 菜单功能
// ========================================

/**
 * 切换菜单显示/隐藏
 */
function closeMenu() {
    document.getElementById('menuDropdown').classList.remove('show');
    const button = document.getElementById('menuToggleBtn');
    if (button) button.setAttribute('aria-expanded', 'false');
}

function toggleMenu() {
    window.ChronicleJournalSettings?.mountMenu?.();
    const menu = document.getElementById('menuDropdown');
    if (menu.classList.contains('show')) { closeMenu(); return; }
    menu.classList.add('show');
    const button = document.getElementById('menuToggleBtn');
    if (button) button.setAttribute('aria-expanded', 'true');
    renderTableArchiveMenu();
    if (window.renderUsagePanel) renderUsagePanel();
    fitOpenMenu();
    requestAnimationFrame(fitOpenMenu);
}

function selectMenuTab(name) {
    if (['record','privacy','data'].includes(name) && window.ChronicleJournalSettings?.isLocked()) { window.ChronicleJournalSettings.requestUnlock().then(ok => { if (ok) selectMenuTab(name); }); return; }
    window.ChronicleJournalSettings?.mountMenu?.();
    document.querySelectorAll('[data-menu-tab]').forEach((button) => {
        const active = button.dataset.menuTab === name;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-menu-panel]').forEach((panel) => {
        panel.hidden = panel.dataset.menuPanel !== name;
    });
    document.getElementById('menuDropdown').scrollTop = 0;
    if (name === 'sync' && window.renderUsagePanel) renderUsagePanel();
    fitOpenMenu();
    requestAnimationFrame(fitOpenMenu);
}

function goToToday() {
    const now = new Date();
    if (calendarReturn) calendarReturn.leave(calendarMonthKey(currentDate), calendarMonthKey(now));
    currentDate = now;
    renderCalendar();
    animateCalendarTransition();
}

/** 回到按“今天”之前看的那个月。 */
function returnFromToday() {
    if (!calendarReturn || !calendarReturn.target) return;
    const [year, month] = calendarReturn.target.split('-').map(Number);
    currentDate = new Date(year, month - 1, 1);
    renderCalendar();
    animateCalendarTransition();
    document.querySelector('.calendar-period .today-btn:not([hidden])')?.focus({ preventScroll: true });
}

/** 按当前月份显示或收起“返回”按钮（renderCalendar 每次都会调用）。 */
function renderCalendarReturn() {
    const button = document.getElementById('calendarReturnBtn');
    if (!button || !calendarReturn) return;
    const show = calendarReturn.visible(calendarMonthKey(currentDate));
    button.hidden = !show;
    if (show) window.ChronicleReturnJump.fill(button, window.ChronicleReturnJump.monthText(calendarReturn.target), window.ChronicleReturnJump.monthLabel(calendarReturn.target));
}

let calendarTransitionTimer = null;
function animateCalendarTransition(direction = '') {
    const grid = document.getElementById('daysContainer');
    if (!grid) return;
    clearTimeout(calendarTransitionTimer);
    grid.classList.remove('calendar-month-enter');
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    grid.dataset.direction = direction;
    void grid.offsetWidth;
    grid.classList.add('calendar-month-enter');
    calendarTransitionTimer = setTimeout(() => grid.classList.remove('calendar-month-enter'), 360);
}

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.getElementById('menuDropdown').classList.contains('show')) {
        closeMenu();
        document.getElementById('menuToggleBtn').focus();
    }
});

function fitOpenMenu() {
    const menu = document.getElementById('menuDropdown');
    if (!menu || !menu.classList.contains('show')) return;
    const top = menu.getBoundingClientRect().top;
    menu.style.setProperty('--menu-available-height', Math.max(80, window.innerHeight - top - 12) + 'px');
}
window.addEventListener('resize', fitOpenMenu);

// ========================================
// 单元格高度调整
// ========================================

/**
 * 加载单元格高度
 */
function loadCellHeight() {
    const savedHeight = appStorage.getItem('cellAspectRatio');
    const height = savedHeight ? parseFloat(savedHeight) : 1.4;
    // 反转值：滑块值 = 3.3 - aspect-ratio
    const sliderValue = 3.3 - height;
    document.getElementById('heightSlider').value = sliderValue;
    updateCellHeight(sliderValue);
}

/**
 * 更新单元格高度
 */
function updateCellHeight(sliderValue) {
    // 反转：aspect-ratio = 3.3 - 滑块值
    // 滑块往上（值大）→ aspect-ratio小 → 单元格高
    // 滑块往下（值小）→ aspect-ratio大 → 单元格矮
    const aspectRatio = 3.3 - parseFloat(sliderValue);
    const daysContainer = document.getElementById('daysContainer');
    daysContainer.style.setProperty('--cell-aspect-ratio', aspectRatio);
    // 显示滑块值（代表高度级别），往上拉数字变大
    document.getElementById('heightValue').textContent = parseFloat(sliderValue).toFixed(1);
    scheduleWindowFit();
}

/**
 * 保存单元格高度
 */
function saveCellHeight(sliderValue) {
    const aspectRatio = 3.3 - parseFloat(sliderValue);
    appStorage.setItem('cellAspectRatio', aspectRatio);
}

// ========================================
// 表格管理
// ========================================

// ========================================
// 表格与页面
// 右上角是当前表格的页面；表格本身（新建、切换、重命名、归档、删除）在 菜单 → 通用 → 表格。
// ========================================

function currentBook() {
    return CalendarBooks.bookOf(tables, currentTableId);
}

/** 每个表格上次停留的页面，只记在本机。 */
function readBookPages() {
    try { const value = JSON.parse(appStorage.getItem('calendarBookPages') || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
    catch (error) { return {}; }
}
function rememberBookPage(pageId) {
    const book = CalendarBooks.bookOf(tables, pageId);
    if (!book) return;
    const pages = readBookPages();
    if (pages[book.id] === pageId) return;
    pages[book.id] = pageId;
    appStorage.setItem('calendarBookPages', JSON.stringify(pages));
}

/**
 * 渲染右上角的页面标签（当前表格的未归档页面）
 */
// 正在给页面改名时，同步刷新不重建页签，免得输入到一半的名字被冲掉。
let pageRenameActive = false;
function renderTableTabs() {
    if (pageRenameActive) { renderBookSettings(); return; }
    const container = document.getElementById('tableTabs');
    container.innerHTML = '';
    const book = currentBook(), group = book ? CalendarBooks.find(tables, book.id) : null;
    const pages = group ? group.visible : [];
    container.setAttribute('role', 'group');
    container.setAttribute('aria-label', group ? T('“{name}”的页面', { name: group.name }) : T('页面'));

    pages.forEach((pageId, index) => {
        const page = tables[pageId];
        const tab = document.createElement('div');
        tab.className = 'table-tab' + (pageId === currentTableId ? ' active' : '');
        tab.dataset.pageId = pageId;
        tab.title = group && group.pages.length > 1 ? `${group.name} · ${page.name}` : page.name;
        tab.onclick = () => switchTable(pageId);

        const nameSpan = document.createElement('span');
        nameSpan.textContent = page.name;
        nameSpan.ondblclick = (e) => {
            e.stopPropagation();
            startEditingTableName(pageId, nameSpan);
        };
        tab.appendChild(nameSpan);

        // 按钮容器
        const buttonsDiv = document.createElement('div');
        buttonsDiv.className = 'table-tab-buttons';

        const renameBtn = document.createElement('span');
        renameBtn.className = 'rename-btn';
        renameBtn.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#icon-pencil"></use></svg>';
        renameBtn.title = T('重命名这一页');
        renameBtn.onclick = (e) => {
            e.stopPropagation();
            startEditingTableName(pageId, nameSpan);
        };
        buttonsDiv.appendChild(renameBtn);

        // 表格的最后一页不能在这里删；删除整个表格在菜单的“表格”里。
        if (pages.length > 1) {
            const deleteBtn = document.createElement('span');
            deleteBtn.className = 'delete-btn';
            deleteBtn.textContent = '×';
            deleteBtn.title = T('删除这一页');
            deleteBtn.onclick = (e) => {
                e.stopPropagation();
                deletePage(pageId);
            };
            buttonsDiv.appendChild(deleteBtn);
        }

        tab.appendChild(buttonsDiv);
        window.ChronicleContextMenu?.bind(tab, () => [
            { label: T('重命名'), action: () => startEditingTableName(pageId, nameSpan) },
            { label: T('向左移'), disabled: index === 0, action: () => moveCalendarPage(pageId, -1) },
            { label: T('向右移'), disabled: index === pages.length - 1, action: () => moveCalendarPage(pageId, 1) },
            { label: T('新建一页'), action: () => addNewPage() },
            '-',
            { label: T('删除这一页…'), danger: true, disabled: pages.length <= 1, hint: pages.length <= 1 ? T('最后一页') : '', action: () => deletePage(pageId) }
        ], { label: T('页面操作') });
        container.appendChild(tab);
    });
    renderBookSettings();
}

/**
 * 开始编辑页面名称
 */
function startEditingTableName(tableId, nameSpan) {
    if (!tables[tableId] || !nameSpan?.parentElement) return;
    const currentName = tables[tableId].name;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = currentName;
    input.maxLength = 40;
    input.className = 'table-name-input';
    input.setAttribute('aria-label', T('页面名称'));
    
    // 保存原始span的父元素
    const parent = nameSpan.parentElement;
    
    // 替换span为input
    parent.replaceChild(input, nameSpan);
    pageRenameActive = true;
    input.focus();
    input.select();
    
    let done = false;
    // 完成编辑
    const finishEditing = () => {
        if (done) return;
        done = true;
        pageRenameActive = false;
        if (tables[tableId] && CalendarBooks.renamePage(tables, tableId, input.value)) saveTables();
        renderTableTabs();
    };
    
    // 回车或失焦时完成编辑
    input.onblur = finishEditing;
    input.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
            finishEditing();
        } else if (e.key === 'Escape') {
            done = true;
            pageRenameActive = false;
            renderTableTabs();
        }
    };
    
    // 阻止点击事件冒泡
    input.onclick = (e) => e.stopPropagation();
}

/**
 * 切换到某一页（任意表格的页面）
 */
function switchTable(tableId) {
    if (!tables[tableId] || tables[tableId].archived === true || tableId === currentTableId) return;
    
    // 保存当前页面数据
    if (currentTableId && tables[currentTableId]) {
        tables[currentTableId].data = dayData;
    }
    
    // 切换到新页面
    currentTableId = tableId;
    dayData = tables[currentTableId].data;
    saveCurrentTableId();
    rememberBookPage(tableId);
    saveTables();
    
    renderTableTabs();
    renderCalendar();
    renderTodoPanel();
}

/** 切换到某个表格：回到它上次停留的页面，否则第一页。 */
function switchBook(bookId) {
    const pageId = CalendarBooks.pageToOpen(tables, bookId, readBookPages()[bookId]);
    if (pageId) switchTable(pageId);
    renderBookSettings();
    return Boolean(pageId);
}

/** 在当前表格末尾新建一页，并直接进入改名。 */
function addNewPage() {
    const book = currentBook();
    if (!book) return addNewTable();
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    const pageId = CalendarBooks.addPage(tables, book.id, { name: T('新页面') });
    if (!pageId) return;
    switchTable(pageId);
    setTimeout(() => {
        const tab = Array.from(document.querySelectorAll('#tableTabs .table-tab')).find(node => node.dataset.pageId === pageId);
        const nameSpan = tab?.querySelector('span:first-child');
        if (nameSpan) startEditingTableName(pageId, nameSpan);
    }, 0);
}

function moveCalendarPage(pageId, step) {
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    if (!CalendarBooks.movePage(tables, pageId, step)) return false;
    saveTables();
    renderTableTabs();
    return true;
}

/** 删除一页（表格至少保留一页；整张表格在菜单里删除）。 */
function deletePage(pageId) {
    const page = tables[pageId], book = CalendarBooks.bookOf(tables, pageId);
    if (!page || !book) return false;
    const siblings = CalendarBooks.pagesOf(tables, book.id);
    if (siblings.length <= 1) {
        alert(T('这是表格的最后一页。要删除整个表格，请到 菜单 → 通用 → 表格。'));
        return false;
    }
    if (!confirm(T('永久删除页面「{name}」及其中的全部记录？此操作无法撤销。', { name: page.name }))) return false;
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    delete tables[pageId];
    if (pageId === currentTableId) {
        const index = siblings.indexOf(pageId), next = siblings[index + 1] || siblings[index - 1] || '';
        currentTableId = next && tables[next] ? next : '';
        ensureCurrentVisibleTable();
        dayData = currentTableId ? tables[currentTableId].data : {};
        saveCurrentTableId();
    }
    saveTables();
    renderTableTabs();
    renderCalendar();
    renderTodoPanel();
    return true;
}

/**
 * 新建表格（先只有一页，页面名即表格名），切换过去并在菜单里直接改名
 */
function addNewTable() {
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    const pageId = CalendarBooks.addBook(tables, { name: T('新表格') });
    switchTable(pageId);
    renderBookSettings();
    setTimeout(() => startRenamingBook(pageId), 0);
    return pageId;
}

/** 删除某一页所在的整个表格（兼容旧入口：单页表格即删除这一页）。 */
function deleteTable(tableId) {
    const book = CalendarBooks.bookOf(tables, tableId);
    if (!book) return false;
    return CalendarBooks.pagesOf(tables, book.id, { includeArchived: true }).length > 1 ? deletePage(tableId) : deleteBook(book.id);
}

function deleteBook(bookId) {
    const book = CalendarBooks.find(tables, bookId);
    if (!book) return false;
    if (!book.archived && CalendarBooks.list(tables).length <= 1) {
        alert(T('至少需要保留一个未归档的表格！'));
        return false;
    }
    const question = book.pages.length > 1
        ? T('永久删除表格「{name}」及其中 {n} 页的全部记录？此操作无法撤销。', { name: book.name, n: book.pages.length })
        : T('永久删除表格「{name}」的全部记录？此操作无法撤销。', { name: book.name });
    if (!confirm(question)) return false;
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    const removed = CalendarBooks.removeBook(tables, bookId);
    if (removed.includes(currentTableId)) {
        currentTableId = '';
        ensureCurrentVisibleTable();
        saveCurrentTableId();
    }
    saveTables();
    renderTableTabs();
    renderCalendar();
    renderTodoPanel();
    fitOpenMenu();
    return true;
}

/** 归档只改变显示状态，表格内容始终留在 tables 中参与同步。归档的是整张表格（全部页面）。 */
function archiveBook(bookId) {
    const book = CalendarBooks.find(tables, bookId);
    if (!book || book.archived) return false;
    if (CalendarBooks.list(tables).length <= 1) return false;
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    CalendarBooks.setArchived(tables, bookId, true);
    ensureCurrentVisibleTable();
    saveTables();
    renderTableTabs();
    renderCalendar();
    renderTodoPanel();
    fitOpenMenu();
    return true;
}

function restoreBook(bookId) {
    const book = CalendarBooks.find(tables, bookId);
    if (!book || !book.pages.some(id => tables[id].archived === true)) return false;
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    CalendarBooks.setArchived(tables, bookId, false);
    saveTables();
    if (!switchBook(bookId)) renderTableTabs();
    renderCalendar();
    renderTodoPanel();
    fitOpenMenu();
    return true;
}

/** 兼容旧入口：归档/恢复某一页所在的表格。 */
function archiveTable(tableId) {
    const book = CalendarBooks.bookOf(tables, tableId);
    return book ? archiveBook(book.id) : false;
}
function restoreArchivedTable(tableId) {
    const book = CalendarBooks.bookOf(tables, tableId);
    return book ? restoreBook(book.id) : false;
}

function renameBookTo(bookId, name) {
    if (!CalendarBooks.renameBook(tables, bookId, name)) return false;
    saveTables();
    renderTableTabs();
    return true;
}

let renamingBookId = '';
function startRenamingBook(bookId) {
    renamingBookId = bookId;
    renderBookSettings();
    const input = document.getElementById('bookRenameInput');
    if (input) { input.focus(); input.select(); }
}

/** 菜单 → 通用 → 表格：全部表格的列表与管理。 */
function renderBookSettings() {
    const list = document.getElementById('bookSettingsList'), archivedList = document.getElementById('archivedTablesList');
    if (!list || !archivedList) return;
    const current = currentBook(), books = CalendarBooks.list(tables, { includeArchived: true });
    const visible = books.filter(book => !book.archived), archived = books.filter(book => book.archived);
    // 同步刷新时保留正在输入的表格名。
    const previousInput = document.getElementById('bookRenameInput');
    const draft = previousInput && renamingBookId ? { value: previousInput.value, start: previousInput.selectionStart, end: previousInput.selectionEnd, focused: document.activeElement === previousInput } : null;
    if (previousInput) previousInput.onblur = null;
    const button = (text, className, action, label) => {
        const node = document.createElement('button');
        node.type = 'button'; node.className = 'book-action ' + (className || ''); node.textContent = text;
        if (label) node.setAttribute('aria-label', label);
        node.onclick = (event) => { event?.stopPropagation(); action(); };
        return node;
    };
    const nameBlock = (book) => {
        if (renamingBookId === book.id) {
            const input = document.createElement('input');
            input.type = 'text'; input.id = 'bookRenameInput'; input.className = 'book-rename-input'; input.maxLength = 40;
            input.value = draft ? draft.value : book.name; input.setAttribute('aria-label', T('表格名称'));
            if (draft && draft.focused) setTimeout(() => { if (document.getElementById('bookRenameInput') === input) { input.focus(); try { input.setSelectionRange(draft.start, draft.end); } catch (error) { /* 无光标 */ } } }, 0);
            let done = false;
            const finish = (save) => {
                if (done) return;
                done = true; renamingBookId = '';
                if (save) renameBookTo(book.id, input.value);
                renderBookSettings();
            };
            input.onkeydown = (event) => {
                if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); finish(true); }
                else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
            };
            input.onblur = () => finish(true);
            input.onclick = (event) => event.stopPropagation();
            return input;
        }
        const name = document.createElement('button');
        name.type = 'button'; name.className = 'book-row-name';
        const title = document.createElement('strong'); title.textContent = book.name;
        const meta = document.createElement('small');
        const pageCount = book.archived ? book.pages.length : book.visible.length;
        meta.textContent = current && current.id === book.id ? T('{n} 页 · 当前', { n: pageCount }) : T('{n} 页', { n: pageCount });
        name.append(title, meta);
        name.title = book.archived ? book.name : T('切换到“{name}”', { name: book.name });
        name.onclick = () => { if (!book.archived) switchBook(book.id); };
        name.disabled = book.archived;
        return name;
    };

    list.replaceChildren();
    visible.forEach((book) => {
        const row = document.createElement('div');
        row.className = 'book-row' + (current && current.id === book.id ? ' is-current' : '');
        row.dataset.bookId = book.id;
        const actions = document.createElement('div');
        actions.className = 'book-row-actions';
        actions.append(
            button(T('重命名'), '', () => startRenamingBook(book.id), T('重命名表格 {name}', { name: book.name })),
            button(T('归档'), '', () => archiveBook(book.id), T('归档表格 {name}', { name: book.name })),
            button(T('删除'), 'danger', () => deleteBook(book.id), T('删除表格 {name}', { name: book.name }))
        );
        const onlyOne = visible.length <= 1;
        actions.children[1].disabled = onlyOne;
        actions.children[2].disabled = onlyOne;
        if (onlyOne) actions.children[1].title = actions.children[2].title = T('至少保留一个未归档的表格');
        row.append(nameBlock(book), actions);
        list.appendChild(row);
    });

    archivedList.replaceChildren();
    if (!archived.length) {
        const empty = document.createElement('p');
        empty.className = 'archive-empty';
        empty.textContent = T('暂无归档表格');
        archivedList.appendChild(empty);
    }
    archived.forEach((book) => {
        const row = document.createElement('div');
        row.className = 'archived-table-row';
        row.dataset.bookId = book.id;
        const name = document.createElement('span');
        name.className = 'archived-table-name';
        name.textContent = book.pages.length > 1 ? T('{name}（{n} 页）', { name: book.name, n: book.pages.length }) : book.name;
        const restore = button(T('恢复'), 'archive-restore-btn', () => restoreBook(book.id), T('恢复 {name}', { name: book.name }));
        const remove = button(T('删除'), 'danger', () => deleteBook(book.id), T('删除表格 {name}', { name: book.name }));
        row.append(name, restore, remove);
        archivedList.appendChild(row);
    });
    // 菜单里旧的“归档当前表格”按钮已并入列表；保留节点的旧版本不受影响。
    const legacyArchive = document.getElementById('archiveCurrentTableBtn');
    if (legacyArchive) legacyArchive.hidden = true;
}
// 旧名称保留给其他脚本调用。
function renderTableArchiveMenu() { renderBookSettings(); }

/**
 * 一次性整理：Daily Routine 表格 → “主表格”（Daily Routine、待办 两页）。
 * 由同步模块在第一次同步成功后调用（没开同步时启动即调用），确保基于最新数据，不会覆盖别的设备刚做的修改。
 */
function migrateCalendarPages() {
    if (!CalendarBooks) return false;
    if (currentTableId && tables[currentTableId]) tables[currentTableId].data = dayData;
    const result = CalendarBooks.migrateRoutine(tables, { currentId: currentTableId, page: appStorage.getItem('calendarPage') === 'todo' ? 'todo' : 'calendar' });
    if (!result.changed) return false;
    currentTableId = result.currentId;
    ensureCurrentVisibleTable();
    saveCurrentTableId();
    rememberBookPage(currentTableId);
    saveTables();
    appStorage.removeItem('calendarPage');
    renderTableTabs();
    renderCalendar();
    renderTodoPanel();
    return true;
}
window.migrateCalendarPages = migrateCalendarPages;

/**
 * 在日期格中渲染该日期的待办事项（文字下方）。
 */
function renderDayTodoCell(dayDiv, dateKey) {
    const todos = getDayTodos(dateKey);
    if (todos.length === 0) return;

    dayDiv.classList.add('has-todos');

    const list = document.createElement('div');
    list.className = 'cell-todo-list';

    todos.forEach((todo) => {
        const item = document.createElement('div');
        // 紧急、重要在日历格里也看得出来：复选框和文字带颜色。
        item.className = 'cell-todo-item' + (todo.done ? ' done' : '') + (todo.urgent ? ' is-urgent' : '') + (todo.important ? ' is-important' : '');
        if (window.ChronicleMotion?.marked('todo:' + todo.id)) item.classList.add('is-just-toggled');
        if (todo.urgent || todo.important) item.title = T('{flags}：{text}', { flags: [todo.urgent ? T('紧急') : '', todo.important ? T('重要') : ''].filter(Boolean).join(' · '), text: todo.text });

        const checkbox = document.createElement('span');
        checkbox.className = 'cell-todo-check';
        checkbox.title = todo.done ? T('标记为未完成') : T('标记为已完成');
        checkbox.onclick = (event) => {
            // 直接在单元格里勾选，不必打开弹窗
            event.stopPropagation();
            toggleTodoDone(todo.id, !todo.done);
        };
        item.appendChild(checkbox);

        const text = document.createElement('span');
        text.className = 'cell-todo-text';
        text.textContent = todo.text;
        item.appendChild(text);
        window.ChronicleContextMenu?.bind(item, () => todoMenu(todo, { edit: () => openTaskEditor({ tableId: currentTableId, dateKey, id: todo.id }), toggle: () => toggleTodoDone(todo.id, !todo.done), flag: flag => toggleTodoFlag(todo.id, flag, !todo[flag]), remove: () => deleteTodo(todo.id) }), { label: T('待办操作') });

        list.appendChild(item);
    });

    dayDiv.appendChild(list);
}

/**
 * 打开某个日期的待办弹窗（旧入口保留；日期格现在直接打开编辑框，里面有“当天待办”）
 */
let chronicleTaskEditorInstance;
function getChronicleTaskEditor(){
    return chronicleTaskEditorInstance ||= window.ChronicleTaskEditor.create({getTables:()=>tables,createId:createTodoId,timestamp:()=>window.CalendarSyncModel.nextTimestamp(),media:()=>typeof getDiaryMedia==='function'?getDiaryMedia():null,
        persist:async()=>{saveTables();await appStorage.flush?.();},
        onChange:()=>{renderCalendar();renderTodoPanel();if(currentTodoEditDate)renderDayTodoList();},onError:message=>alert(message)});
}
function openTaskEditor(reference){return getChronicleTaskEditor().open(reference);}
function openNewTaskEditor(tableId,dateKey,initial={}){return getChronicleTaskEditor().open({tableId,dateKey},{...initial,onSaved:result=>{initial.onSaved?.(result);const input=document.getElementById('dayTodoInput');if(currentTodoEditTableId===tableId&&currentTodoEditDate===dateKey&&input.value===initial.text)input.value='';}});}
// value 是用户在界面上看到并选择的目标值；远端刚改过同一条时也不会被反向撤销。
function updateTodoAtReference(reference,action,value){
    const table=tables[reference.tableId];if(!table||table.archived)return;
    const list=reference.dateKey?(table.todoData||{})[reference.dateKey]:table.todos;
    const index=(list||[]).findIndex(todo=>todo.id===reference.id);if(index<0)return;
    if(action==='delete'){list.splice(index,1);if(reference.dateKey&&!list.length)delete table.todoData[reference.dateKey];}
    else if(['done','urgent','important'].includes(action)){const next=value===undefined?!list[index][action]:Boolean(value);if(Boolean(list[index][action])===next){renderCalendar();renderTodoPanel();if(currentTodoEditDate)renderDayTodoList();return;}list[index][action]=next;if(action==='done')window.ChronicleMotion?.mark('todo:'+reference.id);}else return;
    saveTables();renderCalendar();renderTodoPanel();if(currentTodoEditDate)renderDayTodoList();
}

function openDayTodoEditor(year, month, day, event) {
    currentTodoEditDate = `${year}-${month + 1}-${day}`;
    currentTodoEditTableId = currentTableId;

    document.getElementById('dayTodoTitle').textContent =
        T('{y}年{m|month}月{d}日 · 待办事项', { y: year, m: month + 1, d: day });
    document.getElementById('dayTodoInput').value = '';

    const overlay = document.getElementById('dayTodoOverlay');
    overlay.style.display = 'block';

    renderDayTodoList();
    positionModal(overlay.querySelector('.modal-box'), event);
    document.getElementById('dayTodoInput').focus();
}

function closeDayTodoEditor() {
    document.getElementById('dayTodoOverlay').style.display = 'none';
    currentTodoEditDate = null;
}

/**
 * 渲染日期待办编辑器里的列表
 */
function renderDayTodoList() {
    const container = document.getElementById('dayTodoList');
    if (!container || !currentTodoEditDate) return;

    container.innerHTML = '';
    const table=tables[currentTodoEditTableId];if(!table||table.archived){closeDayTodoEditor();return;}
    const todos = table.todoData?.[currentTodoEditDate] || [];

    if (todos.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'todo-empty-state';
        empty.textContent = T('该日期还没有待办事项');
        container.appendChild(empty);
        return;
    }

    todos.forEach(todo=>{
        const reference={tableId:currentTodoEditTableId,dateKey:currentTodoEditDate,id:todo.id};
        container.appendChild(createTodoItemElement(todo,{onToggle:()=>updateTodoAtReference(reference,'done',!todo.done),onDelete:()=>updateTodoAtReference(reference,'delete'),onEdit:()=>openTaskEditor(reference),onFlag:flag=>updateTodoAtReference(reference,flag,!todo[flag])}));
    });
}

function handleDayTodoInputKeydown(event) {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode!==229) {
        event.preventDefault();
        addDayTodo();
    }
}

/**
 * 给当前编辑的日期添加一条待办
 */
function addDayTodo() {
    const input = document.getElementById('dayTodoInput');
    const text = input.value.trim();
    if (!text || !currentTodoEditDate) {
        input.focus();
        return;
    }

    const table=tables[currentTodoEditTableId];if(!table||table.archived)return;
    const map = table.todoData ||= {};
    if (!Array.isArray(map[currentTodoEditDate])) {
        map[currentTodoEditDate] = [];
    }
    map[currentTodoEditDate].push(createTodoItem(text));

    input.value = '';
    saveTables();
    renderDayTodoList();
    renderCalendar();
    renderTodoPanel();
    input.focus();
}

/**
 * 在下方待办区添加一条普通待办（不带日期）
 */
function addPlainTodo() {
    const input = document.getElementById('todoInput');
    if (!input) return; // 旧面板入口已移除；普通待办在独立工作区新增。
    const text = input.value.trim();
    if (!text) {
        input.focus();
        return;
    }

    getPlainTodos().push(createTodoItem(text));
    input.value = '';

    // 新加的待办是未完成状态，切回未完成分页才能看到
    todoTab = 'active';
    saveTables();
    renderTodoPanel();
    input.focus();
}

function handleTodoInputKeydown(event) {
    if (event.key === 'Enter') {
        event.preventDefault();
        addPlainTodo();
    }
}

/**
 * 按 id 查找待办，返回其所在列表与日期（普通待办的日期为 null）
 */
function findTodoById(todoId) {
    const plainTodos = getPlainTodos();
    const plainIndex = plainTodos.findIndex((item) => item.id === todoId);
    if (plainIndex >= 0) {
        return { list: plainTodos, index: plainIndex, dateKey: null };
    }

    const map = getDayTodoMap();
    for (const dateKey of Object.keys(map)) {
        const list = map[dateKey];
        const index = Array.isArray(list) ? list.findIndex((item) => item.id === todoId) : -1;
        if (index >= 0) {
            return { list: list, index: index, dateKey: dateKey };
        }
    }
    return null;
}

/**
 * 切换待办完成状态（日期待办与普通待办通用）
 */
function toggleTodoDone(todoId, value) {
    const found = findTodoById(todoId);
    if (!found) return;

    const todo = found.list[found.index];
    // 写入界面显示时用户想要的目标值，避免刚同步来的远端修改被反向撤销
    const next = value === undefined ? !todo.done : Boolean(value);
    if (Boolean(todo.done) === next) { renderTodoPanel(); if (found.dateKey) renderCalendar(); return; }
    todo.done = next;
    // 记下刚勾选的这一条：紧接着的重画里它那一行播一次打勾动画（shared/motion.js 的 mark / marked），之后的重画不再播。
    window.ChronicleMotion?.mark('todo:' + todoId);

    saveTables();
    renderTodoPanel();
    if (found.dateKey) {
        renderCalendar();
    }
}

/**
 * 删除待办；若某日期的待办被删空，同时清掉该日期的空记录
 */
function deleteTodo(todoId) {
    const found = findTodoById(todoId);
    if (!found) return;

    found.list.splice(found.index, 1);

    if (found.dateKey && found.list.length === 0) {
        delete getDayTodoMap()[found.dateKey];
    }

    saveTables();
    renderTodoPanel();
    if (found.dateKey) {
        renderCalendar();
    }
}

/**
 * 切换某条待办的「紧急」或「重要」标记
 */
function toggleTodoFlag(todoId, flag, value) {
    const found = findTodoById(todoId);
    if (!found) return;

    const todo = found.list[found.index];
    const next = value === undefined ? !todo[flag] : Boolean(value);
    if (Boolean(todo[flag]) === next) { renderTodoPanel(); return; }
    todo[flag] = next;

    saveTables();
    renderTodoPanel();
}

/**
 * 生成一条待办的 DOM 元素（下方待办区与日期弹窗共用）
 */
function createTodoItemElement(todo, handlers, dateKey) {
    const item = document.createElement('div');
    item.dataset.todoId=todo.id;item.dataset.tableId=currentTodoEditTableId||currentTableId;
    item.className = 'todo-item' + (todo.done ? ' done' : '') +
        (todo.urgent ? ' is-urgent' : '') + (todo.important ? ' is-important' : '');
    if (window.ChronicleMotion?.marked('todo:' + todo.id)) item.classList.add('is-just-toggled');

    const checkbox = document.createElement('span');
    checkbox.className = 'todo-check';
    checkbox.title = todo.done ? T('标记为未完成') : T('标记为已完成');
    checkbox.setAttribute('role','checkbox');checkbox.setAttribute('aria-checked',String(!!todo.done));checkbox.setAttribute('aria-label',T('完成待办：{text}',{text:todo.text}));checkbox.tabIndex=0;checkbox.onkeydown=event=>{if(event.key===' '){event.preventDefault();handlers.onToggle();}};
    checkbox.onclick = handlers.onToggle;
    item.appendChild(checkbox);

    // 当天待办带日期标记，以区别于不带日期的普通待办
    if (dateKey) {
        const badge = document.createElement('span');
        badge.className = 'todo-date-badge';
        const parts = dateKey.split('-');
        badge.textContent = `${parts[1]}/${parts[2]}`;
        badge.title = T('截止日期：{y}年{m}月{d}日', { y: parts[0], m: parts[1], d: parts[2] });
        item.appendChild(badge);
    }

    const text = document.createElement('span');
    text.className = 'todo-text';
    text.textContent = todo.text;
    const content=document.createElement('div');content.className='task-day-content';
    text.classList.add('task-title-button');text.setAttribute('role','button');text.tabIndex=0;
    const edit=handlers.onEdit||(()=>openTaskEditor({tableId:currentTableId,dateKey:dateKey||null,id:todo.id}));
    text.onclick=edit;text.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();edit();}};
    content.append(text);window.ChronicleTaskEditor.appendImageBadge?.(text,todo);window.ChronicleTaskEditor.appendNotes(content,todo);item.appendChild(content);
    const editButton=document.createElement('button');editButton.type='button';editButton.className='task-edit-button';editButton.textContent=T('编辑');editButton.setAttribute('aria-label',T('编辑待办：{text}',{text:todo.text}));editButton.onclick=edit;item.append(editButton);

    // 紧急 / 重要：点一下切换，已标记的常亮，未标记的悬停时才显现
    [
        { flag: 'urgent', label: T('紧急'), unmark: T('取消紧急'), mark: T('标记为紧急') },
        { flag: 'important', label: T('重要'), unmark: T('取消重要'), mark: T('标记为重要') }
    ].forEach(({ flag, label, unmark, mark }) => {
        const button = document.createElement('button');
        button.type = 'button';
        const on = Boolean(todo[flag]);
        button.className = 'todo-flag-btn ' + flag + (on ? ' on' : '');
        button.textContent = label;
        button.title = on ? unmark : mark;
        button.onclick = (event) => {
            event.stopPropagation();
            if(handlers.onFlag)handlers.onFlag(flag);else toggleTodoFlag(todo.id, flag, !on);
        };
        item.appendChild(button);
    });

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'todo-delete-btn';
    deleteButton.textContent = '×';
    deleteButton.title = T('删除此待办');
    deleteButton.onclick = (event) => {
        event.stopPropagation();
        handlers.onDelete();
    };
    item.appendChild(deleteButton);
    window.ChronicleContextMenu?.bind(item, () => todoMenu(todo, { edit, toggle: handlers.onToggle, flag: flag => handlers.onFlag ? handlers.onFlag(flag) : toggleTodoFlag(todo.id, flag, !todo[flag]), remove: handlers.onDelete }), { label: T('待办操作') });

    return item;
}

/** 待办右键菜单（日期格、编辑框、待办栏共用）。删除与行尾“×”一致，立即生效。 */
function todoMenu(todo, actions) {
    return [
        { label: T('编辑'), action: actions.edit },
        { label: todo.done ? T('标记为未完成') : T('标记为已完成'), action: actions.toggle },
        { label: todo.urgent ? T('取消紧急') : T('标记为紧急'), action: () => actions.flag('urgent') },
        { label: todo.important ? T('取消重要') : T('标记为重要'), action: () => actions.flag('important') },
        { label: T('复制文字'), disabled: !String(todo.text || '').trim(), action: () => navigator.clipboard?.writeText(String(todo.text || '')) },
        '-',
        { label: T('删除'), danger: true, action: actions.remove }
    ];
}

/** 日历格右键：编辑、当天日记、复制、清空。清空会走与编辑框“保存”相同的路径（含关联日记与同步）。 */
function calendarDayMenu(year, month, day) {
    const key = `${year}-${month + 1}-${day}`, data = dayData[key] || {}, text = String(data.text || '');
    const hasContent = Boolean(text.trim() || data.color || (Array.isArray(data.tags) && data.tags.length));
    const diaryCount = (window.getDiaryDateCounts ? getDiaryDateCounts() : {})[key] || 0;
    return [
        { label: T('编辑这一天'), action: () => window.openEditor(year, month, day) },
        { label: T('添加当天待办'), action: () => openEditorTodos(year, month, day) },
        { label: T('写当天日记'), action: () => { if (typeof switchWorkspace === 'function') switchWorkspace('journal'); if (typeof openDiaryEditor === 'function') openDiaryEditor(null, key); } },
        diaryCount ? { label: T('查看当天日记'), hint: T('{n} 篇', { n: diaryCount }), action: () => window.openDiaryForDate?.(key) } : null,
        { label: T('复制文字'), disabled: !text.trim(), action: () => navigator.clipboard?.writeText(text) },
        '-',
        { label: T('清空这一天…'), danger: true, disabled: !hasContent, action: () => clearCalendarDay(year, month, day) }
    ];
}

async function clearCalendarDay(year, month, day) {
    const key = `${year}-${month + 1}-${day}`, label = year === new Date().getFullYear() ? T('{m|month}月{d}日', { m: month + 1, d: day }) : T('{y}年{m|month}月{d}日', { y: year, m: month + 1, d: day });
    const linked = Boolean(window.ChronicleCalendarJournal?.getLink?.(loadDiaryDoc(), currentTableId, key));
    if (!confirm(linked ? T('清空 {date} 的文字、颜色和标签？与它关联的日记会移入回收站，可在那里恢复。', { date: label }) : T('清空 {date} 的文字、颜色和标签？日历格没有回收站，清空后无法撤销。', { date: label }))) return;
    window.openEditor(year, month, day);
    if (currentEditDay !== key) return;
    document.getElementById('textInput').value = '';
    tempColor = ''; tempTags = [];
    const link = document.getElementById('calendarDiaryLink');
    if (link?.checked) { link.checked = false; link.dispatchEvent(new Event('change')); }
    await window.saveEdit();
}

/**
 * 汇总当前表格的全部待办，转成筛选排序需要的扁平结构。
 * 具体怎么排由 CalendarSyncModel.arrangeTodos 决定，和手机端共用同一套规则。
 */
function collectAllTodos() {
    const items = [];

    getPlainTodos().forEach((todo, index) => {
        items.push(buildTodoView(todo, null, index));
    });

    const map = getDayTodoMap();
    Object.keys(map).forEach((dateKey) => {
        (map[dateKey] || []).forEach((todo, index) => {
            items.push(buildTodoView(todo, dateKey, index));
        });
    });

    return items;
}

function buildTodoView(todo, dateKey, index) {
    const model = window.CalendarSyncModel;
    const createdAt = Number(todo.createdAt) ||
        (model && model.createdAtFromId ? model.createdAtFromId(todo.id) : 0);
    return {
        id: todo.id,
        text: todo.text,
        notes: todo.notes||'',
        images: Array.isArray(todo.images) ? todo.images : [],
        done: Boolean(todo.done),
        urgent: Boolean(todo.urgent),
        important: Boolean(todo.important),
        createdAt: createdAt,
        date: dateKey,
        order: index,
        todo: todo,
        dateKey: dateKey
    };
}

/**
 * 切换筛选条件（全部 / 紧急 / 重要）
 */
function setTodoFilter(filter) {
    todoFilter = filter;
    appStorage.setItem('todoFilter', filter);
    renderTodoPanel();
}

/**
 * 切换排序方式（默认 / 截止时间 / 添加时间）
 */
function setTodoSort(sort) {
    todoSort = sort;
    appStorage.setItem('todoSort', sort);
    renderTodoPanel();
}

/**
 * 切换下方待办区的 Todo / Done 分页
 */
function switchTodoTab(tab) {
    todoTab = tab;
    renderTodoPanel();
}

/**
 * 展开或收起下方待办区
 */
function toggleTodoPanel() {
    const panel = document.getElementById('todoPanel');
    if (!panel) return;
    const collapsed = panel.classList.toggle('collapsed');
    document.getElementById('todoCollapseBtn').textContent = collapsed ? T('展开') : T('收起');
    appStorage.setItem('todoPanelCollapsed', collapsed ? '1' : '0');
    scheduleWindowFit();
}

/**
 * 保留旧调用点的兼容刷新入口，待办内容统一在独立工作区展示。
 */
function renderTodoPanel() {
    if (window.refreshChronicleWorkspace) window.refreshChronicleWorkspace();
    scheduleWindowFit();
}

/**
 * 更新筛选/排序按钮的选中状态，并在筛选按钮上标出条数
 */
function renderTodoToolbar(allTodos) {
    const model = window.CalendarSyncModel;
    const counts = model && model.countTodos
        ? model.countTodos(allTodos)
        : { all: 0, urgent: 0, important: 0 };

    const labels = {
        todoFilterAll: ['all', T('全部')],
        todoFilterUrgent: ['urgent', T('紧急')],
        todoFilterImportant: ['important', T('重要')]
    };
    Object.keys(labels).forEach((id) => {
        const button = document.getElementById(id);
        if (!button) return;
        const [key, label] = labels[id];
        const count = counts[key] || 0;
        button.textContent = count > 0 ? `${label} ${count}` : label;
        button.classList.toggle('active', todoFilter === key);
    });

    const sorts = { todoSortDefault: 'default', todoSortDeadline: 'deadline', todoSortCreated: 'created' };
    Object.keys(sorts).forEach((id) => {
        const button = document.getElementById(id);
        if (button) button.classList.toggle('active', todoSort === sorts[id]);
    });
}

/**
 * 恢复待办区的展开/收起状态
 */
function loadTodoPanelState() {
    const collapsed = appStorage.getItem('todoPanelCollapsed') === '1';
    const panel = document.getElementById('todoPanel');
    if (!panel) return;

    panel.classList.toggle('collapsed', collapsed);
    document.getElementById('todoCollapseBtn').textContent = collapsed ? T('展开') : T('收起');
}

// ========================================
// 事件监听
// ========================================

// 字体大小滑块实时更新显示
document.getElementById('fontSizeSlider').addEventListener('input', (e) => {
    document.getElementById('fontSizeValue').textContent = e.target.value + 'px';
});

// 键盘快捷键
document.getElementById('textInput').addEventListener('keydown', (e) => {
    // Ctrl+Enter 保存
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        saveEdit();
    }
    // Ctrl+B 粗体
    else if (e.key === 'b' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        applyFormat('bold');
    }
    // Ctrl+I 斜体
    else if (e.key === 'i' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        applyFormat('italic');
    }
    // Ctrl+K 添加链接
    else if (e.key === 'k' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        addLink();
    }
});

// 点击页面其他地方关闭菜单
document.addEventListener('click', function(e) {
    const menu = document.getElementById('menuDropdown');
    const menuBtn = e.target.closest('.menu-btn');
    const menuDropdown = e.target.closest('.menu-dropdown');
    
    if (!menuBtn && !menuDropdown && menu && menu.classList.contains('show')) {
        closeMenu();
    }
});

// 点击overlay背景确认并保存
document.getElementById('editOverlay').addEventListener('click', function(e) {
    if (e.target === this) {
        saveEdit();
    }
});

// 点击日期选择器背景关闭
document.getElementById('datePickerOverlay').addEventListener('click', function(e) {
    if (e.target === this) {
        closeDatePicker();
    }
});

// 点击日期待办弹窗背景关闭
document.getElementById('dayTodoOverlay').addEventListener('click', function(e) {
    if (e.target === this) {
        closeDayTodoEditor();
    }
});

// 在overlay上也阻止右键菜单并确认保存
document.getElementById('editOverlay').addEventListener('contextmenu', function(e) {
    e.preventDefault();
    saveEdit();
    return false;
});

// 阻止modal-box内的点击事件冒泡到overlay
document.querySelectorAll('.modal-box').forEach(box => {
    box.addEventListener('click', function(e) {
        e.stopPropagation();
    });
});

// 阻止整个页面的默认右键菜单，并在右键时确认保存编辑
document.addEventListener('contextmenu', function(e) {
    // 待办区里保留输入框的右键菜单，其余位置一律屏蔽
    if (e.target.closest('.todo-panel') && e.target.tagName !== 'INPUT') {
        e.preventDefault();
        return false;
    }

    // 只在日历容器内阻止右键菜单
    if (e.target.closest('.calendar-container')) {
        e.preventDefault();
        // 确认并保存编辑器内容（如果是打开的）
        const overlay = document.getElementById('editOverlay');
        // 编辑框刚关掉、还在播退场动画（is-leaving）时画面上还看得见，但它已经关了，不能再保存一次。
        if (getComputedStyle(overlay).display !== 'none' && !overlay.classList.contains('is-leaving')) {
            saveEdit();
        }
        return false;
    }
});

// 高度滑块事件监听
document.getElementById('heightSlider').addEventListener('input', (e) => {
    const sliderValue = parseFloat(e.target.value);
    updateCellHeight(sliderValue);
    saveCellHeight(sliderValue);
});

// ========================================
// 链接预览提示框
// ========================================

/**
 * 显示链接预览提示框
 */
function showLinkTooltip(e) {
    const link = e.target.closest('a[data-link-preview]');
    if (!link) return;
    
    const tooltip = document.getElementById('linkTooltip');
    const previewText = link.getAttribute('data-link-preview');
    
    tooltip.textContent = previewText;
    tooltip.style.display = 'block';
    
    // 定位提示框在鼠标下方
    const x = e.clientX;
    const y = e.clientY;
    
    tooltip.style.left = x + 10 + 'px';
    tooltip.style.top = y + 10 + 'px';
}

/**
 * 隐藏链接预览提示框
 */
function hideLinkTooltip() {
    const tooltip = document.getElementById('linkTooltip');
    tooltip.style.display = 'none';
}

/**
 * 更新提示框位置
 */
function updateTooltipPosition(e) {
    const tooltip = document.getElementById('linkTooltip');
    if (tooltip.style.display === 'none') return;
    
    const x = e.clientX;
    const y = e.clientY;
    
    tooltip.style.left = x + 10 + 'px';
    tooltip.style.top = y + 10 + 'px';
}

// 监听整个文档的鼠标移动事件
document.addEventListener('mouseover', showLinkTooltip);
document.addEventListener('mouseout', (e) => {
    const link = e.target.closest('a[data-link-preview]');
    if (link) {
        hideLinkTooltip();
    }
});
document.addEventListener('mousemove', updateTooltipPosition);

// ========================================
// 桌面小部件控制功能（仅在 Electron 环境下有效）
// ========================================

// 检查是否在 Electron 环境
const isElectron = navigator.userAgent.toLowerCase().indexOf('electron') > -1;

let windowFitTimer = null;
let calendarResizeObserver = null;
let isFittingWindow = false;
let pendingWindowFit = false;

/**
 * 测量日历实际高度，并通知 Electron 调整外层窗口。
 * 使用短暂防抖，避免拖动高度滑块时频繁重设窗口尺寸。
 */
function scheduleWindowFit() {
    // 正在调整时先记下来，等这一轮结束后补一次，避免请求被丢掉。
    if (isFittingWindow) {
        pendingWindowFit = true;
        return;
    }

    clearTimeout(windowFitTimer);
    windowFitTimer = setTimeout(fitWindowToContent, 40);
}

/**
 * 返回窗口所在屏幕的可用高度（去掉任务栏）。
 */
function getAvailableScreenHeight() {
    if (isElectron && window.require) {
        try {
            const { ipcRenderer } = window.require('electron');
            const height = Number(ipcRenderer.sendSync('get-work-area-height'));
            if (height > 0) return height;
        } catch (error) {
            console.log('获取屏幕可用高度失败:', error);
        }
    }
    return window.screen ? window.screen.availHeight : 0;
}

/**
 * 所有一级工作区都位于主容器内，以当前可见内容的最低沿测量。
 */
function measureContentHeight() {
    const calendar = document.querySelector('.calendar-container');
    if (!calendar) return 0;

    const bottom = calendar.getBoundingClientRect().bottom;

    // 额外保留少量空间，避免容器阴影被透明窗口边缘裁切。
    return Math.ceil(bottom + 28);
}

/**
 * 内容放得下时窗口跟随工作区伸展；超过屏幕可用高度时允许整体滚动。
 */
function fitWindowToContent() {
    const calendar = document.querySelector('.calendar-container');
    if (!calendar) return;

    // A user-selected native height owns the viewport. Content changes and
    // workspace switches must not shrink it back to their previous natural size.
    if (window.chronicleWindowSize && window.chronicleWindowSize.mode === 'manual') {
        document.body.classList.remove('content-overflow');
        return;
    }

    isFittingWindow = true;
    try {
        const desiredHeight = measureContentHeight();
        const availableHeight = getAvailableScreenHeight();

        if (isElectron && window.require) {
            try {
                const { ipcRenderer } = window.require('electron');
                ipcRenderer.send('resize-window-to-content', desiredHeight);
            } catch (error) {
                console.log('自动调整窗口高度失败:', error);
            }
        }

        // 原生窗口会限制在屏幕内，过长的工作区由页面滚动保证可达。
        const stillTooTall = availableHeight > 0 && desiredHeight > availableHeight + 2;
        document.body.classList.toggle('content-overflow', stillTooTall);
    } finally {
        // 上面的改动会触发 ResizeObserver，稍等片刻再解锁避免来回抖动。
        setTimeout(() => {
            isFittingWindow = false;
            if (pendingWindowFit) {
                pendingWindowFit = false;
                scheduleWindowFit();
            }
        }, 150);
    }
}

// 如果在 Electron 环境下，给 body 添加 widget-mode 类
if (isElectron) {
    document.body.classList.add('widget-mode');
}

// 窗口控制函数
function minimizeWindow() {
    if (isElectron && window.require) {
        try {
            const { ipcRenderer } = window.require('electron');
            ipcRenderer.send('window-minimize');
        } catch (error) {
            console.log('最小化失败:', error);
        }
    }
}

function closeWindow() {
    if (isElectron && window.require) {
        try {
            const { ipcRenderer } = window.require('electron');
            ipcRenderer.send('window-close');
        } catch (error) {
            console.log('关闭失败:', error);
        }
    } else {
        window.close();
    }
}

function quitApp() {
    if (isElectron && window.require) {
        try {
            const { ipcRenderer } = window.require('electron');
            ipcRenderer.send('app-quit');
        } catch (error) {
            console.log('退出失败:', error);
        }
    } else {
        window.close();
    }
}

// ========================================
// 全局字体大小控制
// ========================================

/**
 * 加载全局字体大小
 */
function loadGlobalFontSize() {
    const savedFontSize = appStorage.getItem('globalFontSize');
    const fontSize = savedFontSize ? parseInt(savedFontSize) : 15; // 默认15px
    
    const slider = document.getElementById('globalFontSizeSlider');
    const valueDisplay = document.getElementById('globalFontSizeValue');
    
    if (slider) {
        slider.value = fontSize;
    }
    if (valueDisplay) {
        valueDisplay.textContent = fontSize + 'px';
    }
    
    applyGlobalFontSize(fontSize);
}

// ========================================
// 整体透明度控制
// ========================================

/**
 * 加载透明度设置
 */
function loadOpacity() {
    const savedOpacity = appStorage.getItem('widgetOpacity');
    const opacity = savedOpacity ? parseFloat(savedOpacity) : 0.35; // 默认0.35
    
    const slider = document.getElementById('opacitySlider');
    const valueDisplay = document.getElementById('opacityValue');
    
    if (slider) {
        slider.value = opacity;
    }
    if (valueDisplay) {
        valueDisplay.textContent = Math.round(opacity * 100) + '%';
    }
    
    applyOpacity(opacity);
}

/**
 * 更新透明度
 */
function updateOpacity(value) {
    const opacity = parseFloat(value);
    
    // 更新显示
    const valueDisplay = document.getElementById('opacityValue');
    if (valueDisplay) {
        valueDisplay.textContent = Math.round(opacity * 100) + '%';
    }
    
    // 应用透明度
    applyOpacity(opacity);
    
    // 保存设置
    appStorage.setItem('widgetOpacity', opacity);
}

/**
 * 应用透明度到CSS变量
 */
function applyOpacity(opacity) {
    document.documentElement.style.setProperty('--widget-opacity', opacity);
}

/**
 * 更新全局字体大小
 */
function updateGlobalFontSize(value) {
    if (window.ChronicleFonts) return window.ChronicleFonts.set('calendar', value);
    const fontSize = Math.min(32, Math.max(10, parseInt(value) || 15));
    appStorage.setItem('globalFontSize', fontSize);
    applyGlobalFontSize(fontSize);
    // Display preferences must never remove explicit per-cell formatting.
}

/**
 * 应用全局字体大小
 */
function applyGlobalFontSize(fontSize) {
    // 设置CSS变量
    document.documentElement.style.setProperty('--global-font-size', fontSize + 'px');
}

/**
 * 清理数据：移除fontSize属性
 * @param {boolean} forceAll - 如果为true，删除所有单元格的fontSize；如果为false，只删除与全局相同的
 */
function cleanupFontSizeData(forceAll = false) {
    const globalFontSize = window.ChronicleFonts?.get().calendar ?? parseInt(appStorage.getItem('globalFontSize') || '15');
    let hasChanges = false;
    
    for (let key in dayData) {
        if (forceAll) {
            // 强制删除所有单元格的fontSize设置
            if (dayData[key].fontSize !== undefined) {
                delete dayData[key].fontSize;
                hasChanges = true;
            }
        } else {
            // 只删除与全局设置相同的，或者是默认的15
            if (dayData[key].fontSize === globalFontSize || dayData[key].fontSize === 15) {
                delete dayData[key].fontSize;
                hasChanges = true;
            }
        }
    }
    
    if (hasChanges) {
        saveData();
        if (forceAll) {
            console.log('已清除所有单元格的字体大小设置，统一使用全局字体大小');
        } else {
            console.log('已清理与全局字体大小相同的单元格字体设置');
        }
    }
}

// ========================================
// 初始化
// ========================================

// 静态页面的自动翻译不碰 textarea（里面是正文），日记正文框的提示文字在这里换成当前语言。
{
    const diaryInput = document.getElementById('diaryContent');
    if (diaryInput) {
        diaryInput.placeholder = T('今天发生了什么…（支持 Markdown）');
        diaryInput.setAttribute('aria-label', T('日记正文'));
    }
}

loadTables();
loadCustomTags(); // 加载用户自定义标签（默认为空）
loadGlobalFontSize(); // 先加载全局字体大小
applyOpacity(1); // 统一使用原生窗口不透明度；背景不再单独调节
// Explicit per-cell font choices are content formatting and remain untouched.
renderCalendar(); // 渲染日历
// 没有同步模块（直接用浏览器打开）时，启动后即做一次性整理；有同步模块时由它在首次同步后调用。
window.addEventListener('load', () => { if (!window.ChronicleDesktopSync) migrateCalendarPages(); });
loadCellHeight(); // 加载单元格高度

// 监听日历自身尺寸变化：月份行数、标签换行、窗口宽度变化都会自动重新适配高度。
if (isElectron && window.ResizeObserver) {
    calendarResizeObserver = new ResizeObserver(scheduleWindowFit);
    calendarResizeObserver.observe(document.querySelector('.calendar-container'));
}
scheduleWindowFit();
