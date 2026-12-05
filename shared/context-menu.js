/* 右键 / 长按菜单：日历、日记、待办、备忘录共用。只负责显示和键盘、触控操作，具体动作由调用方提供。
 * 电脑：右键（或键盘“菜单”键、Shift+F10）在指针处弹出小菜单。
 * 手机、触屏：手指按住约半秒不动弹出同一份菜单，从屏幕底部升起（拇指够得着），返回键、点空白处或“取消”关闭；
 * 长按松手不再算一次点击，按住时也不会选中文字。
 * 可选 options.drag（如备忘录卡片）：长按到时先“浮起”，这时松手弹出菜单；按住移动手指则改为拖动（调整顺序），不弹菜单。 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleContextMenu = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // 界面文字的翻译（见 shared/i18n.js）。没有语言模块的环境（如后台同步线程）按中文原文显示。
    const T = (text, params, context) => {
        let translator = typeof globalThis !== 'undefined' ? globalThis.ChronicleI18n : null;
        if (!translator && typeof require === 'function') { try { translator = require('./i18n.js'); } catch (_) { translator = null; } }
        return translator ? translator.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    const LONG_PRESS_MS = 480, MOVE_TOLERANCE = 10, DRAG_START = 8, CLICK_GUARD_MS = 700;
    let current = null, backConsumedAt = 0;
    const backLayers = [];

    function close() {
        if (!current) return;
        const { menu, backdrop, cleanup, returnFocus } = current; current = null;
        cleanup();
        // 菜单到这里已经关了（状态、监听都已收回）；节点交给 shared/motion.js 多画一小段退场动画再移除，期间点不到、读屏读不到。
        // 没有它（或系统开了“减少动态效果”）就立即移除。
        const motion = menu.ownerDocument.defaultView?.ChronicleMotion;
        for (const node of [menu, backdrop]) { if (!node) continue; if (motion?.remove) motion.remove(node); else node.remove(); }
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    }

    /**
     * 安卓返回键：各处的返回键监听先调用它。菜单开着时关掉菜单并返回 true（这次返回键到此为止）；
     * 同一次返回键里别的监听再来问，也返回 true，免得顺带把下面的编辑框也关了。
     */
    function consumeBack() {
        if (current) { close(); backConsumedAt = Date.now(); return true; }
        // 同一次返回键里，前一个监听刚关过菜单或弹层：到此为止，不再往下关。
        if (Date.now() - backConsumedAt < 400) return true;
        // 盖在最上面的其他弹层（如图片编辑）：只关最上面那一个。
        const layer = backLayers[backLayers.length - 1];
        if (layer) { backConsumedAt = Date.now(); try { layer(); } catch (_) { /* 关闭出错也算处理过这次返回键 */ } return true; }
        return false;
    }
    /**
     * 登记一个盖在最上面的弹层：打开时登记，传入“关掉它”的函数；返回值是取消登记的函数，关闭时调用。
     * 登记期间，各处的返回键监听调用 consumeBack() 时只会关掉这个弹层。
     */
    function pushBackLayer(closeLayer) {
        if (typeof closeLayer !== 'function') return () => {};
        backLayers.push(closeLayer);
        return () => { const index = backLayers.lastIndexOf(closeLayer); if (index >= 0) backLayers.splice(index, 1); };
    }

    /**
     * items：[{ label, action, danger, disabled, hint, checked }]，'-' 表示分隔线，{ heading } 是一组的小标题；空项（null/false）会被跳过。
     * 带 checked（true/false）的项是单选项：读屏念“已选中”，选中的前面打勾。
     * x、y 是视口坐标（右键位置）；菜单会收进窗口内。sheet 为 true 时从屏幕底部升起，title 写在顶部（比如所长按的那一项）。
     */
    function open({ x, y, items, label = T('操作'), title = '', target = null, sheet = false, document: doc = globalThis.document }) {
        close();
        const list = (items || []).filter(Boolean);
        if (!list.some(item => item !== '-' && !item.heading)) return null;
        const win = doc.defaultView, menu = doc.createElement('div');
        menu.className = 'chronicle-context-menu' + (sheet ? ' is-sheet' : ''); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', title ? T('{label}：{title}', { label, title }) : label); menu.tabIndex = -1;
        if (sheet && title) { const head = doc.createElement('div'); head.className = 'chronicle-context-title'; head.textContent = title; head.setAttribute('aria-hidden', 'true'); menu.append(head); }
        const buttons = [];
        let previousSeparator = true;
        const addButton = (item, className) => {
            const button = doc.createElement('button');
            const radio = typeof item.checked === 'boolean';
            button.type = 'button'; button.className = className + (item.danger ? ' is-danger' : '') + (radio ? ' is-radio' : '') + (item.checked ? ' is-checked' : '');
            button.setAttribute('role', radio ? 'menuitemradio' : 'menuitem'); if (radio) button.setAttribute('aria-checked', String(item.checked));
            button.disabled = Boolean(item.disabled); button.tabIndex = -1;
            if (radio) { const mark = doc.createElement('span'); mark.className = 'chronicle-context-check'; mark.setAttribute('aria-hidden', 'true'); mark.textContent = item.checked ? '✓' : ''; button.append(mark); }
            const text = doc.createElement('span'); text.textContent = item.label; button.append(text);
            if (item.hint) { const hint = doc.createElement('small'); hint.textContent = item.hint; button.append(hint); }
            button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); if (button.disabled) return; close(); Promise.resolve().then(() => item.action?.()).catch(() => {}); });
            menu.append(button); buttons.push(button);
        };
        for (const item of list) {
            if (item === '-') { if (!previousSeparator) { const line = doc.createElement('div'); line.className = 'chronicle-context-separator'; line.setAttribute('role', 'separator'); menu.append(line); previousSeparator = true; } continue; }
            if (item.heading) { const head = doc.createElement('div'); head.className = 'chronicle-context-heading'; head.setAttribute('role', 'presentation'); head.textContent = item.heading; menu.append(head); continue; }
            addButton(item, 'chronicle-context-item'); previousSeparator = false;
        }
        if (menu.lastElementChild?.classList.contains('chronicle-context-separator')) menu.lastElementChild.remove();
        let backdrop = null;
        if (sheet) {
            addButton({ label: T('取消') }, 'chronicle-context-item chronicle-context-cancel');
            // 底部菜单下面垫一层半透明遮罩：点遮罩只关菜单，不会点到下面的格子或卡片。
            backdrop = doc.createElement('div'); backdrop.className = 'chronicle-context-backdrop';
            const swallow = event => { event.preventDefault(); event.stopPropagation(); };
            backdrop.addEventListener('pointerdown', swallow); backdrop.addEventListener('contextmenu', swallow);
            backdrop.addEventListener('click', event => { swallow(event); close(); });
            doc.body.append(backdrop);
        }
        doc.body.append(menu);
        if (!sheet) {
            const box = menu.getBoundingClientRect(), margin = 6;
            menu.style.left = Math.max(margin, Math.min(x, win.innerWidth - box.width - margin)) + 'px';
            menu.style.top = Math.max(margin, Math.min(y, win.innerHeight - box.height - margin)) + 'px';
        }
        const enabled = () => buttons.filter(button => !button.disabled);
        const move = step => { const items = enabled(); if (!items.length) return; const index = items.indexOf(doc.activeElement); items[(index + step + items.length) % items.length].focus(); };
        const onKey = event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
            else if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
            else if (event.key === 'Home') { event.preventDefault(); enabled()[0]?.focus(); }
            else if (event.key === 'End') { event.preventDefault(); enabled().at(-1)?.focus(); }
            else if (event.key === 'Tab') { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
        };
        const outside = target => !menu.contains(target) && target !== backdrop;
        const onPointer = event => { if (outside(event.target)) close(); };
        const onContext = event => { if (outside(event.target)) close(); else event.preventDefault(); };
        const onScroll = event => { if (!sheet && outside(event.target)) close(); };
        doc.addEventListener('keydown', onKey, true); doc.addEventListener('pointerdown', onPointer, true); doc.addEventListener('contextmenu', onContext, true);
        doc.addEventListener('scroll', onScroll, true); win.addEventListener('resize', close); win.addEventListener('blur', close);
        // 安卓返回键：菜单开着时先关菜单。没有别的监听时也要有人接住，否则返回键会直接退出应用。
        let backBinding = null, backClosed = false;
        const app = win.Capacitor?.Plugins?.App;
        if (sheet && app?.addListener) Promise.resolve(app.addListener('backButton', () => { consumeBack(); })).then(binding => { if (backClosed) binding?.remove?.(); else backBinding = binding; }).catch(() => {});
        // 触屏底部菜单关掉后不把焦点送回长按的那一项（手机上会出现焦点框或滚动）。
        current = { menu, backdrop, returnFocus: sheet ? null : target || doc.activeElement, cleanup() {
            doc.removeEventListener('keydown', onKey, true); doc.removeEventListener('pointerdown', onPointer, true); doc.removeEventListener('contextmenu', onContext, true);
            doc.removeEventListener('scroll', onScroll, true); win.removeEventListener('resize', close); win.removeEventListener('blur', close);
            backClosed = true; if (backBinding) { const binding = backBinding; backBinding = null; Promise.resolve().then(() => binding.remove?.()).catch(() => {}); }
        } };
        if (!sheet) (enabled()[0] || menu).focus({ preventScroll: true });
        else menu.focus({ preventScroll: true });
        return menu;
    }

    /**
     * 在 element 上绑定右键（以及键盘上的“菜单”键、Shift+F10）和手指长按；getItems(event) 返回菜单项。
     * options.label：读屏用的菜单名；options.title：长按弹出的底部菜单顶部写的那一项（字符串或函数）。
     * options.drag：{ start(info), move(event), end(event), cancel() }。长按到时元素加上 is-lifted；之后手指移动超过
     *   几个像素就调用 start（返回 false 表示这里不能拖，仍按菜单处理），随后转发 move / end / cancel；没移动就松手则弹出菜单。
     */
    function bind(element, getItems, options = {}) {
        const resolve = value => typeof value === 'function' ? value() : value;
        const show = (event, x, y, sheet = false) => {
            const items = getItems(event);
            if (!items || !items.filter(Boolean).some(item => item !== '-')) return false;
            event.preventDefault?.(); event.stopPropagation?.();
            open({ x, y, items, sheet, label: resolve(options.label) || T('操作'), title: sheet ? String(resolve(options.title) || '') : '', target: element, document: element.ownerDocument });
            return true;
        };
        element.classList.add('has-context-menu');
        // ---- 手指长按：按住不动约半秒；移动、滚动、松手都会取消。弹出后松手不算点击。 ----
        let press = null, guardUntil = 0;
        const editable = target => target?.closest?.('input, textarea, select, [contenteditable="true"]');
        const cancel = () => { if (press) { clearTimeout(press.timer); press = null; } };
        const vibrate = () => { try { element.ownerDocument.defaultView.navigator.vibrate?.(12); } catch (_) { /* 有的系统不让网页震动 */ } };
        const openSheet = target => show({ target, pointerType: press?.type || 'touch', preventDefault() {}, stopPropagation() {} }, press ? press.x : 0, press ? press.y : 0, true);
        const fire = target => {
            if (!press || press.fired) return;
            press.fired = true; clearTimeout(press.timer); guardUntil = Date.now() + CLICK_GUARD_MS;
            // 能拖动的元素：先浮起，等松手（弹菜单）或移动（拖动）再决定。
            if (options.drag) { press.armed = true; press.target = target; element.classList.add('is-lifted'); vibrate(); return; }
            if (openSheet(target)) vibrate();
        };
        const settle = () => { element.classList.remove('is-lifted'); };
        // 拖动开始后改在整个窗口上跟踪这根手指：拖动中卡片会在列表里换位置，真实浏览器会因此收回元素上的指针捕获，
        // 不能再靠元素自己的事件。同时在文档上拦下 touchmove，页面不跟着滚。
        let dragListeners = null;
        const stopDragListeners = () => {
            if (!dragListeners) return;
            const { win, doc, move, up, lost, touch } = dragListeners; dragListeners = null;
            win.removeEventListener('pointermove', move, true); win.removeEventListener('pointerup', up, true); win.removeEventListener('pointercancel', lost, true);
            doc.removeEventListener('touchmove', touch, { capture: true });
        };
        const startDragListeners = pointerId => {
            const doc = element.ownerDocument, win = doc.defaultView;
            const move = event => { if (event.pointerId !== pointerId) return; event.preventDefault?.(); try { options.drag.move?.(event); } catch (_) { /* 单次移动出错不中断拖动 */ } };
            const up = event => { if (event.pointerId !== pointerId) return; stopDragListeners(); press = null; guardUntil = Date.now() + CLICK_GUARD_MS; try { options.drag.end?.(event); } catch (_) { /* 收尾失败不影响菜单 */ } };
            const lost = event => { if (event.pointerId !== pointerId) return; stopDragListeners(); press = null; try { options.drag.cancel?.(); } catch (_) { /* 忽略 */ } };
            const touch = event => { if (event.cancelable) event.preventDefault(); };
            win.addEventListener('pointermove', move, true); win.addEventListener('pointerup', up, true); win.addEventListener('pointercancel', lost, true);
            doc.addEventListener('touchmove', touch, { capture: true, passive: false });
            dragListeners = { win, doc, move, up, lost, touch };
        };
        const onDown = event => {
            if (event.pointerType === 'mouse' || !event.isPrimary || event.button > 0 || editable(event.target)) { cancel(); return; }
            cancel();
            const target = event.target;
            press = { id: event.pointerId, type: event.pointerType, x: event.clientX, y: event.clientY, fired: false };
            press.timer = setTimeout(() => fire(target), LONG_PRESS_MS);
        };
        const onMove = event => {
            if (!press || event.pointerId !== press.id) return;
            const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
            if (press.dragging) return; // 窗口上的监听在处理
            if (press.armed && distance > DRAG_START) {
                let started = false;
                try { started = options.drag.start?.({ x: press.x, y: press.y, pointerId: press.id, target: press.target, event }) !== false; } catch (_) { started = false; }
                if (!started) return;
                press.dragging = true; settle(); startDragListeners(press.id);
                event.preventDefault?.(); options.drag.move?.(event); return;
            }
            if (!press.fired && distance > MOVE_TOLERANCE) cancel();
        };
        const onUp = event => {
            if (!press || event.pointerId !== press.id) return;
            if (press.dragging) return; // 拖动由窗口上的监听收尾；中途丢失元素捕获也不算松手
            const current = press;
            if (current.fired) guardUntil = Date.now() + CLICK_GUARD_MS;
            cancel(); settle();
            if (current.dragging) { try { options.drag.end?.(event); } catch (_) { /* 拖动收尾失败不影响菜单 */ } return; }
            // 长按浮起后没移动就松手：现在弹出菜单。
            if (current.armed && event.type === 'pointerup') { press = { ...current }; openSheet(current.target); press = null; }
        };
        const onCancel = event => {
            if (press && press.dragging) return; // 窗口上的监听在处理
            cancel(); settle();
        };
        // 浮起或拖动时不让页面跟着滚动（触屏的 touchmove 必须非被动监听才能拦下）。
        const onTouchMove = event => { if (press && (press.armed || press.dragging) && event.cancelable) event.preventDefault(); };
        const onClick = event => { if (Date.now() < guardUntil) { guardUntil = 0; event.preventDefault(); event.stopImmediatePropagation(); } };
        const onContext = event => {
            // 输入框、正文编辑区保留系统菜单（复制、粘贴、拼写检查）。
            if (editable(event.target)) return;
            // 手指长按时系统也会发一次“右键”：由长按接管（已经弹出就只拦下，不重复弹）。
            if (press || Date.now() < guardUntil) { event.preventDefault(); event.stopPropagation(); if (press && !press.fired) fire(event.target); return; }
            // 系统的长按“右键”先到、手指按下已被取消时，同样按触屏样式从底部弹出。
            // 较旧的安卓 WebView 里这个事件不带 pointerType：按设备是否以触屏为主来判断。
            const view = element.ownerDocument.defaultView;
            const touch = event.pointerType ? (event.pointerType === 'touch' || event.pointerType === 'pen') : Boolean(view?.matchMedia?.('(hover: none)')?.matches || (view?.navigator?.maxTouchPoints > 0 && !view?.matchMedia?.('(hover: hover)')?.matches));
            show(event, event.clientX, event.clientY, touch);
        };
        const onKey = event => {
            if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
            const box = element.getBoundingClientRect(); show(event, box.left + Math.min(24, box.width / 2), box.top + Math.min(24, box.height / 2));
        };
        element.addEventListener('pointerdown', onDown); element.addEventListener('pointermove', onMove);
        element.addEventListener('pointerup', onUp); element.addEventListener('pointercancel', onCancel); element.addEventListener('lostpointercapture', onUp);
        element.addEventListener('click', onClick, true);
        element.addEventListener('contextmenu', onContext); element.addEventListener('keydown', onKey);
        if (options.drag) element.addEventListener('touchmove', onTouchMove, { passive: false });
        return () => {
            stopDragListeners(); cancel(); settle(); element.classList.remove('has-context-menu');
            element.removeEventListener('pointerdown', onDown); element.removeEventListener('pointermove', onMove);
            element.removeEventListener('pointerup', onUp); element.removeEventListener('pointercancel', onCancel); element.removeEventListener('lostpointercapture', onUp);
            element.removeEventListener('click', onClick, true);
            element.removeEventListener('contextmenu', onContext); element.removeEventListener('keydown', onKey);
            if (options.drag) element.removeEventListener('touchmove', onTouchMove);
        };
    }

    return { open, close, bind, consumeBack, pushBackLayer, isOpen: () => Boolean(current), LONG_PRESS_MS };
});
