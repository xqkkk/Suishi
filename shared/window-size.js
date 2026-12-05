'use strict';

const MIN_MANUAL_HEIGHT = 480;
const MIN_MANUAL_WIDTH = 600;

function readDimensionPreference(settings, dimension) {
  const key = 'window' + dimension;
  return settings && settings[key + 'Mode'] === 'manual' &&
    typeof settings[key] === 'number' && Number.isFinite(settings[key]) && settings[key] > 0
    ? { mode: 'manual', [dimension.toLowerCase()]: Math.round(settings[key]) }
    : { mode: 'auto', [dimension.toLowerCase()]: null };
}
const readWindowHeightPreference = settings => readDimensionPreference(settings, 'Height');
const readWindowWidthPreference = settings => readDimensionPreference(settings, 'Width');

function dimensionLimits(workArea, bounds, dimension, origin, minimum) {
  const full = Math.max(1, Math.floor(workArea[dimension]));
  const visible = Math.floor(workArea[origin] + workArea[dimension] - Math.max(workArea[origin], bounds[origin]));
  // Fit the visible right/bottom edge without changing the chosen origin.
  // Deliberately partly parked windows retain the existing drag/recovery rule.
  const max = visible >= Math.min(minimum, full) ? Math.min(full, visible) : full;
  return { min: Math.min(minimum, max), max };
}
const heightLimits = (area, bounds) => dimensionLimits(area, bounds, 'height', 'y', MIN_MANUAL_HEIGHT);
const widthLimits = (area, bounds) => dimensionLimits(area, bounds, 'width', 'x', MIN_MANUAL_WIDTH);
function clampWindowHeight(value, limits) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(limits.min, Math.min(limits.max, Math.round(value)));
}
const clampWindowWidth = clampWindowHeight;

