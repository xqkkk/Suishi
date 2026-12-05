'use strict';
// 日历编辑页的“当天备忘录”：只列本机时区当天创建、未删除的备忘录。合成数据。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Memos = require('../shared/calendar-memos.js');
const at = (d, h, m) => new Date(2026, 10, d, h, m).getTime();
test('only memos created on that local day and not deleted are listed, oldest first', () => {
    const notes = [
        { id: 'late', createdAt: at(8, 23, 59), title: '晚上' }, { id: 'early', createdAt: at(8, 0, 0), title: '凌晨' },
        { id: 'next', createdAt: at(9, 0, 0), title: '第二天' }, { id: 'gone', createdAt: at(8, 12, 0), deletedAt: at(8, 13, 0), title: '已删除' },
        { id: 'bad', createdAt: 0, title: '没有时间' }, null, { createdAt: at(8, 9, 0), title: '没有编号' }];
    assert.deepEqual(Memos.forDate(notes, '2026-11-8').map(note => note.id), ['early', 'late']);
    assert.deepEqual(Memos.forDate(notes, '2026-11-08').map(note => note.id), ['early', 'late'], '日期补零也能识别');
    assert.deepEqual(Memos.forDate(notes, 'not-a-date'), []);
});
test('titles fall back to the first line of the body and previews stay short', () => {
    assert.equal(Memos.titleOf({ title: '  购物 ' }), '购物');
    assert.equal(Memos.titleOf({ title: '', body: '\n## 周末计划\n- 爬山' }), '周末计划');
    assert.equal(Memos.titleOf({ title: '', body: '' }), '未命名备忘录');
    const long = Memos.preview({ body: '一'.repeat(300) }, 20);assert.equal(long.length, 21);assert.ok(long.endsWith('…'));
    // 没有标题时，摘要不重复已经当作标题的那一行；有标题时摘要仍从正文开头写起。
    assert.equal(Memos.preview({ title: '', body: '周末计划\n爬山\n买菜' }), '爬山 买菜');
    assert.equal(Memos.preview({ title: '', body: '只有一行' }), '');
    assert.equal(Memos.preview({ title: '', body: '甲'.repeat(40) + '乙乙\n丙' }), '乙乙 丙');
    assert.equal(Memos.preview({ title: '计划', body: '周末计划\n爬山' }), '周末计划 爬山');
});
test('load never breaks the calendar editor when memos cannot be read', async () => {
    assert.deepEqual(await Memos.load(null, '2026-11-8'), []);
    assert.deepEqual(await Memos.load({ list: async () => { throw new Error('服务未就绪'); } }, '2026-11-8'), []);
    assert.deepEqual((await Memos.load({ list: async () => [{ id: 'a', createdAt: at(8, 10, 0), title: '当天' }] }, '2026-11-8')).map(note => note.id), ['a']);
});
