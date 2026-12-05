'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const Tool = require('./yiben-media-sync');
const Model = require('../shared/sync-model');

function hash(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function jpeg(text) { return Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.from(text)]); }
function png(text) { return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from(text)]); }

async function fixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yiben-media-test-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const mediaDir = path.join(directory, 'media');
    await fs.mkdir(mediaDir);
    const manifest = [];
    for (const [index, original] of [jpeg('synthetic JPEG bytes'), png('synthetic PNG bytes')].entries()) {
        const thumb = jpeg('synthetic thumbnail ' + index);
        const sha256 = hash(original), id = 'img_' + sha256.slice(0, 16);
        const asset = { sourceName: 'synthetic-' + index + '.jpeg', id, sha256,
            mime: index ? 'image/png' : 'image/jpeg', bytes: original.length, filename: id + '.jpg',
            thumbnail: id + '_t.jpg', thumbnailSha256: hash(thumb), thumbnailBytes: thumb.length };
        manifest.push(asset);
        await fs.writeFile(path.join(mediaDir, asset.filename), original);
        await fs.writeFile(path.join(mediaDir, asset.thumbnail), thumb);
    }
    const manifestPath = path.join(directory, 'asset-manifest.json');
    const configPath = path.join(directory, 'sync-config.json');
    const reportPath = path.join(directory, 'report.json');
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await fs.writeFile(configPath, JSON.stringify({ baseUrl: 'https://must-not-connect.invalid/dav',
        username: 'PRIVATE_TEST_USERNAME', password: 'PRIVATE_TEST_PASSWORD', folder: 'Synthetic' }));
    return { directory, mediaDir, manifest, manifestPath, configPath, reportPath,
        options: { manifestPath, mediaDir, configPath, reportPath } };
}

function fakeWebdav(initial = new Map()) {
    const remote = new Map(initial);
    const calls = [];
    return { remote, calls,
        ensureSubFolder: async name => { calls.push(['ensure', name]); assert.equal(name, 'media'); },
        putMedia: async (name, value) => {
            assert.match(name, /^media\/img_[0-9a-f]{16}(?:_t)?\.b64$/);
            calls.push(['put', name]);
            if (remote.has(name)) return { skipped: true };
            remote.set(name, value); return { skipped: false };
        },
        getMedia: async name => { calls.push(['get', name]); return remote.get(name) || null; }
    };
}

test('默认dry-run完整核对原件和缩略图，PNG存于.jpg仍保留原始字节且不联网', async t => {
    const f = await fixture(t);
    const before = await fs.readFile(path.join(f.mediaDir, f.manifest[1].filename));
    const report = await Tool.runMediaSync(f.options, { webdavFactory: () => { throw new Error('dry-run must not create client'); } });
    assert.equal(report.success, true);
    assert.equal(report.mode, 'dry-run');
    assert.equal(report.verifiedLocalFiles, 4);
    assert.equal(report.uploadedBase64Bytes, 0);
    assert.deepEqual(await fs.readFile(path.join(f.mediaDir, f.manifest[1].filename)), before);
    assert.equal(report.plannedBase64Bytes, f.manifest.reduce((sum, x) => sum + 4 * Math.ceil(x.bytes / 3) + 4 * Math.ceil(x.thumbnailBytes / 3), 0));
});

test('文件路径穿越和符号链接被拒绝，不读取到媒体目录外', async t => {
    const f = await fixture(t);
    const bad = structuredClone(f.manifest); bad[0].filename = '../private.jpg';
    const invalid = await Tool.inspectAssets(bad, f.mediaDir);
    assert.equal(invalid.failures[0].code, 'MANIFEST_ASSET_INVALID');
    const filename = path.join(f.mediaDir, f.manifest[0].filename);
    await fs.unlink(filename);
    await fs.symlink(f.configPath, filename);
    const linked = await Tool.inspectAssets(f.manifest, f.mediaDir);
    assert.ok(linked.failures.some(x => x.code === 'UNSAFE_FILE_TYPE'));
});

test('任何本地SHA或大小失败都会阻止整批上传', async t => {
    const f = await fixture(t);
    const target = path.join(f.mediaDir, f.manifest[1].thumbnail);
    const bytes = await fs.readFile(target); bytes[bytes.length - 1] ^= 1;
    await fs.writeFile(target, bytes);
    let created = false;
    const report = await Tool.runMediaSync({ ...f.options, upload: true }, { webdavFactory: () => { created = true; return fakeWebdav(); } });
    assert.equal(created, false);
    assert.equal(report.success, false);
    assert.ok(report.failures.some(x => x.code === 'LOCAL_HASH_MISMATCH'));
    assert.equal(report.uploadedBase64Bytes, 0);
});

