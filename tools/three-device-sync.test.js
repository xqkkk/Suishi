const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../shared/sync-model');
const Engine = require('../shared/sync-engine');

const clone = (value) => JSON.parse(JSON.stringify(value));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cell = (text) => ({ color: '', text, tags: [] });
const todo = (id, text) => ({ id, text, done: false, createdAt: 1 });

/** 只读写内存，完全不使用真实配置、文件或网络。 */
function fakeWebDAVServer() {
  const files = new Map();
  let revision = 0;
  return {
    files,
    client(state) {
      function requireOnline() {
        if (!state.online) throw new Error('模拟设备离线');
      }
      return {
        async ensureFolder() { requireOnline(); return true; },
        async list() {
          requireOnline();
          return Array.from(files, ([name, entry]) => ({ name, etag: entry.etag }));
        },
        async get(name, etag) {
          requireOnline();
          const entry = files.get(name);
          if (!entry) return { status: 404 };
          if (entry.etag === etag) return { status: 304, etag };
          return { status: 200, content: entry.content, etag: entry.etag };
        },
        async put(name, content) {
          requireOnline();
          const etag = String(++revision);
          files.set(name, { content, etag });
          return { etag };
        }
      };
    }
  };
}

function createDevice(server, id, initialTables = {}) {
  const state = {
    online: true,
    doc: Model.docFromLegacy(initialTables, [], Date.now()),
    legacy: { tables: clone(initialTables), customTags: [] }
  };
  const device = {
    id,
    state,
    engine: null,
    createEngine() {
      return Engine.create({
        deviceId: id,
        webdav: server.client(state),
        // 使用真实引擎的定时轮询，测试中缩短间隔，不主动调用 syncNow 帮助收敛。
        activeInterval: 25,
        idleInterval: 25,
        loadLocalDoc: () => clone(state.doc),
        saveLocalDoc: (doc) => { state.doc = clone(doc); },
        readLegacy: () => clone(state.legacy),
        writeLegacy: (legacy) => { state.legacy = clone(legacy); }
      });
    },
    saveDiary(diaryId, content) {
      Model.saveDiaryEntry(state.doc, {
        id: diaryId, date: '2026-9-29', title: '合成测试日记', content
      });
    },
    notify() { device.engine.notifyLocalChange(); }
  };
  device.engine = device.createEngine();
  return device;
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(10);
  }
  assert.fail(message);
}

function docsConverged(devices) {
  const expected = Model.stableStringify(devices[0].state.doc);
  return devices.every((device) =>
    device.engine.status().state === 'ok' &&
    Model.stableStringify(device.state.doc) === expected &&
    Model.stableStringify(device.engine.currentDoc()) === expected
  );
}

