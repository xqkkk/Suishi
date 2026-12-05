/* Version text always describes this installed artifact, not a hand-written label. */
(function () {
    'use strict';
    let info = window.ChronicleAppInfo, ipc;
    try {
        if (window.require) {
            ipc = window.require('electron').ipcRenderer;
            const native = ipc.sendSync('get-app-info');
            if (native?.version) info = native;
        }
    } catch (_) { /* An isolated browser preview has no desktop bridge. */ }
    if (info?.version && /^\d+\.\d+\.\d+$/.test(info.version)) {
        window.ChronicleAppInfo = Object.freeze(info);
        const host = document.getElementById('menuPanelTools') || document.getElementById('settingsGeneralHost');
        // 手机设置页已由日记模块按原生安装包版本显示一行，这里不再重复。
        if (host && !document.getElementById('chronicleVersion') && !document.getElementById('mobileBuildVersion')) {
            const version = document.createElement('p'); version.id = 'chronicleVersion';
            version.className = 'menu-note settings-hint';
            version.textContent = (window.ChronicleI18n ? window.ChronicleI18n.t('岁时') : '岁时') + ' ' + info.version;
            host.append(version);
        }
    }
    function background() {
        if (!ipc || info?.platform !== 'win32') return;
        const theme = window.ChronicleAppTheme?.THEMES.find(item => item.id === window.ChronicleTheme?.current());
        if (theme) ipc.send('window-theme-background', theme.paper);
    }
    document.addEventListener('chronicle-theme-changed', background);
    background();
})();
