#!/usr/bin/env node
'use strict';

// Separate import utility: no calendar mutation and no upload unless --upload.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const WebDAV = require('../shared/webdav-client');
const Model = require('../shared/sync-model');

const DEFAULT_BUDGET_BYTES = 800 * 1024 * 1024;
const ID_PATTERN = /^img_[0-9a-f]{16}$/;
const FILE_PATTERN = /^img_[0-9a-f]{16}(?:_t)?\.jpg$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/i;

function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function encodedSize(bytes) { return 4 * Math.ceil(bytes / 3); }
function fail(code, message) { return Object.assign(new Error(message), { safeCode: code, safeMessage: message }); }
function safeFailure(error, phase, file) {
    let code = error && error.safeCode;
    let message = error && error.safeMessage;
    if (!code) {
        if (error && error.rateLimited) { code = 'RATE_LIMITED'; message = '服务端限流，本次停止自动重试。'; }
        else { code = phase === 'local' ? 'LOCAL_READ_FAILED' : 'NETWORK_FAILED'; message = phase === 'local' ? '无法读取或验证本地文件。' : '媒体请求失败；未记录响应正文或连接信息。'; }
    }
    return { phase, mediaId: file ? file.id : null, kind: file ? file.kind : null, code, message };
}

function imageMime(bytes) {
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
    if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
    return null;
}

function describeAsset(asset) {
    if (!asset || typeof asset !== 'object' || !ID_PATTERN.test(asset.id || '') ||
        !HASH_PATTERN.test(asset.sha256 || '') || !HASH_PATTERN.test(asset.thumbnailSha256 || '') ||
        !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 ||
        !Number.isSafeInteger(asset.thumbnailBytes) || asset.thumbnailBytes <= 0 ||
        !['image/png', 'image/jpeg'].includes(asset.mime) ||
        asset.filename !== asset.id + '.jpg' || asset.thumbnail !== asset.id + '_t.jpg' ||
        !FILE_PATTERN.test(asset.filename) || !FILE_PATTERN.test(asset.thumbnail) ||
        asset.id !== 'img_' + asset.sha256.toLowerCase().slice(0, 16)) {
        throw fail('MANIFEST_ASSET_INVALID', '图片清单的文件名、哈希、类型或大小无效。');
    }
    return [
        { id: asset.id, kind: 'original', filename: asset.filename, sha256: asset.sha256.toLowerCase(), bytes: asset.bytes, mime: asset.mime },
        { id: asset.id + '_t', kind: 'thumbnail', filename: asset.thumbnail, sha256: asset.thumbnailSha256.toLowerCase(), bytes: asset.thumbnailBytes, mime: 'image/jpeg' }
    ];
}

async function readVerifiedFile(mediaDirectory, file) {
    if (!FILE_PATTERN.test(file.filename)) throw fail('UNSAFE_FILENAME', '媒体文件名不符合内容寻址规则。');
    const filename = path.join(mediaDirectory, file.filename);
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw fail('UNSAFE_FILE_TYPE', '媒体必须是目录内的普通文件，不能是符号链接。');
    if (stat.size !== file.bytes) throw fail('LOCAL_SIZE_MISMATCH', '本地媒体字节数与清单不符。');
    const bytes = await fs.readFile(filename);
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw fail('LOCAL_HASH_MISMATCH', '本地媒体 SHA-256 与清单不符。');
    if (imageMime(bytes) !== file.mime) throw fail('LOCAL_MIME_MISMATCH', '本地媒体字节签名与清单类型不符。');
    return bytes;
}

async function inspectAssets(manifest, mediaDir) {
    const result = { assets: Array.isArray(manifest) ? manifest.length : 0,
        files: [], failures: [], verifiedLocalFiles: 0, plannedBase64Bytes: 0 };
    if (!Array.isArray(manifest)) {
        result.failures.push(safeFailure(fail('MANIFEST_FORMAT', '媒体清单必须是数组。'), 'local'));
        return result;
    }
    let mediaDirectory;
    try { mediaDirectory = await fs.realpath(mediaDir); }
    catch (error) { result.failures.push(safeFailure(error, 'local')); return result; }
    const files = new Map();
    for (const asset of manifest) {
        try {
            for (const file of describeAsset(asset)) {
                if (files.has(file.filename)) {
                    const previous = files.get(file.filename);
                    if (previous.sha256 !== file.sha256 || previous.bytes !== file.bytes || previous.mime !== file.mime) {
                        throw fail('MANIFEST_COLLISION', '同一个媒体文件名对应了不同原始内容。');
                    }
                    continue;
                }
                files.set(file.filename, file);
            }
        } catch (error) { result.failures.push(safeFailure(error, 'local')); }
    }
    for (const file of files.values()) {
        try {
            await readVerifiedFile(mediaDirectory, file);
            result.verifiedLocalFiles++;
            file.base64Bytes = encodedSize(file.bytes);
            result.plannedBase64Bytes += file.base64Bytes;
            result.files.push(file);
        } catch (error) { result.failures.push(safeFailure(error, 'local', file)); }
    }
    return { ...result, mediaDirectory };
}

