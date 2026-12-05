/** Conditional WebDAV probes; heavy reconciliation runs only for actual changes. */
(function (root, factory) {
    let model = root && root.CalendarSyncModel;
    if (!model && typeof require === 'function') { try { model = require('./sync-model.js'); } catch (_) {} }
    if (!model) throw new Error('同步引擎依赖 sync-model.js，请先加载它');
    let delta = root && root.CalendarSyncDelta;
    if (!delta && typeof require === 'function') { try { delta = require('./sync-delta.js'); } catch (_) {} }
    const api = factory(model, delta);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.CalendarSyncEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Model, Delta) {
    'use strict';
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };
    const DEFAULT_ACTIVE_INTERVAL = 30000, DEFAULT_IDLE_INTERVAL = 180000;
    const PUSH_DEBOUNCE_MS = 5000, RESUME_THROTTLE_MS = 30000, MAX_BACKOFF_MS = 300000;
    // 刚有改动（本机刚上传，或刚收到别的设备的改动）后，前台加查几次：两台设备来回编辑时不必等满一个检查周期。
    // 加查有上限（每次改动后最多 3 次、十分钟内最多 6 次），持续编辑也不会把请求额度耗在检查上；没有改动时仍按设置的节奏。
    const ACTIVITY_WINDOW_MS = 120000, ACTIVITY_MIN_INTERVAL_MS = 10000, ACTIVITY_FAST_PROBES = 3, ACTIVITY_FAST_PER_TEN_MINUTES = 6;
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

    async function sha256(text) {
        let provider = typeof globalThis !== 'undefined' && globalThis.crypto;
        if (!provider?.subtle && typeof require === 'function') {
            try { return require('crypto').createHash('sha256').update(text, 'utf8').digest('hex'); } catch (_) {}
        }
        if (!provider?.subtle) throw new Error(T('当前环境无法计算同步校验值'));
        const bytes = new TextEncoder().encode(text);
        return Array.from(new Uint8Array(await provider.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    // 同一段文本的校验值不必重算：保存一个日历格时，十几 MB 的日记部分一个字都没变。
    // 每个用途各记最近一次的“文本 → 校验值”；字符串不可变，按内容比较，不存在被别处改掉的问题。
    const hashMemo = new Map();
    async function sha256Cached(slot, text) {
        const previous = hashMemo.get(slot);
        if (previous && previous.text === text) return previous.hash;
        const hash = await sha256(text);
        hashMemo.set(slot, { text, hash });
        return hash;
    }
    async function fingerprint(doc) { return sha256(Model.stableStringify(doc)); }
    // 后台线程专用缓存（说明见 sync-model.js 的 enablePrivateCaches）。云端基线是一段十几 MB 的文本，
    // 两次同步之间通常一个字都没变：记住上一次解析出来的对象，文本相同就不再解析。
    let privateCaches = false, cloudBaseMemo = null;
    function enablePrivateCaches() { privateCaches = true; if (typeof Model.enablePrivateCaches === 'function') Model.enablePrivateCaches(); }
    function unwrapCloudBase(input) {
        if (!privateCaches || typeof input !== 'string') return unwrapDoc(input);
        if (cloudBaseMemo && cloudBaseMemo.text === input) return cloudBaseMemo.doc;
        const doc = unwrapDoc(input);
        cloudBaseMemo = { text: input, doc };
        return doc;
    }
    function unwrapDoc(input) {
        if (input === null || input === undefined) return null;
        let parsed = input;
        if (typeof input === 'string') { try { parsed = JSON.parse(input); } catch (_) { throw new Error(T('同步文档无法解析')); } }
        const doc = object(parsed) && object(parsed.doc) ? parsed.doc : parsed;
        if (!object(doc) || (!object(doc.tables) && !object(doc.diary))) throw new Error(T('同步文档格式不正确'));
        return doc;
    }

    const changeHash = name => /^device-.+-change-([a-f0-9]{64})\.json$/.exec(String(name || ''))?.[1] || null;
    const checkpointHash = name => /^device-.+-checkpoint-([a-f0-9]{64})\.json$/.exec(String(name || ''))?.[1] || null;
    async function validatedRemote(input, name) {
        try {
            const raw = unwrapDoc(input), expected = changeHash(name) || checkpointHash(name);
            if (expected && await sha256(Model.stableStringify(raw)) !== expected) throw new Error(T('增量同步文件校验失败'));
            return Model.normalizeDoc(raw);
        } catch (error) { error.remoteFileName = name; throw error; }
    }
    function providedFieldsSurvive(raw, normalized) {
        if(raw===null||typeof raw!=='object')return Object.is(raw,normalized);
        if(Array.isArray(raw))return Array.isArray(normalized)&&raw.length===normalized.length&&raw.every((value,index)=>providedFieldsSurvive(value,normalized[index]));
        return object(normalized)&&Object.keys(raw).every(key=>Object.prototype.hasOwnProperty.call(normalized,key)&&providedFieldsSurvive(raw[key],normalized[key]));
    }
    function compactionSafe(raw) {
        const unknown=(value,known)=>object(value)&&Object.keys(value).some(key=>!known.includes(key));
        if(unknown(raw,['version','tables','tags','usage','usageAnchor','diary','calendarMetadata'])||raw.version!==2)return false;
        for(const table of Object.values(raw.tables||{})){
            if(unknown(table,['name','order','updatedAt','deleted','archive','book','days','todos','dayTodos'])||unknown(table.archive,['archived','updatedAt'])||unknown(table.book,['id','name','updatedAt']))return false;
            for(const value of Object.values(table.days||{}))if(unknown(value,['text','color','tags','updatedAt','deleted']))return false;
            for(const values of [table.todos,...Object.values(table.dayTodos||{})])for(const value of Object.values(values||{}))if(unknown(value,['text','notes','notesUpdatedAt','done','urgent','important','createdAt','order','updatedAt','deleted']))return false;
        }
        for(const map of [raw.tags,raw.diary?.tags])for(const tag of Object.values(map||{}))if(unknown(tag,['order','updatedAt','deleted']))return false;
        for(const alias of Object.values(raw.diary?.tagMerges||{}))if(unknown(alias,['target','updatedAt']))return false;
        for(const usage of Object.values(raw.usage||{}))if(unknown(usage,['days','updatedAt']))return false;
        if(unknown(raw.usageAnchor,['date','updatedAt']))return false;
        if(unknown(raw.diary,['entries','categories','tags','tagMerges']))return false;
        for(const entry of Object.values(raw.diary?.entries||{}))if(unknown(entry,['date','title','content','category','tags','images','mood','createdAt','updatedAt','details','detailsClocks','attachments','deleted']))return false;
        for(const category of Object.values(raw.diary?.categories||{}))if(unknown(category,['name','color','order','updatedAt','deleted']))return false;
        for(const dates of Object.values(raw.calendarMetadata||{}))for(const record of Object.values(dates||{}))if(unknown(record,['version','values','details','clocks','sources','updatedAt']))return false;
        return true;
    }
    async function foldCloud(request) {
        const docs=request.base?[unwrapDoc(request.base)]:[],remoteFingerprints={};
        for(let i=0;i<(request.docs||[]).length;i++){const name=request.names?.[i];if(request.coverage&&request.owner){const envelope=typeof request.docs[i]==='string'?JSON.parse(request.docs[i]):request.docs[i];if(envelope?.version!==2||envelope?.deviceId!==request.owner)throw new Error(T('整理文件不属于本设备协议，原文件保留'));}if(request.coverage&&!compactionSafe(unwrapDoc(request.docs[i])))throw new Error(T('变更含未识别原始字段，不能安全整理；原文件保留'));const doc=await validatedRemote(request.docs[i],name);if(request.coverage&&!providedFieldsSurvive(unwrapDoc(request.docs[i]),doc))throw new Error(T('原始变更类型或字段不能完整保留，原文件不整理'));docs.push(doc);remoteFingerprints[name]=await fingerprint(doc);}
        const merged=Model.mergeDocs(docs),serialized=Model.stableStringify(merged);
        return{serialized,fingerprint:await sha256(serialized),remoteFingerprints};
    }
    async function verifyPublication(request) {
        const raw = unwrapDoc(request.content), serialized = Model.stableStringify(raw), hash = await sha256(serialized);
        if (hash !== request.hash || (changeHash(request.name) || checkpointHash(request.name)) !== request.hash) throw new Error(T('上传后的同步文件校验失败，本机数据已保留'));
        return { hash };
    }
    async function checkpoint(request) {
        const doc = Model.normalizeDoc(unwrapDoc(request.cloud)), covered = [];
        for(let i=0;i<(request.covered||[]).length;i++){if(!compactionSafe(unwrapDoc(request.covered[i])))throw new Error(T('未识别原始字段不能无损整理，原文件保留'));const raw=unwrapDoc(request.covered[i]),normalized=await validatedRemote(raw,request.coveredNames?.[i]);if(!providedFieldsSurvive(raw,normalized))throw new Error(T('原始覆盖字段不能完整保留，原文件不整理'));covered.push(normalized);}
        if (Model.stableStringify(Model.mergeDocs([doc].concat(covered))) !== Model.stableStringify(doc)) throw new Error(T('整理快照未完整包含待整理变更，原文件已保留'));
        const serialized = Model.stableStringify(doc), hash = await sha256(serialized);
        return { hash, payload: '{"version":2,"deviceId":' + JSON.stringify(request.deviceId) + ',"doc":' + serialized + '}', serialized };
    }

    // This ledger contains only small calendar/todo/tag values, never diary data.
    function validLegacyPath(path) {
        if (!Array.isArray(path) || path.some(key => typeof key !== 'string' || !key || key === '__proto__')) return false;
        if (path[0] !== 'tags' && path.some(key => key === 'prototype' || key === 'constructor')) return false;
        return (path[0] === 'tags' && path.length === 2) || (path[0] === 'tables' &&
            (path.length === 2 || (path.length === 3 && (path[2] === 'archive' || path[2] === 'book')) ||
                (path.length === 4 && ['days', 'todos'].includes(path[2])) || (path.length === 5 && path[2] === 'dayTodos')));
    }
    function validLegacyChange(change) {
        return object(change) && validLegacyPath(change.path) && Number.isFinite(change.timestamp) && change.timestamp > 0 &&
            (change.value === null || object(change.value));
    }
    function legacyCalendarFields(tables) {
        return Object.fromEntries(Object.entries(tables || {}).filter(([,table])=>object(table)).map(([id,table])=>
            [id,Object.fromEntries(Object.keys(table).filter(key=>key!=='calendarMetadata').map(key=>[key,table[key]]))]));
    }
    function snapshotLegacy(legacy) {
        const tables=JSON.parse(JSON.stringify(legacyCalendarFields(legacy?.tables)));
        // The ledger is canonical state, never part of the tiny legacy diff.
        // Keep its immutable reference for the worker's structured clone instead
        // of serializing all historical snapshots on every keystroke/save.
        for(const [id,table]of Object.entries(legacy?.tables||{}))if(tables[id]&&Object.hasOwn(table,'calendarMetadata'))tables[id].calendarMetadata=table.calendarMetadata;
        return {tables,customTags:(legacy?.customTags||[]).slice()};
    }
    function legacyItems(legacy) {
        const doc = Model.docFromLegacy(legacyCalendarFields(legacy?.tables), legacy?.customTags || [], 0), result = new Map();
        function add(path, raw) { const value = Object.assign({}, raw); delete value.updatedAt;
            result.set(JSON.stringify(path), { path, value, signature: JSON.stringify(value) }); }
        for (const [id, table] of Object.entries(doc.tables)) {
            add(['tables', id], { name: table.name, order: table.order });
            if (table.archive) add(['tables', id, 'archive'], table.archive);
            if (table.book) add(['tables', id, 'book'], table.book);
            for (const kind of ['days', 'todos']) for (const [key, value] of Object.entries(table[kind])) add(['tables', id, kind, key], value);
            for (const [day, todos] of Object.entries(table.dayTodos)) for (const [id2, value] of Object.entries(todos)) add(['tables', id, 'dayTodos', day, id2], value);
        }
        for (const [key, value] of Object.entries(doc.tags)) add(['tags', key], value);
        return result;
    }
    function sameLegacy(a, b) {
        const left = legacyItems(a), right = legacyItems(b);
        if (left.size !== right.size) return false;
        for (const [key, value] of left) if (right.get(key)?.signature !== value.signature) return false;
        return true;
    }
    function applyLegacyLedger(doc, config, changeTime) {
        const changes = config.legacyChanges || [];
        if (!Array.isArray(changes) || changes.some(change => !validLegacyChange(change))) throw new Error(T('待同步的本地修改记录格式不正确'));
        // 修改账本完整且为空：本机没有待并入的日历改动，文档保持原样（省掉一次全量合并）。
        if (config.legacyChangesComplete && !changes.length) return doc;
        let patch = Model.createEmptyDoc();
        if (!config.legacyChangesComplete) {
            // Bootstrap/old adapters still discover edits saved before notification.
            patch.tables = JSON.parse(JSON.stringify(doc.tables)); patch.tags = JSON.parse(JSON.stringify(doc.tags));
            Model.applyLegacyChanges(patch, config.legacy.tables || {}, config.legacy.customTags || [], changeTime);
        }
        // 只用来取新表的名称和顺序，不需要把几 MB 的日历记录信息再读一遍。
        const desired = Model.docFromLegacy(legacyCalendarFields(config.legacy.tables), config.legacy.customTags || [], 0);
        for (const change of changes.slice().sort((a, b) => a.path.length - b.path.length)) {
            const path = change.path, value = change.value === null ? { deleted: true, updatedAt: change.timestamp }
                : Object.assign({}, change.value, { updatedAt: change.timestamp });
            Model.observeTimestamp(change.timestamp);
            if (path[0] === 'tags') { Object.defineProperty(patch.tags, path[1], { value, enumerable: true, configurable: true, writable: true }); continue; }
            const id = path[1];
            if (path.length === 2 && change.value === null) { patch.tables[id] = value; continue; }
            let table = patch.tables[id];
            if (table?.deleted) continue;
            if (!table) {
                const base = doc.tables[id]?.deleted ? null : doc.tables[id];
                const meta = base || desired.tables[id] || {};
                table = patch.tables[id] = { name: meta.name || '未命名表格', order: meta.order || 0,
                    updatedAt: base?.updatedAt || change.timestamp, days: {}, todos: {}, dayTodos: {} };
            }
            if (path.length === 2) { Object.assign(table, value); continue; }
            if (path[2] === 'archive') { if (change.value !== null) table.archive = value; continue; }
            // 所属表格：缺失只代表旧数据没有这个字段，不当作移出表格。
            if (path[2] === 'book') { if (change.value !== null) table.book = value; continue; }
            if (path[2] === 'dayTodos') { if (!table.dayTodos[path[3]]) table.dayTodos[path[3]] = {}; table.dayTodos[path[3]][path[4]] = value; }
            else table[path[2]][path[3]] = value;
        }
        // Calendar-only deltas need their own link baseline before merging;
        // otherwise color-only edits and explicit text undo are indistinguishable.
        patch.diary = doc.diary;
        // doc 是本函数调用方刚规范化/合并出来的；patch 是新拼的，仍需规范化。
        return Model.mergeDocs([doc, patch], { normalized: [true, false] });
    }

    /** Pure worker entrypoint. Apply legacy edits BEFORE merging remote snapshots. */
    async function reconcileDocs(request) {
        const config = request || {}, localDocs = [...new Set(config.localDocs || [])].map(unwrapDoc).filter(Boolean);
        if(config.incremental&&localDocs.some(doc=>!compactionSafe(doc)))throw new Error(T('本机文档含未识别原始字段，保留原数据且尚未上传'));
        const initial = localDocs.length ? Model.normalizeDoc(localDocs[0]) : Model.createEmptyDoc();
        const baseFingerprint = config.baseFingerprint || await fingerprint(initial);
        let doc = localDocs.length > 1 ? Model.mergeDocs(localDocs) : initial;
        if (config.legacy) {
            const changeTime = Number.isFinite(config.localChangeTimestamp) && config.localChangeTimestamp > 0
                ? config.localChangeTimestamp : Model.nextTimestamp();
            Model.observeTimestamp(changeTime);
            doc = applyLegacyLedger(doc, config, changeTime);
        }
        const remotes = [], remoteFingerprints = {};
        let ownFingerprint = null;
        const ownName = 'device-' + String(config.deviceId || 'unknown') + '.json';
        for (let i = 0; i < (config.remoteDocs || []).length; i++) {
            const remote = unwrapDoc(config.remoteDocs[i]); if (!remote) continue;
            const name = (config.remoteNames || [])[i];
            const normalized = await validatedRemote(remote, name); remotes.push(normalized);
            if (typeof name === 'string' && name) {
                const hash = await fingerprint(normalized); remoteFingerprints[name] = hash;
                if (name === ownName) ownFingerprint = hash;
            }
        }
        if (config.ownRemoteDoc && !ownFingerprint) ownFingerprint = await fingerprint(Model.normalizeDoc(unwrapDoc(config.ownRemoteDoc)));
        let cloud = null, cloudSerialized = null, cloudFingerprint = null, publication = null;
        if (config.incremental && !config.localOnly) {
            const sources = config.cloudReset || !config.cloudBase ? [] : [unwrapCloudBase(config.cloudBase)];
            // remotes 已由 validatedRemote 规范化；云端基线是字符串，需解析并规范化一次。
            cloud = Model.mergeDocs(sources.concat(remotes), { normalized: sources.map(() => false).concat(remotes.map(() => true)) });
            cloudSerialized = Model.stableStringify(cloud); cloudFingerprint = await sha256Cached('cloud', cloudSerialized);
            doc = Model.mergeDocs([doc, cloud], { normalized: true });
            if (!Delta?.createDelta) throw new Error(T('增量同步模块未加载，尚未上传'));
            const diff = Delta.createDelta(config.cloudEmpty?null:cloud, doc, { model: Model, alreadyMerged: true });
            if (!diff.empty) {
                const hash = await sha256(diff.serializedPatch), name = 'device-' + String(config.deviceId || 'unknown') + '-change-' + hash + '.json';
                const payload = '{"version":2,"deviceId":' + JSON.stringify(String(config.deviceId || 'unknown')) + ',"doc":' + diff.serializedPatch + '}';
                publication = { hash, name, payload, bytes: new TextEncoder().encode(payload).byteLength, mode: diff.mode, reason: diff.reason, stats: diff.stats,
                    targetCloud: null };
            }
        } else if (remotes.length) doc = Model.mergeDocs([doc].concat(remotes), { normalized: true });
        const now = Number.isFinite(config.now) ? config.now : Date.now();
        if (!config.incremental && config.purgeTombstones !== false) Model.purgeTombstones(doc, now);
        // Serialize each section once; reuse it for both whole-document and
        // per-section hashes so the host can avoid unrelated workspace redraws.
        const sections = Object.fromEntries(Object.keys(doc).sort().map(key => [key, Model.stableStringify(doc[key])]));
        const serializedDoc = '{' + Object.keys(sections).map(key => JSON.stringify(key) + ':' + sections[key]).join(',') + '}';
        // 增量模式下文档在生成增量之后没有再变，发布后的云端基线就是这份序列化结果，不必再序列化一遍。
        if (publication) publication.targetCloud = serializedDoc;
        const hash = await sha256Cached('document', serializedDoc), sectionFingerprints = {};
        for (const key of ['diary', 'tables', 'tags', 'calendarMetadata']) sectionFingerprints[key] = await sha256Cached('section:' + key, sections[key] || 'null');
        const legacy = Model.docToLegacy(doc, { normalized: true });
        const payload = config.incremental ? '' : '{"version":' + Model.DOC_VERSION + ',"deviceId":' + JSON.stringify(String(config.deviceId || 'unknown')) +
            ',"writtenAt":' + JSON.stringify(now) + ',"doc":' + serializedDoc + '}';
        return { doc, fingerprint: hash, sectionFingerprints, serializedDoc, payload, legacy, remoteFingerprints, ownFingerprint,
            cloudSerialized, cloudFingerprint, publication,
            legacyChanged: Boolean(config.legacy && !sameLegacy(legacy, config.legacy)),
            changed: hash !== baseFingerprint, observedTimestamp: Model.nextTimestamp() };
    }

    function create(options) {
        const config = options || {}, webdav = config.webdav, deviceId = String(config.deviceId || 'unknown');
        const ownFileName = 'device-' + deviceId + '.json';
        const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
        let activeInterval = positive(config.activeInterval, DEFAULT_ACTIVE_INTERVAL);
        let idleInterval = positive(config.idleInterval, DEFAULT_IDLE_INTERVAL);
        let pushDebounce = Number.isFinite(config.pushDebounceMs) ? Math.max(0, config.pushDebounceMs) : PUSH_DEBOUNCE_MS;
        const resumeThrottle = Number.isFinite(config.resumeThrottleMs) ? Math.max(0, config.resumeThrottleMs) : RESUME_THROTTLE_MS;
        const activityWindow = Number.isFinite(config.activityWindowMs) ? Math.max(0, config.activityWindowMs) : ACTIVITY_WINDOW_MS;
        const activityMinInterval = Number.isFinite(config.activityMinIntervalMs) ? Math.max(0, config.activityMinIntervalMs) : ACTIVITY_MIN_INTERVAL_MS;
        let activityAt = 0, fastProbesLeft = 0;
        const fastProbeLog = [];
        function noteActivity() { activityAt = Date.now(); fastProbesLeft = ACTIVITY_FAST_PROBES; }
        function fastProbeDue() {
            if (mode !== 'active' || failureCount || activityWindow <= 0 || fastProbesLeft <= 0 || Date.now() - activityAt >= activityWindow || status.retryAt > Date.now()) return false;
            while (fastProbeLog.length && Date.now() - fastProbeLog[0] > 600000) fastProbeLog.shift();
            return fastProbeLog.length < ACTIVITY_FAST_PER_TEN_MINUTES;
        }
        const revisionAware = typeof config.getLocalRevision === 'function';
        const reconcile = typeof config.reconcileAsync === 'function' ? config.reconcileAsync : reconcileDocs;
        const onStatus = config.onStatus || function () {}, log = config.log || function () {};
        const remoteEtags = new Map(), remoteFingerprints = new Map(), pendingDownloads = new Map();
        let localDoc = null, localFingerprint = null, localPayload = null;
        const incremental = config.incremental === true;
        let cloudSerialized = null, cloudFingerprint = null, cloudVerified = false, cloudReset = true, needsDelta = true, publication = null, directoryResources = 0;
        const remoteStrongEtags = new Map(), remoteRaw = new Map(); let remoteRawBytes = 0;
        const rawBudget = Math.max(0, Number.isFinite(config.rawCacheBytes)?config.rawCacheBytes:8 * 1024 * 1024), rawEntries = Math.max(1, Number(config.rawCacheEntries) || 1024);
        function removeRaw(name) { const previous = remoteRaw.get(name); if (previous) remoteRawBytes -= previous.bytes; remoteRaw.delete(name); }
        function cacheRaw(name, value) { removeRaw(name); const bytes = value.doc.length * 2 + name.length * 2 + 256;
            if (bytes > rawBudget || value.doc.length > 256 * 1024) return;
            while (remoteRaw.size && (remoteRawBytes + bytes > rawBudget || remoteRaw.size >= rawEntries)) removeRaw(remoteRaw.keys().next().value);
            remoteRaw.set(name, { ...value, bytes }); remoteRawBytes += bytes;
        }
        async function diskCached(entry) {
            if (!entry.etag || !config.remoteCache) return null;
            try { const doc = await config.remoteCache.get(entry.name, entry.etag); return typeof doc === 'string' ? {doc,etag:entry.etag,etagRaw:entry.etagRaw||null} : null; } catch (_) { return null; }
        }
        async function cacheDisk(name, value) {
            if (!value.etag || !config.remoteCache) return;
            try { await config.remoteCache.put(name, value.etag, value.doc); } catch (_) { /* Optional cache, never an upload acknowledgement. */ }
        }
        const cloudDirty = () => incremental && (!cloudVerified || cloudReset || needsDelta);
        const compactionThreshold=Math.max(2,Number(config.compactionThreshold)||128);
        let maintenanceAfter=0,maintenanceFailures=0;
        let capturedRevision, capturedEpoch = -1, notifyEpoch = 0, applyingSync = false, needsLocalWrite = false;
        let observedLegacy = null, legacyChangesComplete = false;
        const legacyChanges = new Map();
        const initialLegacyChanges = config.initialLegacyChanges || [];
        if (!Array.isArray(initialLegacyChanges) || initialLegacyChanges.some(change => !validLegacyChange(change))) throw new Error(T('待同步的本地修改记录格式不正确'));
        for (const change of initialLegacyChanges) {
            const copy = JSON.parse(JSON.stringify(change)); copy.epoch = 0;
            legacyChanges.set(JSON.stringify(copy.path), copy); Model.observeTimestamp(copy.timestamp);
        }
        const publicLegacyChanges = () => [...legacyChanges.values()].map(({ path, value, timestamp }) => ({ path, value, timestamp }));
        function ackCalendarProjections(changes) {
            // Linked-journal text is derived canonical state, not a user edit
            // to the whole calendar cell. Acknowledge only that text baseline;
            // genuine pending color/tag/text operations keep their own clocks.
            if (!observedLegacy || !Array.isArray(changes)) return 0;
            let acknowledged = 0;
            for (const change of changes) {
                if (!change || typeof change.text !== 'string') continue;
                const path = ['tables', change.tableId, 'days', change.dateKey];
                if (!validLegacyPath(path)) continue;
                const key = JSON.stringify(path), previous = observedLegacy.get(key);
                if (previous?.value?.text === change.text) continue;
                const value = previous ? { ...previous.value, text: change.text } : { color: '', text: change.text, tags: [] };
                observedLegacy.set(key, { path, value, signature: JSON.stringify(value) });
                acknowledged++;
            }
            return acknowledged;
        }
        function trackLegacy(legacy, timestamp, epoch) {
            const current = legacyItems(legacy);
            if (observedLegacy) for (const key of new Set([...observedLegacy.keys(), ...current.keys()])) {
                const before = observedLegacy.get(key), after = current.get(key);
                if (before?.signature === after?.signature || (!after && before.path[2] === 'archive')) continue;
                const item = after || before;
                legacyChanges.set(key, { path: item.path, value: after ? after.value : null, timestamp, epoch });
            }
            observedLegacy = current;
        }
        /**
         * 待同步的界面改动是否都已写进本机文档（例如刚保存的日历格：保存时文档和界面数据是一起写的）。
         * 是的话，调用 flushLocal 的保存操作不必先跑一轮本机整理，也不必等正在进行的同步；
         * 这些改动仍留在账本里，稍后照常整理、上传。只读判断，任何拿不准的情况都返回 false，走完整流程。
         */
        function ledgerMaterialized() {
            if (!revisionAware || !legacyChangesComplete || !localFingerprint || needsLocalWrite || !observedLegacy || typeof config.readLegacy !== 'function') return false;
            try {
                // 界面数据里不能有尚未登记进账本的改动。
                const current = legacyItems(config.readLegacy());
                if (current.size !== observedLegacy.size) return false;
                for (const [key, item] of current) if (observedLegacy.get(key)?.signature !== item.signature) return false;
                if (!legacyChanges.size) return true;
                const doc = typeof config.peekLocalDoc === 'function' ? config.peekLocalDoc() : unwrapDoc(config.loadLocalDoc());
                if (!object(doc) || !object(doc.tables) || !object(doc.tags)) return false;
                const same = (a, b) => Model.stableStringify(a === undefined ? null : a) === Model.stableStringify(b === undefined ? null : b);
                for (const change of legacyChanges.values()) {
                    const path = change.path;
                    let target;
                    if (path[0] === 'tags') target = Object.prototype.hasOwnProperty.call(doc.tags, path[1]) ? doc.tags[path[1]] : undefined;
                    else {
                        const table = Object.prototype.hasOwnProperty.call(doc.tables, path[1]) ? doc.tables[path[1]] : undefined;
                        if (path.length === 2) target = table;
                        else if (!object(table) || table.deleted) return false;
                        else if (path.length === 3) target = table[path[2]];
                        else if (path[2] === 'dayTodos') target = object(table.dayTodos) && object(table.dayTodos[path[3]]) ? table.dayTodos[path[3]][path[4]] : undefined;
                        else target = object(table[path[2]]) ? table[path[2]][path[3]] : undefined;
                    }
                    if (change.value === null) { if (path.length === 3) return false; if (object(target) && !target.deleted) return false; continue; }
                    if (!object(target) || target.deleted) return false;
                    for (const key of Object.keys(change.value)) if (key !== 'updatedAt' && !same(target[key], change.value[key])) return false;
                }
                return true;
            } catch (_) { return false; }
        }
        let localChangeTimestamp = Number(config.initialLocalChangeTimestamp) > 0 ? Number(config.initialLocalChangeTimestamp) : 0;
        if (Number.isFinite(localChangeTimestamp)) Model.observeTimestamp(localChangeTimestamp); else localChangeTimestamp = 0;
        let timer = null, pushTimer = null, running = false, flight = null, generation = 0;
        let mode = 'active', failureCount = 0, rateLimited = false, ownPresent = false, folderConfirmed = false;
        let seenNames = new Set(), lastProbeAt = 0;
        const status = { state: 'idle', phase: 'idle', lastSyncAt: 0, lastCheckAt: 0, lastError: '', lastFailure: null, devices: 0, transfer: null, lastTransfer: null, maintenance: null };
        const STOPPED = {};
        const revision = () => {
            const value = revisionAware ? config.getLocalRevision() : undefined;
            if (value !== undefined && value !== null && typeof value !== 'number' && typeof value !== 'string') throw new Error(T('本地同步版本必须是数字或字符串'));
            return value;
        };
        const token = () => ({ revision: revision(), epoch: notifyEpoch });
        const sameToken = (a, b) => a.epoch === b.epoch && (!revisionAware || Object.is(a.revision, b.revision));
        function inputDirty() { return !localFingerprint || notifyEpoch !== capturedEpoch || (revisionAware && !Object.is(revision(), capturedRevision)); }
        function dirty() { return needsLocalWrite || inputDirty(); }
        function notifyTimestamp(value) {
            if (typeof config.onLocalChangeTimestamp !== 'function') return;
            try { const pending = config.onLocalChangeTimestamp(value, { legacyChanges: publicLegacyChanges() }); if (pending?.catch) pending.catch(error => log('保存本地同步时间失败：' + error.message)); }
            catch (error) { log('保存本地同步时间失败：' + error.message); }
        }
        function legacySignature() { return Model.stableStringify({ persisted: config.loadLocalDoc(), legacy: config.readLegacy() }); }
        function captureLegacyImmediately() {
            // Compatibility for pre-revision adapters: they relied on notify
            // materializing legacy edits synchronously, including while offline.
            const persisted = unwrapDoc(config.loadLocalDoc()), previous = unwrapDoc(localDoc) || Model.normalizeDoc(persisted);
            const next = Model.mergeDocs([previous, persisted]), legacy = config.readLegacy();
            const changed = Model.applyLegacyChanges(next, legacy.tables, legacy.customTags, Model.nextTimestamp()) ||
                Model.stableStringify(previous) !== Model.stableStringify(next);
            if (changed) {
                applyingSync = true;
                try { config.saveLocalDoc(next, { source: 'sync-capture' }); } finally { applyingSync = false; }
                localDoc = next;
            }
        }
        function publicStatus() {
            return Object.assign({}, status, { transfer: status.transfer && Object.assign({}, status.transfer),
                lastFailure: status.lastFailure && Object.assign({}, status.lastFailure, { provider: status.lastFailure.provider && Object.assign({}, status.lastFailure.provider) }), lastTransfer:status.lastTransfer&&{...status.lastTransfer}, maintenance:status.maintenance&&{...status.maintenance} });
        }
        function setStatus(state, error, transfer, cause) {
            if (state === 'error') {
                const provider = cause?.provider;
                status.lastFailure = { at: Date.now(), phase: status.phase, message: String(error || T('同步失败')).slice(0, 2048),
                    httpStatus: Number(cause?.httpStatus || cause?.status) || null, reason: typeof cause?.reason === 'string' ? cause.reason.slice(0, 80) : '',
                    provider: provider ? { code: String(provider.code || '').slice(0, 80), message: String(provider.message || '').slice(0, 480), requestId: String(provider.requestId || '').slice(0, 128) } : null };
            } else if (state === 'ok') status.lastFailure = null;
            status.at=Date.now();if(state==='deferred'){status.retryAt=Number(cause?.retryAt)||Date.now()+30000;status.reason=cause?.reason||'batch-limit';status.pending=true;}else if(state==='ok'){status.retryAt=0;status.reason='';status.pending=false;}
            status.state = status.phase = state; status.lastError = error || ''; status.transfer = transfer || null;
            status.devices = incremental ? new Set([...seenNames].map(name=>name.replace(/^device-/, '').replace(/-(?:change|checkpoint)-[a-f0-9]{64}\.json$/, '').replace(/\.json$/, '')).concat(deviceId)).size : [...seenNames].filter(name => name !== ownFileName).length + 1;
            onStatus(publicStatus());
        }
        function checkGeneration(expected) { if (generation !== expected) throw STOPPED; }
        function interval() {
            const base = mode === 'active' ? activeInterval : idleInterval;
            if(status.retryAt>Date.now())return Math.max(1000,status.retryAt-Date.now());
            if (!failureCount) return base;
            return Math.min((rateLimited ? Math.max(base, 60000) : base) * Math.pow(2, failureCount - 1), MAX_BACKOFF_MS);
        }
        function scheduleNext() {
            clearTimeout(timer); timer = null;
            if (!running) return;
            const base = interval(), fast = fastProbeDue(), delay = fast ? Math.min(base, Math.max(activityMinInterval, Math.round(base / 3))) : base;
            timer = setTimeout(() => { timer = null; if (fast) { fastProbesLeft--; fastProbeLog.push(Date.now()); } requestSync('poll'); }, delay);
        }
        function transfer(direction, name, completedFiles, totalFiles) {
            return { direction, name, completedFiles, totalFiles, loadedBytes: null, totalBytes: null };
        }
        async function probeIncremental(expectedGeneration) {
            setStatus('checking');lastProbeAt=Date.now();folderConfirmed=false;
            const entries=await webdav.list();checkGeneration(expectedGeneration);
            if(!Array.isArray(entries)||entries.some(entry=>typeof entry.name!=='string')||new Set(entries.map(entry=>entry.name)).size!==entries.length)throw new Error(T('远端同步目录格式不正确'));
            const resourceCount=Number.isFinite(entries.resourceCount)?entries.resourceCount:entries.length;if(webdav.listLimit&&resourceCount>=webdav.listLimit)throw new Error(T('远端目录无法证明完整，本机待同步内容已保留'));
            status.lastCheckAt=Date.now();folderConfirmed=entries.length>0;
            const previousNames=seenNames,nextNames=new Set(entries.map(entry=>entry.name));
            const replacing=entries.some(entry=>remoteEtags.has(entry.name)&&(!entry.etag||remoteEtags.get(entry.name)!==entry.etag));
            cloudReset=cloudReset||!cloudVerified||replacing||[...previousNames].some(name=>!nextNames.has(name));
            const reset=cloudReset,targets=entries.filter(entry=>reset||!entry.etag||remoteEtags.get(entry.name)!==entry.etag||!remoteFingerprints.has(entry.name));
            let working=reset?null:cloudSerialized,workingFingerprint=reset?null:cloudFingerprint;
            const accepted=[];cloudVerified=false;
            try{
                let batch=[],batchBytes=0,completed=0;
                async function foldBatch(values){if(!values.length)return;const folded=await(config.foldCloudAsync||foldCloud)({base:working,docs:values.map(value=>value.doc),names:values.map(value=>value.name)});checkGeneration(expectedGeneration);working=folded.serialized;workingFingerprint=folded.fingerprint;for(const value of values){cacheRaw(value.name,value);await cacheDisk(value.name,value);checkGeneration(expectedGeneration);accepted.push({name:value.name,etag:value.etag,etagRaw:value.etagRaw,hash:folded.remoteFingerprints[value.name]});}}
                async function flushBatch(){const values=batch;batch=[];batchBytes=0;await foldBatch(values);}
                try{for(const entry of targets){
                    checkGeneration(expectedGeneration);const cached=remoteRaw.get(entry.name)||await diskCached(entry);checkGeneration(expectedGeneration);let value;
                    if(cached&&entry.etag&&cached.etag===entry.etag)value={name:entry.name,...cached};
                    else{setStatus('downloading','',transfer('download',entry.name,completed,targets.length));const response=await webdav.get(entry.name,cached?.etag||null);checkGeneration(expectedGeneration);
                        if(response.status===304&&cached)value={name:entry.name,...cached};
                        else{if(response.status!==200||typeof response.content!=='string'||!response.content)throw new Error(T('读取期间远端文件已变化或不可读取，请重试'));value={name:entry.name,doc:response.content,etag:response.etag||entry.etag||null,etagRaw:response.etagRaw||entry.etagRaw||null};}
                    }
                    const bytes=value.doc.length*2;
                    // Big snapshots are never retained beside another full
                    // snapshot; thin documents share one bounded CPU merge.
                    if(bytes>512*1024){await flushBatch();await foldBatch([value]);}
                    else{if(batch.length>=16||batchBytes+bytes>512*1024)await flushBatch();batch.push(value);batchBytes+=bytes;}
                    completed++;setStatus('downloading','',transfer('download',entry.name,completed,targets.length));
                }
                }catch(error){await flushBatch();throw error;}
                await flushBatch();
                if(working===null){const folded=await(config.foldCloudAsync||foldCloud)({docs:[],names:[]});working=folded.serialized;workingFingerprint=folded.fingerprint;}
                checkGeneration(expectedGeneration);
                seenNames=nextNames;directoryResources=resourceCount;ownPresent=seenNames.has(ownFileName);
                for(const name of [...remoteEtags.keys()])if(!seenNames.has(name)){remoteEtags.delete(name);remoteFingerprints.delete(name);remoteStrongEtags.delete(name);removeRaw(name);}
                for(const value of accepted){remoteEtags.set(value.name,value.etag);remoteStrongEtags.set(value.name,value.etagRaw);remoteFingerprints.set(value.name,value.hash);}
                cloudSerialized=working;cloudFingerprint=workingFingerprint;cloudVerified=true;cloudReset=false;if(targets.length||reset)needsDelta=true;
            }catch(error){cloudVerified=false;cloudReset=true;if(error.remoteFileName)removeRaw(error.remoteFileName);throw error;}
        }
        async function compactIfNeeded(expectedGeneration, force=false) {
            if (!cloudVerified || cloudReset || !cloudSerialized || typeof webdav.remove !== 'function') return false;
            const prefix='device-'+deviceId+'-', owned=[...seenNames].filter(name=>Boolean(changeHash(name))&&name===prefix+'change-'+changeHash(name)+'.json'||Boolean(checkpointHash(name))&&name===prefix+'checkpoint-'+checkpointHash(name)+'.json');
            const changes=owned.filter(name=>changeHash(name)),checkpoints=owned.filter(name=>checkpointHash(name));
            if ((!force&&changes.length<compactionThreshold&&checkpoints.length<2&&status.maintenance?.state!=='deferred') || Date.now()<maintenanceAfter) return false;
            // Capture an exact immutable whitelist. Files discovered during this
            // maintenance are never added to it or selected by a broad prefix DELETE.
            const covered=owned.map(name=>({name,etagRaw:remoteStrongEtags.get(name),etag:remoteEtags.get(name)}));
            if(covered.some(file=>!file.etagRaw||/^W\//i.test(file.etagRaw)))return false;
            try {
                status.maintenance={state:'checking',coveredFiles:covered.length,removedFiles:0,lastError:''};onStatus(publicStatus());
                let coveredJoin=null;
                for(const file of covered){checkGeneration(expectedGeneration);const cached=remoteRaw.get(file.name)||await diskCached(file);checkGeneration(expectedGeneration);let value;
                    if(cached&&cached.etag===file.etag)value=cached.doc;
                    else{const got=await webdav.get(file.name,null);checkGeneration(expectedGeneration);if(got.status!==200||got.etagRaw!==file.etagRaw)throw new Error(T('整理期间文件已变化，原文件保留'));value=got.content;}
                    const folded=await(config.foldCloudAsync||foldCloud)({base:coveredJoin,docs:[value],names:[file.name],coverage:true,owner:deviceId});checkGeneration(expectedGeneration);coveredJoin=folded.serialized;
                }
                const prepare=config.checkpointAsync||checkpoint;
                const snapshot=await prepare({cloud:cloudSerialized,covered:coveredJoin?[coveredJoin]:[],coveredNames:[],deviceId});checkGeneration(expectedGeneration);
                const name=prefix+'checkpoint-'+snapshot.hash+'.json';
                // The equivalent retained checkpoint is not part of its own delete list.
                const retiring=covered.filter(file=>file.name!==name);
                if(!retiring.length)return false;
                status.maintenance={...status.maintenance,state:'uploading'};onStatus(publicStatus());
                try{await webdav.put(name,snapshot.payload,{ifNoneMatch:'*'});}catch(error){if(Number(error?.httpStatus||error?.status)!==412)throw error;}
                checkGeneration(expectedGeneration);const uploaded=await webdav.get(name,null);checkGeneration(expectedGeneration);
                if(uploaded.status!==200||!uploaded.content)throw new Error(T('整理快照尚未校验，原文件保留'));
                await (config.verifyPublicationAsync||verifyPublication)({name,hash:snapshot.hash,content:uploaded.content});checkGeneration(expectedGeneration);
                // Verify domination using the GET-verified body, not merely the
                // intended checkpoint. Tombstones are never purged here.
                const verified=await prepare({cloud:uploaded.content,covered:coveredJoin?[coveredJoin]:[],coveredNames:[],deviceId});
                if(verified.hash!==snapshot.hash)throw new Error(T('整理快照内容变化，原文件保留'));checkGeneration(expectedGeneration);
                if(!seenNames.has(name))directoryResources++;seenNames.add(name);remoteEtags.set(name,uploaded.etag||null);remoteStrongEtags.set(name,uploaded.etagRaw||null);remoteFingerprints.set(name,snapshot.hash);
                await cacheDisk(name,{doc:uploaded.content,etag:uploaded.etag,etagRaw:uploaded.etagRaw});checkGeneration(expectedGeneration);
                status.lastTransfer={verifiedAt:Date.now(),bytes:new TextEncoder().encode(snapshot.payload).byteLength,mode:'snapshot',kind:'checkpoint',changeCount:null,publishedRecords:null,fileName:name,hash:snapshot.hash,reasonCode:null};
                status.maintenance={...status.maintenance,state:'deleting'};onStatus(publicStatus());
                let removed=0;
                for(const file of retiring){checkGeneration(expectedGeneration);if(await webdav.remove(file.name,{ifMatch:file.etagRaw})){if(seenNames.delete(file.name))directoryResources=Math.max(0,directoryResources-1);remoteEtags.delete(file.name);remoteStrongEtags.delete(file.name);remoteFingerprints.delete(file.name);pendingDownloads.delete(file.name);removeRaw(file.name);removed++;}}
                status.maintenance={state:'ok',coveredFiles:covered.length,removedFiles:removed,lastError:''};maintenanceFailures=0;maintenanceAfter=Date.now()+60000;onStatus(publicStatus());return true;
            } catch(error){if(error===STOPPED||generation!==expectedGeneration)return false;maintenanceFailures++;maintenanceAfter=Date.now()+Math.min(3600000,60000*Math.pow(2,maintenanceFailures-1));
                status.maintenance={...(status.maintenance||{}),state:'deferred',lastError:error?.message||T('历史文件整理稍后重试')};onStatus(publicStatus());log('已同步更改；文件整理暂缓');return false;
            }
        }

        async function pushIncremental(expectedGeneration) {
            checkGeneration(expectedGeneration);
            if (!cloudVerified || cloudReset) throw new Error(T('云端基线尚未完整验证，尚未上传'));
            if (!publication) return false;
            if(webdav.listLimit&&directoryResources>=webdav.listLimit-20){await compactIfNeeded(expectedGeneration,true);checkGeneration(expectedGeneration);if(directoryResources>=webdav.listLimit-20)throw new Error(T('同步目录接近完整列表上限，待整理后重试；本机待同步内容已保留'));}
            const sending = publication;
            if (!folderConfirmed) { await webdav.ensureFolder(); checkGeneration(expectedGeneration); folderConfirmed = true; }
            setStatus('uploading', '', { ...transfer('upload', sending.name, 0, 1), totalBytes: sending.bytes });
            try { await webdav.put(sending.name, sending.payload, { ifNoneMatch: '*' }); }
            catch (error) { if (Number(error?.httpStatus || error?.status) !== 412) throw error; }
            checkGeneration(expectedGeneration);
            const stored = await webdav.get(sending.name, null); checkGeneration(expectedGeneration);
            if (stored.status !== 200 || !stored.content) throw new Error(T('上传结果尚未确认，本机数据保留并稍后重试'));
            const verify = config.verifyPublicationAsync || verifyPublication;
            await verify({ name: sending.name, hash: sending.hash, content: stored.content }); checkGeneration(expectedGeneration);
            cloudSerialized = sending.targetCloud; cloudFingerprint = await sha256(cloudSerialized);
            if(!seenNames.has(sending.name))directoryResources++;seenNames.add(sending.name); remoteEtags.set(sending.name, stored.etag || null);
            remoteFingerprints.set(sending.name, sending.hash); remoteStrongEtags.set(sending.name,stored.etagRaw||null); cacheRaw(sending.name, { doc: stored.content, etag: stored.etag || null, etagRaw: stored.etagRaw || null });
            await cacheDisk(sending.name,{doc:stored.content,etag:stored.etag,etagRaw:stored.etagRaw});checkGeneration(expectedGeneration);
            status.lastTransfer = {verifiedAt:Date.now(),bytes:sending.bytes,mode:sending.mode,kind:'change',changeCount:sending.mode==='delta'?(sending.stats?.changedRecords??null):null,publishedRecords:sending.stats?.publishedRecords??null,fileName:sending.name,hash:sending.hash,reasonCode:sending.reason?.code||null};
            if (publication === sending) publication = null;
            setStatus('uploading', '', { ...transfer('upload', sending.name, 1, 1), totalBytes: sending.bytes, loadedBytes: sending.bytes });
            log('已校验并上传本机变更'); return true;
        }

        async function probe(expectedGeneration) {
            if (incremental) return probeIncremental(expectedGeneration);
            setStatus('checking'); lastProbeAt = Date.now();
            folderConfirmed = false;
            let entries;
            try { entries = await webdav.list(); }
            catch (error) {
                if (Number(error?.status) !== 404 && Number(error?.statusCode) !== 404) throw error;
                checkGeneration(expectedGeneration); await webdav.ensureFolder(); checkGeneration(expectedGeneration);
                folderConfirmed = true;
                entries = await webdav.list();
            }
            checkGeneration(expectedGeneration);
            status.lastCheckAt = Date.now();
            if (entries.length) folderConfirmed = true;
            seenNames = new Set(entries.map(entry => entry.name)); ownPresent = seenNames.has(ownFileName);
            for (const name of remoteEtags.keys()) if (!seenNames.has(name)) { remoteEtags.delete(name); remoteFingerprints.delete(name); }
            const downloads = entries.filter(entry => {
                const pending = pendingDownloads.get(entry.name);
                if (pending && entry.etag && pending.etag === entry.etag) return false;
                return !(entry.etag && remoteEtags.get(entry.name) === entry.etag && remoteFingerprints.has(entry.name));
            });
            let completed = 0;
            const results = await Promise.all(downloads.map(async entry => {
                try {
                    checkGeneration(expectedGeneration);
                    setStatus('downloading', '', transfer('download', entry.name, completed, downloads.length));
                    const res = await webdav.get(entry.name, remoteEtags.get(entry.name) || null);
                    checkGeneration(expectedGeneration);
                    if (res.status === 304) {
                        if (!remoteFingerprints.has(entry.name)) throw new Error(T('远端返回了未缓存的同步版本'));
                    } else if (res.status === 404) {
                        remoteEtags.delete(entry.name); remoteFingerprints.delete(entry.name);
                        if (entry.name === ownFileName) ownPresent = false;
                    } else {
                        if (!res.content) throw new Error(T('远端同步文件为空'));
                        pendingDownloads.set(entry.name, { doc: res.content, etag: res.etag || entry.etag || null });
                        log('拉取到 ' + entry.name);
                    }
                    completed++; setStatus('downloading', '', transfer('download', entry.name, completed, downloads.length));
                    return null;
                } catch (error) { return error; }
            }));
            const error = results.find(Boolean); if (error) throw error;
        }
        function publishedCopyExists() {
            if (!ownPresent || !localFingerprint) return false;
            for (const name of seenNames) if (remoteFingerprints.get(name) === localFingerprint) return true;
            return remoteFingerprints.get(ownFileName) === localFingerprint;
        }
        async function publishLocal(result, captured, expectedGeneration) {
            checkGeneration(expectedGeneration);
            if (!sameToken(captured, token())) return false;
            let saved, callbacksApplied = true;
            // Keep the accepted candidate before invoking fallible adapters. A
            // partially applied write must never turn old UI values into new edits.
            localDoc = result.doc; localFingerprint = result.fingerprint; localPayload = result.payload;
            legacyChangesComplete = true;
            const mustSave = needsLocalWrite || result.changed || result.legacyChanged;
            if (mustSave) {
                needsLocalWrite = true;
                const meta = { source: 'sync', doc: result.doc, serializedDoc: result.serializedDoc,
                    legacy: result.legacy, legacyChanged: result.legacyChanged, fingerprint: result.fingerprint, sectionFingerprints: result.sectionFingerprints };
                applyingSync = true;
                try {
                    if (config.applyLocalState) saved = config.applyLocalState(meta);
                    else {
                        // Invoke both adapters synchronously, immediately handle
                        // each Promise, and wait for both even if its peer throws.
                        const invoke = fn => {
                            try { return Promise.resolve(fn()).then(value => ({ value }), error => ({ error })); }
                            catch (error) { callbacksApplied = false; return Promise.resolve({ error }); }
                        };
                        saved = Promise.all([invoke(() => config.saveLocalDoc(result.doc, meta)),
                            invoke(() => config.writeLegacy(result.legacy, meta))]).then(results => {
                            const failed = results.find(item => Object.prototype.hasOwnProperty.call(item, 'error'));
                            if (failed) throw failed.error;
                        });
                    }
                } finally { applyingSync = false; }
            }
            // JS state is applied synchronously. Keep that candidate after a disk
            // rejection, but do not acknowledge it or permit PUT until retry succeeds.
            const acknowledged = token();
            if (callbacksApplied) observedLegacy = legacyItems(result.legacy);
            if (saved?.then) await saved;
            checkGeneration(expectedGeneration);
            needsLocalWrite = false;
            capturedEpoch = acknowledged.epoch; capturedRevision = acknowledged.revision;
            for (const [key, change] of legacyChanges) if (change.epoch <= captured.epoch) legacyChanges.delete(key);
            if (!dirty()) localChangeTimestamp = 0;
            if (localChangeTimestamp > 0 || legacyChanges.size || captured.epoch > 0 || config.initialLocalChangeTimestamp > 0) notifyTimestamp(localChangeTimestamp);
            if (mustSave) log('合并后有变化，已刷新界面');
            return true;
        }
        async function reconcilePending(expectedGeneration, forceCapture, localOnly) {
            let carry = null, changed = false;
            while (true) {
                checkGeneration(expectedGeneration);
                const capture = forceCapture || inputDirty(), captured = token();
                const persisted = capture || !localDoc ? config.loadLocalDoc() : null;
                const localDocs = localDoc ? (persisted && persisted !== localDoc ? [localDoc, persisted] : [localDoc]) : [persisted || Model.createEmptyDoc()];
                const legacy = capture && typeof config.readLegacy === 'function' ? config.readLegacy() : null;
                const changeTime = captured.epoch > capturedEpoch && localChangeTimestamp > 0 ? localChangeTimestamp : Model.nextTimestamp();
                if (legacy && revisionAware) trackLegacy(legacy, changeTime, captured.epoch);
                const capturedChanges = revisionAware ? publicLegacyChanges() : [];
                const fallbackSnapshot = revisionAware ? null : Model.stableStringify({ persisted, legacy });
                if (!sameToken(captured, token())) continue;
                const pending = localOnly ? [] : [...pendingDownloads], names = pending.map(([name]) => name), docs = pending.map(([, value]) => value.doc);
                if (carry) { if (incremental) localDocs.push(carry); else { names.push(null); docs.push(carry); } }
                const own = !localOnly && pendingDownloads.get(ownFileName);
                setStatus('merging');
                let result; try { result = await reconcile({ incremental, cloudEmpty: incremental&&!localOnly&&seenNames.size===0, localOnly: Boolean(localOnly), cloudBase: cloudSerialized, cloudReset, localDocs, legacy, legacyChanges: capturedChanges,
                    legacyChangesComplete: revisionAware && legacyChangesComplete, remoteDocs: docs, remoteNames: names,
                    ownRemoteDoc: own?.doc || null, deviceId, now: Date.now(), localChangeTimestamp: changeTime,
                    purgeTombstones: true, baseFingerprint: localFingerprint }); } catch(error) { if(incremental){cloudVerified=false;cloudReset=true;if(error.remoteFileName){pendingDownloads.delete(error.remoteFileName);removeRaw(error.remoteFileName);}else pendingDownloads.clear();}throw error;}
                checkGeneration(expectedGeneration);
                if (!result || !object(result.doc) || typeof result.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(result.fingerprint) ||
                    typeof result.serializedDoc !== 'string' || typeof result.payload !== 'string') throw new Error(T('同步处理器返回了无效结果'));
                if (Number.isFinite(result.observedTimestamp)) Model.observeTimestamp(result.observedTimestamp);
                if (!sameToken(captured, token()) || (!revisionAware && fallbackSnapshot !== legacySignature())) { carry = result.doc; forceCapture = true; continue; }
                if (!await publishLocal(result, captured, expectedGeneration)) { carry = result.doc; forceCapture = true; continue; }
                for (const [name, value] of pending) {
                    if (seenNames.has(name)) {
                        remoteEtags.set(name, value.etag); if(incremental)remoteStrongEtags.set(name,value.etagRaw||null);
                        const hash = result.remoteFingerprints && result.remoteFingerprints[name];
                        if (typeof hash === 'string') remoteFingerprints.set(name, hash);
                    }
                    if (pendingDownloads.get(name) === value) pendingDownloads.delete(name);
                }
                if (result.ownFingerprint && ownPresent) remoteFingerprints.set(ownFileName, result.ownFingerprint);
                if (incremental && !localOnly) {
                    if (typeof result.cloudSerialized !== 'string' || !/^[a-f0-9]{64}$/.test(result.cloudFingerprint || '')) throw new Error(T('已验证云端基线缺失，尚未上传'));
                    cloudSerialized = result.cloudSerialized; cloudFingerprint = result.cloudFingerprint; cloudVerified = true; cloudReset = false; needsDelta = false; publication = result.publication;
                    for (const [name, value] of pending) if (seenNames.has(name)) cacheRaw(name, value);
                }
                if(incremental&&localOnly){needsDelta=true;publication=null;}
                changed = changed || Boolean(result.changed);
                return changed;
            }
        }
        async function pushIfNeeded(expectedGeneration) {
            if (incremental) return pushIncremental(expectedGeneration);
            checkGeneration(expectedGeneration);
            if (publishedCopyExists()) return false;
            if (!localDoc || !localPayload) return false;
            const pushingFingerprint = localFingerprint, payload = localPayload;
            // The existing WebDAV client maps a missing folder to an empty list.
            // Create only when publication is needed; idle probes remain read-only.
            if (!folderConfirmed) { await webdav.ensureFolder(); checkGeneration(expectedGeneration); folderConfirmed = true; }
            setStatus('uploading', '', transfer('upload', ownFileName, 0, 1));
            const res = await webdav.put(ownFileName, payload);
            checkGeneration(expectedGeneration);
            ownPresent = true; seenNames.add(ownFileName);
            remoteFingerprints.set(ownFileName, pushingFingerprint);
            if (res?.etag) remoteEtags.set(ownFileName, res.etag);
            else remoteEtags.delete(ownFileName);
            setStatus('uploading', '', transfer('upload', ownFileName, 1, 1)); log('已上传本机数据');
            return true;
        }
        async function cycle(reason, expectedGeneration) {
            try { if(status.retryAt>Date.now()){const waiting=new Error(status.lastError);Object.assign(waiting,{deferred:true,retryAt:status.retryAt,reason:status.reason});throw waiting;}await probe(expectedGeneration); }
            catch (error) {
                checkGeneration(expectedGeneration);
                // 检查因为本机请求额度被推迟时，本机的改动不必跟着等：云端基线已核对过，
                // 增量文件名由内容决定、不会覆盖别人的文件，可以直接整理并上传；别的设备的新改动留到下次检查再取。
                if (error?.deferred && error.reason === 'request-budget' && incremental && revisionAware && cloudVerified && !cloudReset && (dirty() || needsDelta || publication)) {
                    try {
                        do { await reconcilePending(expectedGeneration, false); } while (dirty());
                        if (await pushIfNeeded(expectedGeneration)) status.lastSyncAt = Date.now();
                    } catch (pushError) { if (pushError === STOPPED) throw pushError; checkGeneration(expectedGeneration); if (dirty()) await reconcilePending(expectedGeneration, false, true); }
                    throw error;
                }
                if (dirty() || !revisionAware) await reconcilePending(expectedGeneration, !revisionAware, true);
                throw error;
            }
            let changed = false, mustCapture = !revisionAware;
            while (true) {
                checkGeneration(expectedGeneration);
                if (mustCapture || dirty() || pendingDownloads.size || cloudDirty()) {
                    try { changed = await reconcilePending(expectedGeneration, mustCapture) || changed; }
                    catch (error) {
                        checkGeneration(expectedGeneration);
                        if (dirty() && pendingDownloads.size) await reconcilePending(expectedGeneration, !revisionAware, true);
                        throw error;
                    }
                }
                mustCapture = false;
                if (dirty()) continue;
                if (await pushIfNeeded(expectedGeneration)) noteActivity();
                if (dirty()) continue;
                if (changed && reason !== 'start') noteActivity();
                clearTimeout(pushTimer); pushTimer = null;
                failureCount = 0; rateLimited = false; status.lastSyncAt = Date.now(); setStatus('ok');
                if(incremental){await compactIfNeeded(expectedGeneration);if(dirty()||cloudDirty())continue;}
                return changed;
            }
        }
        function requestSync(reason) {
            if (flight) return flight;
            clearTimeout(timer); timer = null;
            const expectedGeneration = generation;
            const next = cycle(reason, expectedGeneration).catch(error => {
                if (error === STOPPED || generation !== expectedGeneration) return false;
                if(!error?.deferred)failureCount++; rateLimited = Boolean(error?.rateLimited);
                const message = error?.message || String(error); log('同步失败：' + message); setStatus(error?.deferred?'deferred':'error', message, null, error); return false;
            }).finally(() => { if (flight === next) flight = null; scheduleNext(); });
            flight = next; return next;
        }
        function requestProbe(reason = 'resume') {
            if (flight) return flight;
            const throttle = rateLimited ? Math.max(resumeThrottle, interval()) : resumeThrottle;
            if (reason === 'resume' && lastProbeAt && Date.now() - lastProbeAt < throttle) return Promise.resolve(false);
            return requestSync(reason);
        }
        return {
            status: publicStatus,
            start() {
                if (running) return flight || Promise.resolve(false);
                if (revisionAware && !observedLegacy && typeof config.readLegacy === 'function') observedLegacy = legacyItems(config.readLegacy());
                running = true;
                if (flight) return flight.then(() => requestSync('start'));
                return requestSync('start');
            },
            stop() { running = false; generation++; clearTimeout(timer); clearTimeout(pushTimer); timer = pushTimer = null; setStatus('idle'); },
            notifyLocalChange() {
                if (applyingSync) return;
                notifyEpoch++;
                localChangeTimestamp = Model.nextTimestamp();
                if (revisionAware && typeof config.readLegacy === 'function') trackLegacy(config.readLegacy(), localChangeTimestamp, notifyEpoch);
                notifyTimestamp(localChangeTimestamp);
                if (!running) return;
                if (!revisionAware && typeof config.saveLocalDoc === 'function') captureLegacyImmediately();
                clearTimeout(pushTimer);
                pushTimer = setTimeout(() => { pushTimer = null; requestSync('local'); }, pushDebounce);
            },
            ackCalendarProjections,
            syncNow() { return requestSync('manual'); },
            async flushLocal(options) {
                // Exports must include pending calendar edits even when offline.
                // 没有待并入的本机改动时，本机文档已是最新，不必等正在进行的网络往返（检查、下载、上传）结束；
                // 此时若同步恰好在合并远端改动，调用方随后的写入会让引擎重新采集，与平时边同步边编辑相同。
                if (revisionAware && localDoc && !dirty()) return localDoc;
                // 保存操作（forSave）只要求“本机文档已包含待同步的改动”：改动其实已经在文档里时（连续保存日历格），
                // 同样不必整理或等待，账本留给稍后的同步清理。导出、备份等不传 forSave，仍然先整理完再返回。
                if (options && options.forSave === true && localDoc && ledgerMaterialized()) return localDoc;
                while (flight) await flight;
                if (!dirty() && revisionAware) return localDoc;
                clearTimeout(timer); timer = null;
                const expectedGeneration = generation;
                const next = (async () => {
                    do { await reconcilePending(expectedGeneration, !revisionAware, true); } while (dirty());
                    return localDoc;
                })();
                flight = next;
                try { return await next; } finally { if (flight === next) flight = null; scheduleNext(); }
            },
            requestProbe,
            setPolicy(policy = {}) {
                if (Number.isFinite(policy.activeInterval) && policy.activeInterval > 0) activeInterval = policy.activeInterval;
                if (Number.isFinite(policy.idleInterval) && policy.idleInterval > 0) idleInterval = policy.idleInterval;
                if (Number.isFinite(policy.pushDebounceMs) && policy.pushDebounceMs >= 0) pushDebounce = policy.pushDebounceMs;
                scheduleNext();
                if (pushTimer) {
                    clearTimeout(pushTimer); pushTimer = null;
                    if (running && dirty()) pushTimer = setTimeout(() => { pushTimer = null; requestSync('local'); }, pushDebounce);
                }
                return { activeInterval, idleInterval, pushDebounceMs: pushDebounce };
            },
            setMode(nextMode) {
                const normalized = nextMode === 'idle' ? 'idle' : 'active'; if (mode === normalized) return;
                mode = normalized;
                if (running) { scheduleNext(); if (mode === 'active') requestProbe('resume'); }
            },
            currentDoc() { if (!localDoc) localDoc = unwrapDoc(config.loadLocalDoc()) || Model.createEmptyDoc(); return typeof localDoc === 'string' ? unwrapDoc(localDoc) : localDoc; },
            deviceFileName: ownFileName
        };
    }
    return { create, reconcileDocs, foldCloud, verifyPublication, checkpoint, snapshotLegacy, enablePrivateCaches, sha256, PUSH_DEBOUNCE_MS, DEFAULT_ACTIVE_INTERVAL, DEFAULT_IDLE_INTERVAL, RESUME_THROTTLE_MS };
});
