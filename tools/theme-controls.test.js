'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Theme = require('../shared/app-theme');
const Storage = require('../shared/desktop-storage');
function memory(values = {}) {
    const data = new Map(Object.entries(values));
    return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}
test('all eight local themes have unique IDs; only bundled artwork is referenced', () => {
    assert.equal(Theme.THEMES.length, 8);
    assert.equal(new Set(Theme.THEMES.map(theme => theme.id)).size, 8);
    assert.deepEqual(Theme.THEMES.filter(theme => theme.mode === 'dark').map(theme => theme.id), ['ink', 'dusk']);
    for (const theme of Theme.THEMES) if (theme.image) assert.match(theme.image, /^styles\/themes\/(mist|dusk)\.png$/);
});
test('saved global theme wins over older reading preference; unknown IDs do not apply', () => {
    const storage = memory({ chronicleTheme: 'rose', journalTheme: 'dark' });
    const controller = Theme.create({ storage });
    assert.equal(controller.current(), 'rose'); assert.equal(controller.select('remote:https://invalid'), false);
    assert.equal(controller.current(), 'rose'); assert.equal(controller.select('sage'), true);
    assert.equal(Theme.create({ storage }).current(), 'sage');
    assert.equal(storage.getItem('journalTheme'), 'dark');
});
test('legacy desktop and mobile reading themes migrate without writing any diary data', () => {
    for (const [legacy, expected] of [['paper', 'paper'], ['dark', 'ink'], ['night', 'ink'], ['light', 'porcelain'], ['white', 'porcelain']]) {
        const storage = memory({ 'chronicle.theme': legacy, syncDoc: 'unchanged' });
        assert.equal(Theme.create({ storage }).current(), expected);
        assert.equal(storage.getItem('syncDoc'), 'unchanged');
    }
});
test('failed local save retains previous selection and rolls back an adapter cache mutation', () => {
    const storage = memory({ chronicleTheme: 'sage' });
    const controller = Theme.create({ storage });
    storage.setItem = (key, value) => { storage.data.set(key, value); throw new Error('disk full'); };
    assert.equal(controller.select('dusk'), false);
    assert.equal(controller.current(), 'sage'); assert.equal(storage.getItem('chronicleTheme'), 'sage');
    assert.match(controller.getError(), /未能保存/);
    storage.setItem = (key, value) => storage.data.set(key, value);
    assert.equal(controller.select('dusk'), true); assert.equal(controller.getError(), '');
});
test('desktop theme selection writes only ui-preferences, preserving the data store bytes', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-theme-store-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const archive = path.join(directory, 'calendar_storage.json');
    const original = JSON.stringify({ syncDoc: 'synthetic archive', widgetOpacity: '0.7' }); fs.writeFileSync(archive, original);
    const storage = Storage.create({ fs, dataFile: archive }), database = Storage.databaseFileFor(archive), before = fs.readFileSync(database);
    const controller = Theme.create({ storage }); assert.equal(controller.select('ink'), true);
    assert.deepEqual(fs.readFileSync(database), before, '换主题不写数据库');
    assert.equal(fs.readFileSync(path.join(directory, 'calendar_storage.before-sqlite.json'), 'utf8'), original, '导入后的旧数据文件原样留存');
    assert.equal(Storage.readFile(fs, archive).syncDoc, 'synthetic archive');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'ui-preferences.json'))), { widgetOpacity: '0.7', chronicleTheme: 'ink' });
    assert.equal(Theme.create({ storage: Storage.create({ fs, dataFile: archive }) }).current(), 'ink');
});
test('custom diary backgrounds keep readable body and metadata in both dark and light themes', () => {
    const lum = value => value.slice(1).match(/../g).map(c => parseInt(c, 16) / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
    const ratio = (a, b) => (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05);
    for (const color of ['#ffffff', '#12131c', '#f8eabc', '#0f74a6', '#ff1155', '#808080', '#777777', '#fafafa', '#000000']) {
        const palette = Theme.customSurfacePalette(color);
        assert.equal(palette.background, color);
        assert.ok(ratio(color, palette.ink) >= 4.5, color + ' body');
        assert.ok(ratio(color, palette.muted) >= 4.5, color + ' metadata');
        assert.ok(ratio(color, palette.line) >= 3, color + ' controls');
    }
    assert.equal(Theme.customSurfacePalette('url(https://invalid)'), null);
});