test('读取syncDoc当前周期用量预检预算，不修改原storage', async t => {
    const f = await fixture(t);
    const storagePath = path.join(f.directory, 'calendar_storage.json');
    const now = new Date(2026, 9, 2, 12).getTime();
    const doc = Model.createEmptyDoc(); Model.recordUpload(doc, 'synthetic-device', 990, now);
    const storage = JSON.stringify({ syncDoc: JSON.stringify(doc), calendarTables: 'PRIVATE_SYNTHETIC_CONTENT' });
    await fs.writeFile(storagePath, storage);
    let created = false;
    const report = await Tool.runMediaSync({ ...f.options, upload: true, storagePath, budgetBytes: 1000, now },
        { webdavFactory: () => { created = true; return fakeWebdav(); } });
    assert.equal(report.success, false);
    assert.equal(created, false);
    assert.equal(report.budget.usedBytes, 990);
    assert.ok(report.failures.some(x => x.code === 'BUDGET_EXCEEDED'));
    assert.equal(await fs.readFile(storagePath, 'utf8'), storage);
    assert.equal(JSON.stringify(report).includes('PRIVATE_SYNTHETIC_CONTENT'), false);
    const noStorage = await Tool.runMediaSync({ ...f.options, budgetBytes: 1 });
    assert.ok(noStorage.failures.some(x => x.code === 'BUDGET_EXCEEDED'));
});

test('显式上传通过现有.b64路径并读回逐字节SHA验证，报告真实base64用量', async t => {
    const f = await fixture(t), remote = fakeWebdav();
    const report = await Tool.runMediaSync({ ...f.options, upload: true }, { webdavFactory: () => remote });
    assert.equal(report.success, true);
    assert.equal(report.verifiedOriginals, 2);
    assert.equal(report.verifiedThumbnails, 2);
    assert.equal(report.uploadedFiles, 4);
    assert.equal(report.uploadedBase64Bytes, report.plannedBase64Bytes);
    assert.equal(report.uncertainUploadBase64BytesUpperBound, 0);
    assert.equal(remote.calls.filter(x => x[0] === 'get').length, 4);
    for (const asset of f.manifest) {
        assert.equal(hash(Buffer.from(remote.remote.get('media/' + asset.id + '.b64'), 'base64')), asset.sha256);
    }
});

test('云端已存在时也必须下载核对，跳过文件不计本轮上传流量', async t => {
    const f = await fixture(t), remote = fakeWebdav();
    await Tool.runMediaSync({ ...f.options, upload: true }, { webdavFactory: () => remote });
    remote.calls.length = 0;
    const report = await Tool.runMediaSync({ ...f.options, upload: true }, { webdavFactory: () => remote });
    assert.equal(report.success, true);
    assert.equal(report.skippedExistingFiles, 4);
    assert.equal(report.verifiedOriginals, 2);
    assert.equal(report.verifiedThumbnails, 2);
    assert.equal(report.uploadedBase64Bytes, 0);
    assert.equal(remote.calls.filter(x => x[0] === 'get').length, 4);
});

test('已有远端文件损坏不覆盖它，报告失败；已上传但读回损坏仍计上传字节', async t => {
    const f = await fixture(t);
    const wrongPath = 'media/' + f.manifest[0].id + '.b64';
    const remote = fakeWebdav(new Map([[wrongPath, jpeg('corrupt remote').toString('base64')]]));
    const originalRemote = remote.remote.get(wrongPath);
    const report = await Tool.runMediaSync({ ...f.options, upload: true }, { webdavFactory: () => remote });
    assert.equal(report.success, false);
    assert.ok(report.failures.some(x => x.code === 'REMOTE_HASH_MISMATCH'));
    assert.equal(remote.remote.get(wrongPath), originalRemote);
    const broken = fakeWebdav(); broken.getMedia = async () => jpeg('bad readback').toString('base64');
    const uploaded = await Tool.runMediaSync({ ...f.options, upload: true }, { webdavFactory: () => broken });
    assert.equal(uploaded.success, false);
    assert.equal(uploaded.uploadedBase64Bytes, uploaded.plannedBase64Bytes);
    assert.equal(uploaded.verifiedOriginals, 0);
});

test('网络失败不泄露错误中的凭据，记录不确定的上传流量上界', async t => {
    const f = await fixture(t), remote = fakeWebdav();
    remote.putMedia = async () => { throw new Error('PRIVATE_TEST_USERNAME PRIVATE_TEST_PASSWORD PRIVATE_BODY'); };
    const report = await Tool.runMediaSync({ ...f.options, upload: true }, { webdavFactory: () => remote });
    assert.equal(report.success, false);
    assert.equal(report.uploadedBase64Bytes, 0);
    assert.equal(report.uncertainUploadBase64BytesUpperBound, report.plannedBase64Bytes);
    assert.equal(JSON.stringify(report).includes('PRIVATE_'), false);
});

test('重复清单去重，默认CLI产出dry-run报告，失败用非零退出且不泄露配置', async t => {
    const f = await fixture(t);
    const dedup = await Tool.inspectAssets([...f.manifest, f.manifest[0]], f.mediaDir);
    assert.equal(dedup.failures.length, 0);
    assert.equal(dedup.files.length, 4);
    const args = [path.join(__dirname, 'yiben-media-sync.js'), '--manifest', f.manifestPath,
        '--media-dir', f.mediaDir, '--config', f.configPath, '--report', f.reportPath];
    const ok = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10000 });
    assert.equal(ok.status, 0);
    assert.equal(JSON.parse(await fs.readFile(f.reportPath, 'utf8')).mode, 'dry-run');
    await fs.writeFile(path.join(f.mediaDir, f.manifest[0].filename), 'bad');
    const bad = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10000 });
    assert.equal(bad.status, 1);
    assert.equal((ok.stdout + ok.stderr + bad.stdout + bad.stderr).includes('PRIVATE_'), false);
});
