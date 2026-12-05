(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleSyncBlobs = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };
    const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    async function digest(text) {
        if (typeof module === 'object' && module.exports) return require('node:crypto').createHash('sha256').update(text).digest('hex');
        const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    async function cached(store, hash) {
        if (!validHash(hash)) throw new Error(T('同步分块校验值无效'));
        try {
            const body = await store.readSyncBlob?.(hash);
            return typeof body === 'string' && await digest(body) === hash ? body : null;
        } catch (_) { return null; } // A cache is replaceable, never authoritative user data.
    }
    async function remember(store, hash, body) {
        if (!validHash(hash) || await digest(body) !== hash) throw new Error(T('同步分块校验失败，原数据已保留'));
        try { await store.writeSyncBlob?.(hash, body); } catch (_) { /* Cache failure must not discard an acknowledged save. */ }
    }
    async function read(client, hash, store) {
        const hit = await cached(store, hash);
        if (hit !== null) return hit;
        const response = await client.get(hash + '.json');
        if (response.status !== 200 || typeof response.content !== 'string' || await digest(response.content) !== hash) throw new Error(T('云端同步分块缺失或校验失败，本机数据已保留'));
        await remember(store, hash, response.content);
        return response.content;
    }
    async function publish(client, body, store) {
        const hash = await digest(body);
        // A cached blob alone does not prove it exists in this account. Only a
        // reference in the current, server-validated index allows skipping PUT.
        if (await cached(store, hash) !== null) {
            const previous = await client.get(hash + '.json');
            if (previous.status === 200) {
                if (await digest(previous.content || '') !== hash) throw new Error(T('云端同步分块校验失败，原数据已保留'));
                return hash;
            }
        }
        try { await client.put(hash + '.json', body, { ifNoneMatch: '*' }); }
        catch (error) { if (!error.conflict && Number(error.httpStatus || error.status) !== 412) throw error; }
        const response = await client.get(hash + '.json');
        if (response.status !== 200 || await digest(response.content || '') !== hash) throw new Error(T('上传分块尚未通过校验，本机数据已保留'));
        await remember(store, hash, response.content);
        return hash;
    }
    function createStore(files) {
        let entries, serial = Promise.resolve();
        const queue = action => { const task = serial.then(action); serial = task.catch(() => {}); return task; };
        async function init() {
            if (entries) return;
            try { entries = JSON.parse(await files.read('cloud-index.json')) || {}; } catch (_) { entries = {}; }
            for (const key of Object.keys(entries)) if (!validHash(key) || !Number.isFinite(entries[key]?.bytes) || entries[key].bytes < 0) delete entries[key];
        }
        return {
            readSyncBlob: key => queue(async () => {
                if (!validHash(key)) throw new Error(T('无效缓存编号'));
                await init(); if (entries[key]) entries[key].at = Date.now();
                return files.read('cloud-' + key + '.json');
            }),
            writeSyncBlob: (key, body) => queue(async () => {
                if (!validHash(key)) throw new Error(T('无效缓存编号'));
                const bytes = new TextEncoder().encode(body).byteLength;
                if (bytes > 8 * 1024 * 1024) return;
                await init(); await files.write('cloud-' + key + '.json', body); entries[key] = { bytes, at: Date.now() };
                let total = Object.values(entries).reduce((n, value) => n + value.bytes, 0), count = Object.keys(entries).length;
                if (files.remove) for (const old of Object.keys(entries).sort((a,b) => entries[a].at - entries[b].at)) {
                    if (total <= 64 * 1024 * 1024 && count <= 1024) break;
                    if (old === key) continue;
                    await files.remove('cloud-' + old + '.json'); total -= entries[old].bytes; count--; delete entries[old];
                }
                await files.write('cloud-index.json', JSON.stringify(entries));
            })
        };
    }
    return { digest, validHash, cached, remember, read, publish, createStore };
});
