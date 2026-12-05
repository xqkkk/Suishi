/**
 * 同步引擎的端到端测试：模拟三台设备，走真实的坚果云 WebDAV。
 * 运行：node shared/sync-engine.test.js
 * 用独立的测试目录，不会碰到正式数据。
 */
const assert = require('assert');
const Model = require('./sync-model.js');
const WebDAV = require('./webdav-client.js');
const Engine = require('./sync-engine.js');
const Account = require('./sync-account.js').ACCOUNT;

const CREDENTIALS = {
    username: Account.username,
    password: Account.password,
    folder: 'CalendarSyncTest'
};

const transport = WebDAV.createNodeTransport(require);

/** 造一台模拟设备：内存存储 + 真实网络 */
function createDevice(name, initialTables, initialTags) {
    const state = {
        doc: Model.createEmptyDoc(),
        legacy: { tables: initialTables || {}, customTags: initialTags || [] }
    };

    const engine = Engine.create({
        webdav: WebDAV.create(Object.assign({ transport: transport }, CREDENTIALS)),
        deviceId: name,
        loadLocalDoc: () => state.doc,
        saveLocalDoc: (doc) => { state.doc = doc; },
        readLegacy: () => JSON.parse(JSON.stringify(state.legacy)),
        writeLegacy: (legacy) => { state.legacy = legacy; },
        log: (msg) => { if (process.env.VERBOSE) console.log(`    [${name}] ${msg}`); }
    });

    return { name, state, engine };
}

const dayCell = (text, color) => ({ color: color || '', text: text });

async function cleanup() {
    const client = WebDAV.create(Object.assign({ transport }, CREDENTIALS));
    try {
        const files = await client.list();
        for (const f of files) await client.remove(f.name);
    } catch (e) { /* 目录不存在就算了 */ }
}

