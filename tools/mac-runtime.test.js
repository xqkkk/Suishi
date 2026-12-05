const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveDataDir,
  isTranslocated,
  DATA_MARKERS,
  readMacSettings,
  saveMacSettings,
  applyDesktopLayer
} = require('../shared/desktop-runtime');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'my-calendar-mac-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const macExec = directory => path.join(directory, 'Suishi.app', 'Contents', 'MacOS', 'Suishi');

test('Mac：应用旁边已经有数据时继续用那里（一直这样用的人不受影响），不管是哪一种数据文件', (t) => {
  const home = temporaryDirectory(t);
  for (const marker of DATA_MARKERS) {
    const directory = temporaryDirectory(t);
    fs.writeFileSync(path.join(directory, marker), 'synthetic');
    assert.equal(resolveDataDir({
      platform: 'darwin', isPackaged: true, execPath: macExec(directory), sourceDir: '/unused', home
    }), directory, marker);
  }
  assert.deepEqual(fs.readdirSync(home), [], '判断位置不应创建任何东西');
});

test('Mac：新装的应用把数据放在用户自己的 Application Support 里，放在哪里打开都一样', (t) => {
  const home = temporaryDirectory(t), standard = path.join(home, 'Library', 'Application Support', 'Suishi');
  const empty = temporaryDirectory(t);
  const places = ['/Applications', path.join(home, 'Applications'), path.join(home, 'Downloads'), empty,
    '/private/var/folders/ab/synthetic/T/AppTranslocation/0A1B2C3D-0000-4000-8000-000000000000/d'];
  for (const directory of places) {
    assert.equal(resolveDataDir({
      platform: 'darwin', isPackaged: true, execPath: macExec(directory), sourceDir: '/unused', home
    }), standard, directory);
  }
  assert.deepEqual(fs.readdirSync(empty), [], '应用旁边不应被写入');
  assert.equal(fs.existsSync(standard), false, '只是算出位置，建文件夹是启动时的事');
});

test('Mac：标准位置里已有数据时继续用它；两边都有数据时以应用旁边为准', (t) => {
  const home = temporaryDirectory(t), standard = path.join(home, 'Library', 'Application Support', 'Suishi');
  fs.mkdirSync(standard, { recursive: true });
  fs.writeFileSync(path.join(standard, 'chronicle.db'), 'synthetic');
  const directory = temporaryDirectory(t);
  const where = () => resolveDataDir({ platform: 'darwin', isPackaged: true, execPath: macExec(directory), sourceDir: '/unused', home });
  assert.equal(where(), standard);
  fs.writeFileSync(path.join(directory, 'chronicle.db'), 'synthetic');
  assert.equal(where(), directory);
  // 应用旁边只有不相干的文件不算“已经有数据”。
  fs.rmSync(path.join(directory, 'chronicle.db'));
  fs.writeFileSync(path.join(directory, 'notes.txt'), 'synthetic');
  assert.equal(where(), standard);
});

test('Mac：没有给出用户目录时按原来的规则放在应用旁边', () => {
  assert.equal(resolveDataDir({
    platform: 'darwin', isPackaged: true, execPath: macExec('/Applications'), sourceDir: '/unused'
  }), path.resolve('/Applications'));
});

test('认得出被系统放到临时位置运行的应用', () => {
  assert.equal(isTranslocated('/private/var/folders/ab/synthetic/T/AppTranslocation/0A1B2C3D/d/Suishi.app/Contents/MacOS/Suishi'), true);
  for (const value of ['/Applications/Suishi.app/Contents/MacOS/Suishi', '/Users/someone/AppTranslocationNotes/Suishi.app/Contents/MacOS/Suishi', '', undefined]) {
    assert.equal(isTranslocated(value), false, String(value));
  }
});

test('Windows 发行版继续使用可执行文件旁边的数据（给不给用户目录都一样）', () => {
  const directory = path.resolve('/portable', '我的日历');
  for (const home of [undefined, path.resolve('/home/someone')]) {
    assert.equal(resolveDataDir({
      platform: 'win32', isPackaged: true,
      execPath: path.join(directory, '我的日历.exe'), sourceDir: '/unused', home
    }), directory);
  }
});

test('开发运行使用源码目录，显式数据目录优先于所有运行方式', () => {
  const sourceDir = path.resolve('/development', 'my_calendar');
  const override = path.resolve('/temporary', 'calendar-data');
  for (const platform of ['darwin', 'win32']) {
    assert.equal(resolveDataDir({
      platform, isPackaged: false, execPath: '/unused/electron', sourceDir
    }), sourceDir);
    for (const isPackaged of [false, true]) {
      assert.equal(resolveDataDir({
        platform, isPackaged, execPath: '/unused/electron', sourceDir, override, home: path.resolve('/home/someone')
      }), override);
    }
  }
});

test('不存在偏好文件时使用桌面、同步及登录启动默认设置', (t) => {
  const directory = temporaryDirectory(t);
  assert.deepEqual(readMacSettings(directory), {
    desktopMode: true, cloudSync: true, openAtLogin: true, windowOpacity: 1
  });
  assert.deepEqual(fs.readdirSync(directory), [], '读取默认值不应创建文件');
});

test('Mac 偏好可以保存并重新读取，保存完成后没有临时文件', (t) => {
  const directory = temporaryDirectory(t);
  const initial = { desktopMode: false, cloudSync: false, openAtLogin: false, windowOpacity: 0.65 };
  saveMacSettings(directory, initial);
  assert.deepEqual(readMacSettings(directory), initial);
  const updated = { desktopMode: true, cloudSync: false, openAtLogin: true, windowOpacity: 0.4 };
  saveMacSettings(directory, updated);
  assert.deepEqual(readMacSettings(directory), updated);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'mac-settings.json'), 'utf8')), updated);
  assert.deepEqual(fs.readdirSync(directory), ['mac-settings.json']);
});

