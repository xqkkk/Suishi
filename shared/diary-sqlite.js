/* Read imported SQLite databases locally; no native addons or network service. */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiarySQLite = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境（vm 测试、导出 PDF 的预览窗口）原样用中文。
    const T = (text, params, context) => {
        let api = globalThis.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole);
    };
    let loading;
    async function load() {
        if (!loading) loading = (async () => {
            if (typeof document === 'undefined') {
                const path = require('node:path'), fs = require('node:fs');
                return require('../vendor/sqljs/sql-wasm.js')({ wasmBinary: fs.readFileSync(path.join(__dirname, '../vendor/sqljs/sql-wasm.wasm')) });
            }
            if (!root.initSqlJs) {
                await new Promise((resolve, reject) => {
                    const script = document.createElement('script'); script.src = new URL('vendor/sqljs/sql-wasm.js', document.baseURI).href;
                    script.onload = resolve; script.onerror = () => reject(new Error(T('本机数据库读取组件未能加载'))); document.head.append(script);
                });
                if (!root.initSqlJs && root.require) root.initSqlJs = root.require('./vendor/sqljs/sql-wasm.js');
            }
            if (root.require) {
                const fs = root.require('fs'), path = root.require('path');
                return root.initSqlJs({ wasmBinary: fs.readFileSync(path.join(root.require('url').fileURLToPath(new URL('.', document.baseURI)), 'vendor/sqljs/sql-wasm.wasm')) });
            }
            return root.initSqlJs({ locateFile: file => new URL('vendor/sqljs/' + file, document.baseURI).href });
        })().catch(error => { loading = null; throw error; });
        return loading;
    }
    return { load };
});
