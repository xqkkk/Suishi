'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const Model = require('../shared/usage-model'), Store = require('../shared/desktop-usage-store'), Sync = require('../shared/usage-sync');
const at = text => Date.parse(text), date = '2026-10-04';
async function fixture(t, options = {}) { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chronicle-usage-')); const store = Store.create({ dataDir: dir, deviceId: 'mac-test', deviceName: 'Test Mac', timeZone: 'UTC', flushIntervalMs: 10000000, ...options }); await store.init(); t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); }); return { store, dir }; }
function interval(id, start, end, more = {}) { return { id, deviceId: 'mac-test', start: at(start), end: at(end), state: 'active', appName: 'Editor', bundleId: 'test.editor', timeZone: 'UTC', ...more }; }
function cloud(options = {}) {
    const files = new Map(), dirs = new Set(['/dav/CalendarSync/']), requests = []; let offline = false, beforePut = null;
    const etag = value => crypto.createHash('sha256').update(value).digest('hex');
    const wireEtag = value => options.bareEtags ? value : (options.weakEtags ? 'W/' : '') + '"' + value + '"';
    const put = (name, body) => files.set('/dav/CalendarSync/usage-v1/' + name, { body, etag: etag(body) });
    const transport = async request => {
        const url = new URL(request.url), name = decodeURIComponent(url.pathname); const trace={method:request.method,name,uploadBytes:Buffer.byteLength(request.body||''),downloadBytes:0}; requests.push(trace); if (offline) throw new Error('offline');
        if (request.method === 'MKCOL') { const exists = dirs.has(name); dirs.add(name); return { status: exists ? 405 : 201 }; }
        if (request.method === 'PROPFIND') {
            if (!dirs.has(name)) return { status: 404 };
            const entries = [...files].filter(([key]) => key.startsWith(name) && !key.slice(name.length).includes('/'));
            return { status: 207, body: '<d:multistatus xmlns:d="DAV:">' + entries.map(([key, value]) => '<d:response><d:href>' + key + '</d:href><d:propstat><d:prop><d:getetag>"' + value.etag + '"</d:getetag><d:getcontentlength>' + value.body.length + '</d:getcontentlength></d:prop></d:propstat></d:response>').join('') + '</d:multistatus>' };
        }
        if (request.method === 'GET') { const value = files.get(name); if (!value) return { status: 404 }; const known = String(request.headers['If-None-Match'] || ''); if (options.strictEtags ? known === wireEtag(value.etag) : known.replace(/"/g, '') === value.etag) return { status: 304 }; trace.downloadBytes=Buffer.byteLength(value.body); return { status: 200, body: value.body, headers: { etag: wireEtag(value.etag) } }; }
        if (request.method === 'PUT') {
            if (beforePut) await beforePut(request, name);
            const old = files.get(name), match = request.headers['If-Match'], missing = request.headers['If-None-Match'];
            if ((missing === '*' && old) || (match && (!old || (options.strictEtags ? match !== wireEtag(old.etag) : match.replace(/"/g, '') !== old.etag)))) return { status: 412 };
            files.set(name, { body: request.body, etag: etag(request.body) }); return { status: 201, headers: { etag: wireEtag(etag(request.body)) } };
        }
        throw new Error('Unexpected method: ' + request.method);
    };
    return { files, dirs, requests, transport, put, setOffline(value) { offline = value; }, setBeforePut(value) { beforePut = value; } };
}
function remoteDay(web,id,day){const base='/dav/CalendarSync/usage-v1/',value=JSON.parse(web.files.get(base+'days/day-'+id+'-'+day+'.json').body);if(value.version===1)return value;return Model.normalizeShard({...value,version:1,segments:value.parts.flatMap(hash=>JSON.parse(web.files.get(base+'parts/'+id+'/'+day+'/'+hash+'.json').body).segments)});}
const config = () => ({ enabled: true, baseUrl: 'https://example.invalid/dav', folder: 'CalendarSync', username: 'fixture', password: 'fixture' });
function engine(store, web, options = {}) { const clock={at:at(date+'T16:00:00Z')},sync=Sync.create({store,getConfig:config,transport:web.transport,now:()=>clock.at,...options});sync.drain=async args=>{for(let batch=0;batch<30;batch++){const value=await sync.syncNow(args);if(value.status!=='deferred'||value.reason!=='batch-limit')return value;clock.at=value.retryAt+1;}throw Error('synthetic batches did not finish');};return sync; }
test('state priority and optional title capture', () => {
    const sample = { app: { name: 'App' }, idleSeconds: 200, displayState: 'off', locked: true, systemState: 'sleeping' };
    assert.equal(Model.snapshotState(sample), 'sleep'); sample.systemState = 'awake'; assert.equal(Model.snapshotState(sample), 'locked'); sample.locked = false; assert.equal(Model.snapshotState(sample), 'display-off'); sample.displayState = 'on'; assert.equal(Model.snapshotState(sample), 'idle'); sample.idleSeconds = 0; assert.equal(Model.snapshotState(sample), 'active');
});
// 2.46.1：采集程序的熄屏读数可能停在启动那一刻（熄屏时启动、之后亮屏没察觉）。一分钟内有键鼠操作就一定亮着屏。
test('stale display-off with fresh input counts as use; a really sleeping display still does not', () => {
    const base = { app: { name: '合成应用', bundleId: 'test.synthetic' }, displayState: 'off', locked: false, systemState: 'awake' };
    assert.equal(Model.snapshotState({ ...base, idleSeconds: 1 }), 'active', '刚刚还在操作：屏幕一定亮着');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: 59 }), 'active');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: 60 }), 'display-off', '系统至少一分钟没操作才会自动熄屏');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: 900 }), 'display-off');
    assert.equal(Model.snapshotState({ ...base }), 'display-off', '没有空闲读数时照旧');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: null }), 'display-off');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: -1 }), 'display-off', '无效读数不当作有操作');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: 1, locked: true }), 'locked', '锁屏仍优先');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: 1, systemState: 'sleeping' }), 'sleep');
    assert.equal(Model.snapshotState({ ...base, idleSeconds: 1, app: undefined }), 'unknown', '没有前台应用时不编造使用');
});
// 原生采集程序每次采样都重新查询显示器电源状态，而不是只在启动时查一次。
test('macOS capture helper re-reads the display power state on every sample', () => {
    const source = require('node:fs').readFileSync(path.join(__dirname, '../native/usage-capture.mm'), 'utf8');
    const start = source.indexOf('- (void)sample:(NSString *)reason {'), sample = source.slice(start, source.indexOf('- (void)command:', start));
    assert.match(sample, /CurrentDisplayState\(\)/, '采样时重新查询');
    assert.ok(sample.indexOf('CurrentDisplayState()') < sample.indexOf('@"displayState"'), '先查询再写进采样');
    assert.doesNotMatch(source, /InitialDisplayState/);
});
test('Android platform metadata round trips without rewriting legacy Mac intervals', () => {
    const original=interval('legacy',date+'T10:00:00Z',date+'T10:02:00Z');
    assert.equal(Model.normalizeSegment(original).platform,undefined);
    const android={...original,id:'android-event',deviceId:'android-test',platform:'android',locked:false,displayState:'on'};
    const shard=Model.normalizeShard({version:1,deviceId:'android-test',deviceName:'Test Fold',platform:'android',date,timeZone:'UTC',segments:[android]});
    assert.equal(shard.platform,'android');assert.equal(shard.segments[0].platform,'android');
    const enriched=Model.mergeSegments([{...android,platform:undefined}],[{...android,end:android.end+1000}]);
    assert.equal(enriched.length,1);assert.equal(enriched[0].platform,'android');assert.equal(enriched[0].end,android.end+1000);
    assert.equal(Model.platformFor({deviceId:'mac-old'}),'darwin');assert.equal(Model.platformFor({deviceId:'android-test'}),'android');
});
test('Mac reads Android JSON byte order once, retains platform and never uploads the phone shard', async t => {
    const web=cloud();web.dirs.add('/dav/CalendarSync/usage-v1/');web.dirs.add('/dav/CalendarSync/usage-v1/days/');
    const segment={...interval('phone-1',date+'T08:00:00Z',date+'T08:10:00Z'),deviceId:'android-test',appName:'Phone Reader',platform:'android',displayState:'on',locked:false};
    const androidBody=JSON.stringify({platform:'android',segments:[segment],timeZone:'UTC',date,deviceName:'Test Fold',deviceId:'android-test',version:1},null,2);
    web.put('days/day-android-test-'+date+'.json',androidBody);
    web.put('manifest-android-test.json',JSON.stringify({version:1,deviceId:'android-test',deviceName:'Test Fold',platform:'android',timeZone:'UTC',days:{[date]:{hash:crypto.createHash('sha256').update(androidBody).digest('hex'),count:1,timeZone:'UTC'}}}));
    const{store}=await fixture(t,{deviceId:'mac-reader',readOnly:true});const sync=engine(store,web,{readOnly:true});
    assert.equal((await sync.syncNow({date})).status,'ok');const first=await store.query({date,deviceId:'android-test'});
    assert.equal(first.platform,'android');assert.equal(first.devices[0].platform,'android');assert.equal(first.segments[0].platform,'android');assert.equal(first.summary.activeMs,600000);
    const requests=web.requests.filter(r=>r.method==='GET'&&r.name.includes('/days/')).length;
    await sync.syncNow({date});assert.equal(web.requests.filter(r=>r.method==='GET'&&r.name.includes('/days/')).length,requests);
    assert.equal(web.requests.some(r=>r.method==='PUT'),false);
});
test('Mac reader consumes the actual synthetic JSON emitted by the Android native cloud protocol', async t => {
    const fixtureData=JSON.parse(await fs.readFile(path.join(__dirname,'fixtures/android-usage-wire.json'),'utf8'));assert.equal(fixtureData.synthetic,true);
    const shard=JSON.parse(fixtureData.rawDay),manifest=JSON.parse(fixtureData.rawManifest),web=cloud();
    assert.equal(manifest.days[shard.date].hash,crypto.createHash('sha256').update(fixtureData.rawDay).digest('hex'));
    web.dirs.add('/dav/CalendarSync/usage-v1/');web.dirs.add('/dav/CalendarSync/usage-v1/days/');
    web.put('days/day-'+shard.deviceId+'-'+shard.date+'.json',fixtureData.rawDay);web.put('manifest-'+shard.deviceId+'.json',fixtureData.rawManifest);
    const{store}=await fixture(t,{deviceId:'mac-native-reader',readOnly:true});const sync=engine(store,web,{readOnly:true});
    assert.equal((await sync.syncNow({date:shard.date})).status,'ok');const result=await store.query({date:shard.date,deviceId:shard.deviceId});
    assert.deepEqual(result.segments,Model.mergeSegments(shard.segments));assert.equal(result.platform,'android');assert.equal(result.devices[0].platform,'android');
    const gets=web.requests.filter(r=>r.method==='GET'&&r.name.includes('/days/')).length;await sync.syncNow({date:shard.date});assert.equal(web.requests.filter(r=>r.method==='GET'&&r.name.includes('/days/')).length,gets);
    assert(!web.requests.some(r=>r.method==='PUT'));
});
test('splits local midnight and 23/25 hour DST days exactly', () => {
    for (const [start, end, expected] of [['2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z', 23], ['2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z', 25]]) {
        const pieces = Model.splitDays(interval('a', start, end, { timeZone: 'America/New_York' })); assert.equal(pieces.length, 1); assert.equal((pieces[0].segment.end - pieces[0].segment.start) / 3600000, expected);
    }
    const pieces = Model.splitDays(interval('a', '2026-10-03T23:59:50Z', '2026-10-04T00:00:10Z')); assert.deepEqual(pieces.map(p => [p.date, p.segment.end - p.segment.start]), [['2026-10-03', 10000], ['2026-10-04', 10000]]);
});
test('sample extensions, cross-day state changes and no title by default', async t => {
    const { store } = await fixture(t); await store.observe({ timestamp: at('2026-10-03T23:59:50Z'), app: { name: 'Editor', bundleId: 'test.editor' }, windowTitle: 'private' });
    await store.observe({ timestamp: at('2026-10-04T00:00:10Z'), app: { name: 'Editor', bundleId: 'test.editor' }, windowTitle: 'private' });
    let data = await store.query({ date }); assert.equal(data.summary.activeMs, 10000); assert.equal(data.segments[0].title, undefined);
    store.setOptions({ recordTitles: true }); await store.observe({ at: at('2026-10-04T00:00:12Z'), state: 'active', appName: 'Editor', title: 'allowed' });
    await store.observe({ at: at('2026-10-04T00:00:14Z'), state: 'active', appName: 'Editor', title: 'allowed' }); data = await store.query({ date }); assert.equal(data.segments.at(-1).title, 'allowed');
});
test('long explicit sleep retained, collector/crash gaps unknown, clock jumps not active', async t => {
    const { store, dir } = await fixture(t); const base = at(date + 'T08:00:00Z');
    await store.observe({ at: base, state: 'active', appName: 'App' }); await store.observe({ at: base + 2000, state: 'sleep' }); await store.observe({ at: base + 3602000, state: 'active', appName: 'App' });
    await store.observe({ at: base + 3702000, state: 'active', appName: 'App' }); await store.flush(); const result = await store.query({ date }); assert.equal(result.summary.byState.sleep, 3600000); assert.equal(result.summary.byState.unknown, 100000); assert.equal(result.summary.activeMs, 2000);
    await store.close(); const reopened = Store.create({ dataDir: dir, deviceId: 'mac-test', timeZone: 'UTC' }); await reopened.init(); await reopened.observe({ at: base + 3802000, state: 'active' }); const restored = await reopened.query({ date }); assert.equal(restored.summary.byState.unknown, 200000); await reopened.close();
    const clock = await fixture(t, { deviceId: 'clock' }); await clock.store.observe({ at: base, monotonicMs: 0, state: 'active' }); await clock.store.observe({ at: base + 60000, monotonicMs: 2000, state: 'active' }); assert.equal((await clock.store.query({ date })).summary.activeMs, 0);
});
test('readonly store does not manufacture usage records', async t => { const { store } = await fixture(t, { readOnly: true }); await store.observe({ at: Date.now(), state: 'active' }); assert.equal((await store.listDays()).length, 0); });
test('rapid app changes remain batched; sleep persists immediately', async t => {
    const { store, dir } = await fixture(t), start = at(date + 'T12:00:00Z');
    for (let i = 0; i <= 100; i++) await store.observe({ at: start + i * 2000, state: 'active', appName: 'App ' + i });
    assert.equal((await fs.readdir(path.join(dir, 'usage-v1'))).filter(name => name.startsWith('day-')).length, 0);
    await store.observe({ at: start + 202000, state: 'sleep' });
    const days = (await fs.readdir(path.join(dir, 'usage-v1'))).filter(name => name.startsWith('day-')); assert.equal(days.length, 1);
    const contents = JSON.parse(await fs.readFile(path.join(dir, 'usage-v1', days[0]), 'utf8')); assert.equal(contents.segments.length, 101);
});
test('offline retry uploads once, ETag polls skip day bodies and foreign history stays on demand', async t => {
    const { store } = await fixture(t), web = cloud(), sync = engine(store, web); const start = at(date + 'T12:00:00Z');
    await store.observe({ at: start, state: 'active', appName: 'Editor' }); await store.observe({ at: start + 2000, state: 'active', appName: 'Editor' });
    web.setOffline(true); assert.equal((await sync.syncNow({ date })).status, 'error'); web.setOffline(false); assert.equal((await sync.syncNow({ date })).status, 'ok');
    const puts = web.requests.filter(r => r.method === 'PUT').length, gets = web.requests.reduce((sum,r)=>sum+r.downloadBytes,0);
    await sync.syncNow({ date }); assert.equal(web.requests.filter(r => r.method === 'PUT').length, puts); assert.equal(web.requests.reduce((sum,r)=>sum+r.downloadBytes,0), gets);
    const { store: reader } = await fixture(t, { deviceId: 'android-reader', readOnly: true }), readerSync = engine(reader, web, { readOnly: true });
    await readerSync.syncNow({ date: '2026-10-05' }); assert.equal((await reader.listDays()).length, 0); assert.equal(readerSync.remoteDays().length, 1);
    await readerSync.ensureDay({ date }); assert.equal((await reader.query({ date })).summary.activeMs, 2000);
});
test('conditional conflict merges remote intervals without overwriting', async t => {
    const { store } = await fixture(t), web = cloud(), sync = engine(store, web);
    await store.importShard({ version: 1, deviceId: store.deviceId, deviceName: 'Test Mac', date, segments: [interval('local', date + 'T12:00:00Z', date + 'T12:00:02Z')] });
    let injected = false;
    web.setBeforePut(async (request, name) => { if (!injected && name.includes('/days/')) { injected = true; web.put('days/day-mac-test-' + date + '.json', JSON.stringify({ version: 1, deviceId: store.deviceId, deviceName: 'Test Mac', date, segments: [interval('remote', date + 'T11:00:00Z', date + 'T11:00:03Z')] })); } });
    assert.equal((await sync.syncNow({ date })).status, 'ok'); const remote = remoteDay(web,'mac-test',date); assert.deepEqual(remote.segments.map(s => s.id), ['remote', 'local']); assert.equal((await store.query({ date })).summary.activeMs, 5000);
});
test('restart repairs interrupted manifest publication', async t => {
    const { store } = await fixture(t), web = cloud(), sync = engine(store, web); await store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [interval('a', date + 'T12:00:00Z', date + 'T12:00:02Z')] });
    web.setBeforePut(async (_request, name) => { if (name.includes('/manifest-')) throw new Error('network stopped after day upload'); }); assert.equal((await sync.syncNow({ date })).status, 'error');
    web.setBeforePut(null); const restarted = engine(store, web); assert.equal((await restarted.syncNow({ date })).status, 'ok'); assert.ok(web.files.has('/dav/CalendarSync/usage-v1/manifest-mac-test.json'));
});
test('switching sync destination uploads day files before publishing their manifest', async t => {
    const { store } = await fixture(t), web = cloud(); let folder = 'CalendarSync';
    const sync = Sync.create({ store, getConfig: () => ({ ...config(), folder }), transport: web.transport });
    await store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [interval('a', date + 'T12:00:00Z', date + 'T12:00:02Z')] });
    assert.equal((await sync.syncNow({ date })).status, 'ok'); folder = 'CalendarOther'; assert.equal((await sync.syncNow({ date })).status, 'ok');
    assert.ok(web.files.has('/dav/CalendarOther/usage-v1/days/day-mac-test-' + date + '.json')); assert.ok(web.files.has('/dav/CalendarOther/usage-v1/manifest-mac-test.json'));
});
test('a restored device reads newer same-device remote history instead of reverting its manifest', async t => {
    const { store: original } = await fixture(t), { store: restored } = await fixture(t), web = cloud(), first = engine(original, web), second = engine(restored, web);
    await original.importShard({ version: 1, deviceId: original.deviceId, date, segments: [interval('a', date + 'T12:00:00Z', date + 'T12:00:02Z')] });
    await first.syncNow({ date });
    await restored.importShard({ version: 1, deviceId: restored.deviceId, date, segments: [interval('b', date + 'T13:00:00Z', date + 'T13:00:03Z')] });
    await second.syncNow({ date }); const manifestBefore = web.files.get('/dav/CalendarSync/usage-v1/manifest-mac-test.json').body;
    await first.syncNow({ date }); assert.equal((await original.query({ date })).summary.activeMs, 5000); assert.equal(web.files.get('/dav/CalendarSync/usage-v1/manifest-mac-test.json').body, manifestBefore);
    assert.equal(first.remoteDays()[0].timeZone, 'UTC'); assert.equal((await original.query({ date })).timeZone, 'UTC');
});
test('corrupt remote shard cannot alter existing local history', async t => {
    const { store } = await fixture(t); await store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [interval('a', date + 'T12:00:00Z', date + 'T12:00:02Z')] });
    await assert.rejects(store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [{ id: 'bad', deviceId: '../oops', state: 'active', start: 0, end: 5 }] })); assert.equal((await store.query({ date })).summary.activeMs, 2000);
});
test('stop is prompt during a deferred request and its late reply cannot write or request again', async t => {
    const { store } = await fixture(t), web = cloud(); let release, reached;
    const blocked = new Promise(resolve => { reached = resolve; });
    const reply = new Promise(resolve => { release = resolve; }); let writes = 0;
    const observedStore = new Proxy(store, { get(target, key) { const value = target[key]; if (typeof value !== 'function') return value; return (...args) => { if (['importShard', 'markUploaded', 'setSyncState'].includes(key)) writes++; return value(...args); }; } });
    const sync = Sync.create({ store: observedStore, getConfig: config, transport: async request => { const response = await web.transport(request); reached(); await reply; return response; } });
    const pending = sync.syncNow({ date }); await blocked;
    assert.equal(await Promise.race([sync.stop().then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 100))]), true);
    const before = writes, requests = web.requests.length; release(); assert.equal((await pending).status, 'canceled');
    assert.equal(writes, before); assert.equal(web.requests.length, requests);
    assert.equal((await sync.syncNow({ date })).status, 'ok', 'manual sync remains usable without start() after cancellation');
});
test('stop after a day PUT leaves the day recoverable and never chains manifest writes', async t => {
    const { store } = await fixture(t), web = cloud(); await store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [interval('a', date + 'T12:00:00Z', date + 'T12:00:02Z')] });
    let release, reached, hold = true, writes = 0;
    const blocked = new Promise(resolve => { reached = resolve; }), reply = new Promise(resolve => { release = resolve; });
    const observedStore = new Proxy(store, { get(target, key) { const value = target[key]; if (typeof value !== 'function') return value; return (...args) => { if (['importShard', 'markUploaded', 'setSyncState'].includes(key)) writes++; return value(...args); }; } });
    const sync = Sync.create({ store: observedStore, getConfig: config, transport: async request => {
        const response = await web.transport(request);
        if (hold && request.method === 'PUT' && request.url.includes('/days/')) { reached(); await reply; }
        return response;
    } });
    const pending = sync.syncNow({ date }); await blocked; await sync.stop(); const before = writes, requests = web.requests.length; hold = false; release();
    assert.equal((await pending).status, 'canceled'); assert.equal(writes, before); assert.equal(web.requests.length, requests);
    assert.ok(web.files.has('/dav/CalendarSync/usage-v1/days/day-mac-test-' + date + '.json')); assert.equal(web.files.has('/dav/CalendarSync/usage-v1/manifest-mac-test.json'), false);
    assert.equal((await sync.syncNow({ date })).status, 'ok'); assert.ok(web.files.has('/dav/CalendarSync/usage-v1/manifest-mac-test.json')); assert.equal((await store.query({ date })).summary.activeMs, 2000);
});
test('conditional updates echo exact bare, quoted, and weak ETags accepted by the server', async t => {
    for (const representation of [{ bareEtags: true }, {}, { weakEtags: true }]) {
        const { store } = await fixture(t), web = cloud({ ...representation, strictEtags: true }), sync = engine(store, web);
        const initial = interval('a', date + 'T12:00:00Z', date + 'T12:00:02Z');
        await store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [initial] });
        assert.equal((await sync.syncNow({ date })).status, 'ok');
        await store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [initial, interval('b', date + 'T13:00:00Z', date + 'T13:00:03Z')] });
        assert.equal((await sync.syncNow({ date })).status, 'ok', JSON.stringify(representation));
        const published = JSON.parse(web.files.get('/dav/CalendarSync/usage-v1/manifest-mac-test.json').body);
        assert.equal(published.days[date].format, 2);
        assert.equal(remoteDay(web,'mac-test',date).segments.length, 2);
    }
});
test('a scheduled no-date sync waiting on ensureDay still runs its upload cycle', async t => {
    const { store } = await fixture(t), web = cloud(); let release, reached, first = true;
    const blocked = new Promise(resolve => { reached = resolve; }), reply = new Promise(resolve => { release = resolve; });
    await store.importShard({ version: 1, deviceId: store.deviceId, date, segments: [interval('a', date + 'T12:00:00Z', date + 'T12:00:02Z')] });
    const sync = Sync.create({ store, getConfig: config, transport: async request => {
        const response = await web.transport(request);
        if (first && request.method === 'PROPFIND') { first = false; reached(); await reply; }
        return response;
    } });
    const reading = sync.ensureDay({ date }); await blocked;
    const scheduled = sync.syncNow(); release(); await reading;
    assert.equal((await scheduled).status, 'ok');
    assert.ok(web.files.has('/dav/CalendarSync/usage-v1/days/day-mac-test-' + date + '.json'));
    assert.ok(web.files.has('/dav/CalendarSync/usage-v1/manifest-mac-test.json'));
});
test('lock, display-off, and sleep boundaries survive disk and cloud round trips without double counting', async t => {
    const { store } = await fixture(t), base = at(date + 'T12:00:00Z'), app = { name: 'Editor', bundleId: 'test.editor' };
    const sample = (offset, flags) => store.observe({ timestamp: base + offset, app, ...flags });
    await sample(0, { locked: false, displayState: 'on', systemState: 'awake' });
    await sample(2000, { locked: true, displayState: 'on', systemState: 'awake' });
    await sample(5000, { locked: true, displayState: 'off', systemState: 'awake' });
    await sample(9000, { locked: true, displayState: 'off', systemState: 'sleeping' });
    await sample(20000, { locked: false, displayState: 'on', systemState: 'awake' });
    const result = await store.query({ date });
    assert.deepEqual(result.segments.map(s => [s.start - base, s.end - base, s.state, s.locked, s.displayState, s.systemState]), [
        [0, 2000, 'active', false, 'on', 'awake'], [2000, 5000, 'locked', true, 'on', 'awake'],
        [5000, 9000, 'locked', true, 'off', 'awake'], [9000, 20000, 'sleep', true, 'off', 'sleeping']
    ]);
    assert.equal(result.summary.totalMs, 20000); assert.equal(result.summary.byState.locked, 7000); assert.equal(result.summary.byState.sleep, 11000);
    const web = cloud(), sync = engine(store, web); assert.equal((await sync.syncNow({ date })).status, 'ok');
    const { store: reader } = await fixture(t, { deviceId: 'phone-reader', readOnly: true }), readerSync = engine(reader, web, { readOnly: true });
    assert.equal((await readerSync.syncNow({ date })).status, 'ok');
    assert.deepEqual((await reader.query({ date })).segments, result.segments); assert.deepEqual((await reader.query({ date })).summary, result.summary);
});
test('optional screen flags preserve legacy records and differing same-id observations', () => {
    const old = interval('legacy', date + 'T12:00:00Z', date + 'T12:00:02Z', { state: 'locked' });
    const normalized = Model.normalizeSegment(old); for (const key of ['locked', 'displayState', 'systemState']) assert.equal(Object.hasOwn(normalized, key), false);
    const merged = Model.mergeSegments([{ ...old, locked: true, displayState: 'on', systemState: 'awake' }], [{ ...old, locked: true, displayState: 'off', systemState: 'awake' }]);
    assert.equal(merged.length, 2); assert.deepEqual(new Set(merged.map(s => s.displayState)), new Set(['on', 'off'])); assert.equal(Model.summarize(merged).totalMs, 2000); assert.equal(Model.summarize(merged).byState.locked, 2000);
});

