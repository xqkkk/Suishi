const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../shared/memo-model');
const Sync = require('../shared/memo-sync');
const clone = value => JSON.parse(JSON.stringify(value));
const save = (doc, patch, deviceId = 'mac', now = 1000) => Model.save(doc, patch, { deviceId, now });

test('plain/markdown, tags and timestamps survive serialization exactly', () => {
    const body = '  # 标题\n\n\t🤦‍♂️ & <script>plain text</script>\n';
    const doc = save(Model.createDocument(), { id: 'a', title: '备忘', body, format: 'markdown', tags: ['阅读', '工作'], category: '想法' });
    const item = Model.get(Model.parse(Model.serialize(doc)), 'a');
    assert.equal(item.body, body); assert.equal(item.createdAt, 1000); assert.equal(item.updatedAt, 1000);
    assert.deepEqual(item.tags, ['阅读', '工作']); assert.equal(item.format, 'markdown');
});

test('concurrent edits with skewed clocks retain both complete bodies', () => {
    const base = save(Model.createDocument(), { id: 'a', body: 'base' }); const revision = Model.get(base, 'a').revision;
    const left = save(base, { id: 'a', baseRevision: revision, body: 'Mac 独立修改' }, 'mac', 999999999);
    const right = save(base, { id: 'a', baseRevision: revision, body: '手机独立修改' }, 'phone', 1);
    const merged = Model.mergeDocuments(left, right), item = Model.get(merged, 'a');
    assert.equal(item.conflicts.length, 1);
    assert.deepEqual(new Set([item.body, ...item.conflicts.map(v => v.body)]), new Set(['Mac 独立修改', '手机独立修改']));
    assert.equal(Model.serialize(merged), Model.serialize(Model.mergeDocuments(right, left)));
    assert.equal(Model.serialize(merged), Model.serialize(Model.mergeDocuments(merged, merged)));
    const resolved = Model.restoreRevision(merged, 'a', item.conflicts[0].revision, { deviceId: 'phone', now: 3 });
    assert.equal(Model.get(resolved, 'a').conflicts.length, 0);
    assert.equal(Model.get(resolved, 'a').body, item.conflicts[0].body);
    assert.ok(Model.history(resolved, 'a').some(v => v.body === item.body));
});

test('deletion resists old devices and concurrent edits; restore is explicit and lossless', () => {
    const base = save(Model.createDocument(), { id: 'a', body: 'base', tags: ['旧标签'] });
    const removed = Model.trash(base, 'a', { deviceId: 'mac', now: 2000 });
    const concurrent = save(base, { id: 'a', body: '手机尚未收到删除时的修改' }, 'phone', 900000);
    const merged = Model.mergeDocuments(removed, concurrent);
    assert.equal(Model.list(merged).length, 0); assert.equal(Model.list(merged, { deleted: true }).length, 1);
    const restored = Model.restoreRevision(merged, 'a', Model.get(concurrent, 'a').revision, { deviceId: 'mac', now: 2100 });
    assert.equal(Model.get(restored, 'a').body, '手机尚未收到删除时的修改');
    assert.equal(Model.get(Model.mergeDocuments(restored, removed), 'a').deletedAt, null);
    const cleaned = save(restored, { id: 'a', tags: [] }, 'mac', 2200);
    assert.deepEqual(Model.get(Model.mergeDocuments(cleaned, base), 'a').tags, []);
});

