/* Shared diary presentation. Formatting never modifies the stored text. */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryMarkdown = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境（vm 测试、导出 PDF 的预览窗口）原样用中文。
    const T = (text, params, context) => {
        let api = globalThis.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole);
    };
    let mediaConfig = {};
    const escape = value => String(value || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const assetId = href => /^chronicle-asset:([A-Za-z0-9][A-Za-z0-9_-]{0,180})$/.exec(String(href || ''))?.[1] || '';
    // 正文里的图片写法（Markdown 与纯文本日记、备忘录同一种）：![说明](chronicle-asset:编号)
    const TOKEN = /!\[((?:[^\]\\\n]|\\.)*)\]\(chronicle-asset:([A-Za-z0-9][A-Za-z0-9_-]{0,180})\)/g;
    const IMAGE_TEXT = '[图片]';
    /**
     * 纯文本正文拆成文字段与图片：图片独占一行，所以去掉它两侧各一个换行；没有内容的文字段不留。
     */
    function plainParts(text) {
        const parts = []; let last = 0;
        for (const match of String(text || '').matchAll(TOKEN)) {
            parts.push({ type: 'text', value: text.slice(last, match.index) });
            parts.push({ type: 'image', id: match[2], caption: match[1].replace(/\\(.)/g, '$1') });
            last = match.index + match[0].length;
        }
        parts.push({ type: 'text', value: String(text || '').slice(last) });
        parts.forEach((part, index) => {
            if (part.type !== 'image') return;
            if (parts[index - 1]) parts[index - 1].value = parts[index - 1].value.replace(/\r?\n$/, '');
            if (parts[index + 1]) parts[index + 1].value = parts[index + 1].value.replace(/^\r?\n/, '');
        });
        return parts.filter(part => part.type === 'image' || part.value !== '');
    }
    /** 只要文字时（列表卡片下方另有小图）：去掉图片，原本隔开的两段文字仍各占一行。 */
    function plainWithoutImages(text) {
        const out = [];
        for (const part of plainParts(text)) if (part.type === 'text') out.push(part.value);
        return out.join('\n');
    }
    const tags = ['p','br','hr','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','b','em','i','code','pre','a','table','thead','tbody','tr','th','td','del','s','sup','sub','span','input'];
    function fragment(text, options = {}) {
        if (!root.marked || !root.DOMPurify) return null;
        const inline = options.inlineImages !== false;
        // Sanitize before anything enters the live DOM: no remote images, frames,
        // forms or embedded HTML can make requests while a diary is displayed.
        const renderer = new root.marked.Renderer();
        renderer.image = (token, title, label) => {
            const href = typeof token === 'object' ? token.href : token, caption = typeof token === 'object' ? token.text : label;
            const id = assetId(href);
            if (id && !inline) return '';
            return id ? '<span data-chronicle-asset="' + id + '" data-caption="' + escape(caption) + '">' + escape(caption || T('图片')) + '</span>' : escape(caption || '');
        };
        // breaks：单个换行就换行（日历格子的文字一行写一件事）；不传时按渲染库当前的默认设置。
        const result = root.DOMPurify.sanitize(root.marked.parse(text, options.breaks ? { renderer, breaks: true } : { renderer }), {
            ALLOWED_TAGS: tags, ALLOWED_ATTR: ['href','title','colspan','rowspan','type','checked','disabled','start','data-chronicle-asset','data-caption'], ALLOW_DATA_ATTR: false,
            SANITIZE_NAMED_PROPS: true, RETURN_DOM_FRAGMENT: true
        });
        for (const input of result.querySelectorAll('input')) {
            if (input.getAttribute('type') !== 'checkbox') { input.remove(); continue; }
            input.disabled = true; input.tabIndex = -1; input.setAttribute('aria-label', input.checked ? T('已完成') : T('未完成'));
        }
        // 只要文字时，原本只放了一张图片的段落会变成空段，去掉它，免得多出空白。
        if (!inline) for (const paragraph of result.querySelectorAll('p')) if (!paragraph.textContent.trim() && !paragraph.querySelector('input,br,code')) paragraph.remove();
        for (const link of result.querySelectorAll('a')) {
            if (!/^(https?:|mailto:)/i.test(link.getAttribute('href') || '')) link.removeAttribute('href');
            link.rel = 'noopener noreferrer'; link.target = '_blank';
            link.addEventListener('click', event => { if (link.hasAttribute('href')) event.stopPropagation(); });
        }
        return result;
    }
    function hydrate(host, options) {
        const assets = options.attachments || [], config = { ...mediaConfig, ...options }, jobs = [];
        for (const placeholder of host.querySelectorAll('[data-chronicle-asset]')) {
            const id = placeholder.dataset.chronicleAsset, attachment = assets.find(item => item.id === id && item.kind === 'image');
            placeholder.className = 'chronicle-inline-asset';
            if (!attachment || !config.getMedia) { placeholder.textContent = placeholder.dataset.caption || T('图片原文件暂不可用'); continue; }
            // 备忘录插图时标记里写的是占位的“图片”二字（ChronicleMemoImages.CAPTION），不是用户写的说明，不当说明显示。
            const written = placeholder.dataset.caption || attachment.caption || '', caption = written === (root.ChronicleMemoImages ? root.ChronicleMemoImages.CAPTION : '图片') ? '' : written, image = document.createElement('img');
            image.alt = caption || attachment.name || T('日记图片'); image.loading = options.compact ? 'lazy' : 'eager';
            placeholder.replaceChildren(image);
            if (caption) { const label = document.createElement('span'); label.className = 'chronicle-image-caption'; label.textContent = caption; placeholder.append(label); }
            if (config.openAttachment) { image.tabIndex = 0; image.setAttribute('role', 'button'); image.setAttribute('aria-label', T('查看原图：{name}', { name: caption || attachment.name || T('日记图片') })); const open = event => { event.stopPropagation(); config.openAttachment(attachment); }; image.onclick = open; image.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(event); } }; }
            jobs.push(Promise.resolve(config.getMedia()).then(media => media?.urlForAttachment(attachment, { preview: Boolean(options.compact) })).then(url => {
                if (!host.contains(placeholder)) return;
                if (typeof url === 'string' && /^(blob:|file:|data:image\/|https?:\/\/(localhost|127\.0\.0\.1)([:/]))/.test(url)) image.src = url;
                else placeholder.textContent = caption ? T('{caption}（原文件暂不可用）', { caption }) : T('图片原文件暂不可用');
            }).catch(() => { if (host.contains(placeholder)) placeholder.textContent = caption ? T('{caption}（原文件暂不可用）', { caption }) : T('图片原文件暂不可用'); }));
        }
        host.chronicleMediaReady = Promise.all(jobs);
    }
    /**
     * 显示日记正文。format 为 markdown 时排版；纯文本原样显示，正文里的图片显示在原来的位置。
     * inlineImages: false 时只显示文字（列表卡片在下方另排小图，图片不重复出现）。
     * breaks: true 时 Markdown 里单个换行也换行。
     */
    function render(host, value, options = {}) {
        const text = String(value || ''), markdown = options.format === 'markdown', inline = options.inlineImages !== false;
        const limit = value => Number.isFinite(options.maxChars) ? value.slice(0, options.maxChars) : value;
        // 列表卡片上的摘要（compact）：段落之间的空行不占行数，同样几行里能多看到一些正文；行首的缩进保留。
        const tidy = value => options.compact ? value.replace(/^(?:[ \t\u3000]*\n)+/, '').replace(/\n(?:[ \t\u3000]*\n)+/g, '\n') : value;
        host.replaceChildren(); host.classList.toggle('chronicle-markdown', markdown);
        host.classList.toggle('chronicle-markdown-compact', markdown && Boolean(options.compact));
        host.classList.remove('chronicle-plain-rich', 'chronicle-plain-compact');
        host.dataset.bodyFormat = markdown ? 'markdown' : 'plain';
        if (markdown) {
            const content = fragment(text, { inlineImages: inline, breaks: Boolean(options.breaks) });
            if (content) { host.append(content); hydrate(host, options); return host; }
        }
        TOKEN.lastIndex = 0;
        if (!TOKEN.test(text)) { TOKEN.lastIndex = 0; host.textContent = limit(tidy(text)); return host; }
        TOKEN.lastIndex = 0;
        if (!inline) { host.textContent = limit(tidy(plainWithoutImages(text))); return host; }
        // 纯文本里的图片：文字段保留原有的空格和换行，图片按原位置单独成块。
        host.classList.add('chronicle-plain-rich'); host.classList.toggle('chronicle-plain-compact', Boolean(options.compact));
        let budget = Number.isFinite(options.maxChars) ? options.maxChars : Infinity;
        const doc = host.ownerDocument;
        for (const part of plainParts(text)) {
            if (budget <= 0) break;
            if (part.type === 'text') {
                const block = doc.createElement('div'); block.className = 'chronicle-plain-text';
                block.textContent = part.value.slice(0, budget); budget -= part.value.length; host.append(block);
            } else {
                const placeholder = doc.createElement('span'); placeholder.dataset.chronicleAsset = part.id; placeholder.dataset.caption = part.caption;
                placeholder.textContent = part.caption || T('图片'); host.append(placeholder);
            }
        }
        hydrate(host, options);
        return host;
    }
    function summary(value, format, limit = 220) {
        let text = String(value || '');
        if (format === 'markdown') {
            const content = fragment(text);
            if (content) {
                // 图片在摘要里写作“[图片]”，与备忘录一致。
                content.querySelectorAll('[data-chronicle-asset]').forEach(node => node.replaceWith(document.createTextNode(' ' + IMAGE_TEXT + ' ')));
                content.querySelectorAll('input[type=checkbox]').forEach(input => input.replaceWith(document.createTextNode(input.checked ? '☑ ' : '☐ ')));
                content.querySelectorAll('p,br,hr,h1,h2,h3,h4,h5,h6,blockquote,li,pre,tr').forEach(block => block.append(document.createTextNode(' ')));
                text = content.textContent;
            }
        } else text = text.replace(TOKEN, ' ' + IMAGE_TEXT + ' ');
        return text.replace(/\s+/g, ' ').trim().slice(0, limit);
    }
    function imageToken(id, caption = '') {
        if (!assetId('chronicle-asset:' + id)) throw new Error(T('图片标识无效'));
        return '![' + String(caption).replace(/\\/g, '\\\\').replace(/[\[\]]/g, '\\$&').replace(/\r?\n/g, ' ') + '](chronicle-asset:' + id + ')';
    }
    async function renderExportDocument(doc) {
        if (!doc.querySelector('style[data-chronicle-reading]')) {
            const style = doc.createElement('style'); style.dataset.chronicleReading = 'true';
            style.textContent = '.chronicle-plain-text{white-space:pre-wrap}.chronicle-inline-asset{display:block;margin:1em 0;break-inside:avoid}.chronicle-inline-asset img{display:block;max-width:100%;max-height:650px;object-fit:contain}.chronicle-image-caption{display:block;color:#64706b;font-size:.9em}.chronicle-markdown pre{white-space:pre-wrap}.chronicle-markdown table{border-collapse:collapse}.chronicle-markdown td,.chronicle-markdown th{border:1px solid #ccd3d0;padding:4px 8px}.chronicle-markdown blockquote{border-left:3px solid #8ba096;padding-left:12px;margin-left:0}';
            (doc.head || doc.documentElement).append(style);
        }
        for (const body of doc.querySelectorAll('.body[data-format]:not([data-rendered])')) {
            // 纯文本正文只有在含图片时才需要处理；其余保持原样（导出时是原文）。
            const markdown = body.dataset.format === 'markdown'; TOKEN.lastIndex = 0;
            if (!markdown && !TOKEN.test(body.textContent)) { TOKEN.lastIndex = 0; continue; }
            TOKEN.lastIndex = 0;
            const article = body.closest('article'), figures = Array.from(article.querySelectorAll('figure[data-attachment-id]'));
            const assets = figures.map(figure => ({ id: figure.dataset.attachmentId, kind: 'image', name: figure.dataset.name || '' }));
            const urls = new Map(figures.map(figure => [figure.dataset.attachmentId, figure.querySelector('img')?.src]));
            render(body, body.textContent, { format: markdown ? 'markdown' : 'plain', attachments: assets, getMedia: () => ({ urlForAttachment: async asset => urls.get(asset.id) }), openAttachment: null });
            await body.chronicleMediaReady;
            for (const figure of figures) if (Array.from(body.querySelectorAll('[data-chronicle-asset]')).some(node => node.dataset.chronicleAsset === figure.dataset.attachmentId)) figure.remove();
            body.style.whiteSpace = 'normal'; body.dataset.rendered = 'true';
        }
    }
    /** 打开一张图片（列表卡片下方的小图也用这个，和正文里的图片打开方式一致）。 */
    function open(attachment) { if (!mediaConfig.openAttachment || !attachment) return false; mediaConfig.openAttachment(attachment); return true; }
    return { render, summary, imageToken, renderExportDocument, plainParts, open, ready: host => host.chronicleMediaReady || Promise.resolve(), configure: options => { mediaConfig = { ...options }; } };
});
