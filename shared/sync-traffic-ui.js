(function () {
    'use strict';
    if (typeof window === 'undefined' || !window.CalendarSyncTraffic) return;
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };
    const Traffic = window.CalendarSyncTraffic, Plan = window.ChronicleSyncPlan || null;
    const panel = document.getElementById('syncTrafficPanel');
    let identity = null, generation = 0, pending = null, report = null, calibrating = null;
    let formBaseline = null;
    // 可选的手动记录只保留坚果云网页上的两个读数；套餐、上限和清零周期已写死在 sync-plan.js。
    const amountInputs = { 'upload-used': 'uploadUsedBytes', 'download-used': 'downloadUsedBytes' };
    const fallback = Traffic.createStore({
        read: scope => localStorage.getItem('chronicle-confirmed-traffic-v1-' + scope),
        write: (scope, raw) => localStorage.setItem('chronicle-confirmed-traffic-v1-' + scope, raw)
    });
    const widget = window.Capacitor?.Plugins?.CalendarWidget;
    let collector = fallback, coverage = T('统计本机前台上传。');
    if (window.require) {
        coverage = T('统计包含本机日历、日记、待办、附件及备忘录、时间轴的后台上传。');
        const { ipcRenderer } = window.require('electron');
        collector = {
            readReport: input => ipcRenderer.invoke('traffic-read', input),
            record: input => ipcRenderer.invoke('traffic-record', input),
            observeQuota: input => ipcRenderer.invoke('traffic-quota', input),
            calibrate: input => ipcRenderer.invoke('traffic-calibrate', input)
        };
    } else if (widget?.readTrafficReport && widget?.calibrateTraffic) {
        coverage = T('统计包含本机前台同步、附件、小组件及时间轴的后台上传。');
        collector = {
            async readReport(input) { const result = await widget.readTrafficReport(input); return Traffic.combineReports(result?.report, await fallback.readReport(input)); },
            record: input => fallback.record(input), observeQuota: input => fallback.observeQuota(input),
            async calibrate(input) { const result = await widget.calibrateTraffic(input); return Traffic.combineReports(result?.report, await fallback.readReport(input)); }
        };
    }
    Traffic.setAdapter(collector);
    const find = selector => panel.querySelector(selector);
    function configure(config) {
        window.ChronicleSyncOverview?.configure(config);
        const next = config?.username ? { endpoint: config.baseUrl || 'https://dav.jianguoyun.com/dav', username: String(config.username) } : null;
        if (JSON.stringify(identity) !== JSON.stringify(next)) {
            generation++; pending = null; calibrating = null; report = null; identity = next;
            formBaseline = null;
            if (panel) { find('.traffic-record').open = false; find('[data-traffic-calibration-status]').textContent = ''; }
        }
        render();
    }
    const bytes = value => Traffic.formatBytes(value).replace(' ', '\u00a0');
    const quota = value => value % 1024 ** 3 === 0 ? value / 1024 ** 3 + '\u00a0GB' : bytes(value);
    const keep = text => String(text).replace(/(\d) +(?=[KMGT]?B\b)/g, '$1\u00a0');
    const dayParts = time => { const value = new Date(time); return { y: value.getFullYear(), m: value.getMonth() + 1, d: value.getDate() }; };
    const inCycle = (time, range) => Number.isFinite(time) && time >= range.start && time < range.end;
    const LABELS = { calendar: T('日历/日记/待办'), memo: T('备忘录'), usage: T('时间轴'), media: T('附件', null, 'traffic'), widget: T('小组件'), other: T('其他') };
    function formValues() {
        const values = {};
        for (const field of Object.keys(amountInputs)) values[field] = find(`[data-traffic-${field}-input]`).value.trim();
        return values;
    }
    // 只把本周期内记下的读数填回表单；上个周期的记录已经失效。
    function fillForm(account, range) {
        for (const [field, key] of Object.entries(amountInputs)) {
            const fresh = range && account[key] != null && inCycle(account[key.replace('Bytes', 'ObservedAt')], range);
            find(`[data-traffic-${field}-input]`).value = fresh ? String(Math.round(account[key] / 1024 ** 2 * 100) / 100) : '';
        }
        formBaseline = formValues();
    }
    function accountReading(account, range) {
        const plan = Plan.PLAN, recorded = ['uploadUsed', 'downloadUsed'].filter(prefix => account[prefix + 'Bytes'] != null && inCycle(account[prefix + 'ObservedAt'], range));
        if (recorded.length) {
            const at = Math.max(...recorded.map(prefix => account[prefix + 'ObservedAt']));
            return T('坚果云网页（{date}记录）：{readings}', { date: Plan.monthDay(at), readings: recorded.map(prefix => prefix === 'uploadUsed' ? T('已用上传 {used} / {limit}', { used: bytes(account.uploadUsedBytes), limit: quota(plan.uploadBytes) }) : T('已用下载 {used} / {limit}', { used: bytes(account.downloadUsedBytes), limit: quota(plan.downloadBytes) })).join(' · ') });
        }
        const shot = account.displaySnapshot;
        return shot && inCycle(shot.observedAt, range) ? keep(T('坚果云网页（{date}记录）：{readings}', { date: Plan.monthDay(shot.observedAt), readings: T('已用上传 {used} / {limit}', { used: shot.uploadUsed, limit: shot.uploadLimit }) + ' · ' + T('已用下载 {used} / {limit}', { used: shot.downloadUsed, limit: shot.downloadLimit }) })) : '';
    }
    function paint(value) {
        if (!panel) return;
        const now = Date.now(), range = Plan ? Plan.cycle(now) : null, plan = Plan?.PLAN, account = value?.account || {};
        find('[data-traffic-plan]').textContent = plan ? plan.name : T('套餐未知');
        // 本周期用量、进度条和清零倒计时只在同步总览里显示一次；这里只写套餐规则和明细。
        find('[data-traffic-quota]').textContent = plan ? T('每月上传 {upload} · 下载 {download} · 每月 {day} 日 0:00 清零', { upload: quota(plan.uploadBytes), download: quota(plan.downloadBytes), day: plan.resetDay }) : '';
        const cycleTotal = value?.totals ? (range ? Traffic.cycleTally(value, range) : value.totals) : null;
        // 只显示本周期内的读数；上个周期的服务器提示和网页记录已经过时，不再列出。
        const alert = find('[data-traffic-alert]'), warned = Boolean(range && account.source === 'server-403' && account.remainingBytes != null && inCycle(account.capturedAt, range));
        alert.hidden = !warned;
        alert.textContent = warned ? T('坚果云在 {date} {time} 提示上传流量不足（剩 {remaining}），{reset} 0:00 清零后恢复。', { date: Plan.monthDay(account.capturedAt), time: Plan.clock(account.capturedAt), remaining: bytes(account.remainingBytes), reset: Plan.monthDay(range.end) }) : '';
        const reading = range ? accountReading(account, range) : '', line = find('[data-traffic-account]');
        line.hidden = !reading; line.textContent = reading;
        const sources = find('[data-traffic-sources]'), keys = cycleTotal ? Traffic.SOURCES.filter(key => cycleTotal.sources[key]?.requests).sort((a, b) => cycleTotal.sources[b].bytes - cycleTotal.sources[a].bytes) : [];
        sources.replaceChildren();
        if (keys.length) {
            const label = document.createElement('span'); label.className = 'traffic-sources-label'; label.textContent = range ? T('本周期各部分') : T('各部分');
            sources.append(label);
            for (const key of keys) { const chip = document.createElement('span'), amount = document.createElement('b'); chip.className = 'traffic-chip'; amount.textContent = bytes(cycleTotal.sources[key].bytes); chip.append(LABELS[key] + ' ', amount); sources.append(chip); }
        }
        sources.hidden = !keys.length;
        find('[data-traffic-total]').textContent = value?.totals ? (value.startedAt ? T('累计 {size} · {n} 次成功上传 · 自 {y}/{m|month}/{d} 起统计', { size: bytes(value.totals.bytes), n: value.totals.requests, ...dayParts(value.startedAt) }) : T('累计 {size} · {n} 次成功上传', { size: bytes(value.totals.bytes), n: value.totals.requests })) : '';
        find('[data-traffic-coverage]').textContent = identity ? coverage : '';
        find('[data-traffic-warning]').textContent = value?.trackingError || '';
        find('[data-traffic-save]').disabled = !identity;
        if (!find('.traffic-record').open) fillForm(account, range);
    }
    async function render() {
        if (!panel) return;
        paint(report);
        if (!identity || pending || calibrating === generation) return pending;
        const token = generation, requestIdentity = { ...identity };
        const task = collector.readReport(requestIdentity).then(value => { if (generation === token) { report = value; paint(report); } }).catch(() => { if (generation === token) { report = { trackingError: T('统计读取失败，请稍后重试。') }; paint(report); } });
        pending = task; try { await task; } finally { if (pending === task) pending = null; }
    }
    if (panel) {
        find('[data-traffic-refresh]').addEventListener('click', () => render());
        find('[data-traffic-save]').addEventListener('click', async () => {
            if (!identity) return;
            const token = ++generation, selected = { ...identity }, message = find('[data-traffic-calibration-status]');
            pending = null; calibrating = token; message.textContent = '';
            const values = formValues(), previous = formBaseline || values;
            const input = key => { const raw = values[key]; if (!raw) return null; const number = Number(raw); if (!Number.isFinite(number) || number < 0 || !Number.isSafeInteger(Math.round(number * 1024 ** 2))) throw new Error(T('请输入有效的 MB 数值')); return Math.round(number * 1024 ** 2); };
            const button = find('[data-traffic-save]'); button.disabled = true;
            try {
                const account = {};
                for (const [field, key] of Object.entries(amountInputs)) if (values[field] !== previous[field]) account[key] = input(field);
                if (!Object.keys(account).length) { message.textContent = T('记录已是最新。'); return; }
                const value = await collector.calibrate({ ...selected, account });
                if (generation === token) { report = value; paint(report); fillForm(report?.account || {}, Plan ? Plan.cycle(Date.now()) : null); message.textContent = T('已保存。'); }
            } catch (_) { if (generation === token) message.textContent = T('未保存，请检查数值后重试；原记录已保留。'); }
            finally { if (generation === token) { calibrating = null; button.disabled = !identity; } }
        });
        const observer = new MutationObserver(() => { if (panel.getClientRects().length) render(); });
        for (const node of [panel.closest('[role="tabpanel"]') || panel.parentNode, document.getElementById('menuDropdown'), document.getElementById('settingsMask')].filter(Boolean)) observer.observe(node, { attributes: true, attributeFilter: ['hidden', 'class'] });
    }
    window.ChronicleTrafficSettings = { configure, render, getReport: () => report };
})();