function createWindowSizeController({ getWindow, getWorkArea, settings, saveSettings,
  getDefaultWidth = () => 1200, schedule = setTimeout, cancel = clearTimeout,
  onError = error => console.error('保存窗口尺寸失败：', error) }) {
  let saveTimer = null;
  let dirty = false;
  let nativeResizing = null;
  let lastNotification = '';
  const preference = () => readWindowHeightPreference(settings);
  const widthPreference = () => readWindowWidthPreference(settings);
  const liveWindow = () => { const value = getWindow(); return value && !value.isDestroyed() ? value : null; };

  function state() {
    const window = liveWindow();
    if (!window) return null;
    const bounds = window.getBounds(), area = getWorkArea(), width = widthLimits(area, bounds);
    return { mode: preference().mode, height: bounds.height, ...heightLimits(area, bounds),
      widthMode: widthPreference().mode, width: bounds.width, minWidth: width.min, maxWidth: width.max,
      defaultWidth: clampWindowWidth(getDefaultWidth(), width) };
  }
  function notify() {
    const value = state(), window = liveWindow();
    if (!value || !window) return value;
    const signature = JSON.stringify(value);
    if (signature !== lastNotification) {
      lastNotification = signature;
      window.webContents.send('window-size-changed', value);
    }
    return value;
  }
  function flush() {
    if (saveTimer !== null) cancel(saveTimer);
    saveTimer = null;
    if (!dirty) return;
    try { saveSettings(settings); dirty = false; } catch (error) { onError(error); }
  }
  function saveSoon() {
    dirty = true;
    if (saveTimer !== null) cancel(saveTimer);
    saveTimer = schedule(flush, 300);
  }
  function resize(size) {
    const window = liveWindow();
    if (!window) return;
    const bounds = window.getBounds();
    if (Object.keys(size).some(key => Math.abs(bounds[key] - size[key]) >= 1)) window.setBounds({ ...bounds, ...size }, false);
  }
  function setManualPreference(dimension, value) {
    const key = 'window' + dimension;
    settings[key + 'Mode'] = 'manual'; settings[key] = value;
    saveSoon();
  }
  const clampWidth = (value, current) => clampWindowWidth(value, { min: current.minWidth, max: current.maxWidth });

  return {
    state,
    isAutomatic: () => preference().mode === 'auto',
    applySaved() {
      nativeResizing = null;
      const height = preference(), width = widthPreference(), current = state(), size = {};
      if (current) {
        if (height.mode === 'manual') size.height = clampWindowHeight(height.height, current);
        if (width.mode === 'manual') size.width = clampWidth(width.width, current);
        resize(size);
      }
      return notify();
    },
    setHeight(value) {
      const current = state();
      if (!current) return null;
      const height = clampWindowHeight(value, current);
      if (height === null) return current;
      setManualPreference('Height', height); resize({ height });
      return notify();
    },
    setWidth(value) {
      const current = state();
      if (!current) return null;
      const width = clampWidth(value, current);
      if (width === null) return current;
      setManualPreference('Width', width); resize({ width });
      return notify();
    },
    resetAutomatic() {
      if (nativeResizing) nativeResizing.height = false;
      settings.windowHeightMode = 'auto'; delete settings.windowHeight;
      saveSoon();
      return notify();
    },
    resetWidth() {
      if (nativeResizing) nativeResizing.width = false;
      settings.windowWidthMode = 'auto'; delete settings.windowWidth;
      const current = state();
      if (current) resize({ width: current.defaultWidth });
      saveSoon();
      return notify();
    },
    beginNativeResize(newBounds) {
      const current = state();
      if (!current) return;
      if (!nativeResizing) nativeResizing = { height: false, width: false };
      // A horizontal edge gesture must not disable automatic content height.
      for (const dimension of ['height', 'width']) if (Number.isFinite(newBounds?.[dimension]) && Math.abs(newBounds[dimension] - current[dimension]) >= 1) {
        nativeResizing[dimension] = true;
        const value = dimension === 'height' ? clampWindowHeight(newBounds.height, current) : clampWidth(newBounds.width, current);
        setManualPreference(dimension === 'height' ? 'Height' : 'Width', value);
      }
      notify();
    },
    onResize() {
      const current = state();
      if (current && nativeResizing) {
        if (nativeResizing.height) setManualPreference('Height', clampWindowHeight(current.height, current));
        if (nativeResizing.width) setManualPreference('Width', clampWidth(current.width, current));
      }
      return notify();
    },
    endNativeResize() {
      if (!nativeResizing) return notify();
      const axes = nativeResizing; nativeResizing = null;
      const current = state(), size = {};
      if (current) {
        if (axes.height) { size.height = clampWindowHeight(current.height, current); setManualPreference('Height', size.height); }
        if (axes.width) { size.width = clampWidth(current.width, current); setManualPreference('Width', size.width); }
        resize(size);
      }
      return notify();
    },
    workAreaChanged() {
      const current = state(), size = {};
      if (current && !nativeResizing) {
        if (preference().mode === 'manual') size.height = clampWindowHeight(preference().height, current);
        if (widthPreference().mode === 'manual') size.width = clampWidth(widthPreference().width, current);
        else if (current.width > current.maxWidth) size.width = current.maxWidth;
        resize(size);
      }
      return notify();
    },
    notify,
    flush
  };
}

function registerWindowSizeIpc(ipcMain, getWindow, controller) {
  const allowed = event => {
    const window = getWindow();
    return Boolean(window && !window.isDestroyed() && event.sender === window.webContents);
  };
  ipcMain.on('get-window-size', event => { event.returnValue = allowed(event) ? controller.state() : null; });
  ipcMain.on('set-window-height', (event, height) => { event.returnValue = allowed(event) ? controller.setHeight(height) : null; });
  ipcMain.on('reset-window-height', event => { event.returnValue = allowed(event) ? controller.resetAutomatic() : null; });
  ipcMain.on('set-window-width', (event, width) => { event.returnValue = allowed(event) ? controller.setWidth(width) : null; });
  ipcMain.on('reset-window-width', event => { event.returnValue = allowed(event) ? controller.resetWidth() : null; });
}

module.exports = { MIN_MANUAL_HEIGHT, MIN_MANUAL_WIDTH, readWindowHeightPreference, readWindowWidthPreference,
  heightLimits, widthLimits, clampWindowHeight, clampWindowWidth, createWindowSizeController, registerWindowSizeIpc };
