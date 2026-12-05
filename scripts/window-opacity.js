(function () {
    'use strict';
    const slider = document.getElementById('windowOpacitySlider');
    const label = document.getElementById('windowOpacityValue');
    if (!slider || !label) return;

    function display(value) {
        const number = typeof value === 'number' ? value : NaN;
        const percent = Math.round(Math.max(0.05, Math.min(1, Number.isFinite(number) ? number : 1)) * 100);
        slider.value = String(percent);
        label.textContent = percent + '%';
        slider.setAttribute('aria-valuetext', T('{n}% 不透明', { n: percent }));
    }

    if (!window.require) {
        slider.disabled = true;
        label.textContent = T('桌面版可用');
        window.updateWindowOpacity = function () {};
        return;
    }
    const { ipcRenderer } = window.require('electron');
    window.updateWindowOpacity = function (percent) {
        const number = Number(percent);
        if (!Number.isFinite(number)) return;
        const value = Math.max(0.05, Math.min(1, number / 100));
        display(ipcRenderer.sendSync('set-window-opacity', value));
    };
    display(ipcRenderer.sendSync('get-window-opacity'));
    ipcRenderer.on('window-opacity-changed', (_event, value) => display(value));
})();
