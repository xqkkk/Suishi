/* “回到今天”之后的“返回刚才的日期”。
 * 日历、日记按日期浏览、时间轴三处共用同一套规则：
 *   按“今天”时记下按之前所在的日期；出现一个带返回箭头和那个日期的按钮，点它回去；
 *   回去以后按钮消失，再按“今天”又会出现——于是可以在“刚才的日期”和“今天”之间来回切换。
 * 只在内存里记，不写入任何数据；重启后清空。 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleReturnJump = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const I18N = () => globalThis.ChronicleI18n || require('./i18n.js'), T = (text, params, context) => I18N().t(text, params, context);
    const NS = 'http://www.w3.org/2000/svg';

    /** 记录“按今天之前在哪儿”。位置用调用方自己的字符串键表示（月份用 2026-11，日期用 2026-11-30）。 */
    function tracker() {
        let target = '';
        return {
            /** 按“今天”时调用：from 是按之前的位置，today 是今天的位置；本来就在今天时什么都不记。 */
            leave(from, today) { if (from && from !== today) target = String(from); return target; },
            /** 现在在 current：有可以返回的位置、且不是眼前这一个时为 true。 */
            visible(current) { return Boolean(target) && current !== target; },
            clear() { target = ''; },
            get target() { return target; }
        };
    }

    /** 返回箭头（内联 SVG，颜色跟随文字；不用字符“↩”，安卓上会被画成彩色表情）。 */
    function icon(document) {
        const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
        for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '1em', height: '1em', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(name, value);
        svg.classList.add('return-jump-icon'); svg.style.flex = '0 0 auto';
        path.setAttribute('d', 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3'); svg.append(path);
        return svg;
    }

    const parts = key => String(key || '').split('-').map(Number);
    /** 按钮上的短写法：今年的月份只写“3月”，其他年份写“2025年3月”。 */
    function monthText(key, now = new Date()) { const [y, m] = parts(key); return y === now.getFullYear() ? T('{m|month}月', { m }) : T('{y}年{m|month}月', { y, m }); }
    /** 读屏和悬停提示用的完整写法。 */
    function monthLabel(key) { const [y, m] = parts(key); return T('回到刚才的 {date}', { date: T('{y}年{m|month}月', { y, m }) }); }
    function dayText(key, now = new Date()) { const [y, m, d] = parts(key); return y === now.getFullYear() ? T('{m|month}月{d}日', { m, d }) : T('{y}年{m|month}月{d}日', { y, m, d }); }
    function dayLabel(key) { const [y, m, d] = parts(key); return T('回到刚才的 {date}', { date: T('{y}年{m|month}月{d}日', { y, m, d }) }); }
    /** 窄位置用的最短写法：11/5（不写年份；完整日期在读屏文字里）。 */
    function dayShort(key) { const [, m, d] = parts(key); return m + '/' + d; }

    /** 把按钮内容换成“箭头 + 文字”，并写好读屏文字和悬停提示；位置很窄的地方 text 传空，只显示箭头。 */
    function fill(button, text, label) {
        const nodes = [icon(button.ownerDocument)];
        if (text) { const span = button.ownerDocument.createElement('span'); span.className = 'return-jump-text'; span.textContent = text; nodes.push(span); }
        button.replaceChildren(...nodes);
        button.setAttribute('aria-label', label); button.title = label;
        return button;
    }

    return { tracker, icon, monthText, monthLabel, dayText, dayLabel, dayShort, fill };
});
