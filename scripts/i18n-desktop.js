/* 电脑端界面语言：在其他脚本渲染之前读本机设置（ui-preferences.json 里的 chronicleLanguage），定好语言；
 * 页面载入后在“偏好与工具 → 通用”靠下（窗口操作和版本号上面）放语言选项，切换后先把设置写盘、通知主进程更新菜单，再重新载入界面。 */
(function () {
    'use strict';
    const I18n = window.ChronicleI18n;
    if (!I18n) return;
    let saved = null;
    try {
        if (window.require) {
            const fs = window.require('fs'), path = window.require('path');
            const dir = window.require('electron').ipcRenderer.sendSync('get-data-dir');
            const file = typeof dir === 'string' && dir ? path.join(dir, 'ui-preferences.json') : null;
            if (file && fs.existsSync(file)) { const preferences = JSON.parse(fs.readFileSync(file, 'utf8')); saved = preferences && preferences[I18n.STORAGE_KEY]; }
        }
    } catch (_) { saved = null; }
    // 没有数据文件夹时（浏览器里打开页面），设置存在浏览器本地存储里。
    if (saved === null || saved === undefined) { try { saved = window.localStorage.getItem(I18n.STORAGE_KEY); } catch (_) { saved = null; } }
    I18n.init(saved);

    const notifyMain = language => { try { window.require?.('electron').ipcRenderer.send('language-changed', language); } catch (_) { /* 浏览器预览里没有主进程 */ } };
    function mount() {
        const host = document.getElementById('menuPanelTools');
        const storage = typeof appStorage !== 'undefined' ? appStorage : window.localStorage;
        I18n.mountPicker(host, { storage, before: ['.menu-window-actions', '#chronicleVersion'], reload: language => { notifyMain(language); window.location.reload(); } });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
    else mount();
})();
