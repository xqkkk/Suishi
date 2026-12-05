#!/usr/bin/env node
'use strict';
// Standalone synthetic UI specimen. It never accepts a source/profile path.
const fs = require('node:fs'), path = require('node:path');
const Model = require('../shared/sync-model'), Diary = require('../shared/diary-native'), Metadata = require('../shared/desktop-routine-metadata');
function buildSpecimen() {
    const tables = { routine: { name: 'Daily Routine', data: { '2026-10-1': { text: '日历正文保持不变', color: 'red' } }, todoData: {}, todos: [] } };
    const doc = Model.docFromLegacy(tables, [], 100); Model.saveDiaryCategory(doc, { id: 'routine-cat', name: 'daily routine' });
    const items = [
        { id: 'morning', title: '晨间记录（合成）', at: Date.parse('2026-10-01T00:12:34.567Z'), address: '合成来源地点 A', weather: '晴', temperature: '23℃', device: { name: 'Synthetic Mac', platform: 'darwin', osVersion: 'synthetic', appVersion: 'test' } },
        { id: 'night', title: '晚间记录（合成）', at: Date.parse('2026-10-01T10:40:56.789Z'), address: '合成来源地点 B', weather: '阴', temperature: '24℃', device: { name: 'Synthetic Phone', platform: 'android', osVersion: 'synthetic', appVersion: 'test' } }
    ];
    for (const item of items) Model.saveDiaryEntry(doc, { id: item.id, date: '2026-10-1', category: 'routine-cat', title: item.title, content: '这一篇日记仍由用户保留，迁移不改正文。', tags: ['合成标签'], mood: '平静',
        details: { ...Diary.createDetails({ now: item.at }), recordedAt: item.at - 60000, location: { address: item.address, latitude: 31.23, longitude: 121.47, accuracy: 8, capturedAt: item.at - 5000 }, weather: { condition: item.weather, temperature: item.temperature, code: 7, capturedAt: item.at - 3000 }, device: item.device, customMetadata: { rawPreserved: [1, false, null] } } });
    Model.saveCellMetadata(doc, 'routine', '2026-10-1', { location: { address: '日历已有地点（保留）' }, weather: { temperature: '原温度' } });
    Model.saveCellMetadata(doc, 'routine', '2026-10-1', { weather: { temperature: '' } });
    tables.routine.calendarMetadata = JSON.parse(JSON.stringify(doc.calendarMetadata.routine));
    const storage = { syncDoc: JSON.stringify(doc), calendarTables: JSON.stringify(tables) }, plan = Metadata.buildPlan(storage), result = Metadata.transform(storage, plan), after = JSON.parse(result.storage.syncDoc);
    return { synthetic: true, productionDataRead: false, tableId: 'routine', date: '2026-10-1', doc: after, tables: JSON.parse(result.storage.calendarTables), metadata: Model.readCellMetadata(after, 'routine', '2026-10-1'), counts: result.counts,
        invariants: { diaryUnchanged: Model.stableStringify(after.diary) === Model.stableStringify(doc.diary), tablesUnchanged: Model.stableStringify(after.tables) === Model.stableStringify(doc.tables), expectedSourceCount: 2, primaryAddressPreserved: '日历已有地点（保留）', explicitTemperatureClearPreserved: true } };
}
module.exports = { buildSpecimen };
if (require.main === module) {
    if (process.argv.length !== 4 || process.argv[2] !== '--output') { console.error('EXPLICIT_SYNTHETIC_OUTPUT_REQUIRED'); process.exitCode = 1; }
    else { const output = path.resolve(process.argv[3]); fs.writeFileSync(output, JSON.stringify(buildSpecimen(), null, 2) + '\n', { flag: 'wx', mode: 0o600 }); console.log(JSON.stringify({ synthetic: true, output })); }
}
