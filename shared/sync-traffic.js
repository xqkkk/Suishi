/* Local confirmed PUT traffic. This ledger is never part of a synced document. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.CalendarSyncTraffic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };
    const SOURCES = ['calendar', 'memo', 'usage', 'media', 'widget', 'other'];
    const MAX_DAYS = 400;
    const MAX_REPORT_BYTES = 256 * 1024;
    const ACCOUNT_AMOUNTS = ['uploadUsed', 'downloadUsed', 'uploadLimit', 'downloadLimit'];
    let adapter = null;
    const clone = value => JSON.parse(JSON.stringify(value));
    const integer = value => Number.isSafeInteger(value) && value >= 0;
    function canonicalEndpoint(endpoint) {
        const url = new URL(String(endpoint || '').trim());
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error(T('无效的统计服务地址'));
        return url.protocol + '//' + url.hostname.toLowerCase() + (url.port ? ':' + url.port : '') + url.pathname.replace(/\/+$/, '');
    }
    async function scopeFor(endpoint, username) {
        const user = String(username || '').trim();
        if (!user || /[\r\n]/.test(user)) throw new Error(T('未配置同步账号'));
        const input = canonicalEndpoint(endpoint) + '\n' + user;
        if (typeof require === 'function' && typeof module === 'object' && module.exports) return require('node:crypto').createHash('sha256').update(input, 'utf8').digest('hex');
        const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
        return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
    }
    function counter() { return { bytes: 0, requests: 0 }; }
    function tally() { return { bytes: 0, requests: 0, sources: Object.fromEntries(SOURCES.map(key => [key, counter()])) }; }
    function emptyReport(scope, now) {
        return { version: 1, scope, startedAt: now, updatedAt: now, totals: tally(), days: {}, account: normalizeAccount(null), trackingError: null };
    }
    function validateReport(value, scope) {
        if (!value || value.version !== 1 || value.scope !== scope || !integer(value.startedAt) || !integer(value.updatedAt) || !value.days || Array.isArray(value.days)) throw new Error(T('统计文件无法读取，原文件已保留'));
        function validTally(row) {
            return row && integer(row.bytes) && integer(row.requests) && row.sources && SOURCES.every(key => row.sources[key] && integer(row.sources[key].bytes) && integer(row.sources[key].requests)) &&
                SOURCES.reduce((sum, key) => sum + row.sources[key].bytes, 0) === row.bytes && SOURCES.reduce((sum, key) => sum + row.sources[key].requests, 0) === row.requests;
        }
        if (!validTally(value.totals) || Object.keys(value.days).length > MAX_DAYS || !Object.entries(value.days).every(([key, row]) => /^\d{4}-\d{2}-\d{2}$/.test(key) && validTally(row))) throw new Error(T('统计文件无法读取，原文件已保留'));
        const report = emptyReport(scope, value.startedAt);
        const cleanTally = row => ({ bytes: row.bytes, requests: row.requests, sources: Object.fromEntries(SOURCES.map(key => [key, { bytes: row.sources[key].bytes, requests: row.sources[key].requests }])) });
        report.updatedAt = value.updatedAt; report.totals = cleanTally(value.totals); report.days = Object.fromEntries(Object.entries(value.days).map(([key, row]) => [key, cleanTally(row)]));
        report.account = normalizeAccount(value.account, false);
        report.trackingError = value.trackingError ? T('部分上传统计保存失败，请刷新统计') : null;
        return report;
    }
    function validResetDate(value) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const parsed = new Date(value + 'T00:00:00Z');
        return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    }
    function normalizeDisplaySnapshot(input) {
        if (input === null) return null;
        const readings = ['uploadUsed', 'uploadLimit', 'uploadRemaining', 'downloadUsed', 'downloadLimit', 'downloadRemaining'];
        const keys = [...readings, 'source', 'observedAt', 'observedDate', 'resetInDays', 'estimatedResetDate'];
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== keys.length || Object.keys(input).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(input, key))) throw new Error(T('截图读数格式无效'));
        if (input.source !== 'account-screenshot' || !integer(input.observedAt) || !validResetDate(input.observedDate) || !integer(input.resetInDays) || input.resetInDays > 366 || !validResetDate(input.estimatedResetDate)) throw new Error(T('截图读数来源或日期无效'));
        for (const key of readings) if (typeof input[key] !== 'string' || input[key].length > 40 || !/^\d{1,12}(?:\.\d{1,12})? *(?:B|KB|MB|GB|TB)$/i.test(input[key])) throw new Error(T('截图读数须为简短数字和容量单位'));
        const estimated = new Date(input.observedDate + 'T00:00:00Z'); estimated.setUTCDate(estimated.getUTCDate() + input.resetInDays);
        if (estimated.toISOString().slice(0, 10) !== input.estimatedResetDate) throw new Error(T('截图预计清零日期与剩余天数不一致'));
        return Object.fromEntries(keys.map(key => [key, input[key]]));
    }
    function normalizeAccount(input) {
        const value = input || {}, result = {
            plan: ['free', 'unlimited'].includes(value.plan) ? value.plan : 'unknown',
            planTentative: value.planTentative !== false, planSource: null, planObservedAt: null,
            nextResetDate: null, resetSource: null, resetObservedAt: null, remainingResetDate: null,
            displaySnapshot: null, displaySnapshotObservedAt: null,
            limitBytes: null, remainingBytes: null, requiredBytes: null,
            capturedAt: null, observedAt: null, source: null, serverTimeKnown: value.serverTimeKnown === true
        };
        for (const prefix of ACCOUNT_AMOUNTS) { result[prefix + 'Bytes'] = null; result[prefix + 'Source'] = null; result[prefix + 'ObservedAt'] = null; }
        result.uploadUsedResetDate = result.downloadUsedResetDate = null;
        for (const key of ['limitBytes', 'remainingBytes', 'requiredBytes', 'capturedAt', 'observedAt', 'planObservedAt', 'resetObservedAt', 'displaySnapshotObservedAt', ...ACCOUNT_AMOUNTS.flatMap(prefix => [prefix + 'Bytes', prefix + 'ObservedAt'])]) {
            if (value[key] != null) { if (!integer(value[key])) throw new Error(T('请输入有效的额度和时间')); result[key] = value[key]; }
        }
        for (const key of ['nextResetDate', 'remainingResetDate', 'uploadUsedResetDate', 'downloadUsedResetDate']) {
            if (value[key] != null) { if (!validResetDate(value[key])) throw new Error(T('请输入有效的账号清零日期')); result[key] = value[key]; }
        }
        result.source = ['manual', 'server-403'].includes(value.source) ? value.source : null;
        for (const key of ['planSource', 'resetSource', ...ACCOUNT_AMOUNTS.map(prefix => prefix + 'Source')]) result[key] = ['manual-account', 'user-tentative'].includes(value[key]) ? value[key] : null;
        if (value.displaySnapshot != null) { result.displaySnapshot = normalizeDisplaySnapshot(value.displaySnapshot); result.displaySnapshotObservedAt = result.displaySnapshot.observedAt; }
        return result;
    }
    function calibrateAccount(existing, patch, now) {
        const result = normalizeAccount(existing), input = patch || {};
        if (Object.hasOwn(input, 'displaySnapshot')) {
            result.displaySnapshot = normalizeDisplaySnapshot(input.displaySnapshot);
            result.displaySnapshotObservedAt = result.displaySnapshot ? result.displaySnapshot.observedAt : now;
        }
        if (Object.hasOwn(input, 'plan') || Object.hasOwn(input, 'planTentative')) {
            if (Object.hasOwn(input, 'plan') && !['unknown', 'free', 'unlimited'].includes(input.plan)) throw new Error(T('请输入有效的套餐'));
            if (Object.hasOwn(input, 'planTentative') && typeof input.planTentative !== 'boolean') throw new Error(T('请输入有效的套餐来源'));
            result.plan = input.plan ?? result.plan; result.planTentative = input.planTentative ?? true;
            result.planSource = result.planTentative ? 'user-tentative' : 'manual-account'; result.planObservedAt = now;
        }
        if (Object.hasOwn(input, 'nextResetDate')) {
            if (input.nextResetDate != null && !validResetDate(input.nextResetDate)) throw new Error(T('请输入有效的账号清零日期'));
            result.nextResetDate = input.nextResetDate; result.resetSource = 'manual-account'; result.resetObservedAt = now;
        }
        for (const prefix of ACCOUNT_AMOUNTS) {
            const key = prefix + 'Bytes'; if (!Object.hasOwn(input, key)) continue;
            if (input[key] != null && !integer(input[key])) throw new Error(T('请输入有效的额度'));
            result[key] = input[key]; result[prefix + 'Source'] = 'manual-account'; result[prefix + 'ObservedAt'] = now;
            if (prefix.endsWith('Used')) result[prefix + 'ResetDate'] = result.nextResetDate;
        }
        // Legacy remaining is an independent historical snapshot. Changing a
        // plan, reset date or used/limit value never refreshes its provenance.
        if (Object.hasOwn(input, 'limitBytes')) { if (input.limitBytes != null && !integer(input.limitBytes)) throw new Error(T('请输入有效的额度')); result.limitBytes = input.limitBytes; }
        if (Object.hasOwn(input, 'remainingBytes')) {
            if (input.remainingBytes != null && !integer(input.remainingBytes)) throw new Error(T('请输入有效的额度'));
            result.remainingBytes = input.remainingBytes; result.requiredBytes = null;
            result.capturedAt = now; result.observedAt = now; result.source = 'manual'; result.serverTimeKnown = false; result.remainingResetDate = result.nextResetDate;
        }
        return result;
    }
    function accountPeriodState(account, today) {
        const current = new Date(), value = normalizeAccount(account), day = today || current.getFullYear() + '-' + String(current.getMonth() + 1).padStart(2, '0') + '-' + String(current.getDate()).padStart(2, '0');
        const reached = Boolean(value.nextResetDate && day >= value.nextResetDate);
        const staleSnapshot = prefix => { const bound = value[prefix + 'ResetDate']; return reached || Boolean(bound && (day >= bound || value.nextResetDate && bound !== value.nextResetDate)); };
        return { reached, uploadUsedStale: staleSnapshot('uploadUsed'), downloadUsedStale: staleSnapshot('downloadUsed'), remainingStale: staleSnapshot('remaining') };
    }
    function recordSuccess(report, event) {
        if (!integer(event.bytes) || !integer(event.at)) throw new Error(T('无效的上传统计'));
        const source = SOURCES.includes(event.source) ? event.source : 'other';
        const day = new Date(event.at).toISOString().slice(0, 10);
        if (!report.days[day]) report.days[day] = tally();
        for (const row of [report.totals, report.days[day]]) {
            if (!integer(row.bytes + event.bytes) || !integer(row.requests + 1) || !integer(row.sources[source].bytes + event.bytes) || !integer(row.sources[source].requests + 1)) throw new Error(T('上传统计超出范围，旧统计已保留'));
            row.bytes += event.bytes; row.requests++;
            row.sources[source].bytes += event.bytes; row.sources[source].requests++;
        }
        report.updatedAt = Math.max(report.updatedAt, event.at);
        for (const key of Object.keys(report.days).sort().slice(0, -MAX_DAYS)) delete report.days[key];
        return report;
    }
    function classify(url, explicit) {
        if (SOURCES.includes(explicit)) return explicit;
        let path; try { path = new URL(url).pathname.toLowerCase(); } catch (_) { return 'other'; }
        if (/\/\.?usage-v1\//.test(path)) return 'usage';
        if (/\/\.?memos-v1\//.test(path)) return 'memo';
        if (/\/(?:images|media|attachments)\//.test(path)) return 'media';
        if (/-widget\.json$/.test(path)) return 'widget';
        return /\.json$/.test(path) ? 'calendar' : 'other';
    }
    function bodyBytes(request) {
        if (request.binaryBase64) {
            const value = String(request.binaryBase64);
            if (value.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || (value.endsWith('==') && value.length < 4)) throw new Error(T('无效的二进制上传'));
            return value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
        }
        const value = request.body == null ? '' : String(request.body);
        return typeof Buffer !== 'undefined' ? Buffer.byteLength(value, 'utf8') : new TextEncoder().encode(value).length;
    }
    function quotaFromResponse(response, safeMessage, now) {
        if (Number(response.status) !== 403) return null;
        const provided = response.trafficQuota;
        const match = /^The upstream traffic rate is exhausted\. The free rate is (\d+) while you want to consume (\d+)\.?$/i.exec(String(safeMessage || ''));
        const remainingBytes = provided ? provided.remainingBytes : match ? Number(match[1]) : null;
        const requiredBytes = provided ? provided.requiredBytes : match ? Number(match[2]) : null;
        if (!integer(remainingBytes) || !integer(requiredBytes) || requiredBytes <= remainingBytes) return null;
        const date = Date.parse(response.headers?.date || response.headers?.Date || '');
        const capturedAt = integer(provided?.capturedAt) ? provided.capturedAt : Number.isFinite(date) && date >= 0 ? date : now;
        return { remainingBytes, requiredBytes, capturedAt, observedAt: now, source: 'server-403', serverTimeKnown: provided ? provided.serverTimeKnown === true : Number.isFinite(date) && date >= 0 };
    }
    function createStore(options) {
        const now = options.now || Date.now, queues = new Map(), failures = new Map();
        async function load(scope, initialize) {
            const raw = await options.read(scope);
            if (raw == null) { const report = emptyReport(scope, now()); if (initialize) await options.write(scope, JSON.stringify(report)); return report; }
            if (typeof raw === 'string' && raw.length > MAX_REPORT_BYTES) throw new Error(T('统计文件过大，原文件已保留'));
            return validateReport(typeof raw === 'string' ? JSON.parse(raw) : raw, scope);
        }
        function serial(scope, action) {
            const task = (queues.get(scope) || Promise.resolve()).catch(() => {}).then(action);
            queues.set(scope, task); task.finally(() => { if (queues.get(scope) === task) queues.delete(scope); }).catch(() => {});
            return task;
        }
        async function update(input, action) {
            const scope = await scopeFor(input.endpoint, input.username);
            return serial(scope, async () => {
                const report = await load(scope); action(report);
                if (failures.has(scope)) report.trackingError = T('部分上传统计保存失败，请刷新统计');
                const raw = JSON.stringify(report);
                if (raw.length > MAX_REPORT_BYTES) throw new Error(T('统计文件过大，原文件已保留'));
                await options.write(scope, raw); return clone(report);
            }).catch(error => { failures.set(scope, true); while (failures.size > 8) failures.delete(failures.keys().next().value); throw new Error(T('上传统计未能保存，原统计已保留')); });
        }
        return {
            async readReport(input) {
                const scope = await scopeFor(input.endpoint, input.username);
                try {
                    const report = await serial(scope, () => load(scope, true));
                    if (failures.has(scope)) report.trackingError = T('部分上传统计保存失败，请刷新统计');
                    return report;
                } catch (_) { return { version: 1, scope, startedAt: null, updatedAt: null, totals: null, days: {}, account: normalizeAccount(null), trackingError: T('统计文件无法读取，原文件已保留；成功上传量暂不可用') }; }
            },
            record(input) { return update(input, report => recordSuccess(report, { bytes: input.bytes, source: input.source, at: input.at ?? now() })); },
            observeQuota(input) {
                return update(input, report => {
                    const value = input.account || {};
                    const serverOlder = value.serverTimeKnown === true && report.account.serverTimeKnown === true && integer(value.capturedAt) && value.capturedAt < (report.account.capturedAt || 0);
                    if (!serverOlder && integer(value.observedAt) && value.observedAt >= (report.account.observedAt || 0)) report.account = normalizeAccount({ ...report.account, ...value, remainingResetDate: report.account.nextResetDate });
                    report.updatedAt = Math.max(report.updatedAt, now());
                });
            },
            calibrate(input) {
                return update(input, report => { report.account = calibrateAccount(report.account, input.account, now()); report.updatedAt = Math.max(report.updatedAt, now()); });
            }
        };
    }
    function setAdapter(value) { adapter = value; }
    function getAdapter() { return adapter; }
    function formatBytes(value) {
        if (!integer(value)) return T('未知');
        if (value < 1024) return value + ' B';
        if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10240 ? 1 : 0) + ' KB';
        if (value < 1024 ** 3) return (value / 1024 ** 2).toFixed(1) + ' MB';
        return (value / 1024 ** 3).toFixed(2) + ' GB';
    }
    function combineReports(native, foreground) {
        if (!native) return foreground;
        if (!foreground?.totals?.requests && !foreground?.account?.observedAt && !foreground?.account?.planObservedAt && !foreground?.account?.resetObservedAt && !foreground?.account?.displaySnapshotObservedAt && !foreground?.account?.displaySnapshot?.observedAt && !ACCOUNT_AMOUNTS.some(prefix => foreground?.account?.[prefix + 'ObservedAt']) && !foreground?.trackingError) return native;
        if (native.scope !== foreground.scope) return { ...native, trackingError: T('统计范围不一致，前台统计暂不可合并') };
        const result = clone(native);
        result.account = combineAccounts(native.account, foreground.account);
        if (!native.totals || !foreground.totals) return { ...result, totals: null, trackingError: T('部分上传统计读取失败，请重试') };
        function add(a, b) {
            a.bytes += b.bytes; a.requests += b.requests;
            for (const source of SOURCES) { if (!a.sources[source]) a.sources[source] = counter(); a.sources[source].bytes += b.sources[source]?.bytes || 0; a.sources[source].requests += b.sources[source]?.requests || 0; }
        }
        add(result.totals, foreground.totals);
        result.startedAt = Math.min(native.startedAt, foreground.startedAt); result.updatedAt = Math.max(native.updatedAt, foreground.updatedAt);
        result.days = result.days || {};
        for (const [day, row] of Object.entries(foreground.days || {})) { if (!result.days[day]) result.days[day] = tally(); add(result.days[day], row); }
        for (const key of Object.keys(result.days).sort().slice(0, -MAX_DAYS)) delete result.days[key];
        result.trackingError = native.trackingError || foreground.trackingError || null;
        return result;
    }
    // 一个清零周期 [start, end) 内的成功上传量。日统计按 UTC 日期分桶，与北京时间 0 点的
    // 清零时刻不完全对齐：跨越清零时刻的那一天整天计入，宁可略多算也不漏算。
    function cycleTally(report, range) {
        const result = tally();
        if (!report || !report.days || !range) return result;
        for (const [key, row] of Object.entries(report.days)) {
            const start = Date.parse(key + 'T00:00:00Z');
            if (!Number.isFinite(start) || start + 86400000 <= range.start || start >= range.end || !row) continue;
            result.bytes += row.bytes || 0; result.requests += row.requests || 0;
            for (const source of SOURCES) { result.sources[source].bytes += row.sources?.[source]?.bytes || 0; result.sources[source].requests += row.sources?.[source]?.requests || 0; }
        }
        return result;
    }
    function combineAccounts(first, second) {
        const result = normalizeAccount(first), next = normalizeAccount(second);
        const groups = [['observedAt', ['remainingBytes', 'requiredBytes', 'capturedAt', 'observedAt', 'source', 'serverTimeKnown', 'remainingResetDate', 'limitBytes']], ['planObservedAt', ['plan', 'planTentative', 'planSource', 'planObservedAt']], ['resetObservedAt', ['nextResetDate', 'resetSource', 'resetObservedAt']], ['displaySnapshotObservedAt', ['displaySnapshot', 'displaySnapshotObservedAt']], ...ACCOUNT_AMOUNTS.map(prefix => [prefix + 'ObservedAt', [prefix + 'Bytes', prefix + 'Source', prefix + 'ObservedAt', ...(prefix.endsWith('Used') ? [prefix + 'ResetDate'] : [])]])];
        for (const [clock, keys] of groups) if ((next[clock] || 0) > (result[clock] || 0)) for (const key of keys) result[key] = next[key];
        return result;
    }
    return { SOURCES, MAX_DAYS, MAX_REPORT_BYTES, ACCOUNT_AMOUNTS, canonicalEndpoint, scopeFor, emptyReport, validateReport, recordSuccess, classify, bodyBytes, quotaFromResponse, createStore, setAdapter, getAdapter, formatBytes, combineReports, combineAccounts, cycleTally, normalizeAccount, calibrateAccount, normalizeDisplaySnapshot, validResetDate, accountPeriodState };
});
