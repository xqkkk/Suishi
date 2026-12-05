'use strict';
// Local, demand-only app identity lookup. Neither disk paths nor icon URLs are
// accepted from the renderer, and icons never enter usage shards or cloud sync.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const MAX_BATCH = 64, MAX_CACHE = 256, MAX_KNOWN = 512, MAX_PNG_BYTES = 65536;
const MISS_TTL = 300000;

function validKey(key, platform) {
    if (typeof key !== 'string' || key.length > 256) return false;
    if (platform === 'darwin') return /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(key);
    return platform === 'win32' && /^win32:[A-Za-z0-9 _().-]{1,240}\.exe$/i.test(key);
}
function pngData(value) {
    if (typeof value !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length > MAX_PNG_BYTES * 1.4) return '';
    const data = Buffer.from(value.slice(22), 'base64');
    return data.length <= MAX_PNG_BYTES && data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
        && data.toString('ascii', 12, 16) === 'IHDR' && data.readUInt32BE(16) === 64 && data.readUInt32BE(20) === 64 ? value : '';
}
function loadMac(helperPath, apps, spawnProcess = spawn) {
    return new Promise(resolve => {
        if (!helperPath || !apps.length) return resolve({});
        let child, output = '', done = false;
        const finish = value => { if (done) return; done = true; clearTimeout(timer); resolve(value); };
        const timer = setTimeout(() => { child?.kill(); finish({}); }, 5000);
        try {
            child = spawnProcess(helperPath, ['--icons-json'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
            child.on('error', () => finish({}));
            child.stdout.on('data', bytes => {
                output += bytes.toString('utf8');
                if (output.length > MAX_BATCH * MAX_PNG_BYTES * 1.4) { child.kill(); finish({}); }
            });
            child.on('close', code => {
                if (code !== 0) return finish({});
                try { finish(JSON.parse(output).icons || {}); } catch (_) { finish({}); }
            });
            child.stdin.on('error', () => finish({}));
            child.stdin.end(JSON.stringify({ platform: 'darwin', apps: apps.map(({ key }) => ({ key })) }) + '\n');
        } catch (_) { finish({}); }
    });
}
function execute(file, args, timeout = 750) {
    return new Promise(resolve => execFile(file, args, { windowsHide: true, timeout, maxBuffer: 16384 }, (error, stdout) => resolve(error ? '' : stdout)));
}
async function resolveWindowsExe(key, options = {}) {
    if (!validKey(key, 'win32')) return '';
    const exe = key.slice(6), run = options.execute || execute, realpath = options.realpath || fs.realpath;
    const systemRoot = options.systemRoot || process.env.SystemRoot || 'C:\\Windows';
    const roots = ['HKCU', 'HKLM'];
    const candidates = [];
    // Query one recorded executable's registered entry; never enumerate App Paths.
    for (const root of roots) {
        if (options.deadline && Date.now() >= options.deadline) return '';
        const timeout = Math.max(1, Math.min(750, (options.deadline || Infinity) - Date.now()));
        const text = await run(path.win32.join(systemRoot, 'System32', 'reg.exe'), ['query', root + '\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\' + exe, '/ve'], timeout);
        const match = text.match(/REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/);
        if (match) candidates.push(match[1].trim().replace(/^"(.*)"$/, '$1'));
    }
    candidates.push(path.win32.join(systemRoot, 'System32', exe));
    for (const candidate of candidates) {
        // Reject network/device paths, traversal and executable arguments, even
        // if a local registry entry is malformed. Follow only a matching .exe.
        if (!/^[A-Za-z]:\\/.test(candidate) || /[\x00-\x1f"]/.test(candidate) || candidate.split(/[\\/]/).includes('..') || path.win32.basename(candidate).toLowerCase() !== exe.toLowerCase()) continue;
        try {
            const resolved = await realpath(candidate);
            if (/^[A-Za-z]:\\/.test(resolved) && path.win32.basename(resolved).toLowerCase() === exe.toLowerCase()) return resolved;
        } catch (_) {}
    }
    return '';
}
async function loadWindows(apps, options) {
    const icons = Object.create(null);
    const attempted = new Set(), deadline = Date.now() + Math.max(1, Math.min(5000, options.batchTimeoutMs || 5000));
    let index = 0;
    async function worker() {
        while (index < apps.length && Date.now() < deadline) {
            const { key } = apps[index++];
            try {
                const exe = await resolveWindowsExe(key, { ...options, deadline });
                if (Date.now() >= deadline) continue;
                attempted.add(key);
                if (!exe || typeof options.getFileIcon !== 'function') continue;
                const image = await new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('icon timeout')), Math.max(1, Math.min(750, deadline - Date.now())));
                    Promise.resolve().then(() => options.getFileIcon(exe, { size: 'normal' })).then(resolve, reject).finally(() => clearTimeout(timer));
                });
                if (!image || image.isEmpty()) continue;
                const bytes = image.resize({ width: 64, height: 64, quality: 'best' }).toPNG();
                icons[key] = 'data:image/png;base64,' + bytes.toString('base64');
            } catch (_) {}
        }
    }
    await Promise.all([worker(), worker()]);
    // Budget-deferred identities are not negative results. A later visible
    // refresh may continue resolving them without waiting for the miss TTL.
    Object.defineProperty(icons, '_attempted', { value: attempted });
    return icons;
}
function create(options = {}) {
    const platform = options.platform || process.platform, now = options.now || Date.now;
    const known = new Map(), cache = new Map();
    let queue = Promise.resolve(), closed = false, queued = 0;
    const touch = (map, key, value, limit) => { map.delete(key); map.set(key, value); while (map.size > limit) map.delete(map.keys().next().value); };
    function remember(rows) {
        for (const row of rows || []) {
            if ((options.platformFor?.(row) || row.platform || platform) !== platform) continue;
            const key = row.bundleId || row.app?.bundleId;
            if (validKey(key, platform)) touch(known, key, true, MAX_KNOWN);
        }
    }
    async function icons(value = {}) {
        if (closed || queued >= 4 || value.platform !== platform || !Array.isArray(value.apps)) return { icons: {} };
        const apps = [], seen = new Set();
        for (const app of value.apps.slice(0, MAX_BATCH)) {
            if (!validKey(app?.key, platform) || !known.has(app.key) || seen.has(app.key)) continue;
            seen.add(app.key); apps.push({ key: app.key });
        }
        // Serial batches share cached successes and misses; duplicate in-flight
        // refreshes cannot launch duplicate helpers or unbounded icon work.
        queued++;
        const task = queue.then(async () => {
            if (closed) return { icons: {} };
            const result = {}, pending = [];
            for (const app of apps) {
                const cached = cache.get(app.key);
                if (cached && (cached.data || now() - cached.at < MISS_TTL)) {
                    touch(cache, app.key, cached, MAX_CACHE);
                    if (cached.data) result[app.key] = cached.data;
                } else pending.push(app);
            }
            let loaded = {};
            if (pending.length) {
                try { loaded = await (options.load || (platform === 'darwin' ? apps => loadMac(options.helperPath, apps) : apps => loadWindows(apps, options)))(pending) || {}; } catch (_) {}
                if (closed) return { icons: {} };
                for (const app of pending) {
                    if (loaded._attempted && !loaded._attempted.has(app.key)) continue;
                    const data = pngData(loaded[app.key]);
                    touch(cache, app.key, { data, at: now() }, MAX_CACHE);
                    if (data) result[app.key] = data;
                }
            }
            return { icons: result };
        }).finally(() => { queued--; });
        queue = task.catch(() => {});
        return task;
    }
    return { remember, icons, close() { closed = true; cache.clear(); known.clear(); }, cacheSize: () => cache.size, knownSize: () => known.size };
}
module.exports = { create, validKey, pngData, loadMac, resolveWindowsExe, MAX_BATCH, MAX_CACHE, MAX_KNOWN };
