'use strict';

// Offline, additive import. Original exports and every source record remain
// recoverable; no user data is changed without the explicit --apply flag.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const Model = require('../shared/sync-model');
const Source = require('../shared/diary-import-source');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const clone = value => JSON.parse(JSON.stringify(value));
const stable = Model.stableStringify;

function privateWrite(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    fs.chmodSync(file, 0o600);
}
function shanghaiTime(timestamp) {
    assert(Number.isSafeInteger(timestamp) && timestamp > 0, '无效原日记时间');
    return new Date(timestamp + 8 * 3600000).toISOString().replace('Z', '+08:00');
}
function categoryName(record) { return record.category || record.type || ''; }
function tagsFor(record) { return record.tag ? record.tag.split('|') : []; }
function presentationFor(record) {
    const rows = [{ label: '来源', value: '一本日记' },
        { label: '日记时间', value: shanghaiTime(record.createTime).replace('T', ' ') },
        { label: '最后修改', value: shanghaiTime(record.updateTime).replace('T', ' ') }];
    function add(label, value) { if (value !== null && value !== undefined && value !== '') rows.push({ label, value: String(value) }); }
    if (record.recordTime) add('原记录时间', shanghaiTime(record.recordTime).replace('T', ' '));
    add('天气', record.weather); add('温度', record.temperature); add('地点', record.address);
    if (record.latitude !== null || record.longitude !== null) {
        add('经纬度', `${record.latitude ?? '未记录'}, ${record.longitude ?? '未记录'}`);
    }
    add('原分类', categoryName(record)); add('原标签', tagsFor(record).join(' · '));
    add('记录设备', record.device); add('原背景颜色', record.color);
    if (record.top) add('原应用置顶时间', shanghaiTime(record.top).replace('T', ' '));
    return rows;
}

function buildPlan({ records, categories, tags, models, backupVersion, assets, zipSha256, txtRecords, sourceFiles }) {
    assert.equal(backupVersion, 3, '只处理已核验的备份版本');
    assert(Array.isArray(records) && records.length > 0);
    assert.equal(txtRecords.length, records.length, 'TXT 与原始备份篇数不一致');
    const seen = new Set(), usedAssets = new Set();
    const assetByName = new Map(assets.map(asset => [asset.sourceName, asset]));
    assert.equal(assetByName.size, assets.length, '重复原附件名');
    const catalogs = { categories, tags, models, backupVersion };
    const liveTags = new Set(tags.filter(tag => !tag.deleted).map(tag => tag.name));
    const batchId = 'yiben-' + zipSha256.slice(0, 16);
    const entries = records.map((record, index) => {
        assert(record && typeof record === 'object' && /^[0-9a-f-]{36}$/i.test(record.uuid), '无效原记录 ID');
        assert(!seen.has(record.uuid), '原备份包含重复 UUID'); seen.add(record.uuid);
        assert.equal(typeof record.content, 'string', '原正文不是文本');
        assert((record.title || '').length <= 120, '原标题超过当前标题长度，不能静默裁剪');
        const time = shanghaiTime(record.createTime);
        assert.equal(time.slice(0, 16), txtRecords[index].datetime, `第 ${index + 1} 篇时间对照失败`);
        const day = `${record.year}-${record.monthOfYear}-${record.dayOfMonth}`;
        assert.equal(time.slice(0, 10), `${record.year}-${String(record.monthOfYear).padStart(2, '0')}-${String(record.dayOfMonth).padStart(2, '0')}`);
        const renderedText = [record.title || '', record.content].filter(Boolean).join('\n');
        assert.equal(renderedText.trim(), txtRecords[index].body.trim(), `第 ${index + 1} 篇原文字对照失败`);
        const name = categoryName(record);
        assert(name.length <= 20, '活动分类名称不可被截断');
        const entryTags = tagsFor(record);
        assert(entryTags.every(tag => liveTags.has(tag) && tag.trim() === tag && tag.length <= 20), '标签映射不能丢失或截断');
        const entryAssets = (record.images ? record.images.split('|') : []).map(url => {
            const filename = decodeURIComponent(new URL(url).pathname.split('/').pop());
            const asset = assetByName.get(filename);
            assert(asset, `附件缺失：第 ${index + 1} 篇`);
            usedAssets.add(filename);
            return clone(asset);
        });
        assert(entryAssets.length <= 20, '图片数量不可被截断');
        const payload = { version: 1, sourceApp: '一本日记', batchId, recordId: record.uuid,
            record: clone(record), catalogs, presentation: presentationFor(record), assets: entryAssets };
        const content = Source.pack(record.content, payload);
        assert.deepEqual(Source.unpack(content).source.record, record);
        assert.deepEqual(Source.unpack(content).source.catalogs, catalogs);
        assert.equal(Source.unpack(content).body, record.content);
        return { ordinal: index + 1, id: 'yiben_' + record.uuid, sourceSha256: digest(stable(record)),
            categoryName: name, entry: { date: day, title: record.title || '', content,
                tags: entryTags, images: entryAssets.map(asset => asset.id), mood: '', createdAt: record.createTime } };
    });
    assert.equal(usedAssets.size, assets.length, '存在没有关联到日记的原始附件，不能忽略');
    const activeCategories = [...new Set(records.map(categoryName).filter(Boolean))].map(name => ({
        id: 'yiben_cat_' + digest(name).slice(0, 24), name, color: '',
        original: categories.filter(category => category.name === name)
    }));
    const activeTags = tags.filter(tag => !tag.deleted).map(tag => ({ name: tag.name, order: tag.order || 0 }));
    return { version: 1, batchId, zipSha256, sourceFiles, catalogs, entries, categories: activeCategories,
        tags: activeTags, assets, summary: { entries: entries.length, originalImages: assets.length,
            days: new Set(entries.map(item => item.entry.date)).size, activeCategories: activeCategories.length,
            activeTags: activeTags.length, sourceCategories: categories.length, sourceTags: tags.length,
            preservedDeletedCategories: categories.filter(category => category.isDeleted).length,
            preservedDeletedTags: tags.filter(tag => tag.deleted).length,
            firstDate: shanghaiTime(records[0].createTime), lastDate: shanghaiTime(records.at(-1).createTime) } };
}

