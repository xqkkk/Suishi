'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { saveBackupWithDialog } = require('../shared/export-backup');

const payload = {
  filename: 'calendar_data_2026-10-01_10-30.json',
  data: JSON.stringify({ version: '1.2', currentTableId: 'daily', customTags: ['工作'],
    tables: { daily: { name: '日常', data: { day: { text: '当天内容' } } },
      archived: { name: '归档表格', archived: true, todos: [{ id: 'todo', text: '待办' }] } } })
};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'calendar-backup-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const selected = path.join(root, '自选位置');
  await fs.mkdir(selected);
  return { root, selected, settingsPath: path.join(root, 'profile', 'export-settings.json'),
    downloadsDirectory: root, parentWindow: { fixture: true }, payload };
}

test('原生选址后写入真实中文路径，完整保留 1.2 格式和归档内容，并记住目录', async t => {
  const options = await fixture(t);
  const chosenPath = path.join(options.selected, '我的备份.json');
  let dialogOptions;
  const result = await saveBackupWithDialog({ ...options,
    dialog: { async showSaveDialog(parent, config) {
      assert.equal(parent, options.parentWindow);
      dialogOptions = config;
      return { canceled: false, filePath: chosenPath };
    } }
  });
  assert.equal(result.status, 'saved');
  assert.equal(result.filePath, chosenPath);
  assert.equal(await fs.readFile(chosenPath, 'utf8'), payload.data);
  assert.equal(dialogOptions.defaultPath, path.join(options.root, payload.filename));
  assert.equal(JSON.parse(await fs.readFile(options.settingsPath, 'utf8')).lastDirectory, options.selected);
  const again = await saveBackupWithDialog({ ...options, dialog: { async showSaveDialog(parent, config) {
    assert.equal(config.defaultPath, path.join(options.selected, payload.filename));
    return { canceled: true };
  } } });
  assert.equal(again.status, 'canceled');
  assert.deepEqual(await fs.readdir(options.selected), ['我的备份.json']);
});

test('取消不创建备份、不改保存位置、不报告成功', async t => {
  const options = await fixture(t);
  const result = await saveBackupWithDialog({ ...options, dialog: { async showSaveDialog() {
    return { canceled: true, filePath: path.join(options.selected, '不应写入.json') };
  } } });
  assert.deepEqual(result, { status: 'canceled' });
  assert.deepEqual(await fs.readdir(options.selected), []);
  await assert.rejects(fs.stat(options.settingsPath), { code: 'ENOENT' });
});

test('替换文件失败时保留原文件并清理临时文件，返回明确失败', async t => {
  const options = await fixture(t);
  const chosenPath = path.join(options.selected, '已有备份.json');
  await fs.writeFile(chosenPath, 'old backup');
  const io = Object.create(fs);
  io.rename = async () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); };
  const result = await saveBackupWithDialog({ ...options, io,
    dialog: { async showSaveDialog() { return { canceled: false, filePath: chosenPath }; } } });
  assert.equal(result.status, 'error');
  assert.match(result.error, /没有权限/);
  assert.equal(await fs.readFile(chosenPath, 'utf8'), 'old backup');
  assert.deepEqual(await fs.readdir(options.selected), ['已有备份.json']);
  await assert.rejects(fs.stat(options.settingsPath), { code: 'ENOENT' });
});

test('目录消失或磁盘已满时返回失败，记忆目录写失败不抹掉已保存结果', async t => {
  const options = await fixture(t);
  let chosenPath = path.join(options.selected, '不存在', '备份.json');
  const dialog = { async showSaveDialog() { return { canceled: false, filePath: chosenPath }; } };
  const missing = await saveBackupWithDialog({ ...options, dialog });
  assert.equal(missing.status, 'error');
  assert.match(missing.error, /位置已不存在/);
  chosenPath = path.join(options.selected, '备份.json');
  const io = Object.create(fs);
  io.open = async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  assert.match((await saveBackupWithDialog({ ...options, dialog, io })).error, /空间不足/);
  const prefsIo = Object.create(fs);
  prefsIo.mkdir = async () => { throw new Error('profile read-only'); };
  const saved = await saveBackupWithDialog({ ...options, dialog, io: prefsIo });
  assert.equal(saved.status, 'saved');
  assert.equal(saved.rememberedDirectory, false);
  assert.equal(await fs.readFile(chosenPath, 'utf8'), payload.data);
});

