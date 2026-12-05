'use strict';
// Copy-only migration. The old directory is never modified; the new directory
// must contain no user data. Checksums are checked before promotion. The old
// directory is recognised by its data files, so folders of the previous name
// (Chronicle.exe, 我的日历.exe) and of the current name (Suishi.exe) both work.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// 2.42.0 起主要数据在 SQLite 数据库 chronicle.db 里（异常退出时旁边可能留有 -journal，必须一并带走才能恢复）；
// 更早的版本是 calendar_storage.json，2.41.0 另有草稿小文件 local-drafts.json。新版首次启动会把旧 JSON 导入数据库。
const DATA_FILES = ['chronicle.db', 'chronicle.db-journal', 'calendar_storage.json', 'local-drafts.json', 'sync-config.json', 'window-settings.json',
    'ui-preferences.json', 'journal-settings.json', 'usage-settings.json', 'pending-diary-tag-merges.json',
    'pending-daily-routine-consolidation.json', 'daily-routine-consolidation-plan.private.json'];
const DATA_DIRS = ['media', 'memos-v1', 'usage-v1'];
const digest = file => {
    const hash = crypto.createHash('sha256'), fd = fs.openSync(file, 'r'), buffer = Buffer.alloc(1024 * 1024);
    try { let n; while ((n = fs.readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, n)); }
    finally { fs.closeSync(fd); }
    return hash.digest('hex');
};
const within = (base, candidate) => { const rel = path.relative(base, candidate); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };

function assertNotRunning(source, destination) {
    if (process.platform !== 'win32') return;
    // Read executable paths only; never inspect titles, command arguments or data.
    const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); @(Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath,Name) | ConvertTo-Json -Compress";
    let processes;
    try { processes = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 })); }
    catch (_) { throw new Error('无法确认旧程序已退出。请退出岁时（旧版名为 Chronicle）后重新运行导入工具。'); }
    for (const item of processes || []) {
        if (Number(item.ProcessId) === process.pid) continue;
        if (item.ExecutablePath && (within(source, path.resolve(item.ExecutablePath)) || within(destination, path.resolve(item.ExecutablePath)))) {
            throw new Error('旧版或新版岁时仍在运行，请先从托盘菜单退出后再导入。');
        }
        if (!item.ExecutablePath && /^(Suishi|Chronicle|我的日历|usage-capture-windows)\.exe$/i.test(item.Name || '')) {
            throw new Error('无法确认某个岁时（或旧版 Chronicle）进程所属目录，请先退出所有版本后再导入。');
        }
    }
}

function fileInventory(root) {
    const result = {};
    function inspect(relative) {
        const full = path.join(root, relative), stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) throw new Error('数据包含链接，无法安全自动复制；请先恢复为普通文件。');
        if (stat.isDirectory()) { for (const name of fs.readdirSync(full).sort()) inspect(path.join(relative, name)); }
        else if (stat.isFile()) result[relative.replaceAll(path.sep, '/')] = { bytes: stat.size, sha256: digest(full) };
        else throw new Error('数据中存在不支持的文件类型。');
    }
    for (const name of [...DATA_FILES, ...DATA_DIRS]) if (fs.existsSync(path.join(root, name))) inspect(name);
    return result;
}

function migrate(sourceInput, destinationInput, options = {}) {
    const source = fs.realpathSync(sourceInput), destination = fs.realpathSync(destinationInput);
    if (within(source, destination) || within(destination, source)) throw new Error('请选择与新版目录分开的旧版程序目录。');
    if (!fs.existsSync(path.join(source, 'chronicle.db')) && !fs.existsSync(path.join(source, 'calendar_storage.json'))) throw new Error('所选目录没有岁时数据（chronicle.db 或 calendar_storage.json）。请选择旧版 Chronicle.exe 或 Suishi.exe 所在的程序目录；若仍没有，请先打开旧版并正常退出。');
    if (!fs.existsSync(path.join(destination, 'release-manifest.json'))) throw new Error('新版目录缺少发行清单，请重新完整解压。');
    for (const name of [...DATA_FILES, ...DATA_DIRS]) {
        if (fs.existsSync(path.join(destination, name))) throw new Error('新版目录已经有数据，导入已停止，不会覆盖或混合两份数据。请重新解压到空的新目录后导入。');
    }
    const assertClosed = options.assertNotRunning || assertNotRunning;
    assertClosed(source, destination);
    const initial = fileInventory(source), stage = fs.mkdtempSync(path.join(destination, '.data-import-'));
    const promoted = [];
    try {
        for (const name of Object.keys(initial)) {
            const target = path.join(stage, name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(path.join(source, name), target, fs.constants.COPYFILE_EXCL);
        }
        const staged = fileInventory(stage);
        if (JSON.stringify(staged) !== JSON.stringify(initial)) throw new Error('复制校验未通过，原始数据仍完整保留在旧版目录。');
        assertClosed(source, destination);
        if (JSON.stringify(fileInventory(source)) !== JSON.stringify(initial)) throw new Error('复制期间旧版数据发生了变化；导入已停止，请确保旧程序完全退出。');
        for (const name of fs.readdirSync(stage)) {
            if (fs.existsSync(path.join(destination, name))) throw new Error('导入期间新版目录出现了数据，已停止。');
            fs.renameSync(path.join(stage, name), path.join(destination, name));
            promoted.push(name);
        }
        const final = fileInventory(destination);
        if (JSON.stringify(final) !== JSON.stringify(initial)) throw new Error('写入后校验未通过。');
        const receipt = { schemaVersion: 1, copiedAt: new Date().toISOString(), sourceUnchanged: true,
            sourceDirectory: source, files: initial, fileCount: Object.keys(initial).length };
        fs.writeFileSync(path.join(destination, 'data-import-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
        fs.rmdirSync(stage);
        return { copiedFiles: receipt.fileCount, sourceUnchanged: true };
    } catch (error) {
        // Only roll back the files created by this attempt. Nothing from the old
        // directory is changed, and a failed attempt remains in its staging folder.
        for (const name of promoted.reverse()) {
            const current = path.join(destination, name), recovery = path.join(stage, name);
            if (fs.existsSync(current) && !fs.existsSync(recovery)) fs.renameSync(current, recovery);
        }
        throw error;
    }
}

module.exports = { migrate, fileInventory, assertNotRunning, DATA_FILES, DATA_DIRS };
if (require.main === module) {
    try {
        let [source, destination] = process.argv.slice(2);
        if (!source && !destination && process.platform === 'win32') {
            destination = path.resolve(__dirname, '..');
            // A fixed folder-selection command, without execution-policy changes
            // or evaluation of user-supplied paths as PowerShell source.
            const picker = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $dialog=New-Object System.Windows.Forms.FolderBrowserDialog; $dialog.Description='选择旧版程序目录：Chronicle、我的日历或岁时（先退出旧版与新版）'; $dialog.ShowNewFolderButton=$false; if($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Write($dialog.SelectedPath)}";
            source = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(picker, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true }).trim();
            if (!source) process.exit(0);
        }
        if (!source || !destination) throw new Error('请选择旧版程序目录。');
        const result = migrate(source, destination);
        console.log(`已校验并复制 ${result.copiedFiles} 个数据文件。旧版目录保持不变。现在可以打开新目录中的 Suishi.exe，并修改旧快捷方式。`);
    } catch (error) { console.error(error.message); process.exitCode = 1; }
}