async function usageFromStorage(storagePath, now) {
    if (!storagePath) return 0;
    try {
        const storage = JSON.parse(await fs.readFile(storagePath, 'utf8'));
        let doc;
        if (Object.hasOwn(storage, 'syncDoc')) doc = typeof storage.syncDoc === 'string' ? JSON.parse(storage.syncDoc) : storage.syncDoc;
        else doc = storage.doc || storage;
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error();
        const used = Model.uploadUsage({ usage: doc.usage, usageAnchor: doc.usageAnchor }, now);
        if (!Number.isFinite(used) || used < 0) throw new Error();
        return used;
    } catch (_) { throw fail('STORAGE_USAGE_INVALID', '无法可靠读取本机同步文档的上传用量。'); }
}

async function readConfig(configPath) {
    let config;
    try { config = JSON.parse(await fs.readFile(configPath, 'utf8')); }
    catch (_) { throw fail('CONFIG_READ_FAILED', '无法读取同步配置。'); }
    if (!config || typeof config.username !== 'string' || !config.username ||
        typeof config.password !== 'string' || !config.password ||
        (config.folder !== undefined && typeof config.folder !== 'string')) {
        throw fail('CONFIG_INVALID', '同步配置缺少必要字段。');
    }
    try {
        const url = new URL(config.baseUrl || 'https://dav.jianguoyun.com/dav');
        if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
    } catch (_) { throw fail('CONFIG_INVALID', '同步服务地址无效。'); }
    return config;
}

function decodeRemote(base64) {
    if (typeof base64 !== 'string' || !base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
        throw fail('REMOTE_BASE64_INVALID', '云端媒体不存在或不是有效的 Base64。');
    }
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.toString('base64') !== base64) throw fail('REMOTE_BASE64_INVALID', '云端媒体 Base64 编码不规范。');
    return bytes;
}

async function uploadVerifiedMedia(plan, webdav, report) {
    try { await webdav.ensureSubFolder('media'); }
    catch (error) { report.failures.push(safeFailure(error, 'remote')); return; }
    // No retry here: retries after an ambiguous PUT could obscure quota usage.
    for (const file of plan.files) {
        let putFinished = false;
        let attemptedPut = false;
        let skipped = false;
        try {
            // Recheck immediately before sending in case staging changed after preflight.
            const bytes = await readVerifiedFile(plan.mediaDirectory, file);
            const base64 = bytes.toString('base64');
            attemptedPut = true;
            const result = await webdav.putMedia('media/' + file.id + '.b64', base64);
            putFinished = true;
            skipped = Boolean(result && result.skipped);
            if (!skipped) report.uploadedBase64Bytes += base64.length;
            const downloaded = decodeRemote(await webdav.getMedia('media/' + file.id + '.b64'));
            if (downloaded.length !== file.bytes || sha256(downloaded) !== file.sha256) {
                throw fail('REMOTE_HASH_MISMATCH', '云端读回的原始字节 SHA-256 或大小不符。');
            }
            if (file.kind === 'original') report.verifiedOriginals++;
            else report.verifiedThumbnails++;
            if (skipped) report.skippedExistingFiles++;
            else report.uploadedFiles++;
            report.results.push({ mediaId: file.id, kind: file.kind, status: skipped ? 'existing-verified' : 'uploaded-verified', sha256: file.sha256, bytes: file.bytes });
        } catch (error) {
            if (attemptedPut && !putFinished) report.uncertainUploadBase64BytesUpperBound += file.base64Bytes;
            report.failures.push(safeFailure(error, attemptedPut ? 'remote' : 'local', file));
            if (error && error.rateLimited) break;
        }
    }
}

