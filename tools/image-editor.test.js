'use strict';
// 图片编辑（旋转、翻转、裁剪）：几何换算的单元测试；备忘录（独立页面）、日记和待办（真实的电脑页与手机页）里的整套操作。
// 全部使用合成图片和合成数据，页面只允许访问本机测试服务器，不联网。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model'), Native = require('../shared/diary-native');
const Editor = require('../shared/image-editor'), G = Editor.geometry;
const root = path.resolve(__dirname, '..');
let browser, desktopServer, mobileServer, desktopOrigin, mobileOrigin;

// ------------------------------------------------------------------
// 几何换算
// ------------------------------------------------------------------
const corners = (w, h) => ({ tl: [0, 0], tr: [w, 0], br: [w, h], bl: [0, h] });
const mapAll = (matrix, points) => Object.fromEntries(Object.entries(points).map(([name, [x, y]]) => { const p = G.applyMatrix(matrix, x, y); return [name, [p.x, p.y]]; }));
const STATES = [0, 1, 2, 3].flatMap(turns => [false, true].map(flip => ({ turns, flip })));

test('画面矩阵：四个角落到该去的位置（40×20 的图）', () => {
    const at = (turns, flip) => mapAll(G.viewMatrix(40, 20, turns, flip), corners(40, 20));
    assert.deepEqual(at(0, false), { tl: [0, 0], tr: [40, 0], br: [40, 20], bl: [0, 20] });
    // 向右转 90°：原来的左下角到了左上角，画面变成 20×40。
    assert.deepEqual(at(1, false), { tl: [20, 0], tr: [20, 40], br: [0, 40], bl: [0, 0] });
    assert.deepEqual(at(2, false), { tl: [40, 20], tr: [0, 20], br: [0, 0], bl: [40, 0] });
    // 向左转 90°（顺时针 270°）：原来的右上角到了左上角。
    assert.deepEqual(at(3, false), { tl: [0, 40], tr: [0, 0], br: [20, 0], bl: [20, 40] });
    assert.deepEqual(at(0, true), { tl: [40, 0], tr: [0, 0], br: [0, 20], bl: [40, 20] });
    for (const state of STATES) {
        const view = G.viewSize(40, 20, state.turns);
        for (const [x, y] of Object.values(at(state.turns, state.flip))) assert.ok(x >= 0 && x <= view.width && y >= 0 && y <= view.height, '角落在画面之外：' + JSON.stringify(state));
    }
    assert.deepEqual(G.viewSize(40, 20, 1), { width: 20, height: 40 });
    assert.deepEqual(G.viewSize(40, 20, 6), { width: 40, height: 20 });
});

test('旋转、翻转“眼前的画面”：状态换算与实际的几何变换一致，裁剪框跟着走', () => {
    const W = 50, H = 30, probes = { ...corners(W, H), inside: [12, 7] };
    for (const state of STATES) {
        const view = G.viewSize(W, H, state.turns), before = mapAll(G.viewMatrix(W, H, state.turns, state.flip), probes);
        const check = (next, move, label) => {
            const after = mapAll(G.viewMatrix(W, H, next.turns, next.flip), probes);
            for (const name of Object.keys(probes)) assert.deepEqual(after[name], move(before[name]), label + ' ' + JSON.stringify(state) + ' ' + name);
        };
        check(G.turnState(state, 1), ([x, y]) => [view.height - y, x], '向右转');
        check(G.turnState(state, -1), ([x, y]) => [y, view.width - x], '向左转');
        check(G.flipState(state), ([x, y]) => [view.width - x, y], '水平翻转');
        // 裁剪框：四个角经同样的变换后，正好是新裁剪框的四个角。
        const rect = { x: 5, y: 4, width: 11, height: 9 }, box = r => [[r.x, r.y], [r.x + r.width, r.y], [r.x + r.width, r.y + r.height], [r.x, r.y + r.height]].map(p => p.join(',')).sort();
        const moved = (r, move) => box(r).map(p => move(p.split(',').map(Number)).join(',')).sort();
        assert.deepEqual(box(G.turnRect(rect, view, 1)), moved(rect, ([x, y]) => [view.height - y, x]));
        assert.deepEqual(box(G.turnRect(rect, view, -1)), moved(rect, ([x, y]) => [y, view.width - x]));
        assert.deepEqual(box(G.flipRect(rect, view)), moved(rect, ([x, y]) => [view.width - x, y]));
    }
    // 转四次、左右各转一次、翻两次都回到原样。
    let state = { turns: 0, flip: false }, rect = { x: 5, y: 4, width: 11, height: 9 }, view = { width: W, height: H };
    for (let i = 0; i < 4; i++) { rect = G.turnRect(rect, view, 1); state = G.turnState(state, 1); view = G.viewSize(W, H, state.turns); }
    assert.deepEqual([state, rect], [{ turns: 0, flip: false }, { x: 5, y: 4, width: 11, height: 9 }]);
    assert.deepEqual(G.turnState(G.turnState({ turns: 2, flip: true }, 1), -1), { turns: 2, flip: true });
    assert.deepEqual(G.flipState(G.flipState({ turns: 3, flip: false })), { turns: 3, flip: false });
    assert.deepEqual(G.turnRect(G.turnRect(rect, { width: W, height: H }, 1), { width: H, height: W }, -1), rect);
});

test('比例与裁剪框：按比例取最大框、移动和缩放都留在画面内、不小于下限', () => {
    const view = { width: 1200, height: 800 };
    assert.equal(G.ratioValue('free', view), 0); assert.equal(G.ratioValue('original', view), 1.5); assert.equal(G.ratioValue('16:9', view), 16 / 9);
    assert.deepEqual(['4:3', '3:4', '16:9', '9:16', '1:1', 'free', 'original'].map(G.turnRatio), ['3:4', '4:3', '9:16', '16:9', '1:1', 'free', 'original']);
    assert.deepEqual(G.fitRatio(view, 1), { x: 200, y: 0, width: 800, height: 800 });
    assert.deepEqual(G.fitRatio(view, 1, { x: 100, y: 400 }), { x: 0, y: 0, width: 800, height: 800 }, '靠左时贴边，不出画面');
    assert.deepEqual(G.fitRatio(view, 16 / 9), { x: 0, y: 62.5, width: 1200, height: 675 });
    assert.deepEqual(G.fitRatio(view, 0), { x: 0, y: 0, width: 1200, height: 800 });
    const rect = { x: 100, y: 100, width: 400, height: 300 }, min = { minWidth: 40, minHeight: 40 };
    assert.deepEqual(G.moveRect(rect, 5000, -5000, view), { x: 800, y: 0, width: 400, height: 300 });
    // 自由比例：拖哪条边动哪条边。
    assert.deepEqual(G.resizeRect(rect, 'e', -100, 999, view, min), { x: 100, y: 100, width: 300, height: 300 });
    assert.deepEqual(G.resizeRect(rect, 'nw', 50, 20, view, min), { x: 150, y: 120, width: 350, height: 280 });
    assert.deepEqual(G.resizeRect(rect, 'se', 5000, 5000, view, min), { x: 100, y: 100, width: 1100, height: 700 }, '拖出画面时停在边上');
    assert.deepEqual(G.resizeRect(rect, 'w', 5000, 0, view, min), { x: 460, y: 100, width: 40, height: 300 }, '不会小于下限，也不会翻过去');
    assert.deepEqual(G.resizeRect(rect, 'n', 0, -5000, view, min), { x: 100, y: 0, width: 400, height: 400 });
    // 固定 4:3：拖角以对角为固定点；只横着拖也能缩小。
    const locked = { ...min, ratio: 4 / 3 };
    assert.deepEqual(G.resizeRect(rect, 'se', -100, 0, view, locked), { x: 100, y: 100, width: 300, height: 225 });
    assert.deepEqual(G.resizeRect(rect, 'se', 0, 60, view, locked), { x: 100, y: 100, width: 480, height: 360 });
    assert.deepEqual(G.resizeRect(rect, 'nw', -40, 0, view, locked), { x: 60, y: 70, width: 440, height: 330 });
    // 拖边：对边不动，另一方向以中线为轴伸缩。
    assert.deepEqual(G.resizeRect(rect, 'e', 80, 0, view, locked), { x: 100, y: 70, width: 480, height: 360 });
    assert.deepEqual(G.resizeRect(rect, 's', 0, -150, view, locked), { x: 200, y: 100, width: 200, height: 150 });
    for (const handle of Editor.HANDLES) for (const [dx, dy] of [[9999, 9999], [-9999, -9999], [9999, -9999], [-9999, 9999]]) {
        const out = G.resizeRect(rect, handle, dx, dy, view, locked);
        assert.ok(out.x >= -1e-6 && out.y >= -1e-6 && out.x + out.width <= view.width + 1e-6 && out.y + out.height <= view.height + 1e-6, handle + ' 超出画面：' + JSON.stringify(out));
        assert.ok(Math.abs(out.width / out.height - 4 / 3) < 1e-6, handle + ' 没保持比例');
        assert.ok(out.width >= 40 && out.height >= 40, handle + ' 小于下限：' + JSON.stringify(out));
    }
});

