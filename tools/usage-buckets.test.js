'use strict';
// Synthetic records only. Does not read usage storage, credentials or the network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const view = require('../shared/usage-view');
const { summarize, summarizeContinuous, compactSummaryRows, filterSummary } = require('../shared/usage-buckets');
const { summarizeDots } = require('../shared/usage-buckets');
const START = Date.parse('2026-10-04T00:00:00Z'), MINUTE = 60000;
const SPAN = { start: START, end: START + 24 * 60 * MINUTE };
const row = (start, end, state = 'active', appName = '', bundleId = '') => ({ start: START + start, end: START + end, state, appName, bundleId });
const total = values => values.reduce((sum, value) => sum + value, 0);

test('dot day maps 24 hour columns and exact active/mixed/missing/future portions without source edits',()=>{
 const rows=[row(0,60000,'active','Chrome','chrome'),row(60000,90000,'active','Editor','editor'),row(120000,150000,'locked')],before=JSON.stringify(rows);
 const result=summarizeDots(rows,SPAN,{now:START+180000,timeZone:'UTC'}),point=result.points[0];
 assert.equal(result.columns.length,24);assert.equal(result.points.length,288);assert.ok(result.columns.every(column=>column.points.length===12));
 assert.equal(point.byState.active,90000);assert.equal(point.byState.locked,30000);assert.equal(point.byState.unknown,60000);assert.equal(point.futureMs,120000);assert.equal(point.durationMs,300000);assert.equal(point.state,'mixed');
 assert.equal(result.points[1].state,'future');assert.equal(result.points[1].byState.sleep,0);assert.equal(point.apps.length,2);assert.equal(JSON.stringify(rows),before);
});
test('dot day preserves skipped/repeated and half-hour DST hours',()=>{
 for(const [date,zone,hours,columns,points]of [['2026-03-08','America/Los_Angeles',23,23,276],['2026-11-01','America/Los_Angeles',25,25,300],['2026-10-04','Australia/Lord_Howe',23.5,24,282],['2026-04-05','Australia/Lord_Howe',24.5,25,294]]){
  const span=view.bounds(date,zone),result=summarizeDots([],span,{now:span.end,timeZone:zone});assert.equal(span.end-span.start,hours*3600000);assert.equal(result.columns.length,columns);assert.equal(result.points.length,points);assert.equal(total(result.points.map(p=>p.byState.unknown)),hours*3600000);
  if(hours>24)assert.ok(result.columns.some(column=>column.label.endsWith('·2')));if(hours%1)assert.ok(result.columns.some(column=>column.points.length===6));
 }
});

function conserved(result, expected) {
    assert.equal(result.totalMs, expected);
    assert.equal(total(Object.values(result.byState)), expected);
    assert.equal(total(result.buckets.map(bucket => bucket.ms)), expected);
    for (const bucket of result.buckets) {
        assert.equal(total(Object.values(bucket.byState)), bucket.ms);
        assert.equal(total(bucket.groups.map(group => group.ms)), bucket.ms);
        assert.equal(total(bucket.parts.map(part => part.ms)), bucket.ms);
        assert.equal(total(bucket.apps.map(app => app.ms)), bucket.byState.active);
        assert.ok(bucket.end <= result.elapsedEnd);
    }
}

test('five-minute boundaries split exact millisecond intersections without rounding or changing records', () => {
    const boundary = 5 * MINUTE;
    const rows = [row(0, boundary - 0.5, 'active', '编辑器', 'editor'), row(boundary - 0.5, boundary + 1000, 'active', '浏览器', 'browser'), row(boundary + 1000, 2 * boundary, 'idle', '浏览器', 'browser')];
    const snapshot = structuredClone(rows);
    rows.forEach(Object.freeze); Object.freeze(rows); Object.freeze(SPAN);
    const result = summarize(rows, SPAN, { minutes: 5, now: START + 2 * boundary });
    conserved(result, 2 * boundary);
    assert.deepEqual(result.buckets.map(bucket => [bucket.index, bucket.start - START, bucket.end - START]), [[0, 0, boundary], [1, boundary, 2 * boundary]]);
    assert.deepEqual(result.buckets[0].groups.map(group => group.ms), [boundary - 0.5, 0.5]);
    assert.deepEqual(result.buckets[1].groups.map(group => group.ms), [1000, boundary - 1000]);
    assert.equal(result.buckets[0].parts[1].row, rows[1]);
    assert.equal(result.buckets[1].parts[0].row, rows[1]);
    assert.equal(result.buckets[1].parts[0].rowIndex, 1);
    assert.deepEqual(rows, snapshot);
});

