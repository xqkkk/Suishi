'use strict';
// All identities, files and pixels are synthetic. No local installed-app lookup.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Icons = require('../shared/desktop-usage-icons');
const png = () => {
    const data = Buffer.alloc(24); Buffer.from([137,80,78,71,13,10,26,10]).copy(data);
    data.write('IHDR',12); data.writeUInt32BE(64,16); data.writeUInt32BE(64,20);
    return 'data:image/png;base64,' + data.toString('base64');
};
test('observed identities only, platform match, no client paths or URL fallback', async () => {
    const calls = [], service = Icons.create({ platform: 'darwin', load: async apps => { calls.push(apps); return { 'test.editor': png(), 'not.observed': png() }; } });
    service.remember([{ platform: 'darwin', bundleId: 'test.editor' }, { platform: 'android', bundleId: 'test.phone' }, { bundleId: '/Applications/Test.app' }]);
    assert.deepEqual(await service.icons({ platform: 'android', apps: [{ key: 'test.editor' }] }), { icons: {} });
    const result = await service.icons({ platform: 'darwin', apps: [{ key: 'test.editor', name: '/private/file' }, { key: 'not.observed' }, { key: 'https://host/icon.png' }, { key: '/Applications/Test.app' }, { key: 'test.phone' }] });
    assert.deepEqual(result, { icons: { 'test.editor': png() } });
    assert.deepEqual(calls, [[{ key: 'test.editor' }]]);
});
test('concurrent refreshes share success and miss cache, miss expires, close rejects late results', async () => {
    let now = 10, loads = 0, finish;
    const service = Icons.create({ platform: 'darwin', now: () => now, load: async () => { loads++; if (loads === 1) return new Promise(resolve => { finish = resolve; }); return {}; } });
    service.remember([{ bundleId: 'test.editor' }, { bundleId: 'test.missing' }]);
    const a = service.icons({ platform: 'darwin', apps: [{ key: 'test.editor' }, { key: 'test.missing' }] });
    const b = service.icons({ platform: 'darwin', apps: [{ key: 'test.editor' }, { key: 'test.missing' }] });
    await new Promise(resolve => setImmediate(resolve)); finish({ 'test.editor': png() });
    assert.deepEqual(await a, await b); assert.equal(loads, 1); assert.equal(service.cacheSize(), 2);
    now += 300000; await service.icons({ platform: 'darwin', apps: [{ key: 'test.missing' }] }); assert.equal(loads, 2);
    let late; const closing = Icons.create({ platform: 'darwin', load: () => new Promise(resolve => { late = resolve; }) });
    closing.remember([{ bundleId: 'test.editor' }]); const task = closing.icons({ platform: 'darwin', apps: [{ key: 'test.editor' }] });
    await new Promise(resolve => setImmediate(resolve)); closing.close(); late({ 'test.editor': png() });
    assert.deepEqual(await task, { icons: {} }); assert.equal(closing.cacheSize(), 0);
});
test('batch, identity cache, image cache and queue sizes stay bounded', async () => {
    const calls = [], service = Icons.create({ platform: 'darwin', load: async apps => { calls.push(apps.length); return {}; } });
    const apps = Array.from({ length: 800 }, (_, i) => ({ key: 'test.app' + i }));
    service.remember(apps.map(app => ({ bundleId: app.key })));
    assert.equal(service.knownSize(), 512);
    await service.icons({ platform: 'darwin', apps: apps.slice(288, 500) }); assert.equal(calls[0], 64);
    for (let i = 288; i < 800; i += 64) await service.icons({ platform: 'darwin', apps: apps.slice(i, i + 64) });
    assert.equal(service.cacheSize(), 256); assert.ok(calls.every(size => size <= 64));
    let release; const pending = Icons.create({ platform: 'darwin', load: () => new Promise(resolve => { release = resolve; }) }); pending.remember([{ bundleId: 'test.app' }]);
    const tasks = Array.from({ length: 4 }, () => pending.icons({ platform: 'darwin', apps: [{ key: 'test.app' }] }));
    assert.deepEqual(await pending.icons({ platform: 'darwin', apps: [{ key: 'test.app' }] }), { icons: {} });
    await new Promise(resolve => setImmediate(resolve)); release({}); await Promise.all(tasks);
});
test('only bounded 64px PNG data is accepted; native loader failure preserves fallback', async () => {
    assert.equal(Icons.pngData(png()), png());
    for (const value of ['https://host/image.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,AAAA', png().replace('AAAAQ', 'AAAAg')]) {
        if (value !== png()) assert.equal(Icons.pngData(value), '');
    }
    const badSize = Buffer.from(png().slice(22), 'base64'); badSize.writeUInt32BE(128, 16); assert.equal(Icons.pngData('data:image/png;base64,' + badSize.toString('base64')), '');
    const service = Icons.create({ platform: 'darwin', load: async () => { throw new Error('synthetic unavailable'); } }); service.remember([{ bundleId: 'test.app' }]);
    assert.deepEqual(await service.icons({ platform: 'darwin', apps: [{ key: 'test.app' }] }), { icons: {} });
});
test('Windows lookup queries only exact observed executable entries and rejects network/traversal/mismatch paths', async () => {
    const calls = [];
    const options = { systemRoot: 'C:\\Windows', execute: async (file, args) => { calls.push([file, args]); return '    (Default)    REG_SZ    C:\\Apps\\Editor.exe\r\n'; }, realpath: async value => value };
    assert.equal(await Icons.resolveWindowsExe('win32:editor.exe', options), 'C:\\Apps\\Editor.exe');
    assert.equal(calls.length, 2); assert.ok(calls.every(([file, args]) => file === 'C:\\Windows\\System32\\reg.exe' && args[0] === 'query' && args[1].endsWith('App Paths\\editor.exe') && args[2] === '/ve'));
    for (const key of ['win32:..\\editor.exe', 'win32:C:\\Apps\\Editor.exe', 'appx:Example!App']) { assert.equal(await Icons.resolveWindowsExe(key, options), ''); }
    for (const file of ['\\\\server\\Editor.exe', 'C:\\Apps\\..\\Editor.exe', 'C:\\Apps\\Different.exe', 'C:\\Apps\\Editor.exe --flag']) {
        assert.equal(await Icons.resolveWindowsExe('win32:editor.exe', { ...options, execute: async () => ' REG_SZ ' + file, realpath: async () => { throw new Error('not found'); } }), '');
    }
});
test('Windows native icon is resized to 64px; batch-budget deferred keys do not become cached misses', async () => {
    const calls = [], bytes = Buffer.from(png().slice(22), 'base64');
    const service = Icons.create({ platform: 'win32', systemRoot: 'C:\\Windows', realpath: async value => value,
        execute: async () => ' REG_SZ C:\\Apps\\editor.exe', getFileIcon: async (file, options) => {
            calls.push(file); assert.deepEqual(options, { size: 'normal' }); return { isEmpty: () => false, resize: options => { assert.deepEqual(options, { width: 64, height: 64, quality: 'best' }); return { toPNG: () => bytes }; } };
        } });
    service.remember([{ bundleId: 'win32:editor.exe' }]); assert.deepEqual(await service.icons({ platform: 'win32', apps: [{ key: 'win32:editor.exe' }] }), { icons: { 'win32:editor.exe': png() } }); assert.deepEqual(calls, ['C:\\Apps\\editor.exe']);
    let probes = 0;
    const deferred = Icons.create({ platform: 'win32', batchTimeoutMs: 10, execute: async () => { probes++; await new Promise(resolve => setTimeout(resolve, 20)); return ''; }, realpath: async () => { throw new Error('synthetic missing'); } });
    deferred.remember([{ bundleId: 'win32:editor.exe' }]); const request = { platform: 'win32', apps: [{ key: 'win32:editor.exe' }] };
    assert.deepEqual(await deferred.icons(request), { icons: {} }); assert.equal(deferred.cacheSize(), 0); const first = probes;
    await deferred.icons(request); assert.ok(probes > first); assert.equal(deferred.cacheSize(), 0);
});
