/* Explicit calendar-cell ↔ journal links. No imported entry is linked implicitly. */
(function (root, factory) {
    let Native = root && root.ChronicleDiaryNative;
    if (!Native && typeof require === 'function') Native = require('./diary-native');
    const api = factory(Native, () => root && root.CalendarSyncModel || (typeof require === 'function' ? require('./sync-model') : null));
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleCalendarJournal = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Native, getModel) {
    'use strict';
    // 界面文字的翻译（见 shared/i18n.js）。没有语言模块的环境（如后台同步线程）按中文原文显示。
    const T = (text, params, context) => {
        let translator = typeof globalThis !== 'undefined' ? globalThis.ChronicleI18n : null;
        if (!translator && typeof require === 'function') { try { translator = require('./i18n.js'); } catch (_) { translator = null; } }
        return translator ? translator.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
    const clock = value => Number.isFinite(value) && value > 0 ? value : 0;
    const copy = value => JSON.parse(JSON.stringify(value));
    const LINK = 'details.calendarLink', TEXT = 'details.calendarText', CELL_TEXT = 'details.calendarCellText';
    function dateKey(value) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value || ''));
        if (!match) return '';
        const [year, month, day] = match.slice(1).map(Number), date = new Date(Date.UTC(year, month - 1, day));
        return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? year + '-' + month + '-' + day : '';
    }
    function linkValue(details) {
        const value = details && details.calendarLink;
        if (!object(value) || value.version !== 1 || typeof value.tableId !== 'string' || !value.tableId ||
            ['__proto__', 'constructor', 'prototype'].includes(value.tableId) || !dateKey(value.dateKey) || typeof value.active !== 'boolean') return null;
        const result = { version: 1, tableId: value.tableId, dateKey: dateKey(value.dateKey), active: value.active };
        const snapshot = value.calendarSnapshot;
        if (object(snapshot) && typeof snapshot.text === 'string' && Number.isFinite(snapshot.updatedAt) && snapshot.updatedAt >= 0) {
            result.calendarSnapshot = { text: snapshot.text, updatedAt: snapshot.updatedAt, calendarTextClock: clock(snapshot.calendarTextClock) };
        }
        return result;
    }
    function textValue(details, field = 'calendarText') {
        const value = details && details[field];
        return object(value) && value.version === 1 && typeof value.text === 'string' ? value.text : null;
    }
    function independentText(details, clocks) {
        const link = linkValue(details), snapshot = link?.calendarSnapshot;
        if (!snapshot) return null;
        const cutoff = Math.max(snapshot.updatedAt, snapshot.calendarTextClock);
        const text = textValue(details, 'calendarCellText'), time = clock(clocks?.[CELL_TEXT]);
        // Equal-clock text here is already known at disconnect. The explicit
        // snapshot wins; only a newer real calendar text operation supersedes it.
        return text !== null && time > cutoff ? { text, time } : { text: snapshot.text, time: cutoff };
    }
    function eligible(entry) {
        const details = entry?.details || {};
        return Boolean(entry && !entry.deleted && !details.hidden && !details.trashedAt && !details.template && !details.draft &&
            !details.revisionOf && !['event', 'event-type'].includes(details.recordKind));
    }
    function stableId(tableId, date) {
        const normalized = dateKey(date);
        if (typeof tableId !== 'string' || !tableId || ['__proto__', 'constructor', 'prototype'].includes(tableId) || !normalized) throw new TypeError(T('无效的日历或日期'));
        return 'calendar-journal_' + encodeURIComponent(tableId) + '_' + normalized;
    }
    function tableFor(doc, link) { const table = own(doc?.tables, link.tableId) && doc.tables[link.tableId]; return table && !table.deleted ? table : null; }
    function cellKey(table, date) {
        if (own(table?.days, date)) return date;
        return Object.keys(table?.days || {}).sort().find(key => dateKey(key) === date) || date;
    }
    function cellFor(doc, link) { const table = tableFor(doc, link); return table && table.days && table.days[cellKey(table, link.dateKey)]; }
    function rawSnapshot(entry) {
        const parsed = Native.unpackContent(entry?.content || '');
        // The content's own carrier is the edit baseline. Direct fields may
        // already contain a newer merged version from an older native client.
        return { body: parsed.body, details: parsed.details || entry?.details || {}, clocks: parsed.details ? parsed.clocks : entry?.detailsClocks || {} };
    }
    function newerText(left, right) {
        if (!right) return left;
        if (!left || right.time > left.time || right.time === left.time && JSON.stringify({ text: right.text, version: 1 }) > JSON.stringify({ text: left.text, version: 1 })) return right;
        return left;
    }
    function rewrite(entry, patch, clocks, body) {
        const next = { ...entry, details: { ...(entry.details || {}), ...patch }, detailsClocks: { ...(entry.detailsClocks || {}), ...clocks } };
        if (body !== undefined) next.content = Native.replaceBody(entry.content || '', body);
        return Native.normalizeEntry(next);
    }
    function calendarSnapshot(doc, entry, link) {
        const cell = cellFor(doc, link);
        return { text: cell && !cell.deleted ? String(cell.text || '') : '', updatedAt: clock(cell?.updatedAt),
            calendarTextClock: clock(entry.detailsClocks?.[CELL_TEXT]) };
    }
    function deactivate(entry, time, doc) {
        const link = linkValue(entry.details);
        if (!link?.active) return entry;
        return rewrite(entry, { calendarLink: { ...link, active: false, calendarSnapshot: calendarSnapshot(doc, entry, link) } },
            { [LINK]: Math.max(clock(time), clock(entry.detailsClocks?.[LINK])) });
    }
    function invalidated(entry, link, doc) {
        if (entry.details?.revisionOf || entry.details?.template || entry.details?.draft || ['event', 'event-type'].includes(entry.details?.recordKind)) return false;
        return !eligible(entry) || dateKey(entry.date) !== link.dateKey || Boolean(doc.tables?.[link.tableId]?.deleted);
    }
    function invalidationTime(entry, doc, link) {
        return Math.max(clock(entry.updatedAt), clock(doc.tables?.[link.tableId]?.updatedAt), ...['hidden', 'trashedAt', 'occurredAt', 'timeZone'].map(field => clock(entry.detailsClocks?.['details.' + field])));
    }
    /** Mutates a normalized doc only. source retains pre-normalization carriers. */
    function reconcileDoc(doc, { source = doc, observeEdits = true } = {}) {
        const changes = [];
        Object.defineProperty(changes, 'diaryChanged', { value: false, writable: true });
        if (!Native || !object(doc?.diary?.entries)) return changes;
        for (const id of Object.keys(doc.diary.entries).sort()) {
            let entry = doc.diary.entries[id];
            if (!entry || entry.deleted) continue;
            const link = linkValue(entry.details);
            if (!link || entry.details?.revisionOf || entry.details?.template || entry.details?.draft || ['event', 'event-type'].includes(entry.details?.recordKind)) continue;
            if (link.active && invalidated(entry, link, doc)) { doc.diary.entries[id] = deactivate(entry, invalidationTime(entry, doc, link), doc); changes.diaryChanged = true; continue; }
            const canonical = textValue(entry.details);
            if (link.active && canonical === null || !link.active && !link.calendarSnapshot) continue;
            let winner = link.active ? { text: canonical, time: clock(entry.detailsClocks?.[TEXT]) } : independentText(entry.details, entry.detailsClocks);
            const oldCellText = textValue(entry.details, 'calendarCellText');
            let genuineCell = oldCellText === null ? null : { text: oldCellText, time: clock(entry.detailsClocks?.[CELL_TEXT]) };
            if (observeEdits) {
                const original = source.diary?.entries?.[id] || entry, baseline = rawSnapshot(original);
                const originalLink = linkValue(baseline.details);
                const priorText = originalLink?.active ? textValue(baseline.details) : independentText(baseline.details, baseline.clocks)?.text;
                if (originalLink && typeof priorText === 'string') {
                    if (link.active && originalLink.active && baseline.body !== priorText) winner = newerText(winner, { text: baseline.body, time: clock(original.updatedAt) });
                    const day = cellFor(source, originalLink);
                    if (day && (day.deleted ? '' : String(day.text || '')) !== priorText) {
                        const edit = { text: day.deleted ? '' : String(day.text || ''), time: clock(day.updatedAt) };
                        genuineCell = newerText(genuineCell, edit);
                        if (link.active) winner = newerText(winner, edit);
                    }
                }
            }
            if (genuineCell && (genuineCell.text !== oldCellText || genuineCell.time !== clock(entry.detailsClocks?.[CELL_TEXT]))) {
                entry = rewrite(entry, { calendarCellText: { version: 1, text: genuineCell.text } }, { [CELL_TEXT]: genuineCell.time });
                doc.diary.entries[id] = entry; changes.diaryChanged = true;
            }
            const currentBody = Native.visibleBody(entry.content || '');
            if (link.active && (winner.text !== canonical || winner.time !== clock(entry.detailsClocks?.[TEXT]) || currentBody !== winner.text)) {
                const patch = { calendarText: { version: 1, text: winner.text } }, clocks = { [TEXT]: winner.time };
                if (winner.time > clock(entry.detailsClocks?.['details.modifiedAt'])) { patch.modifiedAt = winner.time; clocks['details.modifiedAt'] = winner.time; }
                // Projection does not re-date category/title/image or color/tag
                // snapshots; their genuine user-edit clocks remain authoritative.
                entry = rewrite(entry, patch, clocks, winner.text); doc.diary.entries[id] = entry; changes.diaryChanged = true;
            }
            if (!link.active) winner = independentText(entry.details, entry.detailsClocks);
            const table = tableFor(doc, link);
            if (!table) continue;
            const key = cellKey(table, link.dateKey), previous = table.days?.[key];
            if ((!previous || previous.deleted) && !winner.text) continue;
            if (previous && !previous.deleted && String(previous.text || '') === winner.text) continue;
            if (!table.days) table.days = {};
            table.days[key] = { ...(previous && !previous.deleted ? previous : { color: '', tags: [], updatedAt: clock(previous?.updatedAt) }), text: winner.text };
            changes.push({ tableId: link.tableId, dateKey: key, text: winner.text });
        }
        return changes;
    }
    /** Prepare before committing the row: carrier validation cannot leave a half-save. */
    function prepareDiarySave(doc, entry, previous, time) {
        const link = linkValue(entry?.details);
        const oldLink = linkValue(previous?.details);
        if (oldLink?.active && link && !link.active && entry.details?.trashedAt && oldLink.tableId === link.tableId && oldLink.dateKey === link.dateKey) {
            // Disconnect before considering an edited journal body. The
            // calendar keeps its latest text, including a newer remote edit.
            return rewrite(entry, { calendarLink: { ...link, active: false, calendarSnapshot: calendarSnapshot(doc, previous, oldLink) } }, { [LINK]: time });
        }
        if (!link?.active || entry.details?.revisionOf || entry.details?.template || entry.details?.draft) return entry;
        if (invalidated(entry, link, doc)) return deactivate(entry, time, doc);
        const body = Native.visibleBody(entry.content || '');
        if (!previous || previous.deleted || body !== Native.visibleBody(previous.content || '')) {
            return rewrite(entry, { calendarText: { version: 1, text: body } }, { [TEXT]: time });
        }
        return entry;
    }
    function onDiarySaved(doc) { return reconcileDoc(doc, { observeEdits: false }); }
    function listForDate(doc, date) {
        const normalized = dateKey(date), Model = getModel();
        return !normalized ? [] : Model.listDiaryEntriesForDate ? Model.listDiaryEntriesForDate(doc, normalized) : Model.listDiaryEntries(doc, { includeEvents: false }).filter(entry => dateKey(entry.date) === normalized);
    }
    function getLink(doc, tableId, date) {
        const normalized = dateKey(date);
        if (!normalized || typeof tableId !== 'string' || !tableId || ['__proto__', 'constructor', 'prototype'].includes(tableId) || !doc?.diary?.entries) return null;
        const expected = stableId(tableId, normalized), entries = doc.diary.entries;
        function candidate(id) {
            const raw = entries[id];
            if (!raw || raw.deleted) return null;
            // Normal application docs already have native details. Only a true
            // match needs normalization/copy; never decode every journal here.
            const details = raw.details || Native.detailsForEntry(raw), possible = linkValue(details);
            if (!possible?.active || possible.tableId !== tableId || possible.dateKey !== normalized) return null;
            const entry = Native.normalizeEntry(raw), link = linkValue(entry.details);
            return link?.active && eligible(entry) && dateKey(entry.date) === normalized && tableFor(doc, link) ? { ...copy(entry), id } : null;
        }
        if (own(entries, expected)) return candidate(expected);
        for (const id of Object.keys(entries).sort()) { const found = candidate(id); if (found) return found; }
        return null;
    }
    function unlinkDetails(doc, entry, time = Date.now()) {
        const details = entry?.details || Native.detailsForEntry(entry), link = linkValue(details);
        if (!link?.active || !eligible({ ...entry, details })) return null;
        return { calendarLink: { ...link, active: false, calendarSnapshot: calendarSnapshot(doc, { ...entry, details }, link) }, trashedAt: clock(time) || Date.now() };
    }
    function unlinkEntry(doc, entryId) {
        const raw = doc.diary?.entries?.[entryId];
        if (!raw || raw.deleted) return { id: entryId || null, changed: false, calendarChanges: [] };
        const entry = Native.normalizeEntry(raw), patch = unlinkDetails(doc, entry, getModel().nextTimestamp());
        if (!patch) return { id: entryId, changed: false, calendarChanges: [] };
        return getModel().saveDiaryEntryWithHistory(doc, { ...entry, id: entryId, details: patch });
    }
    function setLinked(doc, options = {}) {
        const Model = getModel(), date = dateKey(options.dateKey), id = stableId(options.tableId, date);
        const previous = doc.diary?.entries?.[id], existing = previous && !previous.deleted ? Native.normalizeEntry(previous) : null;
        const link = { version: 1, tableId: options.tableId, dateKey: date, active: true };
        if (!options.enabled) {
            const active = getLink(doc, options.tableId, date);
            if (!active) return { id: existing ? id : null, changed: false, calendarChanges: [] };
            return unlinkEntry(doc, active.id);
        }
        const table = tableFor(doc, link);
        if (!table) throw new Error(T('该日历已删除，无法关联日记'));
        const restored = existing?.details?.trashedAt && linkValue(existing.details)?.tableId === options.tableId && linkValue(existing.details)?.dateKey === date
            ? { ...existing, details: { ...existing.details, trashedAt: 0 } } : existing;
        if (restored && !eligible(restored)) throw new Error(T('关联日记已隐藏或不可编辑，请先恢复后再关联'));
        if (existing && !linkValue(existing.details)) throw new Error(T('关联日记标识冲突，未修改已有记录'));
        const cell = cellFor(doc, link), text = options.text === undefined ? cell && !cell.deleted ? String(cell.text || '') : '' : options.text;
        if (typeof text !== 'string') throw new TypeError(T('日历正文必须是文本'));
        if (!existing && !text.trim()) throw new Error(T('请先填写日期格文字，再设为日记'));
        let details = existing ? {} : Native.createDetails();
        if (!existing && object(options.details)) details = { ...details, ...copy(options.details) };
        if (!existing || dateKey(existing.date) !== date) {
            const previousDetails = existing?.details || details;
            const parts = Native.dateTimeParts(previousDetails.occurredAt, previousDetails.timeZone);
            details.occurredAt = Native.timestampForDateTime(date, parts?.time || '12:00', previousDetails.timeZone, previousDetails.occurredAt);
        }
        const result = Model.saveDiaryEntryWithHistory(doc, { ...(existing || {}), id, date,
            title: existing ? existing.title : options.title === undefined ? date + ' · ' + table.name : String(options.title),
            content: Native.replaceBody(existing?.content || '', text),
            tags: existing?.tags || [], images: existing?.images || [], category: existing?.category || '',
            details: { ...details, ...(existing?.details?.trashedAt ? { trashedAt: 0 } : {}), calendarLink: link, calendarText: { version: 1, text } } });
        return { ...result, calendarChanges: result.calendarChanges || [] };
    }
    /**
     * Stage one date against the latest normalized document. The small working
     * view deliberately excludes unrelated entries and their source capsules.
     * Existing link/metadata rules still own the edits; publication is left to
     * the caller after all preparation succeeds. Never mutate the input doc.
     */
    function prepareCellEdit(doc, options = {}) {
        const Model = getModel(), tableId = options.tableId, date = dateKey(options.dateKey);
        stableId(tableId, date);
        const originalTable = own(doc?.tables, tableId) && doc.tables[tableId];
        if (!originalTable || originalTable.deleted || originalTable.archive?.archived) throw new Error(T('原日历已归档或删除，当前输入已保留'));
        const key = cellKey(originalTable, date), originalEntries = doc.diary?.entries || {}, entries = {};
        // Inspect lightweight details only. Native documents have already been
        // normalized at load/merge, so this never decodes unrelated imports.
        for (const [id, entry] of Object.entries(originalEntries)) {
            const link = linkValue(entry?.details);
            if (id === stableId(tableId, date) || link?.tableId === tableId && link.dateKey === date) entries[id] = entry;
        }
        const table = { ...originalTable, days: { ...originalTable.days } };
        const working = { ...doc, tables: { [tableId]: table }, diary: { ...doc.diary, entries, tags: { ...doc.diary?.tags } },
            calendarMetadata: { ...doc.calendarMetadata, [tableId]: { ...doc.calendarMetadata?.[tableId] } } };
        let diaryChanged = false, cellChanged = false, metadataChanged = false;
        if (!options.enabled) diaryChanged = Boolean(setLinked(working, { tableId, dateKey: date, enabled: false }).changed);
        const previous = table.days[key], value = options.cell;
        if (value === null) {
            if (previous && !previous.deleted) { table.days[key] = { deleted: true, updatedAt: Model.nextTimestamp() }; cellChanged = true; }
        } else {
            const next = { color: typeof value?.color === 'string' ? value.color : '', text: typeof value?.text === 'string' ? value.text : '', tags: Model.normalizeTagArray(value?.tags) };
            if (!previous || previous.deleted || previous.color !== next.color || previous.text !== next.text || Model.stableStringify(previous.tags || []) !== Model.stableStringify(next.tags)) {
                table.days[key] = { ...next, updatedAt: Model.nextTimestamp() }; cellChanged = true;
            }
        }
        if (cellChanged) {
            const projected = reconcileDoc(working);
            diaryChanged = diaryChanged || projected.diaryChanged;
        }
        if (Object.keys(options.metadata || {}).length) metadataChanged = Boolean(Model.saveCellMetadata(working, tableId, date, options.metadata).changed);
        if (options.enabled) diaryChanged = Boolean(setLinked(working, { tableId, dateKey: date, enabled: true, text: options.cell?.text, details: options.details }).changed) || diaryChanged;
        // setLinked may project a newly created journal back into an empty cell.
        cellChanged = cellChanged || table.days[key] !== originalTable.days[key];
        if (!cellChanged && !diaryChanged && !metadataChanged) return { doc, changed: false, cellChanged, diaryChanged, metadataChanged, dateKey: key };
        const nextDoc = { ...doc };
        if (cellChanged) nextDoc.tables = { ...doc.tables, [tableId]: table };
        if (diaryChanged) nextDoc.diary = { ...doc.diary, tags: working.diary.tags, entries: { ...originalEntries, ...working.diary.entries } };
        if (metadataChanged) nextDoc.calendarMetadata = working.calendarMetadata;
        return { doc: nextDoc, changed: true, cellChanged, diaryChanged, metadataChanged, dateKey: key };
    }
    return { dateKey, stableId, listForDate, getLink, setLinked, unlinkDetails, unlinkEntry, reconcileDoc, prepareDiarySave, onDiarySaved, prepareCellEdit };
});