test('取整、是否改动、导出矩阵、格式与文件名', () => {
    const view = { width: 100, height: 60 };
    assert.deepEqual(G.roundRect({ x: 10.4, y: 0.6, width: 50.5, height: 80 }, view), { x: 10, y: 0, width: 51, height: 60 });
    assert.deepEqual(G.roundRect({ x: 99.9, y: 59.9, width: 0.2, height: 0.2 }, view), { x: 99, y: 59, width: 1, height: 1 });
    assert.equal(G.isChanged({ turns: 0, flip: false }, { x: 0.2, y: 0, width: 99.9, height: 60.3 }, view), false, '只差不到半个像素不算改动');
    assert.equal(G.isChanged({ turns: 0, flip: false }, { x: 0, y: 0, width: 99, height: 60 }, view), true);
    assert.equal(G.isChanged({ turns: 4, flip: false }, { x: 0, y: 0, width: 100, height: 60 }, view), false);
    assert.equal(G.isChanged({ turns: 1, flip: false }, { x: 0, y: 0, width: 60, height: 100 }, { width: 60, height: 100 }), true);
    assert.equal(G.isChanged({ turns: 0, flip: true }, { x: 0, y: 0, width: 100, height: 60 }, view), true);
    // 导出时裁剪框的左上角落在 (0,0)。
    for (const state of STATES) {
        const size = G.viewSize(100, 60, state.turns), rect = { x: 7, y: 9, width: 20, height: 30 }, matrix = G.exportMatrix(100, 60, state, rect, 0.5);
        const inverse = G.viewMatrix(100, 60, state.turns, state.flip), origin = [...Array(101).keys()].flatMap(x => [...Array(61).keys()].map(y => [x, y])).find(([x, y]) => { const p = G.applyMatrix(inverse, x, y); return p.x === rect.x && p.y === rect.y; });
        assert.ok(origin && size, '找不到裁剪框左上角对应的原图坐标');
        assert.deepEqual(G.applyMatrix(matrix, origin[0], origin[1]), { x: 0, y: 0 });
    }
    assert.equal(G.outputMime('image/png', false), 'image/png'); assert.equal(G.outputMime('image/gif', false), 'image/png');
    assert.equal(G.outputMime('image/jpeg', false), 'image/jpeg'); assert.equal(G.outputMime('image/webp', true), 'image/png'); assert.equal(G.outputMime('image/webp', false), 'image/jpeg'); assert.equal(G.outputMime('', false), 'image/jpeg');
    assert.equal(G.outputName('旅行 照片.HEIC', 'image/jpeg'), '旅行 照片.jpg'); assert.equal(G.outputName('img_' + 'a'.repeat(64), 'image/png'), 'image.png'); assert.equal(G.outputName('', 'image/jpeg'), 'image.jpg'); assert.equal(G.outputName('a/b:c?.png', 'image/png'), 'abc.png');
    assert.equal(G.sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg'); assert.equal(G.sniffMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])), 'image/png');
    assert.equal(G.sniffMime(new Uint8Array([0x47, 0x49, 0x46, 0x38])), 'image/gif'); assert.equal(G.sniffMime(new Uint8Array(12), 'image/bmp'), 'image/bmp'); assert.equal(G.sniffMime(new Uint8Array(12)), '');
});

// ------------------------------------------------------------------
// 页面测试
// ------------------------------------------------------------------
function serve(resolveFile) {
    return new Promise(resolve => {
        const server = http.createServer((request, response) => {
            let pathname; try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); } catch (_) { response.writeHead(400).end(); return; }
            const file = pathname.includes('..') ? null : resolveFile(pathname);
            if (!file) { response.writeHead(404).end(); return; }
            try { response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream'); response.end(fs.readFileSync(file)); }
            catch (_) { response.writeHead(404).end(); }
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}
before(async () => {
    desktopServer = await serve(pathname => pathname === '/index.html' || /^\/(scripts|shared|styles|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(js|css)$/.test(pathname) ? path.join(root, pathname) : null);
    // 手机页：共享脚本和样式直接取 shared/ 里的当前版本（安装包里的副本由 copy-shared.js 生成）。
    mobileServer = await serve(pathname => {
        if (pathname === '/index.html') return path.join(root, 'mobile/www/index.html');
        if (!/^\/(js|css|vendor)\/[a-zA-Z0-9_./-]+$/.test(pathname)) return null;
        const shared = path.join(root, 'shared', path.basename(pathname));
        return (pathname.startsWith('/js/shared/') || pathname.startsWith('/css/')) && fs.existsSync(shared) ? shared : path.join(root, 'mobile/www', pathname);
    });
    desktopOrigin = 'http://127.0.0.1:' + desktopServer.address().port; mobileOrigin = 'http://127.0.0.1:' + mobileServer.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHRONICLE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
after(async () => { await browser?.close(); for (const server of [desktopServer, mobileServer]) if (server) await new Promise(resolve => server.close(resolve)); });

/** 页面里的合成图片工具：四个象限颜色不同（左上红、右上绿、左下蓝、右下黄），以及读回结果的检查。 */
const HELPERS = () => {
    window.testImage = async (type = 'image/png', width = 60, height = 40, name = '合成四色图') => {
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; const g = canvas.getContext('2d');
        [['#ff0000', 0, 0], ['#00ff00', 1, 0], ['#0000ff', 0, 1], ['#ffff00', 1, 1]].forEach(([color, cx, cy]) => { g.fillStyle = color; g.fillRect(cx * width / 2, cy * height / 2, width / 2, height / 2); });
        const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 1));
        return new File([blob], name + (type === 'image/png' ? '.png' : '.jpg'), { type });
    };
    window.pasteImage = async (target, type, width, height) => {
        const data = new DataTransfer(); data.items.add(await window.testImage(type, width, height));
        (typeof target === 'string' ? document.querySelector(target) : target).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    };
    const colorName = ([r, g, b]) => r > 180 && g > 180 && b < 90 ? '黄' : r > 180 && g < 90 && b < 90 ? '红' : g > 180 && r < 90 && b < 90 ? '绿' : b > 180 && r < 90 && g < 90 ? '蓝' : [r, g, b].join(',');
    /** 从附件库读回一张图片：尺寸、格式和四个象限中心的颜色。 */
    window.inspectImage = async (media, id) => {
        const bytes = await media.readFile(media.fileName(id)); if (!bytes) return null;
        const mime = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : 'other', bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height; const g = canvas.getContext('2d'); g.drawImage(bitmap, 0, 0);
        const at = (fx, fy) => colorName(g.getImageData(Math.floor(bitmap.width * fx), Math.floor(bitmap.height * fy), 1, 1).data);
        return { width: bitmap.width, height: bitmap.height, mime, colors: [at(.25, .25), at(.75, .25), at(.25, .75), at(.75, .75)].join('') };
    };
    /** 附件库里的原图文件（不含缩略图和索引）。 */
    window.imageFiles = async media => (await media.listFiles()).filter(name => /^img_[a-f0-9]+\.jpg$/.test(name)).sort();
    window.pointerTypes = []; document.addEventListener('pointerdown', event => window.pointerTypes.push(event.pointerType), true);
};
const editor = page => page.locator('dialog.image-editor[open]');
/** 留一张截图供人工核对（.mac-build 不进安装包，也不进仓库）。 */
async function shot(page, name) { const dir = path.join(root, '.mac-build/image-editor-verification'); fs.mkdirSync(dir, { recursive: true }); await page.screenshot({ path: path.join(dir, name + '.png'), animations: 'disabled' }); }
async function openEditor(page, figure) {
    await figure.scrollIntoViewIfNeeded(); await figure.hover();
    await figure.getByRole('button', { name: '编辑图片', exact: true }).click();
    await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
}
const readout = page => editor(page).evaluate(node => ({ width: Number(node.dataset.width), height: Number(node.dataset.height), turns: Number(node.dataset.turns), flip: node.dataset.flip === 'true', text: node.querySelector('.image-editor-size').textContent }));
const tool = (page, name) => editor(page).getByRole('button', { name, exact: true });
const done = async page => { await tool(page, '完成').click(); await page.waitForSelector('dialog.image-editor', { state: 'detached' }); };
/** 用鼠标把一个拖柄拖动 (dx, dy) 个屏幕像素。 */
async function dragHandle(page, handle, dx, dy) {
    const box = await editor(page).locator('.image-editor-handle[data-handle="' + handle + '"]').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2); await page.mouse.move(x + dx, y + dy); await page.mouse.up();
}

// ---------- 备忘录（独立页面，真实的附件库 + 内存存储） ----------
async function memoPage(t, { width = 1100, height = 900, touch = false } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, timezoneId: 'Asia/Shanghai' }); t.after(() => context.close());
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message)); t.after(() => assert.deepEqual(errors, [], '页面不可出现未捕获异常'));
    // 页面放在本机地址下（内容由这里直接给出）：附件库算内容哈希要用 crypto.subtle，about:blank 里没有。其余请求一律拦掉。
    const harness = desktopOrigin + '/memo-harness.html', html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body' + (touch ? ' class="compact"' : '') + ' style="margin:0;padding:12px;background:#f1f5f2;font-family:system-ui;box-sizing:border-box"><main id="memos" style="height:' + (height - 24) + 'px"></main></body></html>';
    await context.route('**/*', route => route.request().url() === harness ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : route.abort());
    await page.goto(harness);
    for (const file of ['shared/markdown-editor.css', 'shared/emoji-picker.css', 'shared/diary-markdown.css', 'shared/memo-view.css', 'shared/context-menu.css', 'shared/image-editor.css']) await page.addStyleTag({ path: path.join(root, file) });
    for (const file of ['shared/context-menu.js', 'shared/diary-attachments.js', 'shared/media-store.js', 'shared/image-editor.js', 'shared/memo-images.js', 'vendor/marked.min.js', 'vendor/dompurify/purify.min.js', 'shared/diary-markdown.js', 'shared/text-indent.js', 'shared/emoji-picker.js', 'shared/markdown-editor.js', 'shared/memo-model.js', 'shared/memo-view.js']) await page.addScriptTag({ path: path.join(root, file) });
    await page.evaluate(HELPERS);
    await page.evaluate(() => {
        const files = new Map(), urls = new Map();
        window.media = CalendarMediaStore.create({ autoFlush: false, storage: { has: async n => files.has(n), write: async (n, b) => { files.set(n, new Uint8Array(b)); }, readBase64: async n => files.has(n) ? CalendarMediaStore.bytesToBase64(files.get(n)) : null,
            url: async (n, mime) => { if (!urls.has(n)) urls.set(n, URL.createObjectURL(new Blob([files.get(n)], { type: mime || 'image/png' }))); return urls.get(n); }, list: async () => [...files.keys()], remove: async n => files.delete(n) } });
        // 与 memo-view.test.js 相同的合成适配器（只保留这里用得到的部分）。
        const M = ChronicleMemoModel; window.memoDoc = M.createDocument(); let sequence = 0; const drafts = new Map();
        window.adapter = { list: async args => M.list(memoDoc, args), get: async id => M.get(memoDoc, id),
            save: async patch => { const result = M.save(memoDoc, patch, { deviceId: 'fixture', now: Date.now() + (++sequence) }); memoDoc = result.doc || result; return M.get(memoDoc, patch.id); },
            trash: async patch => M.get(memoDoc, patch.id), restore: async patch => M.get(memoDoc, patch.id), history: async id => M.history(memoDoc, id), restoreRevision: async patch => M.get(memoDoc, patch.id),
            saveDraft: async draft => drafts.set(draft.id, structuredClone(draft)), getDraft: async id => drafts.get(id), listDrafts: async () => [...drafts.values()], clearDraft: async ({ id, savedAt }) => { if (drafts.get(id)?.savedAt <= savedAt) drafts.delete(id); },
            subscribe: () => () => {}, syncNow: async () => {}, exportDocument: async () => {}, exportAll: async () => {}, importBackup: async () => {}, purge: async () => ({ status: 'unchanged', count: 0 }), emptyTrash: async () => ({ status: 'unchanged', count: 0 }) };
        window.view = ChronicleMemoView.create(document.getElementById('memos'), adapter, { getMedia: () => media }); view.setVisible(true);
    });
    await page.getByRole('button', { name: '＋ 新建', exact: true }).click();
    await page.getByLabel('备忘录标题').fill('合成带图备忘');
    return page;
}
const memoBody = page => page.locator('.memo-body').inputValue();
const tokenIds = text => [...text.matchAll(/chronicle-asset:(img_[a-f0-9]+)/g)].map(match => match[1]);
/** 往备忘录正文里粘贴一张合成图片，等它出现在图文编辑里。 */
async function addMemoImage(page, count, type = 'image/png', width = 60, height = 40) {
    const target = count === 1 ? '.memo-body' : '.memo-flow .memo-flow-text:last-of-type';
    if (count > 1) await page.evaluate(() => { const el = [...document.querySelectorAll('.memo-flow-text')].at(-1); el.focus(); el.setSelectionRange(el.value.length, el.value.length); el.dispatchEvent(new Event('select')); });
    await page.evaluate(([target, type, width, height]) => window.pasteImage(target, type, width, height), [target, type, width, height]);
    await page.waitForFunction(count => document.querySelectorAll('.memo-flow-image img[src]').length === count && [...document.querySelectorAll('.memo-flow-image img')].every(img => img.naturalWidth > 0), count);
}