function importIntoStorage(storage, plan) {
    const result = clone(storage);
    const originalDoc = JSON.parse(storage.syncDoc || '{}');
    Model.normalizeDoc(originalDoc); // Observe the existing Lamport timestamps.
    const doc = clone(originalDoc);
    if (!doc.diary) doc.diary = { entries: {}, categories: {}, tags: {} };
    const categoryIds = new Map();
    for (const category of plan.categories) {
        const existing = Object.entries(doc.diary.categories || {}).find(([, item]) => !item.deleted && item.name === category.name);
        const id = existing ? existing[0] : category.id;
        categoryIds.set(category.name, id);
        if (!existing) Model.saveDiaryCategory(doc, { id, name: category.name, color: category.color });
    }
    for (const tag of plan.tags) {
        if (!Object.hasOwn(doc.diary.tags, tag.name)) doc.diary.tags[tag.name] = { order: tag.order, updatedAt: Model.nextTimestamp() };
    }
    let added = 0, skipped = 0;
    for (const item of plan.entries) {
        const existing = doc.diary.entries[item.id];
        if (existing) {
            assert(!existing.deleted, '本批记录曾在 Chronicle 删除，拒绝自动复活');
            const source = Source.unpack(existing.content).source;
            assert(source && digest(stable(source.record)) === item.sourceSha256, '记录 ID 冲突，拒绝覆盖现有内容');
            skipped++;
            continue; // Preserve even user-edited body, title, tags and categories.
        }
        Model.saveDiaryEntry(doc, { id: item.id, ...item.entry, category: categoryIds.get(item.categoryName) || '' });
        const written = doc.diary.entries[item.id];
        assert.equal(written.content, item.entry.content, '保存时正文或封存信息发生变化');
        assert.deepEqual(written.images, item.entry.images);
        assert.deepEqual(written.tags, item.entry.tags);
        assert.equal(written.createdAt, item.entry.createdAt);
        added++;
    }
    for (const [key, value] of Object.entries(originalDoc)) if (key !== 'diary') assert.deepEqual(doc[key], value);
    for (const [id, value] of Object.entries(originalDoc.diary?.entries || {})) assert.deepEqual(doc.diary.entries[id], value);
    const normalized = Model.normalizeDoc(doc);
    for (const item of plan.entries) {
        assert.equal(normalized.diary.entries[item.id].content, doc.diary.entries[item.id].content, '同步规范化丢失正文或元数据');
    }
    result.syncDoc = JSON.stringify(doc);
    result.activeWorkspace = 'journal';
    for (const key of Object.keys(storage)) if (!['syncDoc', 'activeWorkspace'].includes(key)) assert.equal(result[key], storage[key]);
    return { storage: result, added, skipped };
}

