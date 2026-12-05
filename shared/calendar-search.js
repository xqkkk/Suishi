/* 在日历格子里搜索（电脑与手机共用）。只读：在各页面每个日期格子的文字和标签里找关键词，
 * 结果按日期从新到旧排。匹配方式与日记搜索一致：不分大小写的整段包含。
 * 搜索入口在日历页自己这里（panel()：一个输入框加一列结果）：电脑上结果占月历的位置，手机上是一个整屏页。
 * 点一条结果由调用方打开那一天的展示页（shared/calendar-reader.js），从展示页再决定要不要跳到那一天。 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleCalendarSearch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const T = (text, params, context) => {
        let api = root.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };

    /** 2026-11-8 → 天序号（用于排序）；不是合法日期时返回 NaN。 */
    function ordinal(key) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
        if (!match) return NaN;
        const [y, m, d] = match.slice(1).map(Number), date = new Date(Date.UTC(y, m - 1, d));
        return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.getTime() / 86400000 : NaN;
    }
    function dateLabel(key) {
        const value = ordinal(key);
        if (!Number.isFinite(value)) return String(key || '');
        const date = new Date(value * 86400000);
        return T('{y}年{m|month}月{d}日 周{w|weekday}', { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate(), w: date.getUTCDay() });
    }
    /** 关键词前后各留一小段，方便在列表里看上下文；换行压成空格。 */
    function snippet(text, index, length, radius = 28) {
        const flat = value => value.replace(/\s+/g, ' ');
        const start = Math.max(0, index - radius), end = Math.min(text.length, index + length + radius * 2);
        return { before: (start > 0 ? '…' : '') + flat(text.slice(start, index)).replace(/^ /, ''), match: flat(text.slice(index, index + length)), after: flat(text.slice(index + length, end)) + (end < text.length ? '…' : '') };
    }

    /**
     * tables：全部日历页面 { [id]: { name, data: { 'Y-M-D': { text, tags } }, archived } }。
     * 返回 { hits, total }：hits 最多 limit 条，每条 { tableId, tableName, dateKey, date, snippet: { before, match, after }, inTags }；
     * total 是全部命中数。已归档的页面不搜（界面上也看不到）。
     */
    function search(tables, keyword, options = {}) {
        const query = String(keyword || '').trim().toLowerCase(), limit = Number.isFinite(options.limit) ? options.limit : 300, hits = [];
        if (!query) return { hits, total: 0 };
        for (const [tableId, table] of Object.entries(tables || {})) {
            if (!table || table.archived === true || typeof table.data !== 'object' || !table.data) continue;
            for (const [dateKey, record] of Object.entries(table.data)) {
                if (!record) continue;
                const date = ordinal(dateKey);
                if (!Number.isFinite(date)) continue;
                const text = String(record.text || ''), tags = Array.isArray(record.tags) ? record.tags.map(String) : [];
                const index = text.toLowerCase().indexOf(query), tag = index < 0 ? tags.find(name => name.toLowerCase().includes(query)) : '';
                if (index < 0 && !tag) continue;
                // 只在标签里命中时：先写格子开头的一小段文字，再写命中的标签。
                const lead = text.replace(/\s+/g, ' ').trim();
                hits.push({ tableId, tableName: String(table.name || ''), dateKey, date, inTags: index < 0,
                    snippet: index >= 0 ? snippet(text, index, query.length) : { before: lead ? lead.slice(0, 40) + (lead.length > 40 ? '…' : '') + ' ' : '', match: '#' + tag, after: '' } });
            }
        }
        hits.sort((a, b) => b.date - a.date || a.tableName.localeCompare(b.tableName) || a.tableId.localeCompare(b.tableId));
        return { hits: hits.slice(0, limit), total: hits.length };
    }

    /**
     * 把结果画成一列可点的行：日期、页面名、带高亮的上下文。onOpen(hit) 由调用方打开那一天。
     * 返回放进列表的元素个数。
     */
    function renderHits(host, result, options = {}) {
        const doc = host.ownerDocument, make = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
        const list = make('div', 'calendar-search-results'); list.setAttribute('role', 'list'); list.setAttribute('aria-label', T('日历里的搜索结果'));
        for (const hit of result.hits) {
            const row = make('button', 'calendar-search-hit'); row.type = 'button'; row.setAttribute('role', 'listitem');
            const head = make('span', 'calendar-search-head');
            head.append(make('span', 'calendar-search-date', dateLabel(hit.dateKey)));
            if (hit.tableName) head.append(make('span', 'calendar-search-page', hit.tableName));
            const body = make('span', 'calendar-search-text');
            body.append(doc.createTextNode(hit.snippet.before), make('mark', '', hit.snippet.match), doc.createTextNode(hit.snippet.after));
            row.append(head, body);
            row.onclick = () => { if (options.onOpen) options.onOpen(hit); };
            list.append(row);
        }
        host.append(list);
        if (result.total > result.hits.length) host.append(make('p', 'calendar-search-more', T('只显示最近的 {n} 处，共 {total} 处；换个更具体的词可以缩小范围。', { n: result.hits.length, total: result.total })));
        return result.hits.length;
    }

    /**
     * 日历页的搜索：把一个输入框和一块放结果的区域接起来，边输入边找。
     * options：
     *   input        输入框
     *   host         放结果的元素
     *   getTables()  全部日历页面
     *   onOpen(hit)  点一条结果
     *   onState({ keyword, total })  每次重画之后通知调用方（电脑端据此切换“月历 / 结果”）
     *   idleText     还没输入时显示的一句话（不给就什么都不显示）
     * 返回 { refresh(), clear(), keyword() }。host.dataset.state 是 idle / hits / empty。
     */
    function panel(options) {
        const input = options.input, host = options.host, doc = host.ownerDocument;
        const make = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
        const keyword = () => String(input.value || '').trim();
        function paint() {
            const word = keyword(), result = word ? search(options.getTables ? options.getTables() : {}, word) : { hits: [], total: 0 };
            // 数据变了重画时（保存、同步），结果列表留在原来的滚动位置。
            const top = host.scrollTop;
            host.replaceChildren();
            host.dataset.state = !word ? 'idle' : result.total ? 'hits' : 'empty';
            if (!word) { if (options.idleText) host.append(make('p', 'calendar-search-note', options.idleText)); }
            else if (!result.total) host.append(make('p', 'calendar-search-note', T('日历里没有找到“{keyword}”。', { keyword: word })));
            else {
                const count = make('p', 'calendar-search-count', T('日历里找到 {n} 处', { n: result.total })); count.setAttribute('role', 'status');
                host.append(count);
                renderHits(host, result, { onOpen: options.onOpen });
            }
            host.scrollTop = top;
            if (options.onState) options.onState({ keyword: word, total: result.total });
        }
        let shown = keyword();
        input.addEventListener('input', () => { const word = keyword(); if (word !== shown) host.scrollTop = 0; shown = word; paint(); });
        return { refresh: paint, clear() { input.value = ''; shown = ''; host.scrollTop = 0; paint(); }, keyword };
    }
    return { search, renderHits, panel, dateLabel, ordinal };
});