test('备忘录（电脑）：图片上多了“编辑图片”；向右转后宽高互换、方向正确，只换这一张，原图文件还在', async t => {
    const page = await memoPage(t);
    await page.getByLabel('备忘录正文', { exact: true }).fill('第一段文字\n第二段文字');
    await page.getByLabel('备忘录正文', { exact: true }).evaluate(el => { el.focus(); el.setSelectionRange(5, 5); });
    await addMemoImage(page, 1);
    const before = await memoBody(page), [oldId] = tokenIds(before);
    assert.equal(before, '第一段文字\n![图片](chronicle-asset:' + oldId + ')\n第二段文字');
    const figure = page.locator('.memo-flow-image').first();
    assert.deepEqual(await figure.locator('.memo-flow-tool').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), ['在图片上方加一行', '图片上移', '图片下移', '在图片下方加一行', '编辑图片', '删除图片']);
    await openEditor(page, figure);
    assert.deepEqual(await readout(page), { width: 60, height: 40, turns: 0, flip: false, text: '60 × 40' });
    assert.equal(await tool(page, '还原').isDisabled(), true, '没有改动时“还原”不可用');
    // 弹层在最上层、焦点在里面；图片整张可见，裁剪框贴着图片四边。
    assert.equal(await page.evaluate(() => document.querySelector('dialog.image-editor').matches(':modal') && document.querySelector('dialog.image-editor').contains(document.activeElement)), true);
    const geometry = await editor(page).evaluate(node => { const r = sel => node.querySelector(sel).getBoundingClientRect().toJSON(); return { stage: r('.image-editor-stage'), view: r('.image-editor-view'), crop: r('.image-editor-crop'), panel: r('.image-editor-panel') }; });
    assert.ok(geometry.view.left >= geometry.stage.left + 14 && geometry.view.right <= geometry.stage.right - 14 && geometry.view.top >= geometry.stage.top + 14 && geometry.view.bottom <= geometry.stage.bottom - 14, '图片四周要留出拖柄的位置');
    assert.ok(Math.abs(geometry.crop.left - geometry.view.left) <= 1.5 && Math.abs(geometry.crop.width - geometry.view.width) <= 3 && Math.abs(geometry.crop.height - geometry.view.height) <= 3, '打开时裁剪框是整张图');
    assert.ok(geometry.panel.width <= 1100 && geometry.panel.left > 0, '电脑上是居中的弹窗');
    await tool(page, '向右旋转').click();
    assert.deepEqual(await readout(page), { width: 40, height: 60, turns: 1, flip: false, text: '40 × 60' });
    assert.equal(await tool(page, '还原').isDisabled(), false);
    await done(page);
    await page.waitForFunction(old => !document.querySelector('.memo-body').value.includes(old), oldId);
    const after = await memoBody(page), [newId] = tokenIds(after);
    assert.notEqual(newId, oldId); assert.equal(after, '第一段文字\n![图片](chronicle-asset:' + newId + ')\n第二段文字', '只换了这一张的编号，说明文字和前后文不动');
    assert.deepEqual(await page.evaluate(id => inspectImage(media, id), newId), { width: 40, height: 60, mime: 'image/png', colors: '蓝红黄绿' }, '左下角转到了左上角');
    assert.deepEqual(await page.evaluate(id => inspectImage(media, id), oldId), { width: 60, height: 40, mime: 'image/png', colors: '红绿蓝黄' }, '原图文件原样留着');
    await page.waitForFunction(() => document.querySelector('.memo-flow-image img')?.naturalWidth === 40);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('memo-flow-image')), true, '编辑完焦点回到这张图片');
    assert.equal(await page.evaluate(() => view.flush()), true);
    assert.equal(await page.evaluate(() => ChronicleMemoModel.list(memoDoc)[0].body), after, '照常自动保存');
});

