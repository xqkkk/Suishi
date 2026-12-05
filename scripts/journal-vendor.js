// UMD vendors choose CommonJS in Electron; publish the same browser globals.
(function () {
    if (!window.require) return;
    if (!window.DOMPurify) {
        const value = window.require('./vendor/dompurify/purify.min.js');
        window.DOMPurify = value.sanitize ? value : value(window);
    }
    if (!window.L) window.L = window.require('./vendor/leaflet/leaflet.js');
    if (!window.fflate) window.fflate = window.require('./vendor/fflate.js');
    if (!window.marked) window.marked = window.require('./vendor/marked.min.js');
})();
