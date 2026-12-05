/* 日记正文里的图片：像备忘录一样直接插在文字中间。
 *
 * 正文仍是一段文本，每张图片写作 ![](chronicle-asset:<编号>)，与备忘录、以往 Markdown 日记的内嵌图片同一写法；
 * 图片原件放在共用的附件库里，同时记进这篇日记的 images / attachments，供同步、备份和预取使用。
 * 在正文里插入的图片会自动加入附件；正文里删掉了，保存时也随之从这篇日记移出（原件仍在附件库，编辑历史里也有）。
 * 以前单独加在附件里、没放进正文的图片（旧日记、导入的日记）原样保留，在“附件与工具”里可以插入正文或移除。
 *
 * 纯文本日记里有图片时，编辑区换成“文字段 + 图片块”交替的图文编辑（与备忘录共用 memo-images.js）；
 * Markdown 日记保持源码编辑，图片在预览、对照里显示。电脑端与手机端共用这一份。
 */
(function (root, factory) { const api = factory(root); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleDiaryImages = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境（vm 测试、导出 PDF 的预览窗口）原样用中文。
    const T = (text, params, context) => {
        let api = globalThis.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole);
    };
    const ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,180}';
    const ANY = new RegExp('!\\[(?:[^\\]\\\\\\n]|\\\\.)*\\]\\(chronicle-asset:(' + ID + ')\\)', 'g');
    const VALID = new RegExp('^' + ID + '$');
    const validId = id => typeof id === 'string' && VALID.test(id);
    const unique = list => { const out = []; for (const id of list || []) if (validId(id) && !out.includes(id)) out.push(id); return out; };

    /** 正文里引用到的图片编号，按出现顺序，不重复。 */
    function idsIn(text) {
        const ids = [];
        for (const match of String(text || '').matchAll(ANY)) if (!ids.includes(match[1])) ids.push(match[1]);
        return ids;
    }
    const has = text => idsIn(text).length > 0;
    /** 摘要、标题、导出 TXT 等只要文字的地方：图片写成“[图片]”（或给定的替代文字）。 */
    const strip = (text, replacement = '[图片]') => String(text || '').replace(ANY, replacement);
    /** 新插入的图片写成这样：不带说明文字，阅读时不会在图片下面多出一行“图片”。 */
    function token(id) { if (!validId(id)) throw new Error(T('图片标识无效')); return '![](chronicle-asset:' + id + ')'; }

    /** 属于这篇日记、但不在正文里的图片（以前单独加在附件里的）。 */
    function looseImages(images, body) { const used = new Set(idsIn(body)); return unique(images).filter(id => !used.has(id)); }
    /**
     * 保存时这篇日记的图片：正文里的（按出现顺序）加上仍保留的“正文外”图片；
     * 附件里的图片描述只留仍属于这篇日记的，其他附件（音频、视频、文件）不动。
     */
    function finalize({ body, loose, attachments }) {
        const images = unique([...idsIn(body), ...(loose || [])]), keep = new Set(images);
        return { images, attachments: (attachments || []).filter(item => item && (item.kind !== 'image' || keep.has(item.id))) };
    }
    /** 列表卡片下方的小图：正文里的在前，正文外的在后，每张只出现一次。 */
    function cardImages(entry, body) { return unique([...idsIn(body), ...(entry && entry.images || [])]); }

    /**
     * 取出剪贴板、拖入内容或文件选择里的图片文件。
     * 从“图片”选择器来的文件可能没写类型（HEIC、没有扩展名），交给附件库按内容判断；写明是别的类型的不要。
     */
    function imageFiles(source) {
        if (!source) return [];
        if (Array.isArray(source) || typeof source.length === 'number' && !source.items && !source.files) return [...source].filter(file => file && (!file.type || /^image\//.test(file.type)));
        const files = [...(source.files || [])].filter(file => /^image\//.test(file.type));
        if (files.length) return files;
        return [...(source.items || [])].filter(item => item.kind === 'file' && /^image\//.test(item.type)).map(item => item.getAsFile()).filter(Boolean);
    }

    /**
     * 编辑器：正文文本框仍是唯一的数据来源。
     * options：textarea、root（加 diary-flow-active 的元素）、getMedia()、isMarkdown()、readOnly()、markdownEditor()、
     *          onImageAdded(meta)、onChange()、onPending(count)、notice(text, kind)、openImage(id)。
     */
    function createEditor(options) {
        const body = options.textarea, doc = body.ownerDocument, win = doc.defaultView, Images = root.ChronicleMemoImages;
        const rootEl = options.root || body.parentElement;
        const host = doc.createElement('div'); host.className = 'diary-flow' + (options.hostClass ? ' ' + options.hostClass : ''); if (options.hostId) host.id = options.hostId;
        body.after(host);
        const isMarkdown = () => Boolean(options.isMarkdown && options.isMarkdown());
        const readOnly = () => Boolean(options.readOnly && options.readOnly());
        const notice = (text, kind) => { if (options.notice) options.notice(text, kind); };
        let pending = 0, destroyed = false;
        const setPending = delta => { pending = Math.max(0, pending + delta); if (options.onPending) options.onPending(pending); };
        // 附件库的代理：存好图片后把描述交给日记（自动加入附件）；存图期间计数，保存会等它完成。
        // 计数在下一轮事件里才减：图文编辑在拿到最后一张图片后紧接着把它插进正文，等它插好再允许保存。
        async function media() {
            const store = options.getMedia ? await options.getMedia() : null;
            if (!store) return null;
            return {
                addImage: async file => {
                    setPending(1);
                    try { const meta = await store.addImage(file); if (!destroyed && options.onImageAdded) options.onImageAdded(meta); return meta; }
                    finally { win.setTimeout(() => setPending(-1), 0); }
                },
                urlForAttachment: async (meta, opts) => store.urlForAttachment((store.metadataFor && await store.metadataFor(meta.id)) || meta, opts),
                metadataFor: id => store.metadataFor ? store.metadataFor(id) : null,
                // 图片编辑要读原图的字节（见 image-editor.js 的 loadOriginal）：附件库能读就转交过去。
                ensureAttachment: store.ensureAttachment ? (meta, opts) => store.ensureAttachment(meta, opts) : undefined,
                readFile: store.readFile ? name => store.readFile(name) : undefined,
                fileName: store.fileName ? id => store.fileName(id) : undefined
            };
        }
        const flow = Images && Images.createFlow ? Images.createFlow({
            body, host, getMedia: media, readOnly, token, openImage: options.openImage,
            notice: (text, kind) => notice(text, kind || (text ? 'error' : 'progress')),
            labels: { group: T('日记图文正文'), first: T('日记正文'), after: T('日记正文（图片后）'), image: T('日记图片') }
        }) : null;

        /** 纯文本日记里有图片时用图文编辑；Markdown、没有图片时用普通文本框。 */
        function sync(force) {
            if (!flow || destroyed) return;
            const on = !isMarkdown() && has(body.value);
            rootEl.classList.toggle('diary-flow-active', on);
            if (on !== flow.active || (on && force)) flow.setActive(on, body.value);
        }
        function changed() { if (options.onChange) options.onChange(); }
        /** Markdown：图片各占一段（前后空一行），插在光标处。 */
        function insertTokens(tokens, at) {
            const editor = options.markdownEditor && options.markdownEditor();
            if (editor && editor.mode === 'preview' && editor.setMode) editor.setMode('edit');
            const value = body.value, start = Math.min(at.start, value.length), end = Math.min(Math.max(at.end, start), value.length);
            const head = value.slice(0, start), tail = value.slice(end);
            const before = !head || head.endsWith('\n\n') ? '' : head.endsWith('\n') ? '\n' : '\n\n';
            // 插在末尾时只换一行，光标落在图片下方的新行上，正文末尾不多出空行。
            const after = !tail ? '\n' : tail.startsWith('\n\n') ? '' : tail.startsWith('\n') ? '\n' : '\n\n';
            body.hidden = false;
            body.setRangeText(before + tokens.join('\n\n') + after, start, end, 'end');
            body.dispatchEvent(new win.Event('input', { bubbles: true }));
            if (editor && editor.refresh) editor.refresh();
        }
        function caret() { return { start: body.selectionStart || 0, end: body.selectionEnd || 0 }; }

        /** 插入新图片（选择、拍照、粘贴、拖入都走这里）：先存进附件库，再放进正文。 */
        async function insertFiles(list) {
            const files = imageFiles(list);
            if (!files.length || readOnly() || destroyed) return [];
            if (!flow || isMarkdown()) {
                const store = await media();
                if (!store) { notice(T('这台设备的图片存储还没准备好，请稍后再试。'), 'error'); return []; }
                const range = caret(), before = body.value, ids = [];
                notice(T('正在添加图片…'), 'progress');
                for (const file of files) {
                    try { ids.push((await store.addImage(file)).id); }
                    catch (error) { notice(error && (error.code === 'NOT_IMAGE' || error.message === '请选择图片文件') ? T('只能插入图片文件。') : T('有图片没能保存，正文没有改动，请重试。'), 'error'); }
                }
                if (!ids.length || destroyed) return [];
                insertTokens(ids.map(token), body.value === before ? range : { start: body.value.length, end: body.value.length });
                notice('', 'progress'); changed();
                return ids;
            }
            if (!flow.active) {
                const range = caret();
                rootEl.classList.add('diary-flow-active'); flow.setActive(true, body.value);
                const ids = await flow.insertImages(files, { index: 0, start: range.start, end: range.end });
                if (!ids.length) sync();
                if (ids.length) changed();
                return ids;
            }
            const ids = await flow.insertImages(files);
            if (ids.length) changed();
            return ids;
        }
        /** 把已经属于这篇日记的图片（“正文外”的）放进正文光标处。 */
        function insertExisting(ids) {
            const valid = unique(ids);
            if (!valid.length || readOnly() || destroyed) return [];
            if (!flow || isMarkdown()) { insertTokens(valid.map(token), caret()); changed(); return valid; }
            if (!flow.active) {
                const range = caret();
                rootEl.classList.add('diary-flow-active'); flow.setActive(true, body.value);
                const placed = flow.insertIds(valid, { index: 0, start: range.start, end: range.end });
                if (!placed.length) sync(); else changed();
                return placed;
            }
            const placed = flow.insertIds(valid); if (placed.length) changed();
            return placed;
        }
        /** 表情、缩进、时间戳等文字工具要写进的文本框：图文编辑时是正在编辑的那一段。 */
        function activeTextarea() {
            if (!flow || !flow.active) return body;
            return flow.activeTextarea() || host.querySelector('textarea.memo-flow-text:last-of-type') || body;
        }
        /** 在当前光标处插入一段文字（插入时间、时间戳）。 */
        function insertText(text) {
            const target = activeTextarea();
            if (target === body) body.hidden = false;
            target.focus({ preventScroll: true });
            let notified = false; const mark = () => { notified = true; }; target.addEventListener('input', mark);
            try { if (!doc.execCommand || !doc.execCommand('insertText', false, text)) target.setRangeText(text, target.selectionStart, target.selectionEnd, 'end'); }
            catch (_) { target.setRangeText(text, target.selectionStart, target.selectionEnd, 'end'); }
            finally { target.removeEventListener('input', mark); }
            if (!notified) target.dispatchEvent(new win.Event('input', { bubbles: true }));
        }

        // 粘贴、拖入图片：普通文本框里直接插入；图文编辑的各段文字自己处理粘贴（见 memo-images.js）。
        const onPaste = event => { const files = imageFiles(event.clipboardData); if (!files.length) return; event.preventDefault(); insertFiles(files); };
        const hasFiles = event => [...(event.dataTransfer && event.dataTransfer.items || [])].some(item => item.kind === 'file');
        const onDragOver = event => { if (!readOnly() && hasFiles(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } };
        const onDrop = event => { const files = imageFiles(event.dataTransfer); if (!files.length) return; event.preventDefault(); insertFiles(files); };
        // 图片删光后回到普通文本框；在普通文本框里写出（或粘贴出）图片标记时切到图文编辑。
        const onInput = () => {
            if (!flow || destroyed) return;
            const want = !isMarkdown() && has(body.value);
            if (want === flow.active) return;
            const position = body.selectionEnd; sync();
            if (!want && !readOnly()) { try { body.focus({ preventScroll: true }); body.setSelectionRange(position, position); } catch (_) { /* 文本框暂不可见 */ } }
        };
        body.addEventListener('paste', onPaste);
        body.addEventListener('input', onInput);
        for (const target of [body, host]) { target.addEventListener('dragover', onDragOver); target.addEventListener('drop', onDrop); }

        return {
            host, sync, insertFiles, insertExisting, insertText, activeTextarea,
            get active() { return Boolean(flow && flow.active); },
            get pending() { return pending; },
            focus() { if (flow && flow.active) flow.focus(); else body.focus(); },
            destroy() {
                destroyed = true;
                body.removeEventListener('paste', onPaste); body.removeEventListener('input', onInput);
                for (const target of [body, host]) { target.removeEventListener('dragover', onDragOver); target.removeEventListener('drop', onDrop); }
                if (flow) flow.destroy();
                host.remove(); rootEl.classList.remove('diary-flow-active');
            }
        };
    }

    // ---------------------------------------------------------------
    // 旧日记换成新写法（2.45）
    //
    // 以前插图要先在附件里“添加图片”，再“插入正文”，日记随之变成 Markdown；没插进正文的图片只挂在附件里。
    // 这里把它们换成现在的写法：
    //  1) 只因为插图才是 Markdown 的日记（除了图片，正文里没有别的 Markdown 写法）改回纯文本：
    //     图片各占一行；去掉图片上下为 Markdown 分段加的空行、正文首尾的空行；反斜杠转义还原成原字符
    //     （Markdown 下显示的本来就是原字符）。文字内容不增不减。
    //  2) 只挂在附件里、没放进正文的图片，按原来的顺序接在正文末尾，每张一行。
    // 真正用了 Markdown 写法的日记保持 Markdown，只把附件里的图片接到末尾（各成一段）。
    // 回收站、历史版本、模板、草稿、事件一律不动；正在编辑的日记跳过，下次再处理。
    // 每篇保存时旧版本进“编辑历史”，可以恢复；某一篇保存出错，只把这一篇的改动原样撤回，其余照常。
    // ---------------------------------------------------------------
    const TOKEN_LINE = new RegExp('^!\\[(?:[^\\]\\\\\\n]|\\\\.)*\\]\\(chronicle-asset:(' + ID + ')\\)$');
    // 除图片外的 Markdown 写法。宁可多认：认成 Markdown 只是保持原样，不会改坏。
    const MARKDOWN = [
        /^\s{0,3}#{1,6}(\s|$)/m, /^\s{0,3}>/m, /^\s{0,3}[-*+](\s|$)/m, /^\s{0,3}\d{1,9}[.)](\s|$)/m,   // 标题、引用、列表
        /^( {4}|\t)/m, /```|~~~/, /`[^`\n]+`/,                                                   // 代码
        /\*\*[^*\n]+\*\*|__[^_\n]+__/, /(^|[^*\w])\*[^*\s][^*\n]*\*/m, /(^|[^_\w])_[^_\s][^_\n]*_(?![_\w])/m, /~[^~\s][^~\n]*~/, // 强调、删除线
        /\[[^\]\n]*\]\([^)\n]*\)/, /\[[^\]\n]*\]\[[^\]\n]*\]/, /^\s{0,3}\[[^\]\n]+\]:\s*\S/m,    // 链接
        /\b(https?:\/\/|www\.)\S/i, /[\w.+-]+@[\w-]+\.[\w.-]+/,                                  // 自动识别的网址、邮箱
        /<\/?[A-Za-z][^>\n]*>|<[!?]/, /&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/i,         // HTML、实体
        /^\s{0,3}[-*_=+]+\s*$/m, /^\s{0,3}([-*_])(\s*\1){2,}\s*$/m,                              // 分隔线、Setext 标题
        /^\s*\|.*\|\s*$/m, /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/m                        // 表格
    ];
    const ESCAPE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
    /** 正文里除了图片之外，是否还有 Markdown 写法。图片和转义字符换成普通汉字再判断，不会拼出或拆散别的写法。 */
    function usesMarkdown(body) { const rest = String(body || '').replace(ANY, '字').replace(ESCAPE, '字'); return MARKDOWN.some(pattern => pattern.test(rest)); }
    /** 只改图片之外的文字，图片写法（包括说明文字里的转义）原样保留。 */
    function mapText(text, change) {
        let out = '', last = 0;
        for (const match of text.matchAll(ANY)) { out += change(text.slice(last, match.index)) + match[0]; last = match.index + match[0].length; }
        return out + change(text.slice(last));
    }
    // 反斜杠转义还原成原字符；行末的反斜杠在 Markdown 里是换行，纯文本里换行本来就在，去掉。
    const unescapeText = part => part.replace(ESCAPE, '$1').replace(/\\(?=\n)/g, '');
    /** 让每张图片单独占一行：同一行里图片前后的文字各自成行（去掉紧挨图片的空格）。 */
    function imagesOnOwnLines(body) {
        return body.split('\n').map(line => {
            if (!has(line)) return line;
            if (TOKEN_LINE.test(line.trim())) return line.trim();
            const parts = []; let last = 0;
            for (const match of line.matchAll(ANY)) { parts.push(line.slice(last, match.index).replace(/\s+$/, ''), match[0]); last = match.index + match[0].length; }
            parts.push(line.slice(last).replace(/^\s+/, ''));
            return parts.filter(part => part !== '').join('\n');
        }).join('\n');
    }
    /** 去掉紧挨图片的空行。 */
    function tidyAroundImages(body) {
        const lines = body.split('\n'), blank = line => line.trim() === '', keep = lines.map(() => true);
        lines.forEach((line, index) => {
            if (!TOKEN_LINE.test(line)) return;
            for (let i = index - 1; i >= 0 && blank(lines[i]); i--) keep[i] = false;
            for (let i = index + 1; i < lines.length && blank(lines[i]); i++) keep[i] = false;
        });
        return lines.filter((line, index) => keep[index]).join('\n');
    }
    function appendImages(body, ids, markdown) {
        if (!ids.length) return body;
        const separator = markdown ? '\n\n' : '\n', text = body.replace(/\s+$/, '');
        return (text ? text + separator : '') + ids.map(token).join(separator);
    }
    /**
     * 一篇日记换成新写法后的正文、格式和图片；不需要改时返回 null。
     * body 是可见正文（不含附带的资料），format 是 'plain' 或 'markdown'，images 是这篇日记的图片编号。
     */
    function convertOld({ body, format, images }) {
        const text = String(body || ''), markdown = format === 'markdown', inBody = idsIn(text), loose = looseImages(images, text);
        if (!inBody.length && !loose.length) return null;
        let next = text, nextFormat = markdown ? 'markdown' : 'plain';
        if (markdown && !usesMarkdown(text)) {
            next = tidyAroundImages(imagesOnOwnLines(mapText(text, unescapeText))).replace(/^(?:[ \t　]*\n)+/, '').replace(/\s+$/, '');
            nextFormat = 'plain';
        }
        next = appendImages(next, loose, nextFormat === 'markdown');
        if (next === text && nextFormat === (markdown ? 'markdown' : 'plain')) return null;
        // 保险：原来属于这篇日记的每一张图片都必须还在正文里，否则这篇不改。
        const after = idsIn(next);
        if (unique([...inBody, ...(images || [])]).some(id => !after.includes(id))) return null;
        return { body: next, format: nextFormat, images: after, appended: loose, toPlain: markdown && nextFormat === 'plain' };
    }
    /**
     * 找出要换成新写法的旧日记。Model 为 sync-model.js，Native 为 diary-native.js；skip 是暂不处理的日记编号（正在编辑的）。
     * 用日记列表的读取缓存挑选，不逐篇重新解析。返回 [{ id, raw, entry, details, change }]。
     */
    function planOldImages(doc, { Model, Native, skip = [] } = {}) {
        const plan = [], entries = doc && doc.diary && doc.diary.entries;
        if (!Model || !Native || !entries || typeof entries !== 'object') return plan;
        const skipped = new Set((skip || []).filter(Boolean));
        for (const entry of Model.listDiaryEntries(doc, { includeHidden: true, includeEvents: false })) {
            const details = entry.details || {};
            if (skipped.has(entry.id) || details.revisionOf || details.template || details.trashedAt || details.draft || details.recordKind) continue;
            if (!entry.images?.length && !String(entry.content || '').includes('chronicle-asset:')) continue;
            const change = convertOld({ body: Native.visibleBody(entry.content || ''), format: details.format, images: entry.images });
            if (change) plan.push({ id: entry.id, raw: entries[entry.id], entry, details, change });
        }
        return plan;
    }
    // 保存一篇会动到：这篇日记、新的历史版本、标签库、关联日历格。先记下原样，出错时整篇撤回。
    function rollbackPoint(doc) {
        const tables = doc.tables && typeof doc.tables === 'object' ? doc.tables : {};
        return { entries: { ...doc.diary.entries }, tags: doc.diary.tags === undefined ? undefined : JSON.stringify(doc.diary.tags),
            days: Object.keys(tables).map(id => [id, tables[id] && tables[id].days && typeof tables[id].days === 'object' ? { ...tables[id].days } : null]) };
    }
    function rollback(doc, point) {
        const entries = doc.diary.entries, own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
        for (const id of Object.keys(entries)) if (!own(point.entries, id)) delete entries[id];
        for (const id of Object.keys(point.entries)) if (entries[id] !== point.entries[id]) entries[id] = point.entries[id];
        if (point.tags === undefined) delete doc.diary.tags; else doc.diary.tags = JSON.parse(point.tags);
        for (const [id, days] of point.days) {
            const table = doc.tables && doc.tables[id];
            if (!table) continue;
            if (days === null) { delete table.days; continue; }
            for (const key of Object.keys(table.days || {})) if (!own(days, key)) delete table.days[key];
            if (!table.days) table.days = {};
            for (const key of Object.keys(days)) if (table.days[key] !== days[key]) table.days[key] = days[key];
        }
    }
    /**
     * 按计划逐篇保存（旧版本进编辑历史）。返回 { converted, failed, calendarChanges }。
     * 计划之后又被改过的日记跳过；保存出错的那篇原样撤回、记入 failed。
     */
    function applyOldImages(doc, plan, { Model, Native }) {
        const converted = [], failed = [], calendarChanges = [];
        for (const item of plan || []) {
            if (!doc.diary.entries[item.id] || doc.diary.entries[item.id] !== item.raw) continue;
            const { entry, details, change } = item, point = rollbackPoint(doc);
            try {
                const result = Model.saveDiaryEntryWithHistory(doc, { ...entry, id: item.id, content: Native.replaceBody(entry.content || '', change.body),
                    images: change.images, detailsBase: details, details: { ...details, format: change.format } });
                if (!result || !result.changed) continue;
                const saved = idsIn(Native.visibleBody(doc.diary.entries[item.id].content || ''));
                if (change.images.some(id => !saved.includes(id))) throw new Error('图片没有全部进正文');
                converted.push(item.id);
                if (Array.isArray(result.calendarChanges)) calendarChanges.push(...result.calendarChanges);
            } catch (error) { rollback(doc, point); failed.push(item.id); }
        }
        return { converted, failed, calendarChanges };
    }
    /** 找出并转换（一次完成，中间不让出线程）。 */
    function convertOldImages(doc, options = {}) {
        if (!doc || !doc.diary || !doc.diary.entries) return { converted: [], failed: [], calendarChanges: [] };
        return applyOldImages(doc, planOldImages(doc, options), options);
    }

    return { idsIn, has, strip, token, looseImages, finalize, cardImages, imageFiles, createEditor, validId, usesMarkdown, convertOld, planOldImages, applyOldImages, convertOldImages };
});
