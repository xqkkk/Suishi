'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Store = require('./desktop-usage-store');
const Sync = require('./usage-sync');
const Model = require('./usage-model');
const WebDAV = require('./webdav-client');
const Capture = require('./desktop-usage-capture');
const Device = require('./desktop-device');
const Icons = require('./desktop-usage-icons');
// 界面语言（错误提示、导出对话框）。测试在隔离环境里载入本文件时可能拿不到 i18n.js，那时按中文原文显示。
const I18n = (() => { try { return require('./i18n.js'); } catch (_) { return null; } })();
const T = (text, params, context) => I18n ? I18n.t(text, params, context) : String(text);
const defaults = { enabled: true, recordApplications: true, recordTitles: true, syncEnabled: true, idleThresholdSeconds: 180 };
function create(options) {
    const platform = options.platform || process.platform, supported = platform === 'darwin' || platform === 'win32';
    const settingsPath = path.join(options.dataDir, 'usage-settings.json');
    let settings, store, sync, capture, ready, stopping = false, lastSample, changedAt = 0, backgroundRead = null;
    let captureStatus = { state: supported ? 'starting' : 'unsupported', titlePermission: 'not-requested' }, error = '';
    const requestedDays = new Map();
    const iconProvider = (options.createIcons || Icons.create)({ platform, platformFor: Model.platformFor, helperPath: options.helperPath, getFileIcon: options.getFileIcon });
    const now = options.now || Date.now, monotonicMs = () => Number(process.hrtime.bigint()) / 1e6;
    function notify(force = false) {
        if (!force && now() - changedAt < 15000) return;
        changedAt = now(); const win = options.getWindow?.();
        if (win && !win.isDestroyed()) win.webContents.send('usage-updated');
    }
    async function writeSettings(value) {
        const temp = settingsPath + '.tmp'; await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 }); await fs.rename(temp, settingsPath);
    }
    async function readSyncConfig() {
        if (options.testMode || !settings.syncEnabled || options.cloudEnabled?.() === false) return { enabled: false };
        try { return JSON.parse(await fs.readFile(path.join(options.dataDir, 'sync-config.json'), 'utf8')); }
        catch (_) { return { enabled: false }; }
    }
    function status() {
        return { platform, captureSupported: supported, enabled: settings?.enabled !== false, recordTitles: settings?.recordTitles !== false,
            recordApplications: settings?.recordApplications !== false, titlePermission: captureStatus.titlePermission,
            captureState: !supported ? 'unsupported' : settings?.enabled === false ? 'paused' : captureStatus.state,
            sync: sync?.getStatus() || { status: 'idle' }, error };
    }
    function sanitizeSample(raw) {
        const sample = { ...raw };
        if (!settings.recordApplications) {
            sample.state = Model.snapshotState(raw, settings);
            delete sample.app; delete sample.appName; delete sample.bundleId;
        }
        if (!settings.recordApplications || !settings.recordTitles) { delete sample.windowTitle; delete sample.title; }
        return sample;
    }
    function ingest(raw) {
        if (stopping || !settings.enabled) return;
        const sample = sanitizeSample(raw);
        iconProvider.remember([{ ...sample, platform }]);
        // Node's monotonic clock may stop during sleep; explicit OS sleep events
        // establish that interval without comparing a suspended clock to wall time.
        if (lastSample?.systemState === 'sleeping' || sample.systemState === 'sleeping') delete sample.monotonicMs;
        lastSample = sample;
        store.observe(sample).then(() => notify()).catch(() => { error = T('使用时间暂时无法写入，原记录已保留。'); notify(true); });
    }
    function startCapture() {
        if (!supported || options.testMode || capture || !settings.enabled || stopping) return;
        capture = (options.startCapture || (platform === 'win32' ? Capture.startWindowsUsageCapture : Capture.startMacUsageCapture))({ helperPath: options.helperPath,
            powerMonitor: options.powerMonitor, captureTitles: settings.recordApplications && settings.recordTitles,
            idleThreshold: settings.idleThresholdSeconds, onSample: ingest,
            onStatus(value) {
                captureStatus = value;
                if (value.state === 'error' || value.state === 'interrupted') {
                    error = T('采集暂时中断，正在重试；中断期间标记为未记录。');
                    if (!stopping && settings.enabled) {
                        lastSample = { timestamp: now(), monotonicMs: monotonicMs(), state: 'unknown', reason: 'collector-interrupted' };
                        store.observe(lastSample).catch(() => {});
                    }
                } else if (value.state === 'running') error = '';
                if (!stopping) notify(true);
            } });
    }
    async function initialize() {
        await fs.mkdir(options.dataDir, { recursive: true });
        try { settings = { ...defaults, ...JSON.parse(await fs.readFile(settingsPath, 'utf8')) }; }
        catch (e) { if (e.code !== 'ENOENT') throw new Error(T('无法读取使用时间设置，原文件已保留。')); settings = { ...defaults, deviceId: (platform === 'win32' ? 'win-' : 'mac-') + crypto.randomUUID() }; await writeSettings(settings); }
        if (!Model.safeId(settings.deviceId)) throw new Error(T('使用时间设备编号无效，请保留原设置文件。'));
        const device = await Device.create({ platform })(options.appVersion || '');
        store = (options.createStore || Store.create)({ dataDir: options.dataDir, deviceId: settings.deviceId, deviceName: device.name, platform,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, readOnly: !supported || !!options.testMode,
            recordTitles: settings.recordTitles && settings.recordApplications, idleThresholdSeconds: settings.idleThresholdSeconds,
            onError() { error = T('使用时间写入失败，原记录已保留。'); notify(true); } });
        await store.init();
        sync = (options.createSync || Sync.create)({ store, getConfig: readSyncConfig, transport: options.transport || WebDAV.createNodeTransport(require,{dataDir:options.dataDir}),
            readOnly: !supported || !!options.testMode, onStatus() { notify(true); } });
        if (!options.testMode) sync.start();
        startCapture();
        if (supported && !settings.enabled && !options.testMode) await store.observe({ at: now(), monotonicMs: monotonicMs(), state: 'paused' });
    }
    function start() { if (!ready) ready = initialize(); return ready; }
    async function updateSettings(value = {}) {
        await start(); const next = { ...settings };
        for (const key of ['enabled', 'recordApplications', 'recordTitles', 'syncEnabled']) if (typeof value[key] === 'boolean') next[key] = value[key];
        if (value.idleThresholdSeconds !== undefined) { const seconds = Number(value.idleThresholdSeconds); if (!Number.isInteger(seconds) || seconds < 30 || seconds > 3600) throw new Error(T('空闲阈值应在 30 秒至 60 分钟之间。')); next.idleThresholdSeconds = seconds; }
        await writeSettings(next); const wasEnabled = settings.enabled; settings = next;
        store.setOptions({ recordTitles: settings.recordApplications && settings.recordTitles, idleThresholdSeconds: settings.idleThresholdSeconds });
        if (lastSample && settings.enabled) { const at = now(); ingest({ ...lastSample, at, timestamp: at, monotonicMs: monotonicMs() }); }
        if (!settings.enabled && capture) {
            await capture.stop(); capture = null;
            await store.observe({ at: now(), monotonicMs: monotonicMs(), state: 'paused' });
        } else if (!wasEnabled && settings.enabled) startCapture();
        else capture?.configure({ captureTitles: settings.recordApplications && settings.recordTitles, idleThreshold: settings.idleThresholdSeconds });
        if (!settings.syncEnabled) await sync.stop(); else if (!options.testMode) sync.start();
        notify(true); return { ...settings, ...status() };
    }
    async function query(value = {}) {
        await start(); if (value.date && !Model.validDate(value.date)) throw new Error(T('请选择有效日期。'));
        if (value.deviceId && !Model.safeId(value.deviceId)) throw new Error(T('设备编号无效。'));
        if (supported && !settings.enabled && !options.testMode) await store.observe({ at: now(), monotonicMs: monotonicMs(), state: 'paused' });
        const result = await store.query(value), key = result.date + '/' + (value.deviceId || '');
        iconProvider.remember(result.segments);
        if (!backgroundRead && !options.testMode && settings.syncEnabled && now() - (requestedDays.get(key) || 0) > 120000) {
            requestedDays.set(key, now()); if (requestedDays.size > 100) requestedDays.delete(requestedDays.keys().next().value);
            backgroundRead = sync.ensureDay({ date: result.date, deviceId: value.deviceId }).then(outcome => { if(outcome?.status==='deferred'&&outcome.retryAt>now())requestedDays.set(key,outcome.retryAt-120000);if (outcome?.downloaded > 0) notify(true); }).catch(() => {}).finally(() => { backgroundRead = null; });
        }
        const allDevices = await devices();
        return { ...result, devices: allDevices, timeZone: result.segments.length ? result.timeZone : allDevices.find(device => device.id === value.deviceId)?.timeZone || result.timeZone };
    }
    async function devices() {
        await start(); const values = [...await store.listDays(), ...sync.remoteDays()];
        const list = new Map(values.map(day => [day.deviceId, { id: day.deviceId, name: day.deviceName, timeZone: day.timeZone, platform: Model.platformFor(day) }]));
        if (supported) list.set(store.deviceId, { id: store.deviceId, name: store.deviceName, timeZone: store.timeZone, platform }); return [...list.values()];
    }
    async function stop() {
        if (stopping) return; stopping = true; iconProvider.close(); if (!ready) return; await ready.catch(() => {});
        const syncStopped = sync?.stop(); await capture?.stop(); capture = null;
        if (store && !options.testMode && supported) {
            if (!settings.enabled) await store.observe({ at: now(), monotonicMs: monotonicMs(), state: 'paused' });
            else if (lastSample) { const at = now(); await store.observe({ ...sanitizeSample(lastSample), at, timestamp: at, monotonicMs: monotonicMs() }); }
            await store.flush();
        }
        await syncStopped;
        await store?.close();
    }
    const api = { start, stop, query, devices, status: async () => { await start(); return status(); },
        icons: async value => { await start(); return stopping ? { icons: {} } : iconProvider.icons(value); },
        getSettings: async () => { await start(); return { ...settings, ...status() }; }, updateSettings,
        async refreshSync() {
            await start(); await sync.stop();
            if (!stopping && !options.testMode && settings.syncEnabled && options.cloudEnabled?.() !== false) sync.start();
            notify(true); return status();
        },
        async requestTitlePermission() { await start(); if (!supported || !capture) return status(); capture.requestTitlePermission(); return status(); },
        async syncNow(value) { await start(); return sync.syncNow(value); },
        async exportData() { await start(); return store.exportData(); }
    };
    return api;
}
function register(options) {
    const runtime = create(options);
    function handle(name, action) { options.ipcMain.handle(name, async (event, args) => {
        const win = options.getWindow(); if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error(T('使用时间窗口无效。'));
        try { return await action(args); } catch (_) { throw new Error(T('使用时间操作未完成，原记录已保留，请重试。')); }
    }); }
    for (const [name, action] of Object.entries({ query: runtime.query, icons: runtime.icons, devices: runtime.devices, status: runtime.status,
        'get-settings': runtime.getSettings, 'set-settings': runtime.updateSettings, 'request-title-permission': runtime.requestTitlePermission, 'sync-now': runtime.syncNow })) handle('usage-' + name, action);
    // 与其他系统对话框一样经 withDialog：Mac 桌面层窗口在对话框打开期间不会被压回桌面。
    const withDialog = options.withDialog || (action => action());
    handle('usage-export', () => withDialog(async () => {
        const result = await options.dialog.showSaveDialog(options.getWindow(), { title: T('导出使用时间'), defaultPath: path.join(options.downloadsDir, T('岁时-使用时间.json')), filters: [{ name: T('JSON 备份'), extensions: ['json'] }] });
        if (result.canceled || !result.filePath) return { status: 'canceled' };
        const data = await runtime.exportData(), temporary = result.filePath + '.chronicle-' + process.pid + '-' + Date.now() + '.tmp';
        try {
            const handle = await fs.open(temporary, 'wx', 0o600);
            try { await handle.writeFile(JSON.stringify(data, null, 2)); await handle.sync(); } finally { await handle.close(); }
            await fs.rename(temporary, result.filePath);
        } finally { await fs.rm(temporary, { force: true }); }
        return { status: 'saved', filePath: result.filePath };
    }));
    return runtime;
}
module.exports = { create, register, defaults };
