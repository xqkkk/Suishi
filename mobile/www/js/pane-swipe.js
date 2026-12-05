/* 手机：在页面上左右拖动，切换到底部导航里相邻的页面（日历 ↔ 日记 ↔ 待办 ↔ 备忘录 ↔ 时间轴 ↔ 回顾）。
 * 手势的识别和“两页一起跟着手走”的滑动与电脑共用 shared/pane-swipe.js；
 * 这里只说明手机上的页面在哪、怎么切换、什么时候不切换：
 * · 从屏幕左右边缘起手的留给系统的“返回”手势；
 * · 开着弹层、整屏页、菜单、键盘，或正在拖动排序时不切换；
 * · 日历页上左右拖动先翻月（往前总是上一个月；往后，还没到本月是下一个月，已经是本月就换到下一个页面），见 app.js 的 monthSlide；
 * · 切换本身走 MobileChronicle.switchPane（离开备忘录前先保存等规则不变）。
 * 拖动途中旁边那一页要先显示出来：给它加 pane-swipe-peer（样式在 css/mobile-workspaces.css），摆在它切换之后会在的位置——
 * 日历页上面有一行页签，别的页没有，所以日历页是“页签行 + 月历”一起滑，别的页滑进来时占到页签行那一块。 */
(function () {
    'use strict';
    if (!window.ChroniclePaneSwipe) return;
    // 这些东西开着的时候，页面被盖住或正忙，不翻页。
    const LAYERS = '.sheet-mask.show,.full-sheet.show,.image-viewer.show,dialog[open],.journal-attachment-viewer,.chronicle-context-menu:not(.is-leaving),.chronicle-emoji-picker:not(.is-leaving),.memo-history-overlay:not(.is-leaving),details.mobile-tools[open],.is-reordering,.is-dragging';
    const $ = id => document.getElementById(id);
    const host = () => $('appBody');
    const paneOf = name => (name ? $('pane' + name[0].toUpperCase() + name.slice(1)) : null);
    const order = () => Array.from(document.querySelectorAll('#bottomNav .nav-item'), item => item.dataset.pane).filter(Boolean);
    const current = () => document.body.dataset.activePane;
    const shown = node => Boolean(node && node.getClientRects().length);
    /** 一页由哪些元素组成：日历页除了月历还有上面的页签行。 */
    const group = name => [name === 'calendar' ? $('tableTabs') : null, paneOf(name)].filter(Boolean);
    // 这次运行里显示过的页面。拖动时旁边那一页要先显示出来：显示过的直接用现成的内容（切换过去时照常重画成最新的），
    // 从没显示过的才先画一遍——日记多的时候画一遍列表要几十毫秒，每次起手都画的话拖动一开始就会顿一下。
    const shownOnce = new Set();
    new MutationObserver(() => { if (current()) shownOnce.add(current()); }).observe(document.body, { attributes: true, attributeFilter: ['data-active-pane'] });
    function prepare(name) {
        if (current()) shownOnce.add(current());
        if (shownOnce.has(name)) return;
        shownOnce.add(name);
        try {
            if (name === 'diary') window.MobileDiary?.render?.();
            if (name === 'review') window.MobileJournalReview?.render?.();
        } catch (error) { console.error('准备相邻页面失败', error); }
    }
    function pageTarget(direction) {
        const list = order(), index = list.indexOf(current()), name = index < 0 ? undefined : list[index + direction];
        const body = host(), pane = paneOf(name);
        if (!name || !body || !pane || !window.MobileChronicle) return null;
        const origin = current();
        let moved = [];
        return {
            key: 'pane:' + name, width: body.clientWidth, from: group(origin).filter(shown),
            enter() {
                prepare(name);
                const box = body.getBoundingClientRect(), tabs = $('tableTabs'), tabsHeight = shown(tabs) ? tabs.offsetHeight : 0;
                if (name === 'calendar' && tabs) {
                    // 去日历页：页签行先显示在主体区域的最上面，月历排在它下面（切换之后就是这样）。
                    tabs.classList.add('pane-swipe-peer'); tabs.style.top = box.top + 'px';
                    const height = tabs.offsetHeight;
                    pane.classList.add('pane-swipe-peer'); pane.style.top = height + 'px'; pane.style.height = Math.max(0, box.height - height) + 'px';
                    moved = [tabs, pane];
                    window.MobileLayoutFit?.fitGrid?.($('daysGrid'));
                } else {
                    // 离开日历页：页签行会消失，新页面占到它那一块（主体区域暂时允许往上多画这么高）。
                    pane.classList.add('pane-swipe-peer'); pane.style.top = -tabsHeight + 'px'; pane.style.height = box.height + tabsHeight + 'px';
                    if (tabsHeight) { body.style.overflow = 'visible'; body.style.clipPath = 'inset(-' + tabsHeight + 'px 0px 0px 0px)'; }
                    moved = [pane];
                }
                return moved;
            },
            leave() {
                for (const node of moved) { node.classList.remove('pane-swipe-peer'); node.style.top = ''; node.style.height = ''; }
                body.style.overflow = ''; body.style.clipPath = ''; moved = [];
            },
            // 离开备忘录前要先保存，这时 switchPane 给的是 Promise；没换成（保存失败等）就告诉滑动那边“没换成”。
            // 滑到位之前别处已经换了页面（比如点了底部导航）：以那一次为准，这一次不算。
            commit() { if (current() !== origin) return false; const result = window.MobileChronicle.switchPane(name); return result && typeof result.then === 'function' ? result.then(() => current() === name) : current() === name; }
        };
    }
    const swipe = window.ChroniclePaneSwipe.attach({
        root: host,
        rest: () => group(current()).filter(shown),
        order, current,
        // 日历页先翻月；翻不了（已经是本月还往后）再换页。
        target: direction => (current() === 'calendar' && window.MobileChronicle?.monthSlide?.(direction)) || pageTarget(direction),
        ready: () => Boolean(window.MobileChronicle),
        busy: () => document.body.classList.contains('keyboard-open') || Boolean(document.querySelector(LAYERS)),
        edge: 24,           // 离屏幕左右边缘这么近的起手不算（系统返回手势）
        touch: true, wheel: false, mouse: false,
    });
    window.MobilePaneSwipe = { order: swipe.order, neighbour: swipe.neighbour, sliding: swipe.sliding, flush: swipe.flush };
})();
