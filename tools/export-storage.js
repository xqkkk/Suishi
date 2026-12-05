#!/usr/bin/env node
'use strict';
// 把电脑端数据目录里的数据导出成旧版 calendar_storage.json 的形状（{ 键: 文本 }），供只认 JSON 的旧工具或人工检查使用。
// 只读：以只读方式打开数据库，不改动数据目录里的任何东西。输出文件必须在数据目录之外，且不能已存在。
// 用法：node tools/export-storage.js <数据目录> <输出.json>
const fs = require('node:fs'), path = require('node:path');
const Storage = require('../shared/desktop-storage');
function exportStorage(dataDir, output) {
    const directory = path.resolve(dataDir), target = path.resolve(output), relative = path.relative(directory, target);
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) throw new Error('输出文件不能放在数据目录里');
    if (fs.existsSync(target)) throw new Error('输出文件已存在，不覆盖');
    const snapshot = Storage.readFile(fs, path.join(directory, 'calendar_storage.json'));
    fs.writeFileSync(target, JSON.stringify(snapshot), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return { keys: Object.keys(snapshot).length, bytes: fs.statSync(target).size };
}
module.exports = { exportStorage };
if (require.main === module) {
    try {
        const [dataDir, output] = process.argv.slice(2);
        if (!dataDir || !output) throw new Error('用法：node tools/export-storage.js <数据目录> <输出.json>');
        const result = exportStorage(dataDir, output);
        console.log('已导出 ' + result.keys + ' 项，' + result.bytes + ' 字节（内容未显示）');
    } catch (error) { console.error(error.message); process.exit(1); }
}
