#!/usr/bin/env node
'use strict';

// Offline only. No app runtime, network transport or user preferences are loaded.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { isDeepStrictEqual: equal } = require('node:util');
const Native = require('../shared/diary-native');
const Model = require('../shared/sync-model');
const Attachments = require('../shared/diary-attachments');
const MARKER = 'chronicleNativeDiarySchema';
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => JSON.parse(JSON.stringify(value));
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function ensure(condition, code) { if (!condition) throw new Error(code); }
function omit(value, keys) { return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))); }
function safeJson(bytes, label) {
    try { return JSON.parse(bytes.toString('utf8')); }
    catch (_) { throw new Error(label + ' is not valid JSON'); }
}
function privateWrite(file, bytes, exclusive = false) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const target = exclusive ? file : file + '.output-' + process.pid + '-' + crypto.randomBytes(8).toString('hex');
    const fd = fs.openSync(target, 'wx', 0o600);
    try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (!exclusive) {
        try { fs.renameSync(target, file); }
        finally { if (fs.existsSync(target)) fs.unlinkSync(target); }
    }
}
function privateJson(file, value, exclusive = false) { privateWrite(file, JSON.stringify(value, null, 2) + '\n', exclusive); }

function migrateStorage(storage) {
    ensure(object(storage) && typeof storage.syncDoc === 'string', 'Missing string syncDoc');
    const original = safeJson(Buffer.from(storage.syncDoc), 'syncDoc');
    ensure(object(original) && object(original.diary) && object(original.diary.entries), 'Missing diary entries');
    const migrated = Native.migrateDoc(original);
    const normalized = Model.normalizeDoc(migrated);
    ensure(equal(omit(original, ['diary']), omit(migrated, ['diary'])), 'Non-diary document fields changed');
    ensure(equal(omit(original.diary, ['entries']), omit(migrated.diary, ['entries'])), 'Diary catalogs changed');
    const ids = Object.keys(original.diary.entries);
    ensure(equal(ids, Object.keys(migrated.diary.entries)), 'Diary IDs changed');
    const counts = { entries: ids.length, active: 0, deleted: 0, changedEntries: 0, sourceEntries: 0,
        sourceOnlyEntries: 0, sourceOnlyContentUnchanged: 0, contentChanged: 0, nativeDetails: 0,
        location: 0, coordinates: 0, validDegreeCoordinates: 0, sourceCoordinateUnitsDecoded: 0, weather: 0, temperature: 0, device: 0, exactOccurredAt: 0,
        occurredAtWithSubMinutePrecision: 0, recordedAt: 0, nullableRecordedAt: 0, markdown: 0,
        pinned: 0, attachmentEntries: 0, attachments: 0, imageAttachments: 0, imageAttachmentsWithDimensions: 0, nativeWithoutSourcePanel: 0 };
    for (const id of ids) {
        const before = original.diary.entries[id], after = migrated.diary.entries[id];
        ensure(object(before) && object(after), 'Invalid diary entry');
        if (before.deleted) {
            ensure(equal(before, after), 'Deleted diary entry changed'); counts.deleted++; continue;
        }
        counts.active++;
        // Never silently accept normalization trimming, dropped entries, dates or images.
        const normalizedEntry = normalized.diary.entries[id];
        ensure(object(normalizedEntry) && !normalizedEntry.deleted, 'Normalization dropped diary entry');
        for (const field of ['date', 'title', 'category', 'tags', 'images', 'createdAt', 'updatedAt', 'mood']) {
            ensure(equal(before[field], after[field]), 'Diary field changed: ' + field);
            ensure(equal(after[field], normalizedEntry[field]), 'Normalization would change diary field: ' + field);
        }
        ensure(equal(omit(before, ['content', 'details', 'detailsClocks', 'attachments']),
            omit(after, ['content', 'details', 'detailsClocks', 'attachments'])), 'Unknown diary fields changed');
        const oldParts = Native.unpackContent(before.content), newParts = Native.unpackContent(after.content);
        ensure(oldParts.body === newParts.body, 'Visible diary body changed');
        ensure(oldParts.sourceCapsule === newParts.sourceCapsule && equal(oldParts.source, newParts.source), 'Original Source capsule changed');
        ensure(after.content === normalizedEntry.content, 'Normalization would change portable diary content');
        for (const field of ['details', 'detailsClocks', 'attachments']) {
            ensure(equal(after[field], normalizedEntry[field]), 'Normalization would change native field: ' + field);
        }
        if (!equal(before, after)) counts.changedEntries++;
        if (before.content !== after.content) counts.contentChanged++;
        if (oldParts.source) counts.sourceEntries++;
        if (oldParts.source && !oldParts.capsule) {
            counts.sourceOnlyEntries++;
            if (before.content === after.content) counts.sourceOnlyContentUnchanged++;
        }
        const details = after.details;
        if (!object(details)) continue;
        counts.nativeDetails++;
        if (details.location?.address) counts.location++;
        if (Number.isFinite(details.location?.latitude) && Number.isFinite(details.location?.longitude)) counts.coordinates++;
        if (Number.isFinite(details.location?.latitude) && Number.isFinite(details.location?.longitude) &&
            Math.abs(details.location.latitude) <= 90 && Math.abs(details.location.longitude) <= 180) counts.validDegreeCoordinates++;
        const rawSource = oldParts.source?.record;
        if (rawSource) {
            const decoded = Native.sourceCoordinates(rawSource.latitude, rawSource.longitude);
            const needsDecode = decoded.latitude !== rawSource.latitude || decoded.longitude !== rawSource.longitude;
            if (needsDecode && details.location?.latitude === decoded.latitude && details.location?.longitude === decoded.longitude &&
                Number.isFinite(rawSource.latitude) && Number.isFinite(rawSource.longitude)) counts.sourceCoordinateUnitsDecoded++;
            const prior = before.details?.location;
            if (Number.isFinite(rawSource.latitude) && Number.isFinite(rawSource.longitude) && needsDecode &&
                (!prior || prior.latitude === rawSource.latitude && prior.longitude === rawSource.longitude) &&
                !(Number(before.detailsClocks?.['details.location']) > 0)) {
                ensure(details.location?.latitude === decoded.latitude && details.location?.longitude === decoded.longitude,
                    'Source coordinate unit migration failed');
            }
        }
        if (details.weather?.condition) counts.weather++;
        if (details.weather?.temperature !== '' && details.weather?.temperature != null) counts.temperature++;
        if (details.device && Object.values(details.device).some(Boolean)) counts.device++;
        if (Number.isFinite(details.occurredAt)) {
            counts.exactOccurredAt++;
            if (details.occurredAt % 60000 !== 0) counts.occurredAtWithSubMinutePrecision++;
        }
        if (details.recordedAt === null) counts.nullableRecordedAt++;
        else if (Number.isFinite(details.recordedAt)) counts.recordedAt++;
        if (details.format === 'markdown') counts.markdown++;
        if (details.pinnedAt > 0) counts.pinned++;
        const attachments = after.attachments || [];
        if (attachments.length) counts.attachmentEntries++;
        counts.attachments += attachments.length;
        counts.imageAttachments += attachments.filter(item => item.kind === 'image').length;
        counts.imageAttachmentsWithDimensions += attachments.filter(item => item.kind === 'image' && item.width > 0 && item.height > 0).length;
        // A renderer can read these fields with BOTH portable panels removed.
        // This is an in-memory audit only; the stored capsules remain immutable.
        const standalone = { ...after, content: newParts.body };
        ensure(equal(Native.detailsForEntry(standalone), details), 'Native details still depend on Source panel');
        ensure(equal(standalone.attachments, after.attachments), 'Native attachments depend on Source panel');
        counts.nativeWithoutSourcePanel++;
    }
    ensure(equal(Native.migrateDoc(migrated), migrated), 'Migration is not idempotent');
    const result = clone(storage);
    if (!equal(original, migrated)) result.syncDoc = JSON.stringify(migrated);
    result[MARKER] = '1';
    ensure(equal(omit(result, ['syncDoc', MARKER]), omit(storage, ['syncDoc', MARKER])), 'Local preferences changed');
    return { storage: result, doc: migrated, originalDoc: original, counts,
        changed: !equal(storage, result), schemaMarkerChanged: storage[MARKER] !== '1' };
}