test('备忘录（电脑）：向左转、水平翻转、转了再翻；取消和“没改动就完成”都不产生新图片', async t => {
    const page = await memoPage(t);
    await addMemoImage(page, 1);
    const figure = page.locator('.memo-flow-image').first(), original = await memoBody(page), files = await page.evaluate(() => imageFiles(media));
    assert.equal(files.length, 1);
    // 取消（按钮、Esc）：正文和附件库都不变。
    await openEditor(page, figure); await tool(page, '向左旋转').click(); await tool(page, '取消').click(); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    await openEditor(page, figure); await tool(page, '水平翻转').click(); await page.keyboard.press('Escape'); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    assert.equal(await page.locator('.memo-editor, .memo-body').first().isVisible().catch(() => true), true);
    // 没有改动（包括转一圈回到原样）直接点完成：不重新编码、不产生新图片。
    await openEditor(page, figure); await done(page);
    await openEditor(page, figure); for (let i = 0; i < 4; i++) await tool(page, '向右旋转').click(); await tool(page, '水平翻转').click(); await tool(page, '水平翻转').click();
    assert.deepEqual(await readout(page), { width: 60, height: 40, turns: 0, flip: false, text: '60 × 40' }); await done(page);
    assert.equal(await memoBody(page), original); assert.deepEqual(await page.evaluate(() => imageFiles(media)), files, '附件库里没有多出文件');
    const edit = async steps => {
        await openEditor(page, page.locator('.memo-flow-image').first()); for (const name of steps) await tool(page, name).click();
        const previous = tokenIds(await memoBody(page))[0]; await done(page);
        await page.waitForFunction(old => !document.querySelector('.memo-body').value.includes(old), previous);
        return page.evaluate(id => inspectImage(media, id), tokenIds(await memoBody(page))[0]);
    };
    // 每次都从上一次的结果接着改：向左转 → 再水平翻转 → 回车完成（焦点在弹层上）。
    assert.deepEqual(await edit(['向左旋转']), { width: 40, height: 60, mime: 'image/png', colors: '绿黄红蓝' }, '向左转：右上角到了左上角');
    assert.deepEqual(await edit(['水平翻转']), { width: 40, height: 60, mime: 'image/png', colors: '黄绿蓝红' }, '水平翻转：左右对调');
    await openEditor(page, page.locator('.memo-flow-image').first()); await tool(page, '向右旋转').click(); await tool(page, '水平翻转').click();
    // 转过之后再翻，翻的是眼前的画面（左右对调），不是原图的左右。
    const previous = tokenIds(await memoBody(page))[0];
    await editor(page).locator('.image-editor-crop').focus(); await page.keyboard.press('Enter'); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    await page.waitForFunction(old => !document.querySelector('.memo-body').value.includes(old), previous);
    assert.deepEqual(await page.evaluate(id => inspectImage(media, id), tokenIds(await memoBody(page))[0]), { width: 60, height: 40, mime: 'image/png', colors: '黄蓝绿红' });
    assert.equal(await page.evaluate(() => imageFiles(media).then(list => list.length)), 4, '原图和三次结果各是一个文件，都没有被删');
});

test('备忘录（电脑）：拖边、拖角裁剪，固定比例，框内移动，键盘微调；两张图只改第二张；JPEG 仍存成 JPEG', async t => {
    const page = await memoPage(t);
    await page.getByLabel('备忘录正文', { exact: true }).fill('开头');
    await addMemoImage(page, 1, 'image/png', 600, 400); await addMemoImage(page, 2, 'image/jpeg', 600, 400);
    const [first, second] = tokenIds(await memoBody(page)); assert.notEqual(first, second);
    await openEditor(page, page.locator('.memo-flow-image').nth(1));
    const scale = await editor(page).evaluate(node => node.querySelector('.image-editor-view').getBoundingClientRect().width / 600);
    // 把右边往里拖一半：只剩左半边。
    await dragHandle(page, 'e', -300 * scale, 0);
    let size = await readout(page); assert.ok(Math.abs(size.width - 300) <= 2 && size.height === 400, '拖右边后 ' + JSON.stringify(size));
    assert.equal(await editor(page).locator('.image-editor-crop').evaluate(node => node.classList.contains('is-dragging')), false, '松手后不再显示三分线');
    // 拖动过程中显示三分线。
    const handle = await editor(page).locator('.image-editor-handle[data-handle="s"]').boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down(); await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 - 200 * scale);
    assert.equal(await editor(page).locator('.image-editor-crop').evaluate(node => node.classList.contains('is-dragging')), true);
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.image-editor-grid')).opacity) > 0.9);   // 三分线是渐显的
    await page.mouse.up(); size = await readout(page); assert.ok(Math.abs(size.width - 300) <= 2 && Math.abs(size.height - 200) <= 2, '再拖下边后 ' + JSON.stringify(size));
    await done(page); await page.waitForFunction(old => !document.querySelector('.memo-body').value.includes(old), second);
    let ids = tokenIds(await memoBody(page)); assert.equal(ids[0], first, '第一张没有动'); assert.equal(ids.length, 2);
    let result = await page.evaluate(id => inspectImage(media, id), ids[1]);
    assert.ok(Math.abs(result.width - 300) <= 2 && Math.abs(result.height - 200) <= 2 && result.mime === 'image/jpeg' && result.colors === '红红红红', '左上四分之一全是红色，仍是 JPEG：' + JSON.stringify(result));
    assert.equal((await memoBody(page)).startsWith('开头\n![图片](chronicle-asset:' + first + ')\n'), true, '前面的文字和第一张图片原样不动');
    // 第一张：选 1:1 → 最大的正方形，居中；框内拖动移到最左；键盘再往右挪。
    await openEditor(page, page.locator('.memo-flow-image').first());
    await editor(page).getByRole('radio', { name: '1:1', exact: true }).click();
    assert.deepEqual(await readout(page).then(value => [value.width, value.height]), [400, 400]);
    assert.equal(await editor(page).getByRole('radio', { name: '1:1', exact: true }).getAttribute('aria-checked'), 'true');
    const crop = await editor(page).locator('.image-editor-crop').boundingBox(), view = await editor(page).locator('.image-editor-view').boundingBox();
    assert.ok(Math.abs((crop.x - view.x) - 100 * scale) <= 2, '正方形居中');
    await page.mouse.move(crop.x + crop.width / 2, crop.y + crop.height / 2); await page.mouse.down(); await page.mouse.move(crop.x + crop.width / 2 - 400, crop.y + crop.height / 2 + 300); await page.mouse.up();
    const moved = await editor(page).locator('.image-editor-crop').boundingBox();
    assert.ok(Math.abs(moved.x - view.x) <= 1.5 && Math.abs(moved.width - crop.width) <= 1 && Math.abs(moved.y - crop.y) <= 1.5, '框内拖动只移动、不出画面：' + JSON.stringify(moved));
    // 固定比例时拖角仍是正方形。
    await dragHandle(page, 'se', -100 * scale, 0);
    size = await readout(page); assert.ok(Math.abs(size.width - 300) <= 2 && Math.abs(size.width - size.height) <= 1, '1:1 下拖角：' + JSON.stringify(size));
    // 转 90° 后 4:3 变成 3:4。
    await editor(page).getByRole('radio', { name: '4:3', exact: true }).click(); await tool(page, '向右旋转').click();
    assert.equal(await editor(page).getByRole('radio', { name: '3:4', exact: true }).getAttribute('aria-checked'), 'true');
    size = await readout(page); assert.ok(Math.abs(size.width / size.height - 3 / 4) < 0.01, '转过后比例跟着换：' + JSON.stringify(size));
    // 还原：回到整张、自由比例。
    await tool(page, '还原').click();
    assert.deepEqual(await readout(page), { width: 600, height: 400, turns: 0, flip: false, text: '600 × 400' });
    assert.equal(await editor(page).getByRole('radio', { name: '自由', exact: true }).getAttribute('aria-checked'), 'true');
    // 键盘：Shift+方向键缩小，方向键移动。
    await editor(page).locator('.image-editor-crop').focus(); for (let i = 0; i < 50; i++) await page.keyboard.press('Shift+ArrowLeft'); for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowRight');
    size = await readout(page); assert.deepEqual([size.width, size.height], [300, 400]);
    assert.ok(Math.abs((await editor(page).locator('.image-editor-crop').boundingBox()).x - view.x - 150 * scale) <= 1.5, '方向键把裁剪框往右移了 150 像素');
    await done(page); await page.waitForFunction(old => !document.querySelector('.memo-body').value.includes(old), first);
    ids = tokenIds(await memoBody(page)); result = await page.evaluate(id => inspectImage(media, id), ids[0]);
    assert.deepEqual(result, { width: 300, height: 400, mime: 'image/png', colors: '红绿蓝黄' }, 'x 从 150 到 450：左右各一半，仍是 PNG');
});

