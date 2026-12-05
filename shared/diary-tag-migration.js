'use strict';
// Explicit, local-only maintenance jobs run before the first storage reader.
// Their alias map then travels through ordinary cross-device synchronization.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Model = require('./sync-model');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function atomic(file, value) {
    const temp = file + '.pending-' + crypto.randomUUID();
    let handle;
    try {
        handle = fs.openSync(temp, 'wx', 0o600);
        fs.writeFileSync(handle, value);
        fs.fsyncSync(handle);
        fs.closeSync(handle); handle = null;
        fs.renameSync(temp, file);
    } finally {
        if (handle != null) fs.closeSync(handle);
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
}
function applyPending(dataDir) {
    const pending = path.join(dataDir, 'pending-diary-tag-merges.json');
    if (!fs.existsSync(pending)) return { status: 'none' };
    const jobText = fs.readFileSync(pending, 'utf8'), job = JSON.parse(jobText);
    if (job.version !== 1 || !/^[A-Za-z0-9_-]{1,100}$/.test(job.id) || !Array.isArray(job.merges) || job.merges.length > 50 || !job.merges.length) throw new Error('标签合并任务格式无效');
    for (const item of job.merges) if (!Array.isArray(item.from) || !item.from.length || item.from.some(name => typeof name !== 'string' || !name.trim()) || typeof item.to !== 'string' || !item.to.trim()) throw new Error('标签合并规则无效');
    const dataFile = path.join(dataDir, 'calendar_storage.json'), preferencesFile = path.join(dataDir, 'ui-preferences.json');
    // 这个一次性任务直接改写旧的 JSON 数据文件；数据已在数据库里时不能照做，任务文件保留。
    if (fs.existsSync(path.join(dataDir, 'chronicle.db'))) throw new Error('标签合并任务只支持旧数据文件格式，未执行');
    const before = fs.readFileSync(dataFile, 'utf8'), storage = JSON.parse(before);
    if (!storage.syncDoc) throw new Error('日记数据尚未准备好，未执行合并');
    const document = typeof storage.syncDoc === 'string' ? JSON.parse(storage.syncDoc) : storage.syncDoc;
    if (!object(document) || !object(document.diary) || !object(document.diary.entries)) throw new Error('日记数据格式无效，未执行合并');
    const preferencesText = fs.existsSync(preferencesFile) ? fs.readFileSync(preferencesFile, 'utf8') : '{}';
    const preferences = JSON.parse(preferencesText);
    if (!object(preferences)) throw new Error('本机偏好文件格式无效，未执行合并');
    const entries = JSON.stringify(document.diary.entries);
    // Observe existing clocks without rewriting legacy/native record payloads.
    Model.normalizeDoc(document);
    const results = job.merges.map(item => Model.mergeDiaryTags(document, item.from, item.to));
    if (JSON.stringify(document.diary.entries) !== entries) throw new Error('标签合并改变了原始日记，已取消');
    const backup = path.join(dataDir, '_merge_backup', 'tag-merge-' + job.id);
    fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
    const backupFile = path.join(backup, 'calendar_storage.json');
    if (!fs.existsSync(backupFile)) atomic(backupFile, before);
    const originalBackup = fs.readFileSync(backupFile, 'utf8'), backupStorage = JSON.parse(originalBackup);
    const backupDocument = typeof backupStorage.syncDoc === 'string' ? JSON.parse(backupStorage.syncDoc) : backupStorage.syncDoc;
    if (!object(backupDocument?.diary?.entries)) throw new Error('已有标签备份无效，未执行合并');
    if (!fs.existsSync(path.join(backup, 'ui-preferences.json'))) atomic(path.join(backup, 'ui-preferences.json'), preferencesText);
    if (fs.readFileSync(dataFile, 'utf8') !== before) throw new Error('数据正在变化，合并将于下次启动重试');
    if (results.some(item => item.changed)) {
        storage.syncDoc = typeof storage.syncDoc === 'string' ? JSON.stringify(document) : document;
        atomic(dataFile, JSON.stringify(storage));
    }
    preferences.pendingSyncTimestamp = String(Model.nextTimestamp());
    atomic(preferencesFile, JSON.stringify(preferences));
    const report = { status: 'applied', id: job.id, appliedAt: new Date().toISOString(), results, backup,
        entriesUnchanged: true, originalEntriesSha256: hash(entries), updatedEntriesSha256: hash(JSON.stringify(document.diary.entries)),
        originalFileSha256: hash(originalBackup), attemptFileSha256: hash(before), updatedFileSha256: hash(fs.readFileSync(dataFile)) };
    atomic(path.join(backup, 'report.json'), JSON.stringify(report, null, 2));
    if (fs.readFileSync(pending, 'utf8') !== jobText) throw new Error('标签任务已变化，保留待处理任务');
    fs.unlinkSync(pending);
    return report;
}
module.exports = { applyPending };
