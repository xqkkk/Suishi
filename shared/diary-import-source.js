/* Immutable import provenance carried inside the legacy-compatible content field. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiarySource = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const MAX_PAYLOAD_BYTES = 1024 * 1024;
    const MARKER = '\n\n<!-- ChronicleSource:';
    const PREFIX = MARKER + 'v1:';
    const SUFFIX = ' -->';
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let value = i;
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        crcTable[i] = value >>> 0;
    }

    function checksum(bytes) {
        let crc = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
        return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
    }

    function encodeBase64(bytes) {
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return btoa(binary);
    }

    function decodeBase64(encoded) {
        if (!encoded || encoded.length % 4 !== 0 ||
            encoded.length > Math.ceil(MAX_PAYLOAD_BYTES / 3) * 4 ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('Invalid source Base64');
        let bytes;
        if (typeof Buffer !== 'undefined') bytes = new Uint8Array(Buffer.from(encoded, 'base64'));
        else {
            const binary = atob(encoded);
            bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        }
        if (bytes.length > MAX_PAYLOAD_BYTES || encodeBase64(bytes) !== encoded) {
            throw new Error('Invalid or oversized source payload');
        }
        return bytes;
    }

    function object(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    // Parsed JSON is already restricted to these values. Check pack's input too:
    // JSON.stringify must not silently omit undefined/function values, replace
    // non-finite numbers, or run a Date/custom class's toJSON conversion.
    function requireJsonValue(value, ancestors, depth) {
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
        if (typeof value === 'number' && Number.isFinite(value)) return;
        if (typeof value !== 'object' || depth > 100 || ancestors.has(value)) {
            throw new TypeError('Source payload must contain finite, acyclic JSON values');
        }
        if (!Array.isArray(value)) {
            const prototype = Object.getPrototypeOf(value);
            if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Source payload must use plain JSON objects');
        }
        if (Object.getOwnPropertySymbols(value).length) throw new TypeError('Source payload must not contain symbol keys');
        ancestors.add(value);
        for (const key of Object.keys(value)) requireJsonValue(value[key], ancestors, depth + 1);
        ancestors.delete(value);
    }

    function validPayload(value) {
        return object(value) && value.version === 1 && value.sourceApp === '一本日记' &&
            typeof value.batchId === 'string' && value.batchId.trim().length > 0 &&
            ((typeof value.recordId === 'string' && value.recordId.trim().length > 0) || Number.isSafeInteger(value.recordId)) &&
            object(value.record) && Array.isArray(value.assets) && Array.isArray(value.presentation) &&
            value.presentation.every(row => object(row) && typeof row.label === 'string' && typeof row.value === 'string');
    }

    function requireText(value) {
        if (typeof value !== 'string') throw new TypeError('Diary content must be a string');
    }

    function pack(body, payload) {
        requireText(body);
        if (!validPayload(payload)) throw new TypeError('Invalid Chronicle source payload');
        requireJsonValue(payload, new Set(), 0);
        const bytes = encoder.encode(JSON.stringify(payload));
        if (bytes.length > MAX_PAYLOAD_BYTES) throw new RangeError('Chronicle source payload exceeds 1 MiB');
        return body + PREFIX + encodeBase64(bytes) + ':' + checksum(bytes) + SUFFIX;
    }

    function unpack(content) {
        const unchanged = { body: content, source: null, capsule: '' };
        if (typeof content !== 'string') return unchanged;
        const start = content.lastIndexOf(PREFIX);
        if (start < 0) return unchanged;
        const capsule = content.slice(start);
        if (!capsule.endsWith(SUFFIX)) return unchanged;
        const separator = capsule.lastIndexOf(':');
        if (separator < PREFIX.length) return unchanged;
        const encoded = capsule.slice(PREFIX.length, separator);
        const expected = capsule.slice(separator + 1, -SUFFIX.length);
        if (!/^[0-9a-fA-F]{8}$/.test(expected)) return unchanged;
        try {
            const bytes = decodeBase64(encoded);
            if (checksum(bytes) !== expected.toLowerCase()) return unchanged;
            const source = JSON.parse(decoder.decode(bytes));
            if (!validPayload(source)) return unchanged;
            requireJsonValue(source, new Set(), 0);
            return { body: content.slice(0, start), source: source, capsule: capsule };
        } catch (_) {
            return unchanged;
        }
    }

    function replaceBody(original, newBody) {
        requireText(original);
        requireText(newBody);
        const parsed = unpack(original);
        if (parsed.source) return newBody + parsed.capsule;
        const marker = original.lastIndexOf(MARKER);
        if (marker < 0) return newBody;
        // An unknown version, truncated suffix, or bad CRC must remain visible
        // and recoverable. Never discard it just because it failed validation.
        const originalTail = original.slice(marker);
        return newBody.includes(originalTail) ? newBody : newBody + originalTail;
    }

    function metadataRows(source) {
        if (!source || !Array.isArray(source.presentation)) return [];
        return source.presentation
            .filter(row => object(row) && typeof row.label === 'string' && typeof row.value === 'string')
            .map(row => ({ label: row.label, value: row.value }));
    }

    return { pack: pack, unpack: unpack, replaceBody: replaceBody, metadataRows: metadataRows,
        MAX_PAYLOAD_BYTES: MAX_PAYLOAD_BYTES };
});
