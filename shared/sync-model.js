/**
 * 同步文档模型与合并算法（桌面端 / 手机端共用）
 *
 * 设计要点：
 * 1. 每个可编辑的最小单位（日期格子、待办、标签、表格名、归档状态）各自带 updatedAt，
 *    合并时逐条取最新，而不是整份文件二选一，这样三端并发编辑不会互相覆盖。
 * 2. 删除记为墓碑（deleted: true）而不是直接移除。否则 A 删掉的条目
 *    会被还留着它的 B 重新"复活"。墓碑超过保留期后才真正清掉。
 * 3. "缺少某个键"表示"我不知道这条"，不表示"已删除"——所以合并是并集。
 * 4. 时间戳用 Lamport 时钟兜底：本地新时间戳 = max(本机时间, 见过的最大时间戳 + 1)，
 *    避免某台设备系统时间偏慢导致它的修改永远赢不过别人。
 */
(function (root, factory) {
    let nativeDiary = root && root.ChronicleDiaryNative;
    if (!nativeDiary && typeof require === 'function') {
        try { nativeDiary = require('./diary-native'); } catch (_) { nativeDiary = null; }
    }
    let calendarJournal = root && root.ChronicleCalendarJournal;
    if (!calendarJournal && typeof require === 'function') {
        try { calendarJournal = require('./calendar-journal'); } catch (_) { calendarJournal = null; }
    }
    let calendarNative = root && root.ChronicleCalendarNative;
    if (!calendarNative && typeof require === 'function') {
        try { calendarNative = require('./calendar-native'); } catch (_) { calendarNative = null; }
    }
    let syncPlan = root && root.ChronicleSyncPlan;
    if (!syncPlan && typeof require === 'function') {
        try { syncPlan = require('./sync-plan'); } catch (_) { syncPlan = null; }
    }
    const api = factory(nativeDiary, calendarJournal, calendarNative, syncPlan);
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.CalendarSyncModel = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (NativeDiary, CalendarJournal, CalendarNative, SyncPlan) {
    'use strict';
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };

    const DOC_VERSION = 2;
    // 墓碑保留 60 天：足够让长期不开的设备同步到删除操作
    const TOMBSTONE_TTL_MS = 60 * 24 * 60 * 60 * 1000;

    // ---------------------------------------------------------------
    // Lamport 时钟
    // ---------------------------------------------------------------
    let lastSeenTimestamp = 0;
    // Bound retained snapshots by both bytes and entry count. A value signature
    // detects nested in-place edits; identity/updatedAt alone are insufficient.
    const diaryReadCache = new Map(), DIARY_READ_CACHE_BYTES = 96 * 1024 * 1024, DIARY_READ_CACHE_ENTRIES = 4096;
    let diaryReadCacheBytes = 0;
    let diaryCacheHits = 0, diaryCacheMisses = 0;
    // Badge projections retain no cloned body or attachments. Keep their much
    // smaller signatures separate from the bounded full-entry normalization
    // cache, so a calendar redraw cannot churn that cache on a large archive.
    const diaryBadgeCache = new WeakMap(), diaryBadgeLru = new Map(), DIARY_BADGE_CACHE_BYTES = 48 * 1024 * 1024, DIARY_BADGE_CACHE_ENTRIES = 4096;
    let diaryBadgeCacheBytes = 0, diaryBadgeSequence = 0;

    function observeTimestamp(value) {
        const time = Number(value) || 0;
        if (time > lastSeenTimestamp) lastSeenTimestamp = time;
        return time;
    }

    /** 生成一个必定大于已知所有时间戳的新时间戳 */
    function nextTimestamp() {
        const now = Date.now();
        lastSeenTimestamp = now > lastSeenTimestamp ? now : lastSeenTimestamp + 1;
        return lastSeenTimestamp;
    }

    function resetClock() {
        lastSeenTimestamp = 0;
    }

    // ---------------------------------------------------------------
    // 基础工具
    // ---------------------------------------------------------------
    function isPlainObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function toText(value) {
        return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
    }

    function normalizeTagName(value) {
        return toText(value).trim().replace(/\s+/g, ' ').slice(0, 20);
    }

    function normalizeTagArray(tags) {
        if (!Array.isArray(tags)) return [];
        const seen = Object.create(null);
        const result = [];
        tags.forEach(function (tag) {
            const name = normalizeTagName(tag);
            if (!name) return;
            const key = name.toLowerCase();
            if (seen[key]) return;
            seen[key] = true;
            result.push(name);
        });
        return result;
    }

    function normalizeDiaryTagMerges(value) {
        const result = {};
        if (!isPlainObject(value)) return result;
        for (const [from, item] of Object.entries(value)) {
            const name = normalizeTagName(from), target = normalizeTagName(item && item.target);
            if (!name || !target || name === target || !isPlainObject(item)) continue;
            Object.defineProperty(result, name, { value: { target, updatedAt: observeTimestamp(item.updatedAt) }, enumerable: true, writable: true, configurable: true });
        }
        return result;
    }
    function canonicalDiaryTag(doc, name) {
        const diary = doc && doc.diary || doc || {}, merges = diary.tagMerges || {};
        let current = normalizeTagName(name); const seen = new Set();
        while (current && Object.prototype.hasOwnProperty.call(merges, current)) {
            if (seen.has(current)) return [...seen].sort()[0];
            seen.add(current); const next = normalizeTagName(merges[current]?.target);
            if (!next || next === current) break; current = next;
        }
        return current;
    }
    function canonicalDiaryTags(doc, values, filterDeleted = false) {
        const diary = doc && doc.diary || doc || {};
        return normalizeTagArray(normalizeTagArray(values).map(name => canonicalDiaryTag(diary, name)))
            .filter(name => !filterDeleted || !Object.prototype.hasOwnProperty.call(diary.tags || {}, name) || !diary.tags[name].deleted);
    }
    function projectDiaryTags(diary, entry) {
        if (!entry || entry.deleted || !diary.tagMerges) return entry;
        const tags = canonicalDiaryTags(diary, entry.tags, true);
        if (stableStringify(tags) === stableStringify(entry.tags || [])) return entry;
        return NativeDiary?.retagEntry ? NativeDiary.retagEntry(entry, tags) : { ...entry, tags };
    }
    function mergeDiaryTags(doc, fromNames, targetName) {
        const diary = ensureDiary(doc), target = canonicalDiaryTag(diary, targetName);
        if (!target) return { changed: false, affectedEntries: 0 };
        const names = normalizeTagArray(fromNames).filter(name => name !== target);
        if (!names.length) return { changed: false, affectedEntries: 0 };
        const changedNames = names.filter(name => canonicalDiaryTag(diary, name) !== target);
        if (!changedNames.length) return { changed: false, affectedEntries: 0 };
        const affectedEntries = Object.values(diary.entries).filter(entry => entry && !entry.deleted && (entry.tags || []).some(name => changedNames.includes(name))).length;
        normalizeDiaryTagMerges(diary.tagMerges); const time = nextTimestamp();
        if (!diary.tagMerges) diary.tagMerges = {};
        for (const name of changedNames) {
            Object.defineProperty(diary.tagMerges, name, { value: { target, updatedAt: time }, enumerable: true, writable: true, configurable: true });
            Object.defineProperty(diary.tags, name, { value: { deleted: true, updatedAt: time }, enumerable: true, writable: true, configurable: true });
        }
        const current = Object.prototype.hasOwnProperty.call(diary.tags, target) && diary.tags[target];
        Object.defineProperty(diary.tags, target, { value: { order: current && !current.deleted ? current.order : Object.keys(diary.tags).length, updatedAt: time }, enumerable: true, writable: true, configurable: true });
        // Entries deliberately retain their original clocks and wire bodies.
        // The persistent alias map is applied when reading and editing them.
        return { changed: true, affectedEntries, sources: changedNames, target };
    }

    /**
     * 合并两条同 key 的记录：取 updatedAt 大的那条。
     * 时间戳完全相同时按内容字典序取较大者，保证所有设备算出同一个结果
     * （否则不同设备可能收敛到不同状态）。
     */
    function pickNewer(left, right) {
        if (!left) return right;
        if (!right) return left;

        const leftTime = Number(left.updatedAt) || 0;
        const rightTime = Number(right.updatedAt) || 0;
        if (leftTime !== rightTime) return leftTime > rightTime ? left : right;

        const leftKey = stableStringify(left);
        const rightKey = stableStringify(right);
        return leftKey >= rightKey ? left : right;
    }

    /**
     * 这棵数据是不是“本来就排好了”：每层对象的键名已经按序，且只含普通 JSON 值（没有 undefined、函数、日期等特殊对象）。
     * 是的话，键名排序后的序列化结果与 JSON.stringify 的结果逐字相同，可以直接用后者——它由引擎原生实现，快得多。
     * 先看本层键名、再看下一层：不满足时尽早返回。
     */
    function canonicalOrder(value, depth, finiteOnly) {
        if (value === null) return true;
        const type = typeof value;
        if (type === 'string' || type === 'boolean') return true;
        if (type === 'number') return !finiteOnly || Number.isFinite(value);
        if (type !== 'object' || depth > 200) return false;
        if (Array.isArray(value)) {
            for (let index = 0; index < value.length; index++) if (!canonicalOrder(value[index], depth + 1, finiteOnly)) return false;
            return true;
        }
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) return false;
        const keys = Object.keys(value);
        for (let index = 1; index < keys.length; index++) if (!(keys[index - 1] < keys[index])) return false;
        for (let index = 0; index < keys.length; index++) if (!canonicalOrder(value[keys[index]], depth + 1, finiteOnly)) return false;
        return true;
    }

    /** 把各层对象的键名排好序（数组顺序不变），得到内容相同、可走上面快路径的新对象。 */
    function sortKeysDeep(value) {
        if (Array.isArray(value)) return value.map(sortKeysDeep);
        if (value === null || typeof value !== 'object') return value;
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) return value;
        const keys = Object.keys(value).sort(), result = {};
        for (let index = 0; index < keys.length; index++) Object.defineProperty(result, keys[index], { value: sortKeysDeep(value[keys[index]]), enumerable: true, writable: true, configurable: true });
        return result;
    }

    // ---------------------------------------------------------------
    // 后台线程专用缓存（enablePrivateCaches）
    //
    // 同步整理在后台线程里跑：每次请求里的文档都是线程自己独有的副本，交出去的结果也会被复制一份，
    // 线程外没有任何代码拿得到这些对象。在这个前提下可以记住“上一次见过的每条记录”：
    // 这次送来的记录内容没变，就直接复用上次规范化好的结果，连同它的序列化文本。
    // 复用的结果一律深度冻结：万一哪里想就地修改，会立刻抛错，而不是悄悄把缓存改坏。
    // 主线程直接调用（没有后台线程的环境、测试）不启用，行为与以前完全一样。
    // ---------------------------------------------------------------
    let privateCaches = false;
    const privateRoot = typeof globalThis !== 'undefined' ? globalThis : this;
    // 冻结的记录根对象 → 它的规范序列化文本（null 表示还没算过）。与 calendar-native.js 共用同一张表。
    const frozenRecords = privateRoot.__chronicleFrozenRecords || (privateRoot.__chronicleFrozenRecords = new WeakMap());
    function deepFreeze(value) {
        if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
        Object.freeze(value);
        const keys = Object.keys(value);
        for (let index = 0; index < keys.length; index++) deepFreeze(value[keys[index]]);
        return value;
    }
    function freezeRecord(value) { deepFreeze(value); frozenRecords.set(value, null); return value; }
    /** 两份原始输入是否逐项相同（键顺序无关）。只认普通对象、数组和原始值，碰到别的类型一律算不同。 */
    function samePlainJson(left, right) {
        if (left === right) return left === left || typeof left !== 'number';
        if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
        const list = Array.isArray(left);
        if (list !== Array.isArray(right)) return false;
        if (list) {
            if (left.length !== right.length) return false;
            for (let index = 0; index < left.length; index++) if (!samePlainJson(left[index], right[index])) return false;
            return true;
        }
        const leftPrototype = Object.getPrototypeOf(left), rightPrototype = Object.getPrototypeOf(right);
        if (leftPrototype !== Object.prototype && leftPrototype !== null || rightPrototype !== Object.prototype && rightPrototype !== null) return false;
        const keys = Object.keys(left);
        if (keys.length !== Object.keys(right).length) return false;
        for (let index = 0; index < keys.length; index++) {
            const key = keys[index];
            if (!Object.prototype.hasOwnProperty.call(right, key) || !samePlainJson(left[key], right[key])) return false;
        }
        return true;
    }
    function enablePrivateCaches() {
        privateCaches = true;
        if (CalendarNative && typeof CalendarNative.enablePrivateCaches === 'function') CalendarNative.enablePrivateCaches();
    }

    /** 键名排序后再序列化，保证同一份数据在不同设备上得到相同字符串 */
    function stableStringify(value) {
        if (privateCaches && value !== null && typeof value === 'object') {
            const cached = frozenRecords.get(value);
            if (typeof cached === 'string') return cached;
            // 冻结的记录：算一次记下来，之后凡是同一个对象都直接取。
            if (cached === null) { const text = stableStringifyUncached(value, true); frozenRecords.set(value, text); return text; }
            // 没冻结的是装记录的外层（每次整理都新建）：逐个键往下走，让里面的记录各自用上面记下的文本，
            // 而不是把十几 MB 整棵重新序列化一遍。
            // （冻结记录内部的子对象同样不会再变，可以整棵处理。）
            return stableStringifyUncached(value, Object.isFrozen(value));
        }
        return stableStringifyUncached(value, true);
    }
    function stableStringifyUncached(value, whole) {
        if (whole && value !== null && typeof value === 'object' && canonicalOrder(value, 0, false)) return JSON.stringify(value);
        if (Array.isArray(value)) {
            return '[' + value.map(stableStringify).join(',') + ']';
        }
        if (isPlainObject(value)) {
            const keys = Object.keys(value).sort();
            return '{' + keys.map(function (key) {
                return JSON.stringify(key) + ':' + stableStringify(value[key]);
            }).join(',') + '}';
        }
        return JSON.stringify(value === undefined ? null : value);
    }

    // ---------------------------------------------------------------
    // 各类条目的规范化
    // ---------------------------------------------------------------
    function normalizeDayEntry(entry) {
        if (!isPlainObject(entry)) return null;
        const updatedAt = observeTimestamp(entry.updatedAt);
        if (entry.deleted) {
            return { deleted: true, updatedAt: updatedAt };
        }
        return {
            color: toText(entry.color),
            text: toText(entry.text),
            tags: normalizeTagArray(entry.tags),
            updatedAt: updatedAt
        };
    }

    // 待办图片：只保存附件描述（标识、大小、预览尺寸），原图走附件同步。最多 9 张，顺序即显示顺序。
    const TODO_IMAGE_LIMIT = 9;
    function pickImageFile(value, keys) {
        if (!isPlainObject(value)) return undefined;
        const out = {};
        for (const key of keys) if (typeof value[key] === 'string' || (typeof value[key] === 'number' && Number.isFinite(value[key]))) out[key] = value[key];
        return out;
    }
    function normalizeTodoImages(entry) {
        if (!entry || !Array.isArray(entry.images)) return {};
        const images = [], seen = new Set();
        for (const value of entry.images) {
            if (!isPlainObject(value) || typeof value.id !== 'string' || !/^img_[A-Za-z0-9_-]{1,180}$/.test(value.id) || seen.has(value.id)) continue;
            seen.add(value.id);
            const image = { id: value.id, kind: 'image' };
            for (const key of ['mime', 'name', 'sha256']) if (typeof value[key] === 'string') image[key] = value[key].slice(0, 300);
            for (const key of ['size', 'width', 'height', 'createdAt']) if (Number.isFinite(value[key]) && value[key] >= 0) image[key] = value[key];
            const original = pickImageFile(value.original, ['path', 'sha256', 'bytes', 'mime']); if (original) image.original = original;
            const preview = pickImageFile(value.preview, ['id', 'path', 'mime', 'sha256', 'bytes', 'width', 'height']); if (preview) image.preview = preview;
            images.push(image);
            if (images.length >= TODO_IMAGE_LIMIT) break;
        }
        return images.length ? { images: images } : {};
    }
    /** 所有待办（含按日期的）引用到的图片描述，用于补传和提前下载缩略图。 */
    function collectTodoImages(doc) {
        const out = [], seen = new Set();
        for (const table of Object.values((doc && doc.tables) || {})) {
            if (!isPlainObject(table)) continue;
            for (const map of [table.todos || {}, ...Object.values(table.dayTodos || {})]) {
                for (const item of Object.values(map || {})) {
                    if (!isPlainObject(item) || item.deleted) continue;
                    for (const image of normalizeTodoImages(item).images || []) if (!seen.has(image.id)) { seen.add(image.id); out.push(image); }
                }
            }
        }
        return out;
    }
    function todoNotes(entry, fallback) {
        if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'notes')) return {};
        return { notes: toText(entry.notes), notesUpdatedAt: observeTimestamp(Number(entry.notesUpdatedAt) || fallback || 0) };
    }
    function mergeTodoNotes(left, right) {
        const a=todoNotes(left,left?.updatedAt),b=todoNotes(right,right?.updatedAt);
        if (!Object.hasOwn(a,'notes')) return b;
        if (!Object.hasOwn(b,'notes')) return a;
        return a.notesUpdatedAt!==b.notesUpdatedAt ? (a.notesUpdatedAt>b.notesUpdatedAt?a:b) : (a.notes>=b.notes?a:b);
    }
    function mergeTodoMap(target, source) {
        for (const [id,incoming] of Object.entries(source)) {
            const previous=target[id];let winner;
            if (!previous) winner=incoming;
            else if (previous.updatedAt!==incoming.updatedAt) winner=previous.updatedAt>incoming.updatedAt?previous:incoming;
            else { const primary=value=>{const {notes,notesUpdatedAt,...rest}=value;return stableStringify(rest);};winner=primary(previous)>=primary(incoming)?previous:incoming; }
            target[id]=winner.deleted?winner:{...winner,...mergeTodoNotes(previous,incoming)};
        }
    }

    function normalizeTodoEntry(entry, id) {
        if (!isPlainObject(entry)) return null;
        const updatedAt = observeTimestamp(entry.updatedAt);
        if (entry.deleted) {
            return { deleted: true, updatedAt: updatedAt };
        }
        const text = toText(entry.text).trim();
        if (!text) return null;
        return {
            text: text,
            ...todoNotes(entry, updatedAt),
            ...normalizeTodoImages(entry),
            done: Boolean(entry.done),
            urgent: Boolean(entry.urgent),
            important: Boolean(entry.important),
            createdAt: resolveCreatedAt(entry.createdAt, id),
            order: Number(entry.order) || 0,
            updatedAt: updatedAt
        };
    }

    /**
     * 待办的创建时间。旧数据没有这个字段，但 id 里其实带着创建时刻
     * （todo_<base36 毫秒>_<随机>），所以能还原出来，不至于全部挤在同一时间。
     */
    function resolveCreatedAt(value, id) {
        const explicit = Number(value) || 0;
        if (explicit > 0) return explicit;
        return createdAtFromId(id);
    }

    function createdAtFromId(id) {
        const match = /^todo_([0-9a-z]+)_/.exec(String(id || ''));
        if (!match) return 0;
        const parsed = parseInt(match[1], 36);
        // 粗略校验：2001 年之后、2100 年之前才认
        return parsed > 1e12 && parsed < 4e12 ? parsed : 0;
    }

    function normalizeTagEntry(entry) {
        if (!isPlainObject(entry)) return null;
        const updatedAt = observeTimestamp(entry.updatedAt);
        if (entry.deleted) {
            return { deleted: true, updatedAt: updatedAt };
        }
        return { order: Number(entry.order) || 0, updatedAt: updatedAt };
    }

    function normalizeTodoMap(source) {
        const result = {};
        if (!isPlainObject(source)) return result;
        Object.keys(source).forEach(function (id) {
            const entry = normalizeTodoEntry(source[id], id);
            if (entry) result[id] = entry;
        });
        return result;
    }

    function normalizeTableArchive(entry) {
        // 缺字段表示旧客户端不认识归档功能，不能当成一次“恢复”。
        if (!isPlainObject(entry) || typeof entry.archived !== 'boolean') return null;
        return { archived: entry.archived, updatedAt: observeTimestamp(entry.updatedAt) };
    }

    // 页面所属的表格（2.39.0 起）：{ id, name, updatedAt }，与重命名、归档各自独立取较新者。
    // 缺字段表示旧客户端不认识这个功能，不能当成“移出表格”。
    function tableBookValue(entry) {
        if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 160 ||
            entry.id === '__proto__' || entry.id === 'constructor' || entry.id === 'prototype') return null;
        return { id: entry.id, name: toText(entry.name).trim().replace(/\s+/g, ' ').slice(0, 40) || '未命名表格' };
    }
    function normalizeTableBook(entry) {
        const value = tableBookValue(entry);
        if (!value) return null;
        value.updatedAt = observeTimestamp(entry.updatedAt);
        return value;
    }

    function normalizeTable(table) {
        if (!isPlainObject(table)) return null;

        const result = {
            name: toText(table.name) || '未命名表格',
            order: Number(table.order) || 0,
            updatedAt: observeTimestamp(table.updatedAt),
            days: {},
            dayTodos: {},
            todos: {}
        };

        if (table.deleted) {
            return { deleted: true, updatedAt: result.updatedAt };
        }

        const archive = normalizeTableArchive(table.archive);
        if (archive) result.archive = archive;
        const book = normalizeTableBook(table.book);
        if (book) result.book = book;

        if (isPlainObject(table.days)) {
            Object.keys(table.days).forEach(function (dateKey) {
                const entry = normalizeDayEntry(table.days[dateKey]);
                if (entry) result.days[dateKey] = entry;
            });
        }

        if (isPlainObject(table.dayTodos)) {
            Object.keys(table.dayTodos).forEach(function (dateKey) {
                const items = normalizeTodoMap(table.dayTodos[dateKey]);
                if (Object.keys(items).length > 0) result.dayTodos[dateKey] = items;
            });
        }

        result.todos = normalizeTodoMap(table.todos);
        return result;
    }

    function createEmptyDoc() {
        return {
            version: DOC_VERSION,
            tables: {},
            tags: {},
            // 日记：条目、类别、标签库。图片本身不放这里，只存图片 id，
            // 真正的文件按内容哈希单独同步（见 media-store.js）。
            diary: { entries: {}, categories: {}, tags: {} },
            // 各设备的上传用量，用于判断是否接近坚果云的月度流量上限。
            // 每台设备只写自己那条，所以不会冲突。
            usage: {},
            // 流量清零日锚点。跟着同步走，各端才会算出同一个计费周期。
            usageAnchor: null
        };
    }

    /**
     * 上传用量：按天累计字节数，每台设备一条记录。
     * 只在本机统计是不准的——两台电脑加一台手机各传各的，本地看着还剩很多，
     * 实际额度可能早就见底了。所以放进同步文档，合并后跨设备求和。
     */
    function normalizeUsage(source) {
        const result = {};
        if (!isPlainObject(source)) return result;

        Object.keys(source).forEach(function (deviceId) {
            const record = source[deviceId];
            if (!isPlainObject(record)) return;
            const days = {};
            if (isPlainObject(record.days)) {
                Object.keys(record.days).forEach(function (day) {
                    const bytes = Number(record.days[day]) || 0;
                    if (bytes > 0) days[day] = bytes;
                });
            }
            result[deviceId] = {
                days: days,
                updatedAt: observeTimestamp(record.updatedAt)
            };
        });
        return result;
    }

    function dayKey(time) {
        const date = new Date(time || Date.now());
        return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    }

    /** 记一笔上传量；顺手清掉超过保留期的旧记录 */
    function recordUpload(doc, deviceId, bytes, now) {
        if (!doc.usage) doc.usage = {};
        const amount = Number(bytes) || 0;
        if (amount <= 0) return doc;

        const time = now || Date.now();
        const record = doc.usage[deviceId] && isPlainObject(doc.usage[deviceId].days)
            ? doc.usage[deviceId]
            : { days: {}, updatedAt: 0 };

        const key = dayKey(time);
        record.days[key] = (Number(record.days[key]) || 0) + amount;

        // 保留 45 天，比一个计费周期多留些余量，便于跨周期时对账
        const deadline = time - 45 * 24 * 60 * 60 * 1000;
        Object.keys(record.days).forEach(function (day) {
            const stamp = parseDateKey(day);
            if (stamp !== null && stamp < deadline) delete record.days[day];
        });

        record.updatedAt = nextTimestamp();
        doc.usage[deviceId] = record;
        return doc;
    }

    // 图片专项预算与坚果云流量同一周期：每月 3 日 0:00（北京时间）清零，
    // 由 shared/sync-plan.js 统一写死（依用户决定 2026-11-09）。
    // 旧版本可在设置里拨的 30 天锚点 usageAnchor 仍随文档保存与合并，
    // 只在缺少 sync-plan.js 的环境里兜底使用。
    const DEFAULT_USAGE_ANCHOR = '2026-8-4';
    const USAGE_CYCLE_DAYS = 30;
    const DAY_MS = 24 * 60 * 60 * 1000;

    function getUsageAnchor(doc) {
        const raw = doc && doc.usageAnchor && toText(doc.usageAnchor.date);
        return parseDateKey(raw) === null ? DEFAULT_USAGE_ANCHOR : raw;
    }

    function setUsageAnchor(doc, dateKey) {
        if (parseDateKey(dateKey) === null) return false;
        doc.usageAnchor = { date: toText(dateKey), updatedAt: nextTimestamp() };
        return true;
    }

    /** 当前计费周期的起止时间，与坚果云账号流量同一周期。 */
    function currentUsageCycle(doc, now) {
        const time = now || Date.now();
        if (SyncPlan) {
            const value = SyncPlan.cycle(time);
            return { start: value.start, end: value.end, anchor: value.start, cycleDays: Math.round((value.end - value.start) / DAY_MS) };
        }
        // 兜底：从锚点起每 30 天一轮；锚点在未来时 Math.floor 得到负数轮次，同样能算对。
        const anchor = parseDateKey(getUsageAnchor(doc));
        const cycleMs = USAGE_CYCLE_DAYS * DAY_MS;
        const index = Math.floor((time - anchor) / cycleMs);

        const start = anchor + index * cycleMs;
        return { start: start, end: start + cycleMs, anchor: anchor, cycleDays: USAGE_CYCLE_DAYS };
    }

    /** 统计当前计费周期内所有设备的上传总量（字节） */
    function uploadUsage(doc, now) {
        const usage = normalizeUsage(doc && doc.usage);
        const cycle = currentUsageCycle(doc, now);

        let total = 0;
        Object.keys(usage).forEach(function (deviceId) {
            const days = usage[deviceId].days;
            Object.keys(days).forEach(function (day) {
                const stamp = parseDateKey(day);
                // 日期解析不出来的按当前周期算，宁可多算也不要漏算
                if (stamp === null || (stamp >= cycle.start && stamp < cycle.end)) {
                    total += days[day];
                }
            });
        });
        return total;
    }

    /** 距离下次清零还有几天：与坚果云网页一致按整天数向下取整；兜底周期仍不足一天按一天算 */
    function daysUntilUsageReset(doc, now) {
        if (SyncPlan) return SyncPlan.cycle(now || Date.now()).daysLeft;
        const cycle = currentUsageCycle(doc, now);
        return Math.max(0, Math.ceil((cycle.end - (now || Date.now())) / DAY_MS));
    }

    /** 清空用量统计 */
    function resetUsage(doc) {
        doc.usage = {};
        return doc;
    }

    function normalizeDiaryEntryUncached(entry, id) {
        if (!isPlainObject(entry)) return null;
        const updatedAt = observeTimestamp(entry.updatedAt);
        if (entry.deleted) {
            return { deleted: true, updatedAt: updatedAt };
        }

        const title = toText(entry.title).trim().slice(0, 120);
        const content = toText(entry.content);
        const images = Array.isArray(entry.images)
            ? entry.images.map(toText).filter(Boolean)
            : [];

        // 三者全空就没有保留价值
        const visibleContent = NativeDiary ? NativeDiary.visibleBody(content) : content;
        const nativeDetails = NativeDiary ? NativeDiary.detailsForEntry(entry) : {};
        const sourceContent = NativeDiary && NativeDiary.unpackContent(content).source;
        if (!title && !visibleContent.trim() && images.length === 0 &&
            !(entry.attachments && entry.attachments.length) && !nativeDetails.draft && !nativeDetails.template && !sourceContent &&
            nativeDetails.recordKind !== 'event' && nativeDetails.recordKind !== 'event-type' && !nativeDetails.calendarLink) return null;

        const result = {
            date: toText(entry.date),
            title: title,
            content: content,
            category: toText(entry.category),
            tags: normalizeTagArray(entry.tags),
            images: images,
            mood: toText(entry.mood).slice(0, 8),
            createdAt: resolveCreatedAt(entry.createdAt, id) || updatedAt,
            updatedAt: updatedAt
        };
        if (!NativeDiary) return result;
        for (const key of ['details', 'detailsClocks', 'attachments']) if (Object.prototype.hasOwnProperty.call(entry, key)) result[key] = entry[key];
        const normalized = NativeDiary.normalizeEntry(result);
        Object.values(normalized.detailsClocks || {}).forEach(observeTimestamp);
        return normalized;
    }

    /**
     * 日记条目的缓存签名：id 加上正文以外的全部字段，键名排序后序列化，所以与对象的键顺序无关
     * （存盘的文档键名有序，规范化输出按构造顺序，两种形态应命中同一条缓存）。
     * 含 undefined、函数、非有限数字、非普通对象等无法可靠比较的值时返回 null，表示不缓存。
     */
    const signatureKeys = new Map();
    function diaryEntrySignature(id, entry, skipContent) {
        // 条目本来就排好序、只含普通值（规范化输出、从存盘或云端读回的都是这样）时，下面逐层拼出来的签名
        // 与 JSON.stringify 的结果逐字相同，直接用它；正文不进签名，先浅拷贝一份去掉正文。
        if (canonicalOrder(entry, 0, true)) {
            let source = entry;
            if (skipContent) { source = {}; const keys = Object.keys(entry); for (let index = 0; index < keys.length; index++) if (keys[index] !== 'content') Object.defineProperty(source, keys[index], { value: entry[keys[index]], enumerable: true, writable: true, configurable: true }); }
            return JSON.stringify(String(id)) + JSON.stringify(source);
        }
        let cacheable = true;
        const keyText = function (key) {
            let text = signatureKeys.get(key);
            if (text === undefined) { text = JSON.stringify(key) + ':'; if (signatureKeys.size < 4096) signatureKeys.set(key, text); }
            return text;
        };
        const visit = function (value, top) {
            if (value === null) return 'null';
            const type = typeof value;
            if (type === 'string') return JSON.stringify(value);
            if (type === 'boolean') return value ? 'true' : 'false';
            if (type === 'number') { if (!Number.isFinite(value)) cacheable = false; return String(value); }
            if (type !== 'object') { cacheable = false; return 'null'; }
            if (Array.isArray(value)) {
                let out = '[';
                for (let index = 0; index < value.length; index++) out += (index ? ',' : '') + visit(value[index], false);
                return out + ']';
            }
            const prototype = Object.getPrototypeOf(value);
            if (prototype !== Object.prototype && prototype !== null) { cacheable = false; return 'null'; }
            const keys = Object.keys(value).sort();
            let out = '{', first = true;
            for (let index = 0; index < keys.length && cacheable; index++) {
                const key = keys[index];
                if (top && skipContent && key === 'content') continue;
                out += (first ? '' : ',') + keyText(key) + visit(value[key], false); first = false;
            }
            return out + '}';
        };
        let body;
        try { body = visit(entry, true); } catch (_) { return null; }
        return cacheable ? JSON.stringify(String(id)) + body : null;
    }

    function readDiaryEntry(entry, id) {
        if (!isPlainObject(entry)) return null;
        const content = typeof entry.content === 'string' ? entry.content : null;
        const signature = diaryEntrySignature(id, entry, content !== null), cacheable = signature !== null;
        if (!cacheable) return normalizeDiaryEntryUncached(entry, id);
        // 缓存按内容识别（签名含 id 与正文以外的全部字段，再比对正文），不按对象身份：
        // 同步时文档会从后台线程、云端、合并结果里以全新的对象回来，内容没变的日记不必重新规范化。
        const previous = diaryReadCache.get(signature);
        if (previous && previous.content === content) {
            diaryCacheHits++;
            diaryReadCache.delete(signature); diaryReadCache.set(signature, previous);
            // Clock observation is a contract of normalization, including after
            // resetClock(), so a cache hit must replay these numeric clocks.
            observeTimestamp(entry.updatedAt);
            observeTimestamp(previous.clock);
            return previous.value;
        }
        diaryCacheMisses++;
        if (previous) { diaryReadCacheBytes -= previous.bytes; diaryReadCache.delete(signature); }
        // 存进缓存的结果把各层键名排好序：之后从缓存取出的条目都能走签名和序列化的快路径。内容不变，只是键的先后。
        const value = sortKeysDeep(normalizeDiaryEntryUncached(entry, id));
        const bytes = 2 * (signature.length + (content ? content.length : 0) + JSON.stringify(value).length) + 256;
        if (bytes <= DIARY_READ_CACHE_BYTES) {
            while (diaryReadCache.size && (diaryReadCacheBytes + bytes > DIARY_READ_CACHE_BYTES || diaryReadCache.size >= DIARY_READ_CACHE_ENTRIES)) {
                const oldest = diaryReadCache.keys().next().value; diaryReadCacheBytes -= diaryReadCache.get(oldest).bytes; diaryReadCache.delete(oldest);
            }
            // 只记这条日记里最大的字段时钟：命中时观察它一次，与逐个观察等价。
            let clock = 0;
            for (const item of Object.values(value && value.detailsClocks || {})) { const time = Number(item) || 0; if (time > clock) clock = time; }
            diaryReadCache.set(signature, { content, value, bytes, clock }); diaryReadCacheBytes += bytes;
        }
        return value;
    }
    function cloneDiaryRead(value) {
        if (Array.isArray(value)) return value.map(cloneDiaryRead);
        if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneDiaryRead(item)]));
        return value;
    }
    // 后台线程专用：每个 id 记住上一次送来的原始条目和它的规范化结果。
    const privateDiaryEntries = new Map();
    function normalizeDiaryEntry(entry, id) {
        if (!privateCaches) return cloneDiaryRead(readDiaryEntry(entry, id));
        const key = String(id), previous = privateDiaryEntries.get(key);
        if (previous && (previous.raw === entry || samePlainJson(previous.raw, entry))) {
            // 与内容缓存命中时一样，照常“看见”这条日记带的时间。
            observeTimestamp(entry.updatedAt);
            observeTimestamp(previous.clock);
            return previous.value;
        }
        const result = readDiaryEntry(entry, id);
        if (!result) return cloneDiaryRead(result);
        const value = freezeRecord(cloneDiaryRead(result));
        let clock = 0;
        for (const item of Object.values(value.detailsClocks || {})) { const time = Number(item) || 0; if (time > clock) clock = time; }
        privateDiaryEntries.set(key, { raw: entry, value, clock });
        return value;
    }

    function observeDiaryReadDocument(doc) {
        // Preserve the previous full normalizeDoc read's Lamport observations,
        // without materializing a second calendar or cloning all diary bodies.
        if (!isPlainObject(doc)) return;
        const observeMap = map => { if (isPlainObject(map)) for (const value of Object.values(map)) if (isPlainObject(value)) observeTimestamp(value.updatedAt); };
        if (isPlainObject(doc.tables)) for (const table of Object.values(doc.tables)) {
            if (!isPlainObject(table)) continue;
            observeTimestamp(table.updatedAt);
            if (table.deleted) continue;
            if (isPlainObject(table.archive) && typeof table.archive.archived === 'boolean') observeTimestamp(table.archive.updatedAt);
            if (tableBookValue(table.book)) observeTimestamp(table.book.updatedAt);
            observeMap(table.days); observeMap(table.todos);
            if (isPlainObject(table.dayTodos)) Object.values(table.dayTodos).forEach(observeMap);
        }
        if (isPlainObject(doc.tags)) for (const name of Object.keys(doc.tags)) if (normalizeTagName(name) && isPlainObject(doc.tags[name])) observeTimestamp(doc.tags[name].updatedAt);
        observeMap(doc.usage);
        if (isPlainObject(doc.usageAnchor) && parseDateKey(doc.usageAnchor.date) !== null) observeTimestamp(doc.usageAnchor.updatedAt);
    }
    function diaryReadSnapshot(doc) {
        if (!isPlainObject(doc)) return { entries: {}, categories: {}, tags: {} };
        observeDiaryReadDocument(doc);
        const source = isPlainObject(doc.diary) ? doc.diary : {}, result = { entries: {}, categories: {}, tags: {} };
        const merges = normalizeDiaryTagMerges(source.tagMerges); if (Object.keys(merges).length) result.tagMerges = merges;
        if (isPlainObject(source.entries)) for (const id of Object.keys(source.entries)) { const entry = readDiaryEntry(source.entries[id], id); if (entry) result.entries[id] = entry; }
        if (isPlainObject(source.categories)) for (const id of Object.keys(source.categories)) { const category = normalizeDiaryCategory(source.categories[id]); if (category) result.categories[id] = category; }
        if (isPlainObject(source.tags)) for (const name of Object.keys(source.tags)) { const key = normalizeTagName(name); if (!key) continue; const tag = normalizeTagEntry(source.tags[name]); if (tag) result.tags[key] = tag; }
        if (result.tagMerges) {
            for (const id of Object.keys(result.entries)) result.entries[id] = projectDiaryTags(result, result.entries[id]);
            for (const name of Object.keys(result.tagMerges)) if (canonicalDiaryTag(result, name) !== name) Object.defineProperty(result.tags, name, { value: { deleted: true, updatedAt: result.tagMerges[name].updatedAt }, enumerable: true, configurable: true });
        }
        return result;
    }

    function normalizeDiaryCategory(entry) {
        if (!isPlainObject(entry)) return null;
        const updatedAt = observeTimestamp(entry.updatedAt);
        if (entry.deleted) return { deleted: true, updatedAt: updatedAt };

        const name = toText(entry.name).trim().slice(0, 20);
        if (!name) return null;
        return {
            name: name,
            color: toText(entry.color),
            order: Number(entry.order) || 0,
            updatedAt: updatedAt
        };
    }

    function normalizeDiary(source) {
        const result = { entries: {}, categories: {}, tags: {} };
        if (!isPlainObject(source)) return result;
        const merges = normalizeDiaryTagMerges(source.tagMerges); if (Object.keys(merges).length) result.tagMerges = merges;

        if (isPlainObject(source.entries)) {
            Object.keys(source.entries).forEach(function (id) {
                const entry = normalizeDiaryEntry(source.entries[id], id);
                if (entry) result.entries[id] = entry;
            });
        }
        if (isPlainObject(source.categories)) {
            Object.keys(source.categories).forEach(function (id) {
                const category = normalizeDiaryCategory(source.categories[id]);
                if (category) result.categories[id] = category;
            });
        }
        if (isPlainObject(source.tags)) {
            Object.keys(source.tags).forEach(function (name) {
                const tagName = normalizeTagName(name);
                if (!tagName) return;
                const entry = normalizeTagEntry(source.tags[name]);
                if (entry) result.tags[tagName] = entry;
            });
        }
        return result;
    }

    /** 补齐字段、剔除脏数据，并把见过的时间戳喂给 Lamport 时钟 */
    function normalizeDoc(doc) {
        const result = createEmptyDoc();
        if (!isPlainObject(doc)) return result;

        if (isPlainObject(doc.tables)) {
            Object.keys(doc.tables).forEach(function (tableId) {
                const table = normalizeTable(doc.tables[tableId]);
                if (table) result.tables[tableId] = table;
            });
        }

        if (isPlainObject(doc.tags)) {
            Object.keys(doc.tags).forEach(function (name) {
                const tagName = normalizeTagName(name);
                if (!tagName) return;
                const entry = normalizeTagEntry(doc.tags[name]);
                if (entry) result.tags[tagName] = entry;
            });
        }

        result.diary = normalizeDiary(doc.diary);
        result.usage = normalizeUsage(doc.usage);
        if (doc.calendarMetadata) {
            if (!CalendarNative) throw new Error(T('日历记录信息模块未加载，未覆盖原数据'));
            const metadata = CalendarNative.normalizeLedger(doc.calendarMetadata);
            if (Object.keys(metadata).length) result.calendarMetadata = metadata;
            for (const dates of Object.values(metadata)) for (const record of Object.values(dates)) {
                observeTimestamp(record.updatedAt); Object.values(record.clocks).forEach(observeTimestamp);
            }
        }

        if (isPlainObject(doc.usageAnchor) && parseDateKey(doc.usageAnchor.date) !== null) {
            result.usageAnchor = {
                date: toText(doc.usageAnchor.date),
                updatedAt: observeTimestamp(doc.usageAnchor.updatedAt)
            };
        }
        if (CalendarJournal) CalendarJournal.reconcileDoc(result, { source: doc });
        return result;
    }

    // ---------------------------------------------------------------
    // 合并
    // ---------------------------------------------------------------
    function mergeEntryMap(target, source) {
        Object.keys(source).forEach(function (key) {
            target[key] = pickNewer(target[key], source[key]);
        });
    }

    /**
     * 两条已规范化的日记是否逐字段相同。合并是幂等的（一条日记与自身合并仍是它自己），
     * 所以相同的条目不必再解析正文、重算校验、深拷贝——同步时绝大多数日记都没变，这一步省掉大部分合并时间。
     */
    function sameDiaryEntry(left, right) {
        if (left === right) return true;
        if (!left || !right || left.updatedAt !== right.updatedAt || left.content !== right.content ||
            Boolean(left.deleted) !== Boolean(right.deleted) || left.date !== right.date || left.title !== right.title) return false;
        return sameJson(left, right);
    }
    /** 两个 JSON 值是否相同（对象键顺序无关）。不相同或拿不准时返回 false，调用方会走完整合并。 */
    function sameJson(left, right) {
        if (left === right) return true;
        if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
        const list = Array.isArray(left);
        if (list !== Array.isArray(right)) return false;
        if (list) {
            if (left.length !== right.length) return false;
            for (let index = 0; index < left.length; index++) if (!sameJson(left[index], right[index])) return false;
            return true;
        }
        const keys = Object.keys(left);
        if (keys.length !== Object.keys(right).length) return false;
        for (let index = 0; index < keys.length; index++) {
            const key = keys[index];
            if (!Object.prototype.hasOwnProperty.call(right, key) || !sameJson(left[key], right[key])) return false;
        }
        return true;
    }

    function mergeDiaryEntryMap(target, source) {
        Object.keys(source).forEach(function (key) {
            const previous = target[key], incoming = source[key];
            if (previous && incoming && sameDiaryEntry(previous, incoming)) return;
            let winner = pickNewer(previous, incoming);
            if (NativeDiary && previous && incoming && (previous.details || incoming.details) && !previous.deleted && !incoming.deleted &&
                Number(previous.updatedAt) === Number(incoming.updatedAt)) {
                // Envelope and merged detail fields cannot change which human
                // body wins an equal-clock tie, or three-way merge order matters.
                const leftKey = NativeDiary.primaryEntryKey(previous), rightKey = NativeDiary.primaryEntryKey(incoming);
                winner = leftKey === rightKey ? (previous.date >= incoming.date ? previous : incoming)
                    : leftKey > rightKey ? previous : incoming;
            }
            target[key] = NativeDiary && previous && incoming && !previous.deleted && !incoming.deleted
                ? NativeDiary.mergeEntries(previous, incoming, winner) : winner;
        });
    }

    function mergeDayTodoMaps(target, source) {
        Object.keys(source).forEach(function (dateKey) {
            if (!target[dateKey]) target[dateKey] = {};
            mergeTodoMap(target[dateKey], source[dateKey]);
        });
    }

    function mergeTable(left, right) {
        // 任一侧是墓碑时，按时间戳决定是"已删除"还是"删除后又被恢复/继续编辑"
        if (left.deleted || right.deleted) {
            const winner = pickNewer(left, right);
            if (winner.deleted) return { deleted: true, updatedAt: winner.updatedAt };
        }

        const live = left.deleted ? right : right.deleted ? left : null;
        if (live) {
            // 一侧是较旧的墓碑：保留存活的一侧
            return JSON.parse(JSON.stringify(live));
        }

        const meta = pickNewer(
            { name: left.name, order: left.order, updatedAt: left.updatedAt },
            { name: right.name, order: right.order, updatedAt: right.updatedAt }
        );

        const result = {
            name: meta.name,
            order: meta.order,
            updatedAt: meta.updatedAt,
            days: {},
            dayTodos: {},
            todos: {}
        };

        // 归档与重命名/排序互相独立；旧客户端丢弃此字段也不能撤销归档。
        const archive = pickNewer(left.archive, right.archive);
        if (archive) result.archive = { archived: archive.archived, updatedAt: archive.updatedAt };
        const book = pickNewer(left.book, right.book);
        if (book) result.book = { id: book.id, name: book.name, updatedAt: book.updatedAt };

        mergeEntryMap(result.days, left.days);
        mergeEntryMap(result.days, right.days);
        mergeDayTodoMaps(result.dayTodos, left.dayTodos);
        mergeDayTodoMaps(result.dayTodos, right.dayTodos);
        mergeTodoMap(result.todos, left.todos);
        mergeTodoMap(result.todos, right.todos);

        return result;
    }

    /** 把任意多份文档合并成一份，结果与合并顺序无关 */
    /**
     * options.normalized：true 或与 docs 等长的布尔数组，标出哪些文档已经是 normalizeDoc / mergeDocs 的输出、
     * 且调用方之后没有原地改过。这些文档不再重新规范化（规范化是幂等的，结果相同），同步整理时一轮能省下好几遍全量读取。
     * 被标记的文档本身不会被修改：采用它的表时复制一层外壳，日记与记录信息只引用、不改写。
     */
    function mergeDocs(docs, options) {
        const result = createEmptyDoc();
        const flags = options && options.normalized;
        (docs || []).forEach(function (raw, index) {
            const trusted = (flags === true || Array.isArray(flags) && flags[index] === true) && isPlainObject(raw) &&
                isPlainObject(raw.tables) && isPlainObject(raw.tags) && isPlainObject(raw.diary) && isPlainObject(raw.diary.entries) && isPlainObject(raw.usage);
            const doc = trusted ? raw : normalizeDoc(raw);

            Object.keys(doc.tables).forEach(function (tableId) {
                let incoming = doc.tables[tableId];
                const existing = result.tables[tableId];
                // 末尾的日历-日记投影会往表的 days 里写格子，清理墓碑也会删表里的条目；采用外部文档的表时先复制一份（表很小），不动原文档。
                if (trusted && !existing) incoming = JSON.parse(JSON.stringify(incoming));
                result.tables[tableId] = existing ? mergeTable(existing, incoming) : incoming;
            });

            mergeEntryMap(result.tags, doc.tags);
            // 两边都已规范化（result 来自上一次合并，doc 刚规范化过），不必再读一遍每条记录信息。
            if (doc.calendarMetadata) result.calendarMetadata = CalendarNative.mergeLedgers(result.calendarMetadata, doc.calendarMetadata, { normalized: true });

            mergeDiaryEntryMap(result.diary.entries, doc.diary.entries);
            mergeEntryMap(result.diary.categories, doc.diary.categories);
            mergeEntryMap(result.diary.tags, doc.diary.tags);
            if (doc.diary.tagMerges) { if (!result.diary.tagMerges) result.diary.tagMerges = {}; mergeEntryMap(result.diary.tagMerges, doc.diary.tagMerges); }

            // 用量按设备分开存，各写各的，取最新那份即可
            mergeEntryMap(result.usage, doc.usage);

            // 清零日锚点全局只有一个，取改得最晚的那次
            if (doc.usageAnchor) {
                result.usageAnchor = pickNewer(result.usageAnchor, doc.usageAnchor);
            }
        });
        if (CalendarJournal) CalendarJournal.reconcileDoc(result, { observeEdits: false });
        return result;
    }

    /** 清掉过期墓碑，防止文件无限增长 */
    function purgeTombstones(doc, now, ttlMs) {
        const deadline = (now || Date.now()) - (ttlMs || TOMBSTONE_TTL_MS);
        const isExpired = function (entry) {
            return entry && entry.deleted && (Number(entry.updatedAt) || 0) < deadline;
        };
        const sweep = function (map) {
            Object.keys(map).forEach(function (key) {
                if (isExpired(map[key])) delete map[key];
            });
        };

        Object.keys(doc.tables).forEach(function (tableId) {
            const table = doc.tables[tableId];
            if (isExpired(table)) {
                delete doc.tables[tableId];
                return;
            }
            if (table.deleted) return;

            sweep(table.days);
            sweep(table.todos);
            Object.keys(table.dayTodos).forEach(function (dateKey) {
                sweep(table.dayTodos[dateKey]);
                if (Object.keys(table.dayTodos[dateKey]).length === 0) {
                    delete table.dayTodos[dateKey];
                }
            });
        });

        sweep(doc.tags);

        if (doc.diary) {
            // Permanent diary deletion must also survive a long-offline client.
            // Keep its tiny ID/deleted/clock tombstone; it contains no body.
            sweep(doc.diary.categories);
            sweep(doc.diary.tags);
        }
        return doc;
    }

    // ---------------------------------------------------------------
    // 与界面使用的旧结构互转
    // 旧结构：tables[id] = { name, archived?: boolean, data: {日期: {color,text,tags}}, todoData: {日期: [待办]}, todos: [待办] }
    // ---------------------------------------------------------------
    function docFromLegacy(legacyTables, customTags, timestamp) {
        const time = Number(timestamp) || 0;
        const doc = createEmptyDoc();

        Object.keys(legacyTables || {}).forEach(function (tableId, tableIndex) {
            const table = legacyTables[tableId];
            if (!isPlainObject(table)) return;
            if (table.calendarMetadata) {
                if (!CalendarNative) throw new Error(T('日历记录信息模块未加载，未导入'));
                doc.calendarMetadata = CalendarNative.mergeLedgers(doc.calendarMetadata, { [tableId]: table.calendarMetadata });
            }

            const target = {
                name: toText(table.name) || '未命名表格',
                order: tableIndex,
                updatedAt: time,
                days: {},
                dayTodos: {},
                todos: {}
            };

            if (typeof table.archived === 'boolean') {
                target.archive = { archived: table.archived, updatedAt: time };
            }
            const book = tableBookValue(table.book);
            if (book) target.book = { id: book.id, name: book.name, updatedAt: time };

            Object.keys(table.data || {}).forEach(function (dateKey) {
                const value = table.data[dateKey];
                if (!isPlainObject(value)) return;
                target.days[dateKey] = {
                    color: toText(value.color),
                    text: toText(value.text),
                    tags: normalizeTagArray(value.tags),
                    updatedAt: time
                };
            });

            Object.keys(table.todoData || {}).forEach(function (dateKey) {
                const items = table.todoData[dateKey];
                if (!Array.isArray(items) || items.length === 0) return;
                const map = {};
                items.forEach(function (item, index) {
                    if (!isPlainObject(item)) return;
                    const text = toText(item.text).trim();
                    if (!text) return;
                    const id = item.id || createTodoId();
                    map[id] = {
                        text: text,
                        ...todoNotes(item, time),
                        ...normalizeTodoImages(item),
                        done: Boolean(item.done),
                        urgent: Boolean(item.urgent),
                        important: Boolean(item.important),
                        createdAt: resolveCreatedAt(item.createdAt, id),
                        order: index,
                        updatedAt: time
                    };
                });
                if (Object.keys(map).length > 0) target.dayTodos[dateKey] = map;
            });

            (Array.isArray(table.todos) ? table.todos : []).forEach(function (item, index) {
                if (!isPlainObject(item)) return;
                const text = toText(item.text).trim();
                if (!text) return;
                const id = item.id || createTodoId();
                target.todos[id] = {
                    text: text,
                        ...todoNotes(item, time),
                    ...normalizeTodoImages(item),
                    done: Boolean(item.done),
                    urgent: Boolean(item.urgent),
                    important: Boolean(item.important),
                    createdAt: resolveCreatedAt(item.createdAt, id),
                    order: index,
                    updatedAt: time
                };
            });

            doc.tables[tableId] = target;
        });

        normalizeTagArray(customTags).forEach(function (name, index) {
            doc.tags[name] = { order: index, updatedAt: time };
        });

        return doc;
    }

    /**
     * 还原成界面用的数组。这里始终按「添加顺序」排，
     * 界面上的紧急/重要筛选和各种排序只是显示层的事，不改动存储顺序，
     * 否则每换一次排序方式都会被当成数据变更传给其它设备。
     */
    function sortedTodoList(map) {
        return Object.keys(map || {})
            .filter(function (id) { return map[id] && !map[id].deleted; })
            .map(function (id) {
                const item = map[id];
                return {
                    id: id,
                    text: item.text,
                    ...todoNotes(item, item.updatedAt),
                    ...normalizeTodoImages(item),
                    done: Boolean(item.done),
                    urgent: Boolean(item.urgent),
                    important: Boolean(item.important),
                    createdAt: resolveCreatedAt(item.createdAt, id),
                    order: Number(item.order) || 0
                };
            })
            .sort(function (a, b) {
                if (a.order !== b.order) return a.order - b.order;
                return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
            })
            .map(function (item) {
                return {
                    id: item.id,
                    text: item.text,
                    ...todoNotes(item, item.updatedAt),
                    ...normalizeTodoImages(item),
                    done: item.done,
                    urgent: item.urgent,
                    important: item.important,
                    createdAt: item.createdAt
                };
            });
    }

    /** 把同步文档还原成界面直接使用的结构 */
    /** options.normalized：doc 已是规范化输出且未被改动时可省去一遍规范化（这里只读不写）。 */
    function docToLegacy(doc, options) {
        const source = options && options.normalized === true && isPlainObject(doc) && isPlainObject(doc.tables) && isPlainObject(doc.tags) ? doc : normalizeDoc(doc);
        const tables = {};

        Object.keys(source.tables)
            .filter(function (id) { return !source.tables[id].deleted; })
            .sort(function (a, b) {
                const orderA = Number(source.tables[a].order) || 0;
                const orderB = Number(source.tables[b].order) || 0;
                if (orderA !== orderB) return orderA - orderB;
                return a < b ? -1 : a > b ? 1 : 0;
            })
            .forEach(function (tableId) {
                const table = source.tables[tableId];
                const legacy = { name: table.name, data: {}, todoData: {}, todos: [] };
                if (source.calendarMetadata && Object.prototype.hasOwnProperty.call(source.calendarMetadata, tableId)) legacy.calendarMetadata = cloneDiaryRead(source.calendarMetadata[tableId]);
                // 完整数据始终包含归档表；仅界面隐藏标签，避免保存时误判为删除。
                if (table.archive) legacy.archived = table.archive.archived;
                if (table.book) legacy.book = { id: table.book.id, name: table.book.name };

                Object.keys(table.days).forEach(function (dateKey) {
                    const day = table.days[dateKey];
                    if (!day || day.deleted) return;
                    const entry = { color: day.color, text: day.text };
                    if (day.tags && day.tags.length > 0) entry.tags = day.tags.slice();
                    legacy.data[dateKey] = entry;
                });

                Object.keys(table.dayTodos).forEach(function (dateKey) {
                    const items = sortedTodoList(table.dayTodos[dateKey]);
                    if (items.length > 0) legacy.todoData[dateKey] = items;
                });

                legacy.todos = sortedTodoList(table.todos);
                tables[tableId] = legacy;
            });

        const customTags = Object.keys(source.tags)
            .filter(function (name) { return !source.tags[name].deleted; })
            .sort(function (a, b) {
                const orderA = Number(source.tags[a].order) || 0;
                const orderB = Number(source.tags[b].order) || 0;
                if (orderA !== orderB) return orderA - orderB;
                return a < b ? -1 : a > b ? 1 : 0;
            });

        return { tables: tables, customTags: customTags };
    }

    function createTodoId() {
        return 'todo_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    // ---------------------------------------------------------------
    // 待办的筛选与排序
    // 放在共享模块里，保证电脑端和手机端看到的顺序完全一致
    // ---------------------------------------------------------------
    const TODO_FILTERS = ['all', 'urgent', 'important'];
    const TODO_SORTS = ['default', 'deadline', 'created'];

    function parseDateKey(key) {
        const parts = String(key || '').split('-');
        if (parts.length < 3) return null;
        const year = Number(parts[0]);
        const month = Number(parts[1]);
        const day = Number(parts[2]);
        if (!year || !month || !day) return null;
        return new Date(year, month - 1, day).getTime();
    }

    function matchesFilter(item, filter) {
        if (filter === 'urgent') return Boolean(item.urgent);
        if (filter === 'important') return Boolean(item.important);
        return true;
    }

    /**
     * items 里每条形如 { id, text, done, urgent, important, createdAt, date }，
     * date 为 null 表示没有截止日期。
     */
    function arrangeTodos(items, options) {
        const settings = options || {};
        const filter = TODO_FILTERS.indexOf(settings.filter) >= 0 ? settings.filter : 'all';
        const sort = TODO_SORTS.indexOf(settings.sort) >= 0 ? settings.sort : 'default';
        const wantDone = Boolean(settings.done);

        const list = (items || []).filter(function (item) {
            return Boolean(item.done) === wantDone && matchesFilter(item, filter);
        });

        const deadlineOf = function (item) {
            const time = item.date ? parseDateKey(item.date) : null;
            // 没有截止日期的排在所有有日期的后面
            return time === null ? Number.MAX_SAFE_INTEGER : time;
        };

        list.sort(function (a, b) {
            if (sort === 'created') {
                // 最近添加的排前面
                const diff = (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
                if (diff !== 0) return diff;
            } else {
                // default 与 deadline 都以截止日期为主序；
                // 区别在于 default 之后按添加顺序，deadline 之后按紧急/重要程度
                const diff = deadlineOf(a) - deadlineOf(b);
                if (diff !== 0) return diff;

                if (sort === 'deadline') {
                    const weight = function (item) {
                        return (item.urgent ? 2 : 0) + (item.important ? 1 : 0);
                    };
                    const byWeight = weight(b) - weight(a);
                    if (byWeight !== 0) return byWeight;
                }
            }

            const orderDiff = (Number(a.order) || 0) - (Number(b.order) || 0);
            if (orderDiff !== 0) return orderDiff;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });

        return list;
    }

    // ---------------------------------------------------------------
    // 日记的读写与检索
    // 两端共用，保证列表顺序、搜索结果、「那年今日」完全一致
    // ---------------------------------------------------------------
    function createDiaryId() {
        return 'diary_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function ensureDiary(doc) {
        if (!doc.diary) doc.diary = { entries: {}, categories: {}, tags: {} };
        if (!doc.diary.entries) doc.diary.entries = {};
        if (!doc.diary.categories) doc.diary.categories = {};
        if (!doc.diary.tags) doc.diary.tags = {};
        return doc.diary;
    }

    /** 取出所有未删除的日记，按时间倒序（新的在前） */
    function listDiaryEntries(doc, options) {
        const settings = options || {};
        const diary = diaryReadSnapshot(doc);
        return Object.keys(diary.entries)
            .filter(function (id) { return !diary.entries[id].deleted; })
            .map(function (id) {
                return Object.assign({ id: id }, cloneDiaryRead(diary.entries[id]));
            })
            .filter(function (entry) {
                const details = entry.details || {};
                return (settings.includeEventTypes || details.recordKind !== 'event-type') &&
                    (settings.includeEvents !== false || details.recordKind !== 'event') &&
                    (settings.includeTrash || !details.trashedAt) &&
                    (settings.includeHidden || !details.hidden) &&
                    (settings.includeTemplates || !details.template) &&
                    (settings.includeDrafts || !details.draft) &&
                    (settings.includeRevisions || !details.revisionOf);
            })
            .sort(function (a, b) {
                const pinA = Number(a.details && a.details.pinnedAt) || 0;
                const pinB = Number(b.details && b.details.pinnedAt) || 0;
                if (pinA !== pinB) return pinB - pinA;
                const timeA = parseDateKey(a.date) || a.createdAt || 0;
                const timeB = parseDateKey(b.date) || b.createdAt || 0;
                if (timeA !== timeB) return timeB - timeA;
                return (b.createdAt || 0) - (a.createdAt || 0);
            });
    }

    function listAllDiaryEntries(doc) {
        return listDiaryEntries(doc, { includeTrash: true, includeHidden: true, includeTemplates: true, includeDrafts: true, includeRevisions: true, includeEvents: true, includeEventTypes: true });
    }
    function isDiaryEvent(entry) {
        return !!entry && !entry.deleted && (NativeDiary ? NativeDiary.detailsForEntry(entry) : entry.details || {}).recordKind === 'event';
    }
    function isDiaryEventType(entry) {
        return !!entry && !entry.deleted && (NativeDiary ? NativeDiary.detailsForEntry(entry) : entry.details || {}).recordKind === 'event-type';
    }
    function listTemplates(doc, options) {
        return listDiaryEntries(doc, Object.assign({}, options, { includeTemplates: true, includeEventTypes: false })).filter(entry => entry.details && entry.details.template);
    }
    function listDrafts(doc, options) {
        return listDiaryEntries(doc, Object.assign({}, options, { includeDrafts: true, includeEventTypes: false })).filter(entry => entry.details && entry.details.draft);
    }

    function listDiaryCategories(doc) {
        const diary = diaryReadSnapshot(doc);
        return Object.keys(diary.categories)
            .filter(function (id) { return !diary.categories[id].deleted; })
            .map(function (id) { return Object.assign({ id: id }, diary.categories[id]); })
            .sort(function (a, b) {
                if (a.order !== b.order) return a.order - b.order;
                return a.name < b.name ? -1 : 1;
            });
    }

    function listDiaryTags(doc) {
        const diary = diaryReadSnapshot(doc);
        const known = new Set(Object.keys(diary.tags).filter(function (name) { return !diary.tags[name].deleted; }));
        // Older imports retained per-entry tags without filling the catalog.
        // Derive missing visible tags without rewriting source data or clocks.
        Object.values(diary.entries).forEach(function (entry) {
            const details = entry.details || {};
            if (entry.deleted || details.trashedAt || details.hidden || details.template || details.draft || details.revisionOf || details.recordKind === 'event-type') return;
            (entry.tags || []).forEach(function (name) {
                if (Object.prototype.hasOwnProperty.call(diary.tags, name) && diary.tags[name].deleted) return;
                known.add(name);
            });
        });
        return Array.from(known)
            .sort(function (a, b) {
                const hasA = Object.prototype.hasOwnProperty.call(diary.tags, a), hasB = Object.prototype.hasOwnProperty.call(diary.tags, b);
                if (hasA !== hasB) return hasA ? -1 : 1;
                const orderA = hasA ? Number(diary.tags[a].order) || 0 : 0;
                const orderB = hasB ? Number(diary.tags[b].order) || 0 : 0;
                if (orderA !== orderB) return orderA - orderB;
                return a < b ? -1 : 1;
            });
    }

    /**
     * 搜索 + 筛选。只搜索可见正文与原生事件字段，不搜索兼容载体。
     */
    function searchDiary(entries, options) {
        const settings = options || {};
        const keyword = toText(settings.keyword).trim().toLowerCase();
        const category = toText(settings.category);
        const tag = normalizeTagName(settings.tag);

        return (entries || []).filter(function (entry) {
            if (category && entry.category !== category) return false;
            if (tag && (entry.tags || []).indexOf(tag) < 0) return false;
            if (!keyword) return true;

            const details = entry.details || {}, event = isPlainObject(details.event) ? details.event : {};
            const eventLabels = { number: '数值', counter: '计数', choice: '选项', location: '地点 位置', interval: '起止时间 时段', text: '文字', composite: '组合记录' };
            const eventValue = toText(event.valueText) || (Number.isFinite(event.value) ? String(event.value) : '');
            const eventText = details.recordKind === 'event' ? [
                '事件', toText(event.kind), eventLabels[event.kind] || '', eventValue + toText(event.unit),
                Array.isArray(event.optionLabels) ? event.optionLabels.map(toText).join(' ') : '',
                toText(event.location && event.location.name), toText(event.location && event.location.city),
                toText(event.location && event.location.address), toText(event.text)
            ].join('\n') : '';
            const haystack = [
                entry.title || '',
                NativeDiary ? NativeDiary.visibleBody(entry.content || '') : entry.content || '',
                (entry.tags || []).join(' '), eventText
            ].join('\n').toLowerCase();
            return haystack.indexOf(keyword) >= 0;
        });
    }

    /**
     * 「那年今日」：往年同一个月-日写下的日记。
     * 用月日匹配而不是时间戳相减，这样闰年、时区都不会算错。
     */
    function findOnThisDay(entries, today) {
        const now = today ? new Date(today) : new Date();
        const month = now.getMonth() + 1;
        const day = now.getDate();
        const year = now.getFullYear();

        return (entries || [])
            .map(function (entry) {
                const parts = toText(entry.date).split('-');
                if (parts.length < 3) return null;
                const entryYear = Number(parts[0]);
                if (Number(parts[1]) !== month || Number(parts[2]) !== day) return null;
                if (!entryYear || entryYear >= year) return null;
                return { entry: entry, yearsAgo: year - entryYear };
            })
            .filter(Boolean)
            .sort(function (a, b) { return a.yearsAgo - b.yearsAgo; });
    }

    /** 哪些日期写过日记，用于在日历上打点 */
    function diaryDateSet(entries) {
        const result = {};
        (entries || []).forEach(function (entry) {
            if (entry.date) result[entry.date] = (result[entry.date] || 0) + 1;
        });
        return result;
    }

    function readDiaryBadge(entry, id) {
        if (!isPlainObject(entry)) return null;
        const rest = { ...entry }; delete rest.content;
        const content = typeof entry.content === 'string' ? entry.content : null;
        // Compare all non-body input fields: changes made in place by a remote
        // merge, date editor, lifecycle action, or future native field cannot
        // reuse an older visible/date result merely because id is unchanged.
        let signature, cacheable = true;
        try {
            signature = JSON.stringify([id, content === null ? entry : rest], function(key, value) {
                const raw = this[key];
                if (raw === undefined || typeof raw === 'function' || typeof raw === 'symbol' ||
                    typeof raw === 'number' && !Number.isFinite(raw) || raw && typeof raw === 'object' &&
                    !Array.isArray(raw) && Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null) cacheable = false;
                return value;
            });
        } catch (_) { cacheable = false; }
        const previous = diaryBadgeCache.get(entry);
        if (cacheable && previous && previous.content === content && previous.signature === signature) {
            const retained = diaryBadgeLru.get(previous.token);
            if (retained) { diaryBadgeLru.delete(previous.token); diaryBadgeLru.set(previous.token, retained); }
            observeTimestamp(previous.clock);
            return previous.value;
        }
        if (previous) { if (diaryBadgeLru.delete(previous.token)) diaryBadgeCacheBytes -= previous.bytes; diaryBadgeCache.delete(entry); }
        const normalized = readDiaryEntry(entry, id), d = normalized?.details || {};
        const value = normalized ? { date: CalendarNative?.dateKey(normalized.date), kind: d.recordKind,
            visible: !normalized.deleted && !d.trashedAt && !d.hidden && !d.template && !d.draft && !d.revisionOf && d.recordKind !== 'event-type' } : null;
        let clock = Number(normalized?.updatedAt) || 0; for (const value of Object.values(normalized?.detailsClocks || {})) clock = Math.max(clock, Number(value) || 0);
        // Include the referenced body and both the original non-body fields
        // and their signature conservatively. LRU records contain only WeakRef:
        // replacing a doc cannot keep its old archive alive through this cache.
        const bytes = cacheable ? 4 * signature.length + 2 * (content ? content.length : 0) + 512 : DIARY_BADGE_CACHE_BYTES + 1;
        if (typeof WeakRef === 'function' && bytes <= DIARY_BADGE_CACHE_BYTES) {
            while (diaryBadgeLru.size && (diaryBadgeCacheBytes + bytes > DIARY_BADGE_CACHE_BYTES || diaryBadgeLru.size >= DIARY_BADGE_CACHE_ENTRIES)) {
                const oldest = diaryBadgeLru.keys().next().value, retained = diaryBadgeLru.get(oldest), raw = retained.reference.deref();
                diaryBadgeCacheBytes -= retained.bytes; diaryBadgeLru.delete(oldest); if (raw) diaryBadgeCache.delete(raw);
            }
            const token = ++diaryBadgeSequence;
            diaryBadgeCache.set(entry, { content, signature, value, clock, bytes, token });
            diaryBadgeLru.set(token, { reference: new WeakRef(entry), bytes }); diaryBadgeCacheBytes += bytes;
        }
        return value;
    }
    // Reads preserve normalization/date/carrier semantics and Lamport clocks,
    // while repeated redraws inspect small signatures, not every diary body.
    function diaryDateCounts(doc, kind = 'all') {
        observeDiaryReadDocument(doc);
        // The previous diary read also observed category/tag merge clocks.
        for (const map of [doc?.diary?.categories, doc?.diary?.tags]) for (const value of Object.values(map || {})) if (isPlainObject(value)) observeTimestamp(value.updatedAt);
        normalizeDiaryTagMerges(doc?.diary?.tagMerges);
        const counts = {};
        for (const [id, raw] of Object.entries(doc?.diary?.entries || {})) {
            const entry = readDiaryBadge(raw, id);
            if (!entry?.visible || !entry.date || kind === 'diary' && entry.kind === 'event' || kind === 'event' && entry.kind !== 'event') continue;
            counts[entry.date] = (counts[entry.date] || 0) + 1;
        }
        return counts;
    }

    // Calendar editors need only that day's ordinary visible journals. Resolve
    // dates/lifecycle using the same guarded badge projection before cloning or
    // sorting bodies, retaining the regular list's native carrier/tag semantics.
    function listDiaryEntriesForDate(doc, date) {
        const key = CalendarNative?.dateKey(date); if (!key) return [];
        const entries = {};
        for (const [id, raw] of Object.entries(doc?.diary?.entries || {})) {
            const badge = readDiaryBadge(raw, id);
            if (badge?.visible && badge.kind !== 'event' && badge.date === key) Object.defineProperty(entries, id, { value: raw, enumerable: true });
        }
        return listDiaryEntries({ ...doc, diary: { ...doc?.diary, entries } }, { includeEvents: false });
    }

    /** 收集所有条目引用到的图片 id，用于判断哪些图还没下载 */
    function collectDiaryImages(entries) {
        const seen = {};
        const result = [];
        (entries || []).forEach(function (entry) {
            (entry.images || []).forEach(function (id) {
                if (!id || seen[id]) return;
                seen[id] = true;
                result.push(id);
            });
        });
        return result;
    }
    // Archived source snapshots participate in media retention and complete
    // backups, but never in the diary list/search/count or history UI.
    function collectCellSourceEntries(doc) {
        const entries = [];
        for (const dates of Object.values(doc?.calendarMetadata || {})) for (const record of Object.values(dates || {})) {
            for (const source of record?.sources || []) if (isPlainObject(source.snapshot)) {
                const entry = cloneDiaryRead(source.snapshot);
                entries.push(NativeDiary ? NativeDiary.normalizeEntry(entry) : entry);
            }
        }
        return entries;
    }

    /**
     * 写入一条日记。传 id 表示改已有的，不传就新建。
     * 返回 { id, changed }。
     */
    function saveDiaryEntry(doc, entry) {
        const diary = ensureDiary(doc);
        const id = entry.id || createDiaryId();
        const existing = projectDiaryTags(diary, diary.entries[id]);
        if (NativeDiary && existing && !existing.deleted) {
            const normalized = NativeDiary.normalizeEntry(existing);
            Object.values(normalized.detailsClocks || {}).forEach(observeTimestamp);
        }
        const time = nextTimestamp();

        let next = {
            date: toText(entry.date),
            title: toText(entry.title).trim().slice(0, 120),
            content: toText(entry.content),
            category: toText(entry.category),
            tags: canonicalDiaryTags(diary, entry.tags),
            images: Array.isArray(entry.images) ? entry.images.filter(Boolean) : [],
            mood: toText(entry.mood).slice(0, 8),
            createdAt: (existing && !existing.deleted ? existing.createdAt : 0) || Number(entry.createdAt) || time
        };
        if (NativeDiary) next = NativeDiary.prepareSave(existing, next, entry, time);
        if (CalendarJournal) next = CalendarJournal.prepareDiarySave(doc, next, existing, time);

        // 内容没变就不刷新时间戳，避免把别的设备的新版本顶掉
        if (existing && !existing.deleted) {
            const previous = NativeDiary ? NativeDiary.normalizeEntry(existing) : existing;
            const same = previous.date === next.date &&
                previous.title === next.title &&
                previous.content === next.content &&
                previous.category === next.category &&
                previous.mood === next.mood &&
                stableStringify(previous.tags || []) === stableStringify(next.tags) &&
                stableStringify(previous.images || []) === stableStringify(next.images) &&
                stableStringify(previous.details) === stableStringify(next.details) &&
                stableStringify(previous.attachments) === stableStringify(next.attachments);
            if (same) return { id: id, changed: false };
        }

        next.updatedAt = time;
        diary.entries[id] = next;

        // 新出现的标签自动进标签库
        next.tags.forEach(function (name) {
            const current = diary.tags[name];
            if (!current || current.deleted) {
                diary.tags[name] = { order: Object.keys(diary.tags).length, updatedAt: time };
            }
        });

        const calendarChanges = CalendarJournal ? CalendarJournal.onDiarySaved(doc, id, existing, time) : [];
        return { id: id, changed: true, calendarChanges };
    }

    function deleteDiaryEntry(doc, id) {
        const diary = ensureDiary(doc);
        if (!diary.entries[id] || diary.entries[id].deleted) return false;
        diary.entries[id] = { deleted: true, updatedAt: nextTimestamp() };
        return true;
    }

    function trashDiaryEntry(doc, id) {
        const entry = ensureDiary(doc).entries[id];
        if (!entry || entry.deleted) return { id, changed: false };
        if (NativeDiary && NativeDiary.detailsForEntry(entry).trashedAt) return { id, changed: false };
        return saveDiaryEntry(doc, { ...entry, id, details: { trashedAt: Date.now() } });
    }
    function restoreDiaryEntry(doc, id) {
        const entry = ensureDiary(doc).entries[id];
        if (!entry || entry.deleted) return { id, changed: false };
        return saveDiaryEntry(doc, { ...entry, id, details: { trashedAt: 0 } });
    }
    function permanentlyDeleteDiaryEntry(doc, id) {
        const diary = ensureDiary(doc);
        for (const entryId of Object.keys(diary.entries)) {
            const entry = diary.entries[entryId];
            if (entry && !entry.deleted && NativeDiary && NativeDiary.detailsForEntry(entry).revisionOf === id) deleteDiaryEntry(doc, entryId);
        }
        return deleteDiaryEntry(doc, id);
    }
    function saveTemplate(doc, entry) {
        return saveDiaryEntry(doc, { ...entry, details: { ...(entry.details || {}), template: true, draft: false } });
    }
    function revisionFromSnapshot(doc, parentId, snapshot) {
        if (!snapshot || snapshot.deleted || !NativeDiary) return { id: null, changed: false };
        const current = NativeDiary.normalizeEntry(snapshot);
        if (current.details && current.details.revisionOf) return { id: null, changed: false };
        const id = 'diary_revision_' + parentId + '_' + (Number(snapshot.updatedAt) || 0);
        const diary = ensureDiary(doc);
        if (diary.entries[id]) return { id, changed: false };
        const stamp = nextTimestamp();
        const details = { ...NativeDiary.detailsForEntry(current), revisionOf: parentId, revisionAt: stamp };
        const detailsClocks = { ...(current.detailsClocks || {}), 'details.revisionOf': stamp, 'details.revisionAt': stamp };
        diary.entries[id] = NativeDiary.normalizeEntry({ ...current, details, detailsClocks, updatedAt: stamp });
        return { id, changed: true };
    }
    function saveDiaryRevision(doc, id) { return revisionFromSnapshot(doc, id, ensureDiary(doc).entries[id]); }
    function listDiaryRevisions(doc, id) {
        return listAllDiaryEntries(doc).filter(entry => entry.details && entry.details.revisionOf === id && !entry.details.trashedAt)
            .sort((a, b) => Number(b.details.revisionAt) - Number(a.details.revisionAt));
    }
    function saveDiaryEntryWithHistory(doc, entry) {
        const existing = entry.id && ensureDiary(doc).entries[entry.id];
        const before = existing && !existing.deleted ? JSON.parse(JSON.stringify(existing)) : null;
        const result = saveDiaryEntry(doc, entry);
        if (result.changed && before) result.revisionId = revisionFromSnapshot(doc, result.id, before).id;
        return result;
    }
    function restoreDiaryRevision(doc, revisionId) {
        const revision = ensureDiary(doc).entries[revisionId];
        if (!revision || revision.deleted || !NativeDiary) return { id: null, changed: false };
        const details = NativeDiary.detailsForEntry(revision), parentId = details.revisionOf;
        const parent = parentId && ensureDiary(doc).entries[parentId];
        if (!parent || parent.deleted) throw new Error(T('原日记已永久删除'));
        return saveDiaryEntryWithHistory(doc, { ...revision, id: parentId,
            details: { ...details, revisionOf: null, revisionAt: 0, trashedAt: 0 } });
    }

    function saveDiaryCategory(doc, category) {
        const diary = ensureDiary(doc);
        const id = category.id || ('cat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
        const name = toText(category.name).trim().slice(0, 20);
        if (!name) return null;

        const existing = diary.categories[id];
        if (existing && !existing.deleted &&
            existing.name === name &&
            existing.color === toText(category.color)) {
            return { id: id, changed: false };
        }

        diary.categories[id] = {
            name: name,
            color: toText(category.color),
            order: Number(category.order) || Object.keys(diary.categories).length,
            updatedAt: nextTimestamp()
        };
        return { id: id, changed: true };
    }

    function deleteDiaryCategory(doc, id) {
        const diary = ensureDiary(doc);
        if (!diary.categories[id] || diary.categories[id].deleted) return false;
        const time = nextTimestamp();
        diary.categories[id] = { deleted: true, updatedAt: time };

        // 属于这个类别的日记改成"未分类"，否则会指向一个不存在的类别
        Object.keys(diary.entries).forEach(function (entryId) {
            const entry = diary.entries[entryId];
            if (entry && !entry.deleted && entry.category === id) {
                entry.category = '';
                entry.updatedAt = time;
            }
        });
        return true;
    }

    function deleteDiaryTag(doc, name) {
        const diary = ensureDiary(doc);
        const tagName = canonicalDiaryTag(diary, name);
        if (!tagName || (Object.prototype.hasOwnProperty.call(diary.tags, tagName) && diary.tags[tagName].deleted)) return false;
        if (!Object.prototype.hasOwnProperty.call(diary.tags, tagName) && !Object.values(diary.entries).some(function (entry) {
            return entry && !entry.deleted && canonicalDiaryTags(diary, entry.tags).indexOf(tagName) >= 0;
        })) return false;
        const time = nextTimestamp();
        Object.defineProperty(diary.tags, tagName, { value: { deleted: true, updatedAt: time }, enumerable: true, configurable: true, writable: true });

        Object.keys(diary.entries).forEach(function (entryId) {
            const entry = diary.entries[entryId];
            if (entry && !entry.deleted && canonicalDiaryTags(diary, entry.tags).indexOf(tagName) >= 0) {
                entry.tags = canonicalDiaryTags(diary, entry.tags).filter(function (t) { return t !== tagName; });
                entry.updatedAt = time;
            }
        });
        return true;
    }

    /** 各筛选条件下未完成的条数，用于界面上显示徽标 */
    function countTodos(items) {
        const result = { all: 0, urgent: 0, important: 0, done: 0 };
        (items || []).forEach(function (item) {
            if (item.done) { result.done++; return; }
            result.all++;
            if (item.urgent) result.urgent++;
            if (item.important) result.important++;
        });
        return result;
    }

    /**
     * 对比新旧界面数据，把差异写回同步文档。
     * 只有真正变化的条目才更新 updatedAt，避免"点开没改也算改过"把别人的新数据顶掉。
     * 返回是否有实际改动。
     */
    function applyLegacyChanges(doc, legacyTables, customTags, timestamp) {
        const time = Number(timestamp) || nextTimestamp();
        let changed = false;

        const seenTables = Object.create(null);

        Object.keys(legacyTables || {}).forEach(function (tableId, tableIndex) {
            const legacy = legacyTables[tableId];
            if (!isPlainObject(legacy)) return;
            // Missing metadata on an old client is unknown, never a deletion.
            if (legacy.calendarMetadata) {
                if (!CalendarNative) throw new Error(T('日历记录信息模块未加载，未保存'));
                const merged = CalendarNative.mergeLedgers(doc.calendarMetadata, { [tableId]: legacy.calendarMetadata });
                if (stableStringify(merged) !== stableStringify(doc.calendarMetadata)) { doc.calendarMetadata = merged; changed = true; }
            }
            seenTables[tableId] = true;

            let table = doc.tables[tableId];
            if (!table || table.deleted) {
                table = { name: '', order: tableIndex, updatedAt: time, days: {}, dayTodos: {}, todos: {} };
                doc.tables[tableId] = table;
                changed = true;
            }

            const name = toText(legacy.name) || '未命名表格';
            if (table.name !== name || table.order !== tableIndex) {
                table.name = name;
                table.order = tableIndex;
                table.updatedAt = time;
                changed = true;
            }

            if (typeof legacy.archived === 'boolean' &&
                (!table.archive || table.archive.archived !== legacy.archived)) {
                table.archive = { archived: legacy.archived, updatedAt: time };
                changed = true;
            }

            // 所属表格：界面上没有这个字段（旧客户端）时保持原样。
            const book = tableBookValue(legacy.book);
            if (book && (!table.book || table.book.id !== book.id || table.book.name !== book.name)) {
                table.book = { id: book.id, name: book.name, updatedAt: time };
                changed = true;
            }

            // 日期格子
            const seenDays = Object.create(null);
            Object.keys(legacy.data || {}).forEach(function (dateKey) {
                const value = legacy.data[dateKey];
                if (!isPlainObject(value)) return;
                seenDays[dateKey] = true;

                const next = {
                    color: toText(value.color),
                    text: toText(value.text),
                    tags: normalizeTagArray(value.tags)
                };
                const current = table.days[dateKey];
                const same = current && !current.deleted &&
                    current.color === next.color &&
                    current.text === next.text &&
                    stableStringify(current.tags || []) === stableStringify(next.tags);
                if (!same) {
                    next.updatedAt = time;
                    table.days[dateKey] = next;
                    changed = true;
                }
            });
            Object.keys(table.days).forEach(function (dateKey) {
                if (!seenDays[dateKey] && !table.days[dateKey].deleted) {
                    table.days[dateKey] = { deleted: true, updatedAt: time };
                    changed = true;
                }
            });

            // 带日期的待办
            const seenDayTodoDates = Object.create(null);
            Object.keys(legacy.todoData || {}).forEach(function (dateKey) {
                seenDayTodoDates[dateKey] = true;
                if (!table.dayTodos[dateKey]) table.dayTodos[dateKey] = {};
                if (syncTodoMap(table.dayTodos[dateKey], legacy.todoData[dateKey], time)) changed = true;
            });
            Object.keys(table.dayTodos).forEach(function (dateKey) {
                if (seenDayTodoDates[dateKey]) return;
                if (syncTodoMap(table.dayTodos[dateKey], [], time)) changed = true;
            });

            // 不带日期的普通待办
            if (syncTodoMap(table.todos, legacy.todos, time)) changed = true;
        });

        Object.keys(doc.tables).forEach(function (tableId) {
            if (!seenTables[tableId] && !doc.tables[tableId].deleted) {
                doc.tables[tableId] = { deleted: true, updatedAt: time };
                changed = true;
            }
        });

        // 标签
        const tagList = normalizeTagArray(customTags);
        const seenTags = Object.create(null);
        tagList.forEach(function (name, index) {
            seenTags[name] = true;
            const current = doc.tags[name];
            if (!current || current.deleted || current.order !== index) {
                doc.tags[name] = { order: index, updatedAt: time };
                changed = true;
            }
        });
        Object.keys(doc.tags).forEach(function (name) {
            if (!seenTags[name] && !doc.tags[name].deleted) {
                doc.tags[name] = { deleted: true, updatedAt: time };
                changed = true;
            }
        });

        if (CalendarJournal) {
            const projected = CalendarJournal.reconcileDoc(doc);
            changed = changed || projected.length > 0 || projected.diaryChanged;
        }
        return changed;
    }

    /** 把界面上的待办数组同步进文档里的待办映射，返回是否有改动 */
    function syncTodoMap(target, list, time) {
        let changed = false;
        const seen = Object.create(null);

        (Array.isArray(list) ? list : []).forEach(function (item, index) {
            if (!isPlainObject(item)) return;
            const text = toText(item.text).trim();
            if (!text) return;
            const id = item.id || createTodoId();
            seen[id] = true;

            const createdAt = resolveCreatedAt(item.createdAt, id);
            const current = target[id];
            const notes = mergeTodoNotes(current, {...todoNotes(item, time)});
            const same = current && !current.deleted &&
                current.text === text &&
                stableStringify(todoNotes(current,current.updatedAt)) === stableStringify(notes) &&
                stableStringify(normalizeTodoImages(current)) === stableStringify(normalizeTodoImages(item)) &&
                Boolean(current.done) === Boolean(item.done) &&
                Boolean(current.urgent) === Boolean(item.urgent) &&
                Boolean(current.important) === Boolean(item.important) &&
                resolveCreatedAt(current.createdAt, id) === createdAt &&
                Number(current.order) === index;
            if (!same) {
                target[id] = {
                    text: text,
                    ...notes,
                    ...normalizeTodoImages(item),
                    done: Boolean(item.done),
                    urgent: Boolean(item.urgent),
                    important: Boolean(item.important),
                    createdAt: createdAt,
                    order: index,
                    updatedAt: time
                };
                changed = true;
            }
        });

        Object.keys(target).forEach(function (id) {
            if (!seen[id] && !target[id].deleted) {
                target[id] = { deleted: true, updatedAt: time };
                changed = true;
            }
        });

        return changed;
    }

    function readCellMetadata(doc, tableId, date) {
        if (!CalendarNative) throw new Error(T('日历记录信息模块未加载'));
        return CalendarNative.read(doc, tableId, date);
    }
    function saveCellMetadata(doc, tableId, date, patch) {
        if (!CalendarNative) throw new Error(T('日历记录信息模块未加载'));
        observeTimestamp(CalendarNative.maxClock(doc, tableId, date));
        return CalendarNative.save(doc, tableId, date, patch, nextTimestamp());
    }
    function addCellMetadataSource(doc, tableId, date, source, options) {
        if (!CalendarNative) throw new Error(T('日历记录信息模块未加载'));
        observeTimestamp(CalendarNative.maxClock(doc, tableId, date));
        return CalendarNative.addSource(doc, tableId, date, source, options, nextTimestamp());
    }

    return {
        DOC_VERSION: DOC_VERSION,
        TOMBSTONE_TTL_MS: TOMBSTONE_TTL_MS,
        createEmptyDoc: createEmptyDoc,
        normalizeDoc: normalizeDoc,
        mergeDocs: mergeDocs,
        purgeTombstones: purgeTombstones,
        docFromLegacy: docFromLegacy,
        docToLegacy: docToLegacy,
        applyLegacyChanges: applyLegacyChanges,
        stableStringify: stableStringify,
        enablePrivateCaches: enablePrivateCaches,
        normalizeTagArray: normalizeTagArray,
        nextTimestamp: nextTimestamp,
        observeTimestamp: observeTimestamp,
        resetClock: resetClock,
        readCacheStats: () => ({ entries: diaryReadCache.size, estimatedBytes: diaryReadCacheBytes, maxBytes: DIARY_READ_CACHE_BYTES, maxEntries: DIARY_READ_CACHE_ENTRIES, hits: diaryCacheHits, misses: diaryCacheMisses }),
        createTodoId: createTodoId,
        createdAtFromId: createdAtFromId,
        TODO_FILTERS: TODO_FILTERS,
        TODO_SORTS: TODO_SORTS,
        arrangeTodos: arrangeTodos,
        countTodos: countTodos,
        parseDateKey: parseDateKey,
        readCellMetadata, saveCellMetadata, addCellMetadataSource,

        // 日记
        createDiaryId: createDiaryId,
        listDiaryEntries: listDiaryEntries,
        listAllDiaryEntries: listAllDiaryEntries,
        isDiaryEvent: isDiaryEvent,
        isDiaryEventType: isDiaryEventType,
        isEvent: isDiaryEvent,
        isEventType: isDiaryEventType,
        listTemplates: listTemplates,
        listDrafts: listDrafts,
        listDiaryCategories: listDiaryCategories,
        listDiaryTags: listDiaryTags,
        canonicalDiaryTag, canonicalDiaryTags, mergeDiaryTags,
        searchDiary: searchDiary,
        findOnThisDay: findOnThisDay,
        diaryDateSet: diaryDateSet,
        diaryDateCounts: diaryDateCounts,
        listDiaryEntriesForDate,
        badgeCacheStats: () => ({ entries: diaryBadgeLru.size, estimatedBytes: diaryBadgeCacheBytes, maxBytes: DIARY_BADGE_CACHE_BYTES, maxEntries: DIARY_BADGE_CACHE_ENTRIES }),
        collectDiaryImages: collectDiaryImages,
        collectCellSourceEntries,
        saveDiaryEntry: saveDiaryEntry,
        saveDiaryEntryWithHistory: saveDiaryEntryWithHistory,
        saveDiaryRevision: saveDiaryRevision,
        listDiaryRevisions: listDiaryRevisions,
        restoreDiaryRevision: restoreDiaryRevision,
        trashDiaryEntry: trashDiaryEntry,
        restoreDiaryEntry: restoreDiaryEntry,
        permanentlyDeleteDiaryEntry: permanentlyDeleteDiaryEntry,
        saveTemplate: saveTemplate,
        deleteDiaryEntry: deleteDiaryEntry,
        saveDiaryCategory: saveDiaryCategory,
        deleteDiaryCategory: deleteDiaryCategory,
        deleteDiaryTag: deleteDiaryTag,

        // 上传用量
        recordUpload: recordUpload,
        uploadUsage: uploadUsage,
        normalizeTodoImages: normalizeTodoImages,
        collectTodoImages: collectTodoImages,
        TODO_IMAGE_LIMIT: TODO_IMAGE_LIMIT,
        resetUsage: resetUsage,
        getUsageAnchor: getUsageAnchor,
        setUsageAnchor: setUsageAnchor,
        currentUsageCycle: currentUsageCycle,
        daysUntilUsageReset: daysUntilUsageReset,
        DEFAULT_USAGE_ANCHOR: DEFAULT_USAGE_ANCHOR,
        USAGE_CYCLE_DAYS: USAGE_CYCLE_DAYS
    };
});
