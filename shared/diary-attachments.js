/** Cross-platform attachment descriptors. Originals are never transcoded. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryAttachments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境（vm 测试、导出 PDF 的预览窗口）原样用中文。
    const T = (text, params, context) => {
        let api = globalThis.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole);
    };
    const KINDS = ['image', 'audio', 'video', 'file'];
    function validId(id) { return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,180}$/.test(id); }
    function bytes(value) {
        if (value instanceof Uint8Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        throw new Error(T('附件格式错误，请重新选择文件'));
    }
    async function readBytes(file) {
        if (file instanceof ArrayBuffer || ArrayBuffer.isView(file)) return bytes(file);
        if (file && typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
        if (typeof FileReader !== 'undefined' && typeof Blob !== 'undefined' && file instanceof Blob) {
            return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(new Uint8Array(reader.result)); reader.onerror = () => reject(new Error(T('读取附件失败'))); reader.readAsArrayBuffer(file); });
        }
        throw new Error(T('无法读取附件'));
    }
    function detectMime(value, hint, name) {
        const b = bytes(value), ascii = (a, z) => String.fromCharCode.apply(null, b.subarray(a, z));
        if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
        if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
        if (ascii(0, 3) === 'GIF') return 'image/gif';
        if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
        if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
        if (ascii(0, 4) === 'fLaC') return 'audio/flac';
        if (ascii(0, 4) === 'OggS') return String(hint || '').startsWith('video/') ? 'video/ogg' : 'audio/ogg';
        if (ascii(0, 3) === 'ID3' || b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg';
        if (ascii(4, 8) === 'ftyp') {
            const brand = ascii(8, 12);
            if (/^(heic|heix|hevc|hevx|mif1|msf1)$/.test(brand)) return 'image/heic';
            if (/^(avif|avis)$/.test(brand)) return 'image/avif';
            if (/^M4A/.test(brand) || String(hint || '').startsWith('audio/')) return 'audio/mp4';
            return 'video/mp4';
        }
        if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return String(hint || '').startsWith('audio/') ? 'audio/webm' : 'video/webm';
        if (ascii(0, 5) === '%PDF-') return 'application/pdf';
        if (hint && /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;.*)?$/i.test(hint)) return hint;
        const ext = String(name || '').split('.').pop().toLowerCase();
        return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', mov: 'video/quicktime', mp4: 'video/mp4', m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', webm: 'video/webm', pdf: 'application/pdf', txt: 'text/plain' })[ext] || 'application/octet-stream';
    }
    function kindFor(mime) { const kind = String(mime || '').split('/')[0]; return KINDS.includes(kind) ? kind : 'file'; }
    function fileName(id) {
        if (!validId(id)) throw new Error(T('附件标识无效'));
        return id + (id.startsWith('img_') || id.endsWith('_t') ? '.jpg' : '.bin');
    }
    function normalize(value) {
        if (!value || !validId(value.id)) return null;
        const result = JSON.parse(JSON.stringify(value));
        result.kind = KINDS.includes(result.kind) ? result.kind : kindFor(result.mime);
        result.mime = typeof result.mime === 'string' ? result.mime : 'application/octet-stream';
        result.name = typeof result.name === 'string' ? result.name : result.id;
        result.size = Number.isFinite(result.size) && result.size >= 0 ? result.size : 0;
        return result;
    }
    function list(entry) {
        const result = [], seen = new Set();
        for (const value of entry && entry.attachments || []) { const a = normalize(value); if (a && !seen.has(a.id)) { seen.add(a.id); result.push(a); } }
        for (const id of entry && entry.images || []) if (validId(id) && !seen.has(id)) { seen.add(id); result.push({ id, kind: 'image', mime: '', name: id, size: 0, legacy: true }); }
        return result;
    }
    function imageIds(attachments) { return (attachments || []).filter(a => a.kind === 'image' && validId(a.id)).map(a => a.id); }
    async function previewFor(data, mime, kind) {
        if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || !['image', 'audio', 'video'].includes(kind)) return {};
        const url = URL.createObjectURL(new Blob([data], { type: mime }));
        try {
            return await new Promise(resolve => {
                const element = kind === 'image' ? new Image() : document.createElement(kind);
                let done = false;
                const finish = result => { if (done) return; done = true; clearTimeout(timer); if (kind !== 'image') { element.pause(); element.removeAttribute('src'); element.load(); } resolve(result); };
                const timer = setTimeout(() => finish({}), 8000);
                element.onerror = () => finish({});
                const ready = () => {
                    const width = kind === 'image' ? element.naturalWidth : element.videoWidth;
                    const height = kind === 'image' ? element.naturalHeight : element.videoHeight;
                    const metadata = {};
                    if (Number.isFinite(element.duration)) metadata.duration = element.duration;
                    if (width && height) {
                        metadata.width = width; metadata.height = height;
                        try {
                            const scale = Math.min(1, 400 / Math.max(width, height)), canvas = document.createElement('canvas');
                            canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
                            const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(element, 0, 0, canvas.width, canvas.height);
                            const binary = atob(canvas.toDataURL('image/jpeg', 0.8).split(',')[1]);
                            metadata.previewBytes = Uint8Array.from(binary, c => c.charCodeAt(0)); metadata.previewWidth = canvas.width; metadata.previewHeight = canvas.height;
                        } catch (_) { /* Unsupported preview never prevents lossless storage. */ }
                    }
                    finish(metadata);
                };
                if (kind === 'image') element.onload = ready;
                else { element.preload = 'auto'; element.onloadeddata = ready; if (kind === 'audio') element.onloadedmetadata = ready; }
                element.src = url;
            });
        } finally { URL.revokeObjectURL(url); }
    }
    return { validId, readBytes, detectMime, kindFor, fileName, normalize, list, imageIds, previewFor };
});
