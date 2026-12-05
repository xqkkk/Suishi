const { app, BrowserWindow, ipcMain, Menu, Tray, screen, shell, nativeImage, powerMonitor, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Runtime = require('./shared/desktop-runtime');
const BackupExport = require('./shared/export-backup');
const { createWindowLayoutController, normalizeDragRegions } = require('./shared/window-geometry');
const { createWindowPointerDrag } = require('./shared/window-pointer-drag');
const { createWindowOpacityController, registerWindowOpacityIpc } = require('./shared/window-opacity');
const { createWindowSizeController, registerWindowSizeIpc, MIN_MANUAL_WIDTH } = require('./shared/window-size');
const { createWindowModeController, registerWindowModeIpc } = require('./shared/window-mode');
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const isTestRun = process.env.CALENDAR_TEST_MODE === '1';
// 界面语言（菜单、托盘、对话框）：与窗口里的设置相同，见 shared/i18n.js。
const I18n = require('./shared/i18n.js');
const T = (text, params, context) => I18n.t(text, params, context);
if (isWindows) app.setAppUserModelId('com.calendar.desktop');

let mainWindow;
let tray;
let isAlwaysOnTop = false;
let usageRuntime, memoRuntime, usageQuitReady = false, usageQuitPending = false;
let consolidationNotice = null;

// 每个程序目录使用独立的 Chromium 配置和单实例锁：
// 同一目录重复启动时唤醒已有窗口，不同目录的程序仍可同时运行。
const applicationDir = Runtime.resolveDataDir({
  platform: process.platform, isPackaged: app.isPackaged,
  execPath: process.execPath, sourceDir: __dirname,
  override: process.env.CALENDAR_DATA_DIR, home: require('os').homedir()
});
fs.mkdirSync(applicationDir, { recursive: true });
// 界面语言：新装的正式版第一次启动时“跟随系统”（中文系统用中文，其他用英文）；已有数据的老用户、测试和开发运行没设置过就是中文。
const uiPreferencesPath = path.join(applicationDir, 'ui-preferences.json');
function readLanguagePreference() { try { const saved = JSON.parse(fs.readFileSync(uiPreferencesPath, 'utf8')); return saved && typeof saved === 'object' ? saved[I18n.STORAGE_KEY] ?? null : null; } catch (_) { return null; } }
// 系统语言（“跟随系统”时用）；读不到时按中文。
const systemLocales = () => { try { return typeof app.getLocale === 'function' ? [app.getLocale()] : []; } catch (_) { return []; } };
if (app.isPackaged && !isTestRun && !process.env.CALENDAR_DATA_DIR
    && !['chronicle.db', 'calendar_storage.json', 'ui-preferences.json'].some(name => fs.existsSync(path.join(applicationDir, name)))) {
  try { fs.writeFileSync(uiPreferencesPath, JSON.stringify({ [I18n.STORAGE_KEY]: 'system' }, null, 2) + '\n'); } catch (_) { /* 写不进时按中文显示 */ }
}
// 内置坚果云账号：仅正式打包运行时给未填写账号的配置补齐；测试、开发运行或指定数据目录时从不写入。
if (app.isPackaged && !isTestRun && process.env.CALENDAR_DISABLE_SYNC !== '1' && !process.env.CALENDAR_DATA_DIR) {
  try { require('./shared/desktop-sync-settings').seedBuiltinAccount({ dataDir: applicationDir }); }
  catch (_) { console.warn('内置同步账号暂未写入，原同步设置已保留。'); }
}
require('./shared/desktop-sync-traffic').register({ ipcMain, dataDir: applicationDir, getWindow: () => mainWindow });
const macSettings = isMac ? Runtime.readMacSettings(applicationDir) : null;
const windowSettings = isMac ? macSettings : Runtime.readWindowSettings(applicationDir);
function persistWindowSettings() {
  if (isTestRun) return;
  if (isMac) Runtime.saveMacSettings(applicationDir, windowSettings);
  else Runtime.saveWindowSettings(applicationDir, windowSettings);
}
require('./shared/desktop-sync-settings').register({
  ipcMain, dataDir: applicationDir, getWindow: () => mainWindow,
  allowed: () => process.env.CALENDAR_DISABLE_SYNC !== '1' && windowSettings.cloudSync !== false,
  onSaved: enabled => {
    if (!isTestRun) {
      const previous = windowSettings.cloudSync;
      windowSettings.cloudSync = enabled;
      try { persistWindowSettings(); }
      catch (error) { windowSettings.cloudSync = previous; throw error; }
      tray?.rebuildMenu?.();
    }
    memoRuntime?.refreshSync().catch(() => {});
    usageRuntime?.refreshSync().catch(() => {});
  }
});
const windowOpacity = createWindowOpacityController({
  getWindow: () => mainWindow,
  settings: windowSettings,
  saveSettings: settings => {
    if (isTestRun) return;
    if (isMac) Runtime.saveMacSettings(applicationDir, settings);
    else Runtime.saveWindowSettings(applicationDir, settings);
  }
});
registerWindowOpacityIpc(ipcMain, () => mainWindow, windowOpacity);
const windowSize = createWindowSizeController({
  getWindow: () => mainWindow,
  getWorkArea: () => displayForWindow(mainWindow).workArea,
  getDefaultWidth: () => config.widgetMode ? config.width : 1000,
  settings: windowSettings,
  saveSettings: settings => {
    if (isTestRun) return;
    if (isMac) Runtime.saveMacSettings(applicationDir, settings);
    else Runtime.saveWindowSettings(applicationDir, settings);
  }
});
registerWindowSizeIpc(ipcMain, () => mainWindow, windowSize);
// 窗口模式：桌面模式（默认，不占程序坞 / 任务栏）或普通窗口。托盘菜单和“外观”设置里都能切换，切换后立刻生效。
const windowMode = createWindowModeController({
  settings: windowSettings, platform: process.platform,
  saveSettings: () => persistWindowSettings(),
  apply: applyWindowMode,
  onChanged: state => {
    tray?.rebuildMenu?.();
    buildApplicationMenu();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('window-mode-changed', state);
  }
});
registerWindowModeIpc(ipcMain, () => mainWindow, windowMode);
const journalRuntime = require('./shared/journal-desktop-runtime').register({
  electron: require('electron'), dataDir: applicationDir, getWindow: () => mainWindow, isTestRun, activate: showCalendarForEditing,
  withDialog: async action => {
    if (nativeDialogOpen) return { status: 'canceled' };
    const restoreDesktop = isMac && windowMode.isDesktop();
    nativeDialogOpen = true;
    if (isMac) showCalendarForEditing();
    try { return await action(); }
    finally { nativeDialogOpen = false; if (restoreDesktop && mainWindow && !mainWindow.isDestroyed()) returnCalendarToDesktop(); }
  }
});

let editingOnMac = false;
let nativeDialogOpen = false;
let boundsSaveTimer;
let windowLayout;
let windowPointerDrag;
let windowDragRegions = null;
const legacyUserDataDir = app.getPath('userData');
const profileId = crypto
  .createHash('sha256')
  .update(path.resolve(applicationDir).toLowerCase())
  .digest('hex')
  .slice(0, 16);
const profileDir = path.join(legacyUserDataDir, 'profiles', profileId);

// 首次运行新版本时，将旧 localStorage 复制到独立配置中，
// 供渲染进程自动迁移到程序目录下的 calendar_storage.json。
const dataFilePath = path.join(applicationDir, 'calendar_storage.json');
// 2.42.0 起数据在 chronicle.db 里；有了它就不是“首次运行”。
const databaseFilePath = path.join(applicationDir, 'chronicle.db');
const legacyLocalStorageDir = path.join(legacyUserDataDir, 'Local Storage');
const profileLocalStorageDir = path.join(profileDir, 'Local Storage');

if (
  !fs.existsSync(dataFilePath) &&
  !fs.existsSync(databaseFilePath) &&
  fs.existsSync(legacyLocalStorageDir) &&
  !fs.existsSync(profileLocalStorageDir)
) {
  try {
    fs.mkdirSync(profileDir, { recursive: true });
    fs.cpSync(legacyLocalStorageDir, profileLocalStorageDir, { recursive: true });
  } catch (error) {
    console.error('迁移旧日历数据失败：', error);
  }
}

// Windows upgrades now use the verified complete distribution and its data-import
// helper. Never recursively apply legacy _pending_update folders or delete files
// merely because their names contain a replacement suffix. Existing folders are
// deliberately left intact for recovery.
app.setPath('userData', profileDir);
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;

    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    if (isMac) showCalendarForEditing();
    else { mainWindow.show(); mainWindow.focus(); }
  });
}