test('one changed interval uploads only changed blocks; restart downloads no unchanged bodies', async t => {
    const {store,dir}=await fixture(t),web=cloud(),sync=engine(store,web),start=at(date+'T00:00:00Z');
    const segments=Array.from({length:1024},(_,i)=>({id:'s'+i,deviceId:store.deviceId,start:start+i*60000,end:start+i*60000+30000,state:'active',timeZone:'UTC',appName:'Synthetic App',title:'Synthetic window '+i+' '.repeat(80)}));
    await store.importShard({version:1,deviceId:store.deviceId,date,timeZone:'UTC',segments});
    assert.equal((await sync.drain({date})).status,'ok');
    const before=web.requests.length,originalBytes=Buffer.byteLength(JSON.stringify(await store.getShard(store.deviceId,date)));
    segments.at(-1).end+=1000;await store.importShard({version:1,deviceId:store.deviceId,date,timeZone:'UTC',segments});
    assert.equal((await sync.syncNow({date})).status,'ok');
    const changed=web.requests.slice(before),bytes=changed.reduce((n,r)=>n+r.uploadBytes,0);
    assert.equal(changed.filter(r=>r.method==='PUT'&&r.name.includes('/parts/')).length,1);
    assert.equal(changed.filter(r=>r.method==='PUT'&&r.name.includes('/manifest-')).length,0);
    assert(bytes<originalBytes*.08,`${bytes} versus ${originalBytes}`);
    console.log('TRAFFIC_USAGE',JSON.stringify({wholeDayBytes:originalBytes,changedUploadBytes:bytes}));
    const restarted=engine(store,web),mark=web.requests.length;assert.equal((await restarted.syncNow({date})).status,'ok');
    assert.equal(web.requests.slice(mark).reduce((n,r)=>n+r.downloadBytes,0),0);assert.equal(web.requests.slice(mark).filter(r=>r.method==='PUT').length,0);
    // Corrupt only one disposable block cache: it is fetched and verified again.
    const head=JSON.parse(web.files.get('/dav/CalendarSync/usage-v1/days/day-mac-test-'+date+'.json').body),key=head.parts[0];
    await fs.writeFile(path.join(dir,'usage-v1','cloud-'+key+'.json'),'broken');
    const repair=web.requests.length;assert.equal((await engine(store,web).syncNow({date})).status,'ok');
    assert.equal(web.requests.slice(repair).filter(r=>r.method==='GET'&&r.name.includes('/parts/')).length,0,'own original records reconstruct cached pieces without network');
    const{store:reader}=await fixture(t,{deviceId:'new-reader',readOnly:true});assert.equal((await engine(reader,web,{readOnly:true}).drain({date})).status,'ok');
    assert.deepEqual((await reader.query({date})).segments,(await store.query({date})).segments);
});
test('a lost block reply and an interrupted index upload both recover without losing intervals',async t=>{
    for(const phase of ['/parts/','/days/']){
        const{store}=await fixture(t),web=cloud();await store.importShard({version:1,deviceId:store.deviceId,date,timeZone:'UTC',segments:[interval('kept',date+'T02:00:00Z',date+'T02:01:00Z')]});
        let once=true;const transport=web.transport;web.transport=async request=>{const response=await transport(request);if(once&&request.method==='PUT'&&request.url.includes(phase)){once=false;throw Error('synthetic lost reply');}return response;};
        assert.equal((await engine(store,web).syncNow({date})).status,'error');assert.equal((await engine(store,web).syncNow({date})).status,'ok');
        assert.equal(remoteDay(web,store.deviceId,date).segments[0].id,'kept');
    }
});
test('a corrupted remote block prevents partial import or acknowledgement',async t=>{
    const{store}=await fixture(t),web=cloud();await store.importShard({version:1,deviceId:store.deviceId,date,timeZone:'UTC',segments:[interval('kept',date+'T02:00:00Z',date+'T02:01:00Z')]});await engine(store,web).syncNow({date});
    const file=[...web.files.keys()].find(name=>name.includes('/parts/'));web.files.get(file).body='{}';
    const{store:reader}=await fixture(t,{deviceId:'reader',readOnly:true});assert.equal((await engine(reader,web,{readOnly:true}).syncNow({date})).status,'error');
    assert.equal((await reader.listDays()).length,0);assert.equal(Object.keys((await reader.getSyncState()).downloaded).length,0);
});
test('export a small synthetic v2 wire set for the native Android reader',async t=>{
 const{store}=await fixture(t),web=cloud();await store.importShard({version:1,deviceId:store.deviceId,date,timeZone:'UTC',segments:[interval('fixture-active',date+'T02:00:00Z',date+'T02:01:00Z'),interval('fixture-locked',date+'T02:01:00Z',date+'T02:05:00Z',{state:'locked',locked:true,displayState:'off'})]});
 assert.equal((await engine(store,web).syncNow({date})).status,'ok');
 await fs.writeFile(path.join(__dirname,'../.mac-build/usage-v2-js-fixture.json'),JSON.stringify({synthetic:true,files:Object.fromEntries([...web.files].map(([key,value])=>[key,value.body]))},null,2));
});
test('shared reader restores the Java-native version 2 wire fixture exactly',async t=>{
 const input=JSON.parse(await fs.readFile(path.join(__dirname,'fixtures/android-usage-v2-wire.json'),'utf8'));assert.equal(input.synthetic,true);const web=cloud();web.dirs.add('/dav/CalendarSync/usage-v1/');
 for(const[key,body]of Object.entries(input.parts))web.put(key.split('/usage-v1/')[1],body);
 const head=JSON.parse(input.rawDay),segments=head.parts.flatMap(hash=>JSON.parse(input.parts['/dav/Test/usage-v1/parts/'+head.deviceId+'/'+head.date+'/'+hash+'.json']).segments);
 const{store}=await fixture(t,{deviceId:'mac-native-v2-reader',readOnly:true});assert.equal((await engine(store,web,{readOnly:true}).syncNow({date:head.date})).status,'ok');
 assert.deepEqual((await store.query({date:head.date,deviceId:head.deviceId})).segments,Model.mergeSegments(segments));assert.equal(web.requests.filter(r=>r.method==='PUT').length,0);
});

