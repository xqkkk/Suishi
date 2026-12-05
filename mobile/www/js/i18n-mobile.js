/* 手机端界面语言：在其他脚本渲染之前读本机设置（localStorage 的 chronicleLanguage），定好语言；
 * 页面载入后在“设置 → 通用”靠下（版本号上面）放语言选项，切换后重新载入界面。安卓原生部分（小组件、通知）通过插件同步语言。
 * 没设置过时按中文；只有在真机上第一次打开（本机还没有任何数据）时改成“跟随系统”，英文系统随即换成英文。
 * 模拟器、浏览器预览和测试不做这一步，界面固定是中文，除非测试自己设置了语言。 */
(function () {
    'use strict';
    const I18n = window.ChronicleI18n;
    if (!I18n) return;
    let saved = null, freshStart = false;
    try { saved = window.localStorage.getItem(I18n.STORAGE_KEY); freshStart = window.localStorage.length === 0; } catch (_) { saved = null; }
    I18n.init(saved);

    const widget = () => window.Capacitor?.Plugins?.CalendarWidget;
    function tellNative(language) {
        try { Promise.resolve(widget()?.setLanguage?.({ language })).catch(() => {}); } catch (_) { /* 浏览器预览里没有原生插件 */ }
    }
    async function firstRunDefault() {
        if (saved !== null || !freshStart || typeof widget()?.builtinAccountPolicy !== 'function') return;
        try {
            const policy = await widget().builtinAccountPolicy();
            if (!policy || policy.allowed !== true) return;
            if (window.localStorage.getItem(I18n.STORAGE_KEY) !== null) return;
            window.localStorage.setItem(I18n.STORAGE_KEY, 'system');
            if (I18n.resolve('system') !== I18n.language) window.location.reload();
        } catch (_) { /* 读不到就保持中文 */ }
    }
    function mount() {
        I18n.mountPicker(document.getElementById('settingsGeneralHost'), {
            storage: window.localStorage,
            before: ['#mobileBuildVersion'],
            onChange: language => tellNative(language),
            reload: () => window.location.reload()
        });
        tellNative(I18n.language);
        firstRunDefault();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
    else mount();
})();