// 窗口配置（可以在这里修改窗口行为）
const config = {
  // 窗口尺寸
  width: 1200,          // 宽度
  height: 900,          // 高度
  
  // 窗口位置（距离屏幕左上角的像素）
  x: 50,
  y: 50,
  
  // 窗口设置
  alwaysOnTop: false,   // 是否始终置顶（false = 保持在底层）
  resizable: true,      // 是否可以调整大小
  skipTaskbar: true,    // 是否在任务栏显示（true = 不显示）
  
  // 启动行为
  openAtLogin: true,   // 是否开机自启动
  openAsHidden: false,  // 是否启动时隐藏
  
  // 窗口模式
  widgetMode: true      // true = 小部件模式（无边框透明），false = 普通窗口
}

function createWindow() {
  windowDragRegions = null;
  // 获取屏幕尺寸
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  
  isAlwaysOnTop = config.alwaysOnTop;
  
  if (config.widgetMode) {
    // 桌面小部件模式
    mainWindow = new BrowserWindow({
      width: Math.min(config.width, width),
      height: Math.min(config.height, height),
      x: config.x,
      y: config.y,
      ...(isMac ? { type: 'desktop', show: false, acceptFirstMouse: true,
        enableLargerThanScreen: true,
        fullscreenable: false, ...(macSettings.bounds || {}) } : {}),
      ...(isWindows ? { show: false, ...(windowSettings.bounds || {}) } : {}),
      frame: false, // 无边框
      // Windows uses native whole-window opacity; an alpha-channel window
      // cannot resize reliably there (Electron's documented limitation).
      transparent: !isWindows,
      ...(isWindows ? { backgroundColor: '#eeebe5' } : {}),
      opacity: windowOpacity.get(),
      resizable: config.resizable,
      minHeight: Math.min(480, height),
      minWidth: Math.min(MIN_MANUAL_WIDTH, width),
      alwaysOnTop: config.alwaysOnTop,
      // Windows：桌面模式不占任务栏，普通窗口模式出现在任务栏。Mac 的程序坞图标另由 applyMacDockPresence 管。
      skipTaskbar: isWindows ? windowMode.isDesktop() : config.skipTaskbar,
      hasShadow: true, // 窗口阴影
      icon: path.join(__dirname, 'icon.png'),
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        enableRemoteModule: true,
        nodeIntegrationInWorker: true,
        backgroundThrottling: false
      }
    });
  } else {
    // 普通窗口模式
    mainWindow = new BrowserWindow({
      width: 1000,
      height: 700,
      x: 100,
      y: 100,
      frame: true,
      transparent: false,
      opacity: windowOpacity.get(),
      resizable: true,
      minHeight: Math.min(480, height),
      minWidth: Math.min(MIN_MANUAL_WIDTH, width),
      alwaysOnTop: false,
      skipTaskbar: false,
      icon: path.join(__dirname, 'icon.png'),
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        enableRemoteModule: true,
        nodeIntegrationInWorker: true,
        backgroundThrottling: false
      }
    });
  }
  
  windowOpacity.applySaved();
  windowSize.applySaved();
  windowLayout = createWindowLayoutController({
    getBounds: () => mainWindow.getBounds(),
    setBounds: bounds => mainWindow.setBounds(bounds),
    getWorkAreas: () => screen.getAllDisplays().map(display => display.workArea),
    getPreferredArea: () => displayForWindow(mainWindow).workArea,
    getDragRegions: () => windowDragRegions,
    canAutoFit: () => windowSize.isAutomatic(),
    isAvailable: () => mainWindow && !mainWindow.isDestroyed() &&
      !mainWindow.isMinimized() && (isMac || !mainWindow.isMaximized()) && !mainWindow.isFullScreen(),
    isInteractionActive: () => Boolean(windowPointerDrag && windowPointerDrag.isActive()) || isMac && Boolean(
      require('./native/mac-desktop.node').inspectWindow(mainWindow.getNativeWindowHandle()).pressedMouseButtons
    )
  });
  windowPointerDrag = createWindowPointerDrag({
    getBounds: () => mainWindow.getBounds(),
    setPosition: (x, y) => mainWindow.setPosition(x, y, false),
    beginInteraction: () => windowLayout.beginInteraction(),
    endInteraction: () => windowLayout.endInteraction(),
    saveBounds: saveWindowBounds,
    isAvailable: () => mainWindow && !mainWindow.isDestroyed() &&
      !mainWindow.isMinimized() && (isMac || !mainWindow.isMaximized()) && !mainWindow.isFullScreen()
  });
  // macOS desktop-layer reordering can blur the window while its handle is
  // still held. Give pointerup time to finish, and only recover a stranded drag
  // once the physical left button has been released.
  let blurDragRecoveryTimer;
  mainWindow.on('blur', () => {
    clearTimeout(blurDragRecoveryTimer);
    const draggedWindow = mainWindow;
    const drag = windowPointerDrag;
    if (!drag || !drag.isActive()) return;
    const recoverAfterBlur = () => {
      if (draggedWindow !== mainWindow || draggedWindow.isDestroyed() ||
          drag !== windowPointerDrag || !drag.isActive()) return;
      if (isMac) {
        const { pressedMouseButtons } = require('./native/mac-desktop.node')
          .inspectWindow(draggedWindow.getNativeWindowHandle());
        if (pressedMouseButtons & 1) {
          blurDragRecoveryTimer = setTimeout(recoverAfterBlur, 1200);
          return;
        }
      }
      drag.reset();
    };
    blurDragRecoveryTimer = setTimeout(recoverAfterBlur, 1200);
  });
  // Native will-* events only represent user gestures, unlike programmatic fits.
  mainWindow.on('will-move', () => windowLayout.beginInteraction());
  mainWindow.on('will-resize', (_event, newBounds) => {
    windowSize.beginNativeResize(newBounds);
    windowLayout.beginInteraction();
  });
  mainWindow.on('move', () => windowLayout.noteBoundsChange());
  mainWindow.on('resize', () => { windowLayout.noteBoundsChange(); windowSize.onResize(); });
  mainWindow.on('resized', () => { windowSize.endNativeResize(); windowLayout.endInteraction(); });
  mainWindow.on('move', () => windowSize.notify());
  if (!isMac) mainWindow.on('moved', () => windowLayout.endInteraction());

  // 开机自启动设置。刚下载还没挪地方的 Mac 应用是从系统给的临时位置运行的，这时登记的开机启动项会指向一个之后就不存在的路径，所以不登记。
  if (!isTestRun && !Runtime.isTranslocated(process.execPath)) {
    app.setLoginItemSettings({
      openAtLogin: windowSettings.openAtLogin !== false,
      openAsHidden: config.openAsHidden
    });
  }

  // 加载主页面
  if (isMac) {
    if (windowMode.isDesktop()) Runtime.applyDesktopLayer(mainWindow);
    mainWindow.once('ready-to-show', () => {
      keepWindowInsideWorkArea(mainWindow);
      if (windowMode.isDesktop()) {
        mainWindow.showInactive();
        Runtime.applyDesktopLayer(mainWindow);
      } else showCalendarForEditing();
    });
    mainWindow.on('blur', () => {
      if (editingOnMac && windowMode.isDesktop() && !nativeDialogOpen) {
        editingOnMac = false;
        Runtime.applyDesktopLayer(mainWindow);
      }
    });
    mainWindow.on('resize', saveWindowBounds);
    mainWindow.on('moved', saveWindowBounds);
  } else if (isWindows) {
    mainWindow.once('ready-to-show', () => { keepWindowInsideWorkArea(mainWindow); if (!config.openAsHidden) mainWindow.showInactive(); });
    mainWindow.on('resize', saveWindowBounds);
    mainWindow.on('moved', saveWindowBounds);
  }
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // 将超链接在系统默认浏览器中打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (/^https?:\/\//i.test(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  buildApplicationMenu();

  // 创建系统托盘图标
  if (!tray) createTray();
  if (isMac) applyMacDockPresence();

  // 窗口关闭事件
  mainWindow.on('close', (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    windowPointerDrag.reset();
    windowPointerDrag = null;
    windowDragRegions = null;
    windowLayout.dispose();
    windowLayout = null;
    mainWindow = null;
  });
}