test('Mac、Windows、Android 三端轮询收敛，离线恢复及删除均不丢失', async (t) => {
  const server = fakeWebDAVServer();
  const windows = createDevice(server, 'windows-test', {
    shared: {
      name: '合成测试日历',
      data: { '2026-9-1': cell('之后删除的日期格') },
      todoData: {},
      todos: [todo('todo-delete', '之后删除的待办'), todo('todo-keep', '保留的待办')]
    }
  });
  const mac = createDevice(server, 'mac-test');
  const android = createDevice(server, 'android-test');
  const devices = [windows, mac, android];
  t.after(() => devices.forEach((device) => device.engine.stop()));

  await windows.engine.start();
  await mac.engine.start();
  await android.engine.start();
  await waitFor(() => docsConverged(devices), '三端首次启动未收敛');

  await t.test('三端分别编辑不同日期格、待办和日记后全部保留', async () => {
    mac.state.legacy.tables.shared.data['2026-9-10'] = cell('Mac 日期格');
    mac.state.legacy.tables.shared.todos.push(todo('todo-mac', 'Mac 待办'));
    mac.saveDiary('diary-mac', 'Mac 日记');
    mac.notify();

    windows.state.legacy.tables.shared.data['2026-9-11'] = cell('Windows 日期格');
    windows.state.legacy.tables.shared.todoData['2026-9-11'] = [todo('todo-windows', 'Windows 日期待办')];
    windows.saveDiary('diary-windows', 'Windows 日记');
    windows.notify();

    android.state.legacy.tables.shared.data['2026-9-12'] = cell('Android 日期格');
    android.state.legacy.tables.shared.todos.push(todo('todo-android', 'Android 待办'));
    android.saveDiary('diary-android', 'Android 日记');
    android.notify();

    await waitFor(() => docsConverged(devices) && devices.every((device) =>
      Object.keys(device.state.doc.diary.entries).length === 3 &&
      Object.keys(device.state.legacy.tables.shared.data).length === 4
    ), '三端分别编辑后未收敛');

    for (const device of devices) {
      const table = device.state.legacy.tables.shared;
      assert.strictEqual(table.data['2026-9-10'].text, 'Mac 日期格');
      assert.strictEqual(table.data['2026-9-11'].text, 'Windows 日期格');
      assert.strictEqual(table.data['2026-9-12'].text, 'Android 日期格');
      assert.deepEqual(table.todos.map((item) => item.id).sort(),
        ['todo-android', 'todo-delete', 'todo-keep', 'todo-mac']);
      assert.strictEqual(table.todoData['2026-9-11'][0].id, 'todo-windows');
      assert.strictEqual(device.state.doc.diary.entries['diary-mac'].content, 'Mac 日记');
      assert.strictEqual(device.state.doc.diary.entries['diary-windows'].content, 'Windows 日记');
      assert.strictEqual(device.state.doc.diary.entries['diary-android'].content, 'Android 日记');
    }
    assert.deepEqual(Array.from(server.files.keys()).sort(),
      ['device-android-test.json', 'device-mac-test.json', 'device-windows-test.json']);
  });

  await t.test('Android 离线修改落到独立存储，其他两端继续编辑和删除', async () => {
    android.state.online = false;
    await waitFor(() => android.engine.status().state === 'error', '未模拟出 Android 离线错误');

    android.state.legacy.tables.shared.data['2026-9-12'] = cell('Android 离线修改日期格');
    android.state.legacy.tables.shared.data['2026-9-30'] = cell('Android 离线新增日期格');
    android.state.legacy.tables.shared.todos.push(todo('todo-offline', 'Android 离线待办'));
    android.saveDiary('diary-android', 'Android 离线更新日记');
    android.saveDiary('diary-offline', 'Android 离线新增日记');
    android.notify();
    assert.strictEqual(android.state.doc.tables.shared.days['2026-9-30'].text, 'Android 离线新增日期格');
    assert.strictEqual(android.state.doc.diary.entries['diary-offline'].content, 'Android 离线新增日记');
    android.engine.stop();

    delete mac.state.legacy.tables.shared.data['2026-9-1'];
    mac.state.legacy.tables.shared.todos = mac.state.legacy.tables.shared.todos.filter((item) => item.id !== 'todo-delete');
    Model.deleteDiaryEntry(mac.state.doc, 'diary-windows');
    mac.notify();
    windows.state.legacy.tables.shared.data['2026-9-28'] = cell('Windows 同时在线编辑');
    windows.notify();
    await waitFor(() => docsConverged([windows, mac]) &&
      windows.state.doc.diary.entries['diary-windows'].deleted === true,
    'Android 离线期间，Mac 与 Windows 未收敛');

    assert.ok(android.state.legacy.tables.shared.data['2026-9-1'], '离线 Android 应仍持有待删除条目的旧副本');
    assert.ok(android.state.legacy.tables.shared.todos.some((item) => item.id === 'todo-delete'));
  });

  await t.test('Android 从持久化状态重新 start 后自动轮询收敛，删除不会复活', async () => {
    android.state.online = true;
    // 重新创建引擎，验证无需之前的内存缓存也能恢复离线修改。
    android.engine = android.createEngine();
    await android.engine.start();
    await waitFor(() => docsConverged(devices) && devices.every((device) =>
      Boolean(device.state.doc.diary.entries['diary-offline']) &&
      device.state.doc.diary.entries['diary-windows'].deleted === true &&
      Boolean(device.state.legacy.tables.shared.data['2026-9-28'])
    ), 'Android 恢复启动后，三端未自动收敛');

    for (const device of devices) {
      const table = device.state.legacy.tables.shared;
      assert.strictEqual(table.data['2026-9-12'].text, 'Android 离线修改日期格');
      assert.strictEqual(table.data['2026-9-30'].text, 'Android 离线新增日期格');
      assert.strictEqual(table.data['2026-9-28'].text, 'Windows 同时在线编辑');
      assert.strictEqual(table.data['2026-9-10'].text, 'Mac 日期格');
      assert.strictEqual(table.data['2026-9-11'].text, 'Windows 日期格');
      assert.ok(table.todos.some((item) => item.id === 'todo-offline'));
      assert.ok(table.todos.some((item) => item.id === 'todo-keep'));
      assert.strictEqual(table.todoData['2026-9-11'][0].id, 'todo-windows');
      assert.equal(table.data['2026-9-1'], undefined);
      assert.ok(!table.todos.some((item) => item.id === 'todo-delete'));
      assert.strictEqual(device.state.doc.tables.shared.days['2026-9-1'].deleted, true);
      assert.strictEqual(device.state.doc.tables.shared.todos['todo-delete'].deleted, true);
      assert.strictEqual(device.state.doc.diary.entries['diary-windows'].deleted, true);
      assert.strictEqual(device.state.doc.diary.entries['diary-android'].content, 'Android 离线更新日记');
      assert.strictEqual(device.state.doc.diary.entries['diary-offline'].content, 'Android 离线新增日记');
      assert.strictEqual(device.state.doc.diary.entries['diary-mac'].content, 'Mac 日记');
    }
  });
});
