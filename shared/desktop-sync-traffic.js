'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Traffic = require('./sync-traffic');
const I18n = require('./i18n.js'); const T = (...a) => I18n.t(...a);

// One main-process writer serves foreground and background uploads. No account
// identifier, credentials, document content or network address enters this file.
function create(options) {
    const directory = path.join(options.dataDir, 'sync-traffic-v1');
    const fileFor = scope => {
        if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error(T('无效的统计范围'));
        return path.join(directory, scope + '.json');
    };
    return Traffic.createStore({
        now: options.now,
        async read(scope) {
            const file = fileFor(scope);
            try {
                const stat = await fs.promises.stat(file);
                if (stat.size > Traffic.MAX_REPORT_BYTES) throw new Error(T('统计文件过大'));
                return await fs.promises.readFile(file, 'utf8');
            } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        },
        async write(scope, raw) {
            await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
            const file = fileFor(scope), temporary = file + '.tmp';
            let handle;
            try {
                handle = await fs.promises.open(temporary, 'w', 0o600);
                await handle.writeFile(raw + '\n', 'utf8'); await handle.sync(); await handle.close(); handle = null;
                await fs.promises.rename(temporary, file);
            } finally {
                if (handle) await handle.close().catch(() => {});
                await fs.promises.unlink(temporary).catch(() => {});
            }
        }
    });
}
function register(options) {
    const service = create(options); Traffic.setAdapter(service);
    const guard = method => async (event, input) => {
        const win = options.getWindow();
        if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error(T('窗口无权读取上传统计'));
        return service[method](input || {});
    };
    for (const [channel, method] of [['traffic-read', 'readReport'], ['traffic-record', 'record'], ['traffic-quota', 'observeQuota'], ['traffic-calibrate', 'calibrate']]) options.ipcMain.handle(channel, guard(method));
    return service;
}
module.exports = { create, register };