test('groups preserve state, app name and bundle identity and top apps only include active time', () => {
    const rows = [
        row(0, 40000, 'active', '同名应用', 'one'),
        row(40000, 110000, 'active', '同名应用', 'two'),
        row(110000, 140000, 'active', '改名应用', 'one'),
        row(140000, 190000, 'active', '三号应用', 'three'),
        row(190000, 200000, 'active', '同名应用', 'one'),
        row(200000, 300000, 'idle', '同名应用', 'two')
    ];
    const result = summarize(rows, SPAN, { now: START + 300000 }), bucket = result.buckets[0];
    conserved(result, 300000);
    assert.equal(bucket.groups.length, 5);
    assert.equal(bucket.apps.length, 4);
    assert.equal(new Set(bucket.apps.map(app => app.identity)).size, 4);
    assert.deepEqual(bucket.topApps.map(app => [app.name, app.bundleId, app.ms]), [['同名应用', 'two', 70000], ['同名应用', 'one', 50000], ['三号应用', 'three', 50000]]);
    assert.equal(bucket.pureState, null);
    assert.equal(bucket.state, 'mixed');
    assert.equal(bucket.byState.idle, 100000);
});

test('primary states count once while secondary flags stay on exact source parts', () => {
    const rows = [
        { ...row(0, 60000, 'locked'), locked: true, displayState: 'off' },
        { ...row(60000, 120000, 'sleep'), locked: true, displayState: 'off' },
        row(120000, 180000, 'display_off'), row(180000, 240000, 'paused'), row(240000, 300000, 'unknown')
    ];
    const result = summarize(rows, SPAN, { now: START + 300000 });
    conserved(result, 300000);
    assert.equal(result.byState.locked, 60000);
    assert.equal(result.byState.display_off, 60000);
    assert.equal(result.byState.sleep, 60000);
    assert.equal(result.byState.active, 0);
    assert.equal(result.buckets[0].parts[1].row.locked, true);
    assert.equal(result.buckets[0].parts[0].row.displayState, 'off');
    assert.deepEqual(result.buckets[0].apps, []);
    assert.equal(compactSummaryRows(result.buckets)[0].pureState, null);
});

test('current partial bucket stops at now or an earlier elapsedEnd and never displays future accomplishments', () => {
    const rows = [row(0, 20 * MINUTE, 'active', '编辑器')];
    for (const minutes of [5, 10]) {
        const result = summarize(rows, SPAN, { minutes, now: START + 7 * MINUTE + 1234 });
        conserved(result, 7 * MINUTE + 1234);
        assert.equal(result.buckets.at(-1).end, START + 7 * MINUTE + 1234);
        assert.equal(result.buckets.at(-1).pureState, 'active');
        assert.equal(result.buckets.length, minutes === 5 ? 2 : 1);
    }
    const limited = summarize(rows, SPAN, { now: START + 10 * MINUTE, elapsedEnd: START + 6 * MINUTE });
    conserved(limited, 6 * MINUTE);
    assert.equal(limited.buckets.at(-1).durationMs, MINUTE);
    assert.equal(summarize(rows, SPAN, { now: START }).buckets.length, 0);
    assert.equal(summarize(rows, SPAN, { now: START - MINUTE }).elapsedEnd, START);
});

