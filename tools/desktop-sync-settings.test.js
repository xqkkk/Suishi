'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Settings = require('../shared/desktop-sync-settings'), Policy = require('../shared/sync-policy');
const base = { enabled: true, baseUrl: 'https://dav.example.invalid/dav/', folder: 'CalendarSync', username: 'synthetic@example.invalid', password: 'SYNTHETIC_SECRET_ONLY', syncPreset: 'quiet', syncPolicyVersion: 1 };
function fixture(t, config = base, extra = {}) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-sync-settings-')), requests = [];
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const filename = path.join(dataDir, 'sync-config.json'); if (config) fs.writeFileSync(filename, JSON.stringify(config));
    const service = Settings.create({ dataDir, transport: async request => { requests.push(request); return { status: 207, headers: {}, body: '<multistatus />' }; }, ...extra });
    return { service, requests, filename, dataDir, read: () => JSON.parse(fs.readFileSync(filename, 'utf8')) };
}
test('未配置可显示空表单，缺账号密码不探查，不回传原密码', async t => {
    const h = fixture(t, null); assert.equal(h.service.get().hasPassword, false); assert.equal(h.service.get().enabled, false);
    assert.equal((await h.service.test({})).status, 'error'); assert.equal(h.requests.length, 0);
    const existing = fixture(t); const publicValue = existing.service.get(); assert.equal(publicValue.hasPassword, true);
    assert.equal(JSON.stringify(publicValue).includes(base.password), false); assert.equal(Object.hasOwn(publicValue, 'password'), false);
});
test('只读连接测试发 PROPFIND，不写配置、不创建目录、不泄露认证内容', async t => {
    const h = fixture(t); const before = fs.readFileSync(h.filename, 'utf8');
    const result = await h.service.test({ password: '' }); assert.equal(result.status, 'ok');
    assert.deepEqual(h.requests.map(r => r.method), ['PROPFIND']); assert.equal(fs.readFileSync(h.filename, 'utf8'), before);
    assert.equal(fs.existsSync(path.join(h.dataDir, '_merge_backup')), false); assert.equal(JSON.stringify(result).includes(base.password), false);
});
test('保存空密码保留现有应用密码、当前频率、原配置备份及严格文件权限', async t => {
    const h = fixture(t); const original = fs.readFileSync(h.filename, 'utf8');
    const result = await h.service.save({ enabled: true, folder: 'Chronicle', password: '' }); assert.equal(result.status, 'saved');
    assert.equal(h.read().password, base.password); assert.equal(h.read().folder, 'Chronicle'); assert.equal(h.read().syncPreset, 'quiet');
    assert.equal(h.read().activeInterval, 90000); assert.equal(fs.statSync(h.filename).mode & 0o777, 0o600);
    const directory = path.join(h.dataDir, '_merge_backup/sync-settings'), files = fs.readdirSync(directory); assert.equal(files.length, 1);
    assert.equal(fs.readFileSync(path.join(directory, files[0]), 'utf8'), original); assert.equal(JSON.stringify(result).includes(base.password), false);
});
test('失败的服务器/认证/证书修改不覆盖当前配置，不把原异常中的密码送至界面', async t => {
    for (const status of [401, 404, 500]) {
        const h = fixture(t, base, { transport: async () => ({ status, body: base.password }) });
        const before = fs.readFileSync(h.filename, 'utf8'), result = await h.service.save({ enabled: true, password: 'NEW_FAKE' });
        assert.equal(result.status, 'error'); assert.equal(fs.readFileSync(h.filename, 'utf8'), before); assert.equal(JSON.stringify(result).includes(base.password), false);
    }
    const h = fixture(t, base, { transport: async () => { const e = new Error(base.password); e.code = 'CERT_HAS_EXPIRED'; throw e; } });
    assert.match((await h.service.test({})).error, /证书/);
    assert.equal((await h.service.test({ baseUrl: 'http://dav.example.invalid/' })).status, 'error');
    assert.equal((await h.service.test({ username: 'other@example.invalid', password: '' })).status, 'error');
});
test('可停用同步而不联网；激活设置失败回滚原配置', async t => {
    const h = fixture(t); assert.equal((await h.service.save({ enabled: false, password: '' })).status, 'saved');
    assert.equal(h.requests.length, 0); assert.equal(h.read().password, base.password); assert.equal(h.read().enabled, false);
    const failing = fixture(t, base, { onSaved: () => { throw new Error('Synthetic setting failure'); } });
    const original = fs.readFileSync(failing.filename, 'utf8'); assert.equal((await failing.service.save({ enabled: false })).status, 'error');
    assert.equal(fs.readFileSync(failing.filename, 'utf8'), original);
});
test('禁用时也禁止旧密码跨服务器或账号复用，之后启用不会送到新目标', async t => {
    const h = fixture(t), original = fs.readFileSync(h.filename, 'utf8');
    for (const change of [{ baseUrl: 'https://other.example.invalid/dav/' }, { username: 'other@example.invalid' }]) {
        assert.equal((await h.service.save({ ...change, enabled: false, password: '' })).status, 'error');
        assert.equal(fs.readFileSync(h.filename, 'utf8'), original);
    }
    assert.equal(h.requests.length, 0);
    assert.equal((await h.service.save({ enabled: false, baseUrl: 'https://other.example.invalid/dav/', password: 'DIFFERENT_FAKE' })).status, 'saved');
    assert.equal(h.read().password, 'DIFFERENT_FAKE');
});
test('IPC 仅允许主窗口，返回的对象无密码', async t => {
    const h = fixture(t), handlers = new Map(), sender = {};
    Settings.register({ dataDir: h.dataDir, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, getWindow: () => ({ isDestroyed: () => false, webContents: sender }) });
    const get = handlers.get('desktop-sync-get-settings'); assert.equal((await get({ sender: {} })).status, 'error');
    const value = await get({ sender }); assert.equal(value.username, base.username); assert.equal(value.hasPassword, true); assert.equal(JSON.stringify(value).includes(base.password), false);
});
test('运行中替换配置先停止旧引擎并写回本机，之后同步与附件使用新客户端，频率不变', async t => {
    const h = fixture(t), events = [], engines = [], elements = new Map(['syncStatus', 'syncPreset', 'syncPolicySummary', 'syncOperationStatus'].map(id => [id, {}]));
    const store = new Map(); let clientNumber = 0;
    const context = { console, process: { platform: 'darwin' }, document: { hidden: false, hasFocus: () => true, addEventListener() {}, getElementById: id => elements.get(id) },
        appStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), getRevision: () => 0 },
        CalendarSyncModel: {}, CalendarSyncPolicy: Policy, CalendarWebDAV: { createNodeTransport() {}, create: config => ({ number: ++clientNumber, folder: config.folder }) },
        CalendarSyncEngine: { create: config => { const engine = { config, start: async () => events.push('start:' + config.webdav.number), stop: () => events.push('stop:' + config.webdav.number), flushLocal: async () => events.push('flush:' + config.webdav.number), setMode() {}, setPolicy() {}, notifyLocalChange() {} }; engines.push(engine); return engine; } },
        require: name => name === 'electron' ? { ipcRenderer: { sendSync: key => key === 'get-data-dir' ? h.dataDir : key === 'get-cloud-sync-enabled' ? true : '', on() {} } } : require(name), addEventListener() {} };
    context.window = context; vm.createContext(context); vm.runInContext(fs.readFileSync(path.join(__dirname, '../scripts/sync-desktop.js'), 'utf8'), context);
    await context.ChronicleDesktopSync.reload(); const first = context.calendarWebdav;
    await h.service.save({ enabled: true, folder: 'NewFolder' }); await context.ChronicleDesktopSync.reload();
    assert.deepEqual(events, ['start:1', 'stop:1', 'flush:1', 'start:2']); assert.notEqual(context.calendarWebdav, first);
    assert.equal(context.calendarWebdav.folder, 'NewFolder'); assert.equal(engines[1].config.activeInterval, 90000);
    assert.equal(context.calendarSyncEngine, engines[1]);
});