/**
 * 注册窗口位置的守护。
 * 必须等 app ready 之后再调用——screen 模块在 ready 之前使用会直接抛异常。
 */
// 仅开发环境：把窗口移到指定位置，用于验证越界自动修正。打包后不注册。
if (!app.isPackaged) {
  ipcMain.on('test-move-window', (event, y) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) return;
    const bounds = window.getBounds();
    window.setBounds({ x: bounds.x, y: Math.round(y), width: bounds.width, height: bounds.height });
  });
}

function startWindowBoundsGuard() {
  // Only repair an unreachable header after the display layout changes.
  screen.on('display-metrics-changed', () => keepWindowInsideWorkArea(mainWindow));
  screen.on('display-removed', () => keepWindowInsideWorkArea(mainWindow));
  screen.on('display-metrics-changed', () => windowSize.workAreaChanged());
  screen.on('display-removed', () => windowSize.workAreaChanged());
}

function saveWindowBounds() {
  if (isTestRun || !mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
  clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    windowSettings.bounds = mainWindow.getBounds();
    persistWindowSettings();
  }, 300);
}

function showCalendarForEditing() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (isMac) {
    editingOnMac = true;
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setFocusable(true);
    // 普通窗口模式：窗口是按桌面层建的，这里把“所有桌面空间都显示、不跟着调度中心走”那几项去掉。
    if (!windowMode.isDesktop()) Runtime.applyNormalLayer(mainWindow);
  }
  mainWindow.show();
  mainWindow.focus();
}

