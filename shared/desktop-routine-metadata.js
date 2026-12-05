'use strict';
// Explicit metadata-only maintenance. Never call the old consolidation planner,
// transformer, pending-job runner or any diary/text/color editing operation.
const fs = require('node:fs');
const path = require('node:path');
const Model = require('./sync-model'), Diary = require('./diary-native'), Calendar = require('./calendar-native');
const Atomic = require('./desktop-daily-routine-consolidation');
const KIND = 'routine-metadata-only-audit', RECEIPTS = 'chronicleRoutineMetadataCopies';
const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => JSON.parse(JSON.stringify(value));
const stable = Model.stableStringify, equal = (a, b) => stable(a) === stable(b), digest = Atomic.digest;
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function ensure(condition, code) { if (!condition) fail(code); }
function jsonSafe(value, depth = 0, ancestors = new Set()) {
    ensure(depth <= 100, 'METADATA_JSON_TOO_DEEP');
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return;
    ensure(Array.isArray(value) || object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'INCOMPLETE_JSON_VALUE');
    ensure(!ancestors.has(value), 'CYCLIC_JSON_VALUE'); ancestors.add(value);
    for (const item of Object.values(value)) jsonSafe(item, depth + 1, ancestors);
    ancestors.delete(value);
}
function decode(value) { if (typeof value === 'string') { try { return JSON.parse(value); } catch (_) { fail('INVALID_JSON'); } } jsonSafe(value); return clone(value); }
function encodeLike(before, value) { return typeof before === 'string' ? JSON.stringify(value) : value; }
function omit(value, keys) { return Object.fromEntries(Object.entries(value || {}).filter(([key]) => !keys.includes(key))); }
function read(file) { const stat = fs.lstatSync(file); ensure(stat.isFile() && !stat.isSymbolicLink(), 'UNSAFE_INPUT_FILE'); return fs.readFileSync(file); }
function parse(bytes) { try { return JSON.parse(bytes.toString('utf8')); } catch (_) { fail('INVALID_JSON'); } }
function shape(storage) {
    jsonSafe(storage); ensure(object(storage) && storage.syncDoc && storage.calendarTables, 'INVALID_STORAGE');
    const doc = decode(storage.syncDoc), tables = decode(storage.calendarTables);
    ensure(object(doc.tables) && object(doc.diary?.entries) && object(doc.diary?.categories) && object(tables), 'INVALID_STORAGE_DOCUMENT');
    return { doc, tables };
}
function name(value) { return String(value || '').trim().toLowerCase(); }
function identity(doc, tables, options = {}) {
    const categories = Object.entries(doc.diary.categories).filter(([, entry]) => !entry.deleted && name(entry.name) === 'daily routine');
    const targets = Object.entries(doc.tables).filter(([, table]) => !table.deleted && name(table.name) === 'daily routine');
    ensure(categories.length === 1, 'SOURCE_CATEGORY_MISSING_OR_AMBIGUOUS'); ensure(targets.length === 1, 'TARGET_TABLE_MISSING_OR_AMBIGUOUS');
    const [categoryId, category] = categories[0], [tableId, table] = targets[0], legacy = own(tables, tableId) && tables[tableId];
    ensure(!options.category?.id || options.category.id === categoryId, 'SOURCE_CATEGORY_ID_CHANGED');
    ensure(!options.table?.id || options.table.id === tableId, 'TARGET_TABLE_ID_CHANGED');
    ensure(!options.category?.name || options.category.name === category.name, 'SOURCE_CATEGORY_RENAMED');
    ensure(!options.table?.name || options.table.name === table.name, 'TARGET_TABLE_RENAMED');
    ensure(legacy && legacy.name === table.name, 'TARGET_LEGACY_IDENTITY_CHANGED');
    ensure(!table.archive?.archived && legacy.archived !== true, 'TARGET_TABLE_ARCHIVED');
    return { table: { id: tableId, name: table.name }, category: { id: categoryId, name: category.name } };
}
function exclusion(entry) {
    if (!entry || entry.deleted) return 'deleted';
    const details = Diary.detailsForEntry(entry);
    if (details.trashedAt) return 'trashed';
    if (details.template) return 'template'; if (details.draft) return 'draft'; if (details.revisionOf) return 'revision';
    if (['event', 'event-type'].includes(details.recordKind)) return 'event';
    if (!Calendar.dateKey(entry.date)) return 'invalid-date';
    return '';
}
function metadata(doc, tables, tableId, key) {
    const canonical = Calendar.normalizeLedger(doc.calendarMetadata)[tableId]?.[key] || null;
    const legacy = Calendar.normalizeLedger({ [tableId]: tables[tableId].calendarMetadata || {} })[tableId]?.[key] || null;
    return { canonical, legacy };
}
function flatten(value, path = [], result = Object.create(null)) {
    if (object(value) && Object.keys(value).length) for (const key of Object.keys(value)) flatten(value[key], path.concat(key), result);
    else if (path.length) result[JSON.stringify(path)] = value;
    return result;
}
function overlapping(left, right) { return left.slice(0, Math.min(left.length, right.length)).every((key, i) => right[i] === key); }
function conflicts(record, details, entryId) {
    const values = record?.values || {}, result = [];
    for (const [path, incoming] of Object.entries(flatten(details))) {
        if (incoming === null || incoming === '' || object(incoming) && !Object.keys(incoming).length) continue;
        for (const [registered, existing] of Object.entries(values)) if (overlapping(JSON.parse(path), JSON.parse(registered)) && !equal(existing, incoming)) {
            result.push({ entryId, path: JSON.parse(path), registeredPath: JSON.parse(registered), existing: clone(existing), incoming: clone(incoming) });
        }
    }
    return result;
}
function sourceFor(doc, selection, day, entry) {
    const raw = entry.raw, nativeDetails = Diary.detailsForEntry(raw), details = Calendar.detailsFromDiary(raw);
    const tagDefinitions = Object.fromEntries((raw.tags || []).map(tag => [tag, own(doc.diary.tags, tag) ? clone(doc.diary.tags[tag]) : null]));
    const source = { version: 1, origin: 'diary', copyMode: 'metadata-only', entryId: entry.id, entryDate: raw.date,
        snapshotSha256: digest(raw), snapshot: clone(raw), details, nativeDetails,
        categoryDefinition: clone(doc.diary.categories[selection.category.id]), tagDefinitions, tagMerges: clone(doc.diary.tagMerges || {}),
        facts: { title: raw.title || '', category: selection.category.name, tags: clone(raw.tags || []), mood: raw.mood || '', date: day.date,
            originalCreatedAt: raw.createdAt ?? null, originalUpdatedAt: raw.updatedAt ?? null } };
    // The snapshot retains the exact native/import carrier, arbitrary metadata,
    // attachment descriptors and text. Do not duplicate/rewrite that carrier.
    source.sourceSha256 = digest(source); source.id = 'diary-metadata:' + entry.id + ':' + source.sourceSha256;
    return source;
}
function hasSource(record, source) {
    return (record?.sources || []).some(value => value.id === source.id && equal(omit(value, ['importedAt']), source));
}
function buildPlan(storage, options = {}) {
    const { doc, tables } = shape(storage), selection = identity(doc, tables, options), grouped = new Map(), excluded = [];
    for (const [id, raw] of Object.entries(doc.diary.entries).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        if (raw?.category !== selection.category.id) continue;
        const reason = exclusion(raw); if (reason) { excluded.push({ id, reason }); continue; }
        const key = Calendar.dateKey(raw.date);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push({ id, raw: clone(raw), action: 'copy-metadata', snapshotSha256: digest(raw) });
    }
    const days = [...grouped].sort(([a], [b]) => Calendar.dateKey(a).split('-').map((p, i) => i ? p.padStart(2, '0') : p).join('-').localeCompare(Calendar.dateKey(b).split('-').map((p, i) => i ? p.padStart(2, '0') : p).join('-'))).map(([key, sourceEntries]) => {
        const target = metadata(doc, tables, selection.table.id, key), date = key.split('-').map((p, i) => i ? p.padStart(2, '0') : p).join('-');
        const day = { date, key, sourceEntries, targetMetadata: clone(target), conflicts: [] };
        for (const entry of sourceEntries) day.conflicts.push(...conflicts(target.canonical || target.legacy, Calendar.detailsFromDiary(entry.raw), entry.id));
        return day;
    });
    return { schemaVersion: 1, kind: KIND, ...selection, policy: { metadataOnly: true, fillMissingPrimaryOnly: true, retainAllSnapshots: true, diaryWrite: false, cellTextWrite: false, cellColorWrite: false },
        summary: { entries: days.reduce((n, day) => n + day.sourceEntries.length, 0), days: days.length, excluded: excluded.length, conflicts: days.reduce((n, day) => n + day.conflicts.length, 0) }, excluded, days };
}
function validatePlan(plan) {
    jsonSafe(plan); ensure(plan?.schemaVersion === 1 && plan.kind === KIND && Array.isArray(plan.days) && plan.table?.id && plan.category?.id, 'INVALID_METADATA_ONLY_PLAN');
    const dates = new Set(), ids = new Set();
    for (const day of plan.days) {
        const key = Calendar.dateKey(day.date);
        ensure(key && day.key === key && !dates.has(key) && Array.isArray(day.sourceEntries) && day.sourceEntries.length && object(day.targetMetadata), 'INVALID_METADATA_PLAN_DAY'); dates.add(key);
        ensure(!own(day, 'proposedText') && !own(day, 'proposedColor'), 'NON_METADATA_PLAN_FIELD');
        for (const entry of day.sourceEntries) {
            ensure(typeof entry.id === 'string' && entry.id && !ids.has(entry.id) && object(entry.raw) && entry.action === 'copy-metadata' && !exclusion(entry.raw), 'INVALID_METADATA_PLAN_ENTRY'); ids.add(entry.id);
            ensure(!own(entry, 'proposedBody') && entry.snapshotSha256 === digest(entry.raw) && Calendar.dateKey(entry.raw.date) === key, 'SOURCE_SNAPSHOT_HASH_OR_DATE_CHANGED');
        }
    }
}
function verifyMetadataOnly(before, after, tableId) {
    const a = shape(before), b = shape(after);
    ensure(equal(omit(before, ['syncDoc', 'calendarTables', RECEIPTS]), omit(after, ['syncDoc', 'calendarTables', RECEIPTS])), 'NON_METADATA_STORAGE_CHANGED');
    ensure(equal(omit(a.doc, ['calendarMetadata']), omit(b.doc, ['calendarMetadata'])), 'DIARY_OR_CALENDAR_DATA_CHANGED');
    ensure(equal(omit(a.doc.calendarMetadata, [tableId]), omit(b.doc.calendarMetadata, [tableId])), 'OTHER_TABLE_METADATA_CHANGED');
    const strip = tables => Object.fromEntries(Object.entries(tables).map(([id, table]) => [id, id === tableId ? omit(table, ['calendarMetadata']) : table]));
    ensure(equal(strip(a.tables), strip(b.tables)), 'LEGACY_TEXT_COLOR_OR_OTHER_TABLE_CHANGED');
    const checkRecords = (oldLedger, newLedger) => {
        const oldRecords = Calendar.normalizeLedger({ [tableId]: oldLedger || {} })[tableId] || {}, newRecords = Calendar.normalizeLedger({ [tableId]: newLedger || {} })[tableId] || {};
        for (const [date, old] of Object.entries(oldRecords)) {
            const next = newRecords[date]; ensure(next, 'EXISTING_METADATA_DATE_REMOVED');
            for (const [key, value] of Object.entries(old.values)) ensure(own(next.values, key) && equal(next.values[key], value) && next.clocks[key] === old.clocks[key], 'EXISTING_PRIMARY_CHANGED');
            for (const source of old.sources) ensure(next.sources.some(value => equal(omit(value, ['importedAt']), omit(source, ['importedAt']))), 'EXISTING_SOURCE_REMOVED');
        }
        for (const [date, record] of Object.entries(oldLedger || {})) ensure(equal(omit(record, ['version', 'details', 'values', 'clocks', 'sources', 'updatedAt']), omit(newLedger?.[date], ['version', 'details', 'values', 'clocks', 'sources', 'updatedAt'])), 'OPAQUE_CALENDAR_METADATA_REMOVED');
    };
    checkRecords(a.doc.calendarMetadata?.[tableId], b.doc.calendarMetadata?.[tableId]);
    checkRecords(a.tables[tableId].calendarMetadata, b.tables[tableId].calendarMetadata);
}
function transform(storage, plan, planSha256 = digest(plan)) {
    validatePlan(plan); const { doc, tables } = shape(storage), selection = identity(doc, tables, plan);
    const receipts = storage[RECEIPTS] === undefined ? {} : decode(storage[RECEIPTS]); ensure(object(receipts), 'INVALID_METADATA_RECEIPTS');
    const counts = { applied: 0, alreadyApplied: 0, skipped: 0, entries: 0, sources: 0, conflictsPreserved: 0, filledFields: 0, diaryChanged: 0, textChanged: 0, colorChanged: 0 }, outcomes = [], successful = {};
    for (const day of plan.days) {
        try {
            const members = Object.entries(doc.diary.entries).filter(([, entry]) => entry?.category === selection.category.id && !exclusion(entry) && Calendar.dateKey(entry.date) === day.key).map(([id]) => id).sort();
            ensure(equal(members, day.sourceEntries.map(entry => entry.id).sort()), 'DAY_SOURCE_MEMBERS_CHANGED');
            for (const entry of day.sourceEntries) ensure(equal(doc.diary.entries[entry.id], entry.raw), 'SOURCE_EDITED_SINCE_AUDIT');
            const current = metadata(doc, tables, selection.table.id, day.key), additions = day.sourceEntries.map(entry => sourceFor(doc, selection, day, entry));
            if (additions.every(source => hasSource(current.canonical, source) && hasSource(current.legacy, source))) {
                counts.alreadyApplied++; counts.entries += additions.length; outcomes.push({ date: day.date, status: 'already-applied', entries: additions.length }); continue;
            }
            ensure(equal(current, day.targetMetadata), 'TARGET_METADATA_CHANGED_SINCE_AUDIT');
            // A differing canonical/legacy primary needs its own review. This
            // tool cannot choose a winner as a side effect of copying diaries.
            ensure(!current.canonical || !current.legacy || equal(current.canonical, current.legacy), 'TARGET_METADATA_PROJECTIONS_DIVERGED');
            const rawCanonical = doc.calendarMetadata?.[selection.table.id]?.[day.key] || {}, rawLegacy = tables[selection.table.id].calendarMetadata?.[day.key] || {};
            const extras = value => omit(value, ['version', 'details', 'values', 'clocks', 'sources', 'updatedAt']);
            for (const field of Object.keys(extras(rawCanonical))) if (own(extras(rawLegacy), field)) ensure(equal(rawCanonical[field], rawLegacy[field]), 'TARGET_OPAQUE_METADATA_CONFLICT');
            const working = { ...doc, calendarMetadata: { ...doc.calendarMetadata, [selection.table.id]: { ...doc.calendarMetadata?.[selection.table.id] } } };
            if (!current.canonical && current.legacy) working.calendarMetadata[selection.table.id][day.key] = clone(current.legacy);
            const base = Calendar.read(working, selection.table.id, day.key), previousFields = Object.keys(base.values || {}), previousSources = base.sources;
            let sourceCount = 0, conflictCount = 0;
            for (const source of additions) {
                conflictCount += conflicts(Calendar.read(working, selection.table.id, day.key), source.details, source.entryId).length;
                if (!hasSource(Calendar.read(working, selection.table.id, day.key), source)) sourceCount++;
                Model.addCellMetadataSource(working, selection.table.id, day.key, source, { fillMissingDetails: true });
            }
            const result = Calendar.read(working, selection.table.id, day.key);
            for (const source of additions) ensure(hasSource(result, source) && equal(result.sources.find(value => value.id === source.id).snapshot, source.snapshot), 'SOURCE_ARCHIVE_VERIFICATION_FAILED');
            for (const source of previousSources) ensure(result.sources.some(value => equal(omit(value, ['importedAt']), omit(source, ['importedAt']))), 'EXISTING_SOURCE_REMOVED');
            for (const field of previousFields) ensure(equal(result.values[field], base.values[field]) && result.clocks[field] === base.clocks[field], 'EXISTING_PRIMARY_CHANGED');
            const filled = Object.keys(result.values || {}).filter(key => !previousFields.includes(key)).length;
            working.calendarMetadata[selection.table.id][day.key] = { ...clone(rawLegacy), ...clone(rawCanonical), ...working.calendarMetadata[selection.table.id][day.key] };
            doc.calendarMetadata = working.calendarMetadata;
            tables[selection.table.id].calendarMetadata = { ...tables[selection.table.id].calendarMetadata, [day.key]: clone(doc.calendarMetadata[selection.table.id][day.key]) };
            successful[day.key] = { entryIds: day.sourceEntries.map(entry => entry.id), sourceIds: additions.map(source => source.id), snapshotSha256: Object.fromEntries(day.sourceEntries.map(entry => [entry.id, entry.snapshotSha256])) };
            counts.applied++; counts.entries += additions.length; counts.sources += sourceCount; counts.conflictsPreserved += conflictCount; counts.filledFields += filled;
            outcomes.push({ date: day.date, status: 'applied', entries: additions.length, sourcesAdded: sourceCount, filledFields: filled, conflictsPreserved: conflictCount });
        } catch (error) { counts.skipped++; outcomes.push({ date: day.date, status: 'skipped', reason: error.code || 'METADATA_DAY_REQUIRES_REVIEW' }); }
    }
    const next = clone(storage);
    if (counts.applied) {
        receipts[planSha256] = { version: 1, kind: KIND, planSha256, days: successful };
        next.syncDoc = encodeLike(storage.syncDoc, doc); next.calendarTables = encodeLike(storage.calendarTables, tables);
        next[RECEIPTS] = encodeLike(storage[RECEIPTS] === undefined ? '' : storage[RECEIPTS], receipts);
    }
    verifyMetadataOnly(storage, next, selection.table.id);
    return { storage: next, changed: counts.applied > 0, counts, outcomes };
}
function prepare(options) {
    ensure(options.storagePath && options.planPath && options.preferencesPath, 'EXPLICIT_LOCAL_PATHS_REQUIRED');
    ensure(new Set([options.storagePath, options.planPath, options.preferencesPath].map(value => path.resolve(value))).size === 3, 'PATHS_MUST_BE_DISTINCT');
    const before = read(options.storagePath), planBytes = read(options.planPath), plan = parse(planBytes), planSha256 = Atomic.sha(planBytes);
    if (options.planSha256) ensure(planSha256 === options.planSha256, 'PLAN_HASH_CHANGED');
    const preferenceBytes = fs.existsSync(options.preferencesPath) ? read(options.preferencesPath) : null, preferences = preferenceBytes ? parse(preferenceBytes) : {};
    ensure(object(preferences), 'INVALID_PREFERENCES'); const transformed = transform(parse(before), plan, planSha256);
    const after = transformed.changed ? Buffer.from(JSON.stringify(transformed.storage, null, 2) + '\n') : before;
    const report = { version: 1, kind: KIND, status: 'dry-run', applied: false, changed: transformed.changed, storageSha256: Atomic.sha(before), resultSha256: Atomic.sha(after), planSha256, preferencesExisted: !!preferenceBytes, counts: transformed.counts, days: transformed.outcomes };
    return { before, after, planBytes, preferenceBytes, preferences, report };
}
function commit(options, context, dependencies) {
    const plan = parse(context.planBytes); validatePlan(plan);
    ensure(context.report.kind === KIND && context.report.planSha256 === Atomic.sha(context.planBytes) && context.report.storageSha256 === Atomic.sha(context.before) && context.report.resultSha256 === Atomic.sha(context.after), 'INVALID_METADATA_COMMIT_CONTEXT');
    verifyMetadataOnly(parse(context.before), parse(context.after), plan.table.id);
    return Atomic.commit(options, context, dependencies);
}
module.exports = { KIND, RECEIPTS, buildPlan, transform, prepare, commit, validatePlan, verifyMetadataOnly, sourceFor, sha: Atomic.sha, digest };
