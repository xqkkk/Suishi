/* 日历里“这一天”的展示页（电脑与手机共用）。
 * 点开写了内容的格子先看：文字排好版（链接可点、图片就位）、标签、颜色，以及当天的待办、日记、备忘录；
 * 点“编辑”才进入原来的编辑框，编辑框关掉后回到这里并显示最新内容。空格子不经过这里，直接进编辑框。
 * 搜索结果、回顾里的日历记录也先到这里；这一天不在眼前的月历里时多一个“跳到这一天”。
 * 外壳和排版用日记阅读页的同一套（ChronicleDiaryReader），所以日记、备忘录、日历三处的阅读页长得一样。
 * 只读：这里不写任何记录。勾选待办、打开日记 / 备忘录、编辑、跳转都交回调用方原有的函数。 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleCalendarReader = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const T = (text, params, context) => {
        let api = root.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    const COLORS = ['green', 'blue', 'yellow', 'red', 'purple', 'orange', 'pink', 'gray'];

    /** 2026-11-08、2026-11-8 → [2026, 11, 8]；不是合法日期时返回 null。 */
    function parts(key) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
        if (!match) return null;
        const [y, m, d] = match.slice(1).map(Number), date = new Date(Date.UTC(y, m - 1, d));
        return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? [y, m, d] : null;
    }
    const canonical = key => { const value = parts(key); return value ? value.join('-') : ''; };
    function dateLabel(key) {
        const value = parts(key);
        if (!value) return String(key || '');
        const [y, m, d] = value;
        return T('{y}年{m|month}月{d}日 周{w|weekday}', { y, m, d, w: new Date(Date.UTC(y, m - 1, d)).getUTCDay() });
    }
    /** 一格的标识（阅读页外壳用它当“当前这一篇”）。 */
    const keyOf = (tableId, dateKey) => JSON.stringify([String(tableId), canonical(dateKey) || String(dateKey)]);
    function parseKey(key) { try { const value = JSON.parse(key); return Array.isArray(value) && value.length === 2 ? { tableId: String(value[0]), dateKey: String(value[1]) } : null; } catch (_) { return null; } }

    /** 这一格有没有可以看的内容：写了文字，或者标了标签。只有颜色、只有当天待办的格子点开仍然直接编辑。 */
    function hasContent(cell) {
        return Boolean(cell && (String(cell.text || '').trim() || (Array.isArray(cell.tags) && cell.tags.some(tag => String(tag || '').trim()))));
    }
    /** 页面里这一天的格子（日期写成 2026-11-8 或 2026-11-08 都认）。 */
    function cellOf(table, dateKey) {
        const data = table && table.data && typeof table.data === 'object' ? table.data : {}, wanted = canonical(dateKey);
        if (Object.prototype.hasOwnProperty.call(data, dateKey) && data[dateKey]) return { key: dateKey, cell: data[dateKey] };
        const key = wanted ? Object.keys(data).find(name => canonical(name) === wanted) : '';
        return key && data[key] ? { key, cell: data[key] } : { key: dateKey, cell: null };
    }
    function todosOf(table, dateKey) {
        const map = table && table.todoData && typeof table.todoData === 'object' ? table.todoData : {}, wanted = canonical(dateKey);
        const key = Object.prototype.hasOwnProperty.call(map, dateKey) ? dateKey : wanted ? Object.keys(map).find(name => canonical(name) === wanted) : '';
        return (key && Array.isArray(map[key]) ? map[key] : []).filter(todo => todo && typeof todo.id === 'string' && !todo.deleted)
            .map(todo => ({ id: todo.id, text: String(todo.text || ''), done: Boolean(todo.done), urgent: Boolean(todo.urgent), important: Boolean(todo.important) }));
    }

    /**
     * 把一格整理成展示页要显示的内容（ChronicleDiaryReader.article 的 view，外加待办、日记、备忘录几项），不修改任何数据。
     * target：{ tableId, dateKey }。sources：
     *   tables   全部页面 { [id]: { name, data, todoData, archived } }
     *   doc      同步文档（位置、天气、记录时间，以及与日记的关联）；可以不给
     *   journals 当天的日记 [{ id, title }]；journalsLocked 为 true 时只提示“已锁定”
     *   memos    当天的备忘录 [{ id, title, preview }]
     *   jump     这一天不在眼前的月历里：显示“跳到这一天”
     * 页面不存在、已归档，或这一格已经没有可看的内容时返回 null（调用方关掉展示页）。
     */
    function describe(target, sources = {}) {
        const tables = sources.tables || {}, table = target && Object.prototype.hasOwnProperty.call(tables, target.tableId) ? tables[target.tableId] : null;
        if (!table || table.archived === true) return null;
        const { key, cell } = cellOf(table, target.dateKey);
        if (!hasContent(cell)) return null;
        const text = String(cell.text || ''), tags = (Array.isArray(cell.tags) ? cell.tags : []).map(tag => String(tag || '').trim()).filter(Boolean);
        const pages = Object.values(tables).filter(item => item && item.archived !== true).length;
        const Model = root.CalendarSyncModel, Context = root.ChronicleDiaryContext, Attachments = root.ChronicleDiaryAttachments, Links = root.ChronicleCalendarJournal;
        const locked = Boolean(sources.journalsLocked);
        let details = {}, records = [];
        if (sources.doc && Model && typeof Model.readCellMetadata === 'function') {
            try { const metadata = Model.readCellMetadata(sources.doc, target.tableId, key) || {}; details = metadata.details || {}; records = metadata.sources || []; } catch (_) { details = {}; records = []; }
        }
        const condition = details.weather && details.weather.condition, temperature = details.weather && details.weather.temperature;
        const weather = [condition ? (Context && Context.weatherLabel ? Context.weatherLabel(condition) : String(condition)) : '', temperature === null || temperature === undefined ? '' : String(temperature)].filter(Boolean).join(' ');
        const stamps = [], created = details.createdAt || details.recordedAt, modified = details.modifiedAt;
        if (Context && Context.formatTimestamp && Number.isFinite(created) && created > 0) stamps.push(T('创建：{time}', { time: Context.formatTimestamp(created, details.timeZone) }));
        if (Context && Context.formatTimestamp && Number.isFinite(modified) && modified > 0 && modified !== created) stamps.push(T('更新：{time}', { time: Context.formatTimestamp(modified, details.timeZone) }));
        // 记录时用的设备，写法和日记阅读页相同。
        const device = root.ChronicleDiaryReader && root.ChronicleDiaryReader.deviceText ? root.ChronicleDiaryReader.deviceText(details.device) : '';
        if (device) stamps.push(T('设备：{device}', { device }));
        // 图片有两处来源：这一格同时记作日记时，文字里插的图在那篇日记的附件里；另外是以前并进这一格的旧记录带的图，排在文字后面。
        // 日记上锁时都不显示（和编辑框一致）。
        const attachments = new Map();
        let linkedId = '';
        if (!locked && sources.doc && Links && typeof Links.getLink === 'function') {
            let link = null; try { link = Links.getLink(sources.doc, target.tableId, key); } catch (_) { link = null; }
            if (link && link.id) {
                linkedId = link.id;
                for (const asset of Attachments && Attachments.list ? Attachments.list(link) || [] : []) if (asset && asset.kind === 'image') attachments.set(asset.id, asset);
            }
        }
        const loose = [];
        if (!locked && Attachments && Attachments.list) for (const source of records) {
            if (!source || !source.snapshot) continue;
            for (const asset of Attachments.list(source.snapshot) || []) {
                if (!asset || asset.kind !== 'image') continue;
                if (!attachments.has(asset.id) || attachments.get(asset.id).legacy) attachments.set(asset.id, asset);
                if (!loose.includes(asset.id)) loose.push(asset.id);
            }
        }
        const inText = id => text.includes('(chronicle-asset:' + id + ')');
        return {
            id: keyOf(target.tableId, key), tableId: String(target.tableId), dateKey: key,
            title: '', date: dateLabel(key), time: '', pinned: false, mood: '', weather,
            location: String(details.location && details.location.address || ''), category: '', tags, origin: '',
            meta: pages > 1 && table.name ? [String(table.name)] : [], pageName: String(table.name || ''),
            isEvent: false, eventSummary: '', body: text, format: 'markdown', breaks: true,
            attachments: Array.from(attachments.values()), looseImages: loose.filter(id => !inText(id)), files: [], linked: [],
            color: '', colorName: COLORS.includes(cell.color) ? cell.color : '', stamps: stamps.join(' · '),
            emptyText: T('这一天只标了标签，没有写文字。'),
            todos: todosOf(table, key), journals: locked ? [] : (sources.journals || []).map(item => ({ id: String(item.id), title: String(item.title || ''), linked: item.id === linkedId })),
            journalsLocked: locked, memos: (sources.memos || []).map(item => ({ id: String(item.id), title: String(item.title || ''), preview: String(item.preview || '') })),
            jump: Boolean(sources.jump)
        };
    }

    /**
     * options：
     *   mobile / mount / document   同 ChronicleDiaryReader.create
     *   getTables()                 全部页面
     *   getDoc()                    同步文档（可省略）
     *   journals(dateKey)           当天的日记：{ locked, entries: [{ id, title }] }（可省略）
     *   loadMemos(dateKey)          当天的备忘录（Promise）：[{ id, title, preview }]（可省略）
     *   isShown(target)             这一天是不是就在眼前的月历里（是的话不显示“跳到这一天”）
     *   onEdit(target)              点“编辑”：打开这一天的编辑框（需要的话先切到那一页、那个月）
     *   onJump(target)              点“跳到这一天”
     *   menu(target)                “更多”里的操作（与格子的右键 / 长按菜单同一份）
     *   onToggleTodo(target, id)    勾选 / 取消勾选当天待办；不给就只显示、不能点
     *   onOpenJournal(id) / onOpenMemo(id) / onUnlock()
     *   onVisibility(open)          打开、关闭时通知调用方（手机用它接管返回键）
     * 返回 { open(target), refresh(), close(), focus(), isOpen(), current() }。
     */
    function create(options = {}) {
        const Reader = root.ChronicleDiaryReader, doc = options.document || root.document;
        if (!Reader || !Reader.create) return null;
        const make = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
        // 当天的备忘录要异步读：读到之后再刷新一次。只记当前打开的这一天。
        let memoKey = '', memoList = [], memoTicket = 0;
        function loadMemos(target) {
            const key = keyOf(target.tableId, target.dateKey);
            if (memoKey !== key) { memoKey = key; memoList = []; }
            if (!options.loadMemos) return;
            const ticket = ++memoTicket;
            Promise.resolve().then(() => options.loadMemos(target.dateKey)).then(list => {
                if (ticket !== memoTicket || memoKey !== key) return;
                memoList = Array.isArray(list) ? list : [];
                if (shell.isOpen() && shell.currentId() === key) shell.refresh();
            }).catch(() => { /* 读不到备忘录时只是少显示这一块 */ });
        }
        function view(key) {
            const target = parseKey(key);
            if (!target) return null;
            let journals = { locked: false, entries: [] };
            if (options.journals) { try { journals = options.journals(target.dateKey) || journals; } catch (_) { journals = { locked: false, entries: [] }; } }
            return describe(target, { tables: options.getTables ? options.getTables() : {}, doc: options.getDoc ? options.getDoc() : null,
                journals: journals.entries || [], journalsLocked: Boolean(journals.locked), memos: memoKey === key ? memoList : [],
                jump: Boolean(options.onJump) && !(options.isShown && options.isShown(target)) });
        }
        function section(title, className) {
            const box = make('section', 'calendar-reader-section' + (className ? ' ' + className : ''));
            box.append(make('h3', 'calendar-reader-heading', title));
            return box;
        }
        function rows(box, items, open, hint) {
            const list = make('div', 'calendar-reader-list');
            for (const item of items) {
                const row = make('button', 'calendar-reader-row' + (item.preview ? ' has-preview' : '')); row.type = 'button';
                row.append(make('span', 'calendar-reader-row-title', item.title));
                if (item.preview) row.append(make('span', 'calendar-reader-row-preview', item.preview));
                row.append(make('span', 'calendar-reader-row-hint', hint(item)));
                row.onclick = () => open(item.id);
                list.append(row);
            }
            box.append(list);
        }
        /** 正文排好之后：日期那一行加上颜色和“跳到这一天”，下面接当天的待办、日记、备忘录。 */
        function decorate(article, value) {
            const target = { tableId: value.tableId, dateKey: value.dateKey };
            const meta = article.querySelector('.diary-reader-meta');
            if (meta && value.colorName) { const swatch = make('span', 'calendar-color calendar-reader-color ' + value.colorName); swatch.setAttribute('aria-hidden', 'true'); meta.prepend(swatch); }
            if (meta && value.jump) {
                const jump = make('button', 'calendar-reader-jump', T('跳到这一天')); jump.type = 'button';
                jump.title = T('在日历里翻到这一天');
                jump.onclick = () => { shell.close(); options.onJump(target); };
                meta.append(jump);
            }
            const stamps = article.querySelector('.diary-reader-stamps'), add = node => { if (stamps) stamps.before(node); else article.append(node); };
            if (value.todos.length) {
                const box = section(T('当天待办 · {n} 项', { n: value.todos.length }), 'calendar-reader-todos'), list = make('div', 'calendar-reader-list');
                for (const todo of value.todos) {
                    const row = make('label', 'calendar-reader-todo' + (todo.done ? ' is-done' : '')), check = make('input');
                    check.type = 'checkbox'; check.checked = todo.done; check.disabled = !options.onToggleTodo;
                    check.onchange = () => { options.onToggleTodo(target, todo.id); shell.refresh(); };
                    row.append(check, make('span', 'calendar-reader-todo-text', todo.text));
                    if (todo.urgent) row.append(make('span', 'calendar-reader-flag is-urgent', T('紧急')));
                    if (todo.important) row.append(make('span', 'calendar-reader-flag is-important', T('重要')));
                    list.append(row);
                }
                box.append(list); add(box);
            }
            if (value.journalsLocked) {
                const box = section(T('当天日记'), 'calendar-reader-journals');
                if (options.onUnlock) { const unlock = make('button', 'calendar-reader-row', T('解锁后查看当天日记')); unlock.type = 'button'; unlock.onclick = () => Promise.resolve(options.onUnlock()).then(() => shell.refresh()); box.append(unlock); }
                else box.append(make('p', 'calendar-reader-note', T('日记已锁定，解锁后查看。')));
                add(box);
            } else if (value.journals.length) {
                const box = section(T('当天日记 · {n} 篇', { n: value.journals.length }), 'calendar-reader-journals');
                rows(box, value.journals.map(item => ({ ...item, title: item.title || T('未命名日记') })), id => { if (options.onOpenJournal) options.onOpenJournal(id); }, item => item.linked ? T('已关联 · 打开') : T('打开'));
                add(box);
            }
            if (value.memos.length) {
                const box = section(T('当天备忘录 · {n} 条', { n: value.memos.length }), 'calendar-reader-memos');
                rows(box, value.memos.map(item => ({ ...item, title: item.title || T('未命名备忘录') })), id => { if (options.onOpenMemo) options.onOpenMemo(id); }, () => T('打开'));
                add(box);
            }
        }
        const shell = Reader.create({
            mobile: Boolean(options.mobile), mount: options.mount, document: doc,
            className: 'calendar-reader', label: T('查看这一天'), heading: () => T('日历'),
            describe: view, decorate,
            onEdit: key => { const target = parseKey(key); if (target && options.onEdit) options.onEdit(target); },
            menu: options.menu ? key => { const target = parseKey(key); return target ? options.menu(target) || [] : []; } : null,
            onVisibility: open => { if (!open) { memoTicket++; memoKey = ''; memoList = []; } if (options.onVisibility) options.onVisibility(open); }
        });
        return {
            /** 打开某一页某一天的展示页；这一格没有可看的内容（或页面已归档）时返回 false，调用方改为直接编辑。 */
            open(target) {
                if (!target || !canonical(target.dateKey)) return false;
                const key = keyOf(target.tableId, target.dateKey);
                if (memoKey !== key) { memoKey = key; memoList = []; }
                if (!shell.open(key)) return false;
                loadMemos(target);
                return true;
            },
            /** 内容变了（编辑框保存、勾了待办、别的设备同步过来）就重画；这一格被清空了就关掉。 */
            refresh() { shell.refresh(); },
            close() { shell.close(); },
            focus() { shell.focus(); },
            isOpen: () => shell.isOpen(),
            current: () => shell.isOpen() ? parseKey(shell.currentId()) : null,
            destroy() { shell.destroy(); }
        };
    }
    return { create, describe, hasContent, dateLabel, keyOf, parseKey, cellOf, COLORS };
});
