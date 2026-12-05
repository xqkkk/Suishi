'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const I18n = require('./i18n.js');
const T = (text, params, context) => I18n.t(text, params, context);

// Keep export preferences in the local Electron profile, outside calendar data.
async function writeAtomic(filePath, text, io = fs) {
  const temporary = path.join(path.dirname(filePath),
    `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`);
  let handle;
  try {
    handle = await io.open(temporary, 'wx', 0o600);
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await io.rename(temporary, filePath);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await io.unlink(temporary).catch(() => {});
  }
}

async function defaultExportDirectory(settingsPath, downloadsDirectory, io) {
  try {
    const settings = JSON.parse(await io.readFile(settingsPath, 'utf8'));
    if (typeof settings.lastDirectory === 'string' && path.isAbsolute(settings.lastDirectory)
        && (await io.stat(settings.lastDirectory)).isDirectory()) return settings.lastDirectory;
  } catch (_) {
    // Missing or stale local preferences should never prevent an export.
  }
  return downloadsDirectory;
}

function exportError(error) {
  const explanations = {
    EACCES: T('没有权限写入该位置，请选择其他文件夹。'),
    EPERM: T('无法写入该位置，请检查文件夹权限或选择其他位置。'),
    ENOSPC: T('磁盘空间不足，请清理空间或选择其他磁盘。'),
    ENOENT: T('保存位置已不存在，请重新选择文件夹。'),
    EISDIR: T('所选路径是文件夹，请为备份指定文件名。')
  };
  return explanations[error.code] || T('无法保存备份：{message}', { message: error.message || T('未知错误') });
}

async function saveBackupWithDialog({ payload, parentWindow, dialog, settingsPath,
  downloadsDirectory, io = fs }) {
  try {
    if (!payload || typeof payload.data !== 'string' || Buffer.byteLength(payload.data, 'utf8') > 64 * 1024 * 1024) {
      throw new Error(T('备份内容无效或超过 64 MB。'));
    }
    const parsed = JSON.parse(payload.data);
    if (!parsed || parsed.version !== '1.2' || !parsed.tables || typeof parsed.tables !== 'object'
        || Array.isArray(parsed.tables)) throw new Error(T('备份数据格式无效。'));
    const filename = typeof payload.filename === 'string'
      && /^calendar_data_[\d_-]+\.json$/.test(payload.filename)
      ? payload.filename : 'calendar_data.json';
    const directory = await defaultExportDirectory(settingsPath, downloadsDirectory, io);
    const choice = await dialog.showSaveDialog(parentWindow, {
      title: T('导出日历备份'),
      buttonLabel: T('保存备份'),
      defaultPath: path.join(directory, filename),
      filters: [{ name: T('日历备份（JSON）'), extensions: ['json'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation']
    });
    if (choice.canceled || !choice.filePath) return { status: 'canceled' };
    const filePath = path.extname(choice.filePath) ? choice.filePath : choice.filePath + '.json';
    if (!path.isAbsolute(filePath)) throw new Error(T('请选择完整的保存路径。'));
    await writeAtomic(filePath, payload.data, io);

    // A preferences write failure must not turn a successful backup into an error.
    let rememberedDirectory = true;
    try {
      await io.mkdir(path.dirname(settingsPath), { recursive: true });
      await writeAtomic(settingsPath, JSON.stringify({ lastDirectory: path.dirname(filePath) }, null, 2) + '\n', io);
    } catch (_) {
      rememberedDirectory = false;
    }
    return { status: 'saved', filePath, rememberedDirectory };
  } catch (error) {
    return { status: 'error', error: exportError(error) };
  }
}

module.exports = { saveBackupWithDialog, writeAtomic };
