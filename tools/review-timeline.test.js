'use strict';
// 回顾页“近期回顾”的数据整理：桌面端和手机端共用，全部使用合成数据。
const test = require('node:test'), assert = require('node:assert/strict');
const Review = require('../shared/review-timeline.js');

const tables = {
    a: { name: '日常', data: { '2026-11-8': { text: '今天的事\n第二行说明' }, '2026-11-1': { text: '', tags: ['运动'] }, '2026-10-1': { text: '较早的记录' },
            '2026-11-9': { text: '未来的事' }, '2026-13-40': { text: '非法日期' }, '2026-11-7': { text: '', color: '' } },
        todos: [{ text: '读书', done: true }, { text: '  ' }], todoData: { '2026-11-8': [{ text: '跑步' }, { text: '写作', done: true }] } },
    old: { name: '归档表', archived: true, data: { '2026-11-8': { text: '归档里的记录' } }, todos: [{ text: '归档待办' }] }
};
const entries = [{ id: 'd1', date: '2026-11-8', title: '日记甲', content: '正文' }, { id: 'd2', date: '2026-11-2', title: '', content: '' },
    { id: 'e1', date: '2026-11-8', title: '', kind: 'event' }, { id: 'd3', date: '2026-9-1', title: '很早的日记' }];
const describe = entry => ({ isEvent: entry.kind === 'event', summary: entry.kind === 'event' ? '事件摘要' : entry.content });

test('range limits the timeline; archived tables, future and invalid dates are left out', () => {
    const data = Review.collect({ entries, tables, range: '7', todayKey: '2026-11-8', describe });
    assert.deepEqual(data.timeline.map(item => item.title), ['日记甲', '事件记录', '今天的事', '未命名日记']);
    assert.deepEqual(data.timeline.map(item => item.type), ['日记', '事件', '日常', '日记']);
    assert.equal(data.timeline[2].summary, '第二行说明');
    assert.deepEqual([data.recordedDays, data.journalCount, data.done, data.open], [2, 2, 2, 1]);
    assert.ok(!JSON.stringify(data).includes('归档') && !JSON.stringify(data).includes('未来') && !JSON.stringify(data).includes('非法'));
});
test('wider ranges add older records; todo counts never depend on the range', () => {
    const month = Review.collect({ entries, tables, range: '30', todayKey: '2026-11-8', describe });
    assert.deepEqual(month.timeline.map(item => item.dateKey), ['2026-11-8', '2026-11-8', '2026-11-8', '2026-11-2', '2026-11-1']);
    assert.equal(month.timeline.at(-1).title, '运动', '只有标签的日期用标签作标题');
    const all = Review.collect({ entries, tables, range: 'all', todayKey: '2026-11-8', describe });
    assert.equal(all.timeline.length, 7); assert.equal(all.journalCount, 3);
    assert.deepEqual([all.done, all.open], [month.done, month.open]);
});
test('timeline items carry identifiers instead of platform navigation', () => {
    const data = Review.collect({ entries, tables, range: '7', todayKey: '2026-11-8', describe });
    assert.deepEqual(data.timeline.map(item => [item.kind, item.id || item.tableId]), [['diary', 'd1'], ['diary', 'e1'], ['calendar', 'a'], ['diary', 'd2']]);
});
test('day labels mark today and yesterday and add the year only for other years', () => {
    assert.deepEqual(Review.dayLabel(Review.ordinal('2026-11-8'), '2026-11-8'), { label: '11月8日 周日', relative: '今天' });
    assert.deepEqual(Review.dayLabel(Review.ordinal('2026-11-7'), '2026-11-8'), { label: '11月7日 周六', relative: '昨天' });
    assert.equal(Review.dayLabel(Review.ordinal('2025-12-31'), '2026-11-8').label, '2025年12月31日 周三');
    assert.ok(Number.isNaN(Review.ordinal('2026-2-30')));
});
