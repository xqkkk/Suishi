(function () {
    'use strict';
    if (!window.ChronicleAppTheme) return;
    window.ChronicleTheme = window.ChronicleAppTheme.create({ document, storage: window.localStorage, legacyKeys: ['chronicle.theme'] });
    function nativeAppearance() {
        const bar = window.Capacitor?.Plugins?.StatusBar;
        const theme = window.ChronicleAppTheme.THEMES.find(item => item.id === window.ChronicleTheme.current());
        if (!bar || !theme) return;
        try { Promise.resolve(bar.setStyle?.({ style: theme.mode === 'dark' ? 'DARK' : 'LIGHT' })).catch(() => {}); } catch (_) {}
        try { Promise.resolve(bar.setBackgroundColor?.({ color: theme.paper })).catch(() => {}); } catch (_) {}
    }
    document.addEventListener('chronicle-theme-changed', nativeAppearance);
    const mount = () => { window.ChronicleTheme.mount(document.getElementById('settingsAppearanceHost')); nativeAppearance(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
    else mount();
})();