test('empty input creates no actual records, while prepared past gaps remain unknown', () => {
    assert.deepEqual(summarize([], SPAN, { now: SPAN.end }).buckets, []);
    const prepared = view.prepare([], '2026-10-04', START + 12 * MINUTE, 'UTC');
    const result = summarize(prepared.rows, prepared.span, { now: START + 12 * MINUTE });
    conserved(result, 12 * MINUTE);
    assert.equal(result.byState.unknown, 12 * MINUTE);
    assert.equal(result.byState.sleep, 0);
    const compact = compactSummaryRows(result.buckets);
    assert.equal(compact.length, 1);
    assert.equal(compact[0].pureState, 'unknown');
    assert.equal(compact[0].end, START + 12 * MINUTE);
    assert.equal(compact[0].buckets.length, 3);
    assert.equal(summarize(view.prepare([], '2026-10-05', START, 'UTC').rows, view.bounds('2026-10-05', 'UTC'), { now: START }).buckets.length, 0);
    const future = summarize([row(0, 300000, 'future')], SPAN, { now: START + 300000 });
    conserved(future, 0);
    assert.deepEqual(future.buckets, []);
});

test('a full unrecorded or locked day compacts to one row while preserving all slider buckets', () => {
    for (const state of ['unknown', 'locked', 'display_off', 'sleep', 'paused']) {
        const source = { ...row(0, SPAN.end - START, state), locked: state === 'locked', displayState: 'off' };
        const result = summarize([source], SPAN, { now: SPAN.end });
        const snapshot = JSON.stringify(result), compact = compactSummaryRows(result.buckets);
        assert.equal(result.buckets.length, 288);
        assert.equal(compact.length, 1);
        assert.equal(compact[0].start, SPAN.start);
        assert.equal(compact[0].end, SPAN.end);
        assert.equal(compact[0].ms, SPAN.end - SPAN.start);
        assert.equal(compact[0].bucketStartIndex, 0);
        assert.equal(compact[0].bucketEndIndex, 287);
        assert.equal(compact[0].buckets[5], result.buckets[5]);
        assert.ok(compact[0].parts.every(part => part.row === source));
        assert.equal(JSON.stringify(result), snapshot);
    }
});

test('compaction joins identical activity but never crosses mixed states or discontinuous ranges', () => {
    const minutes = MINUTE;
    const rows = [row(0, 10 * minutes, 'locked'), row(10 * minutes, 20 * minutes, 'unknown'), row(20 * minutes, 30 * minutes, 'active', '同一应用'), row(30 * minutes, 40 * minutes, 'idle'), row(40 * minutes, 42 * minutes, 'locked'), row(42 * minutes, 45 * minutes, 'display_off')];
    const result = summarize(rows, SPAN, { now: START + 45 * minutes }), compact = compactSummaryRows(result.buckets);
    assert.deepEqual(compact.map(item => [item.start - START, item.end - START, item.state]), [[0, 10 * minutes, 'locked'], [10 * minutes, 20 * minutes, 'unknown'], [20 * minutes, 30 * minutes, 'active'], [30 * minutes, 40 * minutes, 'idle'], [40 * minutes, 45 * minutes, 'mixed']]);
    assert.equal(total(compact.map(item => item.ms)), result.totalMs);
    assert.equal(total(compact.flatMap(item => item.parts).map(part => part.ms)), result.totalMs);
    const gaps = summarize([row(0, 5 * minutes, 'locked'), row(10 * minutes, 15 * minutes, 'locked')], SPAN, { now: START + 15 * minutes });
    assert.equal(compactSummaryRows(gaps.buckets).length, 2);
    const uncovered = summarize([row(minutes, 5 * minutes, 'locked')], SPAN, { now: START + 5 * minutes });
    assert.equal(uncovered.buckets[0].pureState, null, 'an incomplete input bucket must not pretend its missing minute is locked');
});

test('a continuous application becomes one readable row without collapsing slider or original title changes',()=>{
    const rows=[{...row(0,7*MINUTE,'active','Browser','browser'),title:'first title'}, {...row(7*MINUTE,30*MINUTE,'active','Browser','browser'),title:'second title'}];
    const original=JSON.stringify(rows);
    for(const minutes of [5,10]){
        const data=summarize(rows,SPAN,{minutes,now:START+30*MINUTE}),compact=compactSummaryRows(data.buckets);
        assert.equal(data.buckets.length,30/minutes);assert.equal(compact.length,1);assert.equal(compact[0].durationMs,30*MINUTE);
        assert.equal(compact[0].apps[0].ms,30*MINUTE);assert.equal(compact[0].bucketStartIndex,0);assert.equal(compact[0].bucketEndIndex,30/minutes-1);
        assert.deepEqual([...new Set(compact[0].parts.map(p=>p.row.title))],['first title','second title']);
        assert.equal(total(compact[0].parts.map(p=>p.ms)),30*MINUTE);
        const filtered=compactSummaryRows(filterSummary(data,r=>r.title==='second title').buckets);
        assert.equal(filtered[0].matchedMs,23*MINUTE);assert.equal(filtered[0].ms,30*MINUTE);
    }
    assert.equal(JSON.stringify(rows),original);
});