function loadPlanInputs(audit, sourceDir) {
    const inventory = readJson(path.join(audit, 'inventory.json'));
    for (const file of inventory.sources) assert.equal(digest(fs.readFileSync(path.join(sourceDir, file.name))), file.sha256, '原导出文件已变化');
    const decoded = path.join(audit, 'decoded');
    const decoderReport = readJson(path.join(decoded, 'decode-report.json'));
    for (const name of ['source.json', 'category.json', 'tag.json', 'model.json', 'version']) {
        assert.equal(decoderReport.files[name].ciphertextRoundtripVerified, true, '原始元数据未完成解码往返校验');
        assert.equal(digest(fs.readFileSync(path.join(decoded, name))), decoderReport.files[name].sha256, '解码后的原始元数据已变化');
    }
    return { records: readJson(path.join(decoded, 'source.json')), categories: readJson(path.join(decoded, 'category.json')),
        tags: readJson(path.join(decoded, 'tag.json')), models: readJson(path.join(decoded, 'model.json')),
        backupVersion: readJson(path.join(decoded, 'version')), assets: readJson(path.join(audit, 'asset-manifest.json')),
        zipSha256: inventory.sources.find(file => file.name.endsWith('.zip')).sha256,
        txtRecords: readJson(path.join(audit, 'txt-records-private.json')), sourceFiles: inventory.sources };
}

function copyVerified(source, target, expectedHash = digest(fs.readFileSync(source))) {
    if (fs.existsSync(target)) assert.equal(digest(fs.readFileSync(target)), expectedHash, '已有文件冲突，拒绝覆盖');
    else {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL); fs.chmodSync(target, 0o600);
    }
    assert.equal(digest(fs.readFileSync(target)), expectedHash);
}