test('备忘录（手机版式）：占满屏幕、按钮在下方；手指拖动拖柄有效，拖柄热区够大；返回键只关编辑器', async t => {
    const page = await memoPage(t, { width: 390, height: 844, touch: true });
    await page.evaluate(() => {
        window.backListeners = [];
        window.Capacitor = { Plugins: { App: { addListener: (name, callback) => { const item = { name, callback }; backListeners.push(item); return Promise.resolve({ remove: async () => { backListeners = backListeners.filter(entry => entry !== item); } }); } } } };
        // 底下那一层自己的返回键监听（比如备忘录编辑页）：先问公共的 consumeBack，没被处理才轮到自己。
        window.lowerBack = 0; Capacitor.Plugins.App.addListener('backButton', () => { if (ChronicleContextMenu.consumeBack()) return; lowerBack++; });
    });
    await addMemoImage(page, 1, 'image/png', 600, 400);
    const before = await memoBody(page), figure = page.locator('.memo-flow-image').first();
    await figure.scrollIntoViewIfNeeded(); await figure.getByRole('button', { name: '编辑图片', exact: true }).tap();
    await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
    assert.equal(await editor(page).evaluate(node => node.classList.contains('is-mobile')), true, '手机页面自动用手机版式');
    const layout = await editor(page).evaluate(node => { const r = sel => node.querySelector(sel).getBoundingClientRect().toJSON(); return { panel: r('.image-editor-panel'), stage: r('.image-editor-stage'), view: r('.image-editor-view'), tools: r('.image-editor-tools'), done: r('.image-editor-done'), cancel: r('.image-editor-cancel'), handle: r('.image-editor-handle[data-handle="se"]'), edge: r('.image-editor-handle[data-handle="e"]'), rotate: r('.image-editor-tool'), ratio: r('.image-editor-ratio'), overflow: document.documentElement.scrollWidth > innerWidth }; });
    assert.ok(layout.panel.width >= 389 && layout.panel.height >= 843, '占满屏幕：' + JSON.stringify(layout.panel));
    assert.ok(layout.tools.top >= layout.stage.bottom - 1 && layout.done.top > layout.tools.top && layout.done.bottom <= 844 && layout.cancel.bottom <= 844, '工具和“取消 / 完成”都在画面下方、屏幕之内');
    assert.ok(layout.done.height >= 43.5 && layout.cancel.height >= 43.5 && layout.rotate.height >= 43.5 && layout.ratio.height >= 35.5, '按钮够大（量出来偶尔差一丝，留半像素）');
    assert.ok(layout.handle.width >= 39.5 && layout.handle.height >= 39.5 && layout.edge.width >= 39.5, '拖柄的触摸范围不小于 40px：' + JSON.stringify(layout.handle));
    assert.ok(layout.view.left >= 24 && layout.view.right <= 390 - 24, '图片离屏幕左右边缘至少 24px，拖柄不贴边');
    assert.equal(layout.overflow, false);
    // 手指（触摸）把左边往里拖一半。
    const client = await page.context().newCDPSession(page), edge = await editor(page).locator('.image-editor-handle[data-handle="w"]').boundingBox(), scale = layout.view.width / 600;
    const x = edge.x + edge.width / 2, y = edge.y + edge.height / 2, touch = (type, px) => client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y, id: 1 }] });
    await page.evaluate(() => { window.pointerTypes.length = 0; });
    await touch('touchStart', x); for (let step = 1; step <= 6; step++) await touch('touchMove', x + 300 * scale * step / 6); await touch('touchEnd', 0);
    assert.deepEqual(await page.evaluate(() => window.pointerTypes), ['touch'], '这次拖动确实是触摸');
    const size = await readout(page); assert.ok(Math.abs(size.width - 300) <= 3 && size.height === 400, '手指拖动后 ' + JSON.stringify(size));
    // 返回键：只关图片编辑，底下那一层不动；正文没有变。
    const back = () => page.evaluate(() => backListeners.filter(item => item.name === 'backButton').forEach(item => item.callback({ canGoBack: false })));
    assert.equal(await page.evaluate(() => backListeners.length), 2, '编辑器打开期间才登记自己的返回键监听');
    await back(); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    assert.equal(await page.evaluate(() => window.lowerBack), 0, '同一次返回键不会再关掉底下的页面');
    await page.waitForFunction(() => backListeners.length === 1); assert.equal(await memoBody(page), before);
    await page.waitForTimeout(450); await back(); assert.equal(await page.evaluate(() => window.lowerBack), 1, '编辑器关掉后，返回键照常交给底下那一层');
    // 再开一次，这次裁掉左半边并保存。
    await figure.getByRole('button', { name: '编辑图片', exact: true }).tap(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
    await touch('touchStart', x); for (let step = 1; step <= 6; step++) await touch('touchMove', x + 300 * scale * step / 6); await touch('touchEnd', 0);
    const [oldId] = tokenIds(before); await editor(page).locator('.image-editor-done').tap(); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    await page.waitForFunction(old => !document.querySelector('.memo-body').value.includes(old), oldId);
    const result = await page.evaluate(id => inspectImage(media, id), tokenIds(await memoBody(page))[0]);
    assert.ok(Math.abs(result.width - 300) <= 3 && result.height === 400 && result.colors === '绿绿黄黄', '只剩右半边：' + JSON.stringify(result));
});

test('备忘录：同一张图片出现两次只换点的那一张；编辑期间正文被重新载入也能对上；图片已被删掉或没存成时正文不变', async t => {
    const page = await memoPage(t);
    await page.getByLabel('备忘录正文', { exact: true }).fill('开头');
    await addMemoImage(page, 1); await addMemoImage(page, 2);
    const before = await memoBody(page), [same] = tokenIds(before);
    assert.equal(before, '开头\n![图片](chronicle-asset:' + same + ')\n![图片](chronicle-asset:' + same + ')', '两处是同一张图片（同一个编号）');
    // 编辑第二处；编辑器开着时正文被别处重新写入一次（内容相同，相当于同步后重新载入）。
    await openEditor(page, page.locator('.memo-flow-image').nth(1)); await tool(page, '向右旋转').click();
    await page.evaluate(() => { const body = document.querySelector('.memo-body'); body.value = body.value + ''; body.dispatchEvent(new Event('input', { bubbles: true })); });
    await done(page); await page.waitForFunction(text => document.querySelector('.memo-body').value !== text, before);
    let after = await memoBody(page); const rotated = tokenIds(after)[1];
    assert.notEqual(rotated, same); assert.equal(after, '开头\n![图片](chronicle-asset:' + same + ')\n![图片](chronicle-asset:' + rotated + ')', '第一处没有动');
    // 编辑期间这张图片被从正文里删掉了：结果不写回正文。
    await openEditor(page, page.locator('.memo-flow-image').nth(1)); await tool(page, '水平翻转').click();
    await page.evaluate(() => { const body = document.querySelector('.memo-body'); body.value = body.value.split('\n').slice(0, 2).join('\n'); body.dispatchEvent(new Event('input', { bubbles: true })); });
    await done(page); await page.waitForTimeout(300);
    after = await memoBody(page); assert.equal(after, '开头\n![图片](chronicle-asset:' + same + ')', '被删掉的图片不会被写回来');
    // 新图片没存成（附件库报错）：正文不变，给出说明；再试一次就能成功。
    await page.evaluate(() => { const real = media.addImage; media.addImage = async file => { media.addImage = real; throw new Error('synthetic disk error'); }; });
    await openEditor(page, page.locator('.memo-flow-image').first()); await tool(page, '向右旋转').click(); await done(page);
    await page.waitForFunction(() => document.querySelector('.memo-error')?.textContent.includes('编辑后的图片没能保存，原图没有改动，请重试。'));
    assert.equal(await memoBody(page), after);
    await openEditor(page, page.locator('.memo-flow-image').first()); await tool(page, '向右旋转').click(); await done(page);
    await page.waitForFunction(text => document.querySelector('.memo-body').value !== text, after);
    assert.equal(await memoBody(page), '开头\n![图片](chronicle-asset:' + rotated + ')', '同样的改动得到同一张图片（内容相同，编号相同）');
});