test('bounded sequential autosaves retain protected conflicting text', () => {
    let doc = save(Model.createDocument(), { id: 'a', body: 'origin' });
    const left = save(doc, { id: 'a', body: 'keep A' }, 'mac'), right = save(doc, { id: 'a', body: 'keep B' }, 'phone');
    doc = Model.mergeDocuments(left, right);
    for (let i = 0; i < 100; i++) doc = save(doc, { id: 'a', body: 'edit ' + i }, 'mac', i);
    assert.ok(doc.notes.a.revisions.length <= Model.HISTORY_LIMIT + 2);
    assert.ok(Model.history(doc, 'a').some(v => v.body === 'keep A'));
    assert.ok(Model.history(doc, 'a').some(v => v.body === 'keep B'));
    doc = Model.mergeDocuments(left, right);
    for (let i = 0; i < 100; i++) doc = save(doc, { id: 'a', baseRevision: Model.get(doc, 'a').revision, body: 'unresolved ' + i }, 'writer', i);
    assert.equal(Model.get(doc, 'a').conflicts.length, 1);
    assert.ok(doc.notes.a.revisions.length <= Model.HISTORY_LIMIT + 2);
    assert.ok(Model.history(doc, 'a').some(v => v.body === 'keep A'));
    assert.ok(Model.history(doc, 'a').some(v => v.body === 'keep B'));
});

test('stale editor base cannot erase unseen latest version; malformed data fails closed', () => {
    let doc = save(Model.createDocument(), { id: 'a', body: 'original' }), initial = Model.get(doc, 'a').revision;
    for (let i = 0; i < 35; i++) doc = save(doc, { id: 'a', body: 'remote-' + i }, 'phone', i);
    const result = save(doc, { id: 'a', baseRevision: initial, body: 'stale editor draft' }, 'mac', 5);
    assert.equal(Model.get(result, 'a').conflicts.length, 1);
    assert.ok(Model.get(result, 'a').conflicts.some(v => v.body === 'remote-34'));
    assert.throws(() => Model.normalizeDocument({ version: 3, kind: 'chronicle-memos', notes: {} }));
    const bad = clone(doc); bad.notes.a.revisions.push({ ...bad.notes.a.revisions[0], body: 'tampered' });
    assert.throws(() => Model.normalizeDocument(bad), /版本编号冲突/);
    assert.throws(() => Model.parse('{"version":1,"kind":"chronicle-memos","notes":{"__proto__":{}}}'));
});

test('stale second editor on same device preserves unseen text beyond ordinary history', () => {
    const base = save(Model.createDocument(), { id: 'a', body: 'base' });
    let doc = save(base, { id: 'a', body: 'first editor important text' });
    doc = save(doc, { id: 'a', baseRevision: Model.get(base, 'a').revision, body: 'second editor text' });
    for (let i = 0; i < 60; i++) doc = save(doc, { id: 'a', body: 'future ' + i });
    assert.ok(Model.history(doc, 'a').some(value => value.body === 'first editor important text'));
    assert.ok(Model.history(doc, 'a').some(value => value.body === 'second editor text'));
});

