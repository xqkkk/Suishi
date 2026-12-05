'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const Indent = require('../shared/text-indent'), Device = require('../shared/desktop-device');

test('纯缩进保留CRLF和末行边界，反缩进不删除正文内部空格', () => {
    let result = Indent.edit('one\r\ntwo\r\nthree', 0, 10);
    assert.equal(result.value, '    one\r\n    two\r\nthree');
    result = Indent.edit(result.value, result.start, result.end, { outdent: true });
    assert.equal(result.value, 'one\r\ntwo\r\nthree'); assert.equal(result.start, 0); assert.equal(result.end, 10);
    assert.equal(Indent.edit('word  more', 8, 8, { outdent: true }).value, 'word  more');
    assert.equal(Indent.edit('\t\tdeep\n      spaces', 0, 19, { outdent: true }).value, '\tdeep\n  spaces');
    assert.equal(Indent.edit('one\ntwo\n', 0, 8).value, '    one\n    two\n');
});

function system() {
    return { cpus: () => [{ model: 'Apple M4' }], arch: () => 'arm64', release: () => 'Synthetic OS',
        hostname() { throw Error('Hostname must not be read'); }, userInfo() { throw Error('User identity must not be read'); } };
}
test('Mac型号只执行sysctl hw.model，并发请求去重且返回值不能污染缓存', async () => {
    const calls = [];
    const get = Device.create({ platform: 'darwin', os: system(), osVersion: 'Synthetic macOS',
        execFile(file, args, options, done) { calls.push({ file, args, options }); setImmediate(() => done(null, 'Mac16,13\n')); } });
    const [first, second] = await Promise.all([get('2.2.1'), get('2.2.2')]);
    assert.equal(calls.length, 1); assert.equal(calls[0].file, '/usr/sbin/sysctl'); assert.deepEqual(calls[0].args, ['-n', 'hw.model']);
    assert.equal(calls[0].options.timeout, 1000); assert.equal(calls[0].options.maxBuffer, 1024);
    assert.equal(first.modelIdentifier, 'Mac16,13'); assert.equal(first.model, 'MacBook Air (15-inch, M4, 2025)');
    assert.equal(first.appVersion, '2.2.1'); assert.equal(second.appVersion, '2.2.2');
    assert(!Object.keys(first).some(key => /serial|uuid|hostname/i.test(key)));
    first.name = 'polluted'; assert.notEqual((await get('2.2.3')).name, 'polluted');
});

test('未知Mac型号保留准确identifier，失败或夹带额外输出时不猜测型号或暴露输出', async () => {
    const unknown = Device.create({ platform: 'darwin', os: system(), execFile: (_, args, opts, done) => done(null, 'Mac99,1\n') });
    assert.equal((await unknown('test')).model, 'Mac99,1');
    for (const [error, output] of [[Error('synthetic failure'), 'PRIVATE-SYNTHETIC'], [null, 'Mac16,13\nSerial: PRIVATE-SYNTHETIC']]) {
        const get = Device.create({ platform: 'darwin', os: system(), execFile: (_, args, opts, done) => done(error, output) });
        const value = await get('test'); assert.equal(value.name, 'Mac · Apple M4'); assert.equal(value.modelIdentifier, undefined);
        assert(!JSON.stringify(value).includes('PRIVATE-SYNTHETIC'));
    }
});

test('Windows设备不调用Mac命令且只返回通用设备信息', async () => {
    const get = Device.create({ platform: 'win32', os: system(), execFile() { throw Error('Mac command on Windows'); } });
    const value = await get('test'); assert.equal(value.name, 'Windows PC · Apple M4'); assert.equal(value.platform, 'win32');
    assert.equal(value.modelIdentifier, undefined);
});
