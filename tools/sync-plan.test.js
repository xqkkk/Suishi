'use strict';
// 坚果云套餐与清零周期写死在 shared/sync-plan.js；全部为合成时间点，不访问网络。
const test = require('node:test');
const assert = require('node:assert/strict');
const Plan = require('../shared/sync-plan');
const Model = require('../shared/sync-model');
const Traffic = require('../shared/sync-traffic');

const beijing = text => new Date(text + '+08:00').getTime();

test('免费版额度写死为每月上传 1 GB、下载 3 GB，每月 3 日 0:00（北京时间）清零', () => {
    assert.equal(Plan.PLAN.name, '免费版');
    assert.equal(Plan.PLAN.uploadBytes, 1024 ** 3);
    assert.equal(Plan.PLAN.downloadBytes, 3 * 1024 ** 3);
    assert.equal(Plan.PLAN.resetDay, 3);
    assert.throws(() => { Plan.PLAN.resetDay = 9; });
});

test('与坚果云网页的“23 天后清零”一致：按整天数向下取整', () => {
    for (const [now, start, end] of [
        ['2026-11-09T02:30:00', '2026-11-03T00:00:00', '2026-12-03T00:00:00'],
        ['2026-10-10T16:52:04', '2026-10-03T00:00:00', '2026-11-03T00:00:00']
    ]) {
        const cycle = Plan.cycle(beijing(now));
        assert.equal(cycle.start, beijing(start), now);
        assert.equal(cycle.end, beijing(end), now);
        assert.equal(cycle.daysLeft, 23, now);
        assert.equal(Plan.countdown(beijing(now)), '23 天后清零');
    }
});

test('清零前一刻仍属上个周期，0:00 起进入新周期；跨年也正确', () => {
    const before = Plan.cycle(beijing('2026-11-02T23:35:46'));
    assert.equal(before.start, beijing('2026-10-03T00:00:00'));
    assert.equal(before.daysLeft, 0);
    assert.equal(Plan.countdown(beijing('2026-11-02T23:35:46')), '今天 24:00 清零');
    assert.equal(Plan.cycle(beijing('2026-11-03T00:00:00')).start, beijing('2026-11-03T00:00:00'));
    assert.equal(Plan.cycle(beijing('2026-11-02T23:59:59.999')).end, beijing('2026-11-03T00:00:00'));
    const newYear = Plan.cycle(beijing('2027-01-02T12:00:00'));
    assert.equal(newYear.start, beijing('2026-12-03T00:00:00'));
    assert.equal(newYear.end, beijing('2027-01-03T00:00:00'));
    assert.equal(Plan.cycle(beijing('2026-12-31T23:00:00')).end, beijing('2027-01-03T00:00:00'));
});

test('按北京时间计算，与运行设备的时区无关', () => {
    const now = Date.parse('2026-11-02T16:30:00Z'); // 北京时间 11 月 3 日 0:30
    assert.equal(Plan.cycle(now).start, Date.parse('2026-11-02T16:00:00Z'));
    assert.equal(Plan.monthDay(now), '11 月 3 日');
    assert.equal(Plan.clock(now), '00:30');
});

test('图片专项预算使用同一周期，旧的 30 天锚点不再影响计算', () => {
    const doc = Model.createEmptyDoc();
    Model.setUsageAnchor(doc, '2026-8-4');
    const now = beijing('2026-11-09T02:30:00');
    const cycle = Model.currentUsageCycle(doc, now);
    assert.equal(cycle.start, beijing('2026-11-03T00:00:00'));
    assert.equal(cycle.end, beijing('2026-12-03T00:00:00'));
    assert.equal(Model.daysUntilUsageReset(doc, now), 23);
    doc.usage = { synthetic: { days: { '2026-11-2': 700, '2026-11-3': 30, '2026-12-2': 5, '2026-12-3': 900 }, updatedAt: 1 } };
    assert.equal(Model.uploadUsage(doc, now), 35);
    assert.equal(Model.getUsageAnchor(doc), '2026-8-4', '旧锚点仍随文档保留，只是不再参与计算');
});

test('本周期上传量按 UTC 日统计桶求和，跨越清零时刻的那天整天计入', () => {
    const report = Traffic.emptyReport('synthetic', 1);
    for (const [at, bytes, source] of [['2026-11-01T10:00:00Z', 100, 'usage'], ['2026-11-02T18:00:00Z', 10, 'memo'], ['2026-11-20T01:00:00Z', 7, 'usage'], ['2026-12-02T20:00:00Z', 3, 'calendar'], ['2026-12-03T01:00:00Z', 50, 'usage']]) {
        Traffic.recordSuccess(report, { bytes, source, at: Date.parse(at) });
    }
    const total = Traffic.cycleTally(report, Plan.cycle(beijing('2026-11-09T02:30:00')));
    assert.equal(total.bytes, 20);
    assert.equal(total.requests, 3);
    assert.deepEqual([total.sources.memo.bytes, total.sources.usage.bytes, total.sources.calendar.bytes], [10, 7, 3]);
    assert.equal(Traffic.cycleTally(null, Plan.cycle(Date.now())).bytes, 0);
});
