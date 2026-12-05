'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const Lock = require('../shared/diary-lock');

function fixture(initial) {
    const data = new Map(initial ? [[Lock.STORAGE_KEY, initial]] : []), writes = [];
    const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); writes.push([key, value]); }, removeItem: key => data.delete(key) };
    return { data, writes, storage, create: options => Lock.create({ storage, crypto: webcrypto, ...options }) };
}

test('默认不启用锁，也不写入本机偏好', async () => {
    const f = fixture(), lock = f.create();
    const status = await lock.status();
    assert.equal(status.configured, false); assert.equal(status.enabled, false); assert.equal(status.locked, false);
    assert.equal(status.autoLock, false); assert.deepEqual(f.writes, []);
});

test('PIN以真实PBKDF2随机盐保存，重启锁定，错误PIN不能解锁', async () => {
    const f = fixture(), lock = f.create();
    await lock.configure({ method: 'pin', secret: '739182', confirmation: '739182' });
    const saved = JSON.parse(f.data.get(Lock.STORAGE_KEY));
    assert.deepEqual(Object.keys(saved).sort(), ['autoLock', 'enabled', 'hash', 'iterations', 'method', 'salt', 'useSystemAuth', 'version']);
    assert.equal(saved.iterations, 600000);
    assert.equal(Buffer.from(saved.salt, 'base64').length, 16);
    assert.equal(Buffer.from(saved.hash, 'base64').length, 32);
    const key = await webcrypto.subtle.importKey('raw', new TextEncoder().encode('ChronicleDiaryLock:v1:pin:739182'), 'PBKDF2', false, ['deriveBits']);
    const expected = await webcrypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: Buffer.from(saved.salt, 'base64'), iterations: saved.iterations }, key, 256);
    assert.equal(Buffer.from(expected).toString('base64'), saved.hash);
    const reopened = f.create();
    assert.equal((await reopened.status()).locked, true);
    assert.equal(await reopened.unlock('739181'), false);
    assert.equal((await reopened.status()).locked, true);
    assert.equal(await reopened.unlock('739182'), true);
    assert.equal((await reopened.status()).locked, false);
    await reopened.configure({ method: 'pin', secret: '739182', confirmation: '739182' });
    assert.notEqual(JSON.parse(f.data.get(Lock.STORAGE_KEY)).salt, saved.salt);
});

test('旧锁的修改与关闭必须先认证，授权不随重启持久化', async () => {
    const f = fixture(); await f.create().configure({ method: 'pin', secret: '123456', confirmation: '123456' });
    const lock = f.create(), before = f.data.get(Lock.STORAGE_KEY);
    await assert.rejects(lock.disable(), { code: 'AUTH_REQUIRED' });
    await assert.rejects(lock.update({ enabled: false }), { code: 'AUTH_REQUIRED' });
    await assert.rejects(lock.configure({ method: 'pin', secret: '654321', confirmation: '654321' }), { code: 'AUTH_REQUIRED' });
    assert.equal(f.data.get(Lock.STORAGE_KEY), before);
    assert.equal(await lock.verify('123456'), true);
    await lock.update({ autoLock: true });
    assert.equal((await lock.status()).autoLock, true);
    await lock.disable(); assert.equal((await lock.status()).enabled, false);
    assert.equal((await f.create().status()).authorized, false);
});

test('两次确认不一致、无效PIN和手势都不会写入', async () => {
    const f = fixture(), lock = f.create();
    await assert.rejects(lock.configure({ method: 'pin', secret: '1234', confirmation: '5678' }), { code: 'CONFIRMATION_MISMATCH' });
    await assert.rejects(lock.configure({ method: 'pin', secret: '12ab', confirmation: '12ab' }), { code: 'INVALID_SECRET' });
    await assert.rejects(lock.configure({ method: 'pattern', secret: [0, 0, 1, 4], confirmation: [0, 0, 1, 4] }), { code: 'INVALID_SECRET' });
    assert.deepEqual(f.writes, []);
    await lock.configure({ method: 'pattern', secret: [0, 1, 4, 8], confirmation: [0, 1, 4, 8] });
    const reopened = f.create();
    assert.equal(await reopened.unlock([0, 1, 4, 7]), false);
    assert.equal(await reopened.unlock([0, 1, 4, 8]), true);
});

test('取消或哈希期间撤销配置不保存任何锁状态', async () => {
    const f = fixture(), cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(f.create().configure({ method: 'pin', secret: '1234', confirmation: '1234', signal: cancelled.signal }), { code: 'ABORTED' });
    const during = new AbortController();
    const crypto = { getRandomValues: value => webcrypto.getRandomValues(value), subtle: {
        importKey: (...args) => webcrypto.subtle.importKey(...args),
        deriveBits: (...args) => { during.abort(); return webcrypto.subtle.deriveBits(...args); }
    } };
    await assert.rejects(f.create({ crypto }).configure({ method: 'pin', secret: '1234', confirmation: '1234', signal: during.signal }), { code: 'ABORTED' });
    assert.deepEqual(f.writes, []);
});

test('系统验证只在用户选择后可用，失败不解锁不授予修改权限', async () => {
    const f = fixture(); let called = 0, success = false;
    const system = async () => { called++; return { available: true, success }; };
    await f.create().configure({ method: 'pin', secret: '1234', confirmation: '1234', useSystemAuth: true });
    const lock = f.create({ authenticateSystem: system });
    assert.deepEqual(await lock.unlockWithSystem(), { success: false, available: true });
    await assert.rejects(lock.disable(), { code: 'AUTH_REQUIRED' });
    success = true;
    assert.equal((await lock.unlockWithSystem()).success, true);
    await lock.update({ useSystemAuth: false }); await lock.lock();
    assert.deepEqual(await lock.unlockWithSystem(), { success: false, available: false });
    assert.equal(called, 2);
});

test('损坏配置失败关闭，不能被当作首次设置绕过', async () => {
    const f = fixture('{invalid config'), lock = f.create();
    const status = await lock.status();
    assert.equal(status.locked, true); assert.equal(status.error, 'LOCK_CONFIG_INVALID');
    assert.equal(await lock.unlock('1234'), false);
    await assert.rejects(lock.configure({ method: 'pin', secret: '1234', confirmation: '1234' }), { code: 'LOCK_CONFIG_INVALID' });
    assert.deepEqual(f.writes, []);
});

test('多次失败暂缓重试，正确验证授权会在五分钟后过期', async () => {
    const f = fixture(); let time = 1000;
    await f.create({ now: () => time }).configure({ method: 'pin', secret: '1234', confirmation: '1234' });
    const lock = f.create({ now: () => time });
    for (let i = 0; i < 5; i++) assert.equal(await lock.verify('bad'), false);
    assert.equal((await lock.status()).retryAfterMs, 30000);
    assert.equal(await lock.verify('1234'), false);
    time += 30001; assert.equal(await lock.verify('1234'), true);
    time += 300001; await assert.rejects(lock.disable(), { code: 'AUTH_REQUIRED' });
});