function safeMediaName(name) {
    ensure(typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,220}$/.test(name) && !name.includes('..'), 'Unsafe media filename');
    return name;
}
function mediaRequirements(doc, assets = []) {
    const references = new Map();
    function add(file, expectedHash, bytes, role) {
        file = safeMediaName(file);
        if (expectedHash) ensure(/^[a-f0-9]{64}$/i.test(expectedHash), 'Invalid expected media hash');
        if (bytes != null) ensure(Number.isSafeInteger(bytes) && bytes >= 0, 'Invalid expected media size');
        const existing = references.get(file);
        if (existing) {
            ensure(!existing.sha256 || !expectedHash || existing.sha256 === expectedHash.toLowerCase(), 'Conflicting expected media hash');
            ensure(existing.bytes == null || bytes == null || existing.bytes === bytes, 'Conflicting expected media size');
        }
        references.set(file, { filename: file, sha256: expectedHash?.toLowerCase() || existing?.sha256 || null,
            bytes: bytes ?? existing?.bytes ?? null, role: existing?.role || role });
    }
    for (const entry of Object.values(doc.diary.entries)) {
        if (!entry || entry.deleted) continue;
        for (const attachment of Attachments.list(entry)) {
            add(attachment.original?.path || Attachments.fileName(attachment.id), attachment.original?.sha256 || attachment.sha256,
                attachment.original?.bytes ?? (attachment.size > 0 ? attachment.size : null), attachment.kind === 'image' ? 'original-image' : 'original-attachment');
            if (attachment.preview) add(attachment.preview.path || Attachments.fileName(attachment.preview.id || attachment.id + '_t'),
                attachment.preview.sha256, attachment.preview.bytes, 'preview');
        }
        for (const asset of Native.unpackContent(entry.content).source?.assets || []) assets = assets.concat([asset]);
    }
    for (const asset of assets) {
        ensure(object(asset) && typeof asset.id === 'string' && Attachments.validId(asset.id), 'Invalid source asset');
        add(asset.filename || Attachments.fileName(asset.id), asset.sha256, asset.bytes, 'original-image');
        if (asset.thumbnail) add(asset.thumbnail, asset.thumbnailSha256, asset.thumbnailBytes, 'preview');
    }
    return [...references.values()].sort((a, b) => a.filename.localeCompare(b.filename));
}
function hashMediaDirectory(mediaDir) {
    ensure(fs.existsSync(mediaDir) && fs.lstatSync(mediaDir).isDirectory() && !fs.lstatSync(mediaDir).isSymbolicLink(), 'Media directory is missing or unsafe');
    const result = [];
    function walk(dir, prefix) {
        for (const name of fs.readdirSync(dir).sort()) {
            const file = path.join(dir, name), rel = prefix + name, stat = fs.lstatSync(file);
            ensure(!stat.isSymbolicLink(), 'Media symlinks are not allowed');
            if (stat.isDirectory()) walk(file, rel + '/');
            else {
                ensure(stat.isFile(), 'Unsupported media filesystem entry');
                const bytes = fs.readFileSync(file);
                result.push({ filename: rel, bytes: bytes.length, sha256: sha256(bytes) });
            }
        }
    }
    walk(mediaDir, '');
    return result;
}
function auditMedia(mediaDir, doc, assets = []) {
    const files = hashMediaDirectory(mediaDir), byName = new Map(files.map(file => [file.filename, file]));
    const requirements = mediaRequirements(doc, assets);
    for (const expected of requirements) {
        const actual = byName.get(expected.filename);
        ensure(actual, 'A referenced original or preview is missing');
        ensure(!expected.sha256 || expected.sha256 === actual.sha256, 'Original or preview SHA256 mismatch');
        ensure(expected.bytes == null || expected.bytes === actual.bytes, 'Original or preview byte size mismatch');
    }
    return { files, requirements, manifestSha256: sha256(JSON.stringify(files)), counts: {
        files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0),
        referencedFiles: requirements.length, expectedHashVerified: requirements.filter(r => r.sha256).length,
        originalImages: requirements.filter(r => r.role === 'original-image').length,
        otherOriginalAttachments: requirements.filter(r => r.role === 'original-attachment').length,
        previews: requirements.filter(r => r.role === 'preview').length } };
}

