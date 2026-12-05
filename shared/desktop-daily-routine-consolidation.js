'use strict';
// Explicit local maintenance; no network, application control or bundled plan.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const Model = require('./sync-model'), Native = require('./diary-native'), Calendar = require('./calendar-native'), Links = require('./calendar-journal');
const RECEIPTS = 'chronicleDailyRoutineConsolidations', PENDING = 'pending-daily-routine-consolidation.json';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const clone = value => JSON.parse(JSON.stringify(value));
const stable = Model.stableStringify, equal = (a, b) => stable(a) === stable(b), sha = value => crypto.createHash('sha256').update(value).digest('hex');
const digest = value => sha(stable(value));
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function ensure(value, code) { if (!value) fail(code); }
function read(file) { const stat = fs.lstatSync(file); ensure(stat.isFile() && !stat.isSymbolicLink(), 'UNSAFE_INPUT_FILE'); return fs.readFileSync(file); }
function parse(bytes) { try { return JSON.parse(bytes.toString('utf8')); } catch (_) { fail('INVALID_JSON'); } }
function decode(value) { return typeof value === 'string' ? JSON.parse(value) : clone(value); }
function encodeLike(before, value) { return typeof before === 'string' ? JSON.stringify(value) : value; }
function omit(value, keys) { return Object.fromEntries(Object.entries(value || {}).filter(([key]) => !keys.includes(key))); }
function syncDirectory(dir) { let fd; try { fd = fs.openSync(dir, 'r'); fs.fsyncSync(fd); } catch (error) { if (process.platform !== 'win32') throw error; } finally { if (fd !== undefined) fs.closeSync(fd); } }
function privateWrite(file, bytes, exclusive = false) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = exclusive ? file : file + '.stage-' + crypto.randomUUID(); let fd;
    try { fd = fs.openSync(temporary, 'wx', 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
        if (!exclusive) fs.renameSync(temporary, file); syncDirectory(path.dirname(file));
    } finally { if (fd !== undefined) fs.closeSync(fd); if (!exclusive && fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
function privateJson(file, value, exclusive = false) { privateWrite(file, JSON.stringify(value, null, 2) + '\n', exclusive); }
function ordinaryWithin(dataDir, relative) {
    ensure(typeof relative === 'string' && relative && !path.isAbsolute(relative), 'PLAN_MUST_BE_LOCAL');
    const root = fs.realpathSync(dataDir), file = path.resolve(root, relative);
    ensure(file.startsWith(root + path.sep) && fs.realpathSync(file) === file, 'PLAN_MUST_BE_LOCAL_REGULAR_FILE');
    read(file); return file;
}
function eligible(entry) {
    if (!entry || entry.deleted) return false;
    const d = Native.detailsForEntry(entry);
    return !d.trashedAt && !d.template && !d.draft && !d.revisionOf && !['event', 'event-type'].includes(d.recordKind);
}
function aliases(map, date) { return Object.keys(map || {}).filter(key => Calendar.dateKey(key) === date); }
function identities(doc, tables, plan) {
    const table = doc.tables?.[plan.table?.id], legacy = tables[plan.table?.id], category = doc.diary?.categories?.[plan.category?.id];
    ensure(table && !table.deleted && legacy && category && !category.deleted, 'SOURCE_OR_TARGET_IDENTITY_MISSING');
    ensure(table.name === plan.table.name && legacy.name === plan.table.name && category.name === plan.category.name, 'SOURCE_OR_TARGET_RENAMED');
    ensure(!table.archive?.archived && legacy.archived !== true, 'TARGET_TABLE_ARCHIVED');
    ensure(Object.values(doc.tables).filter(t => !t.deleted && String(t.name).trim().toLowerCase() === String(plan.table.name).trim().toLowerCase()).length === 1, 'TARGET_TABLE_AMBIGUOUS');
    ensure(Object.values(doc.diary.categories).filter(c => !c.deleted && String(c.name).trim().toLowerCase() === String(plan.category.name).trim().toLowerCase()).length === 1, 'SOURCE_CATEGORY_AMBIGUOUS');
}
function validatePlan(plan) {
    ensure(plan?.schemaVersion === 1 && plan.kind === 'daily-routine-consolidation-audit' && Array.isArray(plan.days) && plan.table?.id && plan.category?.id, 'INVALID_CONSOLIDATION_PLAN');
    const dates = new Set(), ids = new Set();
    for (const day of plan.days) {
        const key = Calendar.dateKey(day.date);
        ensure(key && day.key === key && !dates.has(key) && Array.isArray(day.sourceEntries) && day.sourceEntries.length && object(day.calendar), 'INVALID_PLAN_DAY'); dates.add(key);
        ensure(typeof day.proposedText === 'string' && typeof day.proposedColor === 'string', 'INVALID_PROPOSED_CALENDAR');
        for (const entry of day.sourceEntries) {
            ensure(typeof entry.id === 'string' && entry.id && !ids.has(entry.id) && object(entry.raw) && typeof entry.body === 'string' && typeof entry.proposedBody === 'string', 'INVALID_PLAN_ENTRY'); ids.add(entry.id);
            ensure(['keep', 'migrate-and-strip', 'migrate-and-trash', 'hold'].includes(entry.action), 'INVALID_ENTRY_ACTION');
            ensure(Native.visibleBody(entry.raw.content || '') === entry.body, 'PLAN_BODY_SNAPSHOT_MISMATCH');
            ensure(Calendar.dateKey(entry.raw.date) === key && entry.raw.category === plan.category.id, 'PLAN_ENTRY_TARGET_MISMATCH');
            if (entry.action === 'migrate-and-trash') ensure(!entry.proposedBody.trim(), 'TRASH_WOULD_REMOVE_REMAINING_THOUGHTS');
        }
    }
}
function held(day) { return day.status === 'hold' || (day.conflicts || []).length > 0 || day.sourceEntries.some(entry => entry.action === 'hold'); }
function dayReceiptValid(doc, day, receipt) {
    if (!receipt || receipt.planDaySha256 !== digest(day) || receipt.status !== 'applied') return false;
    const records = Model.readCellMetadata(doc, receipt.tableId, day.key).sources;
    return day.sourceEntries.every(entry => records.some(record => record.id === 'diary:' + entry.id && record.planDaySha256 === receipt.planDaySha256 && equal(record.snapshot, entry.raw)));
}
function verifyDay(doc, tables, plan, day) {
    const table = doc.tables[plan.table.id], legacy = tables[plan.table.id];
    const keys = aliases(table.days, day.key), oldKeys = aliases(legacy.data, day.key);
    ensure(keys.length <= 1 && oldKeys.length <= 1 && keys.every(key => key === day.key) && oldKeys.every(key => key === day.key), 'DATE_ALIAS_REQUIRES_REVIEW');
    ensure(equal(table.days?.[day.key] || null, day.calendar.raw || null) && equal(legacy.data?.[day.key] || null, day.calendar.legacy || null), 'CALENDAR_CHANGED_SINCE_REVIEW');
    ensure(!table.days?.[day.key]?.deleted, 'CALENDAR_TOMBSTONE_REQUIRES_REVIEW');
    const current = Object.entries(doc.diary.entries).filter(([, value]) => value.category === plan.category.id && eligible(value) && Calendar.dateKey(value.date) === day.key).map(([id]) => id).sort();
    const expected = day.sourceEntries.map(entry => entry.id).sort(); ensure(equal(current, expected), 'DAY_DIARY_MEMBERS_CHANGED');
    for (const entry of day.sourceEntries) {
        ensure(equal(doc.diary.entries[entry.id], entry.raw), 'DIARY_CHANGED_SINCE_REVIEW');
        ensure(!Native.detailsForEntry(entry.raw).calendarLink?.active, 'SOURCE_HAS_ACTIVE_CALENDAR_LINK');
    }
    ensure(!Links.getLink(doc, plan.table.id, day.key), 'TARGET_HAS_ACTIVE_CALENDAR_LINK');
}
function provenance(doc, plan, day, entry) {
    const details = Calendar.detailsFromDiary(entry.raw), tags = {};
    for (const name of entry.raw.tags || []) tags[name] = own(doc.diary.tags, name) ? clone(doc.diary.tags[name]) : null;
    const chunks = [...(entry.colorLines || []), ...(entry.sleepLines || []), ...(entry.partialExtractions || [])];
    return { id: 'diary:' + entry.id, origin: 'diary', entryId: entry.id, planDaySha256: digest(day), snapshot: clone(entry.raw),
        details, categoryDefinition: clone(doc.diary.categories[plan.category.id]), tagDefinitions: tags,
        tagMerges: clone(doc.diary.tagMerges || {}), calendarSnapshot: { canonical: clone(day.calendar.raw), legacy: clone(day.calendar.legacy) },
        bodyBefore: entry.body, bodyAfter: entry.action === 'keep' ? entry.body : entry.proposedBody,
        removedSpans: clone(chunks), movedTexts: chunks.map(item => typeof item === 'string' ? item : item.text || item.originalText || ''),
        facts: { action: entry.action, color: day.proposedColor, sleep: (entry.sleepLines || []).map(item => typeof item === 'string' ? item : item.text || ''), date: day.date } };
}
function editedEntry(doc, planEntry) {
    const raw = doc.diary.entries[planEntry.id], tmp = Model.createEmptyDoc();
    tmp.diary = { entries: { [planEntry.id]: clone(raw) }, categories: clone(doc.diary.categories), tags: clone(doc.diary.tags), ...(doc.diary.tagMerges ? { tagMerges: clone(doc.diary.tagMerges) } : {}) };
    const result = planEntry.action === 'migrate-and-trash' ? Model.trashDiaryEntry(tmp, planEntry.id)
        : Model.saveDiaryEntryWithHistory(tmp, { ...clone(raw), id: planEntry.id, content: Native.replaceBody(raw.content || '', planEntry.proposedBody) });
    ensure(result.changed, 'EXPECTED_DIARY_CHANGE_MISSING');
    let next = { ...clone(raw), ...tmp.diary.entries[planEntry.id] };
    if (!equal(next.tags, raw.tags)) next = Native.retagEntry(next, raw.tags || []);
    for (const field of ['date', 'title', 'category', 'tags', 'images', 'mood', 'createdAt']) ensure(equal(next[field], raw[field]), 'OTHER_DIARY_FIELD_CHANGED_' + field);
    const oldParts = Native.unpackContent(raw.content || ''), newParts = Native.unpackContent(next.content || '');
    ensure(oldParts.sourceCapsule === newParts.sourceCapsule && equal(oldParts.source, newParts.source), 'ORIGINAL_SOURCE_CAPSULE_CHANGED');
    const oldNative = Native.normalizeEntry(raw), newNative = Native.normalizeEntry(next);
    ensure(equal(omit(oldNative.details, ['modifiedAt', 'trashedAt']), omit(newNative.details, ['modifiedAt', 'trashedAt'])) && equal(oldNative.attachments, newNative.attachments), 'OTHER_NATIVE_DETAILS_CHANGED');
    ensure(Native.visibleBody(next.content) === (planEntry.action === 'migrate-and-trash' ? planEntry.body : planEntry.proposedBody), 'DIARY_REMAINING_BODY_MISMATCH');
    if (planEntry.action === 'migrate-and-trash') ensure(newNative.details.trashedAt > 0 && !next.deleted, 'DIARY_NOT_RECOVERABLY_TRASHED');
    const revisions = Object.fromEntries(Object.entries(tmp.diary.entries).filter(([id]) => id !== planEntry.id).map(([id, entry]) => [id, { ...clone(raw), ...entry }]));
    return { next, revisions };
}
function transform(storage, plan, planSha256) {
    validatePlan(plan); ensure(object(storage) && storage.syncDoc && storage.calendarTables, 'INVALID_STORAGE');
    const doc = decode(storage.syncDoc), tables = decode(storage.calendarTables); identities(doc, tables, plan);
    Model.normalizeDoc(doc); // Observe clocks only; preserve the original document bytes/fields.
    const receipts = storage[RECEIPTS] ? decode(storage[RECEIPTS]) : {}; ensure(object(receipts), 'INVALID_MIGRATION_RECEIPTS');
    const prior = receipts[planSha256]?.days || {}, changedDays = {}, outcomes = [];
    const counts = { applied: 0, alreadyApplied: 0, skipped: 0, hold: 0, trash: 0, strip: 0, keep: 0, metadata: 0, calendar: 0 };
    for (const day of plan.days) {
        if (held(day)) { counts.hold++; outcomes.push({ date: day.date, status: 'hold', entries: day.sourceEntries.length }); continue; }
        if (dayReceiptValid(doc, day, prior[day.key])) { counts.alreadyApplied++; outcomes.push({ date: day.date, status: 'already-applied' }); continue; }
        try { verifyDay(doc, tables, plan, day); } catch (error) { counts.skipped++; outcomes.push({ date: day.date, status: 'skipped', reason: error.code || 'DAY_REQUIRES_REVIEW' }); continue; }
        // Stage this complete day independently. No partial diary cleanup can
        // escape an error in its context, body, source or receipt validation.
        const staged = { ...doc, diary: { ...doc.diary, entries: { ...doc.diary.entries } }, calendarMetadata: doc.calendarMetadata ? { ...doc.calendarMetadata, [plan.table.id]: { ...(doc.calendarMetadata[plan.table.id] || {}) } } : undefined };
        try {
            const additions = day.sourceEntries.map(entry => ({ entry, source: provenance(doc, plan, day, entry) }));
            for (const { source } of additions) Model.addCellMetadataSource(staged, plan.table.id, day.key, source, { fillMissingDetails: true });
            const sources = Model.readCellMetadata(staged, plan.table.id, day.key).sources;
            for (const { entry, source } of additions) ensure(sources.some(record => equal(omit(record, ['importedAt']), source) && equal(record.snapshot, entry.raw)), 'SOURCE_ARCHIVE_VERIFICATION_FAILED');
            const localCounts = { trash: 0, strip: 0, keep: 0 };
            for (const { entry } of additions) {
                if (entry.action === 'keep') { localCounts.keep++; continue; }
                const result = editedEntry(doc, entry); staged.diary.entries[entry.id] = result.next;
                for (const [id, revision] of Object.entries(result.revisions)) { ensure(!own(staged.diary.entries, id) || equal(staged.diary.entries[id], revision), 'DIARY_HISTORY_ID_CONFLICT'); staged.diary.entries[id] = revision; }
                localCounts[entry.action === 'migrate-and-trash' ? 'trash' : 'strip']++;
            }
            const color = ['', 'white', '#ffffff', '#fff'].includes(day.proposedColor.toLowerCase()) ? '' : day.proposedColor;
            const rawCell = doc.tables[plan.table.id].days[day.key] || null, legacyCell = tables[plan.table.id].data[day.key] || null;
            const cellChanged = String(rawCell?.text || '') !== day.proposedText || String(rawCell?.color || '') !== color || String(legacyCell?.text || '') !== day.proposedText || String(legacyCell?.color || '') !== color;
            if (cellChanged) {
                const stamp = Model.nextTimestamp();
                doc.tables[plan.table.id].days[day.key] = { ...(rawCell || { tags: [] }), text: day.proposedText, color, updatedAt: stamp };
                tables[plan.table.id].data[day.key] = { ...(legacyCell || {}), text: day.proposedText, color };
            }
            doc.diary.entries = staged.diary.entries; doc.calendarMetadata = staged.calendarMetadata;
            changedDays[day.key] = { status: 'applied', tableId: plan.table.id, planDaySha256: digest(day), entryIds: day.sourceEntries.map(entry => entry.id), sourceSnapshotSha256: Object.fromEntries(day.sourceEntries.map(entry => [entry.id, digest(entry.raw)])), committedAt: Date.now(), actions: localCounts };
            counts.applied++; counts.metadata += additions.length; counts.calendar += Number(cellChanged);
            for (const key of Object.keys(localCounts)) counts[key] += localCounts[key]; outcomes.push({ date: day.date, status: 'applied', ...localCounts, metadata: additions.length, calendarChanged: cellChanged });
        } catch (error) { counts.skipped++; outcomes.push({ date: day.date, status: 'skipped', reason: error.code || 'DAY_VALIDATION_FAILED' }); }
    }
    const next = clone(storage);
    if (counts.applied) {
        tables[plan.table.id].calendarMetadata = clone(doc.calendarMetadata[plan.table.id]);
        receipts[planSha256] = { version: 1, planSha256, days: { ...prior, ...changedDays } };
        next.syncDoc = encodeLike(storage.syncDoc, doc); next.calendarTables = encodeLike(storage.calendarTables, tables);
        next[RECEIPTS] = encodeLike(storage[RECEIPTS] === undefined ? '' : storage[RECEIPTS], receipts);
    }
    return { storage: next, changed: counts.applied > 0, counts, outcomes };
}
function prepare(options) {
    const before = read(options.storagePath), planBytes = read(options.planPath), plan = parse(planBytes), planSha256 = sha(planBytes);
    if (options.planSha256) ensure(planSha256 === options.planSha256, 'PLAN_HASH_CHANGED');
    const preferenceBytes = fs.existsSync(options.preferencesPath) ? read(options.preferencesPath) : null;
    const preferences = preferenceBytes ? parse(preferenceBytes) : {}; ensure(object(preferences), 'INVALID_PREFERENCES');
    const transformed = transform(parse(before), plan, planSha256), after = transformed.changed ? Buffer.from(JSON.stringify(transformed.storage, null, 2) + '\n') : before;
    const report = { version: 1, status: 'dry-run', applied: false, changed: transformed.changed, storageSha256: sha(before), resultSha256: sha(after), planSha256, preferencesExisted: Boolean(preferenceBytes),
        counts: transformed.counts, days: transformed.outcomes };
    return { before, after, planBytes, preferenceBytes, preferences, report };
}
function verifyCurrent(options, context) {
    ensure(sha(read(options.storagePath)) === context.report.storageSha256, 'STORAGE_CHANGED_BEFORE_COMMIT');
    ensure(sha(read(options.planPath)) === context.report.planSha256, 'PLAN_CHANGED_BEFORE_COMMIT');
    const pref = fs.existsSync(options.preferencesPath) ? read(options.preferencesPath) : null;
    ensure((pref ? sha(pref) : null) === (context.preferenceBytes ? sha(context.preferenceBytes) : null), 'PREFERENCES_CHANGED_BEFORE_COMMIT');
}
function commit(options, context, dependencies = {}) {
    const { report } = context; ensure(options.apply === true, 'EXPLICIT_APPLY_REQUIRED');
    ensure(/^[a-f0-9]{64}$/.test(options.expectedStorageSHA || '') && options.expectedStorageSHA === report.storageSha256, 'EXPECTED_STORAGE_SHA_REQUIRED_OR_CHANGED');
    const checkStopped = dependencies.assertStopped || (() => { ensure(options.startup === true, 'STOPPED_APP_GUARD_REQUIRED'); });
    checkStopped(); const lockFile = options.storagePath + '.daily-routine-consolidation.lock'; let lock, staged, backup;
    try {
        lock = fs.openSync(lockFile, 'wx', 0o600); verifyCurrent(options, context);
        backup = path.join(path.dirname(options.storagePath), '_merge_backup', 'daily-routine-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(5).toString('hex'));
        fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
        privateWrite(path.join(backup, 'calendar_storage.before.json'), context.before, true); privateWrite(path.join(backup, 'plan.private.json'), context.planBytes, true);
        privateWrite(path.join(backup, 'ui-preferences.before.json'), context.preferenceBytes || Buffer.from('{}\n'), true);
        privateJson(path.join(backup, 'intent.json'), report, true);
        ensure(sha(read(path.join(backup, 'calendar_storage.before.json'))) === report.storageSha256, 'BACKUP_VERIFICATION_FAILED');
        if (report.changed) {
            staged = options.storagePath + '.consolidation-' + crypto.randomUUID(); privateWrite(staged, context.after, true);
            ensure(sha(read(staged)) === report.resultSha256, 'STAGED_STORAGE_VERIFICATION_FAILED');
            dependencies.beforeCommit?.(); checkStopped(); verifyCurrent(options, context);
            fs.renameSync(staged, options.storagePath); staged = null; syncDirectory(path.dirname(options.storagePath));
        }
        // The storage receipt is in the same atomic write as the business data.
        // A crash here leaves the pending job for safe retry and sync signaling.
        dependencies.afterStorageCommit?.();
        const preferences = fs.existsSync(options.preferencesPath) ? parse(read(options.preferencesPath)) : {};
        ensure(object(preferences), 'INVALID_PREFERENCES_AFTER_COMMIT');
        if (report.changed || report.counts.alreadyApplied) { preferences.pendingSyncTimestamp = String(Model.nextTimestamp()); privateJson(options.preferencesPath, preferences); }
        const result = { ...report, status: report.changed ? 'applied' : report.counts.alreadyApplied ? 'already-applied' : 'no-eligible-changes', applied: report.changed,
            appliedAt: new Date().toISOString(), backupDir: backup };
        privateJson(path.join(backup, 'report.json'), result, true); return result;
    } catch (error) { if (backup) { try { privateJson(path.join(backup, 'failure.json'), { code: error.code || error.message, storageCommitted: fs.existsSync(options.storagePath) && sha(read(options.storagePath)) === report.resultSha256, at: new Date().toISOString() }); } catch (_) {} } throw error;
    } finally { if (staged && fs.existsSync(staged)) fs.unlinkSync(staged); if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(lockFile); } }
}
function applyPending(dataDir) {
    const pending = path.join(dataDir, PENDING); if (!fs.existsSync(pending)) return { status: 'none' };
    // 这个一次性任务直接改写旧的 JSON 数据文件；数据已在数据库里时不能照做，任务文件保留。
    ensure(!fs.existsSync(path.join(dataDir, 'chronicle.db')), 'STORAGE_FORMAT_UNSUPPORTED');
    const pendingBytes = read(pending), job = parse(pendingBytes);
    ensure(job.version === 1 && /^[A-Za-z0-9_-]{1,100}$/.test(job.id || '') && /^[a-f0-9]{64}$/.test(job.planSha256 || ''), 'INVALID_PENDING_CONSOLIDATION_JOB');
    const options = { startup: true, apply: true, storagePath: path.join(dataDir, 'calendar_storage.json'), preferencesPath: path.join(dataDir, 'ui-preferences.json'), planPath: ordinaryWithin(dataDir, job.planFile), planSha256: job.planSha256 };
    const context = prepare(options); options.expectedStorageSHA = context.report.storageSha256;
    const result = commit(options, context); privateWrite(path.join(result.backupDir, 'pending-job.json'), pendingBytes, true);
    ensure(read(pending).equals(pendingBytes), 'PENDING_JOB_CHANGED'); fs.unlinkSync(pending); syncDirectory(dataDir); return { ...result, id: job.id };
}
module.exports = { RECEIPTS, PENDING, transform, prepare, commit, applyPending, verifyCurrent, privateWrite, privateJson, sha, digest };
