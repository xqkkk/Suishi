'use strict';
// Only this process returns the public configuration. Existing secrets never enter a form.
const fs = require('node:fs');
const path = require('node:path');
const Policy = require('./sync-policy');
const WebDAV = require('./webdav-client');
const Plan = require('./sync-plan');
const I18n = require('./i18n.js'); const T = (...a) => I18n.t(...a);
const DEFAULTS = { enabled: false, baseUrl: 'https://dav.jianguoyun.com/dav/', folder: 'CalendarSync', username: '', password: '' };
class SettingsError extends Error {}
function publicConfig(value, allowed = true) {
    return { enabled: Boolean(value.enabled && allowed), baseUrl: value.baseUrl, folder: value.folder,
        username: value.username, hasPassword: Boolean(value.password), syncPreset: value.syncPreset,
        activeInterval: value.activeInterval, idleInterval: value.idleInterval, pushDebounceMs: value.pushDebounceMs };
}
function create(options) {
    const configPath = path.join(options.dataDir, 'sync-config.json');
    const allowed = options.allowed || (() => true);
    const transport = options.transport || WebDAV.createNodeTransport(require,{dataDir:options.dataDir});
    let saving = false;
    function read() {
        try { return Policy.normalize({ ...DEFAULTS, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) }); }
        catch (error) { if (error.code === 'ENOENT') return Policy.normalize(DEFAULTS); throw new SettingsError(T('无法读取原同步配置，现有文件已保留。')); }
    }
    function candidate(input = {}, requireConnection = true) {
        const current = read(), next = { ...current };
        for (const key of ['baseUrl', 'folder', 'username']) if (Object.hasOwn(input, key)) next[key] = String(input[key] || '').trim();
        if (Object.hasOwn(input, 'enabled')) next.enabled = input.enabled === true;
        if (typeof input.password === 'string' && input.password.trim()) next.password = input.password;
        const origin = value => { try { return new URL(value).origin; } catch (_) { return String(value); } };
        // This also applies while disabled: otherwise a later enable could send
        // an old secret to a newly saved account/server without fresh consent.
        if (!input.password?.trim() && current.password && (next.username !== current.username || origin(next.baseUrl) !== origin(current.baseUrl))) throw new SettingsError(T('更换服务器或账号时，请重新填写应用密码。'));
        if (!requireConnection) return next;
        let url; try { url = new URL(next.baseUrl); } catch (_) { throw new SettingsError(T('请填写有效的 WebDAV 服务器地址。')); }
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new SettingsError(T('请填写 HTTPS 服务器地址，将账号和应用密码填入对应栏目。'));
        next.baseUrl = url.href.replace(/\/+$/, '') + '/';
        next.folder = next.folder.replace(/^\/+|\/+$/g, '');
        if (!next.folder || next.folder.split('/').some(part => !part || part === '.' || part === '..') || /[\\\x00-\x1f?#]/.test(next.folder)) throw new SettingsError(T('请填写有效的同步文件夹名称。'));
        // 提示文字按服务器区分：坚果云说“坚果云账号/应用密码”，其他 WebDAV 服务用通用说法。
        const jianguoyun = Plan.appliesTo(next.baseUrl);
        if (!next.username || /[:\r\n]/.test(next.username)) throw new SettingsError(jianguoyun ? T('请填写坚果云账号。') : T('请填写账号。'));
        if (!next.password) throw new SettingsError(jianguoyun ? T('请填写坚果云应用密码。') : T('请填写密码。'));
        return next;
    }
    async function probe(value) {
        const client = WebDAV.create({ ...value, transport: async request => {
            const response = await transport(request);
            if ([301, 302, 303, 307, 308].includes(response.status)) throw new SettingsError(T('服务器要求跳转，请填写最终的 HTTPS WebDAV 地址。'));
            if ([401, 403].includes(response.status)) throw new SettingsError(Plan.appliesTo(value.baseUrl) ? T('认证失败，请检查坚果云账号和应用密码。') : T('认证失败，请检查账号和密码。'));
            if (response.status === 404) throw new SettingsError(T('同步文件夹不存在，请填写与其他设备一致的已有文件夹。'));
            if (![200, 207].includes(response.status)) throw new SettingsError(T('连接未成功：HTTP {status}。', { status: Number(response.status) }));
            return response;
        } });
        // PROPFIND is read-only; tests never create a directory or upload a document.
        await client.list();
        return { status: 'ok', message: T('连接成功，已找到同步文件夹。') };
    }
    function errorResult(error) {
        if (error instanceof SettingsError) return { status: 'error', error: error.message };
        if (/CERT|TLS|SSL/.test(String(error?.code || ''))) return { status: 'error', error: T('服务器证书验证失败，请检查服务器地址和证书。') };
        return { status: 'error', error: T('无法连接服务器，请检查网络、服务器地址和应用密码。原配置未改变。') };
    }
    return {
        get() { return publicConfig(read(), allowed()); },
        async test(input) { try { return await probe(candidate(input)); } catch (error) { return errorResult(error); } },
        async save(input) {
            if (saving) return { status: 'error', error: T('正在保存同步设置，请稍候。') };
            saving = true; let temporary, original, written = false;
            try {
                const next = candidate(input, input?.enabled !== false);
                if (next.enabled) await probe(next);
                original = fs.existsSync(configPath) ? fs.readFileSync(configPath) : null;
                if (original) {
                    const backups = path.join(options.dataDir, '_merge_backup', 'sync-settings'); fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
                    const backup = path.join(backups, 'sync-config-' + Date.now() + '-' + process.pid + '.json');
                    fs.writeFileSync(backup, original, { mode: 0o600, flag: 'wx' });
                }
                temporary = configPath + '.settings.tmp';
                fs.writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(temporary, configPath); written = true;
                await options.onSaved?.(next.enabled);
                return { status: 'saved', config: publicConfig(next, allowed()) };
            } catch (error) {
                if (written) {
                    try { if (original) { fs.writeFileSync(temporary, original, { mode: 0o600 }); fs.renameSync(temporary, configPath); } else fs.unlinkSync(configPath); }
                    catch (_) { return { status: 'error', error: T('设置未完全生效，原配置备份已保留；请重新打开岁时并检查连接。') }; }
                    return { status: 'error', error: T('同步设置保存失败，已恢复原配置。') };
                }
                return errorResult(error);
            }
            finally { if (temporary && fs.existsSync(temporary)) fs.unlinkSync(temporary); saving = false; }
        }
    };
}
/**
 * 正式运行的首次启动（或从未填写账号）时写入内置坚果云账号。
 * 已有账号、其他服务器、无法读取的配置一律原样保留；改写前备份原文件。
 */
function seedBuiltinAccount(options) {
    const Account = options.account || require('./sync-account');
    const configPath = path.join(options.dataDir, 'sync-config.json');
    let original = null, current = {};
    try { original = fs.readFileSync(configPath); current = JSON.parse(original.toString('utf8')); }
    catch (error) { if (error.code !== 'ENOENT') return { status: 'kept' }; original = null; current = {}; }
    if (!current || typeof current !== 'object' || Array.isArray(current)) return { status: 'kept' };
    const result = Account.apply(current);
    if (!result.changed) return { status: 'unchanged' };
    const next = Policy.normalize(result.config);
    if (original) {
        const backups = path.join(options.dataDir, '_merge_backup', 'sync-settings'); fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(backups, 'sync-config-' + Date.now() + '-' + process.pid + '.json'), original, { mode: 0o600, flag: 'wx' });
    }
    const temporary = configPath + '.builtin.tmp';
    try {
        const handle = fs.openSync(temporary, 'w', 0o600);
        try { fs.writeFileSync(handle, JSON.stringify(next, null, 2) + '\n'); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
        fs.renameSync(temporary, configPath);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    return { status: 'seeded' };
}
function register(options) {
    const service = create(options);
    const guard = action => async (event, value) => {
        const win = options.getWindow();
        if (!win || win.isDestroyed() || event.sender !== win.webContents) return { status: 'error', error: T('窗口无权修改同步设置。') };
        try { return await action(value); } catch (_) { return { status: 'error', error: T('无法读取同步设置，现有配置已保留。') }; }
    };
    options.ipcMain.handle('desktop-sync-get-settings', guard(() => service.get()));
    options.ipcMain.handle('desktop-sync-test-settings', guard(value => service.test(value)));
    options.ipcMain.handle('desktop-sync-save-settings', guard(value => service.save(value)));
    return service;
}
module.exports = { create, register, seedBuiltinAccount };
