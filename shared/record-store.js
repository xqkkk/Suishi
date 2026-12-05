/*
 * 按记录存储：把一份大文档拆成“根 + 若干条记录”，保存时只写变了的那几条。
 *
 * 以前每次保存都把整份文档（十几 MB）重写一遍。现在一篇日记、一条日历记录信息、一个表格各是数据库里的一行，
 * 改了哪行写哪行；其余零散内容留在“根”里。拆分规则（LAYOUTS）是数据，电脑端、手机界面和安卓原生代码用同一套。
 * 这里全是纯函数，不碰磁盘：电脑端由 desktop-storage.js、手机端由原生插件负责把结果写进 SQLite。
 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleRecordStore = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };
    // 拆分规则变了就加一；读到旧编号的文档时按新规则重新拆一遍。
    const LAYOUT_VERSION = 1;
    // 每条规则是一条路径，'*' 表示“这一层的每个键”。路径末端的值各存一行。
    const LAYOUTS = {
        // 同步文档：每篇日记、每条日历记录信息、每个表格（页面）各一行。
        syncDoc: [['diary', 'entries', '*'], ['calendarMetadata', '*', '*'], ['tables', '*']],
        // 电脑端日历界面数据：{ 表格: { …, calendarMetadata: { 日期: 记录 } } }
        calendarTables: [['*', 'calendarMetadata', '*']],
        // 手机端日历界面数据：{ tables: { 表格: { …, calendarMetadata: { 日期: 记录 } } }, customTags }
        legacyData: [['tables', '*', 'calendarMetadata', '*']]
    };
    const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
    // 用 defineProperty 赋值，'__proto__' 这类键也只当普通数据。
    const put = (target, key, value) => Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
    const pathKey = path => JSON.stringify(path);

    function compile(patterns) {
        const top = { literal: new Map(), any: null, end: false };
        for (const pattern of patterns) {
            if (!Array.isArray(pattern) || !pattern.length || pattern.some(part => typeof part !== 'string')) throw new TypeError(T('记录拆分规则无效'));
            let node = top;
            for (const part of pattern) {
                if (node.end) throw new TypeError(T('记录拆分规则互相包含'));
                let next = part === '*' ? node.any : node.literal.get(part);
                if (!next) { next = { literal: new Map(), any: null, end: false }; if (part === '*') node.any = next; else node.literal.set(part, next); }
                node = next;
            }
            if (node.any || node.literal.size) throw new TypeError(T('记录拆分规则互相包含'));
            node.end = true;
        }
        return top;
    }
    const compiled = new Map();
    function layout(name) {
        if (!own(LAYOUTS, name)) return null;
        if (!compiled.has(name)) compiled.set(name, compile(LAYOUTS[name]));
        return compiled.get(name);
    }
    const trieOf = rules => Array.isArray(rules) ? compile(rules) : rules;

    /**
     * 拆分。返回 { root, records }：records 是 [路径, 值] 的列表，root 是去掉这些值之后剩下的部分
     * （装记录的那层对象留着，是空的）。不改动传入的对象；规则指到的位置不是普通对象时那里不拆，原样留在根里。
     */
    function split(value, rules) {
        const records = [], trie = trieOf(rules);
        const walk = (node, at, path) => {
            if (!plain(node)) return node;
            let copy = null;
            for (const key of Object.keys(node)) {
                const next = at.literal.get(key) || at.any;
                if (!next) continue;
                if (next.end) {
                    if (node[key] === undefined) continue;
                    records.push([path.concat(key), node[key]]);
                    if (!copy) copy = { ...node };
                    delete copy[key];
                } else {
                    const rest = walk(node[key], next, path.concat(key));
                    if (rest !== node[key]) { if (!copy) copy = { ...node }; put(copy, key, rest); }
                }
            }
            return copy || node;
        };
        return { root: walk(value, trie, []), records };
    }

    /**
     * 还原：把记录放回根里各自的位置。会直接改动传入的 root（调用方给的是刚解析出来的新对象）。
     * 上级位置缺失时补一个空对象，保证记录不会被悄悄丢掉；上级位置被别的类型占着说明数据不一致，抛错而不是覆盖。
     */
    function assemble(root, records) {
        for (const [path, value] of records) {
            if (!Array.isArray(path) || !path.length) throw new TypeError(T('记录路径无效'));
            if (!plain(root)) throw new TypeError(T('记录的上级不是对象，无法还原'));
            let cursor = root;
            for (let index = 0; index < path.length - 1; index++) {
                const key = path[index];
                if (!own(cursor, key)) put(cursor, key, {});
                else if (!plain(cursor[key])) throw new TypeError(T('记录的上级不是对象，无法还原'));
                cursor = cursor[key];
            }
            put(cursor, path[path.length - 1], value);
        }
        return root;
    }

    /** 把一份文档变成“可以直接写库”的文本形式：{ rootText, records: Map(路径文本 → 值文本) }。 */
    function snapshot(value, rules) {
        const parts = split(value, rules), records = new Map();
        for (const [path, item] of parts.records) {
            const text = JSON.stringify(item);
            if (text !== undefined) records.set(pathKey(path), text);
        }
        const rootText = JSON.stringify(parts.root);
        if (rootText === undefined) throw new TypeError(T('文档不是有效的 JSON 值'));
        return { rootText, records };
    }

    /**
     * 比较“库里现在的样子”（previous，可以为空）与“要保存的样子”（next），得出要写的行。
     * rootText 为 null 表示根没变。结果里的顺序就是写入顺序：新记录排在后面，与对象里键的先后一致。
     */
    function diff(previous, next) {
        const upserts = [], deletes = [];
        for (const [key, text] of next.records) if (!previous || previous.records.get(key) !== text) upserts.push([key, text]);
        if (previous) for (const key of previous.records.keys()) if (!next.records.has(key)) deletes.push(key);
        const rootText = !previous || previous.rootText !== next.rootText ? next.rootText : null;
        return { rootText, upserts, deletes, changed: rootText !== null || upserts.length > 0 || deletes.length > 0 };
    }

    /** 从文本形式还原出文档对象。 */
    function materialize(state) {
        const records = [];
        for (const [key, text] of state.records) records.push([JSON.parse(key), JSON.parse(text)]);
        return assemble(JSON.parse(state.rootText), records);
    }

    /**
     * 读入手机原生层导出的内容：{ root, records: [[路径, 值], …] }（已经解析成对象）。
     * 返回 { value, state }。state 里的文本一律由这里重新生成，之后的比较都是“同一种写法”之间的比较，
     * 不受原生层（org.json）与界面（JSON.stringify）写法差异的影响。
     */
    function fromDump(dump) {
        if (!plain(dump) || !Array.isArray(dump.records)) throw new TypeError(T('本机文档导出内容无效'));
        const records = new Map();
        for (const item of dump.records) {
            if (!Array.isArray(item) || item.length !== 2 || !Array.isArray(item[0]) || !item[0].length || item[0].some(part => typeof part !== 'string')) throw new TypeError(T('本机文档记录无效'));
            records.set(pathKey(item[0]), JSON.stringify(item[1]));
        }
        const state = { rootText: JSON.stringify(dump.root), records };
        if (state.rootText === undefined) throw new TypeError(T('本机文档导出内容无效'));
        return { value: assemble(dump.root, dump.records), state };
    }

    return { LAYOUT_VERSION, LAYOUTS, layout, compile, split, assemble, snapshot, diff, materialize, fromDump, pathKey };
});
