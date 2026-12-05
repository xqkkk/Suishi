/* Read-only summaries of prepared usage rows. Shared by desktop and phone. */
(function (root) {
    'use strict';
    const T = (text, params, context) => (globalThis.ChronicleI18n || require('./i18n.js')).t(text, params, context);
    const STATES = Object.freeze(['active', 'idle', 'locked', 'display_off', 'sleep', 'paused', 'unknown']);
    const COMPACT_STATES = new Set(['locked', 'display_off', 'sleep', 'paused', 'unknown']);
    const stateTotals = () => Object.fromEntries(STATES.map(state => [state, 0]));

    function accumulator(start, end) {
        return { start, end, durationMs: end - start, ms: 0, byState: stateTotals(), parts: [], groups: [], apps: [], topApps: [], pureState: null, _groups: new Map(), _apps: new Map() };
    }

    function addGroup(target, group) {
        let entry = target._groups.get(group.key);
        if (!entry) {
            entry = { key: group.key, state: group.state, appName: group.appName, bundleId: group.bundleId, ms: 0 };
            target._groups.set(entry.key, entry);
        }
        entry.ms += group.ms;
        target.byState[group.state] += group.ms;
        target.ms += group.ms;
        // A screen-off/lock flag on a row is secondary metadata, never a second duration.
        if (group.state === 'active') {
            const identity = JSON.stringify([group.bundleId, group.appName]);
            let app = target._apps.get(identity);
            if (!app) {
                app = { key: group.bundleId || group.appName || '未识别应用', identity, name: group.appName || T('未识别应用'), appName: group.appName, bundleId: group.bundleId, ms: 0 };
                target._apps.set(identity, app);
            }
            app.ms += group.ms;
        }
    }

    function finish(target) {
        target.durationMs = target.end - target.start;
        target.groups = Array.from(target._groups.values());
        target.apps = Array.from(target._apps.values());
        // Keep all apps in encounter order; select the top three in linear time.
        // Sorting every title/app group would otherwise make dense days O(N log N).
        for (const app of target.apps) {
            let index = 0;
            while (index < target.topApps.length && target.topApps[index].ms >= app.ms) index++;
            if (index < 3) {
                target.topApps.splice(index, 0, app);
                if (target.topApps.length > 3) target.topApps.pop();
            }
        }
        const states = STATES.filter(state => target.byState[state] > 0);
        target.pureState = target.ms === target.durationMs && states.length === 1 ? states[0] : null;
        target.state = target.pureState || 'mixed';
        delete target._groups;
        delete target._apps;
        return target;
    }

    /**
     * rows must be chronological, non-overlapping output from UsageView.prepare.
     * span is that device's midnight-to-midnight range, including 23/25-hour days.
     * Buckets advance in real milliseconds from span.start; formatting remains in
     * the viewer's timezone. No source row, title, flag or timestamp is changed.
     * Only buckets containing actual prepared rows are emitted. Missing coverage
     * is not guessed here: prepare owns unknown gaps, and future rows are ignored.
     * Work is O(rows + bucket intersections), with no full-day scan on selection.
     */
    function summarize(rows, span, options = {}) {
        const start = Number(span?.start), end = Number(span?.end), minutes = Number(options.minutes ?? 5);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new RangeError('Usage summary requires a valid day span');
        if (minutes !== 5 && minutes !== 10) throw new RangeError('Usage summary minutes must be 5 or 10');
        const now = Number(options.now ?? Date.now()), requestedEnd = Number(options.elapsedEnd ?? end);
        if (!Number.isFinite(now) || !Number.isFinite(requestedEnd)) throw new RangeError('Usage summary requires a finite elapsed end');
        const elapsedEnd = Math.max(start, Math.min(end, now, requestedEnd)), bucketMs = minutes * 60000;
        const buckets = [], byState = stateTotals();
        let totalMs = 0, previousEnd = -Infinity, currentBucket = null;
        for (let index = 0; index < (rows?.length || 0); index++) {
            const row = rows[index], rowStart = Number(row.start), rowEnd = Number(row.end);
            if (!Number.isFinite(rowStart) || !Number.isFinite(rowEnd) || rowEnd <= rowStart) throw new RangeError('Usage rows require positive finite intervals');
            if (rowStart < previousEnd) throw new RangeError('Usage rows must be chronological and non-overlapping');
            previousEnd = rowEnd;
            // Future is intentionally never normalized to unknown, active or sleep.
            if (row.state === 'future') continue;
            let partStart = Math.max(start, rowStart);
            const partEnd = Math.min(elapsedEnd, rowEnd);
            if (partStart >= partEnd) continue;
            const state = STATES.includes(row.state) ? row.state : 'unknown';
            const appName = String(row.appName || ''), bundleId = String(row.bundleId || '');
            const groupKey = JSON.stringify([state, appName, bundleId]);
            while (partStart < partEnd) {
                const bucketIndex = Math.floor((partStart - start) / bucketMs);
                if (currentBucket?.index !== bucketIndex) {
                    const bucketStart = start + bucketIndex * bucketMs;
                    currentBucket = accumulator(bucketStart, Math.min(bucketStart + bucketMs, elapsedEnd));
                    currentBucket.index = bucketIndex;
                    buckets.push(currentBucket);
                }
                const finishAt = Math.min(partEnd, currentBucket.end), ms = finishAt - partStart;
                currentBucket.parts.push({ row, index, rowIndex: index, start: partStart, end: finishAt, ms });
                addGroup(currentBucket, { key: groupKey, state, appName, bundleId, ms });
                byState[state] += ms;
                totalMs += ms;
                partStart = finishAt;
            }
        }
        for (const bucket of buckets) finish(bucket);
        return { minutes, bucketMs, span: { start, end }, elapsedEnd, buckets, byState, totalMs };
    }

    /** Preserve actual transitions instead of rounding them into clock bins. */
    function summarizeContinuous(rows, span, options = {}) {
        const start = Number(span?.start), end = Number(span?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new RangeError('Usage summary requires a valid day span');
        const now = Number(options.now ?? Date.now()), requestedEnd = Number(options.elapsedEnd ?? end);
        if (!Number.isFinite(now) || !Number.isFinite(requestedEnd)) throw new RangeError('Usage summary requires a finite elapsed end');
        const elapsedEnd = Math.max(start, Math.min(end, now, requestedEnd)), buckets = [], byState = stateTotals();
        let previousEnd = -Infinity, current = null, identity = null, totalMs = 0;
        for (let index = 0; index < (rows?.length || 0); index++) {
            const row = rows[index], rowStart = Number(row.start), rowEnd = Number(row.end);
            if (!Number.isFinite(rowStart) || !Number.isFinite(rowEnd) || rowEnd <= rowStart) throw new RangeError('Usage rows require positive finite intervals');
            if (rowStart < previousEnd) throw new RangeError('Usage rows must be chronological and non-overlapping');
            previousEnd = rowEnd;if (row.state === 'future') continue;
            const clippedStart = Math.max(start, rowStart), clippedEnd = Math.min(elapsedEnd, rowEnd);if (clippedEnd <= clippedStart) continue;
            const state = STATES.includes(row.state) ? row.state : 'unknown', appName = String(row.appName || ''), bundleId = String(row.bundleId || '');
            const nextIdentity = state === 'active' && !appName && !bundleId ? null : JSON.stringify([state,bundleId?['bundle',bundleId]:['name',appName],row.locked ?? null,row.displayState ?? null,row.systemState ?? null,row.deviceId ?? null,row.platform ?? null,row.timeZone ?? null]);
            if (!current || !nextIdentity || identity !== nextIdentity || current.end !== clippedStart) {
                current = accumulator(clippedStart,clippedEnd);current.index = buckets.length;current.bucketStartIndex=current.index;current.bucketEndIndex=current.index;buckets.push(current);identity=nextIdentity;
            }
            current.end = clippedEnd;const ms = clippedEnd-clippedStart;
            current.parts.push({row,index,rowIndex:index,start:clippedStart,end:clippedEnd,ms});
            addGroup(current,{key:JSON.stringify([state,appName,bundleId]),state,appName,bundleId,ms});byState[state]+=ms;totalMs+=ms;
        }
        for (const bucket of buckets) finish(bucket);
        return {mode:'continuous',minutes:null,bucketMs:null,span:{start,end},elapsedEnd,buckets,byState,totalMs};
    }

    function compactIdentity(bucket) {
        if (COMPACT_STATES.has(bucket.pureState)) return bucket.pureState;
        if (bucket.pureState === 'active' && bucket.apps.length === 1) {
            const app = bucket.apps[0];
            // A name or bundle must actually have been recorded; unknown apps
            // cannot be assumed to be the same application across buckets.
            return app.bundleId || app.appName ? 'active:' + app.identity : null;
        }
        if (bucket.pureState === 'idle') {
            const identities = new Set(bucket.groups.map(group => JSON.stringify([group.bundleId, group.appName])));
            if (identities.size === 1) return 'idle:' + identities.values().next().value;
        }
        return null;
    }

    /** Merge adjacent, fully covered non-active or same-application buckets.
     * Every result retains bucket references and exact clipped parts for drilldown;
     * the unmerged buckets remain available for 5/10-minute slider navigation.
     */
    function compactSummaryRows(buckets) {
        const rows = [];
        let current = null, compactState = null;
        for (const bucket of buckets || []) {
            const state = compactIdentity(bucket);
            if (!current || !state || state !== compactState || current.end !== bucket.start || current.bucketEndIndex + 1 !== bucket.index) {
                current = accumulator(bucket.start, bucket.end);
                current.index = bucket.index;
                current.bucketStartIndex = bucket.index;
                current.bucketEndIndex = bucket.index;
                current.buckets = [];
                if (bucket.matchedParts) {
                    current.matchedMs = 0;
                    current.matchedParts = [];
                    current.matchedByState = stateTotals();
                    current._matchedGroups = new Map();
                }
                rows.push(current);
                compactState = state;
            }
            current.end = bucket.end;
            current.bucketEndIndex = bucket.index;
            current.buckets.push(bucket);
            for (const part of bucket.parts) current.parts.push(part);
            for (const group of bucket.groups) addGroup(current, group);
            if (bucket.matchedParts) {
                current.matchedMs += bucket.matchedMs;
                for (const part of bucket.matchedParts) current.matchedParts.push(part);
                for (const state of STATES) current.matchedByState[state] += bucket.matchedByState[state];
                for (const group of bucket.matchedGroups || []) {
                    let accumulated = current._matchedGroups.get(group.key);
                    if (!accumulated) { accumulated = { ...group, ms: 0 }; current._matchedGroups.set(group.key, accumulated); }
                    accumulated.ms += group.ms;
                }
            }
        }
        return rows.map(row => {
            if (row._matchedGroups) { row.matchedGroups = Array.from(row._matchedGroups.values()); delete row._matchedGroups; }
            return finish(row);
        });
    }

    /** Precompute a filter when it changes, retaining the entire day's geometry.
     * Callers can inspect matchedParts at a slider position without scanning rows.
     * A row crossing many buckets invokes the predicate once, not once per bucket.
     */
    function filterSummary(summary, predicate) {
        if (typeof predicate !== 'function') throw new TypeError('Usage filter requires a predicate');
        const matches = new Map(), matchedByState = stateTotals();
        let matchedMs = 0;
        const buckets = summary.buckets.map(bucket => {
            const filtered = { ...bucket, matchedParts: [], matchedMs: 0, matchedByState: stateTotals(), matchedGroups: [] }, groups = new Map();
            for (const part of bucket.parts) {
                if (!matches.has(part.rowIndex)) matches.set(part.rowIndex, Boolean(predicate(part.row, part.rowIndex)));
                if (!matches.get(part.rowIndex)) continue;
                const state = STATES.includes(part.row.state) ? part.row.state : 'unknown';
                filtered.matchedParts.push(part);
                const key=JSON.stringify([state,String(part.row.appName||''),String(part.row.bundleId||'')]);let group=groups.get(key);if(!group){group={key,state,appName:String(part.row.appName||''),bundleId:String(part.row.bundleId||''),ms:0};groups.set(key,group);}group.ms+=part.ms;
                filtered.matchedMs += part.ms;
                filtered.matchedByState[state] += part.ms;
                matchedByState[state] += part.ms;
                matchedMs += part.ms;
            }
            filtered.matchedGroups=Array.from(groups.values());return filtered;
        });
        return { ...summary, buckets, matchedMs, matchedByState };
    }

    // One point represents five real minutes. Calendar-hour columns are derived
    // from the recording timezone; repeated/short hours are never squeezed into 24h.
    function summarizeDots(rows, span, options = {}) {
        const summary = summarize(rows, span, { ...options, minutes: 5 });
        const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: options.timeZone || 'UTC', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
        const existing = new Map(summary.buckets.map(bucket => [bucket.index, bucket])), points = [], columns = [], occurrences = new Map();
        for (let start = span.start, index = 0; start < span.end; start += 300000, index++) {
            const end = Math.min(start + 300000, span.end), base = existing.get(index), elapsedMs = Math.max(0, Math.min(end, summary.elapsedEnd) - start);
            const point = { ...(base || {groups:[],apps:[],topApps:[],parts:[],byState:stateTotals(),ms:0}), index, start, end, durationMs:end-start, elapsedMs, futureMs:end-start-elapsedMs };
            point.groups = (base?.groups || []).slice(); point.byState = { ...(base?.byState || stateTotals()) };
            const missing = Math.max(0, elapsedMs - (base?.ms || 0));
            if (missing) { point.byState.unknown += missing; point.groups.push({key:'dot-gap',state:'unknown',appName:'',bundleId:'',ms:missing}); }
            point.ms = elapsedMs; point.state = !elapsedMs ? 'future' : point.futureMs ? 'mixed' : STATES.find(state => point.byState[state] === elapsedMs) || 'mixed';
            const parts = Object.fromEntries(formatter.formatToParts(new Date(start)).map(part => [part.type, part.value]));
            const wall = Date.UTC(+parts.year,+parts.month-1,+parts.day,+parts.hour,+parts.minute), offset = Math.round((wall-start)/60000), key = parts.hour+'|'+offset;
            let column = columns.at(-1);
            if (!column || column.zoneKey !== key) { const occurrence = (occurrences.get(parts.hour)||0)+1;occurrences.set(parts.hour,occurrence);column={key:columns.length+':'+key,zoneKey:key,hour:parts.hour,offset,occurrence,start,end,points:[]};columns.push(column); }
            // Minute position keeps a partial DST hour truthful (e.g. :30–:55).
            point.column = columns.length-1; point.row = Math.floor(+parts.minute/5); column.points.push(point); column.end=end; points.push(point);
        }
        for (const column of columns) column.label = column.hour+(occurrences.get(column.hour)>1?'·'+column.occurrence:'');
        return { ...summary, buckets:points, points, columns };
    }

    // ---------- 时间轴：一天里什么时候在做什么 ----------
    const TIMELINE_GAP = Object.freeze({ idle: 'idle', locked: 'away', display_off: 'away', sleep: 'sleep', paused: 'paused', unknown: 'unknown' });
    const timelineKey = row => String(row.bundleId || row.appName || '未识别应用');
    function timelineBlock(start) { return { start, end: start, activeMs: 0, idleMs: 0, awayMs: 0, parts: [], apps: new Map() }; }
    function timelineAdd(block, part) {
        block.end = Math.max(block.end, part.end); block.parts.push(part);
        if (part.state === 'active') {
            const key = timelineKey(part.row);
            let app = block.apps.get(key);
            if (!app) { app = { key, name: String(part.row.appName || '') || T('未识别应用'), appName: String(part.row.appName || ''), bundleId: String(part.row.bundleId || ''), ms: 0, titles: new Map() }; block.apps.set(key, app); }
            app.ms += part.ms; block.activeMs += part.ms;
            const title = String(part.row.title || '').trim();
            if (title) app.titles.set(title, (app.titles.get(title) || 0) + part.ms);
        } else if (part.state === 'idle') block.idleMs += part.ms;
        else block.awayMs += part.ms;
    }
    function timelineDominant(block) { let best = null; for (const app of block.apps.values()) if (!best || app.ms > best.ms) best = app; return best?.key || ''; }
    function timelineMerge(target, source) { const parts = source.parts; target.start = Math.min(target.start, source.start); for (const part of parts) timelineAdd(target, part); target.parts.sort((a, b) => a.start - b.start); return target; }
    function timelineActivity(block) {
        const apps = Array.from(block.apps.values()).sort((a, b) => b.ms - a.ms).map(app => ({ key: app.key, name: app.name, appName: app.appName, bundleId: app.bundleId, ms: app.ms, titles: Array.from(app.titles, ([text, ms]) => ({ text, ms })).sort((a, b) => b.ms - a.ms) }));
        const titles = apps.flatMap(app => app.titles.map(title => ({ ...title, key: app.key }))).sort((a, b) => b.ms - a.ms);
        return { type: 'activity', start: block.start, end: block.end, ms: block.end - block.start, activeMs: block.activeMs, idleMs: block.idleMs, awayMs: block.awayMs, apps, primary: apps[0] || null, titles, parts: block.parts };
    }
    function timelineGap(stretch) {
        const entry = { type: 'gap', kind: stretch.kind, start: stretch.start, end: stretch.end, ms: stretch.end - stretch.start, parts: stretch.parts, apps: [], locked: false, displayOff: false };
        const apps = new Map();
        for (const part of stretch.parts) {
            if (part.row.locked === true || part.state === 'locked') entry.locked = true;
            if (part.row.displayState === 'off' || part.state === 'display_off') entry.displayOff = true;
            if (part.state !== 'idle' || !(part.row.appName || part.row.bundleId)) continue;
            const key = timelineKey(part.row), app = apps.get(key) || { key, name: String(part.row.appName || '') || T('未识别应用'), ms: 0, title: '' };
            app.ms += part.ms; if (!app.title && part.row.title) app.title = String(part.row.title).trim(); apps.set(key, app);
        }
        entry.apps = Array.from(apps.values()).sort((a, b) => b.ms - a.ms);
        return entry;
    }
    /**
     * 把逐条切换的原始记录整理成时间轴：连续使用归成“段”，几分钟内的短暂切换并入所在段，
     * 较长的空闲、离开、睡眠、暂停和未记录单独成行。只读：不改动任何原始记录。
     * rows 为 UsageView.prepare 的输出（按时间排列、互不重叠）；span 为记录设备当天的起止。
     */
    function timeline(rows, span, options = {}) {
        const start = Number(span?.start), end = Number(span?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new RangeError('Usage timeline requires a valid day span');
        const now = Number(options.now ?? Date.now()), requestedEnd = Number(options.elapsedEnd ?? end);
        if (!Number.isFinite(now) || !Number.isFinite(requestedEnd)) throw new RangeError('Usage timeline requires a finite elapsed end');
        const elapsedEnd = Math.max(start, Math.min(end, now, requestedEnd));
        const minBlock = Math.max(0, Number(options.minBlockMs ?? 300000)), idleAbsorb = Math.max(0, Number(options.idleAbsorbMs ?? 300000)), awayAbsorb = Math.max(0, Number(options.awayAbsorbMs ?? 120000));
        const totals = { active: 0, idle: 0, away: 0, sleep: 0, paused: 0, unknown: 0 }, runs = [];
        let previousEnd = -Infinity;
        for (let index = 0; index < (rows?.length || 0); index++) {
            const row = rows[index], rowStart = Number(row.start), rowEnd = Number(row.end);
            if (!Number.isFinite(rowStart) || !Number.isFinite(rowEnd) || rowEnd <= rowStart) throw new RangeError('Usage rows require positive finite intervals');
            if (rowStart < previousEnd) throw new RangeError('Usage rows must be chronological and non-overlapping');
            previousEnd = rowEnd;
            if (row.state === 'future') continue;
            const from = Math.max(start, rowStart), to = Math.min(elapsedEnd, rowEnd);
            if (to <= from) continue;
            const state = STATES.includes(row.state) ? row.state : 'unknown', kind = state === 'active' ? 'active' : TIMELINE_GAP[state];
            const part = { row, index, rowIndex: index, start: from, end: to, ms: to - from, state };
            totals[kind] += part.ms;
            const last = runs.at(-1);
            if (last && last.kind === kind && last.end === from) { last.end = to; last.parts.push(part); }
            else runs.push({ kind, start: from, end: to, parts: [part] });
        }
        // 两段使用之间很短的空闲、离开或空白并入使用，不单独占一行；一分钟以内的任何间断都并入。
        const absorbLimit = kind => Math.max(60000, kind === 'idle' ? idleAbsorb : kind === 'away' || kind === 'unknown' ? awayAbsorb : 0);
        const stretches = [];
        for (let i = 0; i < runs.length; i++) {
            const run = runs[i], before = stretches.at(-1), after = runs[i + 1];
            const joins = before?.kind === 'active' && before.end === run.start;
            const absorbed = run.kind !== 'active' && joins && after?.kind === 'active' && run.end === after.start && run.end - run.start < absorbLimit(run.kind);
            if (joins && (run.kind === 'active' || absorbed)) { before.end = run.end; before.parts.push(...run.parts); }
            else stretches.push({ kind: run.kind, start: run.start, end: run.end, parts: run.parts.slice() });
        }
        const entries = [];
        for (const stretch of stretches) {
            if (stretch.kind !== 'active') { if (stretch.end - stretch.start >= 60000) entries.push(timelineGap(stretch)); continue; }
            // 先按应用切开（并入的短暂空闲、离开跟随前一个应用），再把不足 minBlock 的切换并入前一段。
            const runsByApp = [];
            for (const part of stretch.parts) {
                const key = part.state === 'active' ? timelineKey(part.row) : null, last = runsByApp.at(-1);
                if (last && (key === null || key === last.key)) { last.end = part.end; last.parts.push(part); if (key !== null) last.activeMs += part.ms; }
                else runsByApp.push({ key: key || '', start: part.start, end: part.end, activeMs: key === null ? 0 : part.ms, parts: [part] });
            }
            const blocks = [];
            for (const run of runsByApp) {
                const last = blocks.at(-1);
                if (last && (timelineDominant(last) === run.key || run.activeMs < minBlock)) { for (const part of run.parts) timelineAdd(last, part); }
                else { const block = timelineBlock(run.start); for (const part of run.parts) timelineAdd(block, part); blocks.push(block); }
            }
            if (blocks.length > 1 && blocks[0].activeMs < minBlock) { const first = blocks.shift(); timelineMerge(blocks[0], first); }
            const merged = [];
            for (const block of blocks) { const last = merged.at(-1); if (last && timelineDominant(last) === timelineDominant(block)) timelineMerge(last, block); else merged.push(block); }
            for (const block of merged) entries.push(timelineActivity(block));
        }
        const last = entries.at(-1);
        if (last && now < end && now - last.end < 180000 && last.type === 'activity') last.ongoing = true;
        return { span: { start, end }, elapsedEnd, entries, totals };
    }
    const api = Object.freeze({ summarize, summarizeContinuous, compactSummaryRows, filterSummary, summarizeDots, timeline });
    root.ChronicleUsageBuckets = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
