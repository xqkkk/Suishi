'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const Model = require('./sync-model');
const DesktopStorage = require('./desktop-storage');
const Media = require('./media-store');
const Backup = require('./diary-backup');
const Importers = require('./diary-importers');
const WebDAV = require('./webdav-client');
const { writeAtomic } = require('./export-backup');
const Device = require('./desktop-device');
const I18n = require('./i18n.js');
const T = (...a) => I18n.t(...a);
// 默认提醒语按中文原文保存；显示时译成当前界面语言，原样存回的译文仍记作默认提醒语。
const DEFAULT_REMINDER = '留一点时间，记下今天。';
const shownReminder = message => message === DEFAULT_REMINDER ? T('留一点时间，记下今天。') : message;
const savedReminder = message => message === shownReminder(DEFAULT_REMINDER) ? DEFAULT_REMINDER : message;

function createStorage(dataDir) {
    const directory = path.join(dataDir, 'media');
    fs.mkdirSync(directory, { recursive: true });
    const file = name => {
        if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,220}$/.test(name) || name.includes('..')) throw new Error(T('附件文件名无效'));
        return path.join(directory, name);
    };
    return {
        has: async name => fs.existsSync(file(name)),
        write: async (name, bytes) => { const target = file(name), temp = target + '.tmp'; await fsp.writeFile(temp, Buffer.from(bytes), { mode: 0o600 }); await fsp.rename(temp, target); },
        readBase64: async name => { try { return (await fsp.readFile(file(name))).toString('base64'); } catch (_) { return null; } },
        url: async name => pathToFileURL(file(name)).href,
        list: async () => fsp.readdir(directory), remove: async name => { await fsp.unlink(file(name)).catch(() => {}); }
    };
}
function register(options) {
    const { electron, dataDir, getWindow, withDialog, isTestRun } = options;
    const { app, ipcMain, dialog, BrowserWindow, Notification, systemPreferences } = electron;
    const dataFile = path.join(dataDir, 'calendar_storage.json'), settingsFile = path.join(dataDir, 'journal-settings.json');
    // 数据在 SQLite 数据库里（见 desktop-storage.js）；这里只读取，得到与旧 JSON 文件同样形状的内容。
    const readStorage = () => DesktopStorage.readFile(fs, dataFile);
    const readDoc = () => Model.normalizeDoc(JSON.parse(readStorage().syncDoc || '{}'));
    const allowed = event => { const win = getWindow(); return Boolean(win && !win.isDestroyed() && event.sender === win.webContents); };
    const guard = fn => async (event, args) => { if (!allowed(event)) return { status: 'error', error: T('窗口无权执行此操作') }; try { return await fn(args || {}); } catch (_) { return { status: 'error', error: T('操作未完成，现有数据已保留；请检查所选文件或重试') }; } };
    let settings = { reminder: { enabled: false, time: '21:00', message: DEFAULT_REMINDER }, lastReminderDay: '' };
    try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch (_) {}
    const persistSettings = () => writeAtomic(settingsFile, JSON.stringify(settings, null, 2) + '\n');
    function createMedia() {
        let webdav = null;
        try { const config = JSON.parse(fs.readFileSync(path.join(dataDir, 'sync-config.json'), 'utf8')); if (config.enabled) webdav = WebDAV.create({ ...config, transport: WebDAV.createNodeTransport(require,{dataDir}) }); } catch (_) {}
        return Media.create({ storage: createStorage(dataDir), webdav, model: Model, getSyncDoc: readDoc, autoFlush: false });
    }
    ipcMain.handle('journal-capabilities', guard(() => ({ location: false, weather: true, recording: true, reminders: Notification.isSupported(), systemAuthentication: process.platform === 'darwin' && systemPreferences.canPromptTouchID() })));
    const deviceInfo = Device.create({ osVersion: typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : os.release() });
    ipcMain.handle('journal-device-info', guard(() => deviceInfo(app.getVersion())));
    ipcMain.handle('journal-current-location', guard(async () => { throw new Error('Desktop automatic location is unavailable; use Android or manual fields'); }));
    ipcMain.handle('journal-weather', guard(async ({ url }) => {
        const target = new URL(url);
        if (target.origin !== 'https://api.open-meteo.com' || target.pathname !== '/v1/forecast') throw new Error(T('天气服务地址无效'));
        if (!['latitude', 'longitude'].every(key => target.searchParams.has(key) && target.searchParams.get(key).trim() !== '')) throw new Error(T('缺少坐标'));
        const latitude = Number(target.searchParams.get('latitude')), longitude = Number(target.searchParams.get('longitude'));
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error(T('坐标无效'));
        // Construct the request ourselves: no secrets or arbitrary query values.
        const query = new URLSearchParams({ latitude: latitude.toFixed(2), longitude: longitude.toFixed(2), current: 'temperature_2m,weather_code', timezone: 'auto', timeformat: 'unixtime' });
        const response = await fetch('https://api.open-meteo.com/v1/forecast?' + query, { signal: AbortSignal.timeout(12000), redirect: 'error' });
        if (!response.ok) throw new Error(T('天气服务暂不可用')); return response.json();
    }));
    ipcMain.handle('journal-get-reminder', guard(() => ({ ...settings.reminder, message: shownReminder(settings.reminder.message) })));
    ipcMain.handle('journal-set-reminder', guard(async value => {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time || '')) throw new Error(T('时间格式无效'));
        settings.reminder = { enabled: value.enabled === true, time: value.time, message: String(savedReminder(value.message) || DEFAULT_REMINDER).slice(0, 300) };
        await persistSettings(); return { ...settings.reminder, message: shownReminder(settings.reminder.message) };
    }));
    ipcMain.handle('journal-authenticate', guard(async () => {
        if (process.platform !== 'darwin' || !systemPreferences.canPromptTouchID()) return { available: false, success: false };
        try { await systemPreferences.promptTouchID(T('解锁岁时日记')); return { available: true, success: true }; }
        catch (_) { return { available: true, success: false }; }
    }));
    ipcMain.handle('journal-export', guard(async ({ format }) => withDialog(async () => {
        if (!['complete', 'txt', 'pdf'].includes(format)) throw new Error(T('导出格式无效'));
        const extension = format === 'complete' ? 'json' : format;
        const choice = await dialog.showSaveDialog(getWindow(), { title: T('导出岁时日记'), buttonLabel: T('导出'),
            defaultPath: path.join(app.getPath('downloads'), T('岁时') + '-' + new Date().toISOString().slice(0, 10) + '.' + extension),
            filters: [{ name: format === 'complete' ? T('岁时完整备份') : format.toUpperCase(), extensions: [extension] }],
            properties: ['createDirectory', 'showOverwriteConfirmation'] });
        if (choice.canceled || !choice.filePath) return { status: 'canceled' };
        const storageData = readStorage(), doc = Model.normalizeDoc(JSON.parse(storageData.syncDoc || '{}'));
        const draftStorage = {};
        for (const key of ['chronicleDiaryDrafts', 'chronicleMobileDiaryDrafts']) {
            if (Object.prototype.hasOwnProperty.call(storageData, key)) draftStorage[key] = storageData[key];
        }
        const mediaStore = createMedia();
        try {
            if (format === 'complete') await writeAtomic(choice.filePath, JSON.stringify(await Backup.createBundle({ doc, storageData: draftStorage, mediaStore, fetchMissing: true })));
            else if (format === 'txt') await writeAtomic(choice.filePath, Backup.exportText(doc));
            else {
                const html = await Backup.exportHTML(doc, { mediaStore });
                const preview = new BrowserWindow({ show: false, webPreferences: { partition: 'chronicle-export-' + Date.now(), nodeIntegration: false, contextIsolation: true, sandbox: true } });
                try {
                    preview.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: !/^(data|file|blob):/.test(request.url) }));
                    await preview.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
                    await preview.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, '../vendor/marked.min.js'), 'utf8'));
                    await preview.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, '../vendor/dompurify/purify.min.js'), 'utf8'));
                    await preview.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, '../shared/diary-markdown.js'), 'utf8'));
                    await preview.webContents.executeJavaScript(`(async () => {
                        await ChronicleDiaryMarkdown.renderExportDocument(document);
                        if (document.fonts) await document.fonts.ready;
                        await Promise.all(Array.from(document.images).map(image => image.decode()));
                    })()`);
                    const pdf = await preview.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true });
                    await writeAtomic(choice.filePath, pdf);
                } finally { preview.destroy(); }
            }
            return { status: 'saved', filePath: choice.filePath };
        } finally { mediaStore.dispose(); }
    })));
    ipcMain.handle('journal-import', guard(async () => withDialog(async () => {
        const choice = await dialog.showOpenDialog(getWindow(), { title: T('导入日记或完整备份'), properties: ['openFile'], filters: [{ name: T('日记备份'), extensions: ['json', 'zip'] }] });
        if (choice.canceled || !choice.filePaths.length) return { status: 'canceled' };
        const filename = choice.filePaths[0], bytes = await fsp.readFile(filename), mediaStore = createMedia();
        try {
            let json; try { json = JSON.parse(bytes.toString('utf8')); } catch (_) {}
            const before = readDoc(); let result;
            if (json?.format === Backup.FORMAT) result = await Backup.restoreBundle(json, { getCurrentDoc: readDoc, mediaStore, writeDoc: () => {} });
            else {
                const plan = await Importers.parse(bytes, { filename: path.basename(filename) });
                if (plan.format === 'chronicle-backup') { result = await Backup.restoreBundle(plan.bundle, { getCurrentDoc: readDoc, mediaStore, writeDoc: () => {} }); json = plan.bundle; }
                else result = await Importers.apply(plan, { doc: before, mediaStore });
            }
            return { status: 'imported', doc: Model.mergeDocs([readDoc(), result.doc]), storageData: json?.storageData,
                summary: { imported: result.imported ?? result.entries, skipped: result.skipped || 0, files: result.files, warnings: result.warnings || [] } };
        } finally { mediaStore.dispose(); }
    })));
    ipcMain.handle('journal-export-attachment', guard(async ({ id, name }) => withDialog(async () => {
        const media = createMedia();
        try {
            const metadata = await media.metadataFor(id) || Backup.references(readDoc()).find(item => item.id === id && item.attachment)?.attachment;
            if (!metadata && !/^img_[a-f0-9]{16,64}$/.test(id || '')) throw new Error(T('附件标识无效'));
            const filename = metadata?.original?.path || Media.fileName(id);
            const choice = await dialog.showSaveDialog(getWindow(), { title: T('保存附件原文件'), defaultPath: path.join(app.getPath('downloads'), path.basename(name || metadata?.name || filename)), properties: ['showOverwriteConfirmation'] });
            if (choice.canceled || !choice.filePath) return { status: 'canceled' };
            if (metadata) await media.ensureAttachment(metadata); else await media.ensureLocal(id);
            const bytes = await media.readFile(filename); if (!bytes) throw new Error(T('原文件暂不可用'));
            await writeAtomic(choice.filePath, Buffer.from(bytes)); return { status: 'saved', filePath: choice.filePath };
        } finally { media.dispose(); }
    })));
    let reminderTimer;
    function checkReminder() {
        if (isTestRun || !settings.reminder.enabled || !Notification.isSupported()) return;
        const now = new Date(), day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
        const time = now.toTimeString().slice(0, 5);
        if (time < settings.reminder.time || settings.lastReminderDay === day) return;
        settings.lastReminderDay = day; persistSettings().catch(() => {});
        const notification = new Notification({ title: T('岁时 · 写日记'), body: shownReminder(settings.reminder.message) });
        notification.on('click', () => { const win = getWindow(); if (win) { if (options.activate) options.activate(); else win.show(); win.webContents.executeJavaScript("switchWorkspace('journal');workspacePrimaryAction()"); } }); notification.show();
    }
    app.whenReady().then(() => { reminderTimer = setInterval(checkReminder, 30000); });
    app.on('before-quit', () => clearInterval(reminderTimer));
    return { checkReminder };
}
module.exports = { register, createStorage };
