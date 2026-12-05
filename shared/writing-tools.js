/* 正文工具条：日记和备忘录的编辑页共用同一套（电脑与手机也共用这一份代码）。
 * 触屏（variant: 'touch'，没有 Tab 键）：一排按钮“缩进 减少缩进 表情 图片 拍照”，贴在正文下方，
 *   只在编辑正文时出现；点按不抢走正文的焦点，键盘不会收起。
 * 电脑（variant: 'desktop'）：左边一句键盘提示，右边“＋ 图片”“☺ 表情”。
 * 这里只管界面和按钮接线：缩进走 ChronicleTextIndent；表情按钮交给调用方去接 ChronicleEmojiPicker；
 * 选好的图片交回调用方（options.onImages），怎么存、插到哪里由各自的编辑页决定。 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleWritingTools = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const T = (text, params, context) => {
        let api = root.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text);
    };

    /**
     * options：
     *   variant            'touch' | 'desktop'（默认 desktop）
     *   textarea()         缩进要作用的文本框；现在不能编辑时返回 null
     *   onImages(files, { camera })   选好图片或拍完照
     *   images             false 时不放“图片”“拍照”（这台设备没有附件库）
     *   camera             false 时不放“拍照”（只有触屏有这个按钮）
     *   ids                各元素的 id：{ root, hint, indent, outdent, emoji, image, camera, imageInput, cameraInput }
     *   className          额外的类名（旧选择器、测试用）
     *   document
     */
    function create(options = {}) {
        const doc = options.document || root.document, win = doc.defaultView || root;
        const touch = options.variant === 'touch', ids = options.ids || {}, withImages = options.images !== false;
        const make = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
        const element = make('div', 'writing-tools ' + (touch ? 'is-touch' : 'is-desktop') + (options.className ? ' ' + options.className : ''));
        if (ids.root) element.id = ids.root;
        element.setAttribute('role', 'toolbar'); element.setAttribute('aria-label', T('正文工具'));
        const controls = [];
        function tool(text, label, id, onClick) {
            const control = make('button', 'writing-tool', text);
            control.type = 'button'; if (id) control.id = id;
            control.setAttribute('aria-label', label); if (!touch) control.title = label;
            control.addEventListener('click', onClick);
            // 触屏：按下时不让焦点离开正文，键盘留在原处。
            if (touch) for (const name of ['pointerdown', 'mousedown']) control.addEventListener(name, event => event.preventDefault());
            controls.push(control); return control;
        }
        function picker(camera, id) {
            const input = make('input'); input.type = 'file'; input.accept = 'image/*'; input.hidden = true; if (id) input.id = id;
            if (camera) input.setAttribute('capture', 'environment'); else input.multiple = true;
            input.addEventListener('change', () => { const files = [...(input.files || [])]; input.value = ''; if (files.length && options.onImages) options.onImages(files, { camera }); });
            return input;
        }
        function indent(outdent) {
            const area = options.textarea ? options.textarea() : null;
            if (!area || area.readOnly || area.disabled) return;
            if (doc.activeElement !== area) area.focus({ preventScroll: true });
            if (root.ChronicleTextIndent) root.ChronicleTextIndent.apply(area, { outdent });
        }
        const imageInput = withImages ? picker(false, ids.imageInput) : null;
        const cameraInput = withImages && touch && options.camera !== false ? picker(true, ids.cameraInput) : null;
        let hint = null, indentButton = null, outdentButton = null, emoji, imageButton = null, cameraButton = null;
        if (touch) {
            indentButton = tool(T('缩进'), T('增加缩进'), ids.indent, () => indent(false)); indentButton.dataset.outdent = 'false';
            outdentButton = tool(T('减少缩进'), T('减少缩进'), ids.outdent, () => indent(true)); outdentButton.dataset.outdent = 'true';
            emoji = tool(T('表情'), T('插入表情'), ids.emoji, () => {});
            element.append(indentButton, outdentButton, emoji);
            if (imageInput) { imageButton = tool(T('图片'), T('在光标处插入图片'), ids.image, () => imageInput.click()); element.append(imageButton); }
            if (cameraInput) { cameraButton = tool(T('拍照'), T('拍照并插入正文'), ids.camera, () => cameraInput.click()); element.append(cameraButton); }
            if (imageInput) element.append(imageInput); if (cameraInput) element.append(cameraInput);
        } else {
            hint = make('small', 'writing-tools-hint', T('Tab 缩进 · Shift+Tab 取消缩进 · Esc 后按 Tab 移至下一项')); if (ids.hint) hint.id = ids.hint;
            const actions = make('span', 'writing-tools-actions');
            if (imageInput) { imageButton = tool(T('＋ 图片'), T('在光标处插入图片（也可以直接粘贴或拖入正文）'), ids.image, () => imageInput.click()); actions.append(imageButton, imageInput); }
            emoji = tool(T('☺ 表情'), T('插入表情'), ids.emoji, () => {});
            actions.append(emoji); element.append(hint, actions);
        }
        /**
         * 触屏上这一行只在编辑正文时出现：正文（isWriting 判断）有焦点，或者正在点这一行、表情面板。
         * scope 是监听焦点变化的范围（元素或 document）；返回取消监听的函数。
         */
        function trackFocus(scope, isWriting) {
            const sync = () => win.setTimeout(() => {
                const current = doc.activeElement;
                const tooling = Boolean(current && (element.contains(current) || (current.closest && current.closest('.chronicle-emoji-picker'))));
                element.classList.toggle('is-active', tooling || Boolean(current && isWriting(current)));
            }, 0);
            scope.addEventListener('focusin', sync); scope.addEventListener('focusout', sync); sync();
            return () => { scope.removeEventListener('focusin', sync); scope.removeEventListener('focusout', sync); };
        }
        return {
            element, hint, emoji, imageButton, cameraButton, indentButton, outdentButton, controls, trackFocus,
            setDisabled(value) { for (const control of controls) control.disabled = Boolean(value); },
            setImagesDisabled(value) { for (const control of [imageButton, cameraButton]) if (control) control.disabled = Boolean(value); }
        };
    }
    return { create };
});