// 内置账号补齐：只用合成账号，验证首次运行、从未填写、已有账号/其他服务器/损坏文件四种情况。
const synthetic = { ACCOUNT: { baseUrl: 'https://dav.jianguoyun.com/dav', folder: 'CalendarSync', username: 'builtin@example.invalid', password: 'BUILTIN_SYNTHETIC_ONLY' } };
synthetic.apply = config => { const text = v => typeof v === 'string' ? v.trim() : ''; const c = config || {};
    if (text(c.username) || text(c.password)) return { config: c, changed: false };
    if (text(c.baseUrl) && new URL(c.baseUrl).origin !== 'https://dav.jianguoyun.com') return { config: c, changed: false };
    return { config: { ...c, enabled: true, baseUrl: text(c.baseUrl) || synthetic.ACCOUNT.baseUrl, folder: text(c.folder) || 'CalendarSync', username: synthetic.ACCOUNT.username, password: synthetic.ACCOUNT.password }, changed: true }; };
test('首次运行写入内置账号：启用、均衡频率、0600 权限、无临时文件', t => {
    const h = fixture(t, null); assert.equal(Settings.seedBuiltinAccount({ dataDir: h.dataDir, account: synthetic }).status, 'seeded');
    const saved = h.read(); assert.equal(saved.enabled, true); assert.equal(saved.username, 'builtin@example.invalid'); assert.equal(saved.password, 'BUILTIN_SYNTHETIC_ONLY');
    assert.equal(saved.folder, 'CalendarSync'); assert.equal(saved.syncPreset, 'balanced'); assert.equal(fs.statSync(h.filename).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(h.dataDir), ['sync-config.json']); assert.equal(h.service.get().hasPassword, true);
});
test('从未填写账号的旧配置补齐账号并保留原频率，原文件先备份', t => {
    const old = { enabled: false, baseUrl: 'https://dav.jianguoyun.com/dav', folder: 'CalendarSync', username: '', password: '', syncPreset: 'quiet', syncPolicyVersion: 1 };
    const h = fixture(t, old); const original = fs.readFileSync(h.filename, 'utf8');
    assert.equal(Settings.seedBuiltinAccount({ dataDir: h.dataDir, account: synthetic }).status, 'seeded');
    assert.equal(h.read().enabled, true); assert.equal(h.read().syncPreset, 'quiet'); assert.equal(h.read().username, 'builtin@example.invalid');
    const directory = path.join(h.dataDir, '_merge_backup/sync-settings'); assert.equal(fs.readFileSync(path.join(directory, fs.readdirSync(directory)[0]), 'utf8'), original);
});
test('已有账号、其他服务器或无法解析的配置原样保留', t => {
    for (const config of [base, { ...base, username: '', password: '', baseUrl: 'https://dav.example.invalid/dav/' }]) {
        const h = fixture(t, config); const before = fs.readFileSync(h.filename, 'utf8');
        assert.equal(Settings.seedBuiltinAccount({ dataDir: h.dataDir, account: synthetic }).status, 'unchanged'); assert.equal(fs.readFileSync(h.filename, 'utf8'), before);
        assert.equal(fs.existsSync(path.join(h.dataDir, '_merge_backup')), false);
    }
    const broken = fixture(t, null); fs.writeFileSync(broken.filename, '{broken');
    assert.equal(Settings.seedBuiltinAccount({ dataDir: broken.dataDir, account: synthetic }).status, 'kept'); assert.equal(fs.readFileSync(broken.filename, 'utf8'), '{broken');
});
test('共享内置账号模块只补从未填写账号的配置', () => {
    const Account = require('../shared/sync-account');
    assert.equal(Account.apply({ username: 'kept@example.invalid', password: 'kept' }).changed, false);
    assert.equal(Account.apply({ baseUrl: 'https://dav.example.invalid/dav' }).changed, false);
    const filled = Account.apply({ enabled: false, username: ' ', password: '' }); assert.equal(filled.changed, true); assert.equal(filled.config.enabled, true);
    assert.equal(typeof filled.config.username, 'string'); assert.ok(filled.config.username.length > 0 && filled.config.password.length > 0);
    assert.equal(Object.isFrozen(Account.ACCOUNT), true);
});
test('主进程只在正式打包且无测试/数据目录变量时补齐账号', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const guard = /if \(app\.isPackaged && !isTestRun && process\.env\.CALENDAR_DISABLE_SYNC !== '1' && !process\.env\.CALENDAR_DATA_DIR\) \{\s*try \{ require\('\.\/shared\/desktop-sync-settings'\)\.seedBuiltinAccount\(\{ dataDir: applicationDir \}\); \}/;
    assert.match(source, guard); assert.ok(source.indexOf('seedBuiltinAccount') < source.indexOf("require('./shared/desktop-memo-runtime')"));
});