// Mac：桌面模式不占程序坞（只有菜单栏图标），普通窗口模式出现在程序坞。
let lastDockShowAt = 0, dockHideTimer = null;
function applyMacDockPresence() {
  clearTimeout(dockHideTimer);
  if (!windowMode.isDesktop()) {
    lastDockShowAt = Date.now();
    Promise.resolve(app.dock?.show()).catch(() => {});
    return;
  }
  // 没有菜单栏图标时不收起程序坞图标，否则就没有地方能把窗口叫出来了。
  if (!tray) return;
  // 图标刚出现在程序坞就马上收回，系统可能留下一个多余的图标；隔一会儿再收。
  const wait = lastDockShowAt + 1500 - Date.now();
  if (wait > 0) dockHideTimer = setTimeout(applyMacDockPresence, wait);
  else app.setActivationPolicy('accessory');
}

// 切换窗口模式后让窗口立刻按新模式摆好（设置已由 window-mode.js 改好并保存）。
function applyWindowMode(desktop) {
  if (isMac) {
    applyMacDockPresence();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (desktop) returnCalendarToDesktop();
    else showCalendarForEditing();
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setSkipTaskbar(desktop);
  }
}

// This rescue action belongs to native menus, so it remains visible even when
// the calendar and its in-page menu have been made almost transparent.
function restoreFullWindowOpacity() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  windowOpacity.set(1);
  windowOpacity.flush();
  showCalendarForEditing();
  if (isMac) app.focus({ steal: true });
}

function returnCalendarToDesktop() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // 普通窗口模式下没有“桌面层”；要回去得先在“窗口模式”里切回桌面模式。
  if (!windowMode.isDesktop()) return;
  editingOnMac = false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.showInactive();
  Runtime.applyDesktopLayer(mainWindow);
}

