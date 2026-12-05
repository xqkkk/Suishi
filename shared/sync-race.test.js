/**
 * 回归测试：同步进行中发生本地编辑，编辑不能被合并结果覆盖。
 *
 * 这个问题在真机上表现为「偶尔改了一下，过几秒自己变回去了」，
 * 而且只在网络往返期间正好编辑才会触发，所以用可控的假网络来稳定复现。
 */
const assert = require('assert');
const Model = require('./sync-model.js');
const Engine = require('./sync-engine.js');

let passed = 0;
let failed = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, fn) {
    return Promise.resolve()
        .then(fn)
        .then(() => { passed++; console.log(`  通过  ${name}`); })
        .catch((e) => { failed++; console.error(`  失败  ${name}\n        ${e.message}`); });
}

/** 假的 WebDAV：可以指定每次网络操作的耗时，用来制造「同步进行中」的窗口 */
function createFakeWebDav(remoteFiles, latencyMs) {
    return {
        ensureFolder: () => wait(latencyMs).then(() => true),
        list: () => wait(latencyMs).then(() =>
            Object.keys(remoteFiles).map((name) => ({ name, etag: 'etag-' + name, size: remoteFiles[name].length }))
        ),
        get: (name) => wait(latencyMs).then(() => ({
            status: 200, content: remoteFiles[name], etag: 'etag-' + name
        })),
        put: (name, content) => wait(latencyMs).then(() => {
            remoteFiles[name] = content;
            return { etag: 'etag-' + name };
        }),
        remove: (name) => wait(latencyMs).then(() => { delete remoteFiles[name]; return true; })
    };
}

function makeRemotePayload(tables, tags, timestamp) {
    return JSON.stringify({
        version: 2,
        deviceId: 'other',
        writtenAt: Date.now(),
        doc: Model.docFromLegacy(tables, tags, timestamp)
    });
}

const clone = (value) => JSON.parse(JSON.stringify(value));

function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}

/** 模拟 JSON 持久化，故意不给日记界面和引擎共享对象引用。 */
function createDiaryDevice() {
    const legacy = {
        tables: { t1: { name: '测试表', data: {}, todoData: {}, todos: [] } },
        customTags: []
    };
    const state = {
        doc: Model.docFromLegacy(legacy.tables, [], Date.now()),
        legacy: legacy,
        files: {},
        putCount: 0,
        beforeList: null,
        beforePut: null
    };
    const engine = Engine.create({
        deviceId: 'diary-test',
        webdav: {
            ensureFolder: async () => true,
            list: async () => {
                if (state.beforeList) await state.beforeList();
                return Object.keys(state.files).map((name) => ({ name, etag: state.files[name] }));
            },
            get: async (name) => ({ status: 200, content: state.files[name], etag: state.files[name] }),
            put: async (name, content) => {
                state.putCount++;
                if (state.beforePut) await state.beforePut(content);
                state.files[name] = content;
                return { etag: content };
            }
        },
        loadLocalDoc: () => clone(state.doc),
        saveLocalDoc: (doc) => { state.doc = clone(doc); },
        readLegacy: () => clone(state.legacy),
        writeLegacy: (next) => { state.legacy = clone(next); }
    });
    return {
        state,
        engine,
        uploaded: () => JSON.parse(state.files['device-diary-test.json']).doc,
        saveDiary: (id, content) => Model.saveDiaryEntry(state.doc, {
            id, date: '2026-9-29', title: '测试日记', content
        })
    };
}