function memoryStore(deviceId) {
    let doc = Model.createDocument(), syncState = {};
    return { deviceId, failMerge: false,
        async read() { return clone(doc); },
        async merge(incoming) { if (this.failMerge) throw new Error('disk full'); doc = Model.mergeDocuments(doc, incoming); return clone(doc); },
        async getSyncState() { return clone(syncState); }, async setSyncState(value) { syncState = clone(value); },
        edit(patch, now = 1) { doc = save(doc, patch, deviceId, now); }, state: () => clone(syncState), current: () => clone(doc) };
}
function cloud() {
    const files = new Map(), requests = []; let serial = 0, conflictHook = null;
    const tag = () => 'tag' + (++serial);
    const put = (url, body) => files.set(url, { body, etag: tag() });
    return { files, requests, put, setConflictHook(fn) { conflictHook = fn; },
        async transport(request) {
            requests.push(clone(request)); const { url, method, headers } = request;
            if (method === 'MKCOL') return { status: 201 };
            if (method === 'PROPFIND') return { status: 207, body: '<d:multistatus>' + [...files.entries()].filter(([key]) => key.startsWith(url)).map(([key, item]) => '<d:response><d:href>' + key + '</d:href><d:getetag>' + item.etag + '</d:getetag><d:getcontentlength>' + item.body.length + '</d:getcontentlength></d:response>').join('') + '</d:multistatus>' };
            const file = files.get(url);
            if (method === 'GET') {
                if (!file) return { status: 404 };
                if (headers['If-None-Match'] === file.etag) return { status: 304 };
                return { status: 200, body: file.body, headers: { etag: file.etag } };
            }
            if (method === 'PUT') {
                if (conflictHook && /device-[^/]+\.json$/.test(url)) { const hook = conflictHook; conflictHook = null; hook(url); return { status: 412 }; }
                if ((headers['If-None-Match'] === '*' && file) || (file && headers['If-Match'] !== file.etag)) return { status: 412 };
                put(url, request.body); return { status: 201, headers: { etag: files.get(url).etag } };
            }
            throw new Error('Unexpected HTTP ' + method);
        } };
}
function engine(store, server) { return Sync.create({ store, getConfig: async () => ({ enabled: true, username: 'fixture', password: 'fixture', baseUrl: 'https://test.invalid/dav', folder: 'Tests' }), transport: server.transport }); }
function remoteDoc(server,id){const base='https://test.invalid/dav/Tests/memos-v1/',index=JSON.parse(server.files.get(base+'device-'+id+'.json').body);if(index.version===1)return index.document;const read=hash=>JSON.parse(server.files.get(base+'parts/'+hash.slice(0,2)+'/'+hash+'.json').body);const doc=Model.createDocument();for(const[id,hash]of Object.entries(index.notes)){const note=read(hash);doc.notes[id]={revisions:note.revisions.map(ref=>read(ref).revision),protected:note.protected};}return Model.normalizeDocument(doc);}
const wire = (doc, id) => JSON.stringify({ version: 1, kind: 'chronicle-memo-replica', deviceId: id, document: doc });

test('two devices sync in isolated namespace; unchanged poll does no GET or PUT', async () => {
    const server = cloud(), mac = memoryStore('mac'), phone = memoryStore('phone'), a = engine(mac, server), b = engine(phone, server);
    mac.edit({ id: 'a', body: 'on Mac' }); assert.equal((await a.syncNow()).status, 'ok');
    assert.equal((await b.syncNow()).status, 'ok'); assert.equal(Model.get(phone.current(), 'a').body, 'on Mac');
    phone.edit({ id: 'a', body: 'edited on phone' }, 2); await b.syncNow(); await a.syncNow();
    assert.equal(Model.get(mac.current(), 'a').body, 'edited on phone');
    const before = server.requests.length; await a.syncNow();
    assert.deepEqual(server.requests.slice(before).map(v => v.method), ['PROPFIND']);
    assert.ok(server.requests.every(v => !['GET', 'PUT'].includes(v.method) || v.url.includes('/memos-v1/')));
    assert.equal(a.getStatus().pending, false); mac.edit({ id: 'a', body: 'saved after successful sync' }, 3); a.markDirty();
    assert.equal(a.getStatus().pending, true); await a.syncNow(); assert.equal(a.getStatus().pending, false);
});

test('concurrent offline text survives roundtrip and same-device 412 merge retry', async () => {
    const server = cloud(), mac = memoryStore('mac'), phone = memoryStore('phone'), a = engine(mac, server), b = engine(phone, server);
    mac.edit({ id: 'a', body: 'base' }); await a.syncNow(); await b.syncNow();
    mac.edit({ id: 'a', body: 'offline Mac' }, 4000); phone.edit({ id: 'a', body: 'offline phone' }, 2);
    await a.syncNow(); await b.syncNow(); await a.syncNow();
    assert.equal(Model.get(mac.current(), 'a').conflicts.length, 1);
    const remote = save(mac.current(), { id: 'another', body: 'same ID restored computer' }, 'clone', 5);
    mac.edit({ id: 'a', body: 'new local text' }, 6000);
    server.setConflictHook(url => server.put(url, wire(remote, 'mac')));
    assert.equal((await a.syncNow()).status, 'ok');
    assert.ok(Model.get(mac.current(), 'another')); assert.equal(Model.get(mac.current(), 'a').body, 'new local text');
});