test('无效的偏好 JSON 报错并保留原文件', (t) => {
  const directory = temporaryDirectory(t);
  const settingsFile = path.join(directory, 'mac-settings.json');
  const invalid = '{"desktopMode":';
  fs.writeFileSync(settingsFile, invalid);
  assert.throws(() => readMacSettings(directory));
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), invalid);
});

test('原子替换失败不会破坏上次已保存的偏好', (t) => {
  const directory = temporaryDirectory(t);
  const settingsFile = path.join(directory, 'mac-settings.json');
  const initial = { desktopMode: true, cloudSync: false, openAtLogin: true };
  saveMacSettings(directory, initial);
  const originalContents = fs.readFileSync(settingsFile, 'utf8');
  const originalRename = fs.renameSync;
  let attemptedReplacement = false;
  fs.renameSync = function (source, destination, ...args) {
    if (path.resolve(String(destination)) === settingsFile) {
      attemptedReplacement = true;
      assert.notEqual(path.resolve(String(source)), settingsFile);
      assert.doesNotThrow(() => JSON.parse(fs.readFileSync(source, 'utf8')));
      const error = new Error('模拟原子替换失败');
      error.code = 'EACCES';
      throw error;
    }
    return originalRename.call(this, source, destination, ...args);
  };
  try {
    assert.throws(() => saveMacSettings(directory, {
      desktopMode: false, cloudSync: true, openAtLogin: false
    }));
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(attemptedReplacement, true);
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), originalContents);
  assert.deepEqual(readMacSettings(directory), { ...initial, windowOpacity: 1 });
});

test('桌面层使用原生 Stationary 设置，不能经 Electron 再加入 Managed', () => {
  const calls = [];
  const handle = Buffer.alloc(8);
  const window = {
    setFocusable(...args) { calls.push(['setFocusable', ...args]); },
    setIgnoreMouseEvents(...args) { calls.push(['setIgnoreMouseEvents', ...args]); },
    getNativeWindowHandle() { return handle; },
    setAlwaysOnTop() { throw new Error('此路径会重新加入 Managed，不能调用'); }
  };
  const bridge = { configureDesktop(value) {
    assert.equal(value, handle);
    calls.push(['configureDesktop']);
    return { managed: false, stationary: true, canJoinAllSpaces: true };
  } };
  const result = applyDesktopLayer(window, bridge);
  assert.equal(result.managed, false);
  assert.deepEqual(calls, [
    ['setFocusable', true], ['setIgnoreMouseEvents', false], ['configureDesktop']
  ]);
});

test('普通窗口模式用原生调用把窗口换回普通层级，同样不经 Electron 的置顶接口', () => {
  const { applyNormalLayer } = require('../shared/desktop-runtime');
  const calls = [];
  const handle = Buffer.alloc(8);
  const window = {
    setFocusable(...args) { calls.push(['setFocusable', ...args]); },
    setIgnoreMouseEvents(...args) { calls.push(['setIgnoreMouseEvents', ...args]); },
    getNativeWindowHandle() { return handle; },
    setAlwaysOnTop() { throw new Error('层级由原生调用整项设置，不在这里调用'); },
    setVisibleOnAllWorkspaces() { throw new Error('这个接口会顺带改动程序坞图标，不能调用'); }
  };
  const bridge = {
    configureNormal(value) {
      assert.equal(value, handle);
      calls.push(['configureNormal']);
      return { managed: true, stationary: false, canJoinAllSpaces: false };
    },
    configureDesktop() { throw new Error('普通窗口模式不应回到桌面层'); }
  };
  const result = applyNormalLayer(window, bridge);
  assert.deepEqual(result, { managed: true, stationary: false, canJoinAllSpaces: false });
  assert.deepEqual(calls, [['setFocusable', true], ['setIgnoreMouseEvents', false], ['configureNormal']]);
});

test('原生模块的两种窗口层级各自整项设置，互不残留对方的标记', () => {
  const source = fs.readFileSync(path.join(__dirname, '../native/mac-desktop.mm'), 'utf8');
  const body = name => source.slice(source.indexOf('napi_value ' + name + '('), source.indexOf('\nnapi_value ', source.indexOf('napi_value ' + name + '(') + 1));
  const desktop = body('ConfigureDesktop'), normal = body('ConfigureNormal');
  assert.match(desktop, /kCGDesktopIconWindowLevelKey\) \+ 1/);
  assert.match(desktop, /window\.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces \|\s+NSWindowCollectionBehaviorStationary \|\s+NSWindowCollectionBehaviorIgnoresCycle;/);
  assert.match(normal, /window\.level = CGWindowLevelForKey\(kCGNormalWindowLevelKey\);/);
  assert.match(normal, /window\.collectionBehavior = NSWindowCollectionBehaviorManaged \|\s+NSWindowCollectionBehaviorParticipatesInCycle \|\s+NSWindowCollectionBehaviorFullScreenAuxiliary;/);
  assert.doesNotMatch(normal, /Stationary|CanJoinAllSpaces|IgnoresCycle/);
  for (const name of ['configureDesktop', 'configureNormal', 'inspectWindow']) assert.ok(source.includes('{"' + name + '", nullptr'), name);
  assert.match(source, /napi_define_properties\(env, exports, 3, methods\)/);
});
