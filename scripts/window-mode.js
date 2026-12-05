/* 窗口模式（桌面模式 / 普通窗口）：“外观”里的选项，以及普通窗口模式下顶栏的“最小化”“关闭窗口”按钮。
 * 主进程那一半在 shared/window-mode.js；托盘菜单里也能切换，切换后这里跟着更新。 */
(function () {
    'use strict';
    const select = document.getElementById('windowModeSelect');
    const hint = document.getElementById('windowModeHint');
    const controls = document.getElementById('windowControls');
    const hideLabel = document.getElementById('menuHideWindowLabel');
    if (!select) return;

    function display(state) {
        const app = Boolean(state) && state.mode === 'app';
        const windows = Boolean(state) && state.platform === 'win32';
        select.value = app ? 'app' : 'desktop';
        document.body.classList.toggle('window-mode-app', app);
        if (controls) controls.hidden = !app;
        // 桌面模式下这一项是把窗口藏起来（从菜单栏 / 托盘图标再打开），普通窗口模式下是收进程序坞 / 任务栏。
        if (hideLabel) hideLabel.textContent = app ? T('最小化') : T('隐藏岁时');
        if (hint) hint.textContent = windows
            ? T('桌面模式：不占任务栏，从托盘图标打开。普通窗口：出现在任务栏，可以最小化。')
            : T('桌面模式：贴在桌面上，不出现在程序坞。普通窗口：出现在程序坞，可以最小化，和其他软件的窗口一样。');
    }

    if (!window.require) {
        select.disabled = true;
        if (hint) hint.textContent = T('桌面版可用');
        window.updateWindowMode = function () {};
        return;
    }
    const { ipcRenderer } = window.require('electron');
    window.updateWindowMode = function (mode) {
        display(ipcRenderer.sendSync('set-window-mode', mode === 'app' ? 'app' : 'desktop'));
    };
    display(ipcRenderer.sendSync('get-window-mode'));
    ipcRenderer.on('window-mode-changed', (_event, state) => display(state));
})();