async function runMediaSync(options, dependencies = {}) {
    const report = { version: 1, mode: options.upload === true ? 'upload' : 'dry-run',
        startedAt: new Date().toISOString(), success: false, assets: 0, uniqueMediaFiles: 0,
        verifiedLocalFiles: 0, plannedBase64Bytes: 0, uploadedBase64Bytes: 0,
        uncertainUploadBase64BytesUpperBound: 0, uploadedFiles: 0, skippedExistingFiles: 0,
        verifiedOriginals: 0, verifiedThumbnails: 0, results: [], failures: [] };
    try {
        let manifest;
        try { manifest = JSON.parse(await fs.readFile(options.manifestPath, 'utf8')); }
        catch (_) { throw fail('MANIFEST_READ_FAILED', '无法读取媒体清单。'); }
        const plan = await inspectAssets(manifest, options.mediaDir);
        report.assets = plan.assets;
        report.uniqueMediaFiles = plan.files.length;
        report.verifiedLocalFiles = plan.verifiedLocalFiles;
        report.plannedBase64Bytes = plan.plannedBase64Bytes;
        report.failures.push(...plan.failures);
        const config = await readConfig(options.configPath);
        const limit = options.budgetBytes === undefined ? DEFAULT_BUDGET_BYTES : options.budgetBytes;
        if (!Number.isSafeInteger(limit) || limit <= 0) throw fail('BUDGET_INVALID', '上传预算必须为正整数。');
        const used = await usageFromStorage(options.storagePath, options.now);
        const remaining = Math.max(0, limit - used);
        report.budget = { limitBytes: limit, usedBytes: used, remainingBytes: remaining, storageProvided: Boolean(options.storagePath) };
        if (plan.plannedBase64Bytes > remaining || (!options.storagePath && plan.plannedBase64Bytes >= limit)) {
            throw fail('BUDGET_EXCEEDED', '本批媒体 Base64 总量超过本次可用上传预算。');
        }
        if (!report.failures.length && options.upload === true) {
            const factory = dependencies.webdavFactory || (settings => WebDAV.create({
                ...settings, transport: WebDAV.createNodeTransport(require)
            }));
            await uploadVerifiedMedia(plan, factory(config), report);
        }
        report.success = report.failures.length === 0;
    } catch (error) { report.failures.push(safeFailure(error, 'preflight')); }
    report.finishedAt = new Date().toISOString();
    return report;
}

function parseArgs(argv) {
    const options = { upload: false };
    const names = { '--manifest': 'manifestPath', '--media-dir': 'mediaDir', '--config': 'configPath', '--report': 'reportPath', '--storage': 'storagePath' };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--upload') { options.upload = true; continue; }
        if (argv[i] === '--help') { options.help = true; continue; }
        const name = names[argv[i]];
        if (!name || !argv[i + 1] || argv[i + 1].startsWith('--') || options[name]) throw fail('CLI_ARGUMENTS', '命令行参数无效或重复。');
        options[name] = argv[++i];
    }
    if (!options.help && ['manifestPath', 'mediaDir', 'configPath', 'reportPath'].some(key => !options[key])) {
        throw fail('CLI_ARGUMENTS', '必须提供 --manifest、--media-dir、--config 和 --report。');
    }
    return options;
}

async function main(argv) {
    let options;
    try { options = parseArgs(argv); }
    catch (_) { console.error('参数错误。使用 --help 查看用法。'); return 2; }
    if (options.help) {
        console.log('node tools/yiben-media-sync.js --manifest <asset-manifest.json> --media-dir <media> --config <sync-config.json> --report <report.json> [--storage <calendar_storage.json>] [--upload]\n默认仅验证；--upload 才发起媒体上传。');
        return 0;
    }
    const reportTarget = path.resolve(options.reportPath);
    if ([options.manifestPath, options.configPath, options.storagePath].filter(Boolean)
        .some(input => path.resolve(input) === reportTarget)) {
        console.error('报告路径不能覆盖输入清单、同步配置或日历存储。');
        return 2;
    }
    const report = await runMediaSync(options);
    try {
        await fs.mkdir(path.dirname(path.resolve(options.reportPath)), { recursive: true });
        const temporary = options.reportPath + '.tmp-' + process.pid;
        await fs.writeFile(temporary, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
        await fs.rename(temporary, options.reportPath);
    } catch (_) { console.error('无法写入验证报告。'); return 2; }
    console.log(JSON.stringify({ mode: report.mode, success: report.success, verifiedLocalFiles: report.verifiedLocalFiles,
        verifiedOriginals: report.verifiedOriginals, verifiedThumbnails: report.verifiedThumbnails,
        uploadedBase64Bytes: report.uploadedBase64Bytes,
        uncertainUploadBase64BytesUpperBound: report.uncertainUploadBase64BytesUpperBound,
        failureCodes: report.failures.map(item => item.code) }));
    return report.success ? 0 : 1;
}

module.exports = { DEFAULT_BUDGET_BYTES, inspectAssets, usageFromStorage, uploadVerifiedMedia, runMediaSync, parseArgs, main };
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => {
    console.error('媒体验证工具执行失败；未输出私密配置。'); process.exitCode = 2;
});
