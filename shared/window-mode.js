'use strict';

// 电脑端的两种窗口模式，Mac 与 Windows 共用这一套：
// · 桌面模式（默认）：不出现在程序坞 / 任务栏；Mac 上贴在桌面最底层，Windows 上从托盘图标打开。
// · 普通窗口：出现在程序坞 / 任务栏，可以最小化，和其他软件的窗口一样。
// 选了哪一种记在这台电脑的窗口设置里（desktopMode，没有这一项按桌面模式），不同步到别的设备。

const MODES = ['desktop', 'app'];

function createWindowModeController({
  settings, saveSettings, apply, platform = process.platform, onChanged = () => {},
  onError = error => console.error('切换窗口模式失败：', error)
}) {
  const isDesktop = () => settings.desktopMode !== false;
  const state = () => ({ mode: isDesktop() ? 'desktop' : 'app', platform });

  function set(mode) {
    if (!MODES.includes(mode)) return state();
    const desktop = mode === 'desktop';
    if (desktop === isDesktop()) return state();
    const had = Object.prototype.hasOwnProperty.call(settings, 'desktopMode'), previous = settings.desktopMode;
    const restore = () => { if (had) settings.desktopMode = previous; else delete settings.desktopMode; };
    settings.desktopMode = desktop;
    try {
      saveSettings(settings);
    } catch (error) {
      // 没存上：设置和窗口都保持原样，下次启动也还是原来的模式。照样通知一次，让菜单和设置里的选项回到实际的模式。
      restore();
      onError(error);
      onChanged(state());
      return state();
    }
    try {
      apply(desktop);
    } catch (error) {
      // 窗口没能切过去：把设置改回去，窗口按原来的模式再摆一次。
      restore();
      try { saveSettings(settings); } catch (_) { /* 改不回文件时，下次启动按文件里的模式来 */ }
      try { apply(isDesktop()); } catch (_) { /* 保持现状 */ }
      onError(error);
    }
    onChanged(state());
    return state();
  }

  return { isDesktop, state, set };
}

function registerWindowModeIpc(ipcMain, getWindow, controller) {
  function allowed(event) {
    const window = getWindow();
    return Boolean(window && !window.isDestroyed() && event.sender === window.webContents);
  }
  ipcMain.on('get-window-mode', event => {
    event.returnValue = allowed(event) ? controller.state() : null;
  });
  ipcMain.on('set-window-mode', (event, mode) => {
    event.returnValue = allowed(event) ? controller.set(mode) : null;
  });
}

module.exports = { MODES, createWindowModeController, registerWindowModeIpc };
