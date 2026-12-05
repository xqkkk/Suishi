/* Native journal events. Each event/type is its own legacy-compatible diary entry. */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryEvents = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const KINDS = ['number', 'choice', 'location', 'interval', 'counter', 'text', 'composite', 'unknown'];
    const SOURCE_KINDS = { 1: 'number', 4: 'choice', 5: 'location' };
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const model = () => root.CalendarSyncModel || (typeof require === 'function' ? require('./sync-model') : null);
    const native = () => root.ChronicleDiaryNative || (typeof require === 'function' ? require('./diary-native') : null);
    const I18N = () => globalThis.ChronicleI18n || require('./i18n.js');
    const T = (text, params, context) => I18N().t(text, params, context);
    function json(value, depth = 0) {
        if (depth > 80) throw new TypeError(T('事件数据嵌套过深'));
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        if (Array.isArray(value)) return value.map(item => json(item, depth + 1));
        if (object(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
            return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item, depth + 1)]));
        }
        throw new TypeError(T('事件数据必须是有效 JSON'));
    }
    function string(value, fallback = '') {
        if (value === undefined || value === null) return fallback;
        if (typeof value !== 'string') throw new TypeError(T('事件文本字段必须是字符串'));
        return value;
    }
    function identifier(value, nullable = false) {
        if ((value === null || value === undefined || value === '') && nullable) return null;
        if (typeof value === 'number') {
            if (!Number.isSafeInteger(value)) throw new RangeError(T('事件标识已超出安全整数范围，请从原始 JSON 无损解析'));
            return String(value);
        }
        if (typeof value !== 'string' || !value.trim()) throw new TypeError(T('事件标识不能为空'));
        return value;
    }
    function number(value, nullable = true) {
        if ((value === null || value === undefined) && nullable) return null;
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(T('事件数值必须是有限数字'));
        return value;
    }
    function timestamp(value) {
        const result = number(value);
        if (result !== null && (!Number.isSafeInteger(result) || result < 0)) throw new TypeError(T('事件时间必须是非负毫秒整数'));
        return result;
    }
    function kindForSourceType(type) { return SOURCE_KINDS[type] || 'unknown'; }
    // Tokenize only outside JSON strings. Unsafe integer tokens are quoted BEFORE
    // JSON.parse can round them; string contents, escape sequences and raw JSON
    // columns are untouched. Decimal measurements keep their IEEE-754 value.
    function parseLosslessJson(text) {
        if (typeof text !== 'string') throw new TypeError(T('需要原始 JSON 文本'));
        let output = '', i = 0;
        while (i < text.length) {
            const start = i;
            if (text[i] === '"') {
                i++;
                while (i < text.length) {
                    if (text[i] === '\\') { i += 2; continue; }
                    if (text[i++] === '"') break;
                }
                output += text.slice(start, i); continue;
            }
            if (text[i] === '-' || /[0-9]/.test(text[i])) {
                const token = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
                if (token) {
                    const raw = token[0]; i += raw.length;
                    let unsafe = false;
                    if (!/[.eE]/.test(raw)) unsafe = BigInt(raw) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(raw) < BigInt(Number.MIN_SAFE_INTEGER);
                    else unsafe = Number.isInteger(Number(raw)) && !Number.isSafeInteger(Number(raw));
                    output += unsafe ? JSON.stringify(raw) : raw; continue;
                }
            }
            output += text[i++];
        }
        const result = JSON.parse(output); json(result); return result;
    }
    function normalizeEvent(input = {}) {
        if (!object(input)) throw new TypeError(T('事件内容必须是对象'));
        const result = { version: 1, typeId: null, kind: 'unknown', value: null, valueText: '', unit: '',
            optionIds: [], optionLabels: [], startedAt: null, endedAt: null, location: null,
            linkedDiaryId: null, sourceType: null, ...json(input) };
        result.typeId = identifier(result.typeId, true);
        result.kind = string(result.kind, 'unknown') || 'unknown';
        result.value = number(result.value); result.valueText = string(result.valueText); result.unit = string(result.unit);
        if (!Array.isArray(result.optionIds) || !Array.isArray(result.optionLabels)) throw new TypeError(T('事件选项必须是数组'));
        result.optionIds = result.optionIds.map(value => identifier(value));
        result.optionLabels = result.optionLabels.map(value => string(value));
        result.startedAt = timestamp(result.startedAt); result.endedAt = timestamp(result.endedAt);
        result.linkedDiaryId = identifier(result.linkedDiaryId, true);
        if (result.location !== null && !object(result.location)) throw new TypeError(T('事件地点必须是对象或空值'));
        result.sourceType = number(result.sourceType);
        return result;
    }
    function normalizeEventType(input = {}) {
        if (!object(input)) throw new TypeError(T('事件类型必须是对象'));
        const result = { version: 1, name: '', kind: 'unknown', unit: '', cumulative: false, options: [],
            startLabel: '', endLabel: '', period: null, category: '', color: null, archived: false, sourceType: null, ...json(input) };
        for (const field of ['name', 'kind', 'unit', 'startLabel', 'endLabel', 'category']) result[field] = string(result[field]);
        if (!result.kind) result.kind = 'unknown';
        if (typeof result.cumulative !== 'boolean' || typeof result.archived !== 'boolean') throw new TypeError(T('事件类型开关必须是布尔值'));
        if (!Array.isArray(result.options)) throw new TypeError(T('选项定义必须是数组'));
        const seen = new Set();
        result.options = result.options.map(option => {
            if (!object(option)) throw new TypeError(T('选项定义必须是对象'));
            const normalized = { ...json(option), id: identifier(option.id ?? option.enumId), label: string(option.label ?? option.name) };
            if (seen.has(normalized.id)) throw new TypeError(T('选项标识重复，请检查选项列表'));
            seen.add(normalized.id); return normalized;
        });
        result.sourceType = number(result.sourceType);
        return result;
    }
    function details(entry) { return native() ? native().detailsForEntry(entry) : entry?.details || {}; }
    function isEvent(entry) { return Boolean(entry && !entry.deleted && details(entry).recordKind === 'event'); }
    function isEventType(entry) { return Boolean(entry && !entry.deleted && details(entry).recordKind === 'event-type'); }
    function readEvent(entry) { return normalizeEvent(details(entry).event || {}); }
    function readEventType(entry) { return normalizeEventType(details(entry).eventType || {}); }
    function listEvents(doc, options = {}) {
        return model().listDiaryEntries(doc, { ...options, includeEvents: true, includeEventTypes: false }).filter(isEvent)
            .filter(entry => !options.typeId || readEvent(entry).typeId === String(options.typeId))
            .filter(entry => !options.linkedDiaryId || readEvent(entry).linkedDiaryId === String(options.linkedDiaryId))
            .filter(entry => !Number.isFinite(options.from) || (details(entry).occurredAt ?? entry.createdAt) >= options.from)
            .filter(entry => !Number.isFinite(options.to) || (details(entry).occurredAt ?? entry.createdAt) <= options.to);
    }
    function listEventTypes(doc, options = {}) {
        return model().listDiaryEntries(doc, { ...options, includeEvents: false, includeEventTypes: true }).filter(isEventType)
            .filter(entry => options.includeArchived || !readEventType(entry).archived)
            .sort((a, b) => (readEventType(a).order || 0) - (readEventType(b).order || 0) || a.id.localeCompare(b.id));
    }
    function getEventType(doc, id) {
        const raw = doc?.diary?.entries?.[String(id)];
        if (!raw || raw.deleted) return null;
        const entry = native() ? native().normalizeEntry(raw) : raw, d = entry.details || {};
        if (d.recordKind !== 'event-type' || d.trashedAt || d.template || d.draft || d.revisionOf) return null;
        return { id: String(id), ...entry };
    }
    function currentEntry(doc, id) { return id && doc.diary?.entries?.[id] && !doc.diary.entries[id].deleted ? doc.diary.entries[id] : null; }
    function saveEvent(doc, input = {}) {
        const old = currentEntry(doc, input.id), oldDetails = old ? details(old) : native().createDetails({ now: input.now, timeZone: input.timeZone, device: input.device });
        const descriptor = { ...(old ? readEvent(old) : {}), ...(input.event || input.details?.event || {}) };
        const event = normalizeEvent({ ...descriptor, ...(input.typeId !== undefined ? { typeId: input.typeId } : {}) });
        const typeEntry = event.typeId && getEventType(doc, event.typeId), type = typeEntry && readEventType(typeEntry);
        if (!old && type) { if (event.kind === 'unknown') event.kind = type.kind; if (!event.unit) event.unit = type.unit; }
        const nextDetails = { ...oldDetails, ...(input.details || {}), recordKind: 'event', event };
        const title = input.title !== undefined ? string(input.title) : old?.title || type?.name || '事件记录';
        if (title.trim().length > 120) throw new RangeError(T('事件标题超过120字，未保存'));
        const next = { ...(old || {}), ...input, title, content: input.content ?? old?.content ?? '',
            date: input.date || old?.date || native().dateKeyForTimestamp(nextDetails.occurredAt, nextDetails.timeZone), details: nextDetails };
        return model().saveDiaryEntryWithHistory(doc, next);
    }
    function saveEventType(doc, input = {}) {
        const old = currentEntry(doc, input.id), oldDetails = old ? details(old) : native().createDetails({ now: input.now, timeZone: input.timeZone, device: input.device });
        const eventType = normalizeEventType({ ...(old ? readEventType(old) : {}), ...(input.eventType || input.details?.eventType || {}) });
        if (!eventType.name.trim()) throw new TypeError(T('请填写事件类型名称'));
        if (eventType.name.trim().length > 120) throw new RangeError(T('事件类型名称超过120字，未保存'));
        const nextDetails = { ...oldDetails, ...(input.details || {}), recordKind: 'event-type', eventType };
        return model().saveDiaryEntryWithHistory(doc, { ...(old || {}), ...input, title: eventType.name,
            content: input.content ?? old?.content ?? '', date: input.date || old?.date || native().dateKeyForTimestamp(nextDetails.occurredAt, nextDetails.timeZone), details: nextDetails });
    }
    function archiveEventType(doc, id, archived = true) {
        const entry = currentEntry(doc, id); if (!entry || !isEventType(entry)) return { id, changed: false };
        return saveEventType(doc, { id, eventType: { ...readEventType(entry), archived: Boolean(archived) } });
    }
    function typeDescriptor(typeOrDoc, event) {
        if (typeOrDoc?.diary) { const entry = getEventType(typeOrDoc, event.typeId); return entry && readEventType(entry); }
        if (typeOrDoc?.details) return readEventType(typeOrDoc);
        return typeOrDoc || null;
    }
    function summarizeEvent(entry, typeOrDoc) {
        const event = readEvent(entry), type = typeDescriptor(typeOrDoc, event), unit = event.unit || type?.unit || '';
        if (event.kind === 'choice') {
            const labels = event.optionIds.map((id, index) => event.optionLabels[index] || type?.options?.find(option => String(option.id) === id)?.label || T('未命名选项'));
            // 只有一项时不用语言模块连接：没先载入 i18n.js 的页面（见 diary-events.test.js）照样能用。
            return (labels.length > 1 ? I18N().list(labels) : labels[0]) || T('未选择');
        }
        if (event.kind === 'location') return event.location?.name || event.location?.address || event.location?.city || T('位置记录');
        if (event.kind === 'interval') {
            if (event.startedAt !== null && event.endedAt !== null && event.endedAt >= event.startedAt) return T('{n} 分钟', { n: String((event.endedAt - event.startedAt) / 60000) });
            return event.startedAt !== null ? T('进行中') : T('未记录起止时间');
        }
        if (event.valueText) return event.valueText + unit;
        if (event.value !== null) return String(event.value) + unit;
        return event.text || entry.title || type?.name || T('事件记录', null, 'event-summary');
    }
    function statistics(entries, options = {}) {
        const groups = new Map();
        for (const entry of entries || []) {
            if (!isEvent(entry)) continue;
            const d = details(entry), time = d.occurredAt ?? entry.createdAt;
            if (d.trashedAt || d.revisionOf || d.draft || d.template || (!options.includeHidden && d.hidden) ||
                (Number.isFinite(options.from) && time < options.from) || (Number.isFinite(options.to) && time > options.to)) continue;
            const event = readEvent(entry); if (options.typeId && event.typeId !== String(options.typeId)) continue;
            const key = JSON.stringify([event.typeId, event.kind, event.unit]);
            if (!groups.has(key)) groups.set(key, { typeId: event.typeId, kind: event.kind, unit: event.unit, count: 0, numericCount: 0,
                sum: 0, min: null, max: null, mean: null, durationMs: 0, intervalCount: 0, ongoingCount: 0, invalidIntervalCount: 0, linkedCount: 0, choices: [] });
            const group = groups.get(key); group.count++; if (event.linkedDiaryId) group.linkedCount++;
            if (['number', 'counter'].includes(event.kind) && event.value !== null) {
                group.numericCount++; group.sum += event.value; group.min = group.min === null ? event.value : Math.min(group.min, event.value); group.max = group.max === null ? event.value : Math.max(group.max, event.value);
            }
            if (event.kind === 'choice') for (const [index, id] of event.optionIds.entries()) {
                let choice = group.choices.find(item => item.id === id);
                if (!choice) { const type = typeDescriptor(options.doc, event); choice = { id, label: event.optionLabels[index] || type?.options?.find(option => String(option.id) === id)?.label || '', count: 0 }; group.choices.push(choice); }
                choice.count++;
            }
            if (event.kind === 'interval' && event.startedAt !== null) {
                if (event.endedAt === null) group.ongoingCount++;
                else if (event.endedAt < event.startedAt) group.invalidIntervalCount++;
                else { group.intervalCount++; group.durationMs += event.endedAt - event.startedAt; }
            }
        }
        return [...groups.values()].map(group => ({ ...group, mean: group.numericCount ? group.sum / group.numericCount : null,
            choices: group.choices.sort((a, b) => a.id.localeCompare(b.id)) }));
    }
    return { KINDS, kindForSourceType, parseLosslessJson, identifier, normalizeEvent, normalizeEventType,
        isEvent, isEventType, readEvent, readEventType, listEvents, listEventTypes, getEventType,
        saveEvent, saveEventType, archiveEventType, summarizeEvent, statistics };
});