test('带旋转信息（EXIF）的照片：编辑器里看到的方向和页面里一致；转正后存成的图片不再依赖旋转信息', async t => {
    const page = await memoPage(t);
    // 合成一张“存的是横的（60×40）、标记为要顺时针转 90° 显示”的 JPEG：在文件开头加一段只含方向的 EXIF。
    await page.evaluate(async () => {
        const plain = new Uint8Array(await (await testImage('image/jpeg', 60, 40)).arrayBuffer());
        const exif = [0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        const bytes = new Uint8Array(plain.length + exif.length); bytes.set(plain.subarray(0, 2), 0); bytes.set(exif, 2); bytes.set(plain.subarray(2), 2 + exif.length);
        const data = new DataTransfer(); data.items.add(new File([bytes], '合成竖拍照片.jpg', { type: 'image/jpeg' }));
        document.querySelector('.memo-body').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.querySelector('.memo-flow-image img')?.naturalWidth > 0);
    assert.deepEqual(await page.evaluate(() => { const img = document.querySelector('.memo-flow-image img'); return [img.naturalWidth, img.naturalHeight]; }), [40, 60], '页面按旋转信息把它显示成竖的');
    const [oldId] = tokenIds(await memoBody(page));
    assert.deepEqual(await page.evaluate(id => inspectImage(media, id), oldId), { width: 40, height: 60, mime: 'image/jpeg', colors: '蓝红黄绿' });
    await openEditor(page, page.locator('.memo-flow-image').first());
    assert.deepEqual(await readout(page).then(value => [value.width, value.height]), [40, 60], '编辑器里也是竖的，和页面里看到的一致');
    await tool(page, '向左旋转').click(); await done(page);
    await page.waitForFunction(old => !document.querySelector('.memo-body').value.includes(old), oldId);
    const [newId] = tokenIds(await memoBody(page));
    assert.deepEqual(await page.evaluate(id => inspectImage(media, id), newId), { width: 60, height: 40, mime: 'image/jpeg', colors: '红绿蓝黄' }, '向左转正后是横的');
    // 新文件里没有旋转信息：不按旋转信息解码，结果也一样。
    assert.deepEqual(await page.evaluate(async id => { const bytes = await media.readFile(media.fileName(id)), bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }), { imageOrientation: 'none' }); return [bitmap.width, bitmap.height]; }, newId), [60, 40]);
    assert.deepEqual(await page.evaluate(async id => { const meta = await media.metadataFor(id); return [meta.width, meta.height, meta.mime, meta.name]; }, newId), [60, 40, 'image/jpeg', '合成竖拍照片.jpg'], '新图片的描述（宽高、名字）正确');
});

test('取不到原图、格式不支持时在编辑器里说明；图片太大时先说明、再点一次才缩小保存', async t => {
    const page = await memoPage(t);
    const opened = () => page.waitForSelector('dialog.image-editor[open]');
    // 原图取不到。
    await page.evaluate(() => { window.pending = ChronicleImageEditor.open({ source: async () => null }); }); await opened();
    await page.waitForFunction(() => document.querySelector('.image-editor-status')?.textContent === '原图还没下载到本机，暂时不能编辑。');
    assert.equal(await tool(page, '完成').isDisabled(), true); assert.equal(await tool(page, '向右旋转').isDisabled(), true);
    await tool(page, '取消').click(); assert.equal(await page.evaluate(() => window.pending), null);
    // 不是能解码的图片。
    await page.evaluate(() => { window.pending = ChronicleImageEditor.open({ source: new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])], { type: 'image/heic' }) }); }); await opened();
    await page.waitForFunction(() => document.querySelector('.image-editor-status')?.textContent === '这张图片的格式暂时不能编辑。');
    await page.keyboard.press('Escape'); assert.equal(await page.evaluate(() => window.pending), null);
    // 已经开着一个时，再开第二个直接返回 null，不叠两层。
    assert.equal(await page.evaluate(async () => { const first = ChronicleImageEditor.open({ source: await testImage() }); const second = await ChronicleImageEditor.open({ source: await testImage() }); const count = document.querySelectorAll('dialog.image-editor').length; ChronicleImageEditor.close(); return [second, count, await first]; }).then(value => JSON.stringify(value)), '[null,1,null]');
    // 这台设备处理不了原尺寸（用“宽度超过 4096 就导出失败”来模拟）。
    await page.evaluate(async () => {
        const long = await testImage('image/jpeg', 5000, 20), original = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) { if (this.width > 4096) { callback(null); return; } return original.call(this, callback, ...rest); };
        window.pending = ChronicleImageEditor.open({ source: long, name: '合成长图.jpg' });
    });
    await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
    await tool(page, '水平翻转').click(); await tool(page, '完成').click();
    await page.waitForFunction(() => document.querySelector('.image-editor-message')?.textContent.includes('会缩小到长边 4096 像素后保存'));
    assert.equal(await editor(page).count(), 1, '还没保存，等用户决定'); assert.equal(await tool(page, '完成').isDisabled(), false);
    await tool(page, '完成').click(); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    assert.deepEqual(await page.evaluate(async () => { const value = await window.pending; return { width: value.width, height: value.height, mime: value.mime, downscaled: value.downscaled, name: value.file.name, type: value.file.type, size: value.file.size > 0 }; }),
        { width: 4096, height: 16, mime: 'image/jpeg', downscaled: true, name: '合成长图.jpg', type: 'image/jpeg', size: true });
});