async function main() {
    let passed = 0;
    let failed = 0;
    const check = (name, fn) => {
        try { fn(); passed++; console.log(`  通过  ${name}`); }
        catch (e) { failed++; console.error(`  失败  ${name}\n        ${e.message}`); }
    };

    console.log('清理测试目录...');
    await cleanup();

    // --- 场景 1：台式机先有数据，手机是空的 -------------------------
    console.log('\n场景1：新设备首次同步应拉到全部历史数据');
    const pc1 = createDevice('pc1', {
        t1: { name: '主表', data: { '2025-01-01': dayCell('元旦', 'red') }, todoData: {}, todos: [{ id: 'todo_1', text: '买菜', done: false }] }
    }, ['标签A']);

    await pc1.engine.start();

    const phone = createDevice('phone', {}, []);
    await phone.engine.start();

    check('手机拉到了台式机的日期内容', () => {
        assert.strictEqual(phone.state.legacy.tables.t1.data['2025-01-01'].text, '元旦');
    });
    check('手机拉到了台式机的待办', () => {
        assert.strictEqual(phone.state.legacy.tables.t1.todos[0].text, '买菜');
    });
    check('手机拉到了标签', () => {
        assert.deepStrictEqual(phone.state.legacy.customTags, ['标签A']);
    });

    // --- 场景 2：两端并发改不同内容 ---------------------------------
    console.log('\n场景2：两端同时改不同内容，都要保住');
    pc1.state.legacy.tables.t1.data['2025-02-01'] = dayCell('台式机写的', 'blue');
    phone.state.legacy.tables.t1.data['2025-03-01'] = dayCell('手机写的', 'green');

    await pc1.engine.syncNow();
    await phone.engine.syncNow();
    await pc1.engine.syncNow();

    check('台式机能看到手机的改动', () => {
        assert.strictEqual(pc1.state.legacy.tables.t1.data['2025-03-01'].text, '手机写的');
    });
    check('手机能看到台式机的改动', () => {
        assert.strictEqual(phone.state.legacy.tables.t1.data['2025-02-01'].text, '台式机写的');
    });

    // --- 场景 3：第三台设备加入 -------------------------------------
    console.log('\n场景3：第三台设备加入，应拿到前两台的全部内容');
    const pc2 = createDevice('pc2', {}, []);
    await pc2.engine.start();

    check('笔记本拿到了全部三条日期内容', () => {
        const data = pc2.state.legacy.tables.t1.data;
        assert.strictEqual(data['2025-01-01'].text, '元旦');
        assert.strictEqual(data['2025-02-01'].text, '台式机写的');
        assert.strictEqual(data['2025-03-01'].text, '手机写的');
    });

    // --- 场景 4：删除要传播，不能被复活 -----------------------------
    console.log('\n场景4：手机删掉一条待办，其它设备不能把它复活');
    phone.state.legacy.tables.t1.todos = [];
    await phone.engine.syncNow();
    await pc1.engine.syncNow();
    await pc2.engine.syncNow();
    // 再来一轮，检查删除不会被别人的旧副本顶回来
    await phone.engine.syncNow();
    await pc1.engine.syncNow();

    check('台式机上待办已删除', () => {
        assert.strictEqual(pc1.state.legacy.tables.t1.todos.length, 0);
    });
    check('笔记本上待办已删除', () => {
        assert.strictEqual(pc2.state.legacy.tables.t1.todos.length, 0);
    });
    check('手机上待办没有被复活', () => {
        assert.strictEqual(phone.state.legacy.tables.t1.todos.length, 0);
    });

    // --- 场景 5：同一格子并发改，晚的赢且三端一致 -------------------
    console.log('\n场景5：三端改同一个格子，最终必须收敛到同一个值');
    pc1.state.legacy.tables.t1.data['2025-01-01'] = dayCell('台式机改的', 'red');
    await pc1.engine.syncNow();
    await new Promise((r) => setTimeout(r, 50));
    phone.state.legacy.tables.t1.data['2025-01-01'] = dayCell('手机最后改的', 'yellow');
    await phone.engine.syncNow();

    await pc1.engine.syncNow();
    await pc2.engine.syncNow();
    await phone.engine.syncNow();

    check('三端收敛到同一个值', () => {
        const a = pc1.state.legacy.tables.t1.data['2025-01-01'].text;
        const b = pc2.state.legacy.tables.t1.data['2025-01-01'].text;
        const c = phone.state.legacy.tables.t1.data['2025-01-01'].text;
        assert.strictEqual(a, b, `台式机=${a} 笔记本=${b} 不一致`);
        assert.strictEqual(b, c, `笔记本=${b} 手机=${c} 不一致`);
        assert.strictEqual(a, '手机最后改的', `应该是后改的赢，实际=${a}`);
    });

    // --- 场景 6：不该有多余上传 -------------------------------------
    console.log('\n场景6：没有改动时不应该反复上传（省配额）');
    const client = WebDAV.create(Object.assign({ transport }, CREDENTIALS));
    const before = await client.list();
    const beforeEtags = before.map((f) => f.name + '=' + f.etag).sort().join(',');

    await pc1.engine.syncNow();
    await phone.engine.syncNow();
    await pc2.engine.syncNow();

    const after = await client.list();
    const afterEtags = after.map((f) => f.name + '=' + f.etag).sort().join(',');
    check('空转同步没有产生新的上传', () => {
        assert.strictEqual(afterEtags, beforeEtags, '内容没变却重新上传了');
    });

    check('设备文件数量正确（每端一个）', () => {
        assert.strictEqual(after.length, 3, `实际有 ${after.length} 个文件：${after.map((f) => f.name)}`);
    });

    [pc1, phone, pc2].forEach((d) => d.engine.stop());

    console.log('\n清理测试目录...');
    await cleanup();

    console.log(`\n${passed}/${passed + failed} 项通过`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((e) => { console.error('测试异常终止：', e); process.exitCode = 1; });