test('disk failure does not acknowledge remote ETag; retry recovers data', async () => {
    const server = cloud(), mac = memoryStore('mac'), phone = memoryStore('phone'), a = engine(mac, server), b = engine(phone, server);
    mac.edit({ id: 'a', body: 'remote text' }); await a.syncNow(); phone.failMerge = true;
    assert.equal((await b.syncNow()).status, 'error'); assert.equal(phone.state().files?.['device-mac.json'], undefined);
    phone.failMerge = false; assert.equal((await b.syncNow()).status, 'ok'); assert.equal(Model.get(phone.current(), 'a').body, 'remote text');
});

test('editing during upload keeps the newer local draft dirty and uploads it next', async () => {
    const server = cloud(), mac = memoryStore('mac'), first = engine(mac, server);
    mac.edit({ id: 'a', body: 'base' }); await first.syncNow(); mac.edit({ id: 'a', body: 'upload snapshot' });
    let release, ready; const begun = new Promise(resolve => { ready = resolve; }), raw = server.transport;
    server.transport = async req => {
        if (req.method === 'PUT' && /device-[^/]+\.json$/.test(req.url)) { ready(); await new Promise(resolve => { release = resolve; }); }
        return raw(req);
    };
    const active = engine(mac, server), work = active.syncNow(); await begun;
    mac.edit({ id: 'a', body: 'newer local writing' }); active.markDirty(); release();
    const result = await work; assert.equal(result.status, 'ok'); assert.equal(result.pending, true);
    assert.equal(Model.get(mac.current(), 'a').body, 'newer local writing');
    const url = 'https://test.invalid/dav/Tests/memos-v1/device-mac.json';
    assert.equal(Model.get(remoteDoc(server, 'mac'), 'a').body, 'upload snapshot');
    server.transport = raw; const next = engine(mac, server); await next.syncNow();
    assert.equal(Model.get(remoteDoc(server, 'mac'), 'a').body, 'newer local writing');
});

test('malformed cloud replica is not acknowledged and leaves local notes untouched', async () => {
    const server = cloud(), mac = memoryStore('mac'); mac.edit({ id: 'a', body: 'keep local' });
    const before = Model.serialize(mac.current()), url = 'https://test.invalid/dav/Tests/memos-v1/device-phone.json';
    server.put(url, wire({ version: 9, kind: 'chronicle-memos', notes: {} }, 'phone'));
    assert.equal((await engine(mac, server).syncNow()).status, 'error');
    assert.equal(Model.serialize(mac.current()), before); assert.equal(mac.state().files?.['device-phone.json'], undefined);
});

test('no ETag prevents overwrites, invalid remote cannot mutate local, stop cancels in-flight reads', async () => {
    const server = cloud(), mac = memoryStore('mac'); mac.edit({ id: 'a', body: 'local' });
    const a = engine(mac, server); await a.syncNow(); mac.edit({ id: 'a', body: 'new local' });
    const transport = server.transport;
    server.transport = async req => { const res = await transport(req); if (req.method === 'GET') delete res.headers; return res; };
    const b = engine(mac, server); assert.equal((await b.syncNow()).status, 'error'); assert.equal(Model.get(mac.current(), 'a').body, 'new local');
    let finish, requested; const begun = new Promise(resolve => { requested = resolve; });
    const c = Sync.create({ store: memoryStore('other'), getConfig: async () => ({ enabled: true, username: 'x', password: 'y' }),
        transport: req => { requested(); return new Promise(resolve => { finish = resolve; }); } });
    const work = c.syncNow(); await begun; await c.stop(); finish({ status: 207, body: '<d:multistatus/>' });
    assert.equal((await work).status, 'canceled');
});

