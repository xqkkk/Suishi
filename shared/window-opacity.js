'use strict';

const MIN_WINDOW_OPACITY = 0.05;

function clampWindowOpacity(value, fallback = null) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(MIN_WINDOW_OPACITY, Math.min(1, value));
}

function createWindowOpacityController({
  getWindow, settings, saveSettings, schedule = setTimeout, cancel = clearTimeout,
  onError = error => console.error('保存窗口透明度失败：', error)
}) {
  let saveTimer = null;
  let dirty = false;
  const get = () => clampWindowOpacity(settings.windowOpacity, 1);

  function flush() {
    if (saveTimer !== null) cancel(saveTimer);
    saveTimer = null;
    if (!dirty) return;
    try {
      saveSettings(settings);
      dirty = false;
    } catch (error) {
      onError(error);
    }
  }

  return {
    get,
    applySaved() {
      const window = getWindow();
      if (window && !window.isDestroyed()) window.setOpacity(get());
      return get();
    },
    set(value) {
      const opacity = clampWindowOpacity(value);
      const window = getWindow();
      if (opacity === null || !window || window.isDestroyed()) return get();
      // Native opacity applies to every pixel, including text and open menus.
      window.setOpacity(opacity);
      settings.windowOpacity = opacity;
      dirty = true;
      if (saveTimer !== null) cancel(saveTimer);
      saveTimer = schedule(flush, 250);
      window.webContents.send('window-opacity-changed', opacity);
      return opacity;
    },
    flush
  };
}

function registerWindowOpacityIpc(ipcMain, getWindow, controller) {
  function allowed(event) {
    const window = getWindow();
    return Boolean(window && !window.isDestroyed() && event.sender === window.webContents);
  }
  ipcMain.on('get-window-opacity', event => {
    event.returnValue = allowed(event) ? controller.get() : null;
  });
  ipcMain.on('set-window-opacity', (event, value) => {
    event.returnValue = allowed(event) ? controller.set(value) : null;
  });
}

module.exports = { MIN_WINDOW_OPACITY, clampWindowOpacity, createWindowOpacityController, registerWindowOpacityIpc };
