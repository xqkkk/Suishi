/**
 * 图片同步测试：内容哈希、原图 + 缩略图两份、上传下载、去重、流量统计。
 * 走真实坚果云，用独立的测试目录。
 * 运行：node shared/media.test.js
 */
const assert = require('assert');
const crypto = require('crypto');
const WebDAV = require('./webdav-client.js');
const MediaStore = require('./media-store.js');
const Model = require('./sync-model.js');
const Account = require('./sync-account.js').ACCOUNT;

const CRED = {
    username: Account.username,
    password: Account.password,
    folder: 'CalendarMediaTest'
};

const transport = WebDAV.createNodeTransport(require);
const webdav = WebDAV.create(Object.assign({ transport }, CRED));

/** 内存版本的本地存储，用来在 Node 里跑通逻辑 */
function memoryStorage() {
    const files = {};
    return {
        _files: files,
        has: (name) => Promise.resolve(Object.prototype.hasOwnProperty.call(files, name)),
        write: (name, bytes) => { files[name] = Buffer.from(bytes); return Promise.resolve(); },
        readBase64: (name) => Promise.resolve(files[name] ? files[name].toString('base64') : null),
        url: (name) => Promise.resolve('memory://' + name),
        list: () => Promise.resolve(Object.keys(files)),
        remove: (name) => { delete files[name]; return Promise.resolve(); }
    };
}

function fakeImage(seed) {
    return Buffer.from('FAKE-JPEG-' + seed + '-' + 'x'.repeat(200));
}

let passed = 0;
let failed = 0;
async function check(name, fn) {
    try { await fn(); passed++; console.log(`  通过  ${name}`); }
    catch (e) { failed++; console.error(`  失败  ${name}\n        ${e.message}`); }
}

async function cleanup() {
    try {
        await webdav.ensureFolder();
        for (const f of await webdav.list({ all: true })) await webdav.removePath(f.name);
        for (const f of await webdav.list({ sub: 'media', all: true })) {
            await webdav.removePath('media/' + f.name);
        }
    } catch (e) { /* 首次运行时目录还不存在 */ }
}