test('editing one memo uploads one note block; cold restore, trash and restore preserve all notes',async()=>{
    const server=cloud(),mac=memoryStore('mac'),first=engine(mac,server);
    for(let i=0;i<40;i++)mac.edit({id:'note'+i,body:'Synthetic memo '+i+' text'.repeat(1000)},100+i);
    await first.syncNow();const full=Buffer.byteLength(wire(mac.current(),'mac')),mark=server.requests.length;
    mac.edit({id:'note20',body:'Changed one memo'},200);assert.equal((await first.syncNow()).status,'ok');
    const requests=server.requests.slice(mark),puts=requests.filter(r=>r.method==='PUT');
    assert.equal(puts.filter(r=>r.url.includes('/parts/')).length,2);const bytes=puts.reduce((n,r)=>n+Buffer.byteLength(r.body),0);
    assert(bytes<full*.08,`${bytes} versus ${full}`);console.log('TRAFFIC_MEMO',JSON.stringify({wholeCollectionBytes:full,changedUploadBytes:bytes}));
    const reader=memoryStore('reader');assert.equal((await engine(reader,server).syncNow()).status,'ok');assert.equal(Model.serialize(reader.current()),Model.serialize(mac.current()));
    const tombstone=Model.trash(reader.current(),'note20',{deviceId:'reader',now:300});await reader.merge(tombstone);await engine(reader,server).syncNow();await first.syncNow();assert.equal(Model.get(mac.current(),'note20').deletedAt,300);
    await mac.merge(Model.restore(mac.current(),'note20',{deviceId:'mac',now:400}));await first.syncNow();await engine(reader,server).syncNow();assert.equal(Model.get(reader.current(),'note20').deletedAt,null);
});
test('lost reply after memo part or index commit is recoverable; malformed parts are not acknowledged',async()=>{
    for(const phase of ['/parts/','/device-']){
        const server=cloud(),mac=memoryStore('mac');mac.edit({id:'a',body:'Synthetic preserved text'});let once=true;const transport=server.transport;
        server.transport=async req=>{const res=await transport(req);if(once&&req.method==='PUT'&&req.url.includes(phase)){once=false;throw Error('synthetic lost reply');}return res;};
        assert.equal((await engine(mac,server).syncNow()).status,'error');assert.equal((await engine(mac,server).syncNow()).status,'ok');assert.equal(Model.get(remoteDoc(server,'mac'),'a').body,'Synthetic preserved text');
        const part=[...server.files.keys()].find(name=>name.includes('/parts/'));server.put(part,'{}');const reader=memoryStore('reader');assert.equal((await engine(reader,server).syncNow()).status,'error');assert.equal(Object.keys(reader.current().notes).length,0);assert.equal(reader.state().files?.['device-mac.json'],undefined);
    }
});

test('purge removes only trashed memos and wins over replicas that still hold the old versions', () => {
    let doc = save(Model.createDocument(), { id: 'gone', title: '合成待删', body: '合成正文' });
    doc = save(doc, { id: 'keep', title: '保留', body: '保留正文' });
    assert.throws(() => Model.purge(doc, 'gone', { now: 2000 }), /只能彻底删除回收站/);
    const before = clone(doc);
    doc = Model.trash(doc, 'gone', { deviceId: 'mac', now: 1500 });
    doc = Model.purge(doc, 'gone', { now: 2000 });
    assert.equal(Model.get(doc, 'gone'), null); assert.equal(doc.purged.gone.at, 2000);
    assert.equal(Model.list(doc, { includeDeleted: true }).length, 1);
    assert.ok(!Model.serialize(doc).includes('合成正文'), '正文和历史版本都不再保留');
    // 另一台设备还带着旧版本（含回收站之前的历史）：合并后依旧是删除状态，顺序无关。
    assert.equal(Model.get(Model.mergeDocuments(doc, before), 'gone'), null);
    assert.equal(Model.get(Model.mergeDocuments(before, doc), 'gone'), null);
    assert.equal(Model.get(Model.mergeDocuments(before, doc), 'keep').body, '保留正文');
});

