'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Model = require('./usage-model'),Blobs=require('./sync-blob-cache');
const I18n = require('./i18n.js');
const T = (...args) => I18n.t(...args);
const MAX_BYTES = 24 * 1024 * 1024;
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
function create(options) {
    if (!options?.dataDir || !Model.safeId(options.deviceId)) throw new Error(T('使用时间存储需要数据目录和有效设备号'));
    const dir = path.join(options.dataDir, 'usage-v1'), deviceId = options.deviceId;
    const deviceName = String(options.deviceName || deviceId).slice(0, 120);
    const platform = Model.platformFor({ platform: options.platform, deviceId });
    const timeZone = Model.normalizeTimeZone(options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    let settings = { idleThresholdSeconds: 180, recordTitles: false, ...options };
    let index = { version: 1, days: {}, sync: {}, checkpoint: null }, open = null, recoverAt = null, timer, initialized = false, closed = false;
    let serial = Promise.resolve(), sequence = 0, indexDirty = false;
    const session = crypto.randomUUID(), cache = new Map(), dirty = new Set(), segmentIndexes = new WeakMap();
    const filename = (id, date) => { if (!Model.safeId(id) || !Model.validDate(date)) throw new Error(T('无效的日期或设备号')); return 'day-' + id + '-' + date + '.json'; };
    function run(fn) { const result = serial.then(fn); serial = result.catch(() => {}); return result; }
    async function atomic(file, value) {
        const target = path.join(dir, file), temporary = target + '.tmp-' + process.pid + '-' + crypto.randomBytes(5).toString('hex');
        try { const handle = await fs.open(temporary, 'wx', 0o600); try { await handle.writeFile(value, 'utf8'); await handle.sync(); } finally { await handle.close(); } await fs.rename(temporary, target); }
        finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    }
    async function read(file) { const target = path.join(dir, file); if ((await fs.stat(target)).size > MAX_BYTES) throw new Error(T('使用时间文件过大，已保留原文件')); return JSON.parse(await fs.readFile(target, 'utf8')); }
    const blobCache=Blobs.createStore({read:async name=>{try{if((await fs.stat(path.join(dir,name))).size>MAX_BYTES)return null;return await fs.readFile(path.join(dir,name),'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}},write:atomic,remove:async name=>{if(!/^cloud-[a-f0-9]{64}\.json$/.test(name))throw new Error(T('无效缓存路径'));await fs.unlink(path.join(dir,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});}});
    function metadata(shard, digest) { return { date: shard.date, deviceId: shard.deviceId, deviceName: shard.deviceName, platform: Model.platformFor(shard), timeZone: shard.segments[0]?.timeZone || shard.timeZone || timeZone, count: shard.segments.length, hash: digest, updatedAt: Date.now() }; }
    async function persistDay(name) {
        const shard = cache.get(name); if (!shard || !dirty.has(name)) return;
        shard.segments.sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
        const text = JSON.stringify(shard); if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(T('单日使用时间记录超出安全上限，原数据已保留'));
        await atomic(name, text); const prior = index.days[name], stat = await fs.stat(path.join(dir, name)); index.days[name] = { ...metadata(shard, hash(text)), fileSize: stat.size, mtimeMs: stat.mtimeMs, uploadedHash: prior?.uploadedHash || '' }; dirty.delete(name); indexDirty = true;
    }
    async function trim() {
        while (cache.size > 4) { const name = cache.keys().next().value; await persistDay(name); cache.delete(name); }
    }
    async function load(id, date) {
        const name = filename(id, date);
        if (cache.has(name)) { const value = cache.get(name); cache.delete(name); cache.set(name, value); return value; }
        let value; try { value = Model.normalizeShard(await read(name)); } catch (error) { if (error.code !== 'ENOENT') throw error; value = { version: 1, deviceId: id, deviceName: id === deviceId ? deviceName : id, date, timeZone, segments: [] }; }
        cache.set(name, value); segmentIndexes.set(value, new Map(value.segments.map(segment => [segment.id, segment]))); await trim(); return value;
    }
    async function add(segment) {
        for (const part of Model.splitDays(segment)) {
            const shard = await load(part.segment.deviceId, part.date), lookup = segmentIndexes.get(shard), existing = lookup.get(part.segment.id);
            if (existing) existing.end = Math.max(existing.end, part.segment.end);
            else { shard.segments.push(part.segment); lookup.set(part.segment.id, part.segment); }
            dirty.add(filename(shard.deviceId, shard.date));
        }
    }
    async function flush() {
        for (const name of [...dirty]) await persistDay(name);
        if (open && (index.checkpoint?.at !== open.end || index.checkpoint?.session !== session)) { index.checkpoint = { at: open.end, session }; indexDirty = true; }
        if (indexDirty) { await atomic('index.json', JSON.stringify(index)); indexDirty = false; }
    }
    async function init() {
        if (initialized) return; await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        try { const saved = await read('index.json'); if (saved.version !== 1 || !saved.days || Array.isArray(saved.days) || !saved.sync || Array.isArray(saved.sync)) throw new Error(T('无效的使用时间索引')); index = saved; }
        catch (error) { if (error.code !== 'ENOENT') { await fs.copyFile(path.join(dir, 'index.json'), path.join(dir, 'index.recovery-' + Date.now() + '.json')); } }
        // Rebuild metadata from durable day files after an interrupted day/index commit.
        const names = (await fs.readdir(dir)).filter(name => /^day-[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}\.json$/.test(name));
        for (const name of names) {
            const stat = await fs.stat(path.join(dir, name)), prior = index.days[name];
            if (prior?.timeZone && stat.size === prior.fileSize && stat.mtimeMs === prior.mtimeMs) continue;
            const shard = Model.normalizeShard(await read(name)), text = JSON.stringify(shard), digest = hash(text);
            index.days[name] = { ...metadata(shard, digest), fileSize: stat.size, mtimeMs: stat.mtimeMs, updatedAt: prior?.hash === digest ? prior.updatedAt : Date.now(), uploadedHash: prior?.uploadedHash || '' };
        }
        recoverAt = Number(index.checkpoint?.at) || null; initialized = true; indexDirty = true; await flush();
        if (!options.readOnly) { timer = setInterval(() => { run(flush).catch(options.onError || (() => {})); }, options.flushIntervalMs || 15000); timer.unref?.(); }
    }
    async function observe(sample) {
        if (!initialized) await init(); if (closed || options.readOnly) return;
        const at = Math.trunc(Number(sample.at ?? sample.timestamp ?? Date.now())); if (!Number.isSafeInteger(at) || at < 0) throw new Error(T('无效的采集时间'));
        const monotonicMs = Number(sample.monotonicMs), state = Model.snapshotState(sample, settings);
        const appName = String(sample.appName || sample.app?.name || '').slice(0, 300), bundleId = String(sample.bundleId || sample.app?.bundleId || '').slice(0, 300);
        const title = settings.recordTitles ? String(sample.title || sample.windowTitle || '').slice(0, 1000) : '';
        const descriptor = { state, appName: state === 'active' ? appName : '', bundleId: state === 'active' ? bundleId : '', title: state === 'active' ? title : '' };
        if (typeof sample.locked === 'boolean') descriptor.locked = sample.locked;
        if (['on', 'off', 'unknown'].includes(sample.displayState)) descriptor.displayState = sample.displayState;
        if (['awake', 'sleeping'].includes(sample.systemState)) descriptor.systemState = sample.systemState;
        const signature = JSON.stringify(descriptor); let immediateFlush = false, transitionReason = '';
        if (open) {
            const delta = at - open.end, monoDelta = Number.isFinite(monotonicMs) && Number.isFinite(open.monotonicMs) ? monotonicMs - open.monotonicMs : delta;
            // Some macOS monotonic clocks stop in sleep; an explicit sleep event remains authoritative.
            const clockJump = delta < 0 || monoDelta < 0 || (open.state !== 'sleep' && Math.abs(delta - monoDelta) > 10000);
            const gap = delta > (settings.maxSampleGapMs || 30000) && !['sleep', 'paused'].includes(open.state);
            if (clockJump || gap) {
                transitionReason = clockJump ? 'clock-change' : 'collector-gap';
                if (delta > 0) await add({ id: session + '-gap-' + (++sequence), deviceId, start: open.end, end: at, state: 'unknown', timeZone, reason: clockJump ? 'clock-change' : 'collector-gap' });
                open = null;
            } else {
                const previousEnd = open.end; open.end = at;
                if (at > previousEnd) await add({ ...open, start: previousEnd });
                if (open.signature !== signature) { immediateFlush = ['sleep', 'paused'].includes(state); open = null; }
            }
        }
        if (!open) {
            if (recoverAt && at > recoverAt) await add({ id: session + '-recovery', deviceId, start: recoverAt, end: at, state: 'unknown', timeZone, reason: 'not-recorded' });
            recoverAt = null;
            const reason = String(transitionReason || sample.reason || '').slice(0, 100);
            open = { id: session + '-' + (++sequence), deviceId, start: at, end: at, timeZone, ...descriptor, signature, ...(reason ? { reason } : {}) };
        }
        open.monotonicMs = Number.isFinite(monotonicMs) ? monotonicMs : undefined; indexDirty = true;
        if (immediateFlush) await flush();
    }
    async function importShard(value) {
        const remote = Model.normalizeShard(value), local = await load(remote.deviceId, remote.date), merged = Model.normalizeShard({ ...remote, segments: Model.mergeSegments(local.segments, remote.segments) });
        const name = filename(remote.deviceId, remote.date); if (JSON.stringify(local) !== JSON.stringify(merged)) { cache.set(name, merged); segmentIndexes.set(merged, new Map(merged.segments.map(segment => [segment.id, segment]))); dirty.add(name); await flush(); }
        return merged;
    }
    const api = {
        deviceId, deviceName, timeZone, platform,
        init: () => run(init), observe: sample => run(() => observe(sample)), flush: () => run(flush),
        setOptions(value) { settings = { ...settings, ...value }; },
        query: value => run(async () => {
            if (!initialized) await init(); const date = value?.date || Model.dayKey(Date.now(), timeZone); if (!Model.validDate(date)) throw new Error(T('无效日期'));
            await flush(); const days = Object.values(index.days).filter(meta => meta.date === date && (!value?.deviceId || meta.deviceId === value.deviceId));
            const segments = []; for (const day of days) segments.push(...(await load(day.deviceId, day.date)).segments);
            const devices = [...new Map(Object.values(index.days).map(meta => [meta.deviceId, { id: meta.deviceId, name: meta.deviceName, timeZone: meta.timeZone, platform: Model.platformFor(meta) }])).values()];
            if (!devices.some(d => d.id === deviceId) && !options.readOnly) devices.push({ id: deviceId, name: deviceName, timeZone, platform });
            const sorted = Model.mergeSegments(segments); return { date, timeZone: days[0]?.timeZone || sorted[0]?.timeZone || timeZone, platform: Model.platformFor(days[0] || sorted[0] || {deviceId:value?.deviceId||deviceId}), devices, segments: sorted, summary: Model.summarize(sorted) };
        }),
        listDays: () => run(async () => { if (!initialized) await init(); await flush(); return Object.values(index.days).map(meta => ({ ...meta, platform: Model.platformFor(meta) })); }),
        getShard: (id, date) => run(async () => JSON.parse(JSON.stringify(await load(id, date)))),
        importShard: value => run(() => importShard(value)),
        markUploaded: (name, digest) => run(async () => { if (index.days[name]) { index.days[name].uploadedHash = digest; indexDirty = true; await flush(); } }),
        readSyncBlob: key => run(()=>blobCache.readSyncBlob(key)),
        writeSyncBlob: (key,text) => run(()=>blobCache.writeSyncBlob(key,text)),
        getSyncState: () => run(async () => JSON.parse(JSON.stringify(index.sync))),
        setSyncState: value => run(async () => { index.sync = JSON.parse(JSON.stringify(value)); indexDirty = true; await flush(); }),
        exportData: () => run(async () => { await flush(); const shards = []; for (const meta of Object.values(index.days)) shards.push(JSON.parse(JSON.stringify(await load(meta.deviceId, meta.date)))); return { version: 1, exportedAt: Date.now(), shards }; }),
        close: () => run(async () => { clearInterval(timer); await flush(); closed = true; }),
        filename
    };
    return api;
}
module.exports = { create };
