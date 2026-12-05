/* 表格与页面（电脑端、手机端共用）。
 * 一个“表格”由若干“页面”组成。页面就是原来的日历表 tables[id]（格子文字、颜色、标签、当天待办、普通待办），
 * 通过可同步的 book 字段 { id, name } 归入同一个表格；没有 book 字段的页面单独成为一个表格，表格名即页面名。
 * 这里只处理界面使用的旧结构（tables 对象），对象键的顺序就是页面顺序。会改动数据的函数都直接修改传入的 tables。 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleCalendarBooks = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // 界面文字的翻译（见 shared/i18n.js）。没有语言模块的环境（如后台同步线程）按中文原文显示。
    const T = (text, params, context) => {
        let translator = typeof globalThis !== 'undefined' ? globalThis.ChronicleI18n : null;
        if (!translator && typeof require === 'function') { try { translator = require('./i18n.js'); } catch (_) { translator = null; } }
        return translator ? translator.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    const MAIN_BOOK_NAME = '主表格', TODO_PAGE_NAME = '待办', ROUTINE_PAGE = 'daily routine', TODO_SUFFIX = '-todo';
    const RESERVED = ['__proto__', 'constructor', 'prototype'];
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
    const clean = (value, max = 40) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
    // 显示用的名称不截断（旧数据里的长名称原样显示）；只有用户新输入的名称限制长度。
    const shown = (value, fallback) => String(value ?? '').trim() || fallback;

    function validBook(book) {
        if (!object(book) || typeof book.id !== 'string' || !book.id || book.id.length > 160 || RESERVED.includes(book.id)) return null;
        return { id: book.id, name: clean(book.name) || '未命名表格' };
    }
    function pageIds(tables) { return Object.keys(tables || {}).filter(id => object(tables[id])); }

    /** 页面所属的表格。没有 book 字段时以页面自身 id 为表格 id、页面名为表格名。 */
    function bookOf(tables, pageId) {
        const page = own(tables, pageId) ? tables[pageId] : null;
        if (!object(page)) return null;
        const book = validBook(page.book);
        return book ? { ...book, explicit: true } : { id: pageId, name: shown(page.name, '未命名表格'), explicit: false };
    }

    /** 全部表格，按各自第一页的位置排序。pages 含已归档页面，visible 只含未归档页面；全部页面都归档时表格视为已归档。 */
    function list(tables, { includeArchived = false } = {}) {
        const books = new Map();
        for (const id of pageIds(tables)) {
            const book = bookOf(tables, id);
            let entry = books.get(book.id);
            if (!entry) books.set(book.id, entry = { id: book.id, name: book.name, explicitName: '', pages: [], visible: [] });
            if (book.explicit && !entry.explicitName) entry.explicitName = book.name;
            entry.pages.push(id);
            if (tables[id].archived !== true) entry.visible.push(id);
        }
        return [...books.values()]
            .map(entry => ({ id: entry.id, name: entry.explicitName || entry.name, pages: entry.pages, visible: entry.visible, archived: entry.visible.length === 0 }))
            .filter(book => includeArchived || !book.archived);
    }
    function find(tables, bookId) { return list(tables, { includeArchived: true }).find(book => book.id === bookId) || null; }
    function pagesOf(tables, bookId, { includeArchived = false } = {}) {
        const book = find(tables, bookId);
        return book ? (includeArchived ? book.pages : book.visible).slice() : [];
    }

    /** 列表里显示的名称：多页表格写成“表格 · 页面”，单页表格只写页面名。 */
    function label(tables, pageId, separator = ' · ') {
        const page = own(tables, pageId) ? tables[pageId] : null;
        if (!object(page)) return '';
        const name = shown(page.name, '') || T('未命名页面'), book = bookOf(tables, pageId);
        if (!book.explicit) return name;
        const group = find(tables, book.id), bookName = group ? group.name : book.name;
        return (group && group.pages.length > 1) || bookName !== name ? bookName + separator + name : name;
    }

    /** 按给定顺序重排 tables 的键（原地修改，未列出的键保持原有相对顺序排在后面）。 */
    function reorder(tables, ids) {
        const listed = ids.filter(id => own(tables, id)), seen = new Set(listed);
        for (const id of listed.concat(Object.keys(tables).filter(id => !seen.has(id)))) { const value = tables[id]; delete tables[id]; tables[id] = value; }
        return tables;
    }
    function insertAfter(tables, afterId, id) {
        const order = Object.keys(tables).filter(key => key !== id), index = order.indexOf(afterId);
        order.splice(index < 0 ? order.length : index + 1, 0, id);
        return reorder(tables, order);
    }
    function newPageId(tables, now = Date.now()) {
        let id = 'table_' + now, suffix = 0;
        while (own(tables, id)) id = 'table_' + now + '_' + (++suffix);
        return id;
    }

    /** 给表格的每一页写上同一个 book（单页表格第一次加页时调用）。 */
    function makeExplicit(tables, bookId) {
        const book = find(tables, bookId);
        if (!book) return null;
        const value = { id: book.id, name: book.name };
        for (const id of book.pages) {
            const current = validBook(tables[id].book);
            if (!current || current.id !== value.id || current.name !== value.name) tables[id].book = { ...value };
        }
        return value;
    }

    /** 在表格末尾新建一页，返回新页面 id。 */
    function addPage(tables, bookId, { id, name = T('新页面'), now } = {}) {
        const book = find(tables, bookId);
        if (!book) return '';
        const value = makeExplicit(tables, bookId), pageId = id || newPageId(tables, now);
        tables[pageId] = { name: clean(name) || T('新页面'), data: {}, todoData: {}, todos: [], book: { ...value } };
        insertAfter(tables, book.pages[book.pages.length - 1], pageId);
        return pageId;
    }

    /** 新建只有一页的表格（页面名即表格名，之后加页时才写入 book）。返回页面 id。 */
    function addBook(tables, { id, name = T('新表格'), now } = {}) {
        const pageId = id || newPageId(tables, now);
        tables[pageId] = { name: clean(name) || T('新表格'), data: {}, todoData: {}, todos: [] };
        return pageId;
    }

    /** 重命名表格。单页且未写 book 的表格直接改页面名，否则改每一页的 book.name。 */
    function renameBook(tables, bookId, name) {
        const value = clean(name), book = find(tables, bookId);
        if (!value || !book) return false;
        if (book.pages.length === 1 && book.pages[0] === bookId && !validBook(tables[bookId].book)) {
            if (tables[bookId].name === value) return false;
            tables[bookId].name = value;
            return true;
        }
        let changed = false;
        for (const id of book.pages) {
            const current = validBook(tables[id].book);
            if (!current || current.id !== book.id || current.name !== value) { tables[id].book = { id: book.id, name: value }; changed = true; }
        }
        return changed;
    }

    function renamePage(tables, pageId, name) {
        const value = clean(name);
        if (!value || !object(tables?.[pageId]) || tables[pageId].name === value) return false;
        tables[pageId].name = value;
        return true;
    }

    /** 在同一表格的可见页面之间左右移动（step 为 -1 或 1）。 */
    function movePage(tables, pageId, step) {
        const book = bookOf(tables, pageId);
        if (!book) return false;
        const visible = pagesOf(tables, book.id), index = visible.indexOf(pageId), other = visible[index + step];
        if (index < 0 || !other) return false;
        const order = Object.keys(tables), a = order.indexOf(pageId), b = order.indexOf(other);
        order[a] = other; order[b] = pageId;
        reorder(tables, order);
        return true;
    }

    /** 归档或恢复整个表格（全部页面）。 */
    function setArchived(tables, bookId, archived) {
        const book = find(tables, bookId);
        if (!book) return false;
        let changed = false;
        for (const id of book.pages) if ((tables[id].archived === true) !== Boolean(archived)) { tables[id].archived = Boolean(archived); changed = true; }
        return changed;
    }

    /** 删除整个表格（全部页面），返回被删除的页面 id。 */
    function removeBook(tables, bookId) {
        const book = find(tables, bookId);
        if (!book) return [];
        for (const id of book.pages) delete tables[id];
        return book.pages;
    }

    /** 切换到某个表格时打开哪一页：优先 preferred，否则第一页。 */
    function pageToOpen(tables, bookId, preferred) {
        const visible = pagesOf(tables, bookId);
        return visible.includes(preferred) ? preferred : (visible[0] || '');
    }

    function todoCount(page) {
        if (!object(page)) return 0;
        return (Array.isArray(page.todos) ? page.todos.length : 0) + Object.values(object(page.todoData) ? page.todoData : {}).reduce((sum, items) => sum + (Array.isArray(items) ? items.length : 0), 0);
    }
    /** 新待办默认放进哪一页：preferred 仍可用就用它，否则用待办最多的一页（并列时优先 fallback，再按页面顺序）。 */
    function todoTarget(tables, bookId, { preferred = '', fallback = '' } = {}) {
        const visible = pagesOf(tables, bookId);
        if (visible.includes(preferred)) return preferred;
        let best = visible.includes(fallback) ? fallback : (visible[0] || ''), most = todoCount(tables[best]);
        for (const id of visible) { const count = todoCount(tables[id]); if (count > most) { best = id; most = count; } }
        return best;
    }

    /**
     * 一次性整理（2.39.0 起）：原来名为 Daily Routine 的表格改成“主表格”，
     * 第一页仍叫 Daily Routine（格子内容与日历记录信息原样保留），
     * 原“待办页”的全部内容（带日期的待办与普通待办）移到第二页“待办”。
     * 新页面 id 固定为 <原 id>-todo，几台设备各自整理时结果相同；已写入 book 的表格不再处理。
     * 返回 { changed, currentId, todoPageId }：原来停在待办页时，当前页改为新的“待办”页。
     */
    function migrateRoutine(tables, { currentId = '', page = 'calendar' } = {}) {
        const result = { changed: false, currentId, todoPageId: '' };
        if (!object(tables)) return result;
        const id = pageIds(tables).find(key => !validBook(tables[key].book) && tables[key].archived !== true && clean(tables[key].name, 80).toLowerCase() === ROUTINE_PAGE);
        if (!id) return result;
        const routine = tables[id], todoId = id + TODO_SUFFIX, book = { id, name: MAIN_BOOK_NAME };
        let target = object(tables[todoId]) ? tables[todoId] : null;
        if (!target) tables[todoId] = target = { name: TODO_PAGE_NAME, data: {}, todoData: {}, todos: [] };
        if (target.archived === true) target.archived = false;
        if (!object(target.data)) target.data = {};
        if (!object(target.todoData)) target.todoData = {};
        if (!Array.isArray(target.todos)) target.todos = [];
        routine.book = { ...book }; target.book = { ...book };
        const append = (list, items) => {
            const seen = new Set(list.map(item => item && item.id));
            for (const item of Array.isArray(items) ? items : []) if (object(item) && !seen.has(item.id)) { list.push(item); seen.add(item.id); }
        };
        for (const [date, items] of Object.entries(object(routine.todoData) ? routine.todoData : {})) {
            if (!Array.isArray(items) || !items.length) continue;
            if (!Array.isArray(target.todoData[date])) target.todoData[date] = [];
            append(target.todoData[date], items);
        }
        append(target.todos, routine.todos);
        routine.todoData = {}; routine.todos = [];
        insertAfter(tables, id, todoId);
        result.changed = true; result.todoPageId = todoId;
        if (currentId === id && page === 'todo') result.currentId = todoId;
        return result;
    }

    return { MAIN_BOOK_NAME, TODO_PAGE_NAME, validBook, bookOf, list, find, pagesOf, label, reorder, insertAfter, newPageId, makeExplicit, addPage, addBook,
        renameBook, renamePage, movePage, setArchived, removeBook, pageToOpen, todoCount, todoTarget, migrateRoutine };
});