// 应用菜单：启动时和切换界面语言后重建。
function buildApplicationMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu', label: T('岁时') }] : []),
      { role: 'editMenu', label: T('编辑') },
      {
        label: T('文件'),
        submenu: [
          {
            label: T('导出完整备份'),
            click: () => {
              mainWindow.webContents.executeJavaScript("ChronicleJournalSettings.export('complete')");
            }
          },
          {
            label: T('导入数据'),
            click: () => {
              mainWindow.webContents.executeJavaScript('ChronicleJournalSettings.import()');
            }
          },
          { type: 'separator' },
          {
            label: T('退出'),
            accelerator: 'CommandOrControl+Q',
            click: () => {
              app.quit();
            }
          }
        ]
      },
      {
        label: T('视图'),
        submenu: [
          { label: T('恢复完全不透明'), accelerator: 'CommandOrControl+Shift+0', click: restoreFullWindowOpacity },
          { type: 'separator' },
          ...(isMac ? [
            { label: T('打开岁时'), accelerator: 'CommandOrControl+Shift+E', click: showCalendarForEditing },
            ...(windowMode.isDesktop() ? [{ label: T('回到桌面层'), accelerator: 'CommandOrControl+Shift+D', click: returnCalendarToDesktop }] : [])
          ] : []),
          windowModeMenuItem(),
          { type: 'separator' },
          {
            label: T('全屏'),
            accelerator: 'F11',
            click: () => {
              mainWindow.setFullScreen(!mainWindow.isFullScreen());
            }
          },
          { type: 'separator' },
          {
            label: T('刷新'),
            accelerator: 'CommandOrControl+R',
            click: () => {
              mainWindow.reload();
            }
          },
          {
            label: T('开发者工具'),
            accelerator: 'F12',
            click: () => {
              mainWindow.webContents.toggleDevTools();
            }
          }
        ]
      },
      {
        label: T('窗口'),
        submenu: [
          {
            label: T('最小化'),
            accelerator: 'CommandOrControl+M',
            click: () => {
              mainWindow.minimize();
            }
          },
          {
            label: T('最大化'),
            click: () => {
              if (mainWindow.isMaximized()) {
                mainWindow.unmaximize();
              } else {
                mainWindow.maximize();
              }
            }
          },
          { type: 'separator' },
          {
            label: T('关闭'),
            accelerator: 'CommandOrControl+W',
            click: () => {
              mainWindow.close();
            }
          }
        ]
      },
      {
        label: T('帮助'),
        submenu: [
          {
            label: T('关于'),
            click: () => {
              dialog.showMessageBox(mainWindow, { type: 'info', title: T('关于岁时'),
                message: T('岁时') + ' ' + app.getVersion(), detail: T('日历 · 日记 · 待办 · 备忘录 · 时间轴 · 回顾'), buttons: [T('好')] });
            }
          }
        ]
      }
  ]));
}

// 菜单栏图标、托盘图标和“视图”菜单里的“窗口模式”，Mac 与 Windows 共用。
function windowModeMenuItem() {
  const desktop = windowMode.isDesktop();
  return { label: T('窗口模式'), submenu: [
    { label: isMac ? T('桌面模式（贴在桌面，不占程序坞）') : T('桌面模式（不占任务栏）'),
      type: 'radio', checked: desktop, click: () => windowMode.set('desktop') },
    { label: isMac ? T('普通窗口（显示在程序坞）') : T('普通窗口（显示在任务栏）'),
      type: 'radio', checked: !desktop, click: () => windowMode.set('app') }
  ] };
}

function createMacTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'styles', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip(T('岁时 · 日历与生活记录'));
  const rebuildMenu = () => {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: T('打开岁时'), click: showCalendarForEditing },
      { label: T('恢复完全不透明'), click: restoreFullWindowOpacity },
      ...(windowMode.isDesktop() ? [{ label: T('回到桌面层'), click: returnCalendarToDesktop }] : []),
      { label: T('隐藏岁时'), click: () => mainWindow.hide() },
      { type: 'separator' },
      windowModeMenuItem(),
      { label: T('登录时自动启动'), type: 'checkbox', checked: macSettings.openAtLogin,
        click: item => {
          macSettings.openAtLogin = item.checked;
          Runtime.saveMacSettings(applicationDir, macSettings);
          app.setLoginItemSettings({ openAtLogin: item.checked });
        } },
      { label: T('坚果云自动同步'), type: 'checkbox', checked: macSettings.cloudSync,
        click: item => {
          macSettings.cloudSync = item.checked;
          Runtime.saveMacSettings(applicationDir, macSettings);
          memoRuntime?.refreshSync().catch(() => {});
          usageRuntime?.refreshSync().catch(() => {});
          mainWindow.webContents.send('cloud-sync-enabled-changed');
        } },
      { label: T('打开数据文件夹'), click: () => shell.openPath(applicationDir) },
      { type: 'separator' },
      { label: T('退出岁时'), accelerator: 'Command+Q', click: () => app.quit() }
    ]));
  };
  rebuildMenu();
  tray.rebuildMenu = rebuildMenu;
  tray.refreshLanguage = () => { tray.setToolTip(T('岁时 · 日历与生活记录')); rebuildMenu(); };
  return tray;
}