test('same label different apps and unrecorded app identities do not form a continuous-app claim',()=>{
    const rows=[row(0,5*MINUTE,'active','Same','one'),row(5*MINUTE,10*MINUTE,'active','Same','two'),row(10*MINUTE,15*MINUTE),row(15*MINUTE,20*MINUTE)];
    assert.equal(compactSummaryRows(summarize(rows,SPAN,{now:START+20*MINUTE}).buckets).length,4);
});

test('idle, gaps and mixed-app buckets keep separate boundaries between identical active apps',()=>{
    const rows=[row(0,5*MINUTE,'active','Browser','browser'),row(5*MINUTE,10*MINUTE,'idle','Browser','browser'),row(10*MINUTE,15*MINUTE,'active','Browser','browser'),row(15*MINUTE,17*MINUTE,'active','Browser','browser'),row(17*MINUTE,20*MINUTE,'active','Editor','editor'),row(20*MINUTE,25*MINUTE,'active','Browser','browser')];
    const compact=compactSummaryRows(summarize(rows,SPAN,{now:START+25*MINUTE}).buckets);
    assert.equal(compact.length,5);assert.equal(compact[3].apps.length,2);assert.equal(total(compact.map(x=>x.ms)),25*MINUTE);
    const gaps=summarize([row(0,5*MINUTE,'active','Browser','browser'),row(10*MINUTE,15*MINUTE,'active','Browser','browser')],SPAN,{now:START+15*MINUTE});
    assert.equal(compactSummaryRows(gaps.buckets).length,2);
});

test('midnight clipping and 23/25-hour DST days follow real instants without rounding to 24 hours', () => {
    for (const [date, hours] of [['2026-03-08', 23], ['2026-11-01', 25]]) {
        const span = view.bounds(date, 'America/Los_Angeles');
        const source = [{ start: span.start - MINUTE, end: span.end + MINUTE, state: 'active', appName: '跨午夜应用', bundleId: 'dst' }];
        for (const minutes of [5, 10]) {
            const prepared = view.prepare(source, date, span.end + MINUTE, 'America/Los_Angeles');
            const result = summarize(prepared.rows, prepared.span, { minutes, now: span.end });
            conserved(result, hours * 60 * MINUTE);
            assert.equal(result.buckets.length, hours * 60 / minutes);
            assert.equal(result.buckets[0].start, span.start);
            assert.equal(result.buckets.at(-1).end, span.end);
            assert.ok(result.buckets.every(bucket => bucket.durationMs === minutes * MINUTE));
        }
        const rawClipped = summarize(source, span, { now: span.end });
        conserved(rawClipped, hours * 60 * MINUTE);
    }
    const autumn = view.bounds('2026-11-01', 'America/Los_Angeles');
    const result = summarize([{ start: autumn.start, end: autumn.end, state: 'unknown' }], autumn, { now: autumn.end });
    assert.notEqual(result.buckets[12].start, result.buckets[24].start);
    assert.equal(view.clock(result.buckets[12].start, autumn.end, 'America/Los_Angeles'), '01:00:00');
    assert.equal(view.clock(result.buckets[24].start, autumn.end, 'America/Los_Angeles'), '01:00:00');
});

test('invalid bin widths and overlapping prepared rows are rejected instead of double counted', () => {
    assert.throws(() => summarize([], SPAN, { minutes: 1 }), /5 or 10/);
    assert.throws(() => summarize([], { start: START, end: START }), /day span/);
    assert.throws(() => summarize([row(0, 1000), row(500, 1500)], SPAN), /non-overlapping/);
});