function handlerFixture(saveResult, { editing = false, failNotice = false } = {}) {
  const webContents = {};
  const calls = [];
  const context = {
    // main.js 的界面文字经主进程的 T()（shared/i18n.js）翻译；这里与主进程一样提供它（默认中文）。
    T: require('../shared/i18n.js').t,
    mainWindow: { webContents, isDestroyed: () => false }, isMac: true, editingOnMac: editing, nativeDialogOpen: false,
    profileDir: '/test/profile', path, ipcMain: { handle() {} },
    app: { focus() { calls.push('focus'); }, getPath: () => '/test/Downloads' },
    showCalendarForEditing() { calls.push('foreground'); },
    returnCalendarToDesktop() { calls.push('desktop'); },
    BackupExport: { async saveBackupWithDialog() {
      assert.equal(context.nativeDialogOpen, true);
      calls.push('save'); return typeof saveResult === 'function' ? saveResult() : saveResult;
    } },
    dialog: { async showMessageBox(parent, config) {
      calls.push(config.message);
      if (failNotice) throw new Error('notification failed');
      return { response: 0 };
    } }, shell: { showItemInFolder() {} }
  };
  vm.createContext(context);
  const source = syncFs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = source.indexOf('let backupExportInProgress = false;');
  const end = source.indexOf("ipcMain.handle('export-calendar-backup', exportCalendarBackup);", start);
  assert.ok(start > 0 && end > start);
  vm.runInContext(source.slice(start, end), context);
  return { context, calls, event: { sender: webContents } };
}

test('主进程拒绝其他 sender；保存/取消/失败都恢复原桌面层，取消不弹成功', async () => {
  for (const result of [{ status: 'saved', filePath: '/chosen/备份.json' },
    { status: 'canceled' }, { status: 'error', error: '磁盘空间不足' }]) {
    const { context, calls, event } = handlerFixture(result);
    assert.equal((await context.exportCalendarBackup({ sender: {} }, payload)).status, 'error');
    assert.deepEqual(calls, []);
    assert.equal((await context.exportCalendarBackup(event, payload)).status, result.status);
    assert.equal(context.nativeDialogOpen, false);
    assert.equal(calls[0], 'foreground');
    assert.equal(calls.at(-1), 'desktop');
    assert.equal(calls.includes('备份已保存'), result.status === 'saved');
  }
  const editing = handlerFixture({ status: 'canceled' }, { editing: true });
  await editing.context.exportCalendarBackup(editing.event, payload);
  assert.ok(!editing.calls.includes('desktop'));
});

test('同时请求仅打开一个保存窗口；保存后的通知错误不误报写入失败', async () => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const { context, calls, event } = handlerFixture(() => pending);
  const first = context.exportCalendarBackup(event, payload);
  assert.equal((await context.exportCalendarBackup(event, payload)).status, 'busy');
  resolve({ status: 'canceled' });
  await first;
  assert.equal(calls.filter(x => x === 'save').length, 1);
  const brokenNotice = handlerFixture({ status: 'saved', filePath: '/chosen/备份.json' }, { failNotice: true });
  const result = await brokenNotice.context.exportCalendarBackup(brokenNotice.event, payload);
  assert.equal(result.status, 'saved');
  assert.equal(result.notified, undefined);
});

function rendererFixture(window, extras = {}) {
  const alerts = [];
  // T 是页面里 shared/i18n.js 提供的全局翻译函数（默认中文）。
  const context = { window, alerts, alert: text => alerts.push(text), T: require('../shared/i18n.js').t,
    tables: JSON.parse(payload.data).tables, currentTableId: 'daily',
    dayData: { day: { text: '尚未写回的最新内容' } }, customTags: ['工作'], Date, JSON,
    ...extras };
  vm.createContext(context);
  const source = syncFs.readFileSync(path.join(__dirname, '../scripts/calendar.js'), 'utf8');
  const start = source.indexOf('let exportDataInProgress = false;');
  const end = source.indexOf('\n}', source.indexOf('async function exportData()', start)) + 2;
  vm.runInContext(source.slice(start, end), context);
  return context;
}

test('渲染端传递当前最新数据与归档数据；取消和原生已通知时不谎报下载', async () => {
  let request;
  const c = rendererFixture({ require: () => ({ ipcRenderer: { async invoke(channel, data) {
    assert.equal(channel, 'export-calendar-backup'); request = data;
    return { status: 'canceled' };
  } } }) });
  await c.exportData();
  assert.deepEqual(c.alerts, []);
  const parsed = JSON.parse(request.data);
  assert.equal(parsed.tables.daily.data.day.text, '尚未写回的最新内容');
  assert.equal(parsed.tables.archived.archived, true);
  assert.equal(parsed.version, '1.2');
  assert.deepEqual(parsed.customTags, ['工作']);
  const saved = rendererFixture({ require: () => ({ ipcRenderer: { async invoke() {
    return { status: 'saved', notified: true, filePath: '/chosen/备份.json' };
  } } }) });
  await saved.exportData();
  assert.deepEqual(saved.alerts, []);
});

test('浏览器旧下载回退只提示发起下载，文件选择取消静默', async () => {
  let clicked = false;
  const c = rendererFixture({}, {
    Blob, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    setTimeout() {}, document: { createElement: () => ({ click() { clicked = true; } }),
      body: { appendChild() {}, removeChild() {} } }
  });
  await c.exportData();
  assert.equal(clicked, true);
  assert.equal(c.alerts.length, 1);
  assert.match(c.alerts[0], /发起备份下载/);
  assert.doesNotMatch(c.alerts[0], /已保存|导出成功/);
  const canceled = rendererFixture({ async showSaveFilePicker() {
    throw Object.assign(new Error('canceled'), { name: 'AbortError' });
  } });
  await canceled.exportData();
  assert.deepEqual(canceled.alerts, []);
});