test('a version written elsewhere after the purge survives; old documents without purged still load', () => {
    const base = Model.trash(save(Model.createDocument(), { id: 'x', body: '原文' }), 'x', { deviceId: 'mac', now: 1100 });
    const purged = Model.purge(base, 'x', { now: 1200 });
    // 手机在收到删除前恢复并改写了这条备忘录：它的新版本不在删除时的版本时钟里，必须保留。
    const phone = Model.save(Model.restore(base, 'x', { deviceId: 'phone', now: 1150 }), { id: 'x', body: '手机上的新内容' }, { deviceId: 'phone', now: 1160 });
    const merged = Model.mergeDocuments(purged, phone);
    assert.equal(Model.get(merged, 'x').body, '手机上的新内容');
    assert.ok(merged.notes.x.revisions.every(rev => rev.clock.phone), '删除前的旧版本被去掉');
    const legacy = JSON.parse(Model.serialize(save(Model.createDocument(), { id: 'old', body: '旧格式' })));
    delete legacy.purged;
    assert.equal(Model.get(Model.normalizeDocument(legacy), 'old').body, '旧格式');
    assert.throws(() => Model.normalizeDocument({ ...legacy, purged: { old: { at: -1, clock: {} } } }), /无效/);
});

test('trashed memos can be edited in place and stay in the trash; a concurrent remote trash still refuses the stale editor', () => {
    let doc = save(Model.createDocument(), { id: 'n', title: '标题', body: '第一版' });
    const opened = Model.get(doc, 'n');
    doc = Model.trash(doc, 'n', { deviceId: 'mac', now: 1100 });
    const trashed = Model.get(doc, 'n');
    doc = Model.save(doc, { id: 'n', body: '在回收站里改的', baseRevision: trashed.revision }, { deviceId: 'mac', now: 1200 });
    assert.equal(Model.get(doc, 'n').body, '在回收站里改的'); assert.equal(Model.get(doc, 'n').deletedAt, 1100);
    assert.equal(Model.list(doc).length, 0); assert.equal(Model.list(doc, { deleted: true })[0].body, '在回收站里改的');
    assert.throws(() => Model.save(doc, { id: 'n', body: '旧编辑器', baseRevision: opened.revision }, { deviceId: 'mac', now: 1300 }), /已在回收站/);
    doc = Model.restore(doc, 'n', { deviceId: 'mac', now: 1400 });
    assert.equal(Model.get(doc, 'n').deletedAt, null); assert.equal(Model.get(doc, 'n').body, '在回收站里改的');
});

test('purge propagates through the cloud index, including when the last memo is purged', async () => {
    const server = cloud(), mac = memoryStore('mac'), phone = memoryStore('phone'), a = engine(mac, server), b = engine(phone, server);
    mac.edit({ id: 'only', body: '唯一一条合成备忘录' }); await a.syncNow(); await b.syncNow();
    assert.equal(Model.get(phone.current(), 'only').body, '唯一一条合成备忘录');
    await mac.merge(Model.purge(Model.trash(mac.current(), 'only', { deviceId: 'mac', now: 2000 }), 'only', { now: 2100 }));
    assert.equal(Object.keys(mac.current().notes).length, 0);
    assert.equal((await a.syncNow()).status, 'ok');
    const index = JSON.parse(server.files.get('https://test.invalid/dav/Tests/memos-v1/device-mac.json').body);
    assert.deepEqual(Object.keys(index.notes), []); assert.equal(index.purged.only.at, 2100);
    assert.equal((await b.syncNow()).status, 'ok');
    assert.equal(Model.get(phone.current(), 'only'), null, '手机上也被删除');
    // 手机自己的旧索引仍引用这条备忘录：再同步一轮 Mac 也不会把它找回来。
    await a.syncNow(); assert.equal(Model.get(mac.current(), 'only'), null);
    const before = server.requests.length; await a.syncNow(); await b.syncNow();
    assert.ok(server.requests.slice(before).every(r => r.method !== 'PUT'), '删除传播后不再反复上传');
});
