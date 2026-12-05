/* Calendar context is a separate ledger: editing a cell on an older client
 * cannot replace its provenance, and clearing its text cannot delete a source. */
(function (root, factory) {
    let Diary = root && root.ChronicleDiaryNative;
    if (!Diary && typeof require === 'function') Diary = require('./diary-native');
    const api = factory(Diary);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleCalendarNative = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Diary) {
    'use strict';
    // 界面文字的翻译（见 shared/i18n.js）。没有语言模块的环境（如后台同步线程）按中文原文显示。
    const T = (text, params, context) => {
        let translator = typeof globalThis !== 'undefined' ? globalThis.ChronicleI18n : null;
        if (!translator && typeof require === 'function') { try { translator = require('./i18n.js'); } catch (_) { translator = null; } }
        return translator ? translator.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
    const clock = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
    const clone = value => JSON.parse(JSON.stringify(value));
    const stable = value => Array.isArray(value) ? '[' + value.map(stable).join(',') + ']'
        : object(value) ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}'
        : JSON.stringify(value === undefined ? null : value);
    function safe(value, depth = 0) {
        if (depth > 100) throw new TypeError(T('日历记录信息层级过深，未保存'));
        if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
        if (Array.isArray(value)) return value.map(item => safe(item, depth + 1));
        if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safe(item, depth + 1)]));
        throw new TypeError(T('日历记录信息必须是完整 JSON 数据，未保存'));
    }
    function dateKey(value) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value || ''));
        if (!match) return '';
        const [year, month, day] = match.slice(1).map(Number), date = new Date(Date.UTC(year, month - 1, day));
        return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${year}-${month}-${day}` : '';
    }
    function defaults() {
        return { createdAt: null, occurredAt: null, recordedAt: null, modifiedAt: null, timeZone: 'Asia/Shanghai',
            location: { address: '', latitude: null, longitude: null, accuracy: null, capturedAt: null },
            weather: { condition: '', temperature: '', code: null, capturedAt: null },
            device: { name: '', platform: '', osVersion: '', appVersion: '' } };
    }
    function combine(left, right) {
        const result = clone(left);
        for (const [key, value] of Object.entries(right)) Object.defineProperty(result, key, {
            value: object(value) && object(left[key]) ? combine(left[key], value) : clone(value), enumerable: true, configurable: true, writable: true
        });
        return result;
    }
    function details(value) { return combine(defaults(), object(value) ? safe(value) : {}); }
    function createDetails(options = {}) {
        const now = clock(options.now) || Date.now();
        return details({ createdAt: now, occurredAt: now, recordedAt: now, modifiedAt: now,
            timeZone: options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai', device: options.device || {} });
    }
    // Paths are JSON encoded arrays, so dots and prototype names in imported
    // keys remain ordinary data. Atomic arrays are intentionally never split.
    function flatten(value, path = [], result = {}) {
        if (object(value) && Object.keys(value).length) for (const key of Object.keys(value)) flatten(value[key], path.concat(key), result);
        else if (path.length) Object.defineProperty(result, JSON.stringify(path), { value, enumerable: true, configurable: true, writable: true });
        return result;
    }
    function inflate(flat) {
        const result = {};
        // Parents precede children. A newer explicit parent null is handled
        // by mergeRecord's ancestor clock suppression before this projection.
        for (const key of Object.keys(flat).sort((a, b) => JSON.parse(a).length - JSON.parse(b).length || a.localeCompare(b))) {
            const path = JSON.parse(key); if (!path.length) continue;
            let target = result;
            for (const part of path.slice(0, -1)) {
                if (!own(target, part) || !object(target[part])) Object.defineProperty(target, part, { value: {}, enumerable: true, configurable: true, writable: true });
                target = target[part];
            }
            Object.defineProperty(target, path[path.length - 1], { value: clone(flat[key]), enumerable: true, configurable: true, writable: true });
        }
        return result;
    }
    function sources(values) {
        if (values !== undefined && !Array.isArray(values)) throw new TypeError(T('日历来源记录列表损坏，未覆盖原数据'));
        const union = new Map();
        for (const raw of Array.isArray(values) ? values : []) {
            if (!object(raw)) throw new TypeError(T('日历来源记录损坏，未覆盖原数据'));
            const value = safe(raw), identity = { ...value }; delete identity.importedAt;
            const key = stable(identity), old = union.get(key);
            if (!old || clock(value.importedAt) < clock(old.importedAt)) union.set(key, value);
        }
        return [...union.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, value]) => value);
    }
    function normalizeRecord(value) {
        if (!object(value)) return null;
        if (value.version !== undefined && value.version !== 1) throw new TypeError(T('当前版本无法完整读取日历记录信息，请先更新软件'));
        if (value.details !== undefined && !object(value.details) || value.values !== undefined && !object(value.values)) throw new TypeError(T('日历记录信息损坏，未覆盖原数据'));
        const fields = object(value.values) ? safe(value.values) : flatten(object(value.details) ? safe(value.details) : {}), clocks = {};
        for (const key of Object.keys(fields)) { const path = JSON.parse(key); if (!Array.isArray(path) || !path.length || path.some(part => typeof part !== 'string')) throw new TypeError(T('日历信息字段路径损坏，未覆盖原数据')); }
        for (const key of Object.keys(fields)) clocks[key] = clock(value.clocks?.[key]);
        const result = { version: 1, values: fields, details: project(fields, clocks), clocks, sources: sources(value.sources), updatedAt: clock(value.updatedAt) };
        return result;
    }
    // 后台线程专用缓存（说明见 sync-model.js 的 enablePrivateCaches）：按“表格 + 日期”记住上一次送来的原始记录和规范化结果。
    let privateCaches = false;
    const privateRecords = new Map();
    const privateRoot = typeof globalThis !== 'undefined' ? globalThis : this;
    const frozenRecords = privateRoot.__chronicleFrozenRecords || (privateRoot.__chronicleFrozenRecords = new WeakMap());
    function deepFreeze(value) {
        if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
        Object.freeze(value);
        for (const key of Object.keys(value)) deepFreeze(value[key]);
        return value;
    }
    function samePlain(left, right) {
        if (left === right) return left === left || typeof left !== 'number';
        if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
        const list = Array.isArray(left);
        if (list !== Array.isArray(right)) return false;
        if (list) { if (left.length !== right.length) return false; for (let index = 0; index < left.length; index++) if (!samePlain(left[index], right[index])) return false; return true; }
        const leftPrototype = Object.getPrototypeOf(left), rightPrototype = Object.getPrototypeOf(right);
        if (leftPrototype !== Object.prototype && leftPrototype !== null || rightPrototype !== Object.prototype && rightPrototype !== null) return false;
        const keys = Object.keys(left);
        if (keys.length !== Object.keys(right).length) return false;
        for (const key of keys) if (!own(right, key) || !samePlain(left[key], right[key])) return false;
        return true;
    }
    function normalizeRecordPrivate(tableId, date, record) {
        const key = tableId + '\u0000' + date, previous = privateRecords.get(key);
        if (previous && (previous.raw === record || samePlain(previous.raw, record))) return previous.value;
        const value = normalizeRecord(record);
        if (!value) return value;
        deepFreeze(value); frozenRecords.set(value, null);
        privateRecords.set(key, { raw: record, value });
        return value;
    }
    function enablePrivateCaches() { privateCaches = true; }
    function mergeRecord(left, right) { return mergeNormalizedRecords(normalizeRecord(left), normalizeRecord(right)); }
    /** 合并两条已经规范化的记录（任一侧可为空）。内部批量合并用它，免得每条记录反复规范化。 */
    function mergeNormalizedRecords(a, b) {
        if (!a) return b; if (!b || a === b) return a;
        // 合并是幂等的：两边规范化后完全相同就不必再逐字段比较、重排来源。
        if (a.updatedAt === b.updatedAt && JSON.stringify(a) === JSON.stringify(b)) return a;
        const av = a.values, bv = b.values, flat = {}, clocks = {};
        for (const key of new Set([...Object.keys(av), ...Object.keys(bv)])) {
            const ac = clock(a.clocks[key]), bc = clock(b.clocks[key]);
            const useB = !own(av, key) || own(bv, key) && (bc > ac || bc === ac && bv[key] !== av[key] && stable(bv[key]) > stable(av[key]));
            flat[key] = clone(useB ? bv[key] : av[key]); clocks[key] = useB ? bc : ac;
        }
        return { version: 1, values: flat, details: project(flat, clocks), clocks, sources: sources([...a.sources, ...b.sources]), updatedAt: Math.max(a.updatedAt, b.updatedAt) };
    }
    function project(values, clocks) {
        const flat = clone(values);
        for (const key of Object.keys(flat)) {
            const path = JSON.parse(key);
            for (let length = 1; length < path.length; length++) {
                const parent = JSON.stringify(path.slice(0, length));
                if (own(flat, parent) && clocks[parent] >= clocks[key]) { delete flat[key]; break; }
            }
        }
        return inflate(flat);
    }
    function normalizeLedger(value) {
        const result = {};
        if (value === undefined || value === null) return result;
        if (!object(value)) throw new TypeError(T('日历记录信息账本损坏，未覆盖原数据'));
        for (const [tableId, dates] of Object.entries(value)) {
            if (!tableId || !object(dates)) throw new TypeError(T('日历记录信息日期列表损坏，未覆盖原数据'));
            const normalized = {};
            for (const [date, record] of Object.entries(dates)) {
                const key = dateKey(date), next = privateCaches ? normalizeRecordPrivate(tableId, date, record) : normalizeRecord(record);
                if (!key || !next) throw new TypeError(T('日历记录信息日期或内容损坏，未覆盖原数据'));
                normalized[key] = mergeNormalizedRecords(normalized[key], next);
            }
            if (Object.keys(normalized).length) Object.defineProperty(result, tableId, { value: normalized, enumerable: true, writable: true, configurable: true });
        }
        return result;
    }
    /**
     * options.normalized：两边都是 normalizeLedger / mergeLedgers 的输出且调用方不再使用它们（合并文档时如此），
     * 这时不再重新规范化，只按表复制一层外壳后逐条合并。
     */
    function mergeLedgers(left, right, options) {
        const trusted = Boolean(options && options.normalized);
        const shell = value => { const result = {}; for (const [tableId, dates] of Object.entries(value || {})) Object.defineProperty(result, tableId, { value: { ...dates }, enumerable: true, writable: true, configurable: true }); return result; };
        const a = trusted ? shell(left) : normalizeLedger(left), b = trusted ? (right || {}) : normalizeLedger(right);
        for (const [tableId, dates] of Object.entries(b)) {
            if (!own(a, tableId)) Object.defineProperty(a, tableId, { value: {}, enumerable: true, writable: true, configurable: true });
            for (const [date, record] of Object.entries(dates)) a[tableId][date] = mergeNormalizedRecords(a[tableId][date], record);
        }
        return a;
    }
    function recordFor(doc, tableId, date) {
        const key = dateKey(date);
        if (!key || typeof tableId !== 'string' || !tableId) throw new TypeError(T('日历或日期无效'));
        const ledger = doc?.calendarMetadata;
        return { key, record: normalizeRecord(own(ledger, tableId) && ledger[tableId]?.[key]) || { version: 1, details: {}, clocks: {}, sources: [], updatedAt: 0 } };
    }
    function read(doc, tableId, date) {
        const { record } = recordFor(doc, tableId, date);
        return { ...record, details: details(record.details) };
    }
    function put(doc, tableId, date, record) {
        if (!object(doc.calendarMetadata)) doc.calendarMetadata = {};
        if (!own(doc.calendarMetadata, tableId)) Object.defineProperty(doc.calendarMetadata, tableId, { value: {}, enumerable: true, writable: true, configurable: true });
        doc.calendarMetadata[tableId][date] = record;
    }
    function save(doc, tableId, date, patch, time) {
        if (!object(patch)) throw new TypeError(T('日历记录信息格式无效'));
        const { key, record } = recordFor(doc, tableId, date), current = details(record.details), incoming = flatten(safe(patch)), baseline = flatten(current);
        const changes = {};
        for (const name of Object.keys(incoming)) if (!own(baseline, name) || stable(incoming[name]) !== stable(baseline[name])) changes[name] = incoming[name];
        if (!Object.keys(changes).length) return { changed: false, metadata: read(doc, tableId, date) };
        if (!own(patch, 'modifiedAt')) changes['["modifiedAt"]'] = time;
        const next = mergeRecord(record, { details: inflate(changes), clocks: Object.fromEntries(Object.keys(changes).map(name => [name, time])), sources: [], updatedAt: time });
        put(doc, tableId, key, next);
        return { changed: true, metadata: read(doc, tableId, date) };
    }
    function addSource(doc, tableId, date, source, options = {}, time) {
        if (!object(source)) throw new TypeError(T('日历来源记录格式无效'));
        const { key, record } = recordFor(doc, tableId, date), next = { ...record, sources: sources([...record.sources, { ...safe(source), importedAt: own(source, 'importedAt') ? source.importedAt : time }]) };
        if (options.fillMissingDetails && object(source.details)) {
            const registered = Object.keys(record.values || flatten(record.details)).map(name => JSON.parse(name));
            const values = flatten(safe(source.details)), missing = {};
            for (const [name, value] of Object.entries(values)) {
                if (value === null || value === '' || object(value) && !Object.keys(value).length) continue;
                const path = JSON.parse(name);
                // A registered empty value is an intentional clear, not missing
                // data. Parent clears also cover still-unregistered children;
                // conversely, a source parent must not replace known children.
                const touched = registered.some(existing => {
                    const common = Math.min(existing.length, path.length);
                    return existing.slice(0, common).every((part, index) => part === path[index]);
                });
                if (!touched) missing[name] = value;
            }
            // These values are derived from older immutable sources, not new
            // user edits. Clock zero ensures an offline device's real edit or
            // explicit clear always wins when it eventually syncs with import.
            const combined = mergeRecord(next, { details: inflate(missing), clocks: Object.fromEntries(Object.keys(missing).map(name => [name, 0])), sources: [], updatedAt: record.updatedAt });
            next.details = combined.details; next.values = combined.values; next.clocks = combined.clocks;
        }
        if (stable(record) === stable(next)) return { changed: false, metadata: read(doc, tableId, date) };
        next.updatedAt = time; put(doc, tableId, key, next);
        return { changed: true, metadata: read(doc, tableId, date) };
    }
    function detailsFromDiary(entry) {
        const native = Diary?.detailsForEntry(entry) || entry?.details || {};
        const result = { createdAt: native.recordedAt ?? null };
        for (const key of ['occurredAt', 'recordedAt', 'modifiedAt', 'timeZone', 'location', 'weather', 'device']) if (own(native, key)) result[key] = clone(native[key]);
        return details(result);
    }
    function maxClock(doc, tableId, date) {
        const { record } = recordFor(doc, tableId, date);
        return Math.max(record.updatedAt, ...Object.values(record.clocks).map(clock));
    }
    return { defaults, createDetails, detailsFromDiary, normalizeRecord, mergeRecord, normalizeLedger, mergeLedgers, read, save, addSource, maxClock, dateKey, enablePrivateCaches };
});
