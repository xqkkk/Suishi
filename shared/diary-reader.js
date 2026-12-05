/* 日记阅读页（电脑与手机共用）。点开一篇日记先看排版好的内容：Markdown 渲染出来，图片在正文里就位；
 * 点“编辑”才进入编辑器，编辑器关掉后回到阅读页并显示最新内容。只读：不写任何记录。
 * 日记数据由调用方提供（getEntry / getDoc / categoryName）；打开编辑器、打开关联记录也交回调用方。
 * 排版好的正文（article()）备忘录的阅读页也用同一份，两边的字号、间距、标签样式因此完全一致。
 * 日历里“这一天”的展示页（shared/calendar-reader.js）用的也是这里的外壳和排版，只是内容由它自己提供。 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryReader = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const T = (text, params, context) => {
        let api = root.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };

    /** 2026-11-8 → “2026年11月8日 周日”；不是合法日期时原样返回。 */
    function dateLabel(key) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
        if (!match) return String(key || '');
        const [y, m, d] = match.slice(1).map(Number), date = new Date(Date.UTC(y, m - 1, d));
        if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return String(key);
        return T('{y}年{m|month}月{d}日 周{w|weekday}', { y, m, d, w: date.getUTCDay() });
    }

    /**
     * “那年今日”里一条日记是哪一年的（电脑与手机共用）：按日历上的年份算，1 年前写“去年”，2 年前写“前年”，再早的写“N 年前”。
     * 用户 2026-12-03 要求改成“去年”“前年”这种说法（原来一律写“N 年前”）。
     */
    function yearsAgoLabel(years) {
        const n = Number(years);
        return n === 1 ? T('去年') : n === 2 ? T('前年') : T('{n} 年前', { n });
    }

    /** 记录这篇内容的设备：“名字 · 系统”（日记、日历“这一天”的阅读页共用）；什么都没记时是空字符串。 */
    function deviceText(device) {
        if (!device || typeof device !== 'object') return '';
        const platforms = { android: 'Android', macos: 'macOS', darwin: 'macOS', windows: 'Windows', win32: 'Windows', browser: T('浏览器') };
        const platform = platforms[String(device.platform || '').toLowerCase()] || String(device.platform || '');
        return [String(device.name || '').trim(), [platform, String(device.osVersion || '').trim()].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    }

    /**
     * 把一篇日记整理成阅读页要显示的内容，不修改 entry 和 doc。
     * options.categoryName(id) 返回类别名；options.linked(entry) 返回关联的事件记录（可选）。
     */
    function describe(entry, doc, options = {}) {
        const Native = root.ChronicleDiaryNative, Events = root.ChronicleDiaryEvents, Context = root.ChronicleDiaryContext;
        const details = entry.details || (Native ? Native.detailsForEntry(entry) : null) || {};
        const body = Native ? Native.visibleBody(entry.content) : String(entry.content || '');
        const attachments = root.ChronicleDiaryAttachments ? root.ChronicleDiaryAttachments.list(entry) : (entry.attachments || []);
        const isEvent = details.recordKind === 'event';
        const eventText = record => {
            if (!Events) return T('事件记录', null, 'summary');
            try {
                const event = Events.readEvent(record), type = Events.getEventType(doc, event.typeId);
                const name = type ? Events.readEventType(type).name : T('事件'), value = Events.summarizeEvent(record, doc);
                return value === name ? name : name + ' · ' + value;
            } catch (_) { return T('事件记录', null, 'summary'); }
        };
        const time = details.occurredAt && Native ? (Native.dateTimeParts(details.occurredAt, details.timeZone) || {}).time || '' : '';
        const condition = details.weather && details.weather.condition, temperature = details.weather && details.weather.temperature;
        const weather = [condition ? (Context ? Context.weatherLabel(condition) : String(condition)) : '', temperature === null || temperature === undefined ? '' : String(temperature)].filter(Boolean).join(' ');
        const mood = entry.mood ? (root.ChronicleMoodPicker && root.ChronicleMoodPicker.label ? root.ChronicleMoodPicker.label(entry.mood) : String(entry.mood)) : '';
        const category = entry.category && options.categoryName ? options.categoryName(entry.category) || '' : '';
        const origin = root.ChronicleDiaryDates && root.ChronicleDiaryDates.originLabel ? root.ChronicleDiaryDates.originLabel(entry, doc) || '' : '';
        const looseImages = root.ChronicleDiaryImages ? root.ChronicleDiaryImages.looseImages(entry.images || [], body) : [];
        const stamps = [];
        if (Context && details.recordedAt) stamps.push(T('创建：{time}', { time: Context.formatTimestamp(details.recordedAt, details.timeZone) }));
        if (Context && details.modifiedAt && details.modifiedAt !== details.recordedAt) stamps.push(T('更新：{time}', { time: Context.formatTimestamp(details.modifiedAt, details.timeZone) }));
        // 记录时用的设备（用户 2026-12-03：“日记的展示页面中记录的设备也展示吧”）。
        const device = deviceText(details.device);
        if (device) stamps.push(T('设备：{device}', { device }));
        const color = /^#[\da-f]{6}$/i.test(details.appearance && details.appearance.color || '') && details.appearance.color.toLowerCase() !== '#f8f8f8' ? details.appearance.color : '';
        return {
            id: entry.id, title: String(entry.title || ''), date: dateLabel(entry.date), time, pinned: Boolean(details.pinnedAt),
            mood, weather, location: String(details.location && details.location.address || ''), category, tags: (entry.tags || []).slice(),
            isEvent, eventSummary: isEvent ? eventText(entry) : '', origin, body, format: details.format === 'markdown' ? 'markdown' : 'plain',
            attachments, looseImages, files: attachments.filter(item => item && item.kind !== 'image'),
            linked: !isEvent && options.linked ? (options.linked(entry) || []).map(item => ({ id: item.id, text: eventText(item) })) : [],
            color, stamps: stamps.join(' · ')
        };
    }

    /** “更多”按钮上的三个点（日记、备忘录的阅读页与编辑页共用）。 */
    function moreIcon(doc) {
        const NS = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '22'); svg.setAttribute('height', '22'); svg.setAttribute('fill', 'currentColor'); svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('class', 'chronicle-more-icon');
        for (const x of [5, 12, 19]) { const dot = doc.createElementNS(NS, 'circle'); dot.setAttribute('cx', String(x)); dot.setAttribute('cy', '12'); dot.setAttribute('r', '1.7'); svg.append(dot); }
        return svg;
    }

    /**
     * 排版好的一篇内容（日记、备忘录的阅读页共用）。view 的字段见 describe()；备忘录没有的留空即可。另外可带：
     *   view.meta       日期那一行后面追加的几段小字（如修改时间、字数）
     *   view.emptyText  没有正文时的那句话
     *   view.getMedia   取图片的附件库（不给就用正文渲染模块里配置好的）
     *   view.breaks     Markdown 正文里单个换行也换行（日历格子的文字）
     * options.onOpenEntry(id) 点关联事件。
     */
    function article(doc, view, options = {}) {
        const make = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
        const renderOptions = extra => Object.assign({ attachments: view.attachments || [] }, view.getMedia ? { getMedia: view.getMedia } : {}, view.breaks ? { breaks: true } : {}, extra);
        const article = make('article', 'diary-reader-article');
        const meta = make('div', 'diary-reader-meta');
        if (view.pinned) meta.append(make('span', 'diary-reader-pin', T('置顶', null, 'state')));
        if (view.date) meta.append(make('span', 'diary-reader-date', view.date));
        for (const [cls, text] of [['time', view.time], ['mood', view.mood], ['weather', view.weather], ['location', view.location]]) if (text) meta.append(make('span', 'diary-reader-' + cls, text));
        for (const text of view.meta || []) if (text) meta.append(make('span', 'diary-reader-note', text));
        if (meta.childElementCount) article.append(meta);
        if (view.title) article.append(make('h2', 'diary-reader-title', view.title));
        const chips = make('div', 'diary-reader-chips');
        if (view.category) chips.append(make('span', 'diary-reader-category', view.category));
        for (const tag of view.tags || []) chips.append(make('span', 'diary-reader-tag', '#' + tag));
        if (view.origin) chips.append(make('span', 'diary-reader-origin', T('来自日历 · {name}', { name: view.origin })));
        if (chips.childElementCount) article.append(chips);
        if (view.eventSummary) article.append(make('p', 'diary-reader-event', view.eventSummary));
        const Markdown = root.ChronicleDiaryMarkdown, looseImages = view.looseImages || [], files = view.files || [], linked = view.linked || [];
        if (String(view.body || '').trim()) {
            const text = make('div', 'diary-reader-text');
            if (Markdown) Markdown.render(text, view.body, renderOptions({ format: view.format })); else text.textContent = view.body;
            article.append(text);
        } else if (!view.eventSummary && !looseImages.length && !files.length) article.append(make('p', 'diary-reader-empty', view.emptyText || T('这篇日记还没有正文。')));
        // 没放进正文的图片（旧日记、导入的日记）排在正文后面，和正文里的图片一样点开看大图。
        if (looseImages.length && Markdown) {
            const gallery = make('div', 'diary-reader-gallery');
            Markdown.render(gallery, looseImages.map(id => Markdown.imageToken(id, ((view.attachments || []).find(item => item.id === id) || {}).caption || '')).join('\n\n'), renderOptions({ format: 'markdown' }));
            article.append(gallery);
        }
        if (files.length) {
            const list = make('ul', 'diary-reader-files'); list.setAttribute('aria-label', T('附件'));
            for (const file of files) {
                const item = make('li'), open = make('button', 'diary-reader-file', file.name || T('附件'));
                open.type = 'button'; open.onclick = () => { if (Markdown && Markdown.open) Markdown.open(file); };
                item.append(open); list.append(item);
            }
            article.append(list);
        }
        if (linked.length) {
            const group = make('div', 'diary-reader-linked'); group.append(make('strong', '', T('关联事件')));
            for (const item of linked) { const open = make('button', 'diary-reader-linked-item', item.text); open.type = 'button'; open.onclick = () => { if (options.onOpenEntry) options.onOpenEntry(item.id); }; group.append(open); }
            article.append(group);
        }
        if (view.stamps) article.append(make('p', 'diary-reader-stamps', view.stamps));
        if (view.color && !(root.ChronicleTheme && root.ChronicleTheme.applyCustomSurface && root.ChronicleTheme.applyCustomSurface(article, view.color))) article.style.backgroundColor = view.color;
        if (view.color) article.classList.add('has-color');
        return article;
    }

    /**
     * options：
     *   mobile            手机全屏页（沿用 full-sheet 的外观）；否则是电脑上居中的面板
     *   mount             放阅读页的元素，默认 document.body
     *   getEntry(id)      取这篇日记的最新内容；已删除或不存在时返回 null
     *   getDoc()          同步文档（事件类型、日历来源要用）
     *   categoryName(id)  类别名
     *   linked(entry)     关联的事件记录（可选）
     *   onEdit(id)        点“编辑”
     *   menu(id)          “更多”里的操作（与卡片的右键 / 长按菜单同一份）；不给就不显示“更多”
     *   onOpenEntry(id)   点关联事件
     *   onVisibility(open) 打开、关闭时通知调用方（手机用它接管返回键）
     * 别的模块复用这个外壳时（日历的“这一天”）另外给：
     *   className         外壳上额外的类名
     *   label             读屏用的名称（默认“查看日记”）
     *   describe(id)      要显示的内容（article() 的 view；须能转成 JSON，用来判断内容有没有变）。给了它就不再用 getEntry / getDoc
     *   heading(view)     顶栏上的标题（默认“日记”或“事件”）
     *   decorate(article, view, id)  正文排好之后再往里加东西（额外的按钮、分区）
     */
    function create(options = {}) {
        const doc = options.document || root.document, mobile = Boolean(options.mobile);
        const make = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
        let overlay = null, heading = null, scroller = null, currentId = null, signature = '', lastFocus = null;

        function build() {
            overlay = make('div', (mobile ? 'full-sheet diary-reader is-mobile' : 'diary-reader diary-reader-overlay') + (options.className ? ' ' + options.className : ''));
            overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', options.label || T('查看日记')); overlay.tabIndex = -1;
            const panel = mobile ? overlay : make('div', 'diary-reader-panel');
            const header = make('div', (mobile ? 'full-sheet-header ' : '') + 'diary-reader-header');
            const close = make('button', (mobile ? 'icon-btn ' : '') + 'diary-reader-close', mobile ? '✕' : T('关闭'));
            close.type = 'button'; close.setAttribute('aria-label', T('关闭')); close.onclick = () => closeReader();
            heading = make('div', (mobile ? 'full-sheet-title ' : '') + 'diary-reader-heading');
            const edit = make('button', (mobile ? 'primary-btn ' : '') + 'diary-reader-edit', T('编辑'));
            edit.type = 'button'; edit.onclick = () => { if (currentId && options.onEdit) options.onEdit(currentId); };
            header.append(close, heading, edit);
            // “更多”：手机是三个点的图标按钮，电脑是文字按钮；菜单与卡片的右键 / 长按菜单同一份。
            if (options.menu && root.ChronicleContextMenu) {
                const more = make('button', (mobile ? 'icon-btn ' : '') + 'diary-reader-more');
                more.type = 'button'; more.setAttribute('aria-label', T('更多操作')); more.setAttribute('aria-haspopup', 'menu');
                if (mobile) more.append(moreIcon(doc)); else more.textContent = T('更多');
                more.onclick = () => {
                    const items = currentId ? options.menu(currentId) || [] : [];
                    if (!items.length) return;
                    const box = more.getBoundingClientRect(), view = doc.defaultView, touch = Boolean(view && view.matchMedia && view.matchMedia('(hover: none)').matches);
                    root.ChronicleContextMenu.open({ x: box.left, y: box.bottom + 4, items, label: T('更多操作'), sheet: touch, target: more, document: doc });
                };
                edit.before(more);
            }
            scroller = make('div', (mobile ? 'full-sheet-body ' : '') + 'diary-reader-body');
            panel.append(header, scroller);
            if (!mobile) {
                overlay.append(panel);
                // 点面板外面关闭；按下和松开都在外面才算，免得选字时拖到外面误关。
                let pressedOutside = false;
                overlay.addEventListener('mousedown', event => { pressedOutside = event.target === overlay; });
                overlay.addEventListener('click', event => { if (event.target === overlay && pressedOutside) closeReader(); });
            }
            overlay.addEventListener('keydown', event => {
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeReader(); return; }
                if (event.key !== 'Tab') return;
                const fields = [...overlay.querySelectorAll('button:not(:disabled),a[href],[tabindex="0"]')].filter(node => node.getClientRects().length);
                if (!fields.length) return;
                const first = fields[0], last = fields[fields.length - 1];
                if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
            });
            (options.mount || doc.body).append(overlay);
            // 关闭时的退场动画（shared/motion.js）：类名照常立即去掉，画面多留一小会儿。
            if (root.ChronicleMotion && root.ChronicleMotion.watch) root.ChronicleMotion.watch(overlay);
        }

        function paint(view) {
            heading.textContent = options.heading ? options.heading(view) : view.isEvent ? T('事件') : T('日记');
            const content = article(doc, view, { onOpenEntry: options.onOpenEntry });
            if (options.decorate) options.decorate(content, view, currentId);
            scroller.replaceChildren(content);
        }

        function view(id) {
            if (options.describe) return options.describe(id) || null;
            const entry = options.getEntry ? options.getEntry(id) : null;
            if (!entry) return null;
            return describe(entry, options.getDoc ? options.getDoc() : null, { categoryName: options.categoryName, linked: options.linked });
        }
        /** 打开一篇日记；不存在时返回 false（调用方刷新列表）。 */
        function open(id) {
            const value = view(id);
            if (!value) return false;
            if (!overlay) build();
            const wasOpen = Boolean(currentId);
            if (!wasOpen) lastFocus = doc.activeElement;
            currentId = id; signature = JSON.stringify(value);
            paint(value); scroller.scrollTop = 0;
            overlay.classList.add('show');
            if (!wasOpen && options.onVisibility) options.onVisibility(true);
            // 焦点放到阅读页本身（不画焦点框）；按 Tab 再到“编辑”“关闭”。
            if (!wasOpen) overlay.focus({ preventScroll: true });
            return true;
        }
        /** 内容变了（编辑保存、别的设备同步过来）就重画并保持阅读位置；日记被删了就关掉。 */
        function refresh() {
            if (!currentId) return;
            const value = view(currentId);
            if (!value) { closeReader(); return; }
            const next = JSON.stringify(value);
            if (next === signature) return;
            signature = next; const top = scroller.scrollTop; paint(value); scroller.scrollTop = top;
        }
        function closeReader() {
            if (!currentId) return;
            currentId = null; signature = '';
            overlay.classList.remove('show');
            // 有退场动画时，正文等画面消失后再清空（期间又打开了别的一篇就不清）。
            const clear = () => { if (!currentId && scroller) scroller.replaceChildren(); };
            // 退场是在这一轮脚本结束时才开始的（shared/motion.js 监视类名）：晚一个微任务再看，正在退场就等它播完，否则立即清空。
            const Motion = root.ChronicleMotion;
            if (Motion && Motion.leave && Motion.isLeaving && !Motion.reduced(doc)) Promise.resolve().then(() => { if (overlay && Motion.isLeaving(overlay)) Motion.leave(overlay, { done: clear }); else clear(); });
            else clear();
            if (options.onVisibility) options.onVisibility(false);
            if (lastFocus && lastFocus.isConnected && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (_) { /* 原来的焦点已不在页面上 */ } }
            lastFocus = null;
        }
        return { open, refresh, close: closeReader, isOpen: () => Boolean(currentId), currentId: () => currentId,
            /** 把键盘焦点放回阅读页（盖在上面的编辑框关掉之后用，Esc、Tab 接着能用）。 */
            focus() { if (currentId && overlay) overlay.focus({ preventScroll: true }); },
            destroy() { closeReader(); if (overlay) overlay.remove(); overlay = null; } };
    }
    return { create, describe, dateLabel, article, moreIcon, deviceText, yearsAgoLabel };
});
