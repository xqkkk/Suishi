'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Model = require('../shared/usage-model');
const Sync = require('../shared/usage-sync');
const { create, createFileStorage } = require('../mobile/www/js/usage-storage');

function nativeFiles() {
    const values = new Map(), calls = [];
    const noFile = () => Object.assign(new Error('File does not exist'), { code: 'ENOENT' });
    const fs = {
        async mkdir(value) { calls.push(['mkdir', value]); },
        async stat({ path }) { if (path === 'chronicle-usage-v1') return {}; if (!values.has(path)) throw noFile(); return { size: values.get(path).length }; },
        async readFile(value) { calls.push(['readFile', value]); if (!values.has(value.path)) throw noFile(); return { data: values.get(value.path) }; },
        async writeFile(value) { calls.push(['writeFile', { path: value.path, directory: value.directory, encoding: value.encoding }]); values.set(value.path, value.data); },
        async copy(value) { calls.push(['copy', value]); if (!values.has(value.from)) throw noFile(); values.set(value.to, values.get(value.from)); },
        async rename(value) { calls.push(['rename', value]); if (!values.has(value.from)) throw noFile(); values.set(value.to, values.get(value.from)); values.delete(value.from); },
        async deleteFile({ path }) { if (!values.delete(path)) throw noFile(); }
    };
    return { fs, values, calls };
}
const date = '2026-10-04', base = Date.parse('2026-10-04T01:00:00Z');
function remote() {
    const segments = [
        { id: 'one', deviceId: 'mac-test', start: base, end: base + 60000, state: 'active', appName: '合成软件', bundleId: 'example.test', title: '<img src=x onerror="throw 1"> 测试标题', timeZone: 'Asia/Shanghai' },
        { id: 'two', deviceId: 'mac-test', start: base + 60000, end: base + 120000, state: 'idle', timeZone: 'Asia/Shanghai' },
        { id: 'three', deviceId: 'mac-test', start: base + 120000, end: base + 180000, state: 'display-off', timeZone: 'Asia/Shanghai' },
        { id: 'four', deviceId: 'mac-test', start: base + 180000, end: base + 240000, state: 'locked', timeZone: 'Asia/Shanghai' },
        { id: 'five', deviceId: 'mac-test', start: base + 240000, end: base + 300000, state: 'sleep', timeZone: 'Asia/Shanghai' }
    ];
    const shard = Model.normalizeShard({ version: 1, deviceId: 'mac-test', deviceName: 'Mac 合成设备', date, timeZone: 'Asia/Shanghai', segments });
    const text = JSON.stringify(shard), hash = crypto.createHash('sha256').update(text).digest('hex');
    const manifest = { version: 1, deviceId: shard.deviceId, deviceName: shard.deviceName, timeZone: 'Asia/Shanghai', days: { [date]: { hash, count: segments.length, updatedAt: base } } };
    const calls = []; let offline = false;
    async function transport(request) {
        calls.push({ method: request.method, path: new URL(request.url).pathname, conditional: request.headers?.['If-None-Match'] });
        if (offline) throw new Error('offline');
        assert.ok(['PROPFIND', 'GET', 'HEAD'].includes(request.method), 'No cloud write is permitted');
        if (request.method === 'PROPFIND') return { status: 207, headers: {}, body: '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/CalendarSync/usage-v1/manifest-mac-test.json</d:href><d:propstat><d:prop><d:getetag>"manifest-v1"</d:getetag></d:prop></d:propstat></d:response></d:multistatus>' };
        if (request.url.endsWith('manifest-mac-test.json')) return { status: 200, headers: { etag: '"manifest-v1"' }, body: JSON.stringify(manifest) };
        if (request.url.endsWith('day-mac-test-' + date + '.json')) return { status: 200, headers: { etag: '"day-v1"' }, body: text };
        return { status: 404, headers: {}, body: '' };
    }
    return { shard, calls, transport, offline: value => { offline = value; } };
}
const configuration = () => ({ enabled: true, baseUrl: 'https://fixture.invalid/dav', folder: 'CalendarSync', username: 'fixture', password: 'not-a-real-password' });
function reader(files, cloud, extra = {}) {
    return create({ Model, Sync, filesystem: files.fs, crypto: crypto.webcrypto, getConfig: configuration,
        transport: cloud.transport, autoStart: false, timeZone: 'Asia/Shanghai', ...extra });
}

