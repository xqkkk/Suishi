(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChronicleUsageMobile = api.create();
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    // 界面语言：页面里用全局的 ChronicleI18n；Node 测试里直接载入 shared/i18n.js。只在本模块内可见，不占用全局 T。
    const T = (text, params, context) => (root.ChronicleI18n || require('../../../shared/i18n.js')).t(text, params, context);
    const Blobs=typeof module==='object'&&module.exports?require('../../../shared/sync-blob-cache'):root.ChronicleSyncBlobs;
    const FOLDER = 'chronicle-usage-v1', MAX_BYTES = 24 * 1024 * 1024, INTERVAL = 300000;
    const clone = value => JSON.parse(JSON.stringify(value));
    const missing = error => /not exist|not found|ENOENT/i.test(String(error?.message || error?.code || error));

    function createFileStorage(options) {
        const filesystem = options.filesystem;
        if (filesystem) {
            let ready;
            const path = name => FOLDER + '/' + name;
            const folder = () => ready || (ready = filesystem.mkdir({ path: FOLDER, directory: 'DATA', recursive: true }).catch(async error => {
                // An existing folder is fine; permission/storage errors must surface.
                await filesystem.stat({ path: FOLDER, directory: 'DATA' });
            }));
            async function raw(name) {
                try { const value = await filesystem.readFile({ path: path(name), directory: 'DATA', encoding: 'utf8' }); return typeof value.data === 'string' ? value.data : await value.data.text(); }
                catch (error) { if (missing(error)) return null; throw error; }
            }
            return {
                async remove(name){if(!/^cloud-[a-f0-9]{64}\.json$/.test(name))throw new Error(T('无效缓存路径'));for(const suffix of ['', '.backup'])await filesystem.deleteFile({path:path(name+suffix),directory:'DATA'}).catch(error=>{if(!missing(error))throw error;});},
                async read(name) {
                    await folder(); const value = await raw(name);
                    if (value !== null) {
                        try { if (value.length > MAX_BYTES) throw new Error(T('使用时间缓存过大')); JSON.parse(value); return value; }
                        catch (_) { const backup = await raw(name + '.backup'); if (backup !== null) return backup; throw new Error(T('使用时间缓存损坏，原文件已保留')); }
                    }
                    return raw(name + '.backup');
                },
                async write(name, data) {
                    await folder();
                    if (data.length > MAX_BYTES) throw new Error(T('使用时间缓存过大，原文件已保留'));
                    const temporary = name + '.pending';
                    await filesystem.writeFile({ path: path(temporary), directory: 'DATA', encoding: 'utf8', data });
                    try {
                        let exists = false;
                        try { await filesystem.stat({ path: path(name), directory: 'DATA' }); exists = true; }
                        catch (error) { if (!missing(error)) throw error; }
                        // Capacitor rename can unlink its destination first; preserve a recovery copy.
                        if (exists) await filesystem.copy({ from: path(name), to: path(name + '.backup'), directory: 'DATA', toDirectory: 'DATA' });
                        await filesystem.rename({ from: path(temporary), to: path(name), directory: 'DATA', toDirectory: 'DATA' });
                    } finally { await filesystem.deleteFile({ path: path(temporary), directory: 'DATA' }).catch(() => {}); }
                }
            };
        }
        // Browser previews keep large day payloads in IndexedDB, never localStorage.
        const indexedDB = options.indexedDB || root.indexedDB;
        let ready;
        function database() {
            if (!indexedDB) return Promise.reject(new Error(T('此环境不支持本地使用时间缓存')));
            if (!ready) ready = new Promise((resolve, reject) => {
                const request = indexedDB.open('chronicle-usage-v1', 1);
                request.onupgradeneeded = () => request.result.createObjectStore('files');
                request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
            });
            return ready;
        }
        async function transact(mode, action) {
            const db = await database();
            return new Promise((resolve, reject) => {
                const tx = db.transaction('files', mode), request = action(tx.objectStore('files'));
                tx.oncomplete = () => resolve(request.result ?? null); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
            });
        }
        return { remove:name=>transact('readwrite',store=>store.delete(name)),read: name => transact('readonly', store => store.get(name)), write: (name, data) => transact('readwrite', store => store.put(data, name)) };
    }

    function createNative(plugin, options = {}) {
        let stopped = false;
        const pending = new Map(), requested = new Map(), now = options.now || Date.now;
        const notify = () => { if (!stopped) { options.onUpdate?.(); root.dispatchEvent?.(new root.CustomEvent('chronicle-usage-updated')); } };
        const read = async (method, args) => {
            if (stopped) throw new Error(T('使用时间界面已关闭'));
            if (typeof plugin[method] !== 'function') throw new Error(T('使用时间组件版本不匹配，请安装最新版岁时'));
            return plugin[method](args || {});
        };
        function ensureDay(args = {}) {
            if (stopped || typeof plugin.ensureDay !== 'function' || !args.date) return;
            const key = args.date + '/' + (args.deviceId || ''), last = requested.get(key);
            if (pending.has(key) || (last !== undefined && now() - last < 120000)) return;
            requested.set(key, now());
            while (requested.size > 100) requested.delete(requested.keys().next().value);
            const task = Promise.resolve().then(() => read('ensureDay', args)).then(value => {
                // A busy background worker is not a completed download. The visible
                // workspace will retry on its next low-frequency refresh.
                if(value?.status==='deferred'&&Number(value.retryAt)>now())requested.set(key,Number(value.retryAt)-120000);
                if (Number(value?.downloaded) > 0 || ['error','deferred'].includes(value?.status)) notify();
            }).catch(() => {}).finally(() => pending.delete(key));
            pending.set(key, task);
        }
        return {
            native: true,
            async query(args) { const value = await read('query', args); ensureDay(args); return value; },
            async icons(args) { try { return await read('icons', args); } catch (_) { return { icons: {} }; } },
            async devices() { const value = await read('devices'); return Array.isArray(value) ? value : value?.devices || []; },
            async status() { return { platform: 'android', captureSupported: true, ...await read('status') }; },
            async syncNow(args) { const value = await read('syncNow', args); notify(); return value; },
            async setSettings(settings) { await read('setSettings', settings); const value = await read('status'); notify(); return { platform: 'android', captureSupported: true, ...value }; },
            openUsageAccessSettings: () => read('openUsageAccessSettings'),
            // Native workers own collection, cache files and WebDAV. Closing this view
            // must never stop the worker or create a second JavaScript file writer.
            async stop() { stopped = true; },
            async whenIdle() { await Promise.allSettled([...pending.values()]); }
        };
    }

    function create(options = {}) {
        const capacitor = options.capacitor || root.Capacitor;
        const native = options.native === false ? null : options.native || capacitor?.Plugins?.ChronicleUsage;
        if (native) return createNative(native, options);
        if (options.native !== false && capacitor?.isNativePlatform?.() && capacitor?.getPlatform?.() === 'android') {
            const message = T('当前安装包缺少使用时间组件，请安装最新版岁时');
            return createNative({
                async status() { return { platform: 'android', captureSupported: false, captureState: 'plugin-unavailable', enabled: false, error: message }; },
                async query() { return { segments: [] }; }, async devices() { return { devices: [] }; },
                async syncNow() { return { status: 'error', message }; }
            }, options);
        }
        const Model = options.Model || root.ChronicleUsageModel, Sync = options.Sync || root.ChronicleUsageSync;
        if (!Model || !Sync) throw new Error(T('使用时间组件尚未加载'));
        const files = options.files || createFileStorage({ filesystem: options.filesystem || root.Capacitor?.Plugins?.Filesystem, indexedDB: options.indexedDB }), blobCache=Blobs.createStore(files);
        const getConfig = options.getConfig || (() => root.MobileChronicle?.getUsageSyncConfig?.() || { enabled: false });
        const transport = options.transport || (request => root.MobileChronicle?.usageTransport?.(request) || Promise.reject(new Error(T('同步连接尚未准备好'))));
        const now = options.now || Date.now, cache = new Map(), requested = new Map(), pendingDays = new Map();
        const timeZone = options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        let index = { version: 1, days: {}, sync: {} }, initializing, serial = Promise.resolve(), timer, stopped = false, failures = 0, error = '';
        let selected = { date: Model.dayKey(now(), timeZone) }, latestStatus = { status: 'idle' };
        const name = (id, date) => { if (!Model.safeId(id) || !Model.validDate(date)) throw new Error(T('无效的使用时间日期或设备')); return 'day-' + id + '-' + date + '.json'; };
        const queue = fn => { const task = serial.then(fn); serial = task.catch(() => {}); return task; };
        function notify() { options.onUpdate?.(); root.dispatchEvent?.(new root.CustomEvent('chronicle-usage-updated')); }
        async function digest(text) {
            const crypto = options.crypto || root.crypto;
            const value = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)); return Array.from(new Uint8Array(value), x => x.toString(16).padStart(2, '0')).join('');
        }
        function initialize() {
            if (!initializing) initializing = (async () => {
                const raw = await files.read('index.json');
                if (raw !== null) {
                    const saved = JSON.parse(raw);
                    if (saved.version !== 1 || !saved.days || Array.isArray(saved.days) || !saved.sync || Array.isArray(saved.sync)) throw new Error(T('无效的使用时间缓存目录'));
                    for (const [key, value] of Object.entries(saved.days)) if (key !== name(value.deviceId, value.date)) throw new Error(T('无效的使用时间缓存路径'));
                    for (const entry of Object.values(saved.sync.manifests || {})) Sync.normalizeManifest(entry.value);
                    index = saved;
                }
            })();
            return initializing;
        }
        const saveIndex = () => files.write('index.json', JSON.stringify(index));
        function remember(key, value) { cache.delete(key); cache.set(key, value); while (cache.size > 4) cache.delete(cache.keys().next().value); return value; }
        async function load(id, date) {
            const key = name(id, date);
            if (cache.has(key)) return remember(key, cache.get(key));
            const raw = await files.read(key);
            if (raw === null) return { version: 1, deviceId: id, deviceName: id, date, segments: [] };
            const shard = Model.normalizeShard(JSON.parse(raw));
            if (shard.deviceId !== id || shard.date !== date) throw new Error(T('使用时间缓存日期不匹配'));
            return remember(key, shard);
        }
        const store = {
            deviceId: 'mobile-reader', deviceName: '手机查看', timeZone,
            readSyncBlob: key => queue(async()=>{await initialize();return blobCache.readSyncBlob(key);}),
            writeSyncBlob: (key,text) => queue(async()=>{await initialize();await blobCache.writeSyncBlob(key,text);}),
            getSyncState: () => queue(async () => { await initialize(); return clone(index.sync); }),
            setSyncState: value => queue(async () => { await initialize(); index.sync = clone(value); await saveIndex(); }),
            listDays: () => queue(async () => { await initialize(); return Object.values(index.days).map(value => ({ ...value })); }),
            importShard: value => queue(async () => {
                await initialize();
                const remote = Model.normalizeShard(value), local = await load(remote.deviceId, remote.date);
                const shard = Model.normalizeShard({ ...remote, segments: Model.mergeSegments(local.segments, remote.segments) });
                const key = name(shard.deviceId, shard.date), text = JSON.stringify(shard);
                if(index.days[key]&&JSON.stringify(local)===text)return clone(local);
                await files.write(key, text);
                remember(key, shard);
                index.days[key] = { deviceId: shard.deviceId, deviceName: shard.deviceName, platform: shard.platform, date: shard.date,
                    timeZone: shard.timeZone || shard.segments[0]?.timeZone || timeZone, count: shard.segments.length, hash: await digest(text), updatedAt: now() };
                await saveIndex(); return clone(shard);
            }),
            // Any accidental writer path is a programming error, never a cloud mutation.
            markUploaded() { throw new Error(T('当前使用时间缓存为只读')); },
            getShard() { throw new Error(T('手机版使用时间不提供上传')); }
        };
        const engine = Sync.create({ store, readOnly: true, getConfig, intervalMs: INTERVAL,
            transport(request) {
                if (!['GET', 'HEAD', 'PROPFIND'].includes(String(request.method).toUpperCase())) return Promise.reject(new Error(T('当前使用时间缓存为只读')));
                return transport(request);
            },
            onStatus(value) { latestStatus = value; if (value.status !== 'syncing') notify(); },
            allowHttpForTests: options.allowHttpForTests === true
        });
        async function devices() {
            await initialize(); await serial;
            const values = new Map();
            for (const day of Object.values(index.days)) values.set(day.deviceId, { id: day.deviceId, name: day.deviceName, platform: day.platform, timeZone: day.timeZone || timeZone });
            for (const { value } of Object.values(index.sync.manifests || {})) values.set(value.deviceId, { id: value.deviceId, name: value.deviceName, platform: value.platform, timeZone: value.timeZone || timeZone });
            return [...values.values()];
        }
        function ensure(request) {
            const key = request.date + '/' + (request.deviceId || '');
            if (stopped || pendingDays.has(key) || now() - (requested.get(key) || 0) < 30000) return;
            requested.set(key, now()); while (requested.size > 100) requested.delete(requested.keys().next().value);
            const task = engine.ensureDay(request).then(outcome => {
                if (outcome.status === 'error') { latestStatus = outcome; notify(); }
                else if (outcome.downloaded > 0) { latestStatus = { ...engine.getStatus(), status: 'ok' }; notify(); }
            }).catch(() => { error = T('使用时间同步暂未成功，仍可查看已缓存记录'); notify(); }).finally(() => pendingDays.delete(key));
            pendingDays.set(key, task);
        }
        async function query(value = {}) {
            await initialize();
            const date = value.date || Model.dayKey(now(), timeZone), deviceId = value.deviceId || '';
            if (!Model.validDate(date) || (deviceId && !Model.safeId(deviceId))) throw new Error(T('无效的使用时间日期或设备'));
            selected = { date, deviceId };
            const result = await queue(async () => {
                const segments = [];
                for (const day of Object.values(index.days).filter(day => day.date === date && (!deviceId || day.deviceId === deviceId))) segments.push(...(await load(day.deviceId, date)).segments);
                const sorted = Model.mergeSegments(segments);
                return { date, segments: sorted, summary: Model.summarize(sorted), timeZone: sorted[0]?.timeZone || index.days[name(deviceId || 'unknown', date)]?.timeZone || timeZone };
            });
            result.devices = await devices();
            if (!result.segments.length) {
                const cachedDay = Object.values(index.days).find(day => day.date === date && (!deviceId || day.deviceId === deviceId));
                const cachedManifest = Object.values(index.sync.manifests || {}).map(item => item.value).find(item => (!deviceId || item.deviceId === deviceId) && item.days?.[date]);
                result.timeZone = cachedDay?.timeZone || cachedManifest?.days[date]?.timeZone || cachedManifest?.timeZone
                    || result.devices.find(item => item.id === deviceId)?.timeZone || timeZone;
            }
            ensure(selected); return result;
        }
        async function syncNow(request = selected) {
            await initialize();
            const result = await engine.syncNow(request); latestStatus = result;
            if (result.status === 'ok') { error = ''; failures = 0; } else if (result.status === 'error') failures++;
            notify(); return result;
        }
        function schedule(delay) {
            clearTimeout(timer); if (stopped || options.autoStart === false) return;
            timer = setTimeout(async () => { try { await syncNow(selected); } catch (_) { failures++; } schedule(Math.min(3600000, INTERVAL * 2 ** Math.min(failures, 4))); }, delay);
            timer.unref?.();
        }
        schedule(10000);
        return {
            query, devices, syncNow,
            async status() { await initialize(); return { platform: 'browser', captureSupported: false, captureState: 'unsupported', enabled: false, sync: { ...latestStatus }, error }; },
            async stop() { stopped = true; clearTimeout(timer); await engine.stop(); await Promise.allSettled([...pendingDays.values()]); await serial; },
            // Useful for an offline view after a manually requested refresh.
            async whenIdle() { await Promise.allSettled([...pendingDays.values()]); await serial; }
        };
    }
    return { create, createNative, createFileStorage };
});
