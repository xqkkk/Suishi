/* Local interface lock. This is deliberately not file or cloud encryption. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryLock = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const T = (text, params, context) => (globalThis.ChronicleI18n || require('./i18n.js')).t(text, params, context);
    const STORAGE_KEY = 'journalPrivacyLock';
    const ITERATIONS = 600000;
    const encoder = new TextEncoder();
    const error = (code, message) => Object.assign(new Error(message), { code });
    function encode(bytes) {
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
        return btoa(String.fromCharCode.apply(null, bytes));
    }
    function decode(value, length) {
        if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
        try {
            const bytes = typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(value, 'base64')) : Uint8Array.from(atob(value), x => x.charCodeAt(0));
            return bytes.length === length && encode(bytes) === value ? bytes : null;
        } catch (_) { return null; }
    }
    function secretText(method, secret) {
        if (method === 'pin') {
            if (typeof secret !== 'string' || !/^\d{4,12}$/.test(secret)) throw error('INVALID_SECRET', T('PIN 须为 4–12 位数字。'));
            return 'ChronicleDiaryLock:v1:pin:' + secret;
        }
        if (method === 'pattern') {
            const points = Array.isArray(secret) ? secret : [];
            if (points.length < 4 || points.length > 9 || new Set(points).size !== points.length ||
                !points.every(point => Number.isInteger(point) && point >= 0 && point <= 8)) {
                throw error('INVALID_SECRET', T('手势须依次连接至少 4 个不同的点。'));
            }
            return 'ChronicleDiaryLock:v1:pattern:' + points.join('-');
        }
        throw error('INVALID_METHOD', T('请选择数字 PIN 或九点手势。'));
    }
    function validRecord(value) {
        return value && value.version === 1 && ['pin', 'pattern'].includes(value.method) &&
            typeof value.enabled === 'boolean' && typeof value.autoLock === 'boolean' && typeof value.useSystemAuth === 'boolean' &&
            Number.isInteger(value.iterations) && value.iterations >= 100000 && value.iterations <= 2000000 &&
            Boolean(decode(value.salt, 16)) && Boolean(decode(value.hash, 32));
    }
    function create(options) {
        const storage = options.storage;
        const provider = options.crypto || globalThis.crypto;
        const key = options.key || STORAGE_KEY;
        const now = options.now || (() => typeof performance !== 'undefined' ? performance.now() : Date.now());
        let record = null, corrupt = false, loaded = false, locked = true;
        let authorizedUntil = 0, failures = 0, blockedUntil = 0;
        const ready = Promise.resolve().then(async () => {
            try {
                const raw = await storage.getItem(key);
                if (raw !== null && raw !== undefined && raw !== '') {
                    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                    if (!validRecord(parsed)) throw new Error();
                    record = { ...parsed };
                }
            } catch (_) { corrupt = true; }
            loaded = true;
            locked = corrupt || Boolean(record && record.enabled);
        });
        function isAuthorized() { return !corrupt && (!record || now() < authorizedUntil); }
        function snapshot() {
            return { configured: Boolean(record) || corrupt, enabled: corrupt || Boolean(record && record.enabled),
                method: record ? record.method : null, locked: corrupt || Boolean(record && record.enabled && locked),
                autoLock: Boolean(record && record.autoLock), useSystemAuth: Boolean(record && record.useSystemAuth),
                authorized: isAuthorized(), retryAfterMs: Math.max(0, Math.ceil(blockedUntil - now())),
                error: corrupt ? 'LOCK_CONFIG_INVALID' : null };
        }
        function needAuthorization() {
            if (corrupt) throw error('LOCK_CONFIG_INVALID', T('隐私锁设置读取失败，请重试。'));
            if (!isAuthorized()) throw error('AUTH_REQUIRED', T('请先验证现有 PIN、手势或系统身份。'));
        }
        function checkAbort(signal) {
            if (signal && signal.aborted) throw error('ABORTED', T('已取消。'));
        }
        async function derive(text, salt, iterations) {
            if (!provider || !provider.subtle || !provider.getRandomValues) throw error('CRYPTO_UNAVAILABLE', T('当前环境不支持安全的本机锁。'));
            const material = await provider.subtle.importKey('raw', encoder.encode(text), 'PBKDF2', false, ['deriveBits']);
            return new Uint8Array(await provider.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, 256));
        }
        async function persist(next) {
            await storage.setItem(key, JSON.stringify(next));
            record = next;
        }
        async function verify(secret) {
            await ready;
            if (corrupt) return false;
            if (!record) return true;
            if (now() < blockedUntil) return false;
            let text;
            try { text = secretText(record.method, secret); }
            catch (_) { text = null; }
            let matches = false;
            if (text !== null) {
                const candidate = await derive(text, decode(record.salt, 16), record.iterations);
                const expected = decode(record.hash, 32);
                let difference = 0;
                for (let i = 0; i < candidate.length; i++) difference |= candidate[i] ^ expected[i];
                matches = difference === 0;
            }
            if (matches) {
                failures = 0; blockedUntil = 0; authorizedUntil = now() + 5 * 60000;
            } else {
                authorizedUntil = 0;
                failures++;
                if (failures >= 5) { blockedUntil = now() + 30000; failures = 0; }
            }
            return matches;
        }
        return {
            async status() { await ready; return snapshot(); },
            isLocked() { return !loaded || snapshot().locked; },
            async configure(settings) {
                await ready; needAuthorization(); checkAbort(settings.signal);
                const text = secretText(settings.method, settings.secret);
                if (text !== secretText(settings.method, settings.confirmation)) throw error('CONFIRMATION_MISMATCH', T('两次输入不一致，未保存。'));
                if (!provider || !provider.getRandomValues) throw error('CRYPTO_UNAVAILABLE', T('当前环境不支持安全的本机锁。'));
                const salt = provider.getRandomValues(new Uint8Array(16));
                const hash = await derive(text, salt, ITERATIONS);
                checkAbort(settings.signal); needAuthorization();
                await persist({ version: 1, enabled: true, method: settings.method, salt: encode(salt), hash: encode(hash), iterations: ITERATIONS,
                    autoLock: settings.autoLock === true, useSystemAuth: settings.useSystemAuth === true });
                authorizedUntil = now() + 5 * 60000; locked = false; failures = 0; blockedUntil = 0;
                return snapshot();
            },
            verify,
            async unlock(secret) { const ok = await verify(secret); if (ok) locked = false; return ok; },
            async unlockWithSystem() {
                await ready;
                if (corrupt || !record || !record.useSystemAuth || typeof options.authenticateSystem !== 'function') return { success: false, available: false };
                const result = await options.authenticateSystem();
                if (result && result.success === true) { authorizedUntil = now() + 5 * 60000; locked = false; failures = 0; blockedUntil = 0; }
                return { success: Boolean(result && result.success), available: Boolean(result && result.available) };
            },
            async lock() { await ready; locked = corrupt || Boolean(record && record.enabled); authorizedUntil = 0; return snapshot(); },
            async update(settings) {
                await ready; needAuthorization();
                if (!record) throw error('NOT_CONFIGURED', T('请先设置 PIN 或手势。'));
                const next = { ...record };
                for (const field of ['enabled', 'autoLock', 'useSystemAuth']) if (Object.prototype.hasOwnProperty.call(settings, field)) {
                    if (typeof settings[field] !== 'boolean') throw error('INVALID_SETTINGS', T('锁设置必须为布尔值。'));
                    next[field] = settings[field];
                }
                await persist(next);
                if (!next.enabled) locked = false;
                return snapshot();
            },
            async disable() {
                await ready; needAuthorization();
                if (record) await persist({ ...record, enabled: false });
                locked = false; return snapshot();
            }
        };
    }
    return { create, STORAGE_KEY, ITERATIONS };
});