function createTray() {
  if (isMac) {
    try { createMacTray(); } catch (error) { console.error('创建菜单栏失败：', error); }
    return;
  }
  // 创建系统托盘图标（如果有图标文件）
  const iconPath = path.join(__dirname, 'icon.png');
  try {
    tray = new Tray(iconPath);
    const rebuildMenu = () => tray.setContextMenu(Menu.buildFromTemplate([
      { label: T('恢复完全不透明'), click: restoreFullWindowOpacity },
      {
        label: T('显示窗口'),
        click: () => {
          mainWindow.show();
        }
      },
      { type: 'separator' },
      windowModeMenuItem(),
      { label: T('登录时自动启动'), type: 'checkbox', checked: windowSettings.openAtLogin !== false,
        click: item => {
          windowSettings.openAtLogin = item.checked;
          persistWindowSettings();
          app.setLoginItemSettings({ openAtLogin: item.checked, openAsHidden: config.openAsHidden });
        } },
      { label: T('坚果云自动同步'), type: 'checkbox', checked: windowSettings.cloudSync !== false,
        click: item => {
          windowSettings.cloudSync = item.checked;
          persistWindowSettings();
          memoRuntime?.refreshSync().catch(() => {});
          usageRuntime?.refreshSync().catch(() => {});
          mainWindow.webContents.send('cloud-sync-enabled-changed');
        } },
      { label: T('打开数据文件夹'), click: () => shell.openPath(applicationDir) },
      { type: 'separator' },
      {
        label: T('退出'),
        click: () => {
          app.isQuiting = true;
          app.quit();
        }
      }
    ]));
    
    tray.setToolTip(T('岁时'));
    rebuildMenu();
    tray.rebuildMenu = rebuildMenu;
    tray.refreshLanguage = () => { tray.setToolTip(T('岁时')); rebuildMenu(); };
    
    // 点击托盘图标显示窗口
    tray.on('click', () => {
      if (mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        mainWindow.show();
      }
    });
  } catch (error) {
    console.log('托盘图标创建失败（可能缺少图标文件）');
  }
}

// 应用准备就绪
if (hasSingleInstanceLock) {
  app.whenReady().then(() => {
    I18n.init(readLanguagePreference(), systemLocales());
    if (isWindows && !isTestRun) {
      try { Runtime.ensureWindowsNotificationShortcut({ app, shell }); }
      catch (_) { console.warn('Chronicle 提醒快捷方式暂未创建。'); }
    }
    if (!isTestRun) {
      try { require('./shared/diary-tag-migration').applyPending(applicationDir); }
      catch (_) { dialog.showErrorBox(T('标签合并尚未完成'), T('原始日记已保留。请重新打开岁时重试；待处理的合并任务也已保留。')); }
      try {
        const result = require('./shared/desktop-daily-routine-consolidation').applyPending(applicationDir);
        if (result.status !== 'none') consolidationNotice = result;
      } catch (_) {
        dialog.showErrorBox(T('Daily Routine 整理尚未完成'), T('请核对待处理任务后重试。'));
      }
    }
    memoRuntime = require('./shared/desktop-memo-runtime').register({
      electron: require('electron'), dataDir: applicationDir,
      downloadsDir: app.getPath('downloads'), getWindow: () => mainWindow,
      testMode: isTestRun,
      cloudEnabled: () => process.env.CALENDAR_DISABLE_SYNC !== '1' && windowSettings.cloudSync !== false,
      withDialog: async action => {
        if (nativeDialogOpen) return { status: 'canceled' };
        const restoreDesktop = isMac && !editingOnMac;
        nativeDialogOpen = true;
        if (isMac) showCalendarForEditing();
        try { return await action(); }
        finally {
          nativeDialogOpen = false;
          if (restoreDesktop && mainWindow && !mainWindow.isDestroyed()) returnCalendarToDesktop();
        }
      }
    });
    memoRuntime.start().catch(() => {});
    usageRuntime = require('./shared/desktop-usage-runtime').register({
      ipcMain, dataDir: applicationDir, appVersion: app.getVersion(), powerMonitor, dialog,
      helperPath: isWindows && app.isPackaged
        ? path.join(process.resourcesPath, 'native', 'usage-capture-windows.exe')
        : path.join(__dirname, 'native', isWindows ? 'usage-capture-windows.exe' : 'usage-capture'),
      downloadsDir: app.getPath('downloads'),
      getFileIcon: (file, options) => app.getFileIcon(file, options),
      getWindow: () => mainWindow, testMode: isTestRun,
      cloudEnabled: () => process.env.CALENDAR_DISABLE_SYNC !== '1' && windowSettings.cloudSync !== false,
      withDialog: async action => {
        if (nativeDialogOpen) return { status: 'canceled' };
        const restoreDesktop = isMac && !editingOnMac;
        nativeDialogOpen = true;
        if (isMac) showCalendarForEditing();
        try { return await action(); }
        finally {
          nativeDialogOpen = false;
          if (restoreDesktop && mainWindow && !mainWindow.isDestroyed()) returnCalendarToDesktop();
        }
      }
    });
    usageRuntime.start().catch(() => {});
    createWindow();
    if (consolidationNotice) mainWindow.once('ready-to-show', async () => {
      const result = consolidationNotice; consolidationNotice = null;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const restoreDesktop = isMac && !editingOnMac;
      nativeDialogOpen = true; showCalendarForEditing();
      try {
        const c = result.counts;
        const done = c.alreadyApplied
          ? T('本次：{trash} 篇已完整迁入日历的日记移入回收站；{strip} 篇保留其他内容；{keep} 篇仅补充日历记录信息。另有 {n} 个日期之前已完成，本次未重复处理。', { trash: c.trash, strip: c.strip, keep: c.keep, n: c.alreadyApplied })
          : T('本次：{trash} 篇已完整迁入日历的日记移入回收站；{strip} 篇保留其他内容；{keep} 篇仅补充日历记录信息。', { trash: c.trash, strip: c.strip, keep: c.keep });
        const held = c.skipped
          ? T('{hold} 个有差异的日期仍保留原样；另有 {n} 个日期内容已变化，已跳过。', { hold: c.hold, n: c.skipped })
          : T('{hold} 个有差异的日期仍保留原样。', { hold: c.hold });
        const choice = await dialog.showMessageBox(mainWindow, { type: 'info', title: T('Daily Routine 整理结果'),
          message: T('日历记录信息已整理'),
          detail: done + '\n' + held + '\n' + T('原文快照、历史和完整整理前备份均已保留。'),
          buttons: [T('知道了'), T('打开备份文件夹')], defaultId: 0, cancelId: 0 });
        if (choice.response === 1) await shell.openPath(result.backupDir);
      } finally { nativeDialogOpen = false; if (restoreDesktop && mainWindow && !mainWindow.isDestroyed()) returnCalendarToDesktop(); }
    });
    startWindowBoundsGuard();
    powerMonitor.on('resume', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('sync-after-resume');
    });
  });
}

