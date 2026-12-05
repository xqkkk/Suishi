'use strict';
// 同步到坚果云以外的 WebDAV 服务：套餐是否适用、图片专项预算、电脑端按服务器区分的提示文字。
// 全部是合成数据与假的传输层，不联网；坚果云地址只当作字符串比较，不会发出请求。
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Plan = require('../shared/sync-plan');
const Media = require('../shared/media-store');
const Model = require('../shared/sync-model');
const Settings = require('../shared/desktop-sync-settings');

test('套餐只适用于坚果云：没填服务器按坚果云算；其他服务器、仿冒域名、本机地址和无效地址都不套用', () => {
    for (const url of ['', '  ', null, undefined, 'https://dav.jianguoyun.com/dav', 'https://dav.jianguoyun.com/dav/', 'https://DAV.JIANGUOYUN.COM/dav', 'https://jianguoyun.com/dav']) assert.equal(Plan.appliesTo(url), true, String(url));
    for (const url of ['https://nas.example.invalid/remote.php/dav', 'https://evil-jianguoyun.com/dav', 'https://dav.jianguoyun.com.example.invalid/dav', 'http://127.0.0.1:8080/dav', 'not a url']) assert.equal(Plan.appliesTo(url), false, url);
});

function memory() { const files = new Map(); return { files, has: async n => files.has(n), write: async (n, b) => files.set(n, Buffer.from(b)), readBase64: async n => files.has(n) ? files.get(n).toString('base64') : null, list: async () => [...files.keys()], remove: async n => files.delete(n), url: async n => 'memory://' + n }; }
function remote() { const files = new Map(); return { files, ensureSubFolder: async () => {}, putMedia: async (name, base64) => { files.set(name, base64); return {}; }, getMedia: async name => files.get(name) || null }; }
// 本周期已上传 900 MB（超过 800 MB 的图片专项预算），记在合成同步文档里。
function usedDoc() { const doc = Model.createEmptyDoc(); Model.recordUpload(doc, 'synthetic-device', 900 * 1024 * 1024); return doc; }

test('图片专项预算只在坚果云时生效：其他服务器不设上限、照常上传；判断出错时按预算算', async t => {
    const doc = usedDoc();
    assert(Model.uploadUsage(doc) > Media.UPLOAD_BUDGET_BYTES, '合成用量应超过预算');
    async function attempt(budgetApplies) {
        const cloud = remote(), store = Media.create({ storage: memory(), webdav: cloud, autoFlush: false, model: Model, getSyncDoc: () => doc, budgetApplies });
        t.after(() => store.dispose());
        await store.addAttachment(Buffer.from('synthetic attachment bytes'), { name: 'note.txt', mime: 'text/plain' });
        return { result: await store.flushUploads(), cloud, store };
    }
    const nutstore = await attempt(() => true);
    assert.equal(nutstore.result.因流量暂停, 1); assert.equal(nutstore.cloud.files.size, 0); assert.equal(nutstore.store.budgetLeft(), 0); assert.equal(nutstore.store.budgetTotal(), Media.UPLOAD_BUDGET_BYTES);
    const other = await attempt(() => false);
    assert.equal(other.result.因流量暂停, 0); assert.equal(other.result.已上传, 1); assert.equal(other.cloud.files.size, 1);
    assert.equal(other.store.budgetTotal(), Infinity); assert.equal(other.store.budgetLeft(), Infinity);
    const broken = await attempt(() => { throw new Error('synthetic failure'); });
    assert.equal(broken.result.因流量暂停, 1, '判断出错时保守地按预算算'); assert.equal(broken.cloud.files.size, 0);
    const legacy = await attempt(undefined);
    assert.equal(legacy.result.因流量暂停, 1, '没提供判断时与原来一样按预算算');
});

function desktop(t, config, status = 207) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-sync-server-')), requests = [];
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    if (config) fs.writeFileSync(path.join(dataDir, 'sync-config.json'), JSON.stringify(config));
    const service = Settings.create({ dataDir, transport: async request => { requests.push(new URL(request.url).origin); return { status, headers: {}, body: '<multistatus />' }; } });
    return { service, requests, read: () => JSON.parse(fs.readFileSync(path.join(dataDir, 'sync-config.json'), 'utf8')) };
}

test('电脑端：其他 WebDAV 服务的提示不写“坚果云”，坚果云仍用原来的说法；只访问填写的服务器', async t => {
    const other = { baseUrl: 'https://nas.example.invalid/remote.php/dav/', folder: 'CalendarSync' };
    let h = desktop(t, null);
    assert.equal((await h.service.test({ ...other, username: '', password: 'SYNTHETIC_ONLY' })).error, '请填写账号。');
    assert.equal((await h.service.test({ ...other, username: 'synthetic', password: '' })).error, '请填写密码。');
    assert.equal(h.requests.length, 0, '缺账号或密码时不发请求');
    h = desktop(t, null, 401);
    assert.equal((await h.service.test({ ...other, username: 'synthetic', password: 'SYNTHETIC_ONLY' })).error, '认证失败，请检查账号和密码。');
    assert.deepEqual(h.requests, ['https://nas.example.invalid']);
    // 坚果云地址只当字符串用：传输层是假的，不会联网。
    const nutstore = { baseUrl: 'https://dav.jianguoyun.com/dav/', folder: 'CalendarSync' };
    h = desktop(t, null);
    assert.equal((await h.service.test({ ...nutstore, username: '', password: 'SYNTHETIC_ONLY' })).error, '请填写坚果云账号。');
    h = desktop(t, null, 403);
    assert.equal((await h.service.test({ ...nutstore, username: 'synthetic', password: 'SYNTHETIC_ONLY' })).error, '认证失败，请检查坚果云账号和应用密码。');
});

test('电脑端：保存到其他 WebDAV 服务后配置原样记下地址；换回坚果云不重填密码会被拒绝且不改文件', async t => {
    const h = desktop(t, null);
    const saved = await h.service.save({ enabled: true, baseUrl: 'https://nas.example.invalid/remote.php/dav', folder: 'CalendarSync', username: 'synthetic', password: 'SYNTHETIC_ONLY' });
    assert.equal(saved.status, 'saved'); assert.equal(h.read().baseUrl, 'https://nas.example.invalid/remote.php/dav/'); assert.equal(Plan.appliesTo(h.read().baseUrl), false);
    const before = JSON.stringify(h.read());
    const refused = await h.service.save({ enabled: true, baseUrl: 'https://dav.jianguoyun.com/dav/', password: '' });
    assert.equal(refused.status, 'error'); assert.equal(refused.error, '更换服务器或账号时，请重新填写应用密码。'); assert.equal(JSON.stringify(h.read()), before);
    assert.deepEqual(h.requests, ['https://nas.example.invalid'], '被拒绝时不向新服务器发请求');
});