test('completed days use one compatible daily snapshot and no block storm',async t=>{
 const{store}=await fixture(t),web=cloud(),old='2026-10-03',start=at(old+'T00:00:00Z');const segments=Array.from({length:1024},(_,i)=>({id:'old'+i,deviceId:store.deviceId,start:start+i*60000,end:start+i*60000+30000,state:'active',appName:'Synthetic',timeZone:'UTC'}));await store.importShard({version:1,deviceId:store.deviceId,date:old,timeZone:'UTC',segments});const sync=engine(store,web);assert.equal((await sync.syncNow({date:old})).status,'ok');const puts=web.requests.filter(r=>r.method==='PUT');assert.equal(puts.length,2);assert(!puts.some(r=>r.name.includes('/parts/')));assert.equal(remoteDay(web,store.deviceId,old).segments.length,1024);const count=web.requests.length;await sync.syncNow({date:old});assert.equal(web.requests.slice(count).filter(r=>r.method==='PUT').length,0);console.log('HISTORICAL_REQUESTS',JSON.stringify({segments:1024,requests:web.requests.slice(0,count).length,uploads:puts.length}));
});
test('bounded partial block batches resume durably without acknowledging an incomplete day',async t=>{
 const{store}=await fixture(t),web=cloud(),start=at(date+'T00:00:00Z'),segments=Array.from({length:320},(_,i)=>({id:'batch'+i,deviceId:store.deviceId,start:start+i*60000,end:start+i*60000+30000,state:'active',timeZone:'UTC',appName:'Synthetic'}));await store.importShard({version:1,deviceId:store.deviceId,date,timeZone:'UTC',segments});const sync=engine(store,web,{maxRequestsPerCycle:12});const first=await sync.syncNow({date});assert.equal(first.status,'deferred');assert.equal(first.reason,'batch-limit');assert(!web.files.has('/dav/CalendarSync/usage-v1/manifest-mac-test.json'));assert(Object.keys((await store.getSyncState()).pendingParts[date]).length>0);assert.equal((await sync.drain({date})).status,'ok');assert.equal(remoteDay(web,store.deviceId,date).segments.length,320);assert.equal(Object.keys((await store.getSyncState()).pendingManifest).length,0);assert.equal(web.requests.filter(r=>r.method==='PUT'&&r.name.includes('/parts/')).length,20,'verified pieces are reused after each bounded pause');
});
test('provider throttling is a resumable state and retains the specific retry reason',async t=>{
 const{store}=await fixture(t);const clock=Date.now();const sync=Sync.create({store,getConfig:config,now:()=>clock,transport:async()=>({status:429,headers:{'retry-after':'120'}})});const result=await sync.syncNow({date});assert.equal(result.status,'deferred');assert.equal(result.reason,'rate-limit');assert.equal(result.httpStatus,429);assert(result.retryAt>clock+110000);assert(!result.message.includes('本次同步未完成'));const next=await sync.syncNow({date});assert.equal(next.retryAt,result.retryAt);
});