function applyToDirectory({ dataDir, audit, sourceDir, expectedStorageSha }) {
    const file = path.join(dataDir, 'calendar_storage.json');
    const originalBytes = fs.readFileSync(file);
    assert.equal(digest(originalBytes), expectedStorageSha, '本地数据已变化，必须重新生成导入预览');
    const commands = cp.execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n');
    assert(!commands.some(command => ['Chronicle', '我的日历'].some(name => command.startsWith(path.join(dataDir, `${name}.app`, 'Contents/MacOS', name)))), '请先正常退出正在运行的 Chronicle');
    const plan = buildPlan(loadPlanInputs(audit, sourceDir));
    const allAudit = readJson(path.join(audit, 'FINAL_ALL_FORMAT_AUDIT.json'));
    assert.equal(allAudit.status, 'complete_source_formats_crosschecked', '三种原始格式尚未完成一致性核对');
    assert.deepEqual(allAudit.unresolved_mismatches, [], '仍有未解释的三格式差异');
    assert.equal(allAudit.counts.source_records, plan.entries.length);
    const imported = importIntoStorage(JSON.parse(originalBytes), plan);
    const archive = path.join(dataDir, 'imports', plan.batchId);
    fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
    const beforeFile = path.join(archive, 'before', 'calendar_storage.json');
    if (!fs.existsSync(beforeFile)) copyVerified(file, beforeFile, expectedStorageSha);
    for (const source of plan.sourceFiles) copyVerified(path.join(sourceDir, source.name), path.join(archive, 'originals', source.name), source.sha256);
    for (const name of ['source.json', 'category.json', 'tag.json', 'model.json', 'version', 'decode-report.json', 'decoder-provenance.json', 'decode-backup.cjs']) {
        copyVerified(path.join(audit, 'decoded', name), path.join(archive, 'decoded', name));
    }
    for (const asset of plan.assets) {
        for (const [name, sha] of [[asset.filename, asset.sha256], [asset.thumbnail, asset.thumbnailSha256]]) {
            assert(/^img_[0-9a-f]{16}(?:_t)?\.jpg$/.test(name), '媒体文件名无效');
            copyVerified(path.join(audit, 'staged-media', name), path.join(dataDir, 'media', name), sha);
        }
    }
    privateWrite(path.join(archive, 'asset-manifest.json'), plan.assets);
    copyVerified(path.join(audit, 'FINAL_ALL_FORMAT_AUDIT.json'), path.join(archive, 'source-audit.json'));
    assert.equal(digest(fs.readFileSync(file)), expectedStorageSha, '导入期间本地数据发生变化，已中止写入');
    const temporary = file + '.yiben-' + process.pid + '.tmp';
    const finalBytes = JSON.stringify(imported.storage);
    privateWrite(temporary, finalBytes);
    const fd = fs.openSync(temporary, 'r'); fs.fsyncSync(fd); fs.closeSync(fd);
    fs.renameSync(temporary, file);
    const report = { status: 'imported', batchId: plan.batchId, ...plan.summary, added: imported.added,
        skipped: imported.skipped, archive, beforeStorageSha256: expectedStorageSha,
        afterStorageSha256: digest(finalBytes), records: plan.entries.map(item => ({ id: item.id, ordinal: item.ordinal, sourceSha256: item.sourceSha256 })),
        validation: { sourceRecordsRecoverable: true, originalBodiesExact: true, originalImagesByteExact: true,
            existingCalendarTodoAndDiaryPreserved: true, normalizationRoundtrip: true } };
    privateWrite(path.join(archive, 'import-report.json'), report);
    return report;
}

if (require.main === module) {
    try {
        const args = process.argv.slice(2), value = flag => args[args.indexOf(flag) + 1];
        const dataDir = path.resolve(value('--data-dir'));
        const audit = path.resolve(value('--audit'));
        const sourceDir = path.resolve(value('--source-dir'));
        let report;
        if (args.includes('--apply')) report = applyToDirectory({ dataDir, audit, sourceDir, expectedStorageSha: value('--expected-storage-sha') });
        else {
            const plan = buildPlan(loadPlanInputs(audit, sourceDir));
            const before = fs.readFileSync(path.join(dataDir, 'calendar_storage.json'));
            const imported = importIntoStorage(JSON.parse(before), plan);
            privateWrite(path.join(audit, 'import-plan.json'), plan);
            privateWrite(path.join(audit, 'staged-calendar-storage.json'), JSON.stringify(imported.storage));
            report = { status: 'preview', ...plan.summary, batchId: plan.batchId, added: imported.added, skipped: imported.skipped,
                expectedStorageSha256: digest(before), stagedStorageSha256: digest(JSON.stringify(imported.storage)),
                stagedStorageBytes: Buffer.byteLength(JSON.stringify(imported.storage)) };
            privateWrite(path.join(audit, 'import-preview-report.json'), report);
        }
        console.log(JSON.stringify({ ...report, records: undefined }, null, 2));
    } catch (error) {
        // Assertion diffs and parser snippets may contain private diary text.
        const safe = error.code === 'ERR_ASSERTION' ? String(error.message).split('\n')[0]
            : ({ SyntaxError: '输入 JSON 无法解析', RangeError: '输入超出支持范围', TypeError: '输入字段类型不正确' }[error.name] || '文件或输入检查失败');
        console.error('导入中止：' + safe); process.exitCode = 1;
    }
}
module.exports = { buildPlan, importIntoStorage, loadPlanInputs, applyToDirectory, shanghaiTime };