test('mobile reader caches complete selected day in UTF-8 filesystem and survives restart', async () => {
    const files = nativeFiles(), cloud = remote(), first = reader(files, cloud);
    const initial = await first.query({ date, deviceId: 'mac-test' }); assert.equal(initial.segments.length, 0);
    await first.whenIdle();
    const result = await first.query({ date, deviceId: 'mac-test' });
    assert.deepEqual(result.segments, cloud.shard.segments);
    assert.equal(result.timeZone, 'Asia/Shanghai');
    assert.equal(result.devices[0].name, 'Mac 合成设备');
    assert.equal(result.segments[0].title, cloud.shard.segments[0].title, 'Markup remains inert data, without HTML execution or lossy escaping');
    assert.ok(files.calls.filter(call => call[0] === 'writeFile').every(call => call[1].encoding === 'utf8' && call[1].directory === 'DATA'));
    await first.stop();
    cloud.offline(true);
    const second = reader(files, cloud), cached = await second.query({ date, deviceId: 'mac-test' });
    assert.deepEqual(cached.segments, cloud.shard.segments);
    await second.whenIdle(); await second.stop();
});

test('unchanged manifest ETag skips GETs; mobile never uploads or creates directories', async () => {
    const files = nativeFiles(), cloud = remote(), mobile = reader(files, cloud);
    assert.equal((await mobile.syncNow({ date })).status, 'ok');
    const initialGets = cloud.calls.filter(call => call.method === 'GET').length;
    assert.equal(initialGets, 2);
    await mobile.syncNow({ date });
    assert.equal(cloud.calls.filter(call => call.method === 'GET').length, initialGets);
    assert.equal(cloud.calls.filter(call => call.method === 'PROPFIND').length, 2);
    assert.ok(cloud.calls.every(call => !['PUT', 'DELETE', 'MKCOL', 'POST'].includes(call.method)));
    await mobile.stop();
});

test('offline refresh reports an error while preserving cached records and devices', async () => {
    const files = nativeFiles(), cloud = remote(), mobile = reader(files, cloud);
    await mobile.syncNow({ date }); cloud.offline(true);
    assert.equal((await mobile.syncNow({ date })).status, 'error');
    assert.equal((await mobile.status()).sync.status, 'error');
    const data = await mobile.query({ date }); assert.deepEqual(data.segments, cloud.shard.segments);
    assert.equal((await mobile.devices()).length, 1);
    await mobile.stop();
});

test('file storage restores backup if Capacitor rename was interrupted', async () => {
    const files = nativeFiles(), storage = createFileStorage({ filesystem: files.fs });
    await storage.write('index.json', '{"version":1}'); await storage.write('index.json', '{"version":2}');
    files.values.delete('chronicle-usage-v1/index.json');
    assert.equal(await storage.read('index.json'), '{"version":1}');
    assert.ok(![...files.values.keys()].some(name => name.endsWith('.pending')));
});

test('disabled/not-ready config does not use transport; invalid date does not become a cache path', async () => {
    const files = nativeFiles(), cloud = remote(), mobile = reader(files, cloud, { getConfig: () => ({ enabled: false }) });
    assert.equal((await mobile.syncNow({ date })).status, 'disabled');
    assert.equal(cloud.calls.length, 0);
    await assert.rejects(() => mobile.query({ date: '../outside' }));
    await assert.rejects(() => mobile.query({ date, deviceId: '../../other' }));
    await mobile.stop();
});

test('an uncached day retains the selected Mac time zone including a DST transition', async () => {
    const files = nativeFiles(), cloud = remote(), day = '2026-11-01';
    files.values.set('chronicle-usage-v1/index.json', JSON.stringify({ version: 1, days: {}, sync: {
        manifests: { 'manifest-mac-west.json': { etag: 'one', value: { version: 1, deviceId: 'mac-west', deviceName: 'West Mac', timeZone: 'America/Los_Angeles',
            days: { [day]: { hash: 'a'.repeat(64), count: 0, updatedAt: base, timeZone: 'America/Los_Angeles' } } } } }, downloaded: {}
    } }));
    const mobile = reader(files, cloud, { getConfig: () => ({ enabled: false }) });
    const result = await mobile.query({ date: day, deviceId: 'mac-west' });
    assert.equal(result.timeZone, 'America/Los_Angeles');
    assert.equal(result.devices[0].timeZone, 'America/Los_Angeles');
    await mobile.stop();
});

test('read-only transport blocks a future accidental upload path independently of the engine flag', async () => {
    const files = nativeFiles(), cloud = remote();
    const BadFutureEngine = { create(options) {
        assert.equal(options.readOnly, true);
        return { syncNow: () => options.transport({ method: 'PUT', url: 'https://fixture.invalid/never-upload' }),
            remoteDays: () => [], stop: () => Promise.resolve() };
    } };
    const mobile = reader(files, cloud, { Sync: BadFutureEngine });
    await assert.rejects(() => mobile.syncNow({ date }), /缓存为只读|仅允许读取/);
    assert.equal(cloud.calls.length, 0); await mobile.stop();
});