test('application and state filters retain all bucket positions and precompute exact matching intersections', () => {
    const rows = [row(0, 2 * MINUTE, 'active', '编辑器', 'editor'), row(2 * MINUTE, 5 * MINUTE, 'active', '浏览器', 'browser'), row(5 * MINUTE, 6 * MINUTE, 'idle', '编辑器', 'editor'), { ...row(6 * MINUTE, 10 * MINUTE, 'locked'), locked: true }, { ...row(10 * MINUTE, 20 * MINUTE, 'locked'), locked: true, displayState: 'off' }];
    const original = summarize(rows, SPAN, { now: START + 20 * MINUTE }), snapshot = JSON.stringify(original);
    let calls = 0;
    const filtered = filterSummary(original, record => { calls++; return record.bundleId === 'editor'; });
    assert.equal(calls, rows.length, 'rows crossing several buckets are matched once');
    assert.equal(filtered.matchedMs, 3 * MINUTE);
    assert.equal(filtered.matchedByState.active, 2 * MINUTE);
    assert.equal(filtered.matchedByState.idle, MINUTE);
    assert.equal(filtered.totalMs, 20 * MINUTE);
    assert.deepEqual(filtered.buckets.map(bucket => [bucket.index, bucket.start, bucket.end, bucket.ms]), original.buckets.map(bucket => [bucket.index, bucket.start, bucket.end, bucket.ms]));
    assert.deepEqual(filtered.buckets.map(bucket => bucket.matchedMs), [2 * MINUTE, MINUTE, 0, 0]);
    assert.equal(filtered.buckets[0].parts, original.buckets[0].parts);
    assert.equal(filtered.buckets[0].matchedParts[0], original.buckets[0].parts[0]);
    const compact = compactSummaryRows(filtered.buckets);
    assert.equal(compact.length, 3);
    assert.equal(compact[2].ms, 10 * MINUTE);
    assert.equal(compact[2].matchedMs, 0);
    assert.deepEqual(compact[2].matchedParts, []);
    assert.equal(total(compact.map(item => item.matchedMs)), filtered.matchedMs);
    assert.equal(JSON.stringify(original), snapshot);
    const flags = filterSummary(original, record => record.locked || record.displayState === 'off');
    assert.equal(flags.matchedMs, 14 * MINUTE);
    assert.equal(flags.matchedByState.locked, 14 * MINUTE);
    assert.equal(flags.matchedByState.display_off, 0);
    assert.equal(compactSummaryRows(flags.buckets).at(-1).matchedMs, 10 * MINUTE);
    const empty = filterSummary(original, () => false);
    assert.equal(empty.buckets.length, 4);
    assert.equal(empty.matchedMs, 0);
    assert.ok(empty.buckets.every(bucket => bucket.matchedParts.length === 0));
});

test('10,000 synthetic rows are processed with bounded intersections and without repeated day scans', t => {
    let endpointReads = 0;
    const count = 10000, step = (SPAN.end - START) / count;
    const rows = Array.from({ length: count }, (_, index) => Object.freeze({
        get start() { endpointReads++; return START + index * step; },
        get end() { endpointReads++; return START + (index + 1) * step; },
        state: index % 10 === 0 ? 'idle' : 'active', appName: '合成应用 ' + index % 7, bundleId: 'fixture.' + index % 7, title: '原始窗口 ' + index
    }));
    Object.freeze(rows);
    const started = performance.now(), result = summarize(rows, SPAN, { now: SPAN.end }), compact = compactSummaryRows(result.buckets);
    let predicates = 0;
    const filtered = filterSummary(result, record => { predicates++; return record.bundleId === 'fixture.1'; });
    const elapsedMs = performance.now() - started;
    assert.equal(endpointReads, 2 * count, 'each source interval is read once');
    conserved(result, SPAN.end - START);
    assert.equal(result.buckets.length, 288);
    assert.equal(compact.length, 288);
    assert.equal(predicates, count);
    assert.equal(filtered.buckets.length, 288);
    assert.ok(total(result.buckets.map(bucket => bucket.parts.length)) <= count + result.buckets.length);
    assert.ok(elapsedMs < 2000, 'synthetic summary should finish comfortably below a two-second regression ceiling');
    t.diagnostic(`10,000 synthetic records and ${result.buckets.length} buckets: ${elapsedMs.toFixed(1)} ms`);
});

