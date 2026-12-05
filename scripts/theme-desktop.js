/* Run immediately after the local storage adapter, before rendering workspaces. */
(function () {
    'use strict';
    if (!window.ChronicleAppTheme) return;
    const storage = typeof appStorage !== 'undefined' ? appStorage : window.localStorage;
    window.ChronicleTheme = window.ChronicleAppTheme.create({ document, storage, legacyKeys: ['journalTheme'] });
    window.ChronicleTheme.mount(document.getElementById('menuPanelAppearance'));
})();