(async () => {
    console.log('清理测试目录…\n');
    await cleanup();

    const storage = memoryStorage();
    const store = MediaStore.create({ storage, webdav, log: () => {} });

    const bytes = fakeImage('a');
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    const id = 'img_' + hash.slice(0, 16);

    await check('内容哈希算法与实现一致', async () => {
        assert.strictEqual(await MediaStore.hashBytes(bytes), hash);
    });

    await check('上传图片到云端', async () => {
        await storage.write(store.fileName(id), bytes);
        await webdav.ensureSubFolder('media');
        const result = await webdav.putMedia('media/' + id + '.b64', bytes.toString('base64'));
        assert.strictEqual(result.skipped, false);
    });

    await check('重复上传会被跳过（省流量）', async () => {
        const again = await webdav.putMedia('media/' + id + '.b64', bytes.toString('base64'));
        assert.strictEqual(again.skipped, true, '同一张图重复上传没有被跳过');
    });

    await check('下载回来的内容与原始字节完全一致', async () => {
        const base64 = await webdav.getMedia('media/' + id + '.b64');
        assert.ok(base64, '没下载到内容');
        assert.strictEqual(Buffer.from(base64, 'base64').toString(), bytes.toString());
    });

    await check('另一台设备能按 id 补齐本地缺失的图片', async () => {
        const other = memoryStorage();
        const otherStore = MediaStore.create({ storage: other, webdav, log: () => {} });
        assert.strictEqual(await other.has(store.fileName(id)), false);
        assert.strictEqual(await otherStore.ensureLocal(id), true);
        assert.strictEqual(other._files[store.fileName(id)].toString(), bytes.toString());
    });

    await check('本地已有的图片不会重复下载', async () => {
        let downloads = 0;
        const counting = Object.assign({}, webdav, {
            getMedia: (path) => { downloads++; return webdav.getMedia(path); }
        });
        const s = memoryStorage();
        await s.write(store.fileName(id), bytes);
        const st = MediaStore.create({ storage: s, webdav: counting, log: () => {} });
        await st.ensureLocal(id);
        assert.strictEqual(downloads, 0, '本地明明有却还去下载了');
    });

    await check('不存在的图片返回空而不是报错', async () => {
        assert.strictEqual(await webdav.getMedia('media/img_0000000000000000.b64'), null);
    });

    // --- 原图 + 缩略图 -------------------------------------------

    await check('缩略图的 id 由原图 id 推导', () => {
        assert.strictEqual(store.thumbId('img_abc'), 'img_abc_t');
        assert.strictEqual(store.fileName(store.thumbId('img_abc')), 'img_abc_t.jpg');
    });

    await check('列表补齐只拉缩略图，不动原图（省下载流量）', async () => {
        const thumbBytes = fakeImage('thumb-of-a');
        await webdav.putMedia('media/' + store.thumbId(id) + '.b64', thumbBytes.toString('base64'));

        const pulled = [];
        const watching = Object.assign({}, webdav, {
            getMedia: (path) => { pulled.push(path); return webdav.getMedia(path); }
        });
        const s = memoryStorage();
        const st = MediaStore.create({ storage: s, webdav: watching, log: () => {} });

        const count = await st.ensureMany([id]);
        assert.strictEqual(count, 1);
        assert.ok(pulled.some((p) => p.includes('_t')), '没有去拉缩略图');
        assert.ok(!pulled.some((p) => p === 'media/' + id + '.b64'), '不该在列表阶段就拉原图');
        assert.ok(await s.has(store.fileName(store.thumbId(id))));
        assert.strictEqual(await s.has(store.fileName(id)), false, '原图应该等点开再下');
    });

    await check('缩略图地址优先，原图地址单独取', async () => {
        const s = memoryStorage();
        const st = MediaStore.create({ storage: s, webdav, log: () => {} });

        const thumbUrl = await st.thumbUrlFor(id);
        assert.ok(thumbUrl.includes('_t'), '缩略图地址不对：' + thumbUrl);

        const fullUrl = await st.urlFor(id);
        assert.ok(fullUrl.includes(id) && !fullUrl.includes('_t'), '原图地址不对：' + fullUrl);
    });

    await check('旧数据没有缩略图时自动回退到原图', async () => {
        const legacyBytes = fakeImage('legacy');
        const legacyHash = crypto.createHash('sha256').update(legacyBytes).digest('hex');
        const legacyId = 'img_' + legacyHash.slice(0, 16);
        await webdav.putMedia('media/' + legacyId + '.b64', legacyBytes.toString('base64'));
        // 故意不传缩略图

        const s = memoryStorage();
        const st = MediaStore.create({ storage: s, webdav, log: () => {} });
        const url = await st.thumbUrlFor(legacyId);
        assert.ok(url.includes(legacyId) && !url.includes('_t'), '没有回退到原图：' + url);
    });

    await check('清理时缩略图和原图一起保住', async () => {
        const s = memoryStorage();
        await s.write('img_keep.jpg', fakeImage('k'));
        await s.write('img_keep_t.jpg', fakeImage('kt'));
        await s.write('img_drop.jpg', fakeImage('d'));
        await s.write('img_drop_t.jpg', fakeImage('dt'));
        const st = MediaStore.create({ storage: s, webdav, log: () => {} });

        const removed = await st.pruneUnused(['img_keep']);
        assert.strictEqual(removed, 2, '应该删掉 img_drop 的两个文件');
        assert.ok(await s.has('img_keep.jpg'));
        assert.ok(await s.has('img_keep_t.jpg'), '缩略图被误删了');
        assert.strictEqual(await s.has('img_drop.jpg'), false);
    });

    // --- 流量统计与保险 -------------------------------------------

    await check('上传用量按设备累计，跨设备求和', () => {
        const doc = Model.createEmptyDoc();
        Model.recordUpload(doc, 'pc-1', 10 * 1024 * 1024);
        Model.recordUpload(doc, 'pc-1', 5 * 1024 * 1024);
        Model.recordUpload(doc, 'phone', 20 * 1024 * 1024);

        assert.strictEqual(Model.uploadUsage(doc) / 1024 / 1024, 35);
    });

    // --- 计费周期（锚定真实清零日）---------------------------------

    const 天 = 24 * 60 * 60 * 1000;
    const 时刻 = (y, m, d) => new Date(y, m - 1, d, 12).getTime();

    await check('默认锚点是坚果云的真实清零日 8 月 4 日', () => {
        const doc = Model.createEmptyDoc();
        assert.strictEqual(Model.getUsageAnchor(doc), '2026-8-4');
    });

    await check('周期从锚点起每 30 天一轮', () => {
        const doc = Model.createEmptyDoc();
        const cycle = Model.currentUsageCycle(doc, 时刻(2026, 8, 10));
        assert.strictEqual(new Date(cycle.start).getDate(), 4);
        assert.strictEqual(new Date(cycle.start).getMonth() + 1, 8);
        assert.strictEqual(new Date(cycle.end).getMonth() + 1, 9);
        assert.strictEqual(new Date(cycle.end).getDate(), 3, '8/4 + 30 天应是 9/3');
    });

    await check('跨过清零日后用量归零', () => {
        const doc = Model.createEmptyDoc();
        // 本周期内传了 100MB
        Model.recordUpload(doc, 'pc-1', 100 * 1024 * 1024, 时刻(2026, 8, 10));
        assert.strictEqual(Model.uploadUsage(doc, 时刻(2026, 8, 20)) / 1024 / 1024, 100);

        // 到了下一个周期，这笔就不该再算
        assert.strictEqual(Model.uploadUsage(doc, 时刻(2026, 9, 10)), 0, '跨周期后用量没有归零');
    });

    await check('只算当前周期，上一周期的记录不计', () => {
        const doc = Model.createEmptyDoc();
        Model.recordUpload(doc, 'pc-1', 100 * 1024 * 1024, 时刻(2026, 8, 1));   // 上一周期
        Model.recordUpload(doc, 'pc-1', 7 * 1024 * 1024, 时刻(2026, 8, 10));    // 本周期

        assert.strictEqual(Model.uploadUsage(doc, 时刻(2026, 8, 20)) / 1024 / 1024, 7);
    });

    await check('能算出距离下次重置还有几天', () => {
        const doc = Model.createEmptyDoc();
        // 8/4 起算，9/3 重置
        assert.strictEqual(Model.daysUntilUsageReset(doc, 时刻(2026, 9, 1)), 2);
        assert.strictEqual(Model.daysUntilUsageReset(doc, 时刻(2026, 8, 4)), 30);
    });

    await check('锚点可以校准，周期跟着挪', () => {
        const doc = Model.createEmptyDoc();
        assert.strictEqual(Model.setUsageAnchor(doc, '2026-8-5'), true);
        assert.strictEqual(Model.getUsageAnchor(doc), '2026-8-5');

        const cycle = Model.currentUsageCycle(doc, 时刻(2026, 8, 10));
        assert.strictEqual(new Date(cycle.start).getDate(), 5, '锚点拨一天，周期起点也要跟着挪');
    });

    await check('非法的锚点会被拒绝，回退到默认值', () => {
        const doc = Model.createEmptyDoc();
        assert.strictEqual(Model.setUsageAnchor(doc, '乱写的'), false);
        assert.strictEqual(Model.getUsageAnchor(doc), '2026-8-4');
    });

    await check('锚点跟着同步走，各端算出同一个周期', () => {
        const pc = Model.createEmptyDoc();
        Model.setUsageAnchor(pc, '2026-8-6');
        const phone = Model.createEmptyDoc();

        const merged = Model.mergeDocs([phone, pc]);
        assert.strictEqual(Model.getUsageAnchor(merged), '2026-8-6', '电脑改的锚点没同步过去');

        const 手机侧 = Model.currentUsageCycle(merged, 时刻(2026, 8, 10)).start;
        const 电脑侧 = Model.currentUsageCycle(pc, 时刻(2026, 8, 10)).start;
        assert.strictEqual(手机侧, 电脑侧, '两端算出了不同的周期');
    });

    await check('两端都改过锚点时，取改得晚的那次', () => {
        const base = Model.createEmptyDoc();
        const pc = JSON.parse(JSON.stringify(base));
        Model.setUsageAnchor(pc, '2026-8-3');
        const phone = JSON.parse(JSON.stringify(base));
        Model.setUsageAnchor(phone, '2026-8-5');   // 后改的

        const merged = Model.mergeDocs([pc, phone]);
        assert.strictEqual(Model.getUsageAnchor(merged), '2026-8-5');
        // 合并顺序不能影响结果
        assert.strictEqual(Model.getUsageAnchor(Model.mergeDocs([phone, pc])), '2026-8-5');
    });

    await check('用量在多端合并时不会互相覆盖', () => {
        const base = Model.createEmptyDoc();
        const pc = JSON.parse(JSON.stringify(base));
        Model.recordUpload(pc, 'pc-1', 30 * 1024 * 1024);
        const phone = JSON.parse(JSON.stringify(base));
        Model.recordUpload(phone, 'phone', 12 * 1024 * 1024);

        const merged = Model.mergeDocs([pc, phone]);
        assert.strictEqual(Model.uploadUsage(merged) / 1024 / 1024, 42, '合并后用量应该是两端之和');
    });

    await check('用量可以手动清零（对齐真实清零日）', () => {
        const doc = Model.createEmptyDoc();
        Model.recordUpload(doc, 'pc-1', 50 * 1024 * 1024);
        Model.resetUsage(doc);
        assert.strictEqual(Model.uploadUsage(doc), 0);
    });

    await check('流量接近上限时停止上传图片，但不影响文字同步', async () => {
        const doc = Model.createEmptyDoc();
        // 直接把用量顶到预算之上
        Model.recordUpload(doc, 'pc-1', MediaStore.UPLOAD_BUDGET_BYTES + 1024);

        const s = memoryStorage();
        await s.write('img_blocked.jpg', fakeImage('blocked'));
        let uploaded = false;
        const watching = Object.assign({}, webdav, {
            putMedia: (p, b) => { uploaded = true; return webdav.putMedia(p, b); }
        });
        const st = MediaStore.create({
            storage: s, webdav: watching, model: Model,
            getSyncDoc: () => doc, log: () => {}
        });

        assert.strictEqual(st.budgetLeft(), 0, '预算应该已经用尽');

        // 手动把它挂进待传队列再 flush
        await st.ensureLocal('img_blocked').catch(() => {});
        const state = await st.flushUploads();
        assert.strictEqual(uploaded, false, '流量用尽后仍然尝试上传了图片');
        assert.ok(state.已上传 === 0);
    });

    console.log('\n清理测试目录…');
    await cleanup();
    console.log(`\n${passed}/${passed + failed} 项通过`);
    if (failed > 0) process.exitCode = 1;
})().catch((e) => { console.error('测试异常终止：', e); process.exitCode = 1; });
