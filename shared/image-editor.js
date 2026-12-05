/* 图片编辑：旋转、翻转、裁剪。备忘录、日记、待办里的图片共用，电脑与手机是同一份。
 *
 * 只在内存里处理：打开时读入原图，点“完成”后把结果交还给调用方（由它存进附件库，再换掉原来那一张的引用）；
 * 原图文件不改、不删。点“取消”，或没有任何改动就点“完成”，都不产生新图片（返回 null）。
 * 方向按图片自带的旋转信息显示，与页面里 <img> 看到的一致；导出时方向直接画进像素。
 * 导出按原图分辨率：PNG、GIF 和带透明的图片存成 PNG，其余存成 JPEG。
 *
 * 弹层是 <dialog>（showModal）：盖在其他弹层（包括待办详情）之上，焦点留在里面，Esc 取消。
 * 日记上锁时自动取消并关闭，不留在锁屏上面。
 */
(function (root, factory) { const api = factory(root); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleImageEditor = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境原样用中文。
    const T = (text, params, context) => {
        let api = globalThis.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole);
    };

    const JPEG_QUALITY = 0.92, DOWNSCALE_LIMIT = 4096, MAX_PIXELS = 50e6, PREVIEW_LIMIT = 2048, MAX_UPSCALE = 8, MIN_HANDLE_GAP = 36;
    const HANDLES = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw'];
    const RATIOS = ['free', 'original', '1:1', '4:3', '3:4', '16:9', '9:16'];
    const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

    // ------------------------------------------------------------------
    // 几何换算（纯函数）
    // 画面 = 原图先水平翻转（flip 为真时），再顺时针转 turns 个 90°。裁剪框用“画面”的像素坐标。
    // 矩阵写成 [a, b, c, d, e, f]：x' = a·x + c·y + e，y' = b·x + d·y + f（与 canvas 的 setTransform 相同）。
    // ------------------------------------------------------------------
    const normalTurns = turns => ((Math.round(turns) % 4) + 4) % 4;
    function viewSize(width, height, turns) { return normalTurns(turns) % 2 ? { width: height, height: width } : { width, height }; }
    function multiply(second, first) {
        return [second[0] * first[0] + second[2] * first[1], second[1] * first[0] + second[3] * first[1],
            second[0] * first[2] + second[2] * first[3], second[1] * first[2] + second[3] * first[3],
            second[0] * first[4] + second[2] * first[5] + second[4], second[1] * first[4] + second[3] * first[5] + second[5]];
    }
    /** 原图坐标 → 画面坐标。 */
    function viewMatrix(width, height, turns, flip) {
        const mirror = flip ? [-1, 0, 0, 1, width, 0] : [1, 0, 0, 1, 0, 0];
        const rotate = [[1, 0, 0, 1, 0, 0], [0, 1, -1, 0, height, 0], [-1, 0, 0, -1, width, height], [0, -1, 1, 0, 0, width]][normalTurns(turns)];
        return multiply(rotate, mirror);
    }
    const applyMatrix = (matrix, x, y) => ({ x: matrix[0] * x + matrix[2] * y + matrix[4], y: matrix[1] * x + matrix[3] * y + matrix[5] });
    /** 把看到的画面再转 90°：direction 为负向左（逆时针），否则向右（顺时针）。 */
    function turnState(state, direction) { return { turns: normalTurns(state.turns + (direction < 0 ? 3 : 1)), flip: Boolean(state.flip) }; }
    /** 把看到的画面左右翻转（不管之前转过几次，翻的都是眼前这个画面）。 */
    function flipState(state) { return { turns: normalTurns(4 - state.turns), flip: !state.flip }; }
    /** 画面转 90° 后，裁剪框跟着转。view 是转之前画面的宽高。 */
    function turnRect(rect, view, direction) {
        return direction < 0 ? { x: rect.y, y: view.width - rect.x - rect.width, width: rect.height, height: rect.width }
            : { x: view.height - rect.y - rect.height, y: rect.x, width: rect.height, height: rect.width };
    }
    function flipRect(rect, view) { return { x: view.width - rect.x - rect.width, y: rect.y, width: rect.width, height: rect.height }; }
    /** 比例的数值（宽 ÷ 高）；自由比例为 0。 */
    function ratioValue(key, view) {
        if (key === 'original') return view.width / view.height;
        const match = /^(\d+):(\d+)$/.exec(String(key || ''));
        return match && Number(match[2]) ? Number(match[1]) / Number(match[2]) : 0;
    }
    /** 画面转 90° 后，固定比例也跟着换：4:3 ↔ 3:4，16:9 ↔ 9:16；其余不变。 */
    function turnRatio(key) { const match = /^(\d+):(\d+)$/.exec(String(key || '')); return match && match[1] !== match[2] ? match[2] + ':' + match[1] : key; }
    const fullRect = view => ({ x: 0, y: 0, width: view.width, height: view.height });
    /** 画面里符合比例的最大裁剪框，尽量以 center 为中心。 */
    function fitRatio(view, ratio, center) {
        if (!(ratio > 0)) return fullRect(view);
        let width = view.width, height = width / ratio;
        if (height > view.height) { height = view.height; width = height * ratio; }
        const cx = center ? center.x : view.width / 2, cy = center ? center.y : view.height / 2;
        return { x: clamp(cx - width / 2, 0, view.width - width), y: clamp(cy - height / 2, 0, view.height - height), width, height };
    }
    function moveRect(rect, dx, dy, view) {
        return { x: clamp(rect.x + dx, 0, view.width - rect.width), y: clamp(rect.y + dy, 0, view.height - rect.height), width: rect.width, height: rect.height };
    }
    /**
     * 拖动拖柄后的裁剪框。handle：n/e/s/w（四边）、nw/ne/se/sw（四角）；dx、dy 是画面像素。
     * options.ratio > 0 时保持比例：拖角以对角为固定点；拖边以对边为固定点，另一方向以中线为轴对称伸缩。
     * 始终留在画面内，不小于 minWidth × minHeight（画面本身更小时以画面为准）。
     */
    function resizeRect(rect, handle, dx, dy, view, options) {
        const config = options || {}, ratio = config.ratio > 0 ? config.ratio : 0;
        const minWidth = Math.min(Math.max(1, config.minWidth || 1), view.width), minHeight = Math.min(Math.max(1, config.minHeight || 1), view.height);
        let left = rect.x, top = rect.y, right = rect.x + rect.width, bottom = rect.y + rect.height;
        const west = handle.includes('w'), east = handle.includes('e'), north = handle.includes('n'), south = handle.includes('s');
        if (!ratio) {
            if (west) left = clamp(left + dx, 0, right - minWidth);
            if (east) right = clamp(right + dx, left + minWidth, view.width);
            if (north) top = clamp(top + dy, 0, bottom - minHeight);
            if (south) bottom = clamp(bottom + dy, top + minHeight, view.height);
            return { x: left, y: top, width: right - left, height: bottom - top };
        }
        // 最小尺寸也要符合比例。
        const floorWidth = Math.max(minWidth, minHeight * ratio);
        if ((west || east) && (north || south)) {
            const anchorX = east ? left : right, anchorY = south ? top : bottom;
            // 手指主要往哪个方向动，就由哪个方向决定大小（只横着或只竖着拖也能缩放）。
            const growX = east ? dx : -dx, growY = south ? dy : -dy;
            const wantWidth = Math.abs(growX) >= Math.abs(growY) * ratio ? rect.width + growX : (rect.height + growY) * ratio;
            const roomWidth = east ? view.width - anchorX : anchorX, roomHeight = south ? view.height - anchorY : anchorY;
            const width = Math.min(Math.max(wantWidth, floorWidth), roomWidth, roomHeight * ratio), height = width / ratio;
            return { x: east ? anchorX : anchorX - width, y: south ? anchorY : anchorY - height, width, height };
        }
        if (west || east) {
            const anchorX = east ? left : right, middle = (top + bottom) / 2;
            const wantWidth = east ? right + dx - anchorX : anchorX - (left + dx);
            const roomWidth = east ? view.width - anchorX : anchorX, roomHeight = 2 * Math.min(middle, view.height - middle);
            const width = Math.min(Math.max(wantWidth, floorWidth), roomWidth, roomHeight * ratio), height = width / ratio;
            return { x: east ? anchorX : anchorX - width, y: middle - height / 2, width, height };
        }
        const anchorY = south ? top : bottom, middle = (left + right) / 2;
        const wantHeight = south ? bottom + dy - anchorY : anchorY - (top + dy);
        const roomHeight = south ? view.height - anchorY : anchorY, roomWidth = 2 * Math.min(middle, view.width - middle);
        const height = Math.min(Math.max(wantHeight, floorWidth / ratio), roomHeight, roomWidth / ratio), width = height * ratio;
        return { x: middle - width / 2, y: south ? anchorY : anchorY - height, width, height };
    }
    /** 取整到像素，并保证留在画面内、至少 1 像素。 */
    function roundRect(rect, view) {
        const width = clamp(Math.round(rect.width), 1, view.width), height = clamp(Math.round(rect.height), 1, view.height);
        return { x: clamp(Math.round(rect.x), 0, view.width - width), y: clamp(Math.round(rect.y), 0, view.height - height), width, height };
    }
    /** 有没有改动：转过、翻过，或裁掉了一部分。 */
    function isChanged(state, rect, view) {
        const box = roundRect(rect, view);
        return normalTurns(state.turns) !== 0 || Boolean(state.flip) || box.x !== 0 || box.y !== 0 || box.width !== view.width || box.height !== view.height;
    }
    /** 导出时 canvas 的变换：把裁剪框的左上角对到 (0,0)，再整体缩放 scale。 */
    function exportMatrix(width, height, state, rect, scale = 1) {
        const m = viewMatrix(width, height, state.turns, state.flip);
        return [scale * m[0], scale * m[1], scale * m[2], scale * m[3], scale * (m[4] - rect.x), scale * (m[5] - rect.y)];
    }

    // ------------------------------------------------------------------
    // 读图与导出
    // ------------------------------------------------------------------
    /** 按文件开头认类型（附件库里的原图扩展名统一是 .jpg，不能靠名字）。 */
    function sniffMime(bytes, fallback) {
        const b = bytes || [], text = (from, to) => String.fromCharCode(...Array.from(b.slice ? b.slice(from, to) : []));
        if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
        if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png';
        if (text(0, 3) === 'GIF') return 'image/gif';
        if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
        if (text(4, 8) === 'ftyp') return /^(avif|avis)$/.test(text(8, 12)) ? 'image/avif' : /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(text(8, 12)) ? 'image/heic' : (fallback || '');
        return fallback || '';
    }
    /** 存成什么格式：PNG、GIF 保持无损的 PNG；其他格式里带透明的也用 PNG；其余用 JPEG。 */
    function outputMime(sourceMime, hasAlpha) { return sourceMime === 'image/png' || sourceMime === 'image/gif' || hasAlpha ? 'image/png' : 'image/jpeg'; }
    function outputName(name, mime) {
        const base = String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
        return (base && !/^img_[A-Za-z0-9_-]+$/.test(base) ? base : 'image') + (mime === 'image/png' ? '.png' : '.jpg');
    }
    function tooLarge() { const error = new Error('image too large'); error.code = 'TOO_LARGE'; return error; }

    async function decode(blob, doc) {
        const win = doc.defaultView;
        if (typeof win.createImageBitmap === 'function') {
            try {
                const bitmap = await win.createImageBitmap(blob, { imageOrientation: 'from-image' });
                if (bitmap.width && bitmap.height) return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => { try { bitmap.close(); } catch (_) { /* 已释放 */ } } };
            } catch (_) { /* 旧内核不认这个选项，或格式不支持：换 <img> 再试 */ }
        }
        const url = win.URL.createObjectURL(blob);
        try {
            const image = new win.Image(); image.decoding = 'async'; image.src = url;
            if (image.decode) await image.decode(); else await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
            if (!image.naturalWidth || !image.naturalHeight) throw new Error('empty image');
            return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => win.URL.revokeObjectURL(url) };
        } catch (error) { win.URL.revokeObjectURL(url); throw error; }
    }
    /** 粗略看一眼有没有透明像素（缩到很小再看，足够区分照片和带透明底的图）。 */
    function detectAlpha(decoded, doc) {
        try {
            const canvas = doc.createElement('canvas'), size = 48; canvas.width = size; canvas.height = size;
            const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.drawImage(decoded.image, 0, 0, size, size);
            const data = ctx.getImageData(0, 0, size, size).data;
            for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
        } catch (_) { /* 读不了像素时按不透明处理 */ }
        return false;
    }
    /** 按原图分辨率导出裁剪、旋转后的图片；limit 给定时把长边缩到 limit 以内。 */
    async function render({ decoded, state, rect, mime, limit, document: doc }) {
        const scale = limit ? Math.min(1, limit / Math.max(rect.width, rect.height)) : 1;
        const width = Math.max(1, Math.round(rect.width * scale)), height = Math.max(1, Math.round(rect.height * scale));
        if (width * height > MAX_PIXELS) throw tooLarge();
        const canvas = doc.createElement('canvas'); canvas.width = width; canvas.height = height;
        let blob = null;
        try {
            const ctx = canvas.getContext('2d'); if (!ctx || canvas.width !== width || canvas.height !== height) throw tooLarge();
            if (mime === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); }
            // 不缩放时每个像素原样搬过去（只是换位置），不做插值，线条和文字不会发虚。
            if (scale === 1) ctx.imageSmoothingEnabled = false; else ctx.imageSmoothingQuality = 'high';
            ctx.setTransform(...exportMatrix(decoded.width, decoded.height, state, rect, scale));
            ctx.drawImage(decoded.image, 0, 0);
            blob = await new Promise(resolve => { try { canvas.toBlob(resolve, mime, mime === 'image/jpeg' ? JPEG_QUALITY : undefined); } catch (_) { resolve(null); } });
        } catch (error) { if (error && error.code === 'TOO_LARGE') throw error; blob = null; }
        finally { canvas.width = 0; canvas.height = 0; }
        if (!blob || !blob.size) throw tooLarge();
        return { blob, width, height, mime: blob.type || mime, downscaled: scale < 1 };
    }

    /**
     * 从附件库取原图（不是缩略图）。取不到（没下载到本机、下载失败）返回 null。
     * 附件库能直接读文件时读字节（file:// 地址画进 canvas 后不能导出）；测试用的简化附件库只有地址，就按地址取。
     */
    async function loadOriginal(media, id) {
        if (!media || !id) return null;
        const meta = (media.metadataFor && await media.metadataFor(id)) || { id, kind: 'image', mime: '', name: id, size: 0 };
        if (typeof media.ensureAttachment === 'function' && typeof media.readFile === 'function') {
            if (!await media.ensureAttachment(meta)) return null;
            const name = meta.original && meta.original.path || (media.fileName ? media.fileName(id) : id + '.jpg');
            const bytes = await media.readFile(name);
            if (!bytes || !bytes.length) return null;
            const blob = new Blob([bytes], { type: sniffMime(bytes, meta.mime) || 'image/jpeg' });
            return Object.assign(blob, { chronicleName: meta.name || '' });
        }
        if (typeof media.urlForAttachment !== 'function') return null;
        const url = await media.urlForAttachment(meta);
        if (!url) return null;
        const response = await fetch(url);
        if (!response.ok) return null;
        const blob = await response.blob();
        return Object.assign(blob, { chronicleName: meta.name || '' });
    }

    // ------------------------------------------------------------------
    // 界面
    // ------------------------------------------------------------------
    const ICONS = {
        left: '<path d="M4.5 9.5a7.5 7.5 0 1 1 1.9 7.6"/><path d="M4 4.5v5h5"/>',
        right: '<path d="M19.5 9.5a7.5 7.5 0 1 0-1.9 7.6"/><path d="M20 4.5v5h-5"/>',
        flip: '<path d="M12 3v18"/><path d="M8.5 7 4 12l4.5 5z"/><path d="M15.5 7 20 12l-4.5 5z" fill="currentColor"/>',
        reset: '<path d="M5 12a7 7 0 1 0 2.2-5.1"/><path d="M5 4.5v4.6h4.6"/><path d="M12 8.5V12l2.4 1.6"/>',
        crop: '<path d="M7 2.5v14.5h14.5"/><path d="M2.5 7H17v14.5"/>'
    };
    /** 小图标（线条画）。name：left / right / flip / reset / crop；别处的“编辑图片”按钮也用这里的裁剪图标。 */
    function icon(doc, name, size = 20, stroke = 1.8) {
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size));
        svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', String(stroke)); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true'); svg.classList.add('image-editor-icon'); svg.innerHTML = ICONS[name] || '';
        return svg;
    }
    const ratioLabel = key => key === 'free' ? T('自由') : key === 'original' ? T('原比例') : key;
    const isMobilePage = doc => Boolean(doc.defaultView && doc.defaultView.MobileChronicle) || Boolean(doc.body && (doc.body.classList.contains('compact') || doc.body.classList.contains('expanded')));

    let current = null;
    /**
     * 打开编辑器。options：
     *  source：图片（Blob / File），或返回它的函数（可以是异步的；返回 null 表示原图取不到）；
     *  name：原文件名，用来给结果起名；mobile：是否手机版式（缺省自动判断）；document：所在文档。
     * 返回 Promise：{ file, blob, width, height, mime, downscaled }，取消或没有改动时为 null。
     */
    function open(options) {
        const config = options || {}, doc = config.document || root.document;
        if (!doc || current) return Promise.resolve(null);
        const win = doc.defaultView, mobile = config.mobile === undefined ? isMobilePage(doc) : Boolean(config.mobile);
        const node = (tag, cls, text) => { const el = doc.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
        const button = (cls, label, run, iconName) => {
            const el = node('button', cls); el.type = 'button';
            if (iconName) el.append(icon(doc, iconName));
            el.append(node('span', 'image-editor-label', label)); el.addEventListener('click', run);
            return el;
        };

        const dialog = node('dialog', 'image-editor' + (mobile ? ' is-mobile' : ''));
        dialog.setAttribute('aria-label', T('编辑图片'));
        const panel = node('div', 'image-editor-panel'); panel.tabIndex = -1; panel.setAttribute('autofocus', '');
        const header = node('header', 'image-editor-header'), title = node('h2', 'image-editor-title', T('编辑图片')), sizeText = node('span', 'image-editor-size');
        sizeText.setAttribute('aria-live', 'polite'); header.append(title, sizeText);
        const stage = node('div', 'image-editor-stage'), wrap = node('div', 'image-editor-view'), canvas = node('canvas', 'image-editor-canvas');
        const clip = node('div', 'image-editor-clip'), shade = node('div', 'image-editor-shade'), frame = node('div', 'image-editor-crop'), grid = node('div', 'image-editor-grid');
        const status = node('p', 'image-editor-status', T('正在载入图片…')); status.setAttribute('role', 'status');
        frame.tabIndex = 0; frame.setAttribute('role', 'group'); frame.setAttribute('aria-label', T('裁剪框：方向键移动，按住 Shift 再按方向键调整大小'));
        clip.append(shade); frame.append(grid);
        for (const name of HANDLES) { const handle = node('span', 'image-editor-handle'); handle.dataset.handle = name; frame.append(handle); }
        wrap.hidden = true; wrap.append(canvas, clip, frame); stage.append(wrap, status);

        const tools = node('div', 'image-editor-tools'), actions = node('div', 'image-editor-actions'), ratios = node('div', 'image-editor-ratios');
        ratios.setAttribute('role', 'radiogroup'); ratios.setAttribute('aria-label', T('裁剪比例'));
        const turnLeft = button('image-editor-tool', T('向左旋转'), () => turn(-1), 'left'), turnRight = button('image-editor-tool', T('向右旋转'), () => turn(1), 'right');
        const mirror = button('image-editor-tool', T('水平翻转'), () => flip(), 'flip'), reset = button('image-editor-tool image-editor-reset', T('还原'), () => restore(), 'reset');
        actions.append(turnLeft, turnRight, mirror, reset);
        const ratioButtons = new Map();
        for (const key of RATIOS) {
            const chip = node('button', 'image-editor-ratio', ratioLabel(key)); chip.type = 'button'; chip.dataset.ratio = key; chip.setAttribute('role', 'radio');
            chip.addEventListener('click', () => chooseRatio(key)); ratioButtons.set(key, chip); ratios.append(chip);
        }
        tools.append(actions, ratios);
        const footer = node('footer', 'image-editor-footer'), message = node('span', 'image-editor-message'); message.setAttribute('role', 'status');
        const cancelButton = button('image-editor-cancel', T('取消'), () => close(null)), doneButton = button('image-editor-done', T('完成'), () => finish());
        footer.append(message, cancelButton, doneButton);
        panel.append(header, stage, tools, footer); dialog.append(panel);

        let decoded = null, sourceMime = '', sourceName = config.name || '', hasAlpha = false, state = { turns: 0, flip: false }, crop = null, ratioKey = 'free';
        let display = { scale: 1, scaleX: 1, scaleY: 1 }, busy = false, closed = false, allowDownscale = false, settle;
        const result = new Promise(resolve => { settle = resolve; });
        const view = () => viewSize(decoded.width, decoded.height, state.turns);
        const ready = () => Boolean(decoded) && !closed;

        function setBusy(next, text) {
            busy = Boolean(next); dialog.classList.toggle('is-busy', busy);
            for (const el of [turnLeft, turnRight, mirror, doneButton, ...ratioButtons.values()]) el.disabled = busy || !decoded;
            cancelButton.disabled = busy;
            if (text !== undefined) message.textContent = text;
            refresh();
        }
        /** 把预览画出来：画面已经按当前的旋转、翻转摆正，分辨率够屏幕显示即可。 */
        function paint() {
            const size = view(), ratio = Math.min(win.devicePixelRatio || 1, 3);
            const k = Math.min(1, PREVIEW_LIMIT / Math.max(size.width, size.height), Math.max(display.scale * ratio, 0.01));
            const width = Math.max(1, Math.round(size.width * k)), height = Math.max(1, Math.round(size.height * k));
            if (canvas.width !== width) canvas.width = width; if (canvas.height !== height) canvas.height = height;
            const ctx = canvas.getContext('2d'); if (!ctx) return;
            ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, width, height); ctx.imageSmoothingQuality = 'high';
            const m = viewMatrix(decoded.width, decoded.height, state.turns, state.flip), kx = width / size.width, ky = height / size.height;
            ctx.setTransform(kx * m[0], ky * m[1], kx * m[2], ky * m[3], kx * m[4], ky * m[5]);
            ctx.drawImage(decoded.image, 0, 0);
        }
        /** 按画面区的大小摆放图片（整张都看得到，四周留出拖柄的位置）。 */
        function layout() {
            if (!ready()) return;
            const style = win.getComputedStyle(stage), padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) || 0, padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) || 0;
            const size = view(), availWidth = Math.max(48, stage.clientWidth - padX), availHeight = Math.max(48, stage.clientHeight - padY);
            const scale = Math.min(availWidth / size.width, availHeight / size.height, MAX_UPSCALE);
            // 显示尺寸和位置都取整到像素：否则边缘会露出一丝没被压暗的画面。
            const width = Math.max(1, Math.round(size.width * scale)), height = Math.max(1, Math.round(size.height * scale));
            display = { scale, scaleX: width / size.width, scaleY: height / size.height, width, height };
            wrap.style.width = width + 'px'; wrap.style.height = height + 'px';
            wrap.style.left = Math.round((stage.clientWidth - width) / 2) + 'px'; wrap.style.top = Math.round((stage.clientHeight - height) / 2) + 'px';
            paint(); refresh();
        }
        /** 裁剪框、尺寸读数、按钮状态跟着当前状态走。 */
        function refresh() {
            if (!decoded || !crop) { reset.disabled = true; return; }
            const size = view(), box = roundRect(crop, size), sx = display.scaleX || display.scale, sy = display.scaleY || display.scale;
            for (const el of [frame, shade]) { el.style.left = crop.x * sx + 'px'; el.style.top = crop.y * sy + 'px'; el.style.width = crop.width * sx + 'px'; el.style.height = crop.height * sy + 'px'; }
            frame.classList.toggle('is-small', Math.min(crop.width * sx, crop.height * sy) < 76);
            sizeText.textContent = box.width + ' × ' + box.height;
            dialog.dataset.width = String(box.width); dialog.dataset.height = String(box.height); dialog.dataset.turns = String(state.turns); dialog.dataset.flip = String(state.flip);
            const changed = isChanged(state, crop, size) || ratioKey !== 'free';
            reset.disabled = busy || !changed;
            dialog.classList.toggle('is-changed', isChanged(state, crop, size));
            for (const [key, chip] of ratioButtons) { const on = key === ratioKey; chip.setAttribute('aria-checked', String(on)); chip.tabIndex = on ? 0 : -1; }
        }
        const limits = () => {
            const size = view(), gap = MIN_HANDLE_GAP / Math.max(display.scale, 0.0001);
            return { ratio: ratioValue(ratioKey, size), minWidth: Math.max(8, gap), minHeight: Math.max(8, gap) };
        };
        function turn(direction) {
            if (!ready() || busy) return;
            crop = turnRect(crop, view(), direction); state = turnState(state, direction); ratioKey = turnRatio(ratioKey);
            message.textContent = ''; layout();
        }
        function flip() {
            if (!ready() || busy) return;
            crop = flipRect(crop, view()); state = flipState(state);
            message.textContent = ''; paint(); refresh();
        }
        function restore() {
            if (!ready() || busy) return;
            state = { turns: 0, flip: false }; ratioKey = 'free'; crop = fullRect(view()); allowDownscale = false;
            message.textContent = ''; layout();
        }
        function chooseRatio(key) {
            if (!ready() || busy) return;
            ratioKey = key;
            const size = view(), value = ratioValue(key, size);
            if (value) crop = fitRatio(size, value, { x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 });
            refresh();
        }

        // 拖动：四角、四边调整大小，框内移动。鼠标、手指、触控笔都走 Pointer Events。
        function startDrag(event, mode) {
            if (!ready() || busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
            event.preventDefault(); event.stopPropagation();
            const target = event.currentTarget, id = event.pointerId, from = { x: event.clientX, y: event.clientY, rect: { ...crop } }, size = view(), bounds = limits();
            try { target.setPointerCapture(id); } catch (_) { /* 合成事件没有可捕获的指针 */ }
            frame.classList.add('is-dragging'); frame.dataset.dragging = mode;
            const move = next => {
                if (next.pointerId !== id) return;
                const dx = (next.clientX - from.x) / (display.scaleX || display.scale), dy = (next.clientY - from.y) / (display.scaleY || display.scale);
                crop = mode === 'move' ? moveRect(from.rect, dx, dy, size) : resizeRect(from.rect, mode, dx, dy, size, bounds);
                refresh();
            };
            const end = last => {
                if (last.pointerId !== id) return;
                target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', end); target.removeEventListener('pointercancel', end);
                try { target.releasePointerCapture(id); } catch (_) { /* 已释放 */ }
                frame.classList.remove('is-dragging'); delete frame.dataset.dragging; refresh();
            };
            target.addEventListener('pointermove', move); target.addEventListener('pointerup', end); target.addEventListener('pointercancel', end);
        }
        frame.addEventListener('pointerdown', event => { if (event.target === frame || event.target === grid) { startDrag(event, 'move'); frame.focus({ preventScroll: true }); } });
        for (const handle of frame.querySelectorAll('.image-editor-handle')) handle.addEventListener('pointerdown', event => startDrag(event, handle.dataset.handle));
        frame.addEventListener('keydown', event => {
            const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
            if (!step || !ready() || busy) return;
            event.preventDefault(); event.stopPropagation();
            const size = view(), unit = Math.max(1, Math.round(Math.max(size.width, size.height) / 100));
            crop = event.shiftKey ? resizeRect(crop, 'se', step[0] * unit, step[1] * unit, size, limits()) : moveRect(crop, step[0] * unit, step[1] * unit, size);
            refresh();
        });
        // 比例是一组单选：左右方向键在其中移动。
        ratios.addEventListener('keydown', event => {
            const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
            if (!delta || !ready() || busy) return;
            event.preventDefault(); event.stopPropagation();
            const next = RATIOS[(RATIOS.indexOf(ratioKey) + delta + RATIOS.length) % RATIOS.length];
            chooseRatio(next); ratioButtons.get(next).focus();
        });

        async function finish() {
            if (!ready() || busy) return;
            const size = view(), rect = roundRect(crop, size);
            if (!isChanged(state, crop, size)) { close(null); return; }
            const mime = outputMime(sourceMime, hasAlpha);
            setBusy(true, T('正在处理图片…'));
            // 让“正在处理”先显示出来，再开始占用主线程。
            await new Promise(resolve => win.setTimeout(resolve, 30));
            if (closed) return;
            try {
                const output = await render({ decoded, state, rect, mime, limit: allowDownscale ? DOWNSCALE_LIMIT : 0, document: doc });
                if (closed) return;
                const name = outputName(sourceName, output.mime);
                let file; try { file = new win.File([output.blob], name, { type: output.mime }); } catch (_) { file = Object.assign(output.blob, { name }); }
                close({ file, blob: output.blob, width: output.width, height: output.height, mime: output.mime, downscaled: output.downscaled });
            } catch (error) {
                if (closed) return;
                if (error && error.code === 'TOO_LARGE' && !allowDownscale) { allowDownscale = true; setBusy(false, T('图片太大，这台设备没法按原尺寸处理。再点一次“完成”，会缩小到长边 {n} 像素后保存。', { n: DOWNSCALE_LIMIT })); }
                else setBusy(false, T('图片没能处理，请重试；原图没有改动。'));
            }
        }

        const cleanups = [];
        function close(value) {
            if (closed) return; closed = true;
            for (const fn of cleanups.splice(0)) { try { fn(); } catch (_) { /* 清理失败不影响关闭 */ } }
            try { if (dialog.open) dialog.close(); } catch (_) { /* 已关闭 */ }
            dialog.remove();
            if (decoded) { decoded.release(); decoded = null; }
            canvas.width = 0; canvas.height = 0;
            if (current && current.dialog === dialog) current = null;
            settle(value || null);
        }
        // 系统发来的“关闭”（Esc；有的安卓内核把返回键也直接交给弹层）：走公共的返回键登记来关，
        // 这样同一次返回键里随后到达的其他监听知道已经处理过，不会再把底下的编辑器关掉。
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            const Layers = root.ChronicleContextMenu;
            if (Layers && typeof Layers.pushBackLayer === 'function' && typeof Layers.consumeBack === 'function') Layers.consumeBack(); else if (!busy) close(null);
        });
        // 被别处直接关掉（dialog.close()）时也按取消收尾，不留下“还开着”的状态。
        dialog.addEventListener('close', () => close(null));
        dialog.addEventListener('keydown', event => {
            // 按键到此为止：底下的编辑器还挂着自己的快捷键（Esc 关闭、保存等），不能让它们一起响应。
            event.stopPropagation();
            if (event.key === 'Escape') { event.preventDefault(); if (!busy) close(null); return; }
            if (event.key !== 'Enter' || event.isComposing || event.defaultPrevented) return;
            // 按钮上的回车照常触发那个按钮；其余位置的回车等于“完成”。
            if (event.target.closest && event.target.closest('button')) return;
            event.preventDefault(); finish();
        });
        for (const type of ['keyup', 'keypress']) dialog.addEventListener(type, event => event.stopPropagation());
        // 手机返回键：登记到公共的“最上层弹层”里，其他返回键监听先问到它，这次返回键就只关这个编辑器。
        const Menu = root.ChronicleContextMenu;
        if (Menu && typeof Menu.pushBackLayer === 'function') cleanups.push(Menu.pushBackLayer(() => { if (!busy) close(null); }));
        const app = root.Capacitor && root.Capacitor.Plugins && root.Capacitor.Plugins.App;
        if (app && typeof app.addListener === 'function') {
            let binding = null, released = false;
            Promise.resolve(app.addListener('backButton', () => { if (Menu && typeof Menu.consumeBack === 'function') Menu.consumeBack(); else if (!busy) close(null); }))
                .then(value => { if (released) value && value.remove && value.remove(); else binding = value; }).catch(() => {});
            cleanups.push(() => { released = true; if (binding) { const value = binding; binding = null; Promise.resolve().then(() => value.remove && value.remove()).catch(() => {}); } });
        }
        // 日记上锁：直接取消（改到一半的裁剪不保留），不让弹层留在锁屏上面。
        const locked = () => doc.documentElement.classList.contains('journal-locked') || doc.body.classList.contains('journal-locked');
        if (typeof win.MutationObserver === 'function') {
            const watcher = new win.MutationObserver(() => { if (locked()) close(null); });
            watcher.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] }); watcher.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
            cleanups.push(() => watcher.disconnect());
        }
        if (typeof win.ResizeObserver === 'function') { const sizes = new win.ResizeObserver(() => layout()); sizes.observe(stage); cleanups.push(() => sizes.disconnect()); }
        const onResize = () => layout(); win.addEventListener('resize', onResize); cleanups.push(() => win.removeEventListener('resize', onResize));

        (config.mount || doc.body).append(dialog);
        current = { dialog, close: () => close(null) };
        setBusy(false);
        try { dialog.showModal(); } catch (_) { dialog.setAttribute('open', ''); }
        if (locked()) { close(null); return result; }

        (async () => {
            let blob;
            try { blob = typeof config.source === 'function' ? await config.source() : config.source; } catch (_) { blob = null; }
            if (closed) return;
            if (!blob) { status.textContent = T('原图还没下载到本机，暂时不能编辑。'); status.classList.add('is-error'); return; }
            try {
                const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
                sourceMime = sniffMime(head, blob.type) || blob.type || '';
                if (!sourceName) sourceName = blob.name || blob.chronicleName || '';
                const loaded = await decode(blob, doc);
                if (closed) { loaded.release(); return; }
                decoded = loaded;
                hasAlpha = sourceMime !== 'image/jpeg' && sourceMime !== 'image/png' && sourceMime !== 'image/gif' && detectAlpha(decoded, doc);
            } catch (_) {
                if (!closed) { status.textContent = T('这张图片的格式暂时不能编辑。'); status.classList.add('is-error'); }
                return;
            }
            crop = fullRect(view()); status.hidden = true; wrap.hidden = false;
            setBusy(false); layout();
        })();
        return result;
    }

    return {
        open, loadOriginal, icon, isOpen: () => Boolean(current), close: () => { if (current) current.close(); },
        RATIOS, HANDLES, DOWNSCALE_LIMIT,
        geometry: { viewSize, viewMatrix, applyMatrix, turnState, flipState, turnRect, flipRect, ratioValue, turnRatio, fitRatio, moveRect, resizeRect, roundRect, isChanged, exportMatrix, sniffMime, outputMime, outputName }
    };
});
