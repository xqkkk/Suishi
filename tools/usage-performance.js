'use strict';
// Synthetic only: never opens Chronicle's data directory or a network connection.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { performance } = require('node:perf_hooks');
const Store = require('../shared/desktop-usage-store');
(async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-benchmark-')), deviceId = 'benchmark';
    const store = Store.create({ dataDir, deviceId, timeZone: 'UTC', flushIntervalMs: 10000000 });
    try {
        await store.init();
        const midnight = Date.parse('2026-10-04T00:00:00Z');
        const segments = Array.from({ length: 5000 }, (_, index) => ({ id: 'seed-' + index, deviceId, start: midnight + index * 2000, end: midnight + index * 2000 + 1500, state: 'active', appName: 'Fixture ' + index % 7, bundleId: 'fixture.' + index % 7, timeZone: 'UTC' }));
        await store.importShard({ version: 1, deviceId, date: '2026-10-04', segments });
        const samples = 14400, latencies = [], started = performance.now(), cpu = process.cpuUsage(), memory = process.memoryUsage().heapUsed;
        for (let i = 0; i < samples; i++) { const before = performance.now(); await store.observe({ at: midnight + 8 * 3600000 + i * 2000, monotonicMs: i * 2000, state: 'active', appName: 'Editor', bundleId: 'fixture.editor' }); latencies.push(performance.now() - before); }
        const finished = performance.now(), cpuUsed = process.cpuUsage(cpu), flushStart = performance.now(); await store.flush(); const flushMs = performance.now() - flushStart;
        latencies.sort((a, b) => a - b); const days = await store.listDays(); await store.close();
        const reopened = Store.create({ dataDir, deviceId, timeZone: 'UTC' }), restartStart = performance.now(); await reopened.init(); const restartMs = performance.now() - restartStart; await reopened.close();
        console.log(JSON.stringify({ syntheticHours: 8, existingSegments: 5000, samples, resultingSegments: days[0].count,
            observationLoopMs: +(finished - started).toFixed(2), observationCpuMs: +((cpuUsed.user + cpuUsed.system) / 1000).toFixed(2),
            medianSampleMs: +latencies[Math.floor(samples * .5)].toFixed(4), p95SampleMs: +latencies[Math.floor(samples * .95)].toFixed(4),
            heapGrowthMiB: +((process.memoryUsage().heapUsed - memory) / 1048576).toFixed(2), flushMs: +flushMs.toFixed(2), indexedRestartMs: +restartMs.toFixed(2),
            caveat: 'Accelerated storage-only samples; excludes native collector, UI, network, timers, and OS scheduling.' }, null, 2));
    } finally { await store.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
