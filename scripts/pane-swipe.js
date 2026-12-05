/* 电脑：在窗口里左右拖动，切换到顶部页签里相邻的工作区（日历 ↔ 日记 ↔ 待办 ↔ 备忘录 ↔ 时间轴 ↔ 回顾）。
 * 可以按住鼠标左右拖动；触控板上是两指左右轻扫，鼠标还可以用横向滚轮（没有横向滚轮就按住 Shift 滚动），带触摸屏的电脑可以用手指横滑。
 * 手势的识别和“两页一起跟着手走”的滑动与手机共用 shared/pane-swipe.js；
 * 这里只说明电脑上的页面在哪、怎么切换、什么时候不切换：
 * · 开着弹层、菜单、对话框，或正在拖动排序时不切换；
 * · 日历上左右拖动先翻月（往前总是上一个月；往后，还没到本月是下一个月，已经是本月就换到下一个工作区），见 scripts/calendar.js 的 calendarMonthSlide；
 * · 鼠标按在顶栏上拖动不翻页（那是移动窗口）；备忘录右边的阅读区里按在文字上拖动是选文字，按在空白处照样换页；
 *   备忘录卡片上竖着拖是调整顺序、横着拖是换页（见 shared/memo-view.js）；
 * · 切换本身走 switchWorkspace（离开备忘录前先保存、离开日记时收起阅读页等规则不变）。
 * 拖动途中旁边那一页要先显示出来：给它加 pane-swipe-peer（样式在 styles/workspace.css），摆在它切换之后会在的位置——
 * 日历上面有一行页头（月份、搜索、页签），别的工作区没有，所以日历是“页头行 + 月历”一起滑。 */
(function () {
    'use strict';
    if (!window.ChroniclePaneSwipe) return;
    // 这些东西开着（并且真的显示着）的时候，页面被盖住或正忙，不翻页。
    const LAYERS = '.overlay,.diary-overlay,.diary-reader-overlay,.memo-history-overlay,.jls-overlay,.eui-modal,.chronicle-context-menu,.chronicle-emoji-picker,.menu-dropdown.show,dialog[open],.is-reordering,.is-dragging';
    const layerShown = element => !element.classList.contains('is-leaving') && element.getClientRects().length > 0;
    const shell = () => document.querySelector('.app-shell');
    const panelOf = name => (name ? document.querySelector('.app-shell [data-workspace-panel="' + name + '"]') : null);
    const bar = () => document.querySelector('.app-shell .workspace-contextbar');
    const order = () => Array.from(document.querySelectorAll('.primary-navigation [data-workspace]'), tab => tab.dataset.workspace).filter(Boolean);
    const current = () => window.activeWorkspace;
    const shown = node => Boolean(node && node.getClientRects().length);
    /** 一页由哪些元素组成：日历除了月历还有上面的页头行。 */
    const group = name => [name === 'calendar' ? bar() : null, panelOf(name)].filter(Boolean);
    const put = (node, left, top, width) => { node.style.left = left + 'px'; node.style.top = top + 'px'; node.style.width = width + 'px'; };
    // 这次运行里显示过的工作区。拖动时旁边那一页要先显示出来：显示过的直接用现成的内容（切换过去时照常重画成最新的），
    // 从没显示过的才先画一遍——日记多的时候画一遍列表要几十毫秒，每次起手都画的话拖动一开始就会顿一下。
    const shownOnce = new Set();
    new MutationObserver(() => { if (current()) shownOnce.add(current()); }).observe(document.body, { attributes: true, attributeFilter: ['data-workspace'] });
    function prepare(name) {
        if (current()) shownOnce.add(current());
        if (shownOnce.has(name)) return;
        shownOnce.add(name);
        try { window.ChronicleWorkspaceShell?.render(name); } catch (error) { console.error('准备相邻工作区失败', error); }
    }
    function pageTarget(direction) {
        const list = order(), index = list.indexOf(current()), name = index < 0 ? undefined : list[index + direction];
        const host = shell(), panel = panelOf(name);
        if (!name || !host || !panel || typeof window.switchWorkspace !== 'function') return null;
        const origin = current(), from = group(origin).filter(shown);
        let moved = [];
        return {
            key: 'workspace:' + name, width: host.clientWidth, from,
            enter() {
                prepare(name);
                const style = getComputedStyle(host), left = parseFloat(style.paddingLeft) || 0, width = host.clientWidth - left - (parseFloat(style.paddingRight) || 0);
                // 新的一页切换之后会在的位置：从现在这一页最上面那个元素的位置排起（日历是页头行）。
                let top = from.length ? from[0].offsetTop : parseFloat(style.paddingTop) || 0;
                const bottom = host.clientHeight - (parseFloat(style.paddingBottom) || 0);
                host.classList.add('pane-swipe-host');
                const head = name === 'calendar' ? bar() : null;
                const manual = document.body.classList.contains('window-height-manual');
                if (head) {
                    // 页头行下面的间距（它的下外边距）。正常排版时，月历最上面那一行（星期栏）的上外边距会和它合并成一个；
                    // 绝对定位之后不再合并，所以这里按合并后的结果摆。手动窗口高度时月历是弹性布局，本来就不合并。
                    const gap = parseFloat(getComputedStyle(head).marginBottom) || 0, first = panel.firstElementChild;
                    const inner = !manual && first ? parseFloat(getComputedStyle(first).marginTop) || 0 : 0;
                    window.ChronicleWorkspaceShell?.setContextBar('calendar');
                    head.classList.add('pane-swipe-peer'); put(head, left, top, width);
                    top += head.offsetHeight + Math.max(gap, inner) - inner;
                    moved.push(head);
                }
                panel.classList.add('pane-swipe-peer'); put(panel, left, top, width);
                // 手动窗口高度时各工作区占满剩下的高度。
                if (manual) panel.style.height = Math.max(0, bottom - top) + 'px';
                moved.push(panel);
                return moved;
            },
            leave(committed) {
                for (const node of moved) { node.classList.remove('pane-swipe-peer'); node.style.left = ''; node.style.top = ''; node.style.width = ''; node.style.height = ''; }
                host.classList.remove('pane-swipe-host'); moved = [];
                // 没换成：页头行里的东西摆回当前工作区的样子。
                if (!committed) window.ChronicleWorkspaceShell?.setContextBar(current());
            },
            // 离开备忘录前要先保存，这时 switchWorkspace 给的是 Promise；没换成（保存失败等）就告诉滑动那边“没换成”。
            // 滑到位之前别处已经换了工作区（比如点了导航）：以那一次为准，这一次不算。
            commit() { if (current() !== origin) return false; const result = window.switchWorkspace(name); return result && typeof result.then === 'function' ? result.then(() => current() === name) : current() === name; }
        };
    }
    window.ChronicleDesktopPaneSwipe = window.ChroniclePaneSwipe.attach({
        root: shell,
        rest: () => group(current()).filter(shown),
        order, current,
        // 日历先翻月；翻不了（已经是本月还往后、正在看搜索结果）再换工作区。
        target: direction => (current() === 'calendar' && window.calendarMonthSlide?.(direction)) || pageTarget(direction),
        ready: () => typeof window.switchWorkspace === 'function',
        busy: () => Array.from(document.querySelectorAll(LAYERS)).some(layerShown),
        mouseBlock: '.app-topbar',
        textBlock: '.memo-reading',
        touch: true, wheel: true, mouse: true,
    });
})();
