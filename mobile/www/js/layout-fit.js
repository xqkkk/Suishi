/* 手机端按实际尺寸做的两处排版调整（只量尺寸、改样式，不读写任何数据；样式见 css/mobile-density.css）。
 * 1. 日历页顶栏：月份切换默认和“岁时”、同步状态排在同一行，省出一行给月历；
 *    放不下时（英文月份、字放得很大、屏幕很窄）给 body 加 bar-stacked，回到上下两行。
 * 2. 月历格子：按格子实际高度算出正文能完整显示几行，省略号落在最后一行；
 *    不再出现“第四行就省略、下面又露出半行字”的情况。格子里还有待办、标签时，先给它们留出位置。 */
(function () {
    'use strict';
    const body = document.body, bar = document.querySelector('.app-bar'), title = document.getElementById('monthTitle'),
        chip = document.getElementById('syncChip'), grid = document.getElementById('daysGrid');
    const onCalendar = () => body.dataset.activePane === 'calendar';

    function fitBar() {
        if (!bar || !title || !onCalendar() || !bar.getClientRects().length) return;
        // 先按并排量一次（同一帧里完成，不会闪）：月份被截断或顶栏内容超出宽度，就改成两行。
        body.classList.remove('bar-stacked');
        if (title.scrollWidth > title.clientWidth + 1 || bar.scrollWidth > bar.clientWidth + 1) body.classList.add('bar-stacked');
    }

    function fitDays() { if (onCalendar()) fitGrid(grid); }
    /** 给一份月历（眼前的那份，或拖动翻月、拖动换页时临时显示的那份）里的格子文字截到整行。要已经在页面里排好版。 */
    function fitGrid(grid) {
        if (!grid || !grid.getClientRects().length) return;
        const range = document.createRange(), jobs = [];
        // 先全部量完再统一改，避免一边量一边重排。
        for (const text of grid.querySelectorAll('.day > .day-text')) {
            const cell = text.parentElement;
            range.selectNodeContents(text);
            const tops = [];
            for (const rect of range.getClientRects()) { if (rect.height && !tops.some(top => Math.abs(top - rect.top) < 2)) tops.push(rect.top); if (tops.length > 1) break; }
            if (tops.length < 2) { jobs.push([text, 0]); continue; }   // 只有一行：不用省略
            const pitch = tops[1] - tops[0], style = getComputedStyle(cell);
            let below = 0;
            for (let node = text.nextElementSibling; node; node = node.nextElementSibling) {
                if (getComputedStyle(node).position === 'absolute') continue;
                const height = node.getBoundingClientRect().height; if (height) below += height + (parseFloat(style.rowGap) || 0);
            }
            const bottom = cell.getBoundingClientRect().bottom - (parseFloat(style.paddingBottom) || 0) - (parseFloat(style.borderBottomWidth) || 0);
            jobs.push([text, Math.max(1, Math.floor((bottom - below - text.getBoundingClientRect().top + 1) / pitch))]);
        }
        for (const [text, lines] of jobs) {
            const value = lines ? String(lines) : '';
            if (text.style.webkitLineClamp !== value) text.style.webkitLineClamp = value;
        }
    }

    let frame = 0;
    function fit() { frame = 0; fitBar(); fitDays(); }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(fit); };
    // 月份、同步状态的文字，月历重画，切换页面，窗口或字号变化时重新量。不监听 class 和 style，避免自己改了又触发自己。
    if (typeof MutationObserver === 'function') {
        const text = new MutationObserver(schedule);
        for (const node of [title, chip]) if (node) text.observe(node, { childList: true, characterData: true, subtree: true });
        if (grid) new MutationObserver(schedule).observe(grid, { childList: true });
        new MutationObserver(schedule).observe(body, { attributes: true, attributeFilter: ['data-active-pane'] });
    }
    if (typeof ResizeObserver === 'function') { const sizes = new ResizeObserver(schedule); if (bar) sizes.observe(bar); if (grid) sizes.observe(grid); }
    window.addEventListener('resize', schedule, { passive: true });
    // 字号设置改的是根元素上的样式变量：格子大小不变，要另外监听。
    if (typeof MutationObserver === 'function') new MutationObserver(schedule).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-app-theme'] });
    document.addEventListener('chronicle-theme-changed', schedule);
    document.fonts?.ready?.then(schedule).catch(() => {});
    fit();
    window.MobileLayoutFit = { refresh: fit, fitGrid };
})();
