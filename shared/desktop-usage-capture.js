'use strict';

const { spawn } = require('node:child_process');
const I18n = require('./i18n.js');
const T = (...args) => I18n.t(...args);

// Main-process adapter. Native helpers alone read AppKit/AX or Win32 focus/session APIs.
// Dependencies are injectable for tests; production never needs a web server.
function startNativeUsageCapture(options = {}) {
  const windows = options.platform === 'win32';
  const spawnProcess = options.spawn || spawn;
  const now = options.now || Date.now;
  const mono = options.monotonicNow || (() => Number(process.hrtime.bigint()) / 1e6);
  const onSample = typeof options.onSample === 'function' ? options.onSample : () => {};
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
  const monitor = options.powerMonitor;
  let child = null, stopped = false, restarting = null, closeTimer = null;
  let captureTitles = options.captureTitles === true;
  let idleThreshold = Math.max(30, Math.min(3600, Number(options.idleThreshold) || 180));
  let latest = null, output = '', retry = 0, sleeping = false;
  let titlePermission = captureTitles ? 'denied' : 'not-requested';
  let locked = false, lockStateKnown = false;
  const subscriptions = [];
  let settleStop = null;

  const status = (state, detail = {}) => onStatus({ state, titlePermission, captureTitles, ...detail });
  function lockFromSystem() {
    try {
      const state = monitor?.getSystemIdleState?.(idleThreshold);
      if (['active', 'idle', 'locked'].includes(state)) {
        locked = state === 'locked'; lockStateKnown = true;
      }
    } catch (_) { /* Unavailable lock state must not stop app usage capture. */ }
  }
  lockFromSystem();

  function send(command) {
    if (!child?.stdin?.writable || child.killed) return false;
    try { child.stdin.write(JSON.stringify(command) + '\n'); return true; } catch (_) { return false; }
  }
  function publish(value, reason) {
    if (windows && value.lockStateKnown === true && typeof value.locked === 'boolean') {
      locked = value.locked; lockStateKnown = true;
    }
    let idleSeconds = value.idleSeconds;
    try { if (reason && monitor?.getSystemIdleTime) idleSeconds = monitor.getSystemIdleTime(); } catch (_) {}
    const sample = { ...value, locked, lockStateKnown, captureTitles,
      systemState: sleeping ? 'sleeping' : value.systemState,
      idleSeconds: Math.max(0, Number.isFinite(idleSeconds) ? idleSeconds : 0) };
    if (reason) Object.assign(sample, { timestamp: now(), monotonicMs: mono(), reason });
    if (!captureTitles || value.titlePermission !== 'granted' || locked || sample.idleSeconds >= idleThreshold || sample.systemState === 'sleeping' || sample.displayState === 'off') delete sample.windowTitle;
    latest = sample;
    onSample(sample);
  }
  function event(reason, update) {
    if (stopped) return;
    update?.();
    // No fabricated startup app: before the first native sample, just wait.
    if (latest) publish({ ...latest, locked, lockStateKnown, systemState: sleeping ? 'sleeping' : 'awake' }, reason);
    send({ command: 'configure', captureTitles, locked, idleThreshold });
    send({ command: 'sample' });
  }
  function subscribe(name, handler) {
    if (!monitor?.on) return;
    monitor.on(name, handler); subscriptions.push([name, handler]);
  }
  subscribe('lock-screen', () => event('lock-screen', () => { locked = true; lockStateKnown = true; }));
  subscribe('unlock-screen', () => event('unlock-screen', () => { locked = false; lockStateKnown = true; }));
  subscribe('suspend', () => event('system-sleep', () => { sleeping = true; }));
  subscribe('resume', () => event('system-wake', () => { sleeping = false; lockFromSystem(); }));

  function finishStop() {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = null;
    if (settleStop) { settleStop(); settleStop = null; }
  }
  function launch() {
    if (stopped) return;
    status('starting'); output = ''; latest = null;
    try {
      child = spawnProcess(options.helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (_) {
      status('error', { error: T('采集程序无法启动') }); scheduleRestart(); return;
    }
    const current = child;
    current.stdin?.on?.('error', () => {});
    current.stdout.setEncoding?.('utf8');
    current.stdout.on('data', chunk => {
      if (current !== child) return;
      output += chunk.toString('utf8');
      if (output.length > 65536) { output = ''; status('error', { error: T('采集输出异常，正在重新启动') }); current.kill('SIGTERM'); return; }
      let newline;
      while ((newline = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, newline); output = output.slice(newline + 1);
        let value; try { value = JSON.parse(line); } catch (_) { continue; }
        if (value.type === 'ready') {
          retry = 0; status('running'); send({ command: 'configure', captureTitles, locked, idleThreshold });
        } else if (value.type === 'permission') {
          titlePermission = value.titlePermission === 'granted' ? 'granted' : 'denied'; status('running');
        } else if (value.type === 'sample' && validSample(value)) {
          const nextPermission = captureTitles ? value.titlePermission : 'not-requested';
          if (['granted', 'denied', 'not-requested'].includes(nextPermission) && nextPermission !== titlePermission) {
            titlePermission = nextPermission; status('running');
          }
          // Normalize text boundaries; raw helper output is never logged.
          value.app.name = value.app.name.slice(0, 256);
          value.app.bundleId = value.app.bundleId.slice(0, 256);
          // Keep native and Electron event samples on one monotonic clock.
          value.monotonicMs = mono();
          if (typeof value.windowTitle === 'string') value.windowTitle = value.windowTitle.slice(0, 1024);
          else delete value.windowTitle;
          publish(value);
        }
      }
    });
    // Drain diagnostics without printing potential private OS/application text.
    current.stderr?.on('data', () => {});
    current.on('error', () => status('error', { error: T('采集程序暂不可用') }));
    current.on('close', () => {
      if (current !== child) return;
      child = null;
      if (stopped) { status('stopped'); finishStop(); }
      else { status('interrupted', { timestamp: now() }); scheduleRestart(); }
    });
  }
  function scheduleRestart() {
    if (stopped || restarting) return;
    restarting = setTimeout(() => { restarting = null; launch(); }, Math.min(30000, 1000 * 2 ** Math.min(retry++, 5)));
    restarting.unref?.();
  }
  launch();

  return {
    configure(next = {}) {
      if (stopped) return;
      captureTitles = next.captureTitles === true;
      if (Number.isFinite(next.idleThreshold)) idleThreshold = Math.max(30, Math.min(3600, next.idleThreshold));
      if (!captureTitles) titlePermission = 'not-requested';
      send({ command: 'configure', captureTitles, locked, idleThreshold });
      status(child ? 'running' : 'starting');
    },
    requestTitlePermission() {
      if (stopped || !captureTitles) return false;
      return send({ command: 'request-title-permission' });
    },
    stop() {
      if (stopped) return Promise.resolve();
      stopped = true;
      if (restarting) clearTimeout(restarting);
      for (const [name, handler] of subscriptions) monitor.removeListener(name, handler);
      if (!child) { status('stopped'); return Promise.resolve(); }
      return new Promise(resolve => {
        settleStop = resolve;
        send({ command: 'stop' });
        closeTimer = setTimeout(() => { child?.kill('SIGTERM'); finishStop(); }, 1500);
      });
    }
  };
}

function validSample(value) {
  return value && value.type === 'sample' && Number.isFinite(value.timestamp) && Number.isFinite(value.monotonicMs)
    && Number.isFinite(value.idleSeconds) && value.app && typeof value.app.name === 'string' && typeof value.app.bundleId === 'string'
    && ['on', 'off', 'unknown'].includes(value.displayState) && ['awake', 'sleeping'].includes(value.systemState);
}

function startMacUsageCapture(options = {}) { return startNativeUsageCapture({ ...options, platform: 'darwin' }); }
function startWindowsUsageCapture(options = {}) { return startNativeUsageCapture({ ...options, platform: 'win32' }); }
module.exports = { startMacUsageCapture, startWindowsUsageCapture, validSample };
