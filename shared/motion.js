/* 动效里需要脚本配合的那一小部分：弹层、菜单关闭时的“退场”。进场和各种过渡全在 shared/motion.css，不经过这里。
 *
 * 原则：状态不延迟。关闭的代码照常立即执行——类名、内联 display 立即改掉，焦点立即还回，数据立即保存；
 * 这里只让已经关掉的元素“看起来”多留一小会儿：临时加上 is-leaving 类，由样式表里对应的退场动画画完，再去掉。
 *   · 退场期间这个元素点不到（样式里 pointer-events:none）、读屏读不到（aria-hidden）、键盘也进不去；
 *   · 期间又被重新打开，立刻取消退场；
 *   · 系统开了“减少动态效果”、页面不可见，或样式表没有给它写退场动画时，什么都不做（不加类、不多留）。
 * 约定：退场动画写在元素自己身上（里面的面板可以另有动画，但不能比它长）；以它自己的 animationend 为准，另有超时兜底。
 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleMotion = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const LEAVING = 'is-leaving', SLACK_MS = 120;
    const leaving = new WeakMap(), watchers = new WeakMap();

    /** 这时候是否应该跳过动画：系统开了“减少动态效果”，或页面不可见（后台、锁屏）。 */
    function reduced(doc = globalThis.document) {
        const win = doc && doc.defaultView;
        if (!win || doc.hidden || typeof win.matchMedia !== 'function') return true;
        return win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    /** 元素自己的退场动画：{ names, total（毫秒）}；样式表没给它写、或它其实不显示时是 null。 */
    function exitAnimation(element) {
        const style = element.ownerDocument.defaultView.getComputedStyle(element);
        if (!style || style.display === 'none' || !style.animationName || style.animationName === 'none') return null;
        const seconds = text => Math.max(0, ...String(text || '').split(',').map(part => parseFloat(part) || 0));
        const total = (seconds(style.animationDuration) + seconds(style.animationDelay)) * 1000;
        return total > 0 ? { names: style.animationName.split(',').map(name => name.trim()), total } : null;
    }

    /** 等元素自己的退场动画结束（或被打断），最迟等到它该结束之后一点；返回“不用等了”的函数。 */
    function whenEnded(element, exit, finish) {
        // 只认退场动画自己的事件：刚被打断的进场动画也会发一次 animationcancel。
        const onEnd = event => { if (event.target === element && exit.names.includes(event.animationName)) finish(); };
        const timer = setTimeout(finish, exit.total + SLACK_MS);
        element.addEventListener('animationend', onEnd); element.addEventListener('animationcancel', onEnd);
        return () => { clearTimeout(timer); element.removeEventListener('animationend', onEnd); element.removeEventListener('animationcancel', onEnd); };
    }

    /**
     * 手动播一次退场：element 已经被主人隐藏（去掉了 show 类，或内联 display 设成了 none）。
     * options.done(cancelled)：退场结束时调用一次；中途被重新打开而取消时 cancelled 为 true；根本没有退场（减少动态效果等）时立即调用。
     * options.display：内联 display 开关的弹层退场期间要保持的 display（block / flex / grid），由 watchDisplay 传入。
     * 已经在退场的元素不会重播，只多带上这次的 done。返回是否正在退场。
     */
    function leave(element, options = {}) {
        const done = typeof options.done === 'function' ? options.done : null;
        const active = element ? leaving.get(element) : null;
        if (active) { if (done) active.callbacks.push(done); return true; }
        if (!element || !element.isConnected || reduced(element.ownerDocument)) { if (done) done(false); return false; }
        const state = { callbacks: done ? [done] : [], finish: null }, hidden = element.getAttribute('aria-hidden');
        let stop = null, ended = false;
        const onFocus = event => {
            // 主人已经重新打开并把焦点放了进来：立刻取消退场。否则是键盘误入正在退场的弹层：把焦点请出去。
            if (watchers.get(element)?.shown()) state.finish(true);
            else event.target?.blur?.();
        };
        state.finish = cancelled => {
            if (ended) return;
            ended = true; stop?.(); leaving.delete(element);
            element.removeEventListener('focusin', onFocus);
            element.classList.remove(LEAVING); element.removeAttribute('data-leaving-display');
            if (hidden === null) element.removeAttribute('aria-hidden'); else element.setAttribute('aria-hidden', hidden);
            for (const callback of state.callbacks) { try { callback(Boolean(cancelled)); } catch (_) { /* 调用方的收尾出错不影响退场结束 */ } }
        };
        leaving.set(element, state);
        element.classList.add(LEAVING); element.setAttribute('aria-hidden', 'true');
        if (options.display) element.setAttribute('data-leaving-display', options.display);
        const exit = exitAnimation(element);
        if (!exit) { state.finish(false); return false; }
        element.addEventListener('focusin', onFocus);
        stop = whenEnded(element, exit, () => state.finish(false));
        return true;
    }

    /** 立刻结束 element 的退场（它又被打开了）。没有在退场时什么都不做。 */
    function cancel(element) { const state = element ? leaving.get(element) : null; if (state) state.finish(true); }

    function observe(element, attribute, shown, displayBefore) {
        if (!element || typeof MutationObserver !== 'function') return () => {};
        const known = watchers.get(element);
        if (known) return known.stop;
        // 回调在这一轮脚本跑完、画面更新之前执行：关闭的代码已经全部执行完，画面上还没有消失过。
        const observer = new MutationObserver(records => {
            if (shown()) { cancel(element); return; }
            const display = displayBefore(records[0].oldValue || '');
            if (display) leave(element, display === true ? {} : { display });
        });
        observer.observe(element, { attributes: true, attributeFilter: [attribute], attributeOldValue: true });
        const stop = () => { observer.disconnect(); watchers.delete(element); cancel(element); };
        watchers.set(element, { shown, stop });
        return stop;
    }

    /**
     * 监视一个靠类名显示的弹层（默认 show，可用 options.shownClass 改）：类名被去掉时自动退场，被加回时取消退场。
     * 同一个元素重复登记只算一次；返回取消监视的函数。
     */
    function watch(element, options = {}) {
        const name = options.shownClass || 'show';
        return observe(element, 'class', () => element.classList.contains(name), before => before.split(/\s+/).includes(name));
    }

    /** 同 watch，针对用内联 style.display = 'block' | 'flex' | 'grid' | 'none' 开关的弹层：从可见变成 none 时退场。 */
    function watchDisplay(element) {
        const visible = value => Boolean(value) && value !== 'none';
        const read = text => { const match = /(?:^|;)\s*display\s*:\s*([^;!]+)/i.exec(text); return match ? match[1].trim() : ''; };
        return observe(element, 'style', () => visible(element.style.display), before => { const value = read(before); return visible(value) ? value : ''; });
    }

    /**
     * 给即将从页面上拿掉的节点（菜单、临时弹层）播退场，结束后再真正移除；不需要动画时立即移除。
     * 退场期间它对读屏和查询“像不存在”：is-leaving、inert、aria-hidden，id 也去掉。options.done 在移除后调用。返回是否播了退场。
     */
    function remove(node, options = {}) {
        if (!node) return false;
        let stop = null, gone = false;
        const finish = () => { if (gone) return; gone = true; stop?.(); node.remove(); try { options.done?.(); } catch (_) { /* 调用方的收尾出错不影响移除 */ } };
        if (!node.isConnected || reduced(node.ownerDocument)) { finish(); return false; }
        node.classList.add(LEAVING); node.setAttribute('inert', ''); node.setAttribute('aria-hidden', 'true'); node.removeAttribute('id');
        const exit = exitAnimation(node);
        if (!exit) { finish(); return false; }
        stop = whenEnded(node, exit, finish);
        return true;
    }

    /** 同层切换的方向：按两项在导航里的先后（下标）给出 'forward'（往后面的去）或 'back'；说不清时是 ''。 */
    function direction(from, to) { return !(from >= 0) || !(to >= 0) || from === to ? '' : to > from ? 'forward' : 'back'; }

    /**
     * “刚刚被用户动过的那一项”：操作时 mark(key)，随后同一轮重画里新建的那一行用 marked(key) 得知，给自己加上只播一次的动画类；
     * 这一轮脚本结束后自动失效，所以之后保存、同步引起的重画不会再播。
     */
    let marks = null;
    function mark(key) { if (!marks) { marks = new Set(); Promise.resolve().then(() => { marks = null; }); } marks.add(String(key)); }
    function marked(key) { return Boolean(marks && marks.has(String(key))) && !reduced(); }

    return { reduced, watch, watchDisplay, leave, cancel, remove, direction, mark, marked, isLeaving: element => leaving.has(element) };
});
