'use strict';
// 备忘录图片标记的拆分、合成与摘要；全部是合成数据。
const test = require('node:test'), assert = require('node:assert/strict');
global.ChronicleMemoImages = require('../shared/memo-images.js');
const Images = global.ChronicleMemoImages, Memos = require('../shared/calendar-memos.js'), Service = require('../shared/memo-service.js');
const a = Images.token('img_' + 'a'.repeat(64)), b = Images.token('img_' + 'b'.repeat(16));

test('parse and serialize are exact inverses, including blank lines and images at the edges', () => {
    for (const text of ['', '只有文字', '甲\n' + a + '\n乙', a, a + '\n', '\n' + a, a + '\n' + b, a + '\n\n' + b, '甲\n\n' + a + '\n\n乙', '行内 ' + a + ' 不拆', a + '\n' + a])
        assert.equal(Images.serialize(Images.parse(text)).text, text, JSON.stringify(text));
    assert.deepEqual(Images.parse('甲\n' + a + '\n乙').map(block => block.type), ['text', 'image', 'text']);
    assert.deepEqual(Images.parse(a + '\n' + b).map(block => block.type === 'text' ? block.value : 'img'), [null, 'img', null, 'img', null]);
});

test('ids, counts and summaries treat images as [图片] and never leak the asset link', () => {
    assert.deepEqual(Images.idsIn(a + '\n文字\n' + b + '\n' + a), ['img_' + 'a'.repeat(64), 'img_' + 'b'.repeat(16)]);
    assert.equal(Images.has(a), true); assert.equal(Images.has('普通文字'), false); assert.equal(Images.idsIn(a + '\n' + b).length, 2, '连续调用不受正则状态影响');
    assert.equal(Images.strip('前\n' + a + '\n后'), '前\n[图片]\n后');
    assert.throws(() => Images.token('../etc'), /图片标识无效/);
    const note = { title: '', body: a + '\n读书笔记标题\n' + b + '\n正文内容', format: 'plain' };
    assert.equal(Memos.titleOf(note), '读书笔记标题');
    assert.equal(Memos.preview(note), '[图片] 正文内容');
    assert.ok(!Memos.preview({ title: '有标题', body: a + '\n正文' }).includes('chronicle-asset'));
});

test('TXT export writes images as [图片]; Markdown export keeps the image lines', async () => {
    const doc = { notes: { m: {} } }, note = { id: 'm', title: '带图', body: '前\n' + a + '\n后', format: 'plain' };
    const Model = { get: () => note }, store = { read: async () => doc, init: async () => {}, deviceId: 'd', getSyncState: async () => ({}), setSyncState: async () => {}, listDrafts: async () => [] };
    const service = Service.create({ Model, store, Sync: { create: () => ({ start() {}, stop: async () => {}, markDirty() {}, getStatus: () => ({}) }) }, getConfig: async () => ({ enabled: false }), transport: async () => { throw new Error('offline'); }, autoStart: false });
    assert.equal((await service.exportPayload({ id: 'm', format: 'txt' })).text, '带图\n\n前\n[图片]\n后');
    assert.match((await service.exportPayload({ id: 'm', format: 'md' })).text, /chronicle-asset:img_a+/);
});
