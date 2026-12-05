(function (root, factory) {
    const api = factory(typeof module === 'object' && module.exports ? require('./webdav-client') : root.CalendarWebDAV,
        typeof module === 'object' && module.exports ? require('./usage-model') : root.ChronicleUsageModel,
        typeof module === 'object' && module.exports ? require('./sync-blob-cache') : root.ChronicleSyncBlobs,
        typeof module === 'object' && module.exports ? require('./sync-request-budget') : root.ChronicleRequestBudget);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleUsageSync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (WebDAV, Model, Blobs, Budget) {
    'use strict';
    const T = (text, params, context) => (globalThis.ChronicleI18n || require('./i18n.js')).t(text, params, context);
    const INTERVAL_MS = 300000, MAX_BYTES = 24 * 1024 * 1024;
    function parse(value) { if (typeof value !== 'string' || value.length > MAX_BYTES) throw new Error(T('使用时间云端文件大小无效')); return JSON.parse(value); }
    function manifest(value, id) {
        if (!value || ![1, 2].includes(value.version) || !Model.safeId(value.deviceId) || (id && value.deviceId !== id) || !value.days || Array.isArray(value.days) || Object.keys(value.days).length > 50000) throw new Error(T('无效的使用时间云端目录'));
        const days = {};
        for (const [date, item] of Object.entries(value.days)) {
            if (!Model.validDate(date) || !/^[a-f0-9]{64}$/.test(item?.hash || '')) throw new Error(T('无效的使用时间云端日分片'));
            days[date] = { ...(item.format === 2 ? { format: 2 } : {}), hash: item.hash, count: Math.max(0, Number(item.count) || 0), updatedAt: Math.max(0, Number(item.updatedAt) || 0), timeZone: Model.normalizeTimeZone(item.timeZone || value.timeZone || 'UTC') };
        }
        return { version: value.version, deviceId: value.deviceId, deviceName: String(value.deviceName || value.deviceId).slice(0, 120), timeZone: Model.normalizeTimeZone(value.timeZone || 'UTC'), days,
            ...(['android','darwin','win32'].includes(value.platform) ? { platform: value.platform } : {}) };
    }
    async function digest(value) {
        if (typeof module === 'object' && module.exports) return require('node:crypto').createHash('sha256').update(value).digest('hex');
        const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)); return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    }
    function create(options) {
        const store = options.store,now=options.now||Date.now;
        if (!store || typeof options.getConfig !== 'function' || typeof options.transport !== 'function') throw new Error(T('使用时间同步配置不完整'));
        let timer, running = null, runningKind = null, stopped = true, lastStatus = { status: 'idle' }, failures = 0, clientKey = '', generation = 0;
        const localOperations = new Set();
        let state = { manifests: {}, downloaded: {} }, ready = false;
        const notify = value => { lastStatus = { lastSyncedAt: lastStatus.lastSyncedAt || null, ...value, at: now() }; options.onStatus?.(lastStatus); };
        const fname = (id, date) => 'day-' + id + '-' + date + '.json';
        function check(context) { if (context.generation !== generation) { const error = new Error(T('使用时间同步已暂停')); error.canceled = true; throw error; } }
        async function checked(context, action, local = false) {
            check(context); const promise = Promise.resolve().then(() => { check(context); return action(); });
            if (local) localOperations.add(promise);
            try { const result = await promise; check(context); return result; }
            finally { if (local) localOperations.delete(promise); }
        }
        const local = (context, method, ...args) => checked(context, () => {
            if (method === 'setSyncState') args[0] = JSON.parse(JSON.stringify(args[0]));
            return store[method](...args);
        }, true);
        function client(context, options) {
            const raw = WebDAV.create(options), wrapped = {};
            for (const [key, value] of Object.entries(raw)) wrapped[key] = typeof value === 'function' ? (...args) => checked(context, () => value(...args)) : value;
            return wrapped;
        }
        function validateConfig(config) {
            const baseUrl = new URL(config.baseUrl || WebDAV.DEFAULT_BASE_URL);
            if (!['https:', ...(options.allowHttpForTests ? ['http:'] : [])].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) throw new Error(T('使用时间同步需要有效的 HTTPS 地址'));
            const folder = String(config.folder || 'CalendarSync').replace(/^\/+|\/+$/g, '');
            if (folder.split('/').some(p => !p || p === '.' || p === '..') || /[\\\x00-\x1f?#]/.test(folder)) throw new Error(T('同步目录无效'));
            return { ...config, baseUrl: baseUrl.href.replace(/\/+$/, ''), folder };
        }
        async function prepare(context) {
            const raw = await checked(context, () => options.getConfig());
            if (!raw?.enabled || !raw.username || !raw.password) { notify({ status: 'disabled', message: T('请先在菜单中启用坚果云同步') }); return false; }
            const config = validateConfig(raw), key = await checked(context, () => digest(config.baseUrl + '\0' + config.folder + '\0' + config.username));
            if (key !== clientKey) {
                const saved = await local(context, 'getSyncState');
                context.state = saved.destination === key ? saved : { destination: key, manifests: {}, downloaded: {} };
                clientKey = key; ready = false;
            } else context.state = JSON.parse(JSON.stringify(state));
            context.requestCount=0;context.uploaded=new Set();context.state.folders ||= {};
            context.state.manifests ||= {}; context.state.downloaded ||= {}; context.state.uploaded ||= {}; context.state.pendingManifest ||= {}; context.state.pendingParts ||= {};
            check(context); state = context.state;
            // Always recreate clients so an application-password change takes effect immediately.
            const transport = async request => {
                check(context); const condition = context.conditions.get(request.url);
                if (request.method === 'PUT' && condition) request = { ...request, headers: { ...request.headers, ...condition } };
                if(context.requestCount >= (options.maxRequestsPerCycle||48))throw Budget.deferred({reason:'batch-limit',retryAt:now()+30000},now());context.requestCount++;
                const response = await checked(context, () => options.transport(request));
                if (request.method === 'GET' || request.method === 'PUT') {
                    const rawEtag = response.headers && Object.entries(response.headers).find(([name]) => name.toLowerCase() === 'etag')?.[1];
                    if ([200, 201, 204, 304].includes(response.status) && typeof rawEtag === 'string') context.rawEtags.set(request.url, rawEtag);
                    else if (response.status !== 304) context.rawEtags.delete(request.url);
                }
                if (response.status === 412) { const error = new Error(T('使用时间云端文件已更新，正在合并')); error.conflict = true; throw error; }
                if ([301, 302, 303, 307, 308].includes(response.status)) throw new Error(T('同步服务器要求跳转，请在菜单填写最终地址'));
                if (response.body?.length > MAX_BYTES) throw new Error(T('使用时间云端响应过大，已停止读取'));
                return response;
            };
            context.parentsClient = client(context, { ...config, transport });
            context.rootClient = client(context, { ...config, folder: config.folder + '/usage-v1', transport });
            context.daysClient = client(context, { ...config, folder: config.folder + '/usage-v1/days', transport });
            context.parts = (id,date) => client(context, { ...config, folder: config.folder + '/usage-v1/parts/' + id + '/' + date, transport });
            context.blobs = {readSyncBlob:key=>store.readSyncBlob?local(context,'readSyncBlob',key):null,writeSyncBlob:(key,text)=>store.writeSyncBlob?local(context,'writeSyncBlob',key,text):null};
            return true;
        }
        async function ensureFolder(context) {
            check(context); if (ready||context.state.folders.root) return; await context.parentsClient.ensureFolder(); await context.parentsClient.ensureSubFolder('usage-v1'); await context.rootClient.ensureSubFolder('days'); check(context); ready = true;context.state.folders.root=true;await local(context,'setSyncState',context.state);
        }
        async function conditionalPut(context, client, name, body, response) {
            check(context);
            if (response.status === 200 && !response.etag) throw new Error(T('云端没有返回 ETag，为避免覆盖数据，本次上传已保留在本机'));
            const url = client.folderUrl + encodeURIComponent(name);
            // Jianguoyun returns bare opaque ETags and compares their exact wire
            // representation. Other servers return quoted (sometimes weak) tags.
            // CalendarWebDAV normalizes ETags for comparisons, so retain the raw
            // GET header here instead of reconstructing or unconditionally quoting it.
            const rawEtag = context.rawEtags.get(url);
            if (response.status === 200 && !rawEtag) throw new Error(T('无法核对云端原始 ETag，本次上传已保留在本机'));
            context.conditions.set(url, response.status === 404 ? { 'If-None-Match': '*' } : { 'If-Match': rawEtag });
            try { return await client.put(name, body); } finally { context.conditions.delete(url); }
        }
        async function refreshManifests(context) {
            const state = context.state;
            const listed = await context.rootClient.list();
            if(listed.missing){state.folders={};state.pendingParts={};ready=false;}
            if ((listed.resourceCount ?? listed.length) >= 750) throw new Error(T('使用时间目录无法确认完整，本机记录已保留'));
            const seen=new Set(listed.map(item=>item.name)); for(const name of Object.keys(state.manifests)) if(!seen.has(name)) delete state.manifests[name];
            for (const entry of listed.filter(item => /^manifest-[A-Za-z0-9_-]{1,100}\.json$/.test(item.name))) {
                const previous = state.manifests[entry.name]; if (previous && entry.etag && previous.etag === entry.etag) continue;
                const response = await context.rootClient.get(entry.name, previous?.httpEtag || previous?.etag); if (response.status === 304 || response.status === 404) continue;
                const value = manifest(parse(response.content), entry.name.slice(9, -5));
                state.manifests[entry.name] = { etag: response.etag || entry.etag || '', httpEtag: context.rawEtags.get(context.rootClient.folderUrl + encodeURIComponent(entry.name)) || '', value };
            }
            state.lastManifestCheck = now(); await local(context, 'setSyncState', state);
        }
        function dayIndex(value, id, date) {
            if (value?.version !== 2 || value.kind !== 'chronicle-usage-index' || value.deviceId !== id || value.date !== date || !Array.isArray(value.parts) || value.parts.length > 6250 || value.parts.some(hash => !Blobs.validHash(hash)) || new Set(value.parts).size !== value.parts.length || !Number.isInteger(value.count) || value.count < 0 || value.count > 100000) throw new Error(T('云端使用时间索引无效，请使用最新版岁时'));
            return value;
        }
        async function readRemoteDay(context, id, date) {
            const name = fname(id, date), prior = context.state.downloaded[name];
            const valid = typeof prior?.body === 'string' && await digest(prior.body) === prior.hash;
            let response = await context.daysClient.get(name, valid ? prior.httpEtag : null);
            if (response.status === 304) {
                if (!valid) throw new Error(T('使用时间缓存不可用，请重试'));
                response = { status: 200, content: prior.body, etag: prior.etag };
                context.rawEtags.set(context.daysClient.folderUrl + encodeURIComponent(name), prior.httpEtag);
            }
            if (response.status === 404) return { response, shard: null, index: null };
            const value = parse(response.content);
            let shard, header = null;
            if (value.version === 1) shard = Model.normalizeShard(value);
            else {
                header = dayIndex(value, id, date);
                const segments = [],localParts=new Map();let ownIdentity,ownSegments;
                if(id===store.deviceId&&!options.readOnly){const own=await local(context,'getShard',id,date);({segments:ownSegments,...ownIdentity}=Model.normalizeShard(own));for(let offset=0;offset<ownSegments.length;offset+=16)localParts.set(await digest(JSON.stringify({...ownIdentity,segments:ownSegments.slice(offset,offset+16)})),offset);}
                let bytes = 0;
                for (const key of header.parts) {
                    const body = localParts.has(key)?JSON.stringify({...ownIdentity,segments:ownSegments.slice(localParts.get(key),localParts.get(key)+16)}):await Blobs.read(context.parts(id, date), key, context.blobs);
                    bytes += new TextEncoder().encode(body).byteLength;
                    if (bytes > MAX_BYTES) throw new Error(T('云端单日使用时间过大，本机记录已保留'));
                    const part = Model.normalizeShard(parse(body));
                    if (part.deviceId !== id || part.date !== date || part.segments.length > 16) throw new Error(T('云端使用时间分块标识不匹配'));
                    segments.push(...part.segments);
                }
                shard = Model.normalizeShard({ ...header, version: 1, segments });
                if (shard.segments.length !== header.count) throw new Error(T('云端使用时间分块不完整，本机记录已保留'));
            }
            if (shard.deviceId !== id || shard.date !== date) throw new Error(T('云端使用时间日期或设备不匹配'));
            return { response, shard, index: header };
        }
        async function rememberDay(context, name, response) {
            const hash = await digest(response.content);
            context.state.downloaded[name] = { hash, etag: response.etag || '', httpEtag: context.rawEtags.get(context.daysClient.folderUrl + encodeURIComponent(name)) || '',
                ...(parse(response.content).version === 2 ? { body: response.content, accessedAt: now() } : {}) };
            const headers=Object.entries(context.state.downloaded).filter(([,v])=>typeof v.body==='string').sort((a,b)=>(a[1].accessedAt||0)-(b[1].accessedAt||0));
            let size=headers.reduce((n,[,v])=>n+v.body.length*2,0),count=headers.length;for(const[key,v]of headers){if(count<=32&&size<=2*1024*1024)break;if(key===name)continue;size-=v.body.length*2;count--;delete v.body;}
        }
        async function readDay(context, date, deviceId) {
            const state = context.state;
            if (!Model.validDate(date)) throw new Error(T('无效日期'));
            let downloaded = 0;
            for (const item of Object.values(state.manifests)) {
                const value = item.value, meta = value.days[date]; if (!meta || (deviceId && deviceId !== value.deviceId)) continue;
                const name = fname(value.deviceId, date), previous = state.downloaded[name];
                if (meta.format !== 2 && previous?.hash === meta.hash) continue;
                // The discovery manifest changes only for new days. Existing
                // days have a small conditional index, not a repeated year index.
                if(context.uploaded.has(name))continue;const got = await readRemoteDay(context, value.deviceId, date);
                if (!got.shard) continue;
                await local(context, 'importShard', got.shard);
                if (previous?.hash !== await digest(got.response.content)) downloaded++;
                await rememberDay(context, name, got.response);
            }
            await local(context, 'setSyncState', state); return downloaded;
        }
        async function ensurePartFolder(context,path){if(context.state.folders[path])return;await context.rootClient.ensureSubFolder(path);context.state.folders[path]=true;await local(context,'setSyncState',context.state);}
        async function uploadPastDay(context,meta){
            const state=context.state,name=fname(store.deviceId,meta.date);
            for(let attempt=0;attempt<4;attempt++){
                const before=await readRemoteDay(context,store.deviceId,meta.date),own=await local(context,'getShard',store.deviceId,meta.date),shard=Model.normalizeShard({...own,segments:Model.mergeSegments(before.shard?.segments||[],own.segments)}),text=JSON.stringify(shard),hash=await digest(text);
                try{if(before.response.content!==text)await conditionalPut(context,context.daysClient,name,text,before.response);const verified=before.response.content===text?before.response:await context.daysClient.get(name);if(verified.content!==text){const error=new Error(T('历史使用时间已变化，正在合并'));error.conflict=true;throw error;}
                    await local(context,'importShard',shard);await local(context,'markUploaded',name,hash);await rememberDay(context,name,verified);state.uploaded[name]=hash;delete state.pendingParts[meta.date];context.uploaded.add(name);const change={date:meta.date,format:1,hash,count:shard.segments.length,updatedAt:now(),timeZone:shard.timeZone};state.pendingManifest[meta.date]=change;await local(context,'setSyncState',state);return change;
                }catch(error){if(!error.conflict||attempt===3)throw error;}
            }
        }
        async function uploadDay(context, meta) {
            const state = context.state, name = fname(store.deviceId, meta.date);
            if(meta.date<Model.dayKey(options.now?.()??now(),meta.timeZone||store.timeZone||'UTC'))return uploadPastDay(context,meta);
            await ensurePartFolder(context,'parts');await ensurePartFolder(context,'parts/'+store.deviceId);await ensurePartFolder(context,'parts/'+store.deviceId+'/'+meta.date);
            for (let attempt = 0; attempt < 4; attempt++) {
                const before = await readRemoteDay(context, store.deviceId, meta.date), own = await local(context, 'getShard', store.deviceId, meta.date);
                if(before.response.status===200&&!context.rawEtags.get(context.daysClient.folderUrl+encodeURIComponent(name)))throw new Error(T('云端未提供 ETag，本机记录已保留'));
                const shard = Model.normalizeShard({ ...own, segments: Model.mergeSegments(own.segments, before.shard?.segments || []) });
                const { segments, ...identity } = shard;
                const next = { ...identity, version: 2, kind: 'chronicle-usage-index', count: segments.length, parts: [] };
                const receipts=state.pendingParts[meta.date] ||= {};
                const existing = new Set([...(before.index?.parts || []),...Object.keys(receipts)]);
                for (let offset = 0; offset < segments.length; offset += 16) {
                    const body = JSON.stringify({ ...identity, segments: segments.slice(offset, offset + 16) }), hash = await digest(body);
                    if (!existing.has(hash)) { await Blobs.publish(context.parts(store.deviceId, meta.date), body, context.blobs); receipts[hash]=true; if(next.parts.length%16===15)await local(context,'setSyncState',state); }
                    next.parts.push(hash);
                }
                await local(context,'setSyncState',state);
                const text = JSON.stringify(next), hash = await digest(JSON.stringify(shard));
                try {
                    if (before.response.content !== text) await conditionalPut(context, context.daysClient, name, text, before.response);
                    const verified = before.response.content === text ? before.response : await context.daysClient.get(name);
                    if (verified.content !== text) { const error = new Error(T('使用时间索引已变化，正在重新合并')); error.conflict = true; throw error; }
                    await local(context, 'importShard', shard); await local(context, 'markUploaded', name, hash);
                    await rememberDay(context, name, verified);context.uploaded.add(name); state.uploaded[name] = hash; delete state.pendingParts[meta.date];
                    const change = { date: meta.date, format: 2, hash: await digest(text), count: shard.segments.length, updatedAt: now(), timeZone: shard.timeZone };
                    if (state.manifests['manifest-' + store.deviceId + '.json']?.value.days[meta.date]?.format !== 2) state.pendingManifest[meta.date] = change;
                    await local(context, 'setSyncState', state); return change;
                } catch (error) { if (!error.conflict || attempt === 3) throw error; }
            }
        }
        async function publishManifest(context, changes) {
            const state = context.state, name = 'manifest-' + store.deviceId + '.json';
            for (let attempt = 0; attempt < 4; attempt++) {
                const response = await context.rootClient.get(name), value = response.status === 200 ? manifest(parse(response.content), store.deviceId) : { version: 2, deviceId: store.deviceId, deviceName: store.deviceName, days: {} };
                value.deviceName = store.deviceName; value.timeZone = store.timeZone || 'UTC';
                if (['android','darwin','win32'].includes(store.platform)) value.platform = store.platform;
                for (const change of changes) {
                    if (change.format === 2) value.version = 2;
                    if (value.days[change.date]?.format === 2 && change.format === 2) continue;
                    const { date, ...meta } = change; value.days[date] = meta;
                }
                const text = JSON.stringify(value);
                try {
                    const result = response.content === text ? response : await conditionalPut(context, context.rootClient, name, text, response);
                    const verified=response.content===text?response:await context.rootClient.get(name);if(verified.content!==text){const error=new Error(T('使用时间目录已变化，正在重新合并'));error.conflict=true;throw error;}
                    state.manifests[name] = { value, etag: result.etag || '', httpEtag: context.rawEtags.get(context.rootClient.folderUrl + encodeURIComponent(name)) || '' };
                    for (const change of changes) if (state.pendingManifest[change.date]?.hash === change.hash) delete state.pendingManifest[change.date];
                    await local(context, 'setSyncState', state); return;
                } catch (error) { if (!error.conflict || attempt === 3) throw error; }
            }
        }
        async function cycle(context, request = {}) {
            if (!await prepare(context)) return lastStatus;
            const state = context.state; check(context);
            notify({ status: 'syncing' });
            // A single depth-1 listing checks only small manifests. Day data is fetched on demand.
            await refreshManifests(context); let uploaded = 0;
            const days = await local(context, 'listDays'), own = days.filter(day => day.deviceId === store.deviceId);
            const dirty = options.readOnly ? [] : own.filter(day => day.hash !== state.uploaded[fname(day.deviceId, day.date)] || !state.manifests['manifest-'+store.deviceId+'.json']?.value.days[day.date]).sort((a, b) => b.date.localeCompare(a.date));
            const changes = [];
            if (dirty.length) { await ensureFolder(context); for (const day of dirty.slice(0, 3)) { await uploadDay(context, day); uploaded++; } }
            // Only repair our durable pending publications; a different remote hash may contain newer observations.
            if (!options.readOnly) {
                for (const change of Object.values(state.pendingManifest)) if (!changes.some(item => item.date === change.date)) changes.push(change);
                if (changes.length) { await ensureFolder(context); await publishManifest(context, changes); }
            }
            const downloaded = await readDay(context, request.date || Model.dayKey(now(), store.timeZone || 'UTC'), request.deviceId || (options.readOnly?undefined:store.deviceId));
            check(context); failures = 0; notify({ status: 'ok', uploaded, downloaded, pending: Math.max(0, dirty.length - uploaded), lastSyncedAt: now() }); return lastStatus;
        }
        function operation(context, action, errorsAsStatus = true, kind = 'sync') {
            const promise = action().catch(async error => {
                if (error.canceled || context.generation !== generation) return { status: 'canceled' };
                if(context.state)await local(context,'setSyncState',context.state);
                if (!errorsAsStatus) return { status: error.deferred?'deferred':'error', message: error.message,retryAt:error.retryAt||0,reason:error.reason||'' };
                if(!error.deferred)failures++; notify({ status: error.deferred?'deferred':'error', message: error.message, pending: true,retryAt:error.retryAt||0,reason:error.reason||'',httpStatus:error.httpStatus||0 }); return lastStatus;
            }).finally(() => { if (running === promise) { running = null; runningKind = null; } });
            running = promise; runningKind = kind; return promise;
        }
        async function syncNow(request) {
            if(lastStatus.retryAt>now())return lastStatus;
            const requestedGeneration = generation;
            if (running) {
                const pendingKind = runningKind;
                await running; if (requestedGeneration !== generation) return { status: 'canceled' };
                // An on-demand read cannot satisfy a scheduled upload. Coalesce
                // with another full sync only; otherwise run the awaited cycle.
                if (request?.date || pendingKind !== 'sync') return syncNow(request); return lastStatus;
            }
            const context = { generation, conditions: new Map(), rawEtags: new Map() };
            return operation(context, () => cycle(context, request));
        }
        function schedule(delay) {
            delay=lastStatus.retryAt>now()?lastStatus.retryAt-now():delay;
            clearTimeout(timer); if (stopped) return; const scheduledGeneration = generation;
            timer = setTimeout(async () => {
                if (scheduledGeneration !== generation || stopped) return;
                await syncNow();
                if (scheduledGeneration === generation) schedule(lastStatus.status === 'ok' && lastStatus.pending > 0 ? 30000 : Math.min(3600000, (options.intervalMs || INTERVAL_MS) * 2 ** Math.min(failures, 4)));
            }, delay); timer.unref?.();
        }
        function stop() {
            stopped = true; clearTimeout(timer); generation++; running = null; runningKind = null; clientKey = ''; ready = false;
            // Network requests already sent may settle later, but their generation
            // cannot start another request or access the store. Only already-started
            // local I/O gets a brief grace period; shutdown never waits for a network timeout.
            const pending = [...localOperations];
            if (!pending.length) return Promise.resolve({ status: 'stopped' });
            return new Promise(resolve => {
                const finish = () => { clearTimeout(timeout); resolve({ status: 'stopped' }); };
                const timeout = setTimeout(finish, 250);
                Promise.allSettled(pending).then(finish);
            });
        }
        return {
            start() { stopped = false; schedule(options.initialDelayMs ?? 10000); },
            stop,
            syncNow,
            async ensureDay(request) {
                const requestedGeneration = generation;
                while (running) { await running; if (requestedGeneration !== generation) return { status: 'canceled' }; }
                const context = { generation, conditions: new Map(), rawEtags: new Map() };
                return operation(context, async () => {
                    if (!await prepare(context)) return lastStatus;
                    const state = context.state;
                    if (!state.lastManifestCheck || now() - state.lastManifestCheck >= (options.intervalMs || INTERVAL_MS) || now() < state.lastManifestCheck) await refreshManifests(context);
                    const downloaded = await readDay(context, request.date, request.deviceId); return { status: 'ok', downloaded };
                }, false, 'read');
            },
            remoteDays() { return Object.values(state.manifests).flatMap(({ value }) => Object.entries(value.days).map(([date, item]) => ({ ...item, date, deviceId: value.deviceId, deviceName: value.deviceName, timeZone: item.timeZone || value.timeZone || 'UTC', platform: Model.platformFor(value) }))); },
            getStatus() { return { ...lastStatus }; }
        };
    }
    return { create, INTERVAL_MS, normalizeManifest: manifest };
});
