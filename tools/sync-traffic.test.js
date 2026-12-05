'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { EventEmitter } = require('node:events');
const T = require('../shared/sync-traffic'), W = require('../shared/webdav-client'), Desktop = require('../shared/desktop-sync-traffic');
const identity = { endpoint: 'https://synthetic.invalid/dav', username: 'SyntheticUser' };
function fixture() { const disk = new Map(); let fail = false; return { disk, fail: value => fail = value, options: { now: () => 1791504000000, read: scope => disk.get(scope) ?? null, write: (scope, raw) => { if (fail) throw Error('synthetic write failure'); disk.set(scope, raw); } } }; }
const client = (traffic, transport, folder) => W.create({ baseUrl: identity.endpoint, username: identity.username, password: 'synthetic-fixture-secret', folder: folder || 'CalendarSync', traffic, transport });
test('scope canonicalization omits password/query/fragment/folder, preserves account and base path identity', async () => {
    assert.equal(T.canonicalEndpoint('HTTPS://DAV.Example:443/dav///?x=1#x'), 'https://dav.example/dav');
    assert.equal(await T.scopeFor('HTTPS://DAV.Example:443/dav///?x=1', ' User '), await T.scopeFor('https://dav.example/dav', 'User'));
    assert.notEqual(await T.scopeFor(identity.endpoint, 'user'), await T.scopeFor(identity.endpoint, 'User'));
    assert.notEqual(await T.scopeFor(identity.endpoint, 'User'), await T.scopeFor(identity.endpoint + '/other', 'User'));
    await assert.rejects(T.scopeFor(identity.endpoint, ''));
});
test('initialization timestamp persists; concurrent updates and restart keep exact confirmed counters', async () => {
    const f = fixture(), store = T.createStore(f.options), first = await store.readReport(identity);
    await Promise.all(Array.from({ length: 100 }, (_, index) => store.record({ ...identity, bytes: index, source: 'calendar' })));
    const reread = await T.createStore(f.options).readReport(identity);
    assert.equal(reread.startedAt, first.startedAt); assert.equal(reread.totals.bytes, 4950); assert.equal(reread.totals.requests, 100);
    assert.equal(reread.totals.sources.calendar.bytes, 4950);
    const raw = [...f.disk.values()][0]; for (const marker of [identity.endpoint, identity.username, 'synthetic-fixture-secret']) assert(!raw.includes(marker));
});
test('daily retention is bounded without truncating lifetime counters', async () => {
    const f = fixture(), store = T.createStore(f.options), start = Date.UTC(2024, 0, 1);
    for (let day = 0; day < 450; day++) await store.record({ ...identity, bytes: 3, at: start + day * 86400000, source: 'usage' });
    const report = await store.readReport(identity); assert.equal(Object.keys(report.days).length, 400); assert.equal(report.totals.bytes, 1350); assert.equal(report.totals.requests, 450);
    assert(JSON.stringify(report).length < T.MAX_REPORT_BYTES);
});
test('truncated/invalid report is never replaced; failed update retains old counters and warning remains after restart', async () => {
    const f = fixture(), scope = await T.scopeFor(identity.endpoint, identity.username), store = T.createStore(f.options);
    f.disk.set(scope, '{truncated'); await assert.rejects(store.record({ ...identity, bytes: 4 })); assert.equal(f.disk.get(scope), '{truncated'); assert.equal((await store.readReport(identity)).totals, null);
    f.disk.delete(scope); await store.record({ ...identity, bytes: 2 }); const before = f.disk.get(scope);
    f.fail(true); await assert.rejects(store.record({ ...identity, bytes: 5 })); assert.equal(f.disk.get(scope), before);
    f.fail(false); await store.record({ ...identity, bytes: 3 }); const after = await T.createStore(f.options).readReport(identity);
    assert.equal(after.totals.bytes, 5); assert(after.trackingError); await store.calibrate({ ...identity, account: { plan: 'free', remainingBytes: 40 } }); assert((await store.readReport(identity)).trackingError);
});
test('server remaining snapshot is independent, malformed 403 never implies quota, manual limit is optional', async () => {
    const f = fixture(), store = T.createStore(f.options), now = 1791504000000;
    assert.equal(T.quotaFromResponse({ status: 403 }, 'Access denied', now), null);
    assert.equal(T.quotaFromResponse({ status: 401 }, 'The upstream traffic rate is exhausted. The free rate is 2 while you want to consume 4', now), null);
    const account = T.quotaFromResponse({ status: 403, headers: { date: 'Fri, 09 Oct 2026 01:00:00 GMT' } }, 'The upstream traffic rate is exhausted. The free rate is 110468 while you want to consume 16912724', now);
    await store.observeQuota({ ...identity, account }); await store.record({ ...identity, bytes: 20 });
    let report = await store.readReport(identity); assert.equal(report.account.remainingBytes, 110468); assert.equal(report.totals.bytes, 20); assert.equal(report.account.plan, 'unknown'); assert.equal(report.account.limitBytes, null);
    await store.observeQuota({ ...identity, account: { ...account, remainingBytes: 999999, capturedAt: account.capturedAt - 1, observedAt: now + 1 } }); assert.equal((await store.readReport(identity)).account.remainingBytes, 110468);
    await store.calibrate({ ...identity, account: { plan: 'free', remainingBytes: 80, limitBytes: null } }); report = await store.readReport(identity); assert.equal(report.account.source, 'manual'); assert.equal(report.account.limitBytes, null);
    await assert.rejects(store.calibrate({ ...identity, account: { remainingBytes: -1 } })); assert.equal((await store.readReport(identity)).account.remainingBytes, 80);
});
test('Native bridge receives root endpoint/account and its marker prevents JS double counting', async () => {
    const f = fixture(), store = T.createStore(f.options); let sent;
    const transport = W.createNativeTransport({ request: async input => { sent = input; return { status: 201, trafficRecorded: true }; } });
    await client(store, transport, 'CalendarSync/usage-v1').put('x.json', '中文');
    assert.equal(sent.trafficEndpoint, identity.endpoint); assert.equal(sent.trafficUsername, identity.username); assert.equal((await store.readReport(identity)).totals.requests, 0);
    const quota = T.quotaFromResponse({ status: 403, trafficQuota: { remainingBytes: 0, requiredBytes: 9, capturedAt: 1, serverTimeKnown: false } }, '', 2); assert.equal(quota.remainingBytes, 0); assert.equal(quota.capturedAt, 1);
});
test('fetch complete success and lost body response are distinguished without network', async () => {
    const f = fixture(), store = T.createStore(f.options), previous = global.fetch;
    try {
        global.fetch = async () => ({ status: 201, headers: { forEach() {} }, text: async () => '' });
        await client(store, W.createFetchTransport()).put('x.json', '中文🙂');
        global.fetch = async () => ({ status: 201, headers: { forEach() {} }, text: async () => { throw Error('synthetic response lost'); } });
        await assert.rejects(client(store, W.createFetchTransport()).put('x.json', 'lost'));
        assert.equal((await store.readReport(identity)).totals.bytes, 10);
    } finally { global.fetch = previous; }
});
test('Capacitor text PUT counts wire UTF8, HEAD/GET/412/failed media remain excluded', async () => {
    const f = fixture(), store = T.createStore(f.options); let state = 201;
    const transport = W.createCapacitorTransport({ request: async input => ({ status: input.method === 'HEAD' ? 404 : state, headers: {}, data: '' }) });
    const c = client(store, transport); await c.putMedia('images/fixture.b64', 'YWJj'); await c.put('x.json', '中文');
    state = 412; await assert.rejects(c.put('x.json', 'again')); state = 500; await assert.rejects(c.putMedia('images/no.b64', 'YWJj'));
    const report = await store.readReport(identity); assert.equal(report.totals.bytes, 10); assert.equal(report.totals.sources.media.bytes, 4); assert.equal(report.totals.requests, 2);
});
test('Node transport requires completed response; payload lengths match actual UTF8 bytes', async () => {
    const f = fixture(), store = T.createStore(f.options); let complete = true, wire = 0;
    const fakeHttp = { request(options, callback) { const req = new EventEmitter(); req.write = buffer => wire += buffer.length; req.end = () => queueMicrotask(() => { const res = new EventEmitter(); res.statusCode = 201; res.headers = {}; res.complete = complete; callback(res); res.emit('data', Buffer.from('')); if (complete) res.emit('end'); else res.emit('close'); }); return req; } };
    const transport = W.createNodeTransport(name => name === 'url' ? require('node:url') : fakeHttp), c = client(store, transport);
    await c.put('x.json', '中文🙂'); complete = false; await assert.rejects(c.put('x.json', 'lost')); assert.equal(wire, 14); assert.equal((await store.readReport(identity)).totals.bytes, 10);
});
test('desktop atomic persistence survives restart and contains only scope filename', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-traffic-synthetic-'));
    try {
        const store = Desktop.create({ dataDir: directory }); await store.record({ ...identity, source: 'memo', bytes: 7 });
        const report = await Desktop.create({ dataDir: directory }).readReport(identity); assert.equal(report.totals.bytes, 7);
        const files = fs.readdirSync(path.join(directory, 'sync-traffic-v1')); assert.equal(files.length, 1); assert(/^[0-9a-f]{64}\.json$/.test(files[0]));
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
test('native and fallback reports combine only disjoint confirmed routes; account uses latest observation', () => {
    const native = T.emptyReport('a'.repeat(64), 100), foreground = T.emptyReport('a'.repeat(64), 200);
    T.recordSuccess(native, { bytes: 8, source: 'widget', at: 100 }); T.recordSuccess(foreground, { bytes: 3, source: 'calendar', at: 200 });
    native.account.observedAt = 100; native.account.remainingBytes = 20; foreground.account.observedAt = 200; foreground.account.remainingBytes = 15;
    const joined = T.combineReports(native, foreground); assert.equal(joined.totals.bytes, 11); assert.equal(joined.totals.requests, 2); assert.equal(joined.account.remainingBytes, 15); assert.equal(native.totals.bytes, 8);
});
test('plan/date/used/limit partial calibration preserves original server remaining provenance', () => {
    const original = T.normalizeAccount({ remainingBytes: 110468, requiredBytes: 247000, capturedAt: 10, observedAt: 11, source: 'server-403', serverTimeKnown: true, nextResetDate: '2026-10-10', resetSource: 'manual-account', resetObservedAt: 12, remainingResetDate: '2026-10-10' });
    const changed = T.calibrateAccount(original, { plan: 'free', planTentative: true, nextResetDate: '2026-11-10', uploadUsedBytes: 123, downloadUsedBytes: 456, uploadLimitBytes: null, downloadLimitBytes: 789 }, 20);
    for (const key of ['remainingBytes', 'requiredBytes', 'capturedAt', 'observedAt', 'source', 'serverTimeKnown', 'remainingResetDate']) assert.equal(changed[key], original[key]);
    assert.equal(changed.planSource, 'user-tentative'); assert.equal(changed.uploadUsedSource, 'manual-account'); assert.equal(changed.uploadUsedObservedAt, 20); assert.equal(changed.uploadUsedResetDate, '2026-11-10'); assert.equal(changed.uploadLimitBytes, null);
    assert.equal(original.nextResetDate, '2026-10-10');
});
test('explicit unknown/zero fields remain distinct and field clear clocks survive reload', async () => {
    const f = fixture(), store = T.createStore(f.options);
    await store.calibrate({ ...identity, account: { plan: 'free', planTentative: true, nextResetDate: '2026-11-01', uploadUsedBytes: 0, downloadUsedBytes: 100 } });
    await store.calibrate({ ...identity, account: { downloadUsedBytes: null } });
    const account = (await T.createStore(f.options).readReport(identity)).account;
    assert.equal(account.uploadUsedBytes, 0); assert.equal(account.downloadUsedBytes, null); assert(account.downloadUsedObservedAt); assert.equal(account.uploadLimitBytes, null); assert.equal(account.downloadLimitBytes, null); assert.equal(account.uploadUsedResetDate, '2026-11-01');
});
test('reaching reset date or changing to a new cycle marks old values stale without rewriting/zeroing', () => {
    const before = T.calibrateAccount(null, { nextResetDate: '2026-10-10', uploadUsedBytes: 123, downloadUsedBytes: 456, remainingBytes: 10 }, 10), raw = JSON.stringify(before);
    assert.equal(T.accountPeriodState(before, '2026-10-09').reached, false); assert.equal(T.accountPeriodState(before, '2026-10-10').uploadUsedStale, true); assert.equal(T.accountPeriodState(before, '2026-10-11').remainingStale, true); assert.equal(JSON.stringify(before), raw);
    const next = T.calibrateAccount(before, { nextResetDate: '2026-11-10' }, 20); assert.equal(next.uploadUsedBytes, 123); assert.equal(next.uploadUsedResetDate, '2026-10-10'); assert.equal(T.accountPeriodState(next, '2026-10-11').uploadUsedStale, true);
    assert.equal(next.remainingBytes, 10); assert.equal(next.capturedAt, 10);
    const cleared = T.calibrateAccount(next, { nextResetDate: null }, 30); assert(T.accountPeriodState(cleared, '2026-10-11').uploadUsedStale); assert(T.accountPeriodState(cleared, '2026-10-11').remainingStale);
});
test('invalid reset date, negative amounts and unknown explicit plan reject without replacing original disk', async () => {
    const f = fixture(), store = T.createStore(f.options); await store.calibrate({ ...identity, account: { nextResetDate: '2026-11-01', uploadUsedBytes: 3 } }); const raw = [...f.disk.values()][0];
    for (const account of [{ nextResetDate: '2026-02-30' }, { nextResetDate: '10/1/2026' }, { downloadUsedBytes: -1 }, { uploadLimitBytes: NaN }, { plan: 'guessed-exact-plan' }]) { await assert.rejects(store.calibrate({ ...identity, account })); assert.equal([...f.disk.values()][0], raw); }
    assert(T.validResetDate('2028-02-29')); assert(!T.validResetDate('2026-02-29'));
});
test('native and foreground account groups combine independently of statistics failure and plan-only timestamp', () => {
    const native = T.emptyReport('a'.repeat(64), 1), foreground = T.emptyReport('a'.repeat(64), 1);
    native.account = T.normalizeAccount({ remainingBytes: 20, capturedAt: 100, observedAt: 100, source: 'server-403', serverTimeKnown: true });
    foreground.account = T.calibrateAccount(null, { nextResetDate: '2026-11-01', uploadUsedBytes: 123, downloadUsedBytes: 456 }, 200);
    native.account = T.calibrateAccount(native.account, { plan: 'free', planTentative: true }, 300); native.totals = null;
    const joined = T.combineReports(native, foreground); assert.equal(joined.totals, null); assert.equal(joined.account.remainingBytes, 20); assert.equal(joined.account.source, 'server-403'); assert.equal(joined.account.uploadUsedBytes, 123); assert.equal(joined.account.downloadUsedBytes, 456); assert.equal(joined.account.nextResetDate, '2026-11-01'); assert.equal(joined.account.planObservedAt, 300);
});
test('official references never become exact limits or inverse-derived used amounts', () => {
    const free = T.calibrateAccount(null, { plan: 'free' }, 5); assert.equal(free.planTentative, true);
    for (const key of ['uploadLimitBytes', 'downloadLimitBytes', 'uploadUsedBytes', 'downloadUsedBytes', 'nextResetDate']) assert.equal(free[key], null);
    const manual = T.calibrateAccount(free, { planTentative: false }, 6); assert.equal(manual.planSource, 'manual-account'); assert.equal(manual.remainingBytes, null);
});
function screenshotFixture() { return { source: 'account-screenshot', observedAt: Date.parse('2026-10-10T00:00:00Z'), observedDate: '2026-10-10', uploadUsed: '1.00GB', uploadLimit: '1.00GB', uploadRemaining: '0.00GB', downloadUsed: '1.12GB', downloadLimit: '3.00GB', downloadRemaining: '1.88GB', resetInDays: 23, estimatedResetDate: '2026-11-02' }; }
test('rounded screenshot remains original strings across persistence/merge, independently of server exact bytes and exact reset', async () => {
    const f = fixture(), store = T.createStore(f.options), account = { remainingBytes: 3277, requiredBytes: 247000, capturedAt: 100, observedAt: 100, source: 'server-403', serverTimeKnown: true };
    await store.observeQuota({ ...identity, account }); await store.calibrate({ ...identity, account: { displaySnapshot: screenshotFixture() } });
    const read = (await T.createStore(f.options).readReport(identity)).account;
    assert.deepEqual(read.displaySnapshot, screenshotFixture()); assert.equal(read.remainingBytes, 3277); assert.equal(read.capturedAt, 100); assert.equal(read.source, 'server-403');
    for (const key of ['uploadUsedBytes', 'downloadUsedBytes', 'uploadLimitBytes', 'downloadLimitBytes', 'nextResetDate']) assert.equal(read[key], null);
    const merged = T.combineAccounts(T.calibrateAccount(read, { plan: 'free' }, Date.now()), { displaySnapshot: { ...screenshotFixture(), observedAt: screenshotFixture().observedAt + 1, uploadUsed: '0.99GB' } }); assert.equal(merged.displaySnapshot.uploadUsed, '0.99GB'); assert.equal(merged.remainingBytes, 3277);
    const cleared = T.calibrateAccount(read, { displaySnapshot: null }, screenshotFixture().observedAt + 2); assert.equal(T.combineAccounts(read, cleared).displaySnapshot, null); assert.equal(cleared.remainingBytes, 3277);
});
test('screenshot rejects personal fields, nonamount text, unbounded values and inconsistent estimate without replacing ledger', async () => {
    const f = fixture(), store = T.createStore(f.options); await store.calibrate({ ...identity, account: { displaySnapshot: screenshotFixture() } }); const before = [...f.disk.values()][0];
    for (const displaySnapshot of [{ ...screenshotFixture(), email: 'synthetic@example.invalid' }, { ...screenshotFixture(), uploadUsed: 'synthetic@example.invalid' }, { ...screenshotFixture(), uploadUsed: '1'.repeat(41) + 'GB' }, { ...screenshotFixture(), resetInDays: 367 }, { ...screenshotFixture(), estimatedResetDate: '2026-11-03' }, { ...screenshotFixture(), source: 'guessed' }]) { await assert.rejects(store.calibrate({ ...identity, account: { displaySnapshot } })); assert.equal([...f.disk.values()][0], before); }
});