(async () => {
    console.log('同步竞态回归测试\n');

    await check('同步进行中的本地编辑不会被合并结果覆盖', async () => {
        // 远端已有一张表，本地也有同一张表但内容较旧
        const remote = {
            'device-other.json': makeRemotePayload({
                t1: { name: '主表', data: { '2025-01-01': { color: 'red', text: '远端内容' } }, todoData: {}, todos: [] }
            }, [], 1000)
        };

        const local = {
            doc: Model.createEmptyDoc(),
            legacy: { tables: { t1: { name: '主表', data: {}, todoData: {}, todos: [] } }, customTags: [] }
        };

        const engine = Engine.create({
            webdav: createFakeWebDav(remote, 250),
            deviceId: 'me',
            loadLocalDoc: () => local.doc,
            saveLocalDoc: (doc) => { local.doc = doc; },
            readLegacy: () => JSON.parse(JSON.stringify(local.legacy)),
            writeLegacy: (legacy) => { local.legacy = legacy; }
        });

        // 启动一轮同步，不等它完成
        const syncing = engine.start();

        // 在网络往返途中插入一次本地编辑，模拟用户正好这时点了格子
        await wait(300);
        local.legacy.tables.t1.data['2025-06-15'] = { color: 'green', text: '同步途中写的' };

        await syncing;
        engine.stop();

        assert.ok(
            local.legacy.tables.t1.data['2025-06-15'],
            '同步途中做的编辑被合并结果覆盖掉了'
        );
        assert.strictEqual(local.legacy.tables.t1.data['2025-06-15'].text, '同步途中写的');
        // 远端内容也应该正常合并进来
        assert.strictEqual(local.legacy.tables.t1.data['2025-01-01'].text, '远端内容');
    });

    await check('同步途中的编辑最终会被上传', async () => {
        const remote = {
            'device-other.json': makeRemotePayload({
                t1: { name: '主表', data: {}, todoData: {}, todos: [] }
            }, [], 1000)
        };

        const local = {
            doc: Model.createEmptyDoc(),
            legacy: { tables: { t1: { name: '主表', data: {}, todoData: {}, todos: [] } }, customTags: [] }
        };

        const engine = Engine.create({
            webdav: createFakeWebDav(remote, 200),
            deviceId: 'me',
            loadLocalDoc: () => local.doc,
            saveLocalDoc: (doc) => { local.doc = doc; },
            readLegacy: () => JSON.parse(JSON.stringify(local.legacy)),
            writeLegacy: (legacy) => { local.legacy = legacy; }
        });

        const syncing = engine.start();
        await wait(250);
        local.legacy.tables.t1.data['2025-07-07'] = { color: 'blue', text: '要传上去的' };
        await syncing;

        await engine.syncNow();
        engine.stop();

        const uploaded = remote['device-me.json'];
        assert.ok(uploaded, '本机文件没有被上传');
        const doc = JSON.parse(uploaded).doc;
        assert.ok(
            doc.tables.t1.days['2025-07-07'],
            '同步途中的编辑没有出现在上传的文件里'
        );
    });

    await check('删除操作在同步途中同样不会丢', async () => {
        const remote = {
            'device-other.json': makeRemotePayload({
                t1: {
                    name: '主表', data: {}, todoData: {},
                    todos: [{ id: 'todo_keep', text: '保留', done: false }, { id: 'todo_del', text: '要删的', done: false }]
                }
            }, [], 1000)
        };

        const local = {
            doc: Model.createEmptyDoc(),
            legacy: {
                tables: {
                    t1: {
                        name: '主表', data: {}, todoData: {},
                        todos: [{ id: 'todo_keep', text: '保留', done: false }, { id: 'todo_del', text: '要删的', done: false }]
                    }
                },
                customTags: []
            }
        };

        const engine = Engine.create({
            webdav: createFakeWebDav(remote, 220),
            deviceId: 'me',
            loadLocalDoc: () => local.doc,
            saveLocalDoc: (doc) => { local.doc = doc; },
            readLegacy: () => JSON.parse(JSON.stringify(local.legacy)),
            writeLegacy: (legacy) => { local.legacy = legacy; }
        });

        await engine.start();

        // 第二轮同步途中删掉一条
        const syncing = engine.syncNow();
        await wait(250);
        local.legacy.tables.t1.todos = local.legacy.tables.t1.todos.filter((t) => t.id !== 'todo_del');
        await syncing;
        await engine.syncNow();
        engine.stop();

        const ids = local.legacy.tables.t1.todos.map((t) => t.id);
        assert.deepStrictEqual(ids, ['todo_keep'], '同步途中的删除被撤销了，实际剩下：' + JSON.stringify(ids));
    });

    await check('只修改日记也会通知上传，内容未变时不重复上传', async () => {
        const device = createDiaryDevice();
        try {
            await device.engine.start();
            const initialPuts = device.state.putCount;
            device.saveDiary('diary-local', '本地修改');
            device.engine.notifyLocalChange();
            await wait(Engine.PUSH_DEBOUNCE_MS + 100);

            assert.strictEqual(device.uploaded().diary.entries['diary-local'].content, '本地修改');
            assert.strictEqual(device.state.putCount, initialPuts + 1);
            await device.engine.syncNow();
            assert.strictEqual(device.state.putCount, initialPuts + 1, '无变化的强制拉取不应重复上传');
        } finally {
            device.engine.stop();
        }
    });

    await check('网络拉取期间修改日记会与远端条目一起保留并上传', async () => {
        const device = createDiaryDevice();
        const started = deferred();
        const release = deferred();
        try {
            await device.engine.start();
            const remoteDoc = clone(device.state.doc);
            Model.saveDiaryEntry(remoteDoc, {
                id: 'diary-remote', date: '2026-9-29', title: '远端日记', content: '远端修改'
            });
            device.state.files['device-other.json'] = JSON.stringify({ doc: remoteDoc });
            device.state.beforeList = () => { started.resolve(); return release.promise; };
            const syncing = device.engine.syncNow();
            await started.promise;
            device.saveDiary('diary-local', '拉取途中写入');
            device.engine.notifyLocalChange();
            release.resolve();
            await syncing;

            const entries = device.uploaded().diary.entries;
            assert.strictEqual(entries['diary-local'].content, '拉取途中写入');
            assert.strictEqual(entries['diary-remote'].content, '远端修改');
            assert.strictEqual(device.state.doc.diary.entries['diary-local'].content, '拉取途中写入');
        } finally {
            release.resolve();
            device.engine.stop();
        }
    });

    await check('日记删除墓碑保留，旧持久化副本不会覆盖较新远端日记', async () => {
        const device = createDiaryDevice();
        try {
            device.saveDiary('diary-delete', '稍后删除');
            device.saveDiary('diary-update', '旧内容');
            await device.engine.start();
            const staleDoc = clone(device.state.doc);
            const remoteDoc = clone(staleDoc);
            Model.saveDiaryEntry(remoteDoc, {
                id: 'diary-update', date: '2026-9-29', title: '测试日记', content: '较新远端内容'
            });
            device.state.files['device-other.json'] = JSON.stringify({ doc: remoteDoc });
            await device.engine.syncNow();

            // 模拟仍持有旧对象的日记编辑器保存删除，其余条目仍为旧快照。
            Model.deleteDiaryEntry(staleDoc, 'diary-delete');
            device.state.doc = staleDoc;
            device.engine.notifyLocalChange();
            await device.engine.syncNow();

            const entries = device.uploaded().diary.entries;
            assert.strictEqual(entries['diary-delete'].deleted, true);
            assert.strictEqual(entries['diary-update'].content, '较新远端内容');
            assert.strictEqual(device.state.doc.diary.entries['diary-delete'].deleted, true);
        } finally {
            device.engine.stop();
        }
    });

    await check('日记上传在途时再次修改不会并发覆盖同一设备文件', async () => {
        const device = createDiaryDevice();
        const started = deferred();
        const release = deferred();
        let activePuts = 0;
        let maxActivePuts = 0;
        try {
            await device.engine.start();
            let holdFirst = true;
            device.state.beforePut = async () => {
                activePuts++;
                maxActivePuts = Math.max(maxActivePuts, activePuts);
                if (holdFirst) {
                    holdFirst = false;
                    started.resolve();
                    await release.promise;
                }
                activePuts--;
            };
            device.saveDiary('diary-local', '第一版');
            const syncing = device.engine.syncNow();
            await started.promise;
            device.saveDiary('diary-local', '第二版');
            device.engine.notifyLocalChange();
            await wait(Engine.PUSH_DEBOUNCE_MS + 100);
            assert.strictEqual(maxActivePuts, 1, '同一设备文件存在并行 PUT');
            release.resolve();
            await syncing;
            await device.engine.syncNow();

            assert.strictEqual(device.uploaded().diary.entries['diary-local'].content, '第二版');
            assert.strictEqual(maxActivePuts, 1);
        } finally {
            release.resolve();
            device.engine.stop();
        }
    });

    console.log(`\n${passed}/${passed + failed} 项通过`);
    process.exit(failed === 0 ? 0 : 1);
})();
