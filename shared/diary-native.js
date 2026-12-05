/* Native diary details with a portable, field-versioned legacy content carrier. */
(function (root, factory) {
    let source = root && root.ChronicleDiarySource;
    if (!source && typeof require === 'function') source = require('./diary-import-source');
    const api = factory(source);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryNative = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Source) {
    'use strict';
    const PREFIX = '\n\n<!-- ChronicleDetails:v1:';
    const GENERIC_PREFIX = '\n\n<!-- ChronicleDetails:';
    const SUFFIX = ' -->';
    const MAX_BYTES = 512 * 1024;
    const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });
    const timeZones = new Map(), dateFormatters = new Map();
    // Content is immutable text: its exact value is a safe cache key even when
    // callers mutate entry objects in place. Never expose cached objects.
    const contentCache = new Map(), CONTENT_CACHE_BYTES = 32 * 1024 * 1024, CONTENT_CACHE_ENTRIES = 2048;
    let contentCacheBytes = 0;
    let contentCacheHits = 0, contentCacheMisses = 0;
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) { let n = i; for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; crcTable[i] = n >>> 0; }
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    // 字符串、布尔值、有限数字原样返回（JSON 往返后也是它自己），只有对象和数组才真正复制；规范化每条日记要复制几十个小字段。
    const clone = value => typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ? value : JSON.parse(JSON.stringify(value));
    const stable = value => Array.isArray(value) ? '[' + value.map(stable).join(',') + ']'
        : object(value) ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}'
        : JSON.stringify(value === undefined ? null : value);
    const equal = (a, b) => stable(a) === stable(b);
    const clock = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
    const timestamp = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

    function checksum(bytes) {
        let crc = -1;
        // 下标循环比迭代器快一个数量级；合并大量日记时这里是热点。
        for (let index = 0, length = bytes.length; index < length; index++) crc = crcTable[(crc ^ bytes[index]) & 255] ^ (crc >>> 8);
        return ((crc ^ -1) >>> 0).toString(16).padStart(8, '0');
    }
    function base64(bytes) {
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
        let text = '';
        for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
        return btoa(text);
    }
    function unbase64(text) {
        if (!text || text.length > Math.ceil(MAX_BYTES / 3) * 4 || text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error('Invalid native details encoding');
        const bytes = typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(text, 'base64')) : Uint8Array.from(atob(text), char => char.charCodeAt(0));
        if (bytes.length > MAX_BYTES || base64(bytes) !== text) throw new Error('Invalid native details encoding');
        return bytes;
    }
    function safeJson(value, depth = 0) {
        if (depth > 80) throw new TypeError('Native details nesting is too deep');
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        if (Array.isArray(value)) return value.map(item => safeJson(item, depth + 1));
        if (object(value)) return Object.fromEntries(Object.keys(value).map(key => [key, safeJson(value[key], depth + 1)]));
        throw new TypeError('Native details must contain JSON values');
    }
    function validTimeZone(value) {
        if (typeof value !== 'string' || !value) return false;
        if (timeZones.has(value)) return timeZones.get(value);
        try { new Intl.DateTimeFormat('en', { timeZone: value }); timeZones.set(value, true); return true; }
        catch (_) { timeZones.set(value, false); return false; }
    }
    function defaults() {
        return { occurredAt: null, recordedAt: null, modifiedAt: null, timeZone: 'Asia/Shanghai',
            location: { address: '', latitude: null, longitude: null, accuracy: null, capturedAt: null },
            weather: { condition: '', temperature: '', code: null, capturedAt: null },
            device: { name: '', platform: '', osVersion: '', appVersion: '' },
            appearance: { color: '', backgroundType: null }, format: 'plain', pinnedAt: 0,
            trashedAt: 0, hidden: false, template: false, draft: false, revisionOf: null, revisionAt: 0 };
    }
    function normalizeDetails(input) {
        const base = defaults(), result = { ...base, ...(object(input) ? safeJson(input) : {}) };
        for (const field of ['occurredAt', 'recordedAt', 'modifiedAt']) result[field] = timestamp(result[field]);
        for (const field of ['pinnedAt', 'trashedAt', 'revisionAt']) result[field] = timestamp(result[field]) || 0;
        for (const field of ['hidden', 'template', 'draft']) result[field] = result[field] === true;
        result.revisionOf = typeof result.revisionOf === 'string' && result.revisionOf ? result.revisionOf : null;
        result.timeZone = validTimeZone(result.timeZone) ? result.timeZone : 'Asia/Shanghai';
        result.format = result.format === 'markdown' ? 'markdown' : 'plain';
        for (const field of ['location', 'weather', 'device', 'appearance']) {
            result[field] = result[field] === null ? null : { ...base[field], ...(object(result[field]) ? result[field] : {}) };
        }
        return result;
    }
    function createDetails(options = {}) {
        const now = timestamp(options.now) === null ? Date.now() : options.now;
        const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return normalizeDetails({ occurredAt: now, recordedAt: now, modifiedAt: now,
            timeZone: options.timeZone || localZone || 'Asia/Shanghai', device: options.device || {} });
    }
    function sourceCoordinates(latitude, longitude) {
        const lat = typeof latitude === 'number' ? latitude : null;
        const lon = typeof longitude === 'number' ? longitude : null;
        const valid = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180;
        // Yiben Android RecordActivity.g4 stores Location values multiplied by
        // 1000; Map2Activity decodes them before display. Accept ordinary degree
        // pairs too. Never guess for a partial or still-invalid pair.
        if (!valid(lat, lon) && Number.isFinite(lat) && Number.isFinite(lon) &&
            Math.abs(lat) > 1000 && Math.abs(lon) > 1000 && valid(lat / 1000, lon / 1000)) {
            return { latitude: lat / 1000, longitude: lon / 1000 };
        }
        return { latitude: lat, longitude: lon };
    }
    function sourceDetails(source) {
        const record = source && source.record;
        if (!object(record)) return null;
        const coordinates = sourceCoordinates(record.latitude, record.longitude);
        return normalizeDetails({ occurredAt: timestamp(record.createTime), recordedAt: timestamp(record.recordTime),
            modifiedAt: timestamp(record.updateTime), timeZone: 'Asia/Shanghai',
            location: { address: record.address || '', ...coordinates, accuracy: null, capturedAt: null },
            weather: { condition: record.weather || '', temperature: record.temperature ?? '', code: null, capturedAt: null },
            device: { name: record.device || '', platform: '', osVersion: '', appVersion: '' },
            appearance: { color: record.color || '', backgroundType: record.bt ?? null },
            format: record.contentType === 1 ? 'markdown' : 'plain', pinnedAt: timestamp(record.top) || 0 });
    }
    function sourceAttachments(source) {
        return (source && Array.isArray(source.assets) ? source.assets : [])
            .filter(asset => object(asset) && typeof asset.id === 'string' && asset.id)
            .map(asset => {
            const result = { id: asset.id, kind: 'image', mime: asset.mime || 'image/jpeg', name: asset.sourceName || asset.filename || '',
                size: Number(asset.bytes) || 0, sha256: asset.sha256 || '',
                original: { path: asset.filename || (asset.id + '.jpg'), sha256: asset.sha256 || '', bytes: Number(asset.bytes) || 0, mime: asset.mime || 'image/jpeg' } };
            for (const dimension of ['width', 'height']) {
                if (Number.isFinite(asset[dimension]) && asset[dimension] > 0) result[dimension] = asset[dimension];
            }
            if (asset.thumbnail) result.preview = { path: asset.thumbnail, mime: 'image/jpeg', sha256: asset.thumbnailSha256 || '', bytes: Number(asset.thumbnailBytes) || 0 };
            return result;
        });
    }
    function validRecord(value) {
        return object(value) && value.version === 1 && object(value.details) && Array.isArray(value.attachments) &&
            typeof value.mood === 'string' && object(value.clocks) && Object.values(value.clocks).every(item => typeof item === 'number' && Number.isFinite(item) && item >= 0) &&
            typeof value.fingerprint === 'string' && /^[0-9a-f]{8}$/.test(value.fingerprint);
    }
    function decodeContent(content) {
        const text = typeof content === 'string' ? content : '';
        const sourcePart = Source ? Source.unpack(text) : { body: text, source: null, capsule: '' };
        const result = { body: sourcePart.body, source: sourcePart.source, sourceCapsule: sourcePart.capsule,
            capsule: '', details: null, attachments: null, mood: null, clocks: {}, record: null };
        const start = sourcePart.body.lastIndexOf(PREFIX);
        if (start < 0) return result;
        const tail = sourcePart.body.slice(start), separator = tail.lastIndexOf(':');
        if (!tail.endsWith(SUFFIX) || separator < PREFIX.length) return result;
        const expected = tail.slice(separator + 1, -SUFFIX.length);
        if (!/^[0-9a-f]{8}$/i.test(expected)) return result;
        try {
            const bytes = unbase64(tail.slice(PREFIX.length, separator));
            if (checksum(bytes) !== expected.toLowerCase()) return result;
            const record = JSON.parse(decoder.decode(bytes));
            if (!validRecord(record)) return result;
            safeJson(record);
            return { ...result, body: sourcePart.body.slice(0, start), capsule: tail, details: normalizeDetails(record.details),
                attachments: clone(record.attachments), mood: record.mood, clocks: { ...record.clocks }, record };
        } catch (_) { return result; }
    }
    function parsedContent(content) {
        const text = typeof content === 'string' ? content : '';
        let item = contentCache.get(text);
        if (item) {
            contentCacheHits++; contentCache.delete(text); contentCache.set(text, item);
            const value = item.value, sourceStart = text.length - value.sourceLength;
            return { body: text.slice(0, value.bodyLength), source: value.fields.source,
                sourceCapsule: value.sourceLength ? text.slice(sourceStart) : '',
                capsule: value.nativeLength ? text.slice(value.bodyLength, sourceStart) : '',
                details: value.fields.details, attachments: value.fields.attachments, mood: value.fields.mood,
                clocks: value.fields.clocks, record: value.fields.record };
        }
        contentCacheMisses++;
        const parsed = decodeContent(text), { body, capsule, sourceCapsule, ...fields } = parsed;
        // Keep offsets, not duplicate copies of the encoded tails/body. Count
        // retained text and decoded JSON conservatively as UTF-16 payload bytes.
        const value = { fields, bodyLength: body.length, nativeLength: capsule.length, sourceLength: sourceCapsule.length };
        const bytes = 2 * (text.length + JSON.stringify(fields).length) + 256;
        if (bytes <= CONTENT_CACHE_BYTES) {
            while (contentCache.size && (contentCacheBytes + bytes > CONTENT_CACHE_BYTES || contentCache.size >= CONTENT_CACHE_ENTRIES)) {
                const oldest = contentCache.keys().next().value; contentCacheBytes -= contentCache.get(oldest).bytes; contentCache.delete(oldest);
            }
            contentCache.set(text, { value, bytes }); contentCacheBytes += bytes;
        }
        return parsed;
    }
    function unpackContent(content) { return clone(parsedContent(content)); }
    function visibleBody(content) { return parsedContent(content).body; }
    function replaceBody(original, newBody) {
        if (typeof original !== 'string' || typeof newBody !== 'string') throw new TypeError('Diary body must be text');
        const parsed = parsedContent(original);
        if (parsed.capsule) return newBody + parsed.capsule + parsed.sourceCapsule;
        const sourceBody = Source ? Source.unpack(original).body : original;
        const marker = sourceBody.lastIndexOf(GENERIC_PREFIX);
        const nativeTail = marker >= 0 ? sourceBody.slice(marker) : '';
        const body = nativeTail && !newBody.includes(nativeTail) ? newBody + nativeTail : newBody;
        return Source ? Source.replaceBody(original, body) : body;
    }
    function primaryEntryKey(entry, body = visibleBody(entry.content)) {
        return stable({ title: entry.title || '', body,
            category: entry.category || '', tags: entry.tags || [], images: entry.images || [],
            createdAt: entry.createdAt || 0 });
    }
    function fingerprint(entry, body) {
        // Keep the original v1 fingerprint wire shape, including date, even
        // though date is excluded from body tie-breaking once it is derived.
        return checksum(encoder.encode(stable({ date: entry.date || '', ...JSON.parse(primaryEntryKey(entry, body)) })));
    }
    function values(record) {
        return { ...Object.fromEntries(Object.entries(record.details).map(([key, value]) => ['details.' + key, value])),
            attachments: record.attachments, mood: record.mood };
    }
    function mergeRecords(left, right) {
        if (!left) return right && clone(right);
        if (!right) return clone(left);
        const a = values(left), b = values(right), merged = {}, clocks = {};
        for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
            const ta = clock(left.clocks[field]), tb = clock(right.clocks[field]);
            // 时钟相同且两边就是同一个值时不必序列化比较（结果必为“不换”）。
            const useB = !own(a, field) || (own(b, field) && (tb > ta || (ta === tb && b[field] !== a[field] && stable(b[field]) > stable(a[field]))));
            merged[field] = clone(useB ? b[field] : a[field]);
            clocks[field] = useB ? tb : ta;
        }
        return { version: 1, details: Object.fromEntries(Object.entries(merged).filter(([key]) => key.startsWith('details.')).map(([key, value]) => [key.slice(8), value])),
            attachments: merged.attachments || [], mood: merged.mood || '', clocks, fingerprint: right.fingerprint || left.fingerprint };
    }
    function makeRecord(details, attachments, mood, clocks = {}) {
        const result = { version: 1, details: normalizeDetails(details), attachments: Array.isArray(attachments) ? safeJson(attachments) : [],
            mood: typeof mood === 'string' ? mood : '', clocks: {}, fingerprint: '00000000' };
        for (const field of Object.keys(values(result))) result.clocks[field] = clock(clocks[field]);
        return result;
    }
    function resolve(entry) {
        if (!entry || entry.deleted) return null;
        const parsed = parsedContent(entry.content);
        const baseline = sourceDetails(parsed.source);
        let result = parsed.record ? makeRecord(parsed.details, parsed.attachments, parsed.mood, parsed.clocks) : null;
        if (object(entry.details) || Array.isArray(entry.attachments)) {
            const local = makeRecord(entry.details || result?.details || baseline, entry.attachments || result?.attachments || sourceAttachments(parsed.source),
                typeof entry.mood === 'string' ? entry.mood : result?.mood || '', entry.detailsClocks || {});
            result = mergeRecords(result, local);
        }
        if (!result && baseline) result = makeRecord(baseline, sourceAttachments(parsed.source), entry.mood || '');
        if (!result) return null;
        // Earlier builds materialized the encoded source pair as native fields.
        // Repair only the exact untouched pair (clock 0), retaining any other
        // location properties and all explicit user edits.
        const raw = parsed.source && parsed.source.record, location = result.details.location;
        if (baseline && raw && location && clock(result.clocks['details.location']) === 0 &&
            location.latitude === raw.latitude && location.longitude === raw.longitude &&
            (baseline.location.latitude !== raw.latitude || baseline.location.longitude !== raw.longitude)) {
            result.details.location = { ...location, latitude: baseline.location.latitude, longitude: baseline.location.longitude };
        }
        const savedDate = parsed.record && typeof parsed.record.dateKey === 'string' && parsed.record.dateKey
            ? parsed.record.dateKey : dateKeyForTimestamp(parsed.record?.details?.occurredAt ?? baseline?.occurredAt,
                parsed.record?.details?.timeZone || baseline?.timeZone || result.details.timeZone);
        const currentDate = dateKeyForTimestamp(result.details.occurredAt, result.details.timeZone);
        // An old client can edit its supported date field while retaining an
        // older Details carrier. That is a date edit only if it differs from the
        // date the carrier represented; an ordinary stale body edit is not.
        if (savedDate && entry.date && entry.date !== savedDate && entry.date !== currentDate &&
            clock(entry.updatedAt) > Math.max(clock(result.clocks['details.occurredAt']), clock(result.clocks['details.timeZone']))) {
            const parts = dateTimeParts(result.details.occurredAt, result.details.timeZone);
            if (parts) try {
                result.details.occurredAt = timestampForDateTime(entry.date, parts.time, result.details.timeZone, result.details.occurredAt);
                result.clocks['details.occurredAt'] = clock(entry.updatedAt);
            } catch (_) { /* Preserve invalid legacy data rather than inventing a date. */ }
        }
        const entryFingerprint = fingerprint(entry, parsed.body);
        const changedLegacyBody = parsed.record && parsed.record.fingerprint !== entryFingerprint;
        const changedImportedBody = !parsed.record && parsed.source && sourceBodyChanged(entry, parsed);
        if ((changedLegacyBody || changedImportedBody) && clock(entry.updatedAt) > clock(result.clocks['details.modifiedAt'])) {
            result.details.modifiedAt = clock(entry.updatedAt);
            result.clocks['details.modifiedAt'] = clock(entry.updatedAt);
        }
        result.fingerprint = entryFingerprint;
        return result;
    }
    function serializeRecord(record) {
        const bytes = encoder.encode(stable(record));
        if (bytes.length > MAX_BYTES) throw new RangeError('Native diary details exceed 512 KiB');
        return PREFIX + base64(bytes) + ':' + checksum(bytes) + SUFFIX;
    }
    function sourceBodyChanged(entry, parsed) {
        const record = parsed.source && parsed.source.record;
        return record && ((typeof record.content === 'string' && parsed.body !== record.content) ||
            (typeof record.title === 'string' && String(entry.title || '') !== record.title.trim()));
    }
    function project(entry, record, sourcePart) {
        if (!record) return { ...entry };
        const parsed = parsedContent(entry.content);
        const source = sourcePart || parsed;
        const baseline = sourceDetails(source.source);
        if (clock(record.clocks.attachments) > 0) {
            // Old clients silently capped images at 20. The independently
            // versioned descriptor list is authoritative for native images;
            // retain additional legacy-only references as well.
            const nativeIds = record.attachments.filter(item => item && item.kind === 'image' && typeof item.id === 'string').map(item => item.id);
            entry = { ...entry, images: [...new Set([...nativeIds, ...(entry.images || [])])] };
        }
        const nativeDate = dateKeyForTimestamp(record.details.occurredAt, record.details.timeZone);
        if (nativeDate && (clock(record.clocks['details.occurredAt']) > 0 || clock(record.clocks['details.timeZone']) > 0)) {
            entry = { ...entry, date: nativeDate };
        }
        const onlyDerivedClock = Object.entries(record.clocks).every(([field, value]) => value === 0 || field === 'details.modifiedAt' || field === 'details.occurredAt');
        let recoverableOccurred = baseline && record.details.occurredAt === baseline.occurredAt;
        if (baseline && !recoverableOccurred && clock(record.clocks['details.occurredAt']) === clock(entry.updatedAt)) {
            const parts = dateTimeParts(baseline.occurredAt, baseline.timeZone);
            if (parts) try { recoverableOccurred = record.details.occurredAt === timestampForDateTime(entry.date, parts.time, baseline.timeZone, baseline.occurredAt); } catch (_) {}
        }
        const recoverableModified = baseline && (record.details.modifiedAt === baseline.modifiedAt ||
            ((sourceBodyChanged(entry, { ...source, body: parsed.body }) || record.details.occurredAt !== baseline.occurredAt) && record.details.modifiedAt === clock(entry.updatedAt)));
        // A legacy edit of Source-only text is still fully recoverable from that
        // text, source and entry.updatedAt. Do not alter its wire content merely
        // to materialize a derived modifiedAt field.
        const pristineSource = baseline && onlyDerivedClock && recoverableModified && recoverableOccurred &&
            equal({ ...record.details, modifiedAt: baseline.modifiedAt, occurredAt: baseline.occurredAt }, baseline) &&
            equal(record.attachments, sourceAttachments(source.source)) && record.mood === (entry.mood || '');
        record.fingerprint = fingerprint(entry, parsed.body);
        record.dateKey = entry.date || '';
        const capsule = pristineSource && !parsed.capsule ? '' : serializeRecord(record);
        return { ...entry, details: clone(record.details), detailsClocks: { ...record.clocks },
            attachments: clone(record.attachments), mood: record.mood,
            content: parsed.body + capsule + (source.sourceCapsule || '') };
    }
    function normalizeEntry(entry) { return project(entry, resolve(entry)); }
    // A tag alias changes only presentation. Preserve the original record clocks,
    // body and import capsule instead of treating it as a fresh body edit.
    function retagEntry(entry, tags) { return project({ ...entry, tags }, resolve(entry)); }
    function detailsForEntry(entry) { const record = resolve(entry); return record ? clone(record.details) : defaults(); }
    function diffDetails(before, after) {
        return Object.fromEntries(Object.entries(object(after) ? after : {})
            .filter(([key, value]) => !own(before, key) || !equal(value, before[key]))
            .map(([key, value]) => [key, safeJson(value)]));
    }
    function prepareSave(existing, next, input, stamp) {
        const previous = existing && !existing.deleted ? existing : null;
        const prior = resolve(previous), incoming = resolve(next);
        const parsed = parsedContent(next.content), oldParsed = parsedContent(previous && previous.content);
        const source = parsed.source ? parsed : oldParsed.source ? oldParsed : parsed;
        let record = mergeRecords(prior, incoming);
        if (!record && !object(input.details) && !Array.isArray(input.attachments)) return next;
        if (!record) record = makeRecord(defaults(), [], next.mood || '');
        let nativeChanged = false;
        const patch = previous && own(input, 'detailsBase') ? diffDetails(input.detailsBase, input.details) : (object(input.details) ? input.details : {});
        for (const [key, raw] of Object.entries(patch)) {
            if (key === 'modifiedAt' && previous) continue;
            const value = object(raw) && object(record.details[key]) ? { ...record.details[key], ...safeJson(raw) } : safeJson(raw);
            const normalized = normalizeDetails({ ...record.details, [key]: value })[key];
            if (!equal(record.details[key], normalized)) {
                record.details[key] = normalized; record.clocks['details.' + key] = stamp; nativeChanged = true;
            }
        }
        if (own(input, 'attachments') && (!previous || !own(input, 'attachmentsBase') || !equal(input.attachments, input.attachmentsBase))) {
            const attachments = Array.isArray(input.attachments) ? safeJson(input.attachments) : [];
            if (!equal(record.attachments, attachments)) { record.attachments = attachments; record.clocks.attachments = stamp; nativeChanged = true; }
        }
        if (own(input, 'mood') && (!previous || !own(input, 'moodBase') || !equal(input.mood, input.moodBase))) {
            const mood = typeof input.mood === 'string' ? input.mood : '';
            if (record.mood !== mood) { record.mood = mood; record.clocks.mood = stamp; nativeChanged = true; }
        }
        if (own(patch, 'occurredAt') || own(patch, 'timeZone')) {
            const date = dateKeyForTimestamp(record.details.occurredAt, record.details.timeZone);
            if (date) next = { ...next, date };
        } else if (previous && next.date !== previous.date &&
            (!own(input, 'detailsBase') || next.date !== dateKeyForTimestamp(input.detailsBase?.occurredAt, input.detailsBase?.timeZone))) {
            const parts = dateTimeParts(record.details.occurredAt, record.details.timeZone);
            if (parts) {
                record.details.occurredAt = timestampForDateTime(next.date, parts.time, record.details.timeZone, record.details.occurredAt);
                record.clocks['details.occurredAt'] = stamp;
                nativeChanged = true;
            }
        }
        const humanChanged = previous && (previous.date !== next.date || primaryEntryKey(previous) !== primaryEntryKey(next, parsed.body));
        if (previous && (nativeChanged || humanChanged)) {
            record.details.modifiedAt = stamp; record.clocks['details.modifiedAt'] = stamp;
        }
        // A new native note has no immutable import source to fall back to.
        if (!previous && !source.source) {
            record.details.modifiedAt = stamp;
            for (const field of Object.keys(values(record))) record.clocks[field] = stamp;
        }
        return project(next, record, source);
    }
    function mergeEntries(left, right, winner) {
        const record = mergeRecords(resolve(left), resolve(right));
        if (!record) return winner;
        const chosen = parsedContent(winner.content);
        const other = winner === left ? right : left;
        const otherPart = parsedContent(other && other.content);
        if (!resolve(winner) && other && fingerprint(winner, chosen.body) !== fingerprint(other, otherPart.body) &&
            clock(winner.updatedAt) > clock(record.clocks['details.modifiedAt'])) {
            record.details.modifiedAt = clock(winner.updatedAt); record.clocks['details.modifiedAt'] = clock(winner.updatedAt);
        }
        const source = chosen.source && otherPart.source
            ? (chosen.sourceCapsule >= otherPart.sourceCapsule ? chosen : otherPart)
            : chosen.source ? chosen : otherPart.source ? otherPart : chosen;
        return project(winner, record, source);
    }
    function migrateDoc(doc) {
        const result = clone(doc);
        if (result.diary && object(result.diary.entries)) {
            for (const [id, entry] of Object.entries(result.diary.entries)) if (entry && !entry.deleted) result.diary.entries[id] = normalizeEntry(entry);
        }
        return result;
    }
    function dateTimeParts(value, timeZone = 'Asia/Shanghai') {
        if (timestamp(value) === null || !validTimeZone(timeZone)) return null;
        if (!dateFormatters.has(timeZone)) dateFormatters.set(timeZone, new Intl.DateTimeFormat('en-GB', {
            timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
        const parts = dateFormatters.get(timeZone).formatToParts(new Date(value));
        const get = key => parts.find(part => part.type === key).value;
        return { date: Number(get('year')) + '-' + Number(get('month')) + '-' + Number(get('day')),
            inputDate: get('year') + '-' + get('month') + '-' + get('day'), time: get('hour') + ':' + get('minute'),
            hour: Number(get('hour')), minute: Number(get('minute')), second: Number(get('second')), millisecond: ((value % 1000) + 1000) % 1000 };
    }
    function dateKeyForTimestamp(value, timeZone) { return dateTimeParts(value, timeZone)?.date || ''; }
    function timestampForDateTime(date, time, timeZone, originalTimestamp) {
        const d = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(date)), t = /^(\d{2}):(\d{2})$/.exec(String(time));
        if (!d || !t || !validTimeZone(timeZone) || +t[1] > 23 || +t[2] > 59) throw new TypeError('Invalid diary date/time');
        const old = dateTimeParts(originalTimestamp, timeZone);
        const wantedDate = +d[1] + '-' + +d[2] + '-' + +d[3];
        if (old && old.date === wantedDate && old.time === time) return originalTimestamp;
        const second = old && old.time === time ? old.second : 0;
        const millisecond = old && old.time === time ? old.millisecond : 0;
        const target = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2], second, millisecond);
        let candidate = target;
        for (let i = 0; i < 4; i++) {
            const actual = dateTimeParts(candidate, timeZone), actualDate = actual.date.split('-').map(Number);
            const interpreted = Date.UTC(actualDate[0], actualDate[1] - 1, actualDate[2], actual.hour, actual.minute, actual.second, actual.millisecond);
            const delta = target - interpreted; candidate += delta; if (delta === 0) break;
        }
        const check = dateTimeParts(candidate, timeZone);
        if (check.date !== wantedDate || check.time !== time) throw new RangeError('This local diary time does not exist');
        return candidate;
    }
    return { normalizeDetails, createDetails, detailsForEntry, sourceCoordinates, sourceDetails, unpackContent, visibleBody, replaceBody,
        readCacheStats: () => ({ entries: contentCache.size, estimatedBytes: contentCacheBytes, maxBytes: CONTENT_CACHE_BYTES, maxEntries: CONTENT_CACHE_ENTRIES, hits: contentCacheHits, misses: contentCacheMisses }),
        diffDetails, normalizeEntry, retagEntry, prepareSave, mergeEntries, migrateDoc, dateTimeParts, dateKeyForTimestamp,
        timestampForDateTime, primaryEntryKey, checksum: text => checksum(encoder.encode(String(text))) };
});