function appIsRunning(commands) {
    return commands.some(command => {
        const text = String(command).replace(/^\s*\d+\s+/, '').trim();
        // A renamed/copied bundle must not bypass the stop check. Electron main
        // processes are conservatively blocked too; renderer/helpers are ignored.
        return /\.app\/Contents\/MacOS\/(?:Chronicle|我的日历|Electron)(?:\s|$)/i.test(text) && !/\s--type=/.test(text)
            || /(?:^|[\\/])(?:Chronicle|我的日历|calendar-desktop|electron)\.exe(?:"?\s|"?$)/i.test(text) && !/\s--type=/.test(text);
    });
}
function runningCommands() {
    try {
        if (process.platform === 'win32') {
            return cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
                'Get-CimInstance Win32_Process | ForEach-Object { $_.ExecutablePath + " " + $_.CommandLine }'], { encoding: 'utf8' }).split(/\r?\n/);
        }
        return cp.execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n');
    } catch (_) { throw new Error('Cannot verify that Chronicle has stopped'); }
}
function assertStopped(getCommands = runningCommands) { ensure(!appIsRunning(getCommands()), 'Please quit Chronicle and development Electron before applying'); }
function readRegular(file) {
    const stat = fs.lstatSync(file);
    ensure(stat.isFile() && !stat.isSymbolicLink(), 'Storage must be a regular non-symlink file');
    return fs.readFileSync(file);
}
function build(options) {
    const before = readRegular(options.storagePath), beforeSha = sha256(before);
    const result = migrateStorage(safeJson(before, 'Storage'));
    const assets = options.assetManifest ? safeJson(readRegular(options.assetManifest), 'Asset manifest') : [];
    ensure(Array.isArray(assets), 'Asset manifest must be an array');
    const media = auditMedia(options.mediaDir, result.doc, assets);
    const after = result.changed ? Buffer.from(JSON.stringify(result.storage, null, 2) + '\n') : before;
    ensure(sha256(readRegular(options.storagePath)) === beforeSha, 'Storage changed while auditing; run again');
    const mediaAgain = hashMediaDirectory(options.mediaDir);
    ensure(equal(media.files, mediaAgain), 'Media changed while auditing; run again');
    return { before, after, result, media, report: { version: 1, status: 'validated_dry_run',
        storageSha256: beforeSha, snapshotSha256: sha256(after), changed: result.changed,
        schemaMarker: MARKER, schemaMarkerChanged: result.schemaMarkerChanged, diary: result.counts,
        media: { ...media.counts, manifestSha256: media.manifestSha256, unchangedAfterAudit: true },
        checks: { visibleFieldsUnchanged: true, sourceCapsulesUnchanged: true, createdAtUnchanged: true,
            nonDiaryUnchanged: true, localPreferencesUnchanged: true, nativeFieldsDirectlyReadable: true, idempotent: true } } };
}
function applyMigration(options, plan, dependencies = {}) {
    ensure(typeof options.expectedSha === 'string' && /^[a-f0-9]{64}$/i.test(options.expectedSha), '--apply requires --expected-sha SHA256');
    ensure(plan.report.storageSha256 === options.expectedSha.toLowerCase(), 'Expected storage SHA256 does not match; regenerate preview');
    const checkStopped = () => assertStopped(dependencies.getCommands || runningCommands);
    checkStopped();
    const lockPath = options.storagePath + '.native-migration.lock';
    let lock, temporary;
    try {
        lock = fs.openSync(lockPath, 'wx', 0o600);
        ensure(sha256(readRegular(options.storagePath)) === options.expectedSha.toLowerCase(), 'Storage changed before apply');
        ensure(equal(hashMediaDirectory(options.mediaDir), plan.media.files), 'Media changed before apply');
        if (!plan.result.changed) return { ...plan.report, status: 'unchanged', applied: false };
        const backupDir = options.backupDir || path.join(path.dirname(options.storagePath), '_merge_backup',
            'native-diary-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + plan.report.storageSha256.slice(0, 12));
        ensure(!fs.existsSync(backupDir), 'Backup directory already exists; choose a fresh directory');
        fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
        privateWrite(path.join(backupDir, 'calendar_storage.before.json'), plan.before, true);
        privateJson(path.join(backupDir, 'media-before.sha256.json'), plan.media, true);
        privateJson(path.join(backupDir, 'audit-before.json'), plan.report, true);
        ensure(sha256(readRegular(path.join(backupDir, 'calendar_storage.before.json'))) === plan.report.storageSha256, 'Backup verification failed');
        temporary = options.storagePath + '.native-' + process.pid + '-' + crypto.randomBytes(8).toString('hex') + '.tmp';
        privateWrite(temporary, plan.after, true);
        ensure(sha256(readRegular(temporary)) === plan.report.snapshotSha256, 'Staged storage verification failed');
        // All fallible validation is before the single atomic replacement.
        checkStopped();
        ensure(sha256(readRegular(options.storagePath)) === options.expectedSha.toLowerCase(), 'Storage changed while staging; original retained');
        ensure(equal(hashMediaDirectory(options.mediaDir), plan.media.files), 'Media changed while staging; original retained');
        fs.renameSync(temporary, options.storagePath); temporary = null;
        return { ...plan.report, status: 'applied', applied: true, backupDir };
    } finally {
        if (temporary) try { fs.unlinkSync(temporary); } catch (_) {}
        if (lock !== undefined) {
            try { fs.closeSync(lock); } catch (_) {}
            try { fs.unlinkSync(lockPath); } catch (_) {}
        }
    }
}
function argumentsFor(argv) {
    const project = path.resolve(__dirname, '..');
    const out = { storagePath: path.join(project, 'calendar_storage.json') };
    const fields = { '--storage': 'storagePath', '--media-dir': 'mediaDir', '--snapshot': 'snapshot', '--report': 'report',
        '--asset-manifest': 'assetManifest', '--backup-dir': 'backupDir', '--expected-sha': 'expectedSha' };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--apply') { out.apply = true; continue; }
        ensure(fields[argv[i]] && argv[i + 1] && !argv[i + 1].startsWith('--'), 'Unknown or incomplete migration argument');
        out[fields[argv[i]]] = argv[++i];
    }
    out.storagePath = path.resolve(out.storagePath);
    const directory = path.dirname(out.storagePath), audit = path.join(directory, '.mac-build', 'native-diary-migration');
    for (const [field, fallback] of Object.entries({ mediaDir: path.join(directory, 'media'), snapshot: path.join(audit, 'staged-calendar-storage.json'),
        report: path.join(audit, 'migration-report.json') })) out[field] = path.resolve(out[field] || fallback);
    for (const field of ['assetManifest', 'backupDir']) if (out[field]) out[field] = path.resolve(out[field]);
    if (out.apply) ensure(/^[a-f0-9]{64}$/i.test(out.expectedSha || ''), '--apply requires --expected-sha SHA256');
    return out;
}
function run(options, dependencies) {
    function canonical(file) {
        const absolute = path.resolve(file);
        return fs.existsSync(absolute) ? fs.realpathSync(absolute) : path.join(canonical(path.dirname(absolute)), path.basename(absolute));
    }
    const manifestPath = options.report + '.media.json';
    const outputs = [options.snapshot, options.report, manifestPath].map(canonical);
    const protectedFiles = [options.storagePath, options.assetManifest].filter(Boolean).map(canonical);
    ensure(new Set(outputs).size === outputs.length, 'Migration output paths overlap');
    for (const file of outputs) {
        ensure(!protectedFiles.includes(file), 'Output must not overwrite input storage or asset manifest');
        const relative = path.relative(canonical(options.mediaDir), file);
        ensure(relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative), 'Output must be outside media directory');
        if (fs.existsSync(file)) ensure(!fs.lstatSync(file).isSymbolicLink(), 'Output must not be a symlink');
    }
    const plan = build(options);
    privateWrite(options.snapshot, plan.after);
    privateJson(manifestPath, plan.media);
    privateJson(options.report, plan.report);
    if (options.apply) {
        plan.report = applyMigration(options, plan, dependencies);
        // The data commit already succeeded. A report error must not falsely
        // claim rollback; the immutable before backup remains available.
        try { privateJson(options.report, plan.report); }
        catch (_) { plan.report.reportWriteWarning = true; }
    }
    return plan.report;
}
if (require.main === module) {
    try { console.log(JSON.stringify(run(argumentsFor(process.argv.slice(2))))); }
    catch (error) { console.error('Native diary migration stopped: ' + String(error.message).split('\n')[0]); process.exitCode = 1; }
}
module.exports = { MARKER, sha256, migrateStorage, mediaRequirements, hashMediaDirectory, auditMedia,
    appIsRunning, assertStopped, build, applyMigration, argumentsFor, run };