test('continuous summaries preserve unrounded source edges and every original title',()=>{
 const begin=8*60*MINUTE+2*MINUTE+13000,split=8*60*MINUTE+13*MINUTE+19000,end=8*60*MINUTE+23*MINUTE+41000;
 const rows=[{...row(begin,split,'active','Google Chrome','com.google.Chrome'),title:'原始标题一'},{...row(split,end,'active','Chrome','com.google.Chrome'),title:'原始标题二'}],snapshot=JSON.stringify(rows);
 const result=summarizeContinuous(rows,SPAN,{now:START+end});assert.equal(result.buckets.length,1);assert.equal(result.buckets[0].start,START+begin);assert.equal(result.buckets[0].end,START+end);assert.equal(result.buckets[0].ms,21*MINUTE+28000);assert.deepEqual(result.buckets[0].parts.map(p=>p.row.title),['原始标题一','原始标题二']);conserved(result,end-begin);assert.equal(JSON.stringify(rows),snapshot);
 const filtered=filterSummary(result,r=>r.title==='原始标题二');assert.equal(filtered.buckets[0].matchedMs,end-split);assert.equal(total(filtered.buckets[0].matchedGroups.map(g=>g.ms)),end-split);assert.equal(filtered.buckets[0].start,START+begin);
});

test('continuous summaries never bridge idle, missing time, other apps or flag transitions',()=>{
 const rows=[row(0,1000,'active','同名','one'),row(1000,2000,'active','同名','two'),row(2000,2500,'idle','同名','two'),row(2500,3000,'active','同名','two'),row(3500,4000,'active','同名','two'),{...row(4000,4500,'active','同名','two'),locked:true},row(4500,5000),row(5000,5500)];
 const result=summarizeContinuous(rows,SPAN,{now:START+5500});assert.equal(result.buckets.length,8);assert.deepEqual(result.buckets.map(b=>[b.start-START,b.end-START]),rows.map(r=>[r.start-START,r.end-START]));assert.equal(result.buckets[4].start-START,3500,'the uncovered 500ms gap is not consumed');conserved(result,5000);
 assert.throws(()=>summarizeContinuous([row(0,1000),row(500,1500)],SPAN),/non-overlapping/);
});

test('continuous DST and partial days clip exact elapsed coverage without inventing future records',()=>{
 for(const [date,hours] of [['2026-03-08',23],['2026-11-01',25]]){const span=view.bounds(date,'America/Los_Angeles'),rows=[{start:span.start-1000,end:span.end+1000,state:'active',appName:'跨天',bundleId:'dst'}],natural=summarizeContinuous(rows,span,{now:span.end});assert.equal(natural.buckets.length,1);assert.equal(natural.buckets[0].start,span.start);assert.equal(natural.buckets[0].end,span.end);conserved(natural,hours*3600000);}
 const partial=summarizeContinuous([row(0,60000,'active','Partial','partial')],SPAN,{now:START+31234});assert.equal(partial.buckets[0].end,START+31234);assert.equal(partial.totalMs,31234);assert.equal(partial.buckets.some(b=>b.state==='future'),false);assert.equal(summarizeContinuous([],SPAN,{now:START-1000}).buckets.length,0);
});

test('100000 title changes form one natural segment with bounded aggregate labels and preserved parts',()=>{
 const rows=Array.from({length:100000},(_,i)=>({...row(i*500,(i+1)*500,'active','App','same.bundle'),title:'窗口'+i})),snapshot=JSON.stringify(rows),before=performance.now(),summary=summarizeContinuous(rows,SPAN,{now:START+50000000}),filtered=filterSummary(summary,r=>r.title.endsWith('7'));
 assert.equal(summary.buckets.length,1);assert.equal(summary.buckets[0].parts.length,100000);assert.equal(summary.buckets[0].groups.length,1);assert.equal(filtered.buckets[0].matchedGroups.length,1);assert.equal(filtered.buckets[0].matchedMs,5000000);assert.equal(JSON.stringify(rows),snapshot);assert.ok(performance.now()-before<3000);
});

// ---------- 时间轴分段 ----------
const { timeline } = require('../shared/usage-buckets');
const day = specs => { const rows = []; let at = 0; for (const [minutes, state, app, title] of specs) { rows.push({ start: START + at * MINUTE, end: START + (at + minutes) * MINUTE, state, appName: app || '', bundleId: app || '', title: title || '' }); at += minutes; } return rows; };
const clock = time => new Date(time).toISOString().slice(11, 16);

