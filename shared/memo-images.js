/* 备忘录里的图片：粘贴、拖入或选择图片，与文字交错排版。
 * 正文仍是一段文本：每张图片占一行，写作 ![图片](chronicle-asset:<图片编号>)，与日记的内嵌图片同一写法。
 * 图片文件放在日记共用的附件库里（按内容哈希命名，开启云同步后上传坚果云，其他设备打开时按需下载）。
 * 纯文本备忘录里含有图片时，编辑区换成“文字段 + 图片块”交替排列的所见即所得编辑；
 * 隐藏的正文文本框仍是唯一的数据来源，保存、草稿、同步都不变。 */
(function (root, factory) { const api = factory(root); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleMemoImages = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const T = (text, params, context) => (globalThis.ChronicleI18n || require('./i18n.js')).t(text, params, context);
    const ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,180}';
    const LINE = new RegExp('^!\\[(?:[^\\]\\\\\\n]|\\\\.)*\\]\\(chronicle-asset:(' + ID + ')\\)$');
    const ANY = new RegExp('!\\[(?:[^\\]\\\\\\n]|\\\\.)*\\]\\(chronicle-asset:(' + ID + ')\\)', 'g');
    const CAPTION = '图片';

    const token = id => { if (!new RegExp('^' + ID + '$').test(String(id || ''))) throw new Error(T('图片标识无效')); return '![' + CAPTION + '](chronicle-asset:' + id + ')'; };
    // ANY 是全局正则：test 会改动 lastIndex，每次用完都归零，否则下一次 matchAll 会从中间开始漏掉图片。
    const has = text => { ANY.lastIndex = 0; const found = ANY.test(String(text || '')); ANY.lastIndex = 0; return found; };
    function idsIn(text) { const ids = []; ANY.lastIndex = 0; for (const match of String(text || '').matchAll(ANY)) if (!ids.includes(match[1])) ids.push(match[1]); return ids; }
    /** 列表摘要、标题、字数、导出 TXT 时把图片写成“[图片]”。 */
    const strip = (text, replacement = '[图片]') => String(text || '').replace(ANY, replacement);
    /** 给 Markdown 预览用的附件描述（只有编号，其余信息由附件库补全）。 */
    const attachmentsFor = text => idsIn(text).map(id => ({ id, kind: 'image', mime: '', name: id, size: 0 }));

    /**
     * 拆成交替的段落：text 段的 value 为 null 表示“这里没有任何一行”，'' 表示一个空行。
     * 文字段与图片段严格交替，首尾都是文字段；parse 与 serialize 互逆，未编辑时正文逐字不变。
     */
    function parse(text) {
        const blocks = [], lines = String(text || '').split('\n');
        let pending = [];
        const flush = () => { blocks.push({ type: 'text', value: pending.length ? pending.join('\n') : null }); pending = []; };
        if (String(text || '') === '') return [{ type: 'text', value: null }];
        for (const line of lines) {
            const match = LINE.exec(line);
            if (match) { flush(); blocks.push({ type: 'image', id: match[1], line }); }
            else pending.push(line);
        }
        flush();
        return blocks;
    }
    /** 合成正文，并记下每个文字段在正文里的起点（null 段记为下一段的起点）。 */
    function serialize(blocks) {
        const parts = [], offsets = [];
        let length = 0;
        for (const block of blocks) {
            const piece = block.type === 'image' ? (block.line || token(block.id)) : block.value;
            offsets.push(piece === null ? length + (parts.length ? 1 : 0) : length + (parts.length ? 1 : 0));
            if (piece === null) continue;
            length += (parts.length ? 1 : 0) + piece.length; parts.push(piece);
        }
        return { text: parts.join('\n'), offsets };
    }

    /**
     * 可选项（日记的图文编辑也用这一套）：
     *  token(id)：新插入的图片写成什么样，缺省为备忘录的写法；
     *  labels：无障碍名称 { group, first, after, image }；
     *  readOnly()：为真时只看不改（回收站、历史版本）。
     */
    function createFlow(options) {
        const body = options.body, host = options.host, doc = body.ownerDocument, win = doc.defaultView;
        const getMedia = options.getMedia || (() => null), notice = options.notice || (() => {});
        const makeToken = typeof options.token === 'function' ? options.token : token;
        const labels = { group: T('备忘录图文正文'), first: T('备忘录正文'), after: T('备忘录正文（图片后）'), image: T('备忘录图片'), ...(options.labels || {}) };
        const isReadOnly = () => typeof options.readOnly === 'function' ? Boolean(options.readOnly()) : Boolean(options.readOnly);
        let blocks = [{ type: 'text', value: null }], active = false, writing = false, destroyed = false, focusIndex = 0, focusStart = 0, focusEnd = 0;
        const urls = new Map(), unbinders = [];
        host.classList.add('memo-flow'); host.hidden = true;
        host.setAttribute('role', 'group'); host.setAttribute('aria-label', labels.group);

        const node = (tag, cls, text) => { const el = doc.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
        const textareas = () => [...host.querySelectorAll('textarea.memo-flow-text')];
        const fit = area => { area.style.height = 'auto'; area.style.height = Math.max(area.scrollHeight, 28) + 'px'; };

        // 附件库里没有完整描述时（例如别的设备刚同步过来），只用编号下载，不覆盖已有描述。
        async function imageUrl(id) {
            if (urls.has(id)) return urls.get(id);
            const media = await getMedia(); if (!media) return '';
            const meta = (await media.metadataFor?.(id)) || { id, kind: 'image', mime: '', name: id, size: 0 };
            const url = await media.urlForAttachment(meta);
            if (url) urls.set(id, url);
            return url || '';
        }

        function syncBodySelection() {
            const { offsets } = serialize(blocks), start = offsets[focusIndex] || 0;
            try { body.setSelectionRange(start + focusStart, start + focusEnd); } catch (_) {}
        }
        function commit() {
            // 关掉以后（例如换了一篇）不再往正文文本框里写，迟到的图片不会混进别的内容。
            if (destroyed) return;
            const { text } = serialize(blocks);
            if (text === body.value) { syncBodySelection(); return; }
            writing = true;
            try { body.value = text; syncBodySelection(); body.dispatchEvent(new win.Event('input', { bubbles: true })); }
            finally { writing = false; }
        }
        function remember(index, area) { focusIndex = index; focusStart = area.selectionStart; focusEnd = area.selectionEnd; syncBodySelection(); }

        function focusText(index, where = 'end') {
            const area = host.querySelector('[data-block="' + index + '"]');
            if (!area) return;
            if (area.tagName !== 'TEXTAREA') { area.focus({ preventScroll: false }); return; }
            const position = where === 'start' ? 0 : typeof where === 'number' ? where : area.value.length;
            area.focus({ preventScroll: true }); area.setSelectionRange(position, position); remember(index, area);
            area.scrollIntoView?.({ block: 'nearest' });
        }

        function render(caret) {
            for (const fn of unbinders.splice(0)) fn();
            host.replaceChildren();
            const onlyText = blocks.length === 1, readOnly = isReadOnly();
            host.classList.toggle('is-readonly', readOnly);
            blocks.forEach((block, index) => {
                if (block.type === 'text') {
                    const area = node('textarea', 'memo-flow-text');
                    area.value = block.value ?? ''; area.rows = 1; area.spellcheck = false; area.dataset.block = String(index); area.readOnly = readOnly;
                    area.setAttribute('aria-label', index === 0 ? labels.first : labels.after);
                    if (onlyText) area.placeholder = body.placeholder;
                    // value 为 null 的段（“这里没有任何一行”）平时不占位置，获得焦点时才显示，方便在图片前后接着写；
                    // 离开时仍为空就收起，不会凭空多出一行。真正的空行（''）始终显示，可以用退格删掉。
                    const slot = () => area.classList.toggle('is-slot', block.value === null && area.value === '');
                    if (block.value === null) area.dataset.slot = '1';
                    slot();
                    area.addEventListener('input', () => { block.value = area.value === '' && area.dataset.slot ? null : area.value; slot(); fit(area); remember(index, area); commit(); });
                    area.addEventListener('blur', () => { if (area.dataset.slot && area.value === '' && block.value !== null) { block.value = null; commit(); } slot(); });
                    for (const name of ['select', 'keyup', 'click', 'focus']) area.addEventListener(name, () => remember(index, area));
                    area.addEventListener('compositionstart', () => body.dispatchEvent(new win.Event('compositionstart')));
                    area.addEventListener('compositionend', () => body.dispatchEvent(new win.Event('compositionend')));
                    area.addEventListener('paste', event => { const files = imageFiles(event.clipboardData); if (!files.length) return; event.preventDefault(); if (!isReadOnly()) insertImages(files, { index, start: area.selectionStart, end: area.selectionEnd }); });
                    area.addEventListener('keydown', event => onTextKey(event, index, area));
                    const unbind = root.ChronicleTextIndent?.bind(area); if (unbind) unbinders.push(unbind);
                    host.append(area);
                } else {
                    const figure = node('figure', 'memo-flow-image'), frame = node('div', 'memo-flow-frame'), image = node('img');
                    figure.tabIndex = 0; figure.dataset.block = String(index); figure.setAttribute('role', 'group'); figure.setAttribute('aria-label', T('图片'));
                    figure.dataset.assetId = block.id;
                    image.alt = labels.image; image.draggable = false; frame.append(image);
                    const tools = node('div', 'memo-flow-tools');
                    const tool = (label, text, fn, disabled) => { const button = node('button', 'memo-flow-tool', text); button.type = 'button'; button.title = label; button.setAttribute('aria-label', label); button.disabled = Boolean(disabled); button.addEventListener('mousedown', event => event.preventDefault()); button.onclick = event => { event.stopPropagation(); fn(); }; tools.append(button); return button; };
                    tool(T('在图片上方加一行'), '+↑', () => addLine(index, -1));
                    tool(T('图片上移'), '↑', () => move(index, -1), !canMove(index, -1));
                    tool(T('图片下移'), '↓', () => move(index, 1), !canMove(index, 1));
                    tool(T('在图片下方加一行'), '+↓', () => addLine(index, 1));
                    // 编辑图片（旋转、裁剪）：有图片编辑模块时才出现；图标画的是裁剪框。
                    if (root.ChronicleImageEditor) { const edit = tool(T('编辑图片'), '', () => editImage(index)); edit.classList.add('memo-flow-edit'); edit.append(root.ChronicleImageEditor.icon(doc, 'crop', 16, 2.2)); }
                    tool(T('删除图片'), '×', () => removeImage(index));
                    // 只读时不给改动图片的按钮。
                    figure.append(frame); if (!readOnly) figure.append(tools);
                    if (options.openImage) { image.addEventListener('dblclick', event => { event.stopPropagation(); options.openImage(block.id); }); }
                    figure.addEventListener('keydown', event => onImageKey(event, index));
                    figure.addEventListener('click', () => figure.focus({ preventScroll: true }));
                    const status = node('span', 'memo-flow-status', T('正在载入图片…')); frame.append(status);
                    imageUrl(block.id).then(url => { if (!figure.isConnected) return; if (url) { image.src = url; status.remove(); } else { status.textContent = T('图片还没同步到这台设备，联网后会自动出现'); figure.classList.add('is-missing'); } })
                        .catch(() => { if (figure.isConnected) { status.textContent = T('图片暂时无法读取'); figure.classList.add('is-missing'); } });
                    host.append(figure);
                }
            });
            win.requestAnimationFrame?.(() => textareas().forEach(fit));
            textareas().forEach(fit);
            if (caret !== undefined) placeCaret(caret);
        }

        /** 把正文里的位置换算回某个文字段。落在图片那一行时，放到图片后面的文字段开头。 */
        function placeCaret(offset) {
            const { offsets } = serialize(blocks);
            for (let i = blocks.length - 1; i >= 0; i--) {
                if (offsets[i] > offset) continue;
                if (blocks[i].type === 'text') { const value = blocks[i].value ?? ''; focusText(i, Math.min(value.length, offset - offsets[i])); return; }
                focusText(Math.min(blocks.length - 1, i + 1), 'start'); return;
            }
            focusText(0, 'start');
        }

        const merge = (a, b) => a === null ? b : b === null ? a : a + '\n' + b;
        function canMove(index, step) {
            const neighbour = blocks[index + step];
            return Boolean(neighbour && (neighbour.value !== null || blocks[index + step * 2]));
        }
        // 上移、下移以“一行文字”为单位：图片越过相邻的一行；紧挨着另一张图片时两张交换。
        function move(index, step) {
            if (isReadOnly()) return;
            const moved = blocks[index], near = blocks[index + step], far = blocks[index - step];
            if (!near || moved?.type !== 'image') return;
            if (near.value !== null) {
                const lines = near.value.split('\n'), line = step < 0 ? lines.pop() : lines.shift();
                near.value = lines.length ? lines.join('\n') : null;
                far.value = step < 0 ? merge(line, far.value) : merge(far.value, line);
            } else if (blocks[index + step * 2]?.type === 'image') {
                const other = index + step * 2;
                [blocks[index], blocks[other]] = [blocks[other], blocks[index]];
            } else return;
            commit(); render();
            host.querySelector('[data-block="' + blocks.indexOf(moved) + '"]')?.focus({ preventScroll: false });
        }
        function removeImage(index) {
            if (blocks[index]?.type !== 'image' || isReadOnly()) return;
            const before = blocks[index - 1], after = blocks[index + 1], junction = (before.value ?? '').length;
            before.value = merge(before.value, after.value);
            blocks.splice(index, 2);
            commit(); render(); focusText(index - 1, before.value === null ? 'start' : junction);
        }
        /**
         * 编辑一张图片（旋转、翻转、裁剪）：结果当作一张新图片存进附件库，只把这一张的引用换成新的；
         * 原图文件不动，正文里别的图片和文字也不动。取消、没有改动、没存成，正文都保持原样。
         */
        let editing = false;
        async function editImage(index) {
            const Editor = root.ChronicleImageEditor, block = blocks[index];
            if (!Editor || block?.type !== 'image' || isReadOnly() || editing || destroyed) return;
            const id = block.id, nth = blocks.slice(0, index).filter(item => item.type === 'image' && item.id === id).length;
            editing = true;
            try {
                const media = await getMedia();
                if (!media?.addImage) { notice(T('这台设备的图片存储还没准备好，请稍后再试。')); return; }
                const result = await Editor.open({ document: doc, source: () => Editor.loadOriginal(media, id) });
                if (!result || destroyed || !active || isReadOnly()) return;
                notice(T('正在保存编辑后的图片…'), 'progress');
                let meta;
                try { meta = await media.addImage(result.file); }
                catch (_) { notice(T('编辑后的图片没能保存，原图没有改动，请重试。')); return; }
                if (destroyed || !active) return;
                // 编辑期间正文可能被重新载入过（同步）：按“第几张同一编号的图片”重新找到它；已经不在了就不改正文。
                const same = blocks.map((item, at) => item.type === 'image' && item.id === id ? at : -1).filter(at => at >= 0), at = same[nth] ?? same[0];
                if (at === undefined) { notice(''); return; }
                const target = blocks[at], before = target.line || makeToken(id);
                target.id = meta.id; target.line = before.includes('chronicle-asset:' + id + ')') ? before.replace('chronicle-asset:' + id + ')', 'chronicle-asset:' + meta.id + ')') : makeToken(meta.id);
                commit(); render();
                host.querySelector('[data-block="' + at + '"]')?.focus({ preventScroll: true });
                notice('');
            } finally { editing = false; }
        }
        /** 在图片上方（step=-1）或下方（step=1）紧挨着加一个空行，光标放进去。 */
        function addLine(index, step) {
            if (isReadOnly()) return;
            const block = blocks[index + step];
            if (blocks[index]?.type !== 'image' || block?.type !== 'text') return;
            if (step < 0) block.value = block.value === null ? '' : block.value + '\n';
            else block.value = block.value === null ? '' : '\n' + block.value;
            commit(); render(); focusText(index + step, step < 0 ? 'end' : 'start');
        }
        /** 删除一个只剩空行的段：真正的空行去掉，焦点移到相邻的图片上。 */
        function removeEmptyLine(index, toward) {
            if (isReadOnly()) return false;
            const block = blocks[index];
            if (block?.type !== 'text' || (block.value !== '' && block.value !== null)) return false;
            // 收起的空位（null）本来就不占一行，只需把焦点移开，它就会消失。
            if (block.value === '') { block.value = null; commit(); render(); }
            const target = blocks[index + toward]?.type === 'image' ? index + toward : blocks[index - toward]?.type === 'image' ? index - toward : index;
            host.querySelector('[data-block="' + target + '"]')?.focus();
            return true;
        }
        function onImageKey(event, index) {
            if (event.target !== event.currentTarget) return;
            if (event.key === 'Backspace' || event.key === 'Delete') { event.preventDefault(); removeImage(index); }
            else if (event.key === 'Enter') { event.preventDefault(); addLine(index, event.shiftKey ? -1 : 1); }
            else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); focusText(index - 1, 'end'); }
            else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); focusText(index + 1, 'start'); }
            else if ((event.metaKey || event.ctrlKey) && event.key === 'ArrowUp') { event.preventDefault(); move(index, -1); }
        }
        function onTextKey(event, index, area) {
            if (event.isComposing || event.keyCode === 229) return;
            // 只读时不让退格、删除去改动段落或图片，方向键照常移动。
            if (isReadOnly() && (event.key === 'Backspace' || event.key === 'Delete')) return;
            const collapsed = area.selectionStart === area.selectionEnd;
            if ((event.key === 'Backspace' || event.key === 'Delete') && area.value === '' && (blocks[index].value === '' || blocks[index].value === null) && (blocks[index - 1] || blocks[index + 1])) { event.preventDefault(); removeEmptyLine(index, event.key === 'Backspace' ? -1 : 1); }
            // 段首（紧挨图片下方）是空行时，退格删掉这个空行；段末（紧挨图片上方）是空行时，Delete 删掉它。
            else if (event.key === 'Backspace' && collapsed && area.selectionStart === 0 && blocks[index - 1]?.type === 'image' && area.value.startsWith('\n')) { event.preventDefault(); area.setSelectionRange(0, 1); area.setRangeText(''); area.dispatchEvent(new win.Event('input')); area.setSelectionRange(0, 0); }
            else if (event.key === 'Delete' && collapsed && area.selectionEnd === area.value.length && blocks[index + 1]?.type === 'image' && area.value.endsWith('\n')) { event.preventDefault(); const end = area.value.length; area.setSelectionRange(end - 1, end); area.setRangeText(''); area.dispatchEvent(new win.Event('input')); }
            else if (event.key === 'Backspace' && collapsed && area.selectionStart === 0 && blocks[index - 1]?.type === 'image') { event.preventDefault(); host.querySelector('[data-block="' + (index - 1) + '"]')?.focus(); }
            else if (event.key === 'Delete' && collapsed && area.selectionEnd === area.value.length && blocks[index + 1]?.type === 'image') { event.preventDefault(); host.querySelector('[data-block="' + (index + 1) + '"]')?.focus(); }
            else if (event.key === 'ArrowUp' && collapsed && !area.value.slice(0, area.selectionStart).includes('\n') && blocks[index - 1]) { event.preventDefault(); host.querySelector('[data-block="' + (index - 1) + '"]')?.focus(); }
            else if (event.key === 'ArrowDown' && collapsed && !area.value.slice(area.selectionEnd).includes('\n') && blocks[index + 1]) { event.preventDefault(); host.querySelector('[data-block="' + (index + 1) + '"]')?.focus(); }
        }

        /**
         * 存好图片后插入：at 指定文字段和选区；不给则用最近一次的光标位置。
         * 插入点前后各占一行，图片之后的文字段获得光标，方便接着写。
         */
        async function insertImages(files, at) {
            if (isReadOnly()) return [];
            const media = await getMedia();
            if (!media?.addImage) { notice(T('这台设备的图片存储还没准备好，请稍后再试。')); return []; }
            const position = at || { index: focusIndex, start: focusStart, end: focusEnd };
            const before = body.value, ids = [];
            notice(T('正在添加图片…'), 'progress');
            for (const file of files) {
                try { const meta = await media.addImage(file); ids.push(meta.id); }
                catch (error) { notice(notImageFile(error) ? T('只能插入图片文件。') : T('有图片没能保存，正文没有改动，请重试。')); }
            }
            if (!ids.length) return [];
            // 存图期间图文编辑已经关闭（换了一篇、切成 Markdown）：不插入，原件仍在附件库里。
            if (destroyed || !active) return [];
            place(ids, position, before);
            notice('');
            return ids;
        }
        /** 把已经存好的图片（按编号）插到指定位置；不给位置时用最近一次的光标位置。 */
        function insertIds(ids, at) {
            if (isReadOnly() || destroyed || !active) return [];
            const valid = (ids || []).filter(id => new RegExp('^' + ID + '$').test(String(id || '')));
            if (!valid.length) return [];
            place(valid, at || { index: focusIndex, start: focusStart, end: focusEnd }, body.value);
            return valid;
        }
        function place(ids, position, before) {
            // 等待期间正文被其他地方改动（如远端载入）时，退回到末尾插入，避免插错位置。
            const index = body.value === before && blocks[position.index]?.type === 'text' ? position.index : blocks.length - 1;
            const block = blocks[index], value = block.value ?? '', start = index === position.index ? Math.min(position.start, value.length) : value.length, end = index === position.index ? Math.min(position.end, value.length) : value.length;
            const head = value.slice(0, start).replace(/\n$/, ''), tail = value.slice(end).replace(/^\n/, '');
            const inserted = [];
            ids.forEach((id, i) => { inserted.push({ type: 'image', id, line: makeToken(id) }); inserted.push({ type: 'text', value: i === ids.length - 1 ? (tail === '' && value.slice(end) === '' ? null : tail) : null }); });
            block.value = head === '' && value.slice(0, start) === '' ? null : head;
            blocks.splice(index + 1, 0, ...inserted);
            commit(); render(); focusText(index + inserted.length, 'start');
        }

        // 点正文区空白处（最后一张图片下面）时，光标放到最后一段末尾。
        host.addEventListener('mousedown', event => { if (event.target !== host) return; event.preventDefault(); focusText(blocks.length - 1, 'end'); });
        const onBodyInput = () => { if (!writing && active) { blocks = parse(body.value); render(body.selectionEnd); } };
        body.addEventListener('input', onBodyInput);
        const resize = win.ResizeObserver ? new win.ResizeObserver(() => textareas().forEach(fit)) : null;
        resize?.observe(host);

        return {
            /** 打开或关闭图文编辑。value 为当前正文；caret 为正文里的光标位置（可省略）。 */
            setActive(next, value = body.value, caret) {
                active = Boolean(next); host.hidden = !active;
                if (!active) { host.replaceChildren(); return; }
                blocks = parse(value); render(caret);
            },
            get active() { return active; },
            insertImages,
            insertIds,
            /** 当前正在编辑的文字段，供表情、缩进等工具使用。 */
            activeTextarea: () => active ? host.querySelector('textarea[data-block="' + focusIndex + '"]') : null,
            focus: () => active && placeCaret(body.selectionEnd || 0),
            destroy() { destroyed = true; active = false; body.removeEventListener('input', onBodyInput); resize?.disconnect(); for (const fn of unbinders.splice(0)) fn(); host.replaceChildren(); }
        };
    }

    // 附件库拒收非图片时的报错：原文可能已按界面语言翻译，两种写法都认。
    function notImageFile(error) { const message = error?.message; return error?.code === 'NOT_IMAGE' || message === '请选择图片文件' || message === T('请选择图片文件'); }

    /** 取出剪贴板或拖入内容里的图片文件。 */
    function imageFiles(transfer) {
        if (!transfer) return [];
        const files = [...(transfer.files || [])].filter(file => /^image\//.test(file.type));
        if (files.length) return files;
        return [...(transfer.items || [])].filter(item => item.kind === 'file' && /^image\//.test(item.type)).map(item => item.getAsFile()).filter(Boolean);
    }

    return { CAPTION, token, has, idsIn, strip, attachmentsFor, parse, serialize, createFlow, imageFiles };
});
