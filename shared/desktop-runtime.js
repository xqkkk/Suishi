'use strict';

const fs = require('fs');
const path = require('path');
const { clampWindowOpacity } = require('./window-opacity');
const { readWindowHeightPreference, readWindowWidthPreference } = require('./window-size');
// 界面语言与主进程相同（见 shared/i18n.js）。
const I18n = require('./i18n.js');
const T = (...args) => I18n.t(...args);

// 岁时的数据文件夹里至少会有这几样东西之一；用来判断“应用旁边是不是已经有数据”。
const DATA_MARKERS = ['chronicle.db', 'calendar_storage.json', 'sync-config.json', 'ui-preferences.json', 'mac-settings.json'];
const MAC_DATA_FOLDER = 'Suishi';

/**
 * 数据放在哪里。
 * · 指定了数据目录（测试、迁移工具）：就用它。
 * · 开发运行：源码目录。
 * · Windows 正式版：程序所在的文件夹（便携包，解压到哪里数据就在哪里）。
 * · Mac 正式版：应用旁边已经有数据（一直这样用的人）就继续用那里；否则用这个用户自己的
 *   ~/Library/Application Support/Suishi。这样把应用拖进“应用程序”，或者刚下载还没挪地方就打开
 *   （系统会把它放到一个只读的临时位置运行），数据都不会写到不该写、写不进去的地方。
 *   没有传 home 时按原来的规则（应用旁边）。
 */
function resolveDataDir({ platform, isPackaged, execPath, sourceDir, override, home, exists = fs.existsSync }) {
  if (override) return path.resolve(override);
  if (!isPackaged) return sourceDir;
  if (platform !== 'darwin') return path.dirname(execPath);
  const beside = path.resolve(path.dirname(execPath), '../../..');
  if (!home || DATA_MARKERS.some(name => exists(path.join(beside, name)))) return beside;
  return path.join(home, 'Library', 'Application Support', MAC_DATA_FOLDER);
}

/** 刚下载、还没用访达挪过地方的应用，macOS 会把它放到一个随机的只读位置运行（路径里带 AppTranslocation）。 */
function isTranslocated(execPath) {
  return /\/AppTranslocation\//.test(String(execPath || ''));
}

function readMacSettings(dataDir) {
  const file = path.join(dataDir, 'mac-settings.json');
  const defaults = { desktopMode: true, cloudSync: true, openAtLogin: true, windowOpacity: 1 };
  if (!fs.existsSync(file)) return defaults;
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const key of ['desktopMode', 'cloudSync', 'openAtLogin']) {
    if (typeof saved[key] === 'boolean') defaults[key] = saved[key];
  }
  defaults.windowOpacity = clampWindowOpacity(saved.windowOpacity, 1);
  const size = readWindowHeightPreference(saved);
  if (size.mode === 'manual') {
    defaults.windowHeightMode = 'manual';
    defaults.windowHeight = size.height;
  }
  const width = readWindowWidthPreference(saved);
  if (width.mode === 'manual') { defaults.windowWidthMode = 'manual'; defaults.windowWidth = width.width; }
  if (saved.bounds && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(saved.bounds[k]))) {
    defaults.bounds = saved.bounds;
  }
  return defaults;
}

function saveMacSettings(dataDir, settings) {
  saveLocalSettings(path.join(dataDir, 'mac-settings.json'), settings);
}

// Windows appearance is device-local and does not enter the shared calendar data.
function readWindowSettings(dataDir) {
  const file = path.join(dataDir, 'window-settings.json');
  if (!fs.existsSync(file)) return { windowOpacity: 1, openAtLogin: true, cloudSync: true, desktopMode: true };
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const result = { windowOpacity: clampWindowOpacity(saved.windowOpacity, 1),
    openAtLogin: saved.openAtLogin !== false, cloudSync: saved.cloudSync !== false,
    // 窗口模式（见 window-mode.js）：没有这一项的旧设置按桌面模式。
    desktopMode: saved.desktopMode !== false };
  const size = readWindowHeightPreference(saved);
  if (size.mode === 'manual') { result.windowHeightMode = 'manual'; result.windowHeight = size.height; }
  const width = readWindowWidthPreference(saved);
  if (width.mode === 'manual') { result.windowWidthMode = 'manual'; result.windowWidth = width.width; }
  if (saved.bounds && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(saved.bounds[key])) && saved.bounds.width > 0 && saved.bounds.height > 0) result.bounds = saved.bounds;
  return result;
}

function saveWindowSettings(dataDir, settings) {
  saveLocalSettings(path.join(dataDir, 'window-settings.json'), settings);
}

function saveLocalSettings(file, settings) {
  const temporary = file + '.tmp-' + process.pid;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function applyDesktopLayer(window, nativeBridge) {
  window.setFocusable(true);
  window.setIgnoreMouseEvents(false);
  // Electron 的 setAlwaysOnTop 会经 Chromium 把 Managed 加回 collectionBehavior，
  // 导致“显示桌面”收走日历。直接设置 NSWindow 层级和互斥的 Stationary 标记。
  const bridge = nativeBridge || require('../native/mac-desktop.node');
  return bridge.configureDesktop(window.getNativeWindowHandle());
}

// 普通窗口模式（Mac）：和别的软件的窗口一样的层级，只在当前桌面空间里，会被“显示桌面”收走。
// 同样直接改 NSWindow：窗口是按桌面层建出来的，Electron 没有接口能把那几项标记整个换掉。
function applyNormalLayer(window, nativeBridge) {
  window.setFocusable(true);
  window.setIgnoreMouseEvents(false);
  const bridge = nativeBridge || require('../native/mac-desktop.node');
  return bridge.configureNormal(window.getNativeWindowHandle());
}

// Windows toast notifications require a Start Menu shortcut with the same
// AppUserModelID as the process. Keep an unrelated shortcut with this name.
function ensureWindowsNotificationShortcut({ app, shell, platform = process.platform }) {
  if (platform !== 'win32' || !app.isPackaged) return false;
  const directory = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  fs.mkdirSync(directory, { recursive: true });
  const id = 'com.calendar.desktop';
  // 改名为“岁时”（2.50.0）：旧名的快捷方式若是本程序建的（同一个 AppUserModelID），移到回收站，可恢复。
  for (const legacy of ['Chronicle.lnk', 'Chronicle Calendar.lnk']) {
    const file = path.join(directory, legacy);
    if (!fs.existsSync(file)) continue;
    try { if (shell.readShortcutLink(file).appUserModelId === id) Promise.resolve(shell.trashItem?.(file)).catch(() => {}); } catch (_) { /* 读不了就不动 */ }
  }
  for (const name of ['岁时.lnk']) {
    const file = path.join(directory, name);
    let exists = fs.existsSync(file);
    if (exists) {
      let previous;
      try { previous = shell.readShortcutLink(file); } catch (_) { continue; }
      if (previous.appUserModelId !== id) continue;
      if (previous.target === app.getPath('exe')) return true;
    }
    return shell.writeShortcutLink(file, exists ? 'replace' : 'create', {
      target: app.getPath('exe'), cwd: path.dirname(app.getPath('exe')),
      description: T('岁时 · 日历、日记与生活记录'), appUserModelId: id
    });
  }
  return false;
}

module.exports = { resolveDataDir, isTranslocated, DATA_MARKERS, readMacSettings, saveMacSettings,
  readWindowSettings, saveWindowSettings, applyDesktopLayer, applyNormalLayer, ensureWindowsNotificationShortcut };
