/** Lossless diary media and durable WebDAV upload queue. Legacy img_*.b64 remains readable. */
(function (root, factory) {
    const deps = root && root.ChronicleDiaryAttachments || (typeof require === 'function' ? require('./diary-attachments') : null);
    const api = factory(deps);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.CalendarMediaStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Attachments) {
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境（vm 测试、导出 PDF 的预览窗口）原样用中文。
    const T = (text, params, context) => {
        let api = globalThis.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole);
    };
    // “请选择图片文件”同时是判断用的标识（diary-images.js、memo-images.js 按它换成各自的提示），不直接显示；新代码请看 code。
    function notImage() { const error = new Error('请选择图片文件'); error.code = 'NOT_IMAGE'; return error; }
    const MEDIA_DIR = 'media', THUMB_SUFFIX = '_t', THUMB_DIMENSION = 400;
    const UPLOAD_BUDGET_BYTES = 800 * 1024 * 1024;
    const STATE_FILE = '.chronicle-media-state.json', STATE_BACKUP = '.chronicle-media-state.backup.json';
    function bytesToBase64(bytes) {
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength).toString('base64');
        let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return btoa(binary);
    }
    function base64ToBytes(base64) {
        if (typeof base64 !== 'string' || base64.length % 4 !== 0) throw new Error(T('附件编码无效'));
        // A repeated-group regexp may exhaust V8's regexp stack on multi-MB originals.
        // Validate each character once, allowing at most two terminal padding bytes.
        const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
        const end = base64.length - padding;
        if (padding && end < 2) throw new Error(T('附件编码无效'));
        for (let i = 0; i < end; i++) {
            const c = base64.charCodeAt(i);
            if (!(c >= 65 && c <= 90 || c >= 97 && c <= 122 || c >= 48 && c <= 57 || c === 43 || c === 47)) throw new Error(T('附件编码无效'));
        }
        if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(base64, 'base64'));
        return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    }
    function dataUrlToBytes(url) { return base64ToBytes(String(url).slice(String(url).indexOf(',') + 1)); }
    async function hashBytes(bytes) {
        if (typeof require === 'function') { try { return require('crypto').createHash('sha256').update(Buffer.from(bytes)).digest('hex'); } catch (_) {} }
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
    }
    function validId(id) { return Attachments ? Attachments.validId(id) : /^[A-Za-z0-9][A-Za-z0-9_-]{0,180}$/.test(id || ''); }
    function fileName(id) { if (!validId(id)) throw new Error(T('附件标识无效')); return id + (id.startsWith('img_') || id.endsWith(THUMB_SUFFIX) ? '.jpg' : '.bin'); }
    function thumbId(id) { if (!validId(id)) throw new Error(T('附件标识无效')); return id + THUMB_SUFFIX; }
    function remotePath(id) { return MEDIA_DIR + '/' + id + '.b64'; }
    function safeName(name) { return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,220}$/.test(name) && !name.includes('..'); }
    async function prepareImage(file) {
        if (!Attachments) throw new Error(T('附件模块未加载'));
        const original = await Attachments.readBytes(file), mime = Attachments.detectMime(original, file.type, file.name);
        if (Attachments.kindFor(mime) !== 'image') throw notImage();
        const info = await Attachments.previewFor(original, mime, 'image');
        return { full: { bytes: original, width: info.width, height: info.height, mime }, thumb: info.previewBytes ? { bytes: info.previewBytes, width: info.previewWidth, height: info.previewHeight, mime: 'image/jpeg' } : null };
    }
    function create(options) {
        const config = options || {}, storage = config.storage;
        if (!storage) throw new Error(T('缺少附件存储'));
        const getWebdav = config.getWebdav || (() => config.webdav || null), log = config.log || (() => {});
        let state = { version: 2, revision: 0, pending: {}, attachments: {}, uploaded: {} }, flushPromise = null, writeChain = Promise.resolve(), retryTimer = null, disposed = false;
        const urlCache = {}, downloads = {};
        async function loadState() {
            const choices = [];
            for (const name of [STATE_FILE, STATE_BACKUP]) {
                try { const raw = await storage.readBase64(name); if (raw) { const parsed = JSON.parse(new TextDecoder().decode(base64ToBytes(raw))); if (parsed.version === 2 && parsed.pending && parsed.attachments && parsed.uploaded) choices.push(parsed); } } catch (_) {}
            }
            if (choices.length) state = choices.sort((a, b) => (b.revision || 0) - (a.revision || 0))[0];
            // Only journaled jobs are retried. Unreferenced cache files must never be uploaded.
            return state;
        }
        const readyPromise = loadState();
        function persist() {
            writeChain = writeChain.catch(() => {}).then(async () => {
                state.revision = (state.revision || 0) + 1;
                const data = new TextEncoder().encode(JSON.stringify(state));
                await storage.write(STATE_BACKUP, data); await storage.write(STATE_FILE, data);
            });
            return writeChain;
        }
        function scheduleRetry() {
            if (disposed || config.autoFlush === false || retryTimer || !Object.keys(state.pending).length) return;
            retryTimer = setTimeout(() => { retryTimer = null; flushUploads().catch(e => log('附件稍后重试：' + e.message)); }, Math.max(1000, Number(config.retryMs) || 30000));
            if (retryTimer && retryTimer.unref) retryTimer.unref();
        }
        function usedBytes() { const doc = config.getSyncDoc ? config.getSyncDoc() : null; return doc && config.model ? config.model.uploadUsage(doc) : 0; }
        // 图片专项预算是为坚果云的流量额度设的。budgetApplies() 返回 false（同步到其他 WebDAV 服务）时不设上限；
        // 判断出错或没提供时照旧按预算算。
        function budgetTotal() {
            let applies = true; try { if (typeof config.budgetApplies === 'function') applies = config.budgetApplies() !== false; } catch (_) { applies = true; }
            return applies ? (config.uploadBudgetBytes === undefined ? UPLOAD_BUDGET_BYTES : config.uploadBudgetBytes) : Infinity;
        }
        function budgetLeft() { return Math.max(0, budgetTotal() - usedBytes()); }
        function remember(meta) {
            const normal = Attachments && Attachments.normalize(meta);
            if (!normal) throw new Error(T('附件描述无效'));
            state.attachments[normal.id] = Object.assign({}, state.attachments[normal.id] || {}, normal);
            return state.attachments[normal.id];
        }
        async function writeVerified(name, data, expectedHash) {
            if (!safeName(name)) throw new Error(T('附件路径无效'));
            const actual = await hashBytes(data);
            if (expectedHash && actual !== expectedHash) throw new Error(T('附件校验失败'));
            const exists = await storage.readBase64(name);
            if (exists !== null && exists !== undefined) {
                if (await hashBytes(base64ToBytes(exists)) === actual) return;
                // Immutable names must never silently replace a different original.
                throw new Error(T('同名附件内容不同，请保留原件后重试'));
            }
            await storage.write(name, data);
            const written = await storage.readBase64(name);
            if (written === null || await hashBytes(base64ToBytes(written)) !== actual) throw new Error(T('附件写入校验失败'));
        }
        async function addAttachment(file, details) {
            await readyPromise;
            if (!Attachments) throw new Error(T('附件模块未加载'));
            const opts = details || {}, data = await Attachments.readBytes(file);
            const name = String(opts.name || file.name || '附件'), mime = Attachments.detectMime(data, opts.mime || file.type, name), kind = Attachments.kindFor(mime);
            const sha256 = await hashBytes(data), id = ({ image: 'img_', audio: 'aud_', video: 'vid_', file: 'att_' })[kind] + sha256;
            const preview = opts.previewBytes ? { previewBytes: await Attachments.readBytes(opts.previewBytes), previewWidth: opts.previewWidth, previewHeight: opts.previewHeight } : await Attachments.previewFor(data, mime, kind);
            const metadata = { id, kind, mime, name, size: data.length, sha256, createdAt: Number(opts.createdAt) || Date.now(), original: { path: fileName(id), sha256, bytes: data.length, mime } };
            for (const key of ['width', 'height', 'duration']) { const value = opts[key] === undefined ? preview[key] : opts[key]; if (Number.isFinite(value) && value >= 0) metadata[key] = value; }
            if (preview.previewBytes) metadata.preview = { id: thumbId(id), path: fileName(thumbId(id)), mime: 'image/jpeg', sha256: await hashBytes(preview.previewBytes), bytes: preview.previewBytes.length, width: preview.previewWidth, height: preview.previewHeight };
            remember(metadata);
            state.pending[id] = { id, file: fileName(id), sha256, attempts: 0 };
            if (metadata.preview) state.pending[metadata.preview.id] = { id: metadata.preview.id, file: metadata.preview.path, sha256: metadata.preview.sha256, attempts: 0 };
            await persist();
            await writeVerified(fileName(id), data, sha256);
            if (metadata.preview) await writeVerified(metadata.preview.path, preview.previewBytes, metadata.preview.sha256);
            if (config.autoFlush !== false) flushUploads().catch(e => log('附件稍后上传：' + e.message));
            return JSON.parse(JSON.stringify(metadata));
        }
        async function addImage(file) {
            const result = await addAttachment(file);
            if (result.kind !== 'image') throw notImage();
            return Object.assign({}, result, { 原始大小: result.size, 存储大小: result.size, 缩略图大小: result.preview ? result.preview.bytes : 0, 宽: result.width, 高: result.height });
        }
        async function uploadOne(id) {
            const job = state.pending[id], webdav = getWebdav();
            if (!job || !webdav) return false;
            const base64 = await storage.readBase64(job.file || fileName(id));
            if (base64 === null || base64 === undefined) return false;
            if (job.sha256 && await hashBytes(base64ToBytes(base64)) !== job.sha256) throw new Error('本地附件校验失败');
            if (base64.length > budgetLeft()) return 'budget';
            await webdav.ensureSubFolder(MEDIA_DIR);
            const result = await webdav.putMedia(remotePath(id), base64);
            delete state.pending[id]; state.uploaded[id] = Date.now(); await persist();
            if (!(result && result.skipped) && config.onUploaded) await config.onUploaded(base64.length);
            return true;
        }
        function flushUploads() {
            if (flushPromise) return flushPromise;
            flushPromise = (async () => {
                await readyPromise;
                let done = 0, blocked = 0, failed = 0;
                const attempted = new Set();
                while (true) {
                    const ids = Object.keys(state.pending).filter(id => !attempted.has(id)).sort((a, b) => Number(!a.endsWith(THUMB_SUFFIX)) - Number(!b.endsWith(THUMB_SUFFIX)));
                    if (!ids.length) break;
                    for (const id of ids) {
                        attempted.add(id);
                        try { const result = await uploadOne(id); if (result === 'budget') blocked++; else if (result) done++; }
                        catch (error) { failed++; if (state.pending[id]) { state.pending[id].attempts = (state.pending[id].attempts || 0) + 1; state.pending[id].lastAttempt = Date.now(); } log('附件上传失败，已保留重试队列：' + error.message); await persist(); }
                    }
                }
                return { 已上传: done, 因流量暂停: blocked, 失败: failed, 待上传: Object.keys(state.pending).length };
            })().finally(() => { flushPromise = null; scheduleRetry(); });
            return flushPromise;
        }
        async function ensureLocal(id, expected) {
            await readyPromise;
            if (!validId(id)) throw new Error(T('附件标识无效'));
            const filename = expected && expected.path || fileName(id);
            if (!safeName(filename)) throw new Error(T('附件路径无效'));
            if (await storage.has(filename)) return true;
            if (downloads[id]) return downloads[id];
            downloads[id] = (async () => {
                const webdav = getWebdav(); if (!webdav) return false;
                try {
                    const base64 = await webdav.getMedia(remotePath(id)); if (base64 === null || base64 === undefined) return false;
                    const data = base64ToBytes(base64), hash = await hashBytes(data), idHash = /^(?:img|aud|vid|att)_([a-f0-9]{16}|[a-f0-9]{64})$/.exec(id);
                    if (expected && expected.sha256 && hash !== expected.sha256 || idHash && !hash.startsWith(idHash[1])) throw new Error('云端附件校验失败');
                    await writeVerified(filename, data, expected && expected.sha256); state.uploaded[id] = Date.now(); await persist(); return true;
                } catch (error) { log('附件下载失败：' + error.message); return false; }
            })().finally(() => { delete downloads[id]; });
            return downloads[id];
        }
        async function ensureAttachment(meta, options) {
            await readyPromise; const a = remember(meta), preview = options && options.preview;
            if (preview && a.preview) return ensureLocal(a.preview.id || thumbId(a.id), a.preview);
            return ensureLocal(a.id, a.original || a);
        }
        async function ensureAttachments(values, options) { let n = 0; for (const a of values || []) if (await ensureAttachment(a, options)) n++; return n; }
        async function ensureMany(ids) {
            let count = 0;
            for (const id of Array.from(new Set(ids || []))) {
                if (!validId(id)) continue;
                const thumb = thumbId(id);
                if (await storage.has(fileName(thumb))) continue;
                if (await ensureLocal(thumb)) count++;
                else if (!await storage.has(fileName(id)) && await ensureLocal(id)) count++;
            }
            return count;
        }
        async function urlOf(name, mime) {
            if (urlCache[name]) return urlCache[name];
            const url = await storage.url(name, mime); if (url) urlCache[name] = url; return url;
        }
        async function urlFor(id) { return await ensureLocal(id) ? urlOf(fileName(id), state.attachments[id] && state.attachments[id].mime) : ''; }
        async function thumbUrlFor(id) { return await ensureLocal(thumbId(id)) ? urlOf(fileName(thumbId(id)), 'image/jpeg') : urlFor(id); }
        async function urlForAttachment(meta, options) {
            await readyPromise; const a = remember(meta);
            if (options && options.preview && a.preview && await ensureLocal(a.preview.id || thumbId(a.id), a.preview)) return urlOf(a.preview.path || fileName(a.preview.id || thumbId(a.id)), a.preview.mime || 'image/jpeg');
            if (!await ensureAttachment(a)) return '';
            return urlOf(a.original && a.original.path || fileName(a.id), a.mime);
        }
        async function metadataFor(id) { await readyPromise; const value = state.attachments[id]; return value ? JSON.parse(JSON.stringify(value)) : null; }
        async function readFile(name) { await readyPromise; if (!safeName(name)) throw new Error(T('附件路径无效')); const base64 = await storage.readBase64(name); return base64 === null || base64 === undefined ? null : base64ToBytes(base64); }
        async function importFile(name, data, details) {
            await readyPromise; const opts = details || {};
            const id = opts.id || name.replace(/\.(jpg|bin)$/, '');
            if (!validId(id)) throw new Error(T('附件标识无效'));
            await writeVerified(name, data, opts.sha256);
            if (opts.attachment) remember(opts.attachment);
            if (!state.uploaded[id]) state.pending[id] = { id, file: name, sha256: await hashBytes(data), attempts: 0 };
            await persist();
        }
        async function reconcileReferencedAttachments(references) {
            await readyPromise;
            for (const value of references || []) {
                const meta = typeof value === 'string' ? { id: value, kind: 'image', mime: '', name: value, size: 0 } : value;
                if (!meta || !validId(meta.id)) continue;
                if (typeof value === 'object') remember(meta);
                const original = meta.original || {}, items = [{ id: meta.id, file: original.path || fileName(meta.id), sha256: original.sha256 || meta.sha256 || '' }];
                if (meta.kind === 'image' || meta.preview) { const preview = meta.preview || {}, id = preview.id || thumbId(meta.id); items.push({ id, file: preview.path || fileName(id), sha256: preview.sha256 || '' }); }
                for (const item of items) if (!state.uploaded[item.id] && !state.pending[item.id] && safeName(item.file) && await storage.has(item.file)) state.pending[item.id] = { ...item, attempts: 0 };
            }
            await persist();
            return Object.keys(state.pending).length;
        }
        async function registerAttachment(meta) { await readyPromise; const a = remember(meta); await persist(); return a; }
        async function pruneUnused(usedIds) {
            await readyPromise; const keep = new Set(), allowNonImages = (usedIds || []).some(v => typeof v === 'object');
            for (const ref of usedIds || []) {
                const id = typeof ref === 'object' ? ref.id : ref; if (!validId(id)) continue;
                keep.add(fileName(id)); keep.add(fileName(thumbId(id)));
                if (typeof ref === 'object') { if (ref.original && safeName(ref.original.path)) keep.add(ref.original.path); if (ref.preview && safeName(ref.preview.path)) keep.add(ref.preview.path); }
            }
            let removed = 0;
            for (const name of await storage.list()) {
                if (!/^(img|aud|vid|att)_[A-Za-z0-9_-]+\.(jpg|bin)$/.test(name) || keep.has(name)) continue;
                if (!allowNonImages && !name.startsWith('img_')) continue;
                const id = name.replace(/\.(jpg|bin)$/, ''); if (state.pending[id]) continue;
                // Attachment descriptors may outlive a stale legacy caller's image-only keep list.
                if (state.attachments[id] || Object.values(state.attachments).some(a => a.preview && (a.preview.id || thumbId(a.id)) === id)) continue;
                await storage.remove(name); removed++;
            }
            return removed;
        }
        readyPromise.then(scheduleRetry).catch(e => log('附件索引读取失败：' + e.message));
        return { ready: () => readyPromise, addAttachment, addImage, ensureAttachment, ensureAttachments, ensureLocal, ensureMany, flushUploads, urlFor, thumbUrlFor, urlForAttachment, metadataFor, registerAttachment, reconcileReferencedAttachments, readFile, importFile,
            listFiles: async () => { await readyPromise; return (await storage.list()).filter(name => name !== STATE_FILE && name !== STATE_BACKUP); },
            pruneUnused, pendingCount: () => Object.keys(state.pending).length, usedBytes, budgetLeft, budgetTotal,
            fileName, thumbId, dispose: () => { disposed = true; if (retryTimer) clearTimeout(retryTimer); retryTimer = null; } };
    }
    return { create, prepareImage, hashBytes, bytesToBase64, base64ToBytes, dataUrlToBytes, MEDIA_DIR, THUMB_DIMENSION, THUMB_SUFFIX, ORIGINAL_QUALITY: 1, UPLOAD_BUDGET_BYTES, STATE_FILE, fileName, thumbId };
});
