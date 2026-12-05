/* 回顾页的“近期回顾”：范围切换、四张统计卡、按天合并的日记与日历时间线。
 * 桌面端和手机端共用同一份数据整理与渲染，只读，不写任何记录。 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleReviewTimeline = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const T = (text, params, context) => (globalThis.ChronicleI18n || require('./i18n.js')).t(text, params, context);
    const RANGES = Object.freeze([['7', T('近 7 天', null, 'range')], ['30', T('近 30 天', null, 'range')], ['90', T('近 90 天', null, 'range')], ['all', T('全部')]]);

    /** 把 2026-11-8 这样的日期键换成天序号；非法日期返回 NaN。 */
    function ordinal(key) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
        if (!match) return NaN;
        const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
        const date = new Date(Date.UTC(y, m - 1, d));
        return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.getTime() / 86400000 : NaN;
    }

    /**
     * entries：未删除的日记与事件；tables：全部日历；describe(entry) 返回 { isEvent, summary }。
     * 时间线条目只带标识（kind、id、tableId、dateKey），由各端自己决定点开后去哪里。
     */
    function collect({ entries = [], tables = {}, range = '30', todayKey, describe }) {
        const today = ordinal(todayKey), first = range === 'all' ? -Infinity : today - Number(range) + 1;
        const inRange = date => date >= first && date <= today;
        const timeline = [], days = new Set();
        let journalCount = 0, done = 0, open = 0;
        for (const entry of entries) {
            const date = ordinal(entry.date);
            if (!inRange(date)) continue;
            const info = describe ? describe(entry) : {}, isEvent = Boolean(info.isEvent);
            if (!isEvent) journalCount++;
            days.add(date);
            timeline.push({ kind: 'diary', id: entry.id, date, dateKey: entry.date, type: isEvent ? T('事件') : T('日记'),
                title: entry.title || (isEvent ? T('事件记录', null, 'reviewTitle') : T('未命名日记')), summary: info.summary || '' });
        }
        for (const [tableId, table] of Object.entries(tables || {})) {
            if (!table || table.archived === true) continue;
            const tasks = [...(table.todos || []), ...Object.values(table.todoData || {}).flat()];
            for (const task of tasks) if (task && String(task.text || '').trim()) { if (task.done) done++; else open++; }
            for (const [key, record] of Object.entries(table.data || {})) {
                const date = ordinal(key);
                if (!record || !inRange(date)) continue;
                const text = String(record.text || '').trim(), tags = Array.isArray(record.tags) ? record.tags : [];
                if (!text && !tags.length && !record.color) continue;
                days.add(date);
                timeline.push({ kind: 'calendar', tableId, date, dateKey: key, type: table.name || T('日历'),
                    title: text.split('\n')[0] || tags.join(' · ') || T('日期标记'), summary: text.split('\n').slice(1).join('\n').slice(0, 220) });
            }
        }
        timeline.sort((a, b) => b.date - a.date);
        return { timeline, recordedDays: days.size, journalCount, done, open };
    }

    function dayLabel(value, todayKey) {
        const date = new Date(value * 86400000), today = ordinal(todayKey), thisYear = Number(String(todayKey).split('-')[0]);
        const parts = { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate(), w: date.getUTCDay() };
        const label = parts.y === thisYear ? T('{m|month}月{d}日 周{w|weekday}', parts) : T('{y}年{m|month}月{d}日 周{w|weekday}', parts);
        return { label, relative: value === today ? T('今天') : value === today - 1 ? T('昨天') : '' };
    }

    /** 渲染到 host；onRange(value) 切换范围后由调用方重新渲染，open(item) 打开一条记录。 */
    function render(host, { data, range = '30', todayKey, onRange, onWrite, open }) {
        const doc = host.ownerDocument;
        const node = (tag, className, text) => { const el = doc.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = String(text); return el; };
        const oldScroll = host.querySelector('.review-timeline')?.scrollTop || 0;
        const focusedRange = Boolean(doc.activeElement?.closest?.('#reviewRange')?.querySelector('[aria-pressed="true"]'));
        host.replaceChildren();
        const header = node('div', 'review-header'), ranges = node('div', 'review-range');
        ranges.id = 'reviewRange'; ranges.setAttribute('role', 'group'); ranges.setAttribute('aria-label', T('回顾时间范围'));
        for (const [value, label] of RANGES) {
            const option = node('button', 'review-range-option', label); option.type = 'button'; option.dataset.range = value;
            option.setAttribute('aria-pressed', String(value === range));
            option.onclick = () => { if (range === value) return; onRange?.(value); host.querySelector('#reviewRange [aria-pressed="true"]')?.focus({ preventScroll: true }); };
            ranges.append(option);
        }
        header.append(ranges);
        if (onWrite) { const write = node('button', 'ghost-btn review-write', T('写日记')); write.type = 'button'; write.onclick = () => onWrite(); header.append(write); }
        const scope = RANGES.find(([value]) => value === range) || RANGES[1], scopeLabel = scope[0] === 'all' ? T('全部时间') : scope[1];
        const cards = node('div', 'review-cards');
        const allCalendars = T('所有日历'), allTodosHint = T('统计当前未归档日历中的全部待办');
        for (const [value, label, note, hint] of [[data.recordedDays, T('记录了的日子'), scopeLabel], [data.journalCount, T('日记', null, 'reviewCard'), scopeLabel], [data.done, T('已完成待办'), allCalendars, allTodosHint], [data.open, T('未完成待办'), allCalendars, allTodosHint]]) {
            const card = node('div', 'review-card');
            card.append(node('span', 'review-card-label', label), node('span', 'review-card-value', value), node('span', 'review-card-note', note));
            if (hint) card.title = hint;
            cards.append(card);
        }
        const timeline = node('div', 'review-timeline');
        if (!data.timeline.length) timeline.append(node('div', 'review-empty', T('这段时间还没有记录。写一篇日记，或在日历上记下今天的事吧。')));
        let group = null, groupDate = null;
        for (const entry of data.timeline) {
            if (entry.date !== groupDate) {
                groupDate = entry.date; group = node('section', 'review-day');
                const day = dayLabel(entry.date, todayKey), heading = node('h3', 'review-day-heading', day.label);
                if (day.relative) heading.append(node('span', 'review-day-relative', day.relative));
                group.append(heading); timeline.append(group);
            }
            const row = node('button', 'review-entry'); row.type = 'button'; row.onclick = () => open?.(entry);
            const title = node('div', 'review-entry-title');
            title.append(node('span', 'review-entry-type', entry.type), node('span', 'review-entry-text', entry.title));
            row.append(title);
            if (entry.summary) row.append(node('p', 'review-entry-summary', entry.summary));
            group.append(row);
        }
        host.append(header, cards, timeline);
        timeline.scrollTop = oldScroll;
        if (focusedRange) ranges.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }

    return { RANGES, ordinal, collect, dayLabel, render };
});
