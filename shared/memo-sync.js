(function (root, factory) {
    const api = factory(typeof module === 'object' && module.exports ? require('./webdav-client') : root.CalendarWebDAV,
        typeof module === 'object' && module.exports ? require('./memo-model') : root.ChronicleMemoModel,
        typeof module === 'object' && module.exports ? require('./sync-blob-cache') : root.ChronicleSyncBlobs);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleMemoSync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (WebDAV, Model, Blobs) {
    'use strict';
    const T = (text, params, context) => (globalThis.ChronicleI18n || require('./i18n.js')).t(text, params, context);
    const INTERVAL_MS = 180000, EDIT_DELAY_MS = 15000;
    async function digest(text) {
        if (typeof module === 'object' && module.exports) return require('node:crypto').createHash('sha256').update(text).digest('hex');
        const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    function replica(text, deviceId) {
        if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > Model.MAX_BYTES + 1024) throw new Error(T('云端备忘录文件过大或无效'));
        const value = JSON.parse(text);
        if (value?.version !== 1 || value.kind !== 'chronicle-memo-replica' || value.deviceId !== deviceId) throw new Error(T('云端备忘录设备标识不匹配'));
        return Model.normalizeDocument(value.document);
    }
    function create(options) {
        const store = options.store;
        if (!store || !Model.safeId(store.deviceId) || store.deviceId.length > 100 || typeof options.getConfig !== 'function' || typeof options.transport !== 'function') throw new Error(T('备忘录同步配置不完整'));
        let running = null, timer = null, stopped = true, generation = 0, failures = 0, dirty = false, dirtySince = 0;
        const monotonic = () => typeof performance !== 'undefined' ? performance.now() : Date.now();
        let status = { status: 'idle', lastSyncedAt: null }, destination = '', folderReady = false;
        const operations = new Set();
        const notify = value => { status = { lastSyncedAt: status.lastSyncedAt, ...value, at: Date.now() }; options.onStatus?.({ ...status }); };
        function check(context) { if (context.generation !== generation) { const error = new Error(T('备忘录同步已暂停')); error.canceled = true; throw error; } }
        async function checked(context, fn, isLocal = false) {
            check(context); const promise = Promise.resolve().then(() => { check(context); return fn(); });
            if (isLocal) operations.add(promise);
            try { const result = await promise; check(context); return result; } finally { operations.delete(promise); }
        }
        const local = (context, method, ...args) => checked(context, () => store[method](...args), true);
        async function prepare(context) {
            const raw = await checked(context, () => options.getConfig());
            if (!raw?.enabled || !raw.username || !raw.password) { notify({ status: 'disabled', message: T('备忘录已保存在本机；在菜单中启用坚果云后会自动同步') }); return false; }
            const url = new URL(raw.baseUrl || WebDAV.DEFAULT_BASE_URL), folder = String(raw.folder || 'CalendarSync').replace(/^\/+|\/+$/g, '');
            if (!['https:', ...(options.allowHttpForTests ? ['http:'] : [])].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(T('备忘录同步需要有效的 HTTPS 地址'));
            if (folder.split('/').some(part => !part || part === '.' || part === '..') || /[\\\x00-\x1f?#]/.test(folder)) throw new Error(T('同步目录无效'));
            const config = { ...raw, baseUrl: url.href.replace(/\/+$/, ''), folder };
            const key = await checked(context, () => digest(config.baseUrl + '\0' + folder + '\0' + config.username));
            const saved = await local(context, 'getSyncState');
            context.state = saved?.destination === key ? JSON.parse(JSON.stringify(saved)) : { destination: key, files: {} };
            context.state.files ||= {};
            if (destination !== key) { destination = key; folderReady = false; }
            const transport = request => checked(context, async () => {
                const condition = context.conditions.get(request.url);
                if (request.method === 'PUT' && condition) request = { ...request, headers: { ...request.headers, ...condition } };
                const response = await options.transport(request);
                if (response.status === 412) { const error = new Error(T('云端备忘录已变化，正在重新合并')); error.conflict = true; throw error; }
                if ([301, 302, 303, 307, 308].includes(response.status)) throw new Error(T('同步服务器要求跳转，请在菜单填写最终地址'));
                if (typeof response.body === 'string' && response.body.length > Model.MAX_BYTES + 1024) throw new Error(T('云端备忘录响应过大'));
                if (request.method === 'GET' || request.method === 'PUT') {
                    const etag = Object.entries(response.headers || {}).find(([key]) => key.toLowerCase() === 'etag')?.[1];
                    if ([200, 201, 204].includes(response.status) && typeof etag === 'string') context.etags.set(request.url, etag);
                    else context.etags.delete(request.url);
                }
                return response;
            });
            const wrap = value => Object.fromEntries(Object.entries(value).map(([key, fn]) => [key, typeof fn === 'function' ? (...args) => checked(context, () => fn(...args)) : fn]));
            context.parent = wrap(WebDAV.create({ ...config, transport }));
            context.client = wrap(WebDAV.create({ ...config, folder: folder + '/memos-v1', transport }));
            const buckets=new Set();
            const partClient = name => { if(!/^[a-f0-9]{64}\.json$/.test(name))throw new Error(T('备忘录分块路径无效'));return wrap(WebDAV.create({...config,folder:folder+'/memos-v1/parts/'+name.slice(0,2),transport})); };
            context.parts = {get:(name,etag)=>partClient(name).get(name,etag),put:async(name,body,opts)=>{const bucket=name.slice(0,2);if(!buckets.has(bucket)){await context.client.ensureSubFolder('parts/'+bucket);buckets.add(bucket);}return partClient(name).put(name,body,opts);}};
            context.knownParts=new Set();
            context.blobs = {readSyncBlob:key=>store.readSyncBlob?local(context,'readSyncBlob',key):null,writeSyncBlob:(key,text)=>store.writeSyncBlob?local(context,'writeSyncBlob',key,text):null};
            return true;
        }
        async function persistState(context) { return local(context, 'setSyncState', JSON.parse(JSON.stringify(context.state))); }
        async function conditionalPut(context, name, text, previous) {
            const url = context.client.folderUrl + encodeURIComponent(name), rawEtag = context.etags.get(url);
            if (previous.status === 200 && !rawEtag) throw new Error(T('云端缺少版本标记；备忘录已保留本机，未覆盖云端'));
            context.conditions.set(url, previous.status === 404 ? { 'If-None-Match': '*' } : { 'If-Match': rawEtag });
            try { return await context.client.put(name, text); } finally { context.conditions.delete(url); }
        }
        function index(text, id) {
            const value = JSON.parse(text);
            if (value.version !== 2 || value.kind !== 'chronicle-memo-index' || value.deviceId !== id || !value.notes || Array.isArray(value.notes) || Object.keys(value.notes).length > 50000) throw new Error(T('云端备忘录索引无效，请使用最新版岁时'));
            for (const [key, hash] of Object.entries(value.notes)) if (!Model.safeId(key) || !Blobs.validHash(hash)) throw new Error(T('云端备忘录分块标识无效'));
            // purged：该设备上彻底删除的备忘录及删除时的版本时钟（旧版本程序会忽略这个字段）。
            if (value.purged !== undefined && (!value.purged || typeof value.purged !== 'object' || Array.isArray(value.purged))) throw new Error(T('云端备忘录删除记录无效'));
            // order：手动排序的位置（旧版本程序会忽略这个字段）。
            if (value.order !== undefined && (!value.order || typeof value.order !== 'object' || Array.isArray(value.order))) throw new Error(T('云端备忘录顺序记录无效'));
            return value;
        }
        async function notePieces(id, note) {
            const pieces = new Map(), refs = [];
            for (const revision of note.revisions) {
                const body = JSON.stringify({ version: 1, kind: 'chronicle-memo-revision', id, revision }), hash = await digest(body);
                refs.push(hash); pieces.set(hash, body);
            }
            const body = JSON.stringify({ version: 2, kind: 'chronicle-memo-note', id, revisions: refs, protected: note.protected });
            return { body, hash: await digest(body), pieces };
        }
        function noteIndex(body, id) {
            const note = JSON.parse(body);
            if (note.version !== 2 || note.kind !== 'chronicle-memo-note' || note.id !== id || !Array.isArray(note.revisions) || !note.revisions.length || note.revisions.length > 10000 || note.revisions.some(hash=>!Blobs.validHash(hash)) || new Set(note.revisions).size !== note.revisions.length || !Array.isArray(note.protected) || note.protected.some(key=>!Model.safeId(key))) throw new Error(T('备忘录历史分块索引无效'));
            return note;
        }
        async function readReplica(context, text, id) {
            if (JSON.parse(text).version === 1) return replica(text, id);
            const value = index(text, id), doc = Model.createDocument(), current = await local(context, 'read');
            doc.purged = value.purged || {};
            doc.order = value.order || {};
            let bytes = 0;
            for (const [key, hash] of Object.entries(value.notes)) {
                const own = current.notes[key] ? await notePieces(key, current.notes[key]) : null;
                const body = own?.hash === hash ? own.body : await Blobs.read(context.parts, hash, context.blobs);
                const note = noteIndex(body, key), revisions = [];
                for (const ref of note.revisions) {
                    const raw = own?.pieces.get(ref) || await Blobs.read(context.parts, ref, context.blobs), part = JSON.parse(raw);
                    bytes += new TextEncoder().encode(raw).byteLength;
                    if (bytes > Model.MAX_BYTES) throw new Error(T('云端备忘录超出容量，本机内容已保留'));
                    if (part.version !== 1 || part.kind !== 'chronicle-memo-revision' || part.id !== key || !part.revision) throw new Error(T('备忘录版本分块编号不匹配'));
                    revisions.push(part.revision); context.knownParts.add(ref);
                }
                context.knownParts.add(hash); doc.notes[key] = { revisions, protected: note.protected };
            }
            return Model.normalizeDocument(doc);
        }
        async function cycle(context) {
            if (!await prepare(context)) return status;
            notify({ status: 'syncing' });
            const entries = (await context.client.list()).filter(entry => /^device-[A-Za-z0-9_-]{1,100}\.json$/.test(entry.name));
            if (entries.length > 200) throw new Error(T('云端备忘录设备文件过多，已停止同步以保护性能'));
            let downloaded = 0, uploaded = 0;
            for (const entry of entries) {
                if (entry.size > Model.MAX_BYTES + 1024) throw new Error(T('云端备忘录文件过大'));
                const known = context.state.files[entry.name];
                if (entry.etag && known?.etag === entry.etag) continue;
                const response = await context.client.get(entry.name, known?.rawEtag);
                if (response.status === 304 || response.status === 404) continue;
                const doc = await readReplica(context, response.content, entry.name.slice(7, -5));
                await local(context, 'merge', doc);
                context.state.files[entry.name] = { etag: response.etag || entry.etag || '', rawEtag: context.etags.get(context.client.folderUrl + encodeURIComponent(entry.name)) || '' };
                downloaded++;
            }
            await persistState(context);
            const name = 'device-' + store.deviceId + '.json';
            let document = Model.normalizeDocument(await local(context, 'read')), hash = await digest(Model.serialize(document));
            const listedOwn = entries.some(entry => entry.name === name);
            // 只剩删除记录（最后一条备忘录也被彻底删除）时同样要上传，其他设备才会删掉它。
            if ((Object.keys(document.notes).length || Object.keys(document.purged || {}).length) && (hash !== context.state.uploadedHash || !listedOwn)) {
                if (!folderReady) {
                    await context.parent.ensureFolder(); await context.parent.ensureSubFolder('memos-v1');
                    await context.client.ensureSubFolder('parts');
                    check(context); folderReady = true;
                }
                for (let attempt = 0; attempt < 4; attempt++) {
                    const previous = await context.client.get(name);
                    if(previous.status===200&&!context.etags.get(context.client.folderUrl+encodeURIComponent(name)))throw new Error(T('云端未提供 ETag，备忘录已保留本机'));
                    if (previous.status === 200) await local(context, 'merge', await readReplica(context, previous.content, store.deviceId));
                    const prior = previous.status === 200 && JSON.parse(previous.content).version === 2 ? index(previous.content, store.deviceId) : null;
                    document = Model.normalizeDocument(await local(context, 'read'));
                    hash = await digest(Model.serialize(document));
                    const next = { version: 2, kind: 'chronicle-memo-index', deviceId: store.deviceId, notes: {} };
                    // 没有删除记录时不写这个字段，旧设备上传的索引保持逐字节一致，不会因升级而重传。
                    if (Object.keys(document.purged || {}).length) next.purged = document.purged;
                    if (Object.keys(document.order || {}).length) next.order = document.order;
                    for (const [id, note] of Object.entries(document.notes)) {
                        const piece = await notePieces(id, note);
                        if (prior?.notes[id] !== piece.hash && !context.knownParts.has(piece.hash)) {
                            for (const [hash, body] of piece.pieces) if (!context.knownParts.has(hash)) {
                                await Blobs.publish(context.parts, body, context.blobs); context.knownParts.add(hash);
                            }
                            await Blobs.publish(context.parts, piece.body, context.blobs); context.knownParts.add(piece.hash);
                        }
                        next.notes[id] = piece.hash;
                    }
                    const wire = JSON.stringify(next);
                    try {
                        const result = previous.content === wire ? previous : await conditionalPut(context, name, wire, previous);
                        // Publish the index only after all referenced pieces have
                        // passed GET + SHA-256 verification. Lost replies are retried
                        // idempotently; a copied device ID is merged again on 412.
                        const verified = previous.content === wire ? previous : await context.client.get(name);
                        if (verified.content !== wire) { const error = new Error(T('备忘录索引已变化，正在重新合并')); error.conflict = true; throw error; }
                        context.state.files[name] = { etag: verified.etag || result.etag || '', rawEtag: context.etags.get(context.client.folderUrl + encodeURIComponent(name)) || '' };
                        context.state.uploadedHash = hash; uploaded = previous.content === wire ? 0 : 1; await persistState(context); break;
                    } catch (error) { if (!error.conflict || attempt === 3) throw error; }
                }
            }
            failures = 0; notify({ status: 'ok', uploaded, downloaded, pending: dirty, lastSyncedAt: Date.now() }); return status;
        }
        async function syncNow() {
            if (running) return running;
            if(status.retryAt>Date.now())return status;
            const context = { generation, conditions: new Map(), etags: new Map() };
            dirty = false; dirtySince = 0;
            const task = cycle(context).catch(error => {
                if (error.canceled || context.generation !== generation) return { status: 'canceled' };
                if(!error.deferred)failures++; notify({ status: error.deferred?'deferred':'error', message: error.message, pending: true,retryAt:error.retryAt||0,reason:error.reason||'',httpStatus:error.httpStatus||0 }); return status;
            }).finally(() => {
                if (running !== task) return;
                running = null;
                if (context.generation === generation && !stopped) schedule(dirty ? EDIT_DELAY_MS : Math.min(3600000, (options.intervalMs || INTERVAL_MS) * 2 ** Math.min(failures, 4)));
            });
            running = task; return task;
        }
        function schedule(delay) { delay=status.retryAt>Date.now()?status.retryAt-Date.now():delay;clearTimeout(timer); if (stopped) return; timer = setTimeout(() => syncNow(), delay); timer.unref?.(); }
        return {
            start() { if (!stopped) return; stopped = false; schedule(options.initialDelayMs ?? 10000); },
            stop() {
                stopped = true; generation++; clearTimeout(timer); running = null; folderReady = false; destination = '';
                return Promise.race([Promise.allSettled([...operations]), new Promise(resolve => { const t = setTimeout(resolve, 250); t.unref?.(); })]);
            },
            markDirty() {
                if (!dirty) dirtySince = monotonic(); dirty = true;
                // Debounce typing, but never postpone a continuous writing session
                // indefinitely: submit at least once a minute while edits continue.
                if (!running) schedule(Math.max(0, Math.min(options.editDelayMs ?? EDIT_DELAY_MS, 60000 - (monotonic() - dirtySince))));
            },
            syncNow,
            getStatus() { return { ...status, pending: dirty || status.pending === true }; }
        };
    }
    return { create, INTERVAL_MS, EDIT_DELAY_MS };
});
