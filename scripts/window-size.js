(function () {
    'use strict';
    const slider = document.getElementById('windowHeightSlider');
    const label = document.getElementById('windowHeightValue');
    const mode = document.getElementById('windowHeightMode');
    const widthSlider = document.getElementById('windowWidthSlider');
    const widthInput = document.getElementById('windowWidthInput');
    const widthLabel = document.getElementById('windowWidthValue');
    const widthMode = document.getElementById('windowWidthMode');
    let refreshFrame = null;

    function display(state) {
        if (!state || !Number.isFinite(state.height) || !Number.isFinite(state.min) || !Number.isFinite(state.max)) return;
        const wasManual = window.chronicleWindowSize && window.chronicleWindowSize.mode === 'manual';
        window.chronicleWindowSize = state;
        const manual = state.mode === 'manual';
        document.body.classList.toggle('window-height-manual', manual);
        if (manual) document.body.classList.remove('content-overflow');
        if (slider) {
            slider.min = String(state.min);
            slider.max = String(state.max);
            slider.value = String(Math.max(state.min, Math.min(state.max, state.height)));
            slider.setAttribute('aria-valuetext', T('{n} 像素，{mode}', { n: Math.round(state.height), mode: manual ? T('手动高度') : T('自动适配') }));
        }
        if (label) label.textContent = Math.round(state.height) + 'px';
        if (mode) mode.textContent = manual ? T('手动高度 · 拉动窗口边缘也可调整') : T('自动适配');
        if (Number.isFinite(state.width) && Number.isFinite(state.minWidth) && Number.isFinite(state.maxWidth)) {
            const manualWidth = state.widthMode === 'manual';
            // A restored or partly off-screen window can exceed the safe resize
            // limit. Display its actual size without changing native bounds.
            const displayMax = Math.max(state.maxWidth, Math.ceil(state.width));
            const exceedsLimit = state.width > state.maxWidth;
            document.body.classList.toggle('window-width-manual', manualWidth);
            for (const control of [widthSlider, widthInput]) if (control) {
                control.min = String(state.minWidth); control.max = String(displayMax);
                if (control !== widthInput || document.activeElement !== widthInput) control.value = String(Math.round(state.width));
                control.setAttribute('aria-valuetext', T('{n} 像素，{mode}', { n: Math.round(state.width), mode: manualWidth ? T('手动宽度') : T('默认宽度') }));
            }
            if (widthLabel) widthLabel.textContent = Math.round(state.width) + 'px';
            if (widthMode) widthMode.textContent = exceedsLimit
                ? T('当前窗口部分位于屏外 · 调整上限 {n}px', { n: Math.round(state.maxWidth) })
                : manualWidth ? T('手动宽度 · 拉动左右边缘也可调整') : T('默认宽度 · 高度独立适配');
        }
        if (wasManual && !manual) window.requestAnimationFrame(() => {
            if (typeof scheduleWindowFit === 'function') scheduleWindowFit();
        });
    }

    if (!window.require) {
        if (slider) slider.disabled = true;
        if (label) label.textContent = T('桌面版可用');
        window.updateWindowHeight = function () {};
        window.resetWindowHeight = function () {};
        for (const control of [widthSlider, widthInput]) if (control) control.disabled = true;
        if (widthLabel) widthLabel.textContent = T('桌面版可用');
        window.updateWindowWidth = function () {};
        window.resetWindowWidth = function () {};
        return;
    }
    const { ipcRenderer } = window.require('electron');
    window.updateWindowHeight = function (value) {
        const height = Number(value);
        if (Number.isFinite(height)) display(ipcRenderer.sendSync('set-window-height', height));
    };
    window.resetWindowHeight = function () { display(ipcRenderer.sendSync('reset-window-height')); };
    window.updateWindowWidth = function (value) {
        if (typeof value === 'string' && !value.trim()) return;
        const width = Number(value);
        if (!Number.isFinite(width) || width <= 0) return;
        const state = ipcRenderer.sendSync('set-window-width', width);
        display(state);
        if (widthInput && Number.isFinite(state?.width)) widthInput.value = String(Math.round(state.width));
    };
    window.resetWindowWidth = function () { display(ipcRenderer.sendSync('reset-window-width')); };
    const refresh = () => { refreshFrame = null; display(ipcRenderer.sendSync('get-window-size')); };
    ipcRenderer.on('window-size-changed', (_event, state) => display(state));
    window.addEventListener('resize', () => {
        if (refreshFrame === null) refreshFrame = window.requestAnimationFrame(refresh);
    });
    refresh();
})();
