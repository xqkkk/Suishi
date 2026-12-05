/* 内置同步账号的模板。复制为 shared/sync-account.js（该文件不进仓库）后按需填写。
 *
 * 用途：正式运行时（打包后的桌面版、安卓真机），给从未填写过账号的同步设置补上这里的账号，
 * 装好即同步。测试、开发运行、模拟器和浏览器预览不会使用它。
 * 留空 username / password 就是不内置账号：用户在“设置 → 同步”里自己填写服务器、账号和密码。
 *
 * 接口（各处只用这两样）：
 *   ACCOUNT        { baseUrl, folder, username, password }
 *   apply(config)  → { config, changed }：只在配置里还没有账号、并且服务器是空的或与 ACCOUNT 相同时补上账号；
 *                   已有账号、其他服务器的配置原样返回（changed 为 false）。
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleSyncAccount = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const ACCOUNT = Object.freeze({
        baseUrl: 'https://dav.jianguoyun.com/dav',
        folder: 'CalendarSync',
        username: '',   // 例如坚果云登录邮箱
        password: ''    // 坚果云“第三方应用管理”里生成的应用密码，不是登录密码
    });
    const text = value => typeof value === 'string' ? value.trim() : '';
    const origin = value => { try { return new URL(value).origin; } catch (_) { return ''; } };
    function apply(input) {
        const config = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        if (!ACCOUNT.username || !ACCOUNT.password) return { config, changed: false };
        if (text(config.username) || text(config.password)) return { config, changed: false };
        if (text(config.baseUrl) && origin(config.baseUrl) !== origin(ACCOUNT.baseUrl)) return { config, changed: false };
        return {
            config: { ...config, enabled: true, baseUrl: text(config.baseUrl) || ACCOUNT.baseUrl, folder: text(config.folder) || ACCOUNT.folder, username: ACCOUNT.username, password: ACCOUNT.password },
            changed: true
        };
    }
    return Object.freeze({ ACCOUNT, apply });
});