test('timeline groups a day into readable activity blocks and keeps long gaps separate', () => {
    const rows = day([[480, 'sleep'], [2, 'active', 'Editor', 'a'], [30, 'active', 'Chrome', '资料'], [2, 'active', 'WeChat', '聊天'], [20, 'active', 'Chrome', '视频'], [3, 'idle', 'Chrome'], [40, 'active', 'Editor', '代码'], [25, 'locked'], [30, 'idle', 'Chrome', '长视频'], [15, 'active', 'Editor', 'z']]);
    const before = JSON.stringify(rows);
    const result = timeline(rows, SPAN, { now: START + 700 * MINUTE });
    assert.deepEqual(result.entries.map(entry => [entry.type, entry.kind || entry.primary.name, clock(entry.start), clock(entry.end)]), [
        ['gap', 'sleep', '00:00', '08:00'], ['activity', 'Chrome', '08:00', '08:57'], ['activity', 'Editor', '08:57', '09:37'],
        ['gap', 'away', '09:37', '10:02'], ['gap', 'idle', '10:02', '10:32'], ['activity', 'Editor', '10:32', '10:47']]);
    const first = result.entries[1];
    assert.deepEqual([first.apps[0].name, first.apps[0].ms / MINUTE], ['Chrome', 50]);
    assert.deepEqual(new Set(first.apps.slice(1).map(app => app.name + ':' + app.ms / MINUTE)), new Set(['Editor:2', 'WeChat:2']), '短暂切换并入所在段');
    assert.equal(first.idleMs, 3 * MINUTE, '三分钟空闲并入使用段');
    assert.deepEqual(first.titles.slice(0, 2).map(title => title.text), ['资料', '视频']);
    assert.equal(result.entries[4].apps[0].title, '长视频', '较长空闲记下前台窗口');
    assert.equal(result.totals.active, (2 + 30 + 2 + 20 + 40 + 15) * MINUTE);
    assert.equal(result.totals.sleep, 480 * MINUTE);
    assert.equal(JSON.stringify(rows), before, '原始记录不被修改');
});

test('timeline merges rapid switching into one block, marks the ongoing block and never extends into the future', () => {
    const specs = [];for (let i = 0; i < 10; i++) specs.push([3, 'active', 'Chrome', 'x'], [3, 'active', 'Editor', 'y']);
    const rows = day(specs), now = START + 61 * MINUTE;
    const result = timeline(rows, SPAN, { now });
    assert.equal(result.entries.length, 1);
    assert.deepEqual(result.entries[0].apps.map(app => app.ms / MINUTE), [30, 30]);
    assert.equal(result.entries[0].ongoing, true);
    assert.equal(timeline(rows, SPAN, { now: START + 2 * 60 * MINUTE }).entries[0].ongoing, undefined, '停了一个小时以上不再算进行中');
    const clipped = timeline(rows, SPAN, { now: START + 30 * MINUTE });
    assert.equal(clipped.entries.at(-1).end, START + 30 * MINUTE, '未来的记录不计入');
});

test('timeline keeps blocks of at least five minutes apart, absorbs a short leading switch and drops sub-minute edge gaps', () => {
    const rows = day([[2, 'active', 'Editor'], [12, 'active', 'Chrome'], [6, 'active', 'Editor'], [1.5, 'locked'], [8, 'active', 'Editor'], [0.5, 'unknown']]);
    const result = timeline(rows, SPAN, { now: START + 600 * MINUTE });
    assert.deepEqual(result.entries.map(entry => [entry.type, entry.primary?.name || entry.kind, (entry.end - entry.start) / MINUTE]), [['activity', 'Chrome', 14], ['activity', 'Editor', 15.5]]);
    assert.equal(result.entries[1].awayMs, 1.5 * MINUTE, '一分半的锁屏并入同一段');
    assert.throws(() => timeline([{ start: START + 10, end: START }], SPAN), RangeError);
    assert.throws(() => timeline(day([[5, 'active', 'A']]).concat(day([[5, 'active', 'B']])), SPAN), RangeError);
});
