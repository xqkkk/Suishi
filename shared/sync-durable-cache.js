/* Disposable, destination-scoped WebDAV cache. Never stores credentials. */
(function (root, factory) {
    const api = factory(root, root.ChronicleSyncBlobs || (typeof module === 'object' && module.exports ? require('./sync-blob-cache') : null));
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleSyncCache = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root, Blobs) {
    'use strict';
    const MAX_BYTES = 96 * 1024 * 1024, MAX_ENTRIES = 512;
    function create(options) {
        let database, scope;
        const scoped = () => scope || (scope = Blobs.digest(JSON.stringify([options.baseUrl, options.folder, options.username, options.deviceId])));
        function open() {
            if (!database) database = new Promise((resolve, reject) => {
                const request = (options.indexedDB || root.indexedDB).open('chronicle-verified-sync-cache', 1);
                request.onupgradeneeded = () => { request.result.createObjectStore('body'); request.result.createObjectStore('meta', { keyPath: 'key' }); };
                request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
            });
            return database;
        }
        async function transaction(mode, action) {
            const db = await open();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(['body','meta'], mode), result = action(tx);
                tx.oncomplete = () => resolve(result?.result ?? null); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
            });
        }
        return {
            async get(name, etag) {
                if (!etag) return null;
                try {
                    const key = await scoped() + '/' + name;
                    const value = await transaction('readonly', tx => tx.objectStore('body').get(key));
                    if (value?.etag !== etag || typeof value.text !== 'string' || await Blobs.digest(value.text) !== value.hash) return null;
                    return value.text;
                } catch (_) { return null; }
            },
            async put(name, etag, text) {
                if (!etag || typeof text !== 'string' || text.length * 2 > MAX_BYTES / 2) return;
                try {
                    const key = await scoped() + '/' + name, hash = await Blobs.digest(text), size = text.length * 2;
                    await transaction('readwrite', tx => {
                        tx.objectStore('body').put({ etag, hash, text }, key);
                        const meta = tx.objectStore('meta'); meta.put({ key, size, at: Date.now() });
                        const request = meta.getAll();
                        request.onsuccess = () => {
                            const rows = request.result.sort((a,b) => a.at-b.at);
                            let bytes = rows.reduce((n,row) => n+row.size,0), count = rows.length;
                            for (const row of rows) {
                                if (bytes <= MAX_BYTES && count <= MAX_ENTRIES) break;
                                if (row.key === key) continue;
                                tx.objectStore('body').delete(row.key); meta.delete(row.key); bytes -= row.size; count--;
                            }
                        };
                    });
                } catch (_) { /* Losing an optional cache must not fail synchronization. */ }
            }
        };
    }
    return { create, MAX_BYTES, MAX_ENTRIES };
});