test('native Android exclusively owns usage files and sync; view stop does not stop capture', async () => {
    const calls = [], expected = { date, platform: 'android', segments: [{ id: 'native-row', platform: 'android', state: 'active', start: base, end: base + 60000 }] };
    let updates = 0;
    const native = {
        async query(args) { calls.push(['query', args]); return expected; },
        async devices() { calls.push(['devices']); return { devices: [{ id: 'android-test', platform: 'android', name: '合成手机' }] }; },
        async status() { return { permission: 'denied', enabled: true, captureState: 'permission-required' }; },
        async syncNow(args) { calls.push(['syncNow', args]); return { status: 'ok' }; },
        async setSettings(args) { calls.push(['setSettings', args]); return { enabled: false }; },
        async openUsageAccessSettings() { calls.push(['permission']); return {}; }
    };
    const unavailable = () => { throw new Error('The JavaScript fallback must not run with a native owner'); };
    const reader = create({ native, files: { read: unavailable, write: unavailable }, getConfig: unavailable, transport: unavailable, onUpdate: () => updates++ });
    assert.equal(reader.native, true);
    assert.deepEqual(await reader.query({ date, deviceId: 'android-test' }), expected);
    assert.equal((await reader.devices())[0].platform, 'android');
    assert.deepEqual(await reader.status(), { platform: 'android', captureSupported: true, permission: 'denied', enabled: true, captureState: 'permission-required' });
    assert.equal((await reader.syncNow({ date })).status, 'ok');
    await reader.setSettings({ enabled: false }); await reader.openUsageAccessSettings();
    assert.equal(updates, 2);
    await reader.stop();
    assert.equal(calls.some(call => call[0] === 'stop'), false);
    await assert.rejects(reader.query({ date }), /已关闭/);
});

test('native Android missing its plugin never starts the browser file writer or network engine', async () => {
    let writes = 0;
    const unavailable = () => { writes++; throw new Error('Must not fall back on native Android'); };
    const phone = create({ capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} },
        files: { read: unavailable, write: unavailable }, getConfig: unavailable, transport: unavailable });
    assert.equal((await phone.status()).captureState, 'plugin-unavailable');
    assert.match((await phone.status()).error, /安装最新版/);
    assert.deepEqual(await phone.devices(), []);
    assert.deepEqual((await phone.query({ date })).segments, []);
    assert.equal((await phone.syncNow()).status, 'error');
    await phone.stop();
    assert.equal(writes, 0);
});

test('native remote day loads after cached display with bounded requests and no JS cloud writes', async () => {
    let ensured = 0, updates = 0, time = 100000, finish;
    const native = { query: async () => ({ date, segments: [] }), ensureDay: () => { ensured++; return new Promise(resolve => { finish = resolve; }); } };
    const phone = create({ native, now: () => time, onUpdate: () => updates++ });
    assert.deepEqual((await phone.query({ date, deviceId: 'mac-test' })).segments, []);
    await phone.query({ date, deviceId: 'mac-test' });
    assert.equal(ensured, 1);
    finish({ status: 'ok', downloaded: 1 }); await phone.whenIdle(); assert.equal(updates, 1);
    await phone.query({ date, deviceId: 'mac-test' }); assert.equal(ensured, 1);
    time += 120000; await phone.query({ date, deviceId: 'mac-test' }); assert.equal(ensured, 2);
    finish({ status: 'syncing' }); await phone.whenIdle(); assert.equal(updates, 1);
    time += 120000; await phone.query({ date, deviceId: 'mac-test' }); await phone.stop();
    finish({ status: 'ok', downloaded: 1 }); await phone.whenIdle(); assert.equal(updates, 1, 'disposed view ignores native completion');
});

test('native icons forward only the icon request and return empty fallback on missing/error/stopped plugin', async () => {
    const calls = [], request = { platform: 'android', apps: [{ key: 'com.synthetic.editor', name: 'Synthetic Editor' }] };
    const native = { icons: async args => { calls.push(args); return { icons: { 'com.synthetic.editor': 'data:image/png;base64,c3ludGhldGlj' } }; } };
    const phone = create({ native, getConfig: () => { throw new Error('No cloud config needed for icons'); }, files: { write: () => { throw new Error('No icon writes'); } } });
    assert.deepEqual(await phone.icons(request), { icons: { 'com.synthetic.editor': 'data:image/png;base64,c3ludGhldGlj' } }); assert.deepEqual(calls, [request]);
    native.icons = async () => { throw new Error('Synthetic package visibility miss'); }; assert.deepEqual(await phone.icons(request), { icons: {} });
    await phone.stop(); assert.deepEqual(await phone.icons(request), { icons: {} });
    assert.deepEqual(await create({ native: {} }).icons(request), { icons: {} });
});
