/* 左右拖动，切换到相邻的页面。手机和电脑共用这一份：各端只说明“页面在哪、怎么切换、什么时候不该切”
 * （手机 mobile/www/js/pane-swipe.js，电脑 scripts/pane-swipe.js）。
 *
 * 认三种手势：
 *   · 触摸屏上手指横滑（手机；带触摸屏的电脑）；
 *   · 鼠标按住左右拖动（电脑）；
 *   · 触控板两指左右轻扫、鼠标的横向滚轮、按住 Shift 滚动普通滚轮（电脑）——在页面里它们都是横向的滚轮事件。
 * 规则两端相同：
 *   · 只认明显的横向：横向位移要明显大于纵向，竖着滚动不受影响；
 *   · 输入框里、能横向滚动或自己要用横向手势的地方（页签行、时间条等）不抢；
 *   · 开着弹层、整屏页、菜单、键盘，或正在拖动排序时不切换（各端的 busy() 判断）；
 *   · 拖动途中，当前页面和旁边那一页一起跟着手走（一比一），像翻相册；松手时够远（或够快）就顺势滑到位，
 *     否则滑回原位；已经是第一页 / 最后一页时再往外只有一点阻尼，松手弹回。
 *   · 页面里面还有可以左右翻的东西时（日历的上一月 / 下一月），各端用 target() 先把手势交给它。
 * 只读取位置，不拦截滚动：点按、长按、竖向滚动都照旧。切换本身交给各端原有的函数（离开备忘录前先保存等规则不变）。
 *
 * 动画只改 transform（合成层上移动，不重排），松手后的滑动用同一条减速曲线、时长按剩下的距离和手的速度算，
 * 所以跟手和收尾是连着的一个动作，不会先停一下再另起一段动画。 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChroniclePaneSwipe = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const LOCK = 10;            // 移动超过这么多才判断方向
    const RATIO = 1.6;          // 横向位移至少是纵向的这么多倍才算横滑
    const FAR = 0.18, MIN_FAR = 64;          // 慢慢拖：超过页面宽度的 18%（至少 64px）
    const FLICK = 36, FLICK_SPEED = 0.45;    // 快速一划：至少 36px 且每毫秒 0.45px 以上
    const DAMP = 0.22, DAMP_MAX = 56;        // 没有相邻页面时的阻尼
    const SLIDE_MIN = 160, SLIDE_MAX = 340;  // 松手后滑到位的时长范围（毫秒）
    const BACK_MIN = 140, BACK_MAX = 260;    // 滑回原位的时长范围
    const EASE = 'cubic-bezier(.2,.8,.2,1)'; // 减速
    const WHEEL_FAR = 80;       // 滚轮：横向累计滚过这么多就切换（松手后的惯性也算，轻轻一扫就够）
    const WHEEL_GAP = 140;      // 滚轮事件隔这么久没来，上一次轻扫就算结束
    const WHEEL_CALM = 0.3;     // 速度落到这一次最快时的三成以下，算“慢下来了”
    const WHEEL_REARM = 8, WHEEL_REST = 280; // 慢下来之后又连着加快（每下至少 8px），且离上一次结束至少 280ms：是手指又扫了一次
    // 这些地方自己要用横向手势，或者在里面滑动本来就不是想翻页。
    const BLOCK = 'input,textarea,select,[contenteditable=""],[contenteditable="true"],.ut-ribbon-wrap,.ut-ribbon,.ut-strip,.ut-loupe,[data-no-pane-swipe]';

    /**
     * 把一串滚轮事件认成一次次“横向轻扫”。只做计算，不碰页面。
     * 触控板扫一下，页面收到的是连续几十个滚轮事件：手指移动时一段，松手后惯性再滑一段（越来越慢），中间没有“开始 / 结束”的标记。
     * 这里按间隔和快慢把它们分成一次次手势，每次手势最多给出一次“切换”：
     *   · 隔了 WHEEL_GAP 没有事件，下一个事件是新的一次；
     *   · 上一次已经结束（切换过，或判成竖向滚动），惯性还没停，速度先慢下来又连着加快：手指又扫了一次，也是新的一次。
     * push(dx, dy, time) 返回 { type, begin, offset, direction }：
     *   begin      这一下是不是新一次手势的第一下（调用方据此检查起手的位置能不能翻页）；
     *   type idle  还看不出方向，或这一次不归我们管（竖向为主、已经切换过、被 ignore()）；
     *        track 横向轻扫进行中，offset 是累计的横向滚动量（> 0 是向右滚，内容向左走）；
     *        fire  够远了：direction 1 是往后一页（向右滚），-1 是往前一页；offset 同上。
     */
    function wheelTracker() {
        let run = null;
        const finish = time => { run.mode = 'done'; run.doneAt = time; };
        function push(dx, dy, time) {
            const size = Math.abs(dx) + Math.abs(dy);
            let begin = !run || time - run.last > WHEEL_GAP;
            if (!begin) {
                if (size > run.peak) run.peak = size;
                if (size <= Math.max(2, run.peak * WHEEL_CALM)) run.calm = true;
                run.rise = size > run.prev + 1 ? run.rise + 1 : 0;
                if (run.mode === 'done' && run.calm && run.rise >= 2 && size >= WHEEL_REARM && time - run.doneAt >= WHEEL_REST) begin = true;
            }
            if (begin) run = { mode: 'pending', ax: 0, ay: 0, acc: 0, peak: size, calm: false, rise: 0, doneAt: 0 };
            run.prev = size; run.last = time;
            if (run.mode === 'done') return { type: 'idle', begin };
            if (run.mode === 'pending') {
                run.ax += dx; run.ay += dy;
                const x = Math.abs(run.ax), y = Math.abs(run.ay);
                if (x < LOCK && y < LOCK) return { type: 'idle', begin };
                // 竖向为主：这是在滚动列表，这一次不再管。
                if (x < y * RATIO) { finish(time); return { type: 'idle', begin }; }
                run.mode = 'track'; run.acc = run.ax;
            } else run.acc += dx;
            if (Math.abs(run.acc) >= WHEEL_FAR) { finish(time); return { type: 'fire', begin, offset: run.acc, direction: run.acc > 0 ? 1 : -1 }; }
            return { type: 'track', begin, offset: run.acc };
        }
        /** 这一次手势不归我们管了（起手的位置不能翻页、中途停住等）：之后的事件一律 idle，直到下一次手势。 */
        function ignore(time) { if (run && run.mode !== 'done') finish(typeof time === 'number' ? time : run.last); }
        return { push, ignore, tracking: () => Boolean(run && run.mode === 'track') };
    }

    /**
     * 在页面上接上拖动切换。options：
     *   root()        页面容器：手势要从它里面起手；
     *   target(direction, origin)
     *                 往这个方向（1 是往后：内容向左走；-1 是往前）拖，要换成什么。origin 是起手处的元素。
     *                 没有可换的返回 null；有就返回一个对象：
     *                   key      这个目标的名字（只为了看日志、写测试时认得出是哪一个）；
     *                   width    滑动的距离（一般是容器的宽度）；
     *                   from     现在显示着、要滑走的元素（数组）；
     *                   enter()  把要滑进来的东西显示出来、摆到它最后该在的位置，返回这些元素（数组）；
     *                   leave(committed)  收尾：没换成（committed 为 false）时把 enter() 做的事撤掉；换成了就只清掉临时的摆放；
     *                   commit() 真正切换（可以返回 Promise）；返回 false（或 Promise 给出 false）表示没换成。
     *   order() / current()
     *                 各页的名字（按导航里的先后）和当前页的名字：只用来对外提供 neighbour()；
     *   ready()       现在能不能切换（可省略）；busy() 有弹层、键盘等，页面被盖住或正忙：不切换；
     *   rest()        没有可换的目标时（已经是第一页 / 最后一页）跟着做一点阻尼的元素，一般是当前这一页；
     *   block         额外的“不翻页”选择器（可省略）；mouseBlock 只对鼠标按住拖动生效的“不翻页”选择器
     *                 （那些地方按住拖动是在做别的事，比如移动窗口）；
     *   textBlock     阅读区的选择器：鼠标按在这些区域里的文字上，拖动是选文字；按在文字旁边的空白处照样拖动换页；
     *   edge          手指起手离屏幕左右边缘这么近的不算（手机上留给系统的“返回”手势；默认 0）；
     *   touch / wheel / mouse  要不要认手指横滑 / 滚轮轻扫 / 鼠标按住拖动（默认认手指，其余不认）。
     * 返回 { order, neighbour, sliding, flush, detach }。
     */
    function attach(options) {
        const doc = options.document || document, win = doc.defaultView || window;
        const edge = options.edge || 0, block = options.block ? BLOCK + ',' + options.block : BLOCK;
        const order = () => (options.order && options.order()) || [];
        const busy = () => Boolean(options.busy && options.busy());
        const ready = () => !options.ready || Boolean(options.ready());
        const reduced = () => Boolean(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
        const now = () => (win.performance && win.performance.now ? win.performance.now() : Date.now());

        /** 起手处往上到页面容器之间，有没有能横向滚动的区域（页签行、设备切换、标签行等）。 */
        function scrollsSideways(node, stop) {
            for (let el = node; el && el !== stop && el.nodeType === 1; el = el.parentElement) {
                if (el.scrollWidth > el.clientWidth + 4) { const x = win.getComputedStyle(el).overflowX; if (x === 'auto' || x === 'scroll') return true; }
            }
            return false;
        }
        /** 从 target 起手能不能翻页；能的话返回页面容器。 */
        function startRoot(target) {
            const container = options.root();
            if (!container || !target || target.nodeType !== 1 || !container.contains(target)) return null;
            if (target.closest(block) || scrollsSideways(target, container) || busy()) return null;
            return container;
        }
        /** 相邻的页面：dx < 0（内容向左走：手指向左滑、滚轮向右滚）是下一页，dx > 0 是上一页；没有就是 undefined。 */
        function neighbour(dx) { const list = order(), index = list.indexOf(options.current ? options.current() : undefined); return index < 0 ? undefined : list[index + (dx < 0 ? 1 : -1)]; }

        // ---------- 一次滑动：两页一起移动 ----------
        // slide：{ origin, direction, target, from, to, width, x, settling, animations, done }
        //   x 是内容现在的横向位移（< 0 向左）。from 在 x，to 在 x + direction × width。
        let slide = null, committing = false;
        // 滚轮那一套的状态（放在前面：手指、鼠标开始拖动时要能把它停掉）。
        const tracker = wheelTracker();
        let wheeling = false, wheelTimer = 0, wheelOrigin = null;
        const place = (nodes, x) => { for (const node of nodes) node.style.transform = 'translate3d(' + x.toFixed(1) + 'px,0,0)'; };
        /** 页面切换原有的淡入动画（shared/motion.css 的 chroniclePage*）：正在播的话会盖住跟手的位移，停掉。 */
        function quiet(node) {
            if (typeof node.getAnimations !== 'function') return;
            for (const animation of node.getAnimations()) { if (/^chroniclePage/.test(animation.animationName || '')) { try { animation.cancel(); } catch (_) {} } }
        }
        const hold = nodes => { for (const node of nodes) { quiet(node); node.style.willChange = 'transform'; node.style.transition = 'none'; } };
        const free = nodes => { for (const node of nodes) { node.style.transform = ''; node.style.willChange = ''; node.style.transition = ''; } };
        const marks = on => { doc.documentElement.classList.toggle('pane-sliding', on); if (doc.body) doc.body.classList.toggle('pane-swiping', on); };

        /** 换到（或换掉）要滑进来的那一页。direction 为 0 表示不要了。 */
        function aim(direction) {
            if (slide.direction === direction) return;
            if (slide.target) { free(slide.to); if (slide.entered) { try { slide.target.leave(false); } catch (_) {} } }
            slide.direction = direction; slide.target = null; slide.to = []; slide.entered = false;
            // 同一次拖动里换了方向：先滑走的那一页可能换了一组元素（比如从“翻月”换成“换页”），把原来那组放回原位。
            const before = slide.from;
            const target = direction && options.target && ready() && !busy() ? options.target(direction, slide.origin) : null;
            const from = target && target.from && target.from.length ? target.from : slide.rest;
            if (before !== from) { free(before.filter(node => !from.includes(node))); hold(from); slide.from = from; }
            if (!target) return;
            slide.target = target; slide.width = Math.max(1, target.width || 0);
            // 系统减弱动态效果时不跟手、不滑动：旁边那一页不提前显示，松手后直接切换。
            if (reduced()) return;
            let to = [];
            try { to = target.enter() || []; } catch (_) { to = []; }
            slide.to = to; slide.entered = true;
            hold(to);
        }
        /** 开始一次滑动。rest：没有相邻页面时跟着做阻尼的元素；byWheel：是不是滚轮发起的。 */
        function begin(origin, rest, byWheel) {
            // 手指或鼠标接手时，滚轮那一次轻扫到此为止（不然后面的惯性还会接着推页面）。
            if (!byWheel && wheeling) { tracker.ignore(); win.clearTimeout(wheelTimer); wheelTimer = 0; wheeling = false; wheelOrigin = null; }
            flush();
            if (committing) return false;
            slide = { origin, rest: rest || [], direction: 0, target: null, entered: false, from: rest || [], to: [], width: 1, x: 0, settling: false, animations: [], done: null };
            hold(slide.from); marks(true);
            return true;
        }
        /** 跟手：dx 是手的横向位移（< 0 向左）。 */
        function drag(dx) {
            if (!slide || slide.settling) return;
            aim(dx < 0 ? 1 : dx > 0 ? -1 : slide.direction);
            if (slide.target) slide.x = Math.max(-slide.width, Math.min(slide.width, dx));
            else slide.x = Math.max(-DAMP_MAX, Math.min(DAMP_MAX, dx * DAMP));
            if (reduced()) return;
            place(slide.from, slide.x);
            if (slide.target) place(slide.to, slide.x + slide.direction * slide.width);
        }
        /** 把两页从现在的位置滑到 x（毫秒 duration），结束后调用 done。 */
        function glide(x, duration, done) {
            const state = slide; state.settling = true; state.done = done;
            const moves = [[state.from, state.x, x]];
            if (state.target) moves.push([state.to, state.x + state.direction * state.width, x + state.direction * state.width]);
            state.x = x;
            const instant = reduced() || duration <= 0 || moves.every(move => Math.abs(move[1] - move[2]) < 0.5);
            for (const [nodes, , end] of moves) place(nodes, end);
            if (instant) { finishGlide(state); return; }
            let pending = 0;
            const settle = () => { if (--pending <= 0) finishGlide(state); };
            for (const [nodes, start, end] of moves) for (const node of nodes) {
                if (typeof node.animate !== 'function') continue;
                const animation = node.animate([{ transform: 'translate3d(' + start.toFixed(1) + 'px,0,0)' }, { transform: 'translate3d(' + end.toFixed(1) + 'px,0,0)' }], { duration, easing: EASE });
                state.animations.push(animation); pending++;
                animation.finished.then(settle, () => {});
            }
            if (!pending) finishGlide(state);
        }
        function finishGlide(state) {
            if (slide !== state || !state.done) return;
            const done = state.done; state.done = null;
            for (const animation of state.animations.splice(0)) { try { animation.cancel(); } catch (_) {} }
            done();
        }
        /** 松手：commit 为 true 时滑到位并切换，否则滑回原位。speed 是松手时的速度（px/ms，可省略）。 */
        function release(commit, speed) {
            if (!slide || slide.settling) return;
            const state = slide;
            if (commit && state.target && !busy() && ready()) {
                const remaining = state.width - Math.abs(state.x), pace = Math.max(Math.abs(speed || 0), state.width / 280);
                glide(-state.direction * state.width, Math.max(SLIDE_MIN, Math.min(SLIDE_MAX, remaining / pace)), () => conclude(state, true));
            } else glide(0, Math.max(BACK_MIN, Math.min(BACK_MAX, Math.abs(state.x) * 1.2)), () => conclude(state, false));
        }
        /** 收尾。换成了：先真正切换，再撤掉临时摆放，新页面原有的进场动画不再播（它已经滑进来了）。 */
        function conclude(state, commit) {
            const { target, from, to, entered } = state;
            const clear = committed => {
                free(from); free(to);
                if (target && entered) { try { target.leave(committed); } catch (_) {} }
                if (slide === state) slide = null;
                marks(false);
                if (!committed) return;
                // 新页面已经滑到位了：切换时原有的淡入不再播。
                for (const node of to) quiet(node);
                // 键盘焦点还留在滑走的那一页里的话放开，免得停在看不见的地方。
                const focused = doc.activeElement;
                if (focused && typeof focused.blur === 'function' && from.some(node => node.contains(focused))) focused.blur();
            };
            if (!commit || !target) { clear(false); return; }
            let result;
            try { result = target.commit(); } catch (error) { clear(false); throw error; }
            if (result && typeof result.then === 'function') {
                // 切换要等一下（比如离开备忘录前先保存）：两页留在滑完的位置，等结果出来再收尾。
                committing = true;
                result.then(value => value !== false, () => false).then(ok => { committing = false; clear(ok); });
            } else clear(result !== false);
        }
        /** 正在滑到位的，立刻到位（紧接着又来了一次手势时用）。 */
        function flush() { if (slide && slide.settling) finishGlide(slide); else if (slide) { const state = slide; state.settling = true; conclude(state, false); } }
        /** 放弃这一次：滑回原位。 */
        function abandon() { if (slide && !slide.settling) release(false, 0); }
        const far = () => Boolean(slide && slide.target) && Math.abs(slide.x) >= Math.max(MIN_FAR, slide.width * FAR);
        const selecting = () => String(win.getSelection ? win.getSelection() : '').length > 0;

        // ---------- 手指横滑 ----------
        let touch = null;
        function touchCancel() { if (!touch) return; const locked = touch.locked; touch = null; if (locked) abandon(); }
        function touchStart(event) {
            if (touch && touch.locked) abandon();
            touch = null;
            if (event.touches.length !== 1) return;
            const point = event.touches[0], target = event.target;
            if (point.clientX < edge || point.clientX > win.innerWidth - edge) return;
            if (!startRoot(target)) return;
            touch = { id: point.identifier, x: point.clientX, y: point.clientY, time: event.timeStamp, origin: target, locked: false, dx: 0, lastX: point.clientX, lastTime: event.timeStamp, speed: 0 };
        }
        function touchMove(event) {
            if (!touch) return;
            const point = Array.from(event.touches).find(item => item.identifier === touch.id);
            if (!point || event.touches.length !== 1) { touchCancel(); return; }
            const dx = point.clientX - touch.x, dy = point.clientY - touch.y;
            if (!touch.locked) {
                if (Math.abs(dx) < LOCK && Math.abs(dy) < LOCK) return;
                // 竖向为主：这是在滚动列表，这一次触摸不再管。
                if (Math.abs(dx) < Math.abs(dy) * RATIO) { touch = null; return; }
                if (busy() || !begin(touch.origin, options.rest ? options.rest() : [])) { touch = null; return; }
                touch.locked = true;
            }
            const elapsed = event.timeStamp - touch.lastTime;
            if (elapsed > 0) { touch.speed = touch.speed * 0.3 + (point.clientX - touch.lastX) / elapsed * 0.7; touch.lastX = point.clientX; touch.lastTime = event.timeStamp; }
            touch.dx = dx;
            drag(dx);
        }
        function touchEnd(event) {
            if (!touch) return;
            const state = touch; touch = null;
            if (!state.locked) return;
            const elapsed = Math.max(1, event.timeStamp - state.time);
            const flick = Math.abs(state.dx) >= FLICK && Math.abs(state.dx) / elapsed >= FLICK_SPEED;
            release((far() || flick) && !selecting(), state.speed);
        }

        // ---------- 鼠标按住拖动 ----------
        let mouse = null, swallow = 0;
        // 按在滚动条上（占位置的那种：Windows、接了鼠标的 Mac）是在拖滚动条。行内元素没有 clientWidth，不算。
        const onScrollbar = event => {
            const el = event.target;
            if (!el || el.nodeType !== 1 || !el.clientWidth || !el.clientHeight) return false;
            return (el.offsetWidth - el.clientWidth > 4 && event.offsetX >= el.clientWidth) || (el.offsetHeight - el.clientHeight > 4 && event.offsetY >= el.clientHeight);
        };
        const mouseBlock = options.mouseBlock || '', textBlock = options.textBlock || '';
        /** 鼠标是不是按在文字上（字的范围以内，不是行尾、段落之间或文字旁边的空白）。 */
        function onText(event) {
            const x = event.clientX, y = event.clientY;
            let node = null, offset = 0;
            try {
                if (doc.caretPositionFromPoint) { const position = doc.caretPositionFromPoint(x, y); if (position) { node = position.offsetNode; offset = position.offset; } }
                else if (doc.caretRangeFromPoint) { const range = doc.caretRangeFromPoint(x, y); if (range) { node = range.startContainer; offset = range.startOffset; } }
            } catch (_) { return false; }
            if (!node || node.nodeType !== 3) return false;
            const range = doc.createRange();
            // 光标落在两个字之间：前一个字、后一个字，按在哪一个的方框里都算。
            for (const [from, to] of [[offset - 1, offset], [offset, offset + 1]]) {
                if (from < 0 || to > node.length) continue;
                range.setStart(node, from); range.setEnd(node, to);
                for (const rect of range.getClientRects()) if (rect.width && x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top && y <= rect.bottom) return true;
            }
            return false;
        }
        function unselect() { try { const selection = win.getSelection && win.getSelection(); if (selection && selection.rangeCount && !selection.isCollapsed) selection.removeAllRanges(); } catch (_) {} }
        function mouseDown(event) {
            if (mouse && mouse.locked) abandon();
            mouse = null;
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            // 触摸屏上的手指也会补发鼠标事件：手指那一套已经在管了。
            if (touch || (event.sourceCapabilities && event.sourceCapabilities.firesTouchEvents)) return;
            if (onScrollbar(event) || !startRoot(event.target)) return;
            // 这些地方按住拖动是在做别的事（各端在 mouseBlock 里列出）；阅读区里按在文字上是要选文字。
            if (mouseBlock && event.target.closest(mouseBlock)) return;
            if (textBlock && event.target.closest(textBlock) && onText(event)) return;
            mouse = { x: event.clientX, y: event.clientY, time: event.timeStamp, origin: event.target, locked: false, dx: 0, lastX: event.clientX, lastTime: event.timeStamp, speed: 0 };
        }
        function mouseMove(event) {
            if (!mouse) return;
            if (!(event.buttons & 1)) { mouseUp(event); return; }
            const dx = event.clientX - mouse.x, dy = event.clientY - mouse.y;
            if (!mouse.locked) {
                if (Math.abs(dx) < LOCK && Math.abs(dy) < LOCK) return;
                if (Math.abs(dx) < Math.abs(dy) * RATIO) { mouse = null; return; }
                if (busy() || !begin(mouse.origin, options.rest ? options.rest() : [])) { mouse = null; return; }
                mouse.locked = true;
                // 拖动翻页时不选中文字：拖动期间不再选（样式里 user-select: none），刚拖出来的那一点选区清掉。
                doc.documentElement.classList.add('pane-dragging');
            }
            unselect();
            const elapsed = event.timeStamp - mouse.lastTime;
            if (elapsed > 0) { mouse.speed = mouse.speed * 0.3 + (event.clientX - mouse.lastX) / elapsed * 0.7; mouse.lastX = event.clientX; mouse.lastTime = event.timeStamp; }
            mouse.dx = dx;
            drag(dx);
        }
        function mouseUp(event) {
            if (!mouse) return;
            const state = mouse; mouse = null;
            if (!state.locked) return;
            doc.documentElement.classList.remove('pane-dragging');
            // 拖动结束时松开鼠标，浏览器还会补一个 click：这一下不算点击。
            swallow = now() + 350;
            const elapsed = Math.max(1, event.timeStamp - state.time);
            const flick = Math.abs(state.dx) >= FLICK && Math.abs(state.dx) / elapsed >= FLICK_SPEED;
            release(far() || flick, state.speed);
        }
        /** 按在链接、图片上拖动，浏览器会把它“拖起来”（之后不再有鼠标事件）：起手处能翻页时不让它拖，页面才拖得动。 */
        function dragStart(event) { if (mouse) event.preventDefault(); }
        function mouseAbort() {
            if (!mouse) return;
            const locked = mouse.locked; mouse = null;
            if (locked) { doc.documentElement.classList.remove('pane-dragging'); abandon(); }
        }
        function clickCapture(event) {
            if (!swallow) return;
            const active = now() <= swallow; swallow = 0;
            if (active) { event.stopPropagation(); event.preventDefault(); }
        }

        // ---------- 触控板 / 鼠标的横向滚轮 ----------
        /** 这一次轻扫到此为止：没滑够的滑回原位。 */
        function wheelDrop() {
            win.clearTimeout(wheelTimer); wheelTimer = 0;
            if (wheeling) { wheeling = false; abandon(); }
        }
        function wheel(event) {
            // 触控板的双指捏合在页面里也是滚轮事件（带 ctrlKey），那是缩放，不是轻扫。
            if (event.ctrlKey) return;
            const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
            let dx = event.deltaX * unit, dy = event.deltaY * unit;
            // 没有横向滚轮的鼠标：按住 Shift 滚动就是横向滚动。有的系统已经把它换算成横向位移，有的仍给竖向位移、只带着 Shift。
            if (event.shiftKey && !dx) { dx = dy; dy = 0; }
            const step = tracker.push(dx, dy, event.timeStamp);
            if (step.begin) {
                wheelDrop();
                // 别处已经用掉的滚轮（比如时间条的缩放）、起手的位置不能翻页、正在按着鼠标拖：这一次轻扫都不管。
                if (event.defaultPrevented || mouse || touch || !startRoot(event.target)) { tracker.ignore(event.timeStamp); return; }
                wheelOrigin = event.target;
            }
            if (step.type === 'idle' || !wheelOrigin) return;
            if (!wheeling) {
                if (busy() || !begin(wheelOrigin, options.rest ? options.rest() : [], true)) { tracker.ignore(event.timeStamp); wheelOrigin = null; return; }
                wheeling = true;
            }
            // 滚轮向右滚（offset > 0）是内容向左走，和手指向左滑一样：换算成“手的位移”。
            drag(-step.offset);
            if (step.type === 'track') {
                // 没有滑够就停住了（事件不再来）：滑回原位。
                win.clearTimeout(wheelTimer); wheelTimer = win.setTimeout(() => { tracker.ignore(); wheelDrop(); }, WHEEL_GAP + 40);
                return;
            }
            win.clearTimeout(wheelTimer); wheelTimer = 0; wheeling = false; wheelOrigin = null;
            release(true, 0);
        }

        const passive = { passive: true }, listeners = [];
        const listen = (target, type, handler, setting) => { target.addEventListener(type, handler, setting); listeners.push([target, type, handler, setting]); };
        if (options.touch !== false) { listen(doc, 'touchstart', touchStart, passive); listen(doc, 'touchmove', touchMove, passive); listen(doc, 'touchend', touchEnd, passive); listen(doc, 'touchcancel', touchCancel, passive); }
        if (options.mouse) {
            listen(doc, 'mousedown', mouseDown, passive); listen(doc, 'mousemove', mouseMove, passive); listen(doc, 'mouseup', mouseUp, passive);
            listen(doc, 'dragstart', dragStart, false);
            // 窗口失去焦点（切到别的程序）：这一次不算。
            listen(win, 'blur', mouseAbort, passive);
            listen(doc, 'click', clickCapture, true);
        }
        if (options.wheel) listen(doc, 'wheel', wheel, passive);
        function detach() {
            for (const [target, type, handler, setting] of listeners.splice(0)) target.removeEventListener(type, handler, setting);
            touch = null; mouse = null; tracker.ignore(); win.clearTimeout(wheelTimer); wheeling = false;
            doc.documentElement.classList.remove('pane-dragging');
            if (slide) { const state = slide; state.done = null; state.settling = true; for (const animation of state.animations.splice(0)) { try { animation.cancel(); } catch (_) {} } conclude(state, false); }
        }
        return { order, neighbour, sliding: () => Boolean(slide) || committing, flush, detach };
    }

    return { attach, wheelTracker, BLOCK, WHEEL_FAR, WHEEL_GAP };
});