// 所有窗口关闭时退出（macOS 除外）
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// 应用激活时创建窗口（macOS）
app.on('activate', () => {
  if (!hasSingleInstanceLock) return;
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else if (isMac) showCalendarForEditing();
});

// IPC 通信 - 窗口控制
ipcMain.on('window-minimize', () => {
  if (mainWindow) {
    // Mac 桌面模式没有程序坞图标可以收进去，所以是隐藏；普通窗口模式和 Windows 是真的最小化。
    if (isMac && windowMode.isDesktop()) mainWindow.hide();
    else mainWindow.minimize();
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow) {
    mainWindow.close();
  }
});

// 返回程序自身的资源目录，用于读取随包发布的默认同步配置。
ipcMain.on('get-app-path', (event) => {
  event.returnValue = app.getAppPath();
});

// 返回窗口所在屏幕的可用高度，供页面判断内容是否放得下。
ipcMain.on('get-work-area-height', (event) => {
  try {
    const window = BrowserWindow.fromWebContents(event.sender);
    // 必须和主进程限制窗口高度时用同一块屏，否则两边算的可用高度不一致，
    // 内容会按大的算、窗口按小的限，多出来的部分就被裁掉了。
    event.returnValue = window && !window.isDestroyed()
      ? displayForWindow(window).workArea.height
      : screen.getPrimaryDisplay().workArea.height;
  } catch (error) {
    event.returnValue = 0;
  }
});

/**
 * 判断窗口"属于"哪块屏幕。
 *
 * 不能用 screen.getDisplayMatching：它按重叠面积算，窗口一变高、底部探到
 * 相邻显示器，就可能被判给另一块屏。多显示器上下排列时尤其容易翻车——
 * 渲染层按这块屏的高度算内容，主进程却按那块屏的高度限制窗口，内容就被裁掉。
 * 改成看窗口顶部中点落在哪块屏，结果稳定，也符合"我把它拖到哪块屏"的直觉。
 */
function displayForWindow(window) {
  const bounds = window.getBounds();
  return screen.getDisplayNearestPoint({
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + 40)
  });
}

function keepWindowInsideWorkArea(window) {
  if (!window || window.isDestroyed() || window.isMinimized()) return;
  if (window === mainWindow && windowLayout) windowLayout.requestRecovery();
}

ipcMain.on('resize-window-to-content', (event, requestedHeight) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const height = Math.ceil(Number(requestedHeight));

  if (
    !window ||
    window.isDestroyed() ||
    !config.widgetMode ||
    !windowSize.isAutomatic() ||
    (!isMac && window.isMaximized()) ||
    window.isFullScreen() ||
    !Number.isFinite(height)
  ) {
    return;
  }

  if (window === mainWindow && windowLayout) windowLayout.requestFit(height);
});

function isMainWindowDragEvent(event) {
  return mainWindow && !mainWindow.isDestroyed() && windowPointerDrag &&
    event.sender === mainWindow.webContents;
}

function updateWindowDragRegions(event, regions) {
  if (!isMainWindowDragEvent(event)) return false;
  const contentBounds = mainWindow.getContentBounds();
  const outerBounds = mainWindow.getBounds();
  const normalized = normalizeDragRegions(regions, contentBounds, event.sender.getZoomFactor());
  if (normalized === null) return false;
  // Reported rectangles start at the web content origin; recovery starts at
  // the outer window origin. Framed Windows windows add a border/title offset.
  windowDragRegions = normalized.map(region => ({
    ...region,
    x: region.x + contentBounds.x - outerBounds.x,
    y: region.y + contentBounds.y - outerBounds.y
  }));
  return true;
}
ipcMain.on('window-drag-regions', updateWindowDragRegions);