// ---------- 日记与待办（真实页面） ----------
function seed() {
    const tables = { synthetic: { name: '合成表', data: {}, todoData: {}, todos: [{ id: 'todo-image', text: '合成带图待办', done: false, createdAt: 1 }] } };
    const doc = Model.docFromLegacy(tables, []);
    Model.saveDiaryEntry(doc, { id: 'plain', date: '2026-10-1', title: '合成日记', content: '合成正文', tags: [], images: [], details: Native.createDetails({ now: Date.parse('2026-10-01T09:00:00+08:00'), timeZone: 'Asia/Shanghai' }) });
    return { tables, doc };
}
async function desktopPage(t) {
    const initial = seed(), context = await browser.newContext({ viewport: { width: 1300, height: 1000 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN', reducedMotion: 'reduce' }), external = [];
    await context.route('**/*', route => { const url = route.request().url(); if (url.startsWith(desktopOrigin + '/')) return route.continue(); external.push(url); return route.abort(); });
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
    await page.clock.install({ time: new Date('2026-10-02T04:05:06.123Z') });
    await page.addInitScript(initial => {
        localStorage.setItem('calendarTables', JSON.stringify(initial.tables)); localStorage.setItem('currentTableId', 'synthetic'); localStorage.setItem('customTags', '[]');
        localStorage.setItem('syncDoc', JSON.stringify(initial.doc)); localStorage.setItem('activeWorkspace', 'journal'); localStorage.setItem('journalAutoContext', 'off');
        const ipc = { sendSync(channel) { if (channel === 'get-cloud-sync-enabled') return false; if (channel === 'get-window-opacity') return 1; if (channel === 'get-window-size') return { height: 1000, min: 500, max: 1200, mode: 'manual' }; return ''; }, send() {}, on() {}, removeListener() {},
            invoke: async (channel, args) => { if (channel === 'desktop-sync-get-settings') return { enabled: false, baseUrl: 'https://synthetic.invalid/dav/', folder: 'Synthetic', username: '', hasPassword: false }; if (channel === 'journal-capabilities') return { location: false, weather: false, recording: false, reminders: false, systemAuthentication: false }; if (channel === 'journal-device-info') return { name: '合成电脑', platform: 'darwin', osVersion: 'test', appVersion: 'test' }; if (channel === 'journal-get-reminder' || channel === 'journal-set-reminder') return args || { enabled: false, time: '21:00', message: 'Synthetic' }; if (channel === 'journal-authenticate') return { available: false, success: false }; return { status: 'canceled' }; } };
        const nofs = { existsSync: () => false, mkdirSync() {}, readFileSync() { throw Error('Synthetic fs refuses all reads'); }, writeFileSync() { throw Error('Synthetic fs refuses all writes'); }, readdirSync: () => [], unlinkSync() { throw Error('Synthetic fs refuses all removals'); } };
        window.require = name => { if (name === 'electron') return { ipcRenderer: ipc }; if (name === 'fs') return nofs; if (name === 'path') return { join: (...parts) => parts.join('/') }; throw Error('Synthetic require rejected ' + name); };
    }, initial);
    await page.goto(desktopOrigin + '/index.html');
    await page.waitForFunction(() => window.ChronicleJournalDesktop && window.ChronicleJournalSettings && window.activeWorkspace === 'journal');
    await page.evaluate(HELPERS);
    await page.evaluate(() => {
        diaryMedia = null; const files = new Map(), urls = new Map();
        window.createDesktopMediaStore = () => CalendarMediaStore.create({ autoFlush: false, storage: { has: async n => files.has(n), write: async (n, b) => files.set(n, new Uint8Array(b)), readBase64: async n => files.has(n) ? CalendarMediaStore.bytesToBase64(files.get(n)) : null,
            url: async (n, mime) => { if (!urls.has(n)) urls.set(n, URL.createObjectURL(new Blob([files.get(n)], { type: mime || 'image/png' }))); return urls.get(n); }, list: async () => [...files.keys()], remove: async n => files.delete(n) } });
        window.testMedia = () => getDiaryMedia(); window.testEntry = id => loadDiaryDoc().diary.entries[id];
    });
    t.after(async () => { await context.close(); assert.deepEqual(errors, [], '页面不可出现未捕获异常'); assert.deepEqual(external, [], '不得请求外网'); });
    return page;
}
async function mobilePage(t) {
    const initial = seed(), context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' }), external = [];
    await context.route('**/*', route => { const url = route.request().url(); if (url.startsWith(mobileOrigin + '/')) return route.continue(); external.push(url); return route.abort(); });
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
    await page.clock.install({ time: new Date('2026-10-02T04:00:00Z') });
    await page.addInitScript(initial => {
        if (!localStorage.getItem('legacyData')) { localStorage.setItem('legacyData', JSON.stringify({ tables: initial.tables, customTags: [] })); localStorage.setItem('currentTableId', 'synthetic'); localStorage.setItem('syncDoc', JSON.stringify(initial.doc)); localStorage.setItem('syncConfig', JSON.stringify({ enabled: false, username: 'fixture', password: 'fixture' })); localStorage.setItem('chronicle.autoContext', 'off'); }
        window.backListeners = [];
        window.Capacitor = { isNativePlatform: () => false, Plugins: {
            JournalContext: { async getDevice() { return { name: '合成手机', platform: 'Android', osVersion: '14', appVersion: 'test' }; }, async locate() { return { status: 'denied' }; }, async getPreferences() { return { privacyLock: false, reminderEnabled: false, reminderHour: 21, reminderMinute: 0 }; }, async authenticate() { return { status: 'ok' }; }, async setPrivacyLock() { return { status: 'ok' }; }, async setReminder() { return { status: 'ok' }; }, async saveDocument() { return { status: 'ok' }; }, async requestMicrophone() { return { status: 'denied' }; }, async openMap() { return { status: 'ok' }; } },
            App: { addListener(name, callback) { const item = { name, callback }; window.backListeners.push(item); return Promise.resolve({ remove: async () => { window.backListeners = window.backListeners.filter(entry => entry !== item); } }); } } } };
    }, initial);
    await page.goto(mobileOrigin + '/index.html');
    await page.waitForFunction(() => window.MobileChronicle && window.MobileDiary.getDoc()?.diary);
    await page.evaluate(HELPERS);
    await page.evaluate(() => { window.testMedia = () => MobileDiary.getMedia(); window.testEntry = id => MobileDiary.getDoc().diary.entries[id]; });
    t.after(async () => { await context.close(); assert.deepEqual(errors, [], '页面不可出现未捕获异常'); assert.deepEqual(external, [], '不得请求外网'); });
    return page;
}
const PLATFORMS = [{ name: '电脑', mobile: false, make: desktopPage }, { name: '手机', mobile: true, make: mobilePage }];
const diaryEditorOpen = (page, mobile) => page.evaluate(mobile => mobile ? document.getElementById('diaryEditor').classList.contains('show') : getComputedStyle(document.getElementById('diaryEditorOverlay')).display !== 'none', mobile);
async function openDiary(page, mobile, id) {
    if (mobile) {
        await page.evaluate(id => { MobileChronicle.switchPane('diary'); MobileDiary.openEditor(id); }, id); await page.waitForFunction(() => document.getElementById('diaryEditor').classList.contains('show'));
        // 编辑页是从右侧推进来的整屏页：等进场动画播完再往下做。途中量按钮的位置和大小会带着位移，尺寸还有浮点误差（36 量成 35.99…）。
        await page.evaluate(() => Promise.allSettled(document.getElementById('diaryEditor').getAnimations().map(animation => animation.finished)));
    }
    else { await page.evaluate(id => openDiaryEditor(id), id); await page.locator('#diaryEditorOverlay').waitFor({ state: 'visible' }); }
}
async function saveDiary(page, mobile) {
    if (mobile) { await page.locator('#diarySaveBtn').click(); await page.waitForFunction(() => !document.getElementById('diaryEditor').classList.contains('show')); }
    else { await page.locator('#diaryEditorOverlay .primary-btn').click(); await page.locator('#diaryEditorOverlay').waitFor({ state: 'hidden' }); }
}
const diaryBody = page => page.locator('#diaryContent').inputValue();
async function pasteIntoDiary(page, count, type, width, height) {
    await page.evaluate(([count, type, width, height]) => {
        const flow = document.querySelector('#diaryFlow'), last = flow && !flow.hidden ? [...flow.querySelectorAll('textarea.memo-flow-text')].at(-1) : null, target = last || document.getElementById('diaryContent');
        target.focus(); target.setSelectionRange(target.value.length, target.value.length); target.dispatchEvent(new Event('select'));
        return window.pasteImage(target, type, width, height);
    }, [count, type, width, height]);
    await page.waitForFunction(count => document.querySelectorAll('#diaryFlow .memo-flow-image img[src]').length === count && [...document.querySelectorAll('#diaryFlow .memo-flow-image img')].every(img => img.naturalWidth > 0), count);
}

for (const { name, mobile, make } of PLATFORMS) {
    test(name + '日记：正文图片转 90° 后保存——这篇日记只留新图片（附件描述一起换），原图文件还在；另一张和文字不动', async t => {
        const page = await make(t);
        await openDiary(page, mobile, 'plain');
        await pasteIntoDiary(page, 1, 'image/png', 60, 40); await pasteIntoDiary(page, 2, 'image/jpeg', 80, 60);
        const before = await diaryBody(page), [first, second] = tokenIds(before);
        assert.equal(before, '合成正文\n![](chronicle-asset:' + first + ')\n![](chronicle-asset:' + second + ')');
        const figure = page.locator('#diaryFlow .memo-flow-image').first();
        assert.deepEqual(await figure.locator('.memo-flow-tool').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), ['在图片上方加一行', '图片上移', '图片下移', '在图片下方加一行', '编辑图片', '删除图片']);
        // 图片上那排按钮不伸出图片和屏幕，按钮之间不重叠。
        const bar = await figure.evaluate(node => { const box = node.getBoundingClientRect(), tools = [...node.querySelectorAll('.memo-flow-tool')].map(tool => tool.getBoundingClientRect()); return { inside: tools.every(r => r.left >= box.left - .5 && r.right <= box.right + .5 && r.right <= innerWidth + .5), apart: tools.every((r, i) => i === 0 || r.left >= tools[i - 1].right - .5), size: Math.min(...tools.map(r => Math.min(r.width, r.height))) }; });
        assert.deepEqual([bar.inside, bar.apart], [true, true], '图片按钮排不下：' + JSON.stringify(bar)); assert.ok(bar.size >= (mobile ? 36 : 30));
        if (mobile) { await figure.scrollIntoViewIfNeeded(); await figure.getByRole('button', { name: '编辑图片', exact: true }).tap(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])'); }
        else await openEditor(page, figure);
        assert.equal(await editor(page).evaluate(node => node.classList.contains('is-mobile')), mobile);
        // Esc 只关图片编辑，底下的日记编辑器还开着、正文没变。
        await page.keyboard.press('Escape'); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
        assert.equal(await diaryEditorOpen(page, mobile), true, 'Esc 不能顺带关掉日记编辑器'); assert.equal(await diaryBody(page), before);
        if (mobile) { await figure.getByRole('button', { name: '编辑图片', exact: true }).tap(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])'); } else await openEditor(page, figure);
        await tool(page, '向右旋转').click(); await shot(page, (mobile ? 'phone' : 'desktop') + '-diary-image-editor-rotated'); await done(page);
        await page.waitForFunction(old => !document.getElementById('diaryContent').value.includes(old), first);
        const after = await diaryBody(page), [rotated, untouched] = tokenIds(after);
        assert.equal(untouched, second); assert.equal(after, '合成正文\n![](chronicle-asset:' + rotated + ')\n![](chronicle-asset:' + second + ')');
        await page.waitForFunction(() => document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth === 40);
        await saveDiary(page, mobile);
        const saved = await page.evaluate(() => { const entry = testEntry('plain'); return { images: entry.images, attachments: (entry.attachments || []).map(item => [item.id, item.width, item.height, item.mime]), body: ChronicleDiaryNative.visibleBody(entry.content) }; });
        // images、attachments 按加入的先后排（新图片在后），显示顺序以正文为准，这里只比较内容。
        assert.deepEqual([...saved.images].sort(), [rotated, second].sort()); assert.equal(saved.body, after);
        assert.deepEqual([...saved.attachments].sort((a, b) => a[0].localeCompare(b[0])), [[rotated, 40, 60, 'image/png'], [second, 80, 60, 'image/jpeg']].sort((a, b) => a[0].localeCompare(b[0])), '附件里是新图片的描述，旧的那张不再属于这篇日记');
        assert.deepEqual(await page.evaluate(id => inspectImage(testMedia(), id), rotated), { width: 40, height: 60, mime: 'image/png', colors: '蓝红黄绿' });
        assert.deepEqual(await page.evaluate(id => inspectImage(testMedia(), id), first), { width: 60, height: 40, mime: 'image/png', colors: '红绿蓝黄' }, '原图文件没有被删');
    });

    test(name + '日记：日记上锁时图片编辑自动取消并关闭，上着锁时打不开' + (mobile ? '；返回键只关图片编辑、日记编辑器还开着' : ''), async t => {
        const page = await make(t);
        await openDiary(page, mobile, 'plain'); await pasteIntoDiary(page, 1, 'image/png', 60, 40);
        const before = await diaryBody(page), figure = page.locator('#diaryFlow .memo-flow-image').first();
        if (mobile) { await figure.scrollIntoViewIfNeeded(); await figure.getByRole('button', { name: '编辑图片', exact: true }).tap(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])'); } else await openEditor(page, figure);
        await tool(page, '水平翻转').click();
        if (mobile) {
            // 真实手机页：这时页面里登记着的所有返回键监听都收到这次返回键，只有图片编辑被关掉。
            assert.ok(await page.evaluate(() => backListeners.some(item => item.name === 'backButton')), '图片编辑打开期间登记了返回键监听');
            await page.evaluate(() => backListeners.filter(item => item.name === 'backButton').forEach(item => item.callback({ canGoBack: false })));
            await page.waitForSelector('dialog.image-editor', { state: 'detached' });
            assert.equal(await diaryEditorOpen(page, mobile), true, '返回键不能顺带关掉日记编辑器'); assert.equal(await diaryBody(page), before);
            await page.waitForTimeout(450);
            await figure.getByRole('button', { name: '编辑图片', exact: true }).tap(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])'); await tool(page, '水平翻转').click();
        }
        await page.evaluate(() => document.documentElement.classList.add('journal-locked'));
        await page.waitForSelector('dialog.image-editor', { state: 'detached' });
        await page.evaluate(() => document.documentElement.classList.remove('journal-locked'));
        assert.equal(await diaryBody(page), before, '上锁时取消，不保存改到一半的图片'); assert.equal(await page.evaluate(() => imageFiles(testMedia()).then(list => list.length)), 1);
        // 上着锁时点不开。
        await page.evaluate(() => document.documentElement.classList.add('journal-locked'));
        assert.equal(await page.evaluate(async () => ChronicleImageEditor.open({ source: await testImage() })), null);
        assert.equal(await page.locator('dialog.image-editor').count(), 0);
        await page.evaluate(() => document.documentElement.classList.remove('journal-locked'));
    });
}

test('电脑待办：图片左上角有“编辑”；翻转后这项待办换成新图片，原图文件还在', async t => {
    const page = await desktopPage(t);
    await page.evaluate(() => switchWorkspace('tasks'));
    await page.locator('.task-workspace-row', { hasText: '合成带图待办' }).locator('.task-title-button').click();
    await page.locator('.task-editor-dialog[open]').waitFor();
    const file = await page.evaluate(async () => { const image = await testImage('image/png', 60, 40); return { name: image.name, mimeType: image.type, buffer: Array.from(new Uint8Array(await image.arrayBuffer())) }; });
    await page.locator('#taskEditorImageInput').setInputFiles({ name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.buffer) });
    const tile = page.locator('#taskEditorImages .task-editor-image').first(); await tile.locator('img[src]').waitFor();
    const edit = tile.getByRole('button', { name: '编辑第 1 张图片', exact: true }), remove = tile.getByRole('button', { name: '移除第 1 张图片', exact: true });
    const [editBox, removeBox, tileBox] = [await edit.boundingBox(), await remove.boundingBox(), await tile.boundingBox()];
    await shot(page, 'desktop-task-editor-image');
    assert.ok(editBox.x >= tileBox.x && editBox.x + editBox.width <= removeBox.x, '编辑在左上角、移除在右上角，互不重叠');
    const files = await page.evaluate(() => imageFiles(testMedia())); assert.equal(files.length, 1);
    await edit.click(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
    assert.equal(await page.evaluate(() => { const editor = document.querySelector('dialog.image-editor'), box = editor.querySelector('.image-editor-panel').getBoundingClientRect(), top = document.elementFromPoint(box.left + box.width / 2, box.top + 20); return editor.matches(':modal') && editor.contains(top); }), true, '盖在待办详情之上');
    await tool(page, '水平翻转').click(); await done(page);
    await page.waitForFunction(() => document.getElementById('taskEditorStatus').textContent === '');
    assert.equal(await page.locator('.task-editor-dialog[open]').count(), 1, '待办详情还开着'); assert.equal(await page.locator('#taskEditorImages .task-editor-image').count(), 1);
    await page.locator('.task-editor-dialog').getByRole('button', { name: '保存', exact: true }).click(); await page.locator('.task-editor-dialog[open]').waitFor({ state: 'detached' }).catch(() => page.waitForFunction(() => !document.querySelector('.task-editor-dialog[open]')));
    const images = await page.evaluate(() => (tables.synthetic.todos.find(todo => todo.id === 'todo-image').images || []).map(image => image.id)); assert.equal(images.length, 1);
    const after = await page.evaluate(() => imageFiles(testMedia())); assert.equal(after.length, 2, '原图和新图都在附件库里');
    assert.notEqual(images[0] + '.jpg', files[0]);
    assert.deepEqual(await page.evaluate(id => inspectImage(testMedia(), id), images[0]), { width: 60, height: 40, mime: 'image/png', colors: '绿红黄蓝' });
});

test('手机待办：图片编辑盖在待办详情之上；返回键只关图片编辑、待办详情还开着；转 90° 后保存换成新图片', async t => {
    const page = await mobilePage(t);
    await page.evaluate(() => MobileChronicle.switchPane('todo'));
    await page.locator('#todoList .task-title-button', { hasText: '合成带图待办' }).tap();
    await page.locator('.task-editor-dialog[open]').waitFor();
    const file = await page.evaluate(async () => { const image = await testImage('image/png', 60, 40); return { name: image.name, mimeType: image.type, buffer: Array.from(new Uint8Array(await image.arrayBuffer())) }; });
    await page.locator('#taskEditorImageInput').setInputFiles({ name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.buffer) });
    const tile = page.locator('#taskEditorImages .task-editor-image').first(); await tile.locator('img[src]').waitFor();
    const edit = tile.getByRole('button', { name: '编辑第 1 张图片', exact: true });
    await edit.scrollIntoViewIfNeeded(); await edit.tap(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
    assert.equal(await page.evaluate(() => { const editor = document.querySelector('dialog.image-editor'), box = editor.querySelector('.image-editor-done').getBoundingClientRect(); return editor.classList.contains('is-mobile') && editor.matches(':modal') && editor.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); }), true, '手机版式，盖在待办详情之上');
    // 返回键：待办详情自己也登记着返回键监听，这次只关图片编辑。
    await page.evaluate(() => backListeners.filter(item => item.name === 'backButton').forEach(item => item.callback({ canGoBack: false })));
    await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    assert.equal(await page.locator('.task-editor-dialog[open]').count(), 1, '返回键不能顺带关掉待办详情'); assert.equal(await page.locator('#taskEditorImages .task-editor-image').count(), 1);
    await page.waitForTimeout(450);
    await edit.tap(); await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
    await tool(page, '向右旋转').tap(); await editor(page).locator('.image-editor-done').tap(); await page.waitForSelector('dialog.image-editor', { state: 'detached' });
    await page.waitForFunction(() => document.getElementById('taskEditorStatus').textContent === '' && document.querySelector('#taskEditorImages .task-editor-image img')?.naturalWidth > 0);
    await page.locator('.task-editor-dialog').getByRole('button', { name: '保存', exact: true }).tap(); await page.waitForFunction(() => !document.querySelector('.task-editor-dialog[open]'));
    const images = await page.evaluate(() => (MobileChronicle.getTables().synthetic.todos.find(todo => todo.id === 'todo-image').images || []).map(image => image.id)); assert.equal(images.length, 1);
    assert.deepEqual(await page.evaluate(id => inspectImage(testMedia(), id), images[0]), { width: 40, height: 60, mime: 'image/png', colors: '蓝红黄绿' });
    assert.equal(await page.evaluate(() => imageFiles(testMedia()).then(list => list.length)), 2, '原图和新图都在附件库里');
});