ipcMain.on('window-drag-start', (event, point) => {
  if (isMainWindowDragEvent(event) && !nativeDialogOpen) windowPointerDrag.start(point);
});
ipcMain.on('window-drag-move', (event, point) => {
  if (isMainWindowDragEvent(event)) windowPointerDrag.move(point);
});
ipcMain.on('window-drag-end', (event, point) => {
  if (isMainWindowDragEvent(event)) windowPointerDrag.end(point);
});

ipcMain.on('app-quit', () => {
  app.isQuiting = true;
  app.quit();
});

// 返回数据文件应存放的目录：
// 打包后 = 可执行文件（我的日历.exe）所在目录，使每个程序副本各自独立；
// 开发运行（electron .）= 项目目录。
ipcMain.on('language-changed', (_event, language) => {
  I18n.init(readLanguagePreference() ?? language, systemLocales());
  buildApplicationMenu();
  try { tray?.refreshLanguage?.(); } catch (_) { /* 托盘可能不存在 */ }
});

ipcMain.on('get-data-dir', (event) => {
  event.returnValue = applicationDir;
});

ipcMain.on('get-app-info', event => {
  event.returnValue = event.sender === mainWindow?.webContents
    ? { name: 'Suishi', version: app.getVersion(), platform: process.platform } : null;
});
ipcMain.on('window-theme-background', (event, color) => {
  if (isWindows && event.sender === mainWindow?.webContents && /^#[0-9a-f]{6}$/i.test(color)) mainWindow.setBackgroundColor(color);
});


// Mac .app 使用相邻的 my_calendar 数据目录，不写进应用包。
ipcMain.on('get-cloud-sync-enabled', (event) => {
  event.returnValue = process.env.CALENDAR_DISABLE_SYNC !== '1' && windowSettings.cloudSync !== false;
});

let memoQuitRequest = null;
ipcMain.on('memo-quit-ready', (event, requestId, saved) => {
  if (event.sender !== mainWindow?.webContents || memoQuitRequest?.id !== requestId) return;
  memoQuitRequest.finish(saved === true);
});
function flushMemoEditorBeforeQuit() {
  if (isTestRun || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return Promise.resolve(true);
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    const finish = saved => { clearTimeout(timer); memoQuitRequest = null; resolve(saved); };
    const timer = setTimeout(() => finish(false), 10000);
    memoQuitRequest = { id, finish };
    mainWindow.webContents.send('memo-before-quit', id);
  });
}
app.on('before-quit', event => {
  if ((usageRuntime || memoRuntime) && !usageQuitReady) {
    event.preventDefault();
    if (!usageQuitPending) {
      usageQuitPending = true;
      (async () => {
        if (!await flushMemoEditorBeforeQuit()) { usageQuitPending = false; return; }
        await Promise.allSettled([usageRuntime?.stop(), memoRuntime?.stop()]);
        usageQuitReady = true;
        app.quit();
      })().catch(() => { usageQuitPending = false; });
    }
    return;
  }
  app.isQuiting = true;
  windowOpacity.flush();
  windowSize.flush();
  clearTimeout(boundsSaveTimer);
  if (!isTestRun && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMaximized() && !mainWindow.isFullScreen()) {
    windowSettings.bounds = mainWindow.getBounds();
    persistWindowSettings();
  }
});

// Export through a native save panel so the chosen location and actual write
// result are known. A Blob download cannot provide either guarantee.
let backupExportInProgress = false;
async function exportCalendarBackup(event, payload) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    return { status: 'error', error: T('导出窗口已失效，请重新打开日历。') };
  }
  if (backupExportInProgress) return { status: 'busy' };
  backupExportInProgress = true;
  const restoreDesktop = isMac && !editingOnMac;
  nativeDialogOpen = true;
  try {
    showCalendarForEditing();
    if (isMac) app.focus({ steal: true });
    const result = await BackupExport.saveBackupWithDialog({
      payload, parentWindow: mainWindow, dialog,
      settingsPath: path.join(profileDir, 'export-settings.json'),
      downloadsDirectory: app.getPath('downloads')
    });
    if (!mainWindow || mainWindow.isDestroyed()) return result;
    if (result.status === 'saved') {
      try {
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'info', title: T('日历备份'), message: T('备份已保存'),
          detail: result.filePath,
          buttons: [T('完成'), T('在文件夹中显示')], defaultId: 0, cancelId: 0
        });
        if (choice.response === 1) shell.showItemInFolder(result.filePath);
        return { ...result, notified: true };
      } catch (_) {
        // A notification problem must not misreport a completed disk write.
        return result;
      }
    }
    if (result.status === 'error') {
      try {
        await dialog.showMessageBox(mainWindow, {
          type: 'error', title: T('日历备份'), message: T('备份未保存'),
          detail: result.error, buttons: [T('确定')]
        });
        return { ...result, notified: true };
      } catch (_) {
        return result;
      }
    }
    return result;
  } finally {
    nativeDialogOpen = false;
    backupExportInProgress = false;
    if (restoreDesktop && mainWindow && !mainWindow.isDestroyed()) returnCalendarToDesktop();
  }
}
ipcMain.handle('export-calendar-backup', exportCalendarBackup);
