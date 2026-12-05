'use strict';
// 正文工具条（shared/writing-tools.js）：日记和备忘录的编辑页共用，电脑与手机也共用这一份代码。
// 合成页面只加载界面语言模块（由 ./playwright-i18n.cjs 自动注入）、text-indent.js、writing-tools.js 和 writing-tools.css；
// 不读本机数据、不联网。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const root = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'shared/writing-tools.css'), 'utf8');
let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: process.env.CHRONICLE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }); });
after(async () => { await browser?.close(); });

const HINT = 'Tab 缩进 · Shift+Tab 取消缩进 · Esc 后按 Tab 移至下一项';
const IMAGE_TITLE = '在光标处插入图片（也可以直接粘贴或拖入正文）';

/**
 * 合成页面：标题框、正文文本框、放工具条的位置、另一个输入框。touch 为 true 时按触屏设备建上下文（可以真的用手指点按）。
 * 页面里的 mount(config) 按 config 建一条工具条放进 #slot，并把它记在 window.tools 上：
 *   area   'body'（默认，textarea() 返回正文文本框）| 'null'（返回 null）| 'none'（不给 textarea 选项）
 *   track  true 时接上 trackFocus（只有正文文本框算“在编辑正文”），取消监听的函数记在 window.untrack
 *   silent true 时不给 onImages
 * 选到的图片记在 window.picked，表情按钮被点的次数记在 window.emojiClicks。
 */
async function setup(t, { touch = false } = {}) {
    const context = await browser.newContext({ viewport: touch ? { width: 390, height: 800 } : { width: 900, height: 700 }, hasTouch: touch, locale: 'zh-CN' });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>${css}</style><style>body{margin:0;padding:16px;font:15px/1.5 system-ui}input,textarea{display:block;width:100%;box-sizing:border-box;margin:0 0 8px}textarea{height:160px}</style></head>
        <body><input id="title" aria-label="标题"><textarea id="body" aria-label="正文"></textarea><div id="slot"></div><input id="other" aria-label="其他输入框"></body></html>`);
    for (const file of ['shared/text-indent.js', 'shared/writing-tools.js']) await page.addScriptTag({ path: path.join(root, file) });
    await page.evaluate(() => {
        window.picked = []; window.emojiClicks = 0; window.untrack = null;
        window.mount = (config = {}) => {
            const area = document.getElementById('body'), options = {};
            for (const key of ['variant', 'images', 'camera', 'ids', 'className']) if (key in config) options[key] = config[key];
            if (config.area !== 'none') options.textarea = () => config.area === 'null' ? null : area;
            if (!config.silent) options.onImages = (files, info) => window.picked.push({ array: Array.isArray(files), files: files.every(file => file instanceof File),
                names: files.map(file => file.name), types: files.map(file => file.type), sizes: files.map(file => file.size), camera: info.camera });
            const tools = window.ChronicleWritingTools.create(options);
            document.getElementById('slot').replaceChildren(tools.element);
            tools.emoji.addEventListener('click', () => { window.emojiClicks++; });
            if (window.untrack) { window.untrack(); window.untrack = null; }
            if (config.track) window.untrack = tools.trackFocus(document, current => current === area);
            window.tools = tools;
            return tools;
        };
    });
    t.after(async () => { await context.close(); assert.deepEqual(errors, [], '页面不可出现未捕获异常'); });
    return page;
}
// trackFocus 在下一个任务里才改 is-active：要断言“没有变化”时先等这么一小会儿。
const tick = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 40)));
const activeId = page => page.evaluate(() => document.activeElement ? document.activeElement.id || document.activeElement.tagName : '');
const toolbar = page => page.locator('#slot > .writing-tools');
const tool = (page, name) => toolbar(page).getByRole('button', { name, exact: true });
const image = (name, type = 'image/png') => ({ name, mimeType: type, buffer: Buffer.from('合成图片：' + name) });
/** 工具条的结构：按钮（文字、读屏名、提示、id）和选图框（多选、拍照、是否隐藏、id），按页面上的先后。 */
const describe = (page, selector = '#slot > .writing-tools') => page.locator(selector).evaluate(element => {
    const item = node => node.tagName === 'BUTTON'
        ? { button: node.textContent, label: node.getAttribute('aria-label'), title: node.title, type: node.type, cls: node.className, id: node.id }
        : node.tagName === 'INPUT'
            ? { input: node.type, accept: node.accept, multiple: node.multiple, capture: node.getAttribute('capture'), hidden: node.hidden, id: node.id }
            : { tag: node.tagName.toLowerCase(), cls: node.className, id: node.id, text: node.children.length ? undefined : node.textContent, children: [...node.children].map(item) };
    return { tag: element.tagName.toLowerCase(), classes: [...element.classList], id: element.id, role: element.getAttribute('role'), label: element.getAttribute('aria-label'), children: [...element.children].map(item) };
});
const touchButton = (button, label, id = '') => ({ button, label, title: '', type: 'button', cls: 'writing-tool', id });
const desktopButton = (button, label, id = '') => ({ button, label, title: label, type: 'button', cls: 'writing-tool', id });
const picker = (camera, id = '') => ({ input: 'file', accept: 'image/*', multiple: !camera, capture: camera ? 'environment' : null, hidden: true, id });

test('触屏样式：一排按钮“缩进 减少缩进 表情 图片 拍照”，后面是两个隐藏的选图框（相册可多选、拍照直接开相机）', async t => {
    const page = await setup(t);
    assert.equal(await page.evaluate(() => typeof window.ChronicleI18n), 'object', '界面语言模块已由测试包装注入');
    const api = await page.evaluate(() => {
        const tools = mount({ variant: 'touch' }), buttons = [...tools.element.querySelectorAll('button')];
        return { hint: tools.hint, buttons: [tools.indentButton, tools.outdentButton, tools.emoji, tools.imageButton, tools.cameraButton].map(button => buttons.indexOf(button)),
            controls: tools.controls.map(button => buttons.indexOf(button)), outdent: [tools.indentButton.dataset.outdent, tools.outdentButton.dataset.outdent],
            functions: ['trackFocus', 'setDisabled', 'setImagesDisabled'].map(name => typeof tools[name]) };
    });
    assert.deepEqual(await describe(page), { tag: 'div', classes: ['writing-tools', 'is-touch'], id: '', role: 'toolbar', label: '正文工具', children: [
        touchButton('缩进', '增加缩进'), touchButton('减少缩进', '减少缩进'), touchButton('表情', '插入表情'),
        touchButton('图片', '在光标处插入图片'), touchButton('拍照', '拍照并插入正文'), picker(false), picker(true)] });
    assert.deepEqual(api, { hint: null, buttons: [0, 1, 2, 3, 4], controls: [0, 1, 2, 3, 4], outdent: ['false', 'true'], functions: ['function', 'function', 'function'] },
        '返回的各个按钮就是页面上的那几个，controls 按页面上的先后');
});

test('电脑样式（默认）：左边一句键盘提示，右边“＋ 图片”“☺ 表情”；没有缩进按钮和拍照', async t => {
    const page = await setup(t);
    const expected = { tag: 'div', classes: ['writing-tools', 'is-desktop'], id: '', role: 'toolbar', label: '正文工具', children: [
        { tag: 'small', cls: 'writing-tools-hint', id: '', text: HINT, children: [] },
        { tag: 'span', cls: 'writing-tools-actions', id: '', text: undefined, children: [desktopButton('＋ 图片', IMAGE_TITLE), picker(false), desktopButton('☺ 表情', '插入表情')] }] };
    const api = await page.evaluate(() => {
        const tools = mount({ variant: 'desktop' }), buttons = [...tools.element.querySelectorAll('button')];
        return { hint: tools.hint === tools.element.querySelector('.writing-tools-hint'), image: buttons.indexOf(tools.imageButton), emoji: buttons.indexOf(tools.emoji),
            controls: tools.controls.map(button => buttons.indexOf(button)), missing: [tools.indentButton, tools.outdentButton, tools.cameraButton] };
    });
    assert.deepEqual(await describe(page), expected);
    assert.deepEqual(api, { hint: true, image: 0, emoji: 1, controls: [0, 1], missing: [null, null, null] });
    // 不写 variant 就是电脑样式；电脑上即使写了 camera: true 也没有“拍照”。
    await page.evaluate(() => mount({}));
    assert.deepEqual(await describe(page), expected, '默认是电脑样式');
    await page.evaluate(() => mount({ variant: 'desktop', camera: true }));
    assert.deepEqual(await describe(page), expected, '电脑样式没有拍照');
    // 提示在左、按钮在右，同一行；这一行不用 is-active 也一直显示。
    const layout = await page.evaluate(() => {
        const box = node => node.getBoundingClientRect(), hint = box(tools.hint), actions = box(tools.element.querySelector('.writing-tools-actions')), bar = box(tools.element);
        return { display: getComputedStyle(tools.element).display, hintLeft: hint.left - bar.left, actionsRight: bar.right - actions.right, order: hint.right <= actions.left, sameRow: hint.top < actions.bottom && hint.bottom > actions.top };
    });
    assert.deepEqual(layout, { display: 'flex', hintLeft: 0, actionsRight: 0, order: true, sameRow: true });
});

test('ids、className 选项：各元素带上指定的 id 和额外的类名；不给就没有 id', async t => {
    const page = await setup(t);
    await page.evaluate(() => mount({ variant: 'touch', className: 'diary-indent-tools extra-class',
        ids: { root: 'toolsRoot', indent: 'toolIndent', outdent: 'toolOutdent', emoji: 'toolEmoji', image: 'toolImage', camera: 'toolCamera', imageInput: 'toolImageInput', cameraInput: 'toolCameraInput', hint: 'unusedHint' } }));
    const touch = await describe(page);
    assert.deepEqual(touch.classes, ['writing-tools', 'is-touch', 'diary-indent-tools', 'extra-class']);
    assert.equal(touch.id, 'toolsRoot');
    assert.deepEqual(touch.children.map(child => child.id), ['toolIndent', 'toolOutdent', 'toolEmoji', 'toolImage', 'toolCamera', 'toolImageInput', 'toolCameraInput']);
    assert.equal(await page.locator('#unusedHint').count(), 0, '触屏样式没有提示文字');
    assert.equal(await page.evaluate(() => [tools.element, tools.indentButton, tools.outdentButton, tools.emoji, tools.imageButton, tools.cameraButton].every((node, index) => node === document.getElementById(['toolsRoot', 'toolIndent', 'toolOutdent', 'toolEmoji', 'toolImage', 'toolCamera'][index]))), true);
    // 电脑日记编辑窗沿用的那几个 id。
    await page.evaluate(() => mount({ variant: 'desktop', className: 'diary-writing-tools', ids: { hint: 'diaryIndentHint', image: 'diaryImageButton', imageInput: 'diaryBodyImageInput', emoji: 'diaryEmojiButton' } }));
    const desktop = await describe(page);
    assert.deepEqual(desktop.classes, ['writing-tools', 'is-desktop', 'diary-writing-tools']);
    assert.equal(desktop.id, '', '没给 root 就没有 id');
    assert.equal(desktop.children[0].id, 'diaryIndentHint');
    assert.deepEqual(desktop.children[1].children.map(child => child.id), ['diaryImageButton', 'diaryBodyImageInput', 'diaryEmojiButton']);
    assert.equal(await page.locator('#toolsRoot, #toolEmoji').count(), 0, '换了一条工具条，上一条的 id 不留在页面上');
    // 只给一部分 id：其余元素没有 id 属性。
    await page.evaluate(() => mount({ variant: 'touch', ids: { emoji: 'onlyEmoji' } }));
    assert.deepEqual(await toolbar(page).evaluate(element => [element, ...element.children].map(node => node.getAttribute('id'))), [null, null, null, 'onlyEmoji', null, null, null, null]);
});

test('images: false 时没有“图片”“拍照”和选图框；camera: false 时只是没有“拍照”', async t => {
    const page = await setup(t);
    const texts = () => toolbar(page).evaluate(element => ({ buttons: [...element.querySelectorAll('button')].map(button => button.textContent), inputs: [...element.querySelectorAll('input')].map(input => input.getAttribute('capture') === null ? 'image' : 'camera') }));
    const api = () => page.evaluate(() => ({ image: Boolean(tools.imageButton), camera: Boolean(tools.cameraButton), controls: tools.controls.length }));
    await page.evaluate(() => mount({ variant: 'touch', images: false }));
    assert.deepEqual(await texts(), { buttons: ['缩进', '减少缩进', '表情'], inputs: [] });
    assert.deepEqual(await api(), { image: false, camera: false, controls: 3 });
    await page.evaluate(() => { tools.setImagesDisabled(true); tools.setImagesDisabled(false); });   // 没有图片按钮时也不出错
    await page.evaluate(() => mount({ variant: 'touch', images: false, camera: true }));
    assert.deepEqual(await texts(), { buttons: ['缩进', '减少缩进', '表情'], inputs: [] }, '没有附件库时单独要拍照也不给');
    await page.evaluate(() => mount({ variant: 'touch', camera: false }));
    assert.deepEqual(await texts(), { buttons: ['缩进', '减少缩进', '表情', '图片'], inputs: ['image'] });
    assert.deepEqual(await api(), { image: true, camera: false, controls: 4 });
    await page.evaluate(() => mount({ variant: 'touch', images: true, camera: true }));
    assert.deepEqual(await texts(), { buttons: ['缩进', '减少缩进', '表情', '图片', '拍照'], inputs: ['image', 'camera'] });
    await page.evaluate(() => mount({ variant: 'desktop', images: false }));
    assert.deepEqual(await texts(), { buttons: ['☺ 表情'], inputs: [] });
    assert.deepEqual(await api(), { image: false, camera: false, controls: 1 });
    assert.equal(await toolbar(page).locator('.writing-tools-hint').textContent(), HINT, '提示文字仍在');
});

for (const touch of [false, true]) test('触屏样式：' + (touch ? '手指点按' : '鼠标点击') + '每个按钮后焦点都还在正文（键盘不会收起）；缩进、减少缩进确实改了正文并可以撤销', async t => {
    const page = await setup(t, { touch });
    await page.evaluate(() => { const area = document.getElementById('body'); area.value = '第一行\n第二行'; window.inputs = 0; area.addEventListener('input', () => { window.inputs++; }); mount({ variant: 'touch', track: true }); });
    await page.locator('#body').focus();
    await toolbar(page).waitFor({ state: 'visible' });
    const area = page.locator('#body'), press = name => touch ? tool(page, name).tap() : tool(page, name).click();
    const selection = () => area.evaluate(node => [node.selectionStart, node.selectionEnd]);
    // 选中两行：各缩进四个空格，选区跟着文字走。
    await area.evaluate(node => node.setSelectionRange(0, node.value.length));
    await press('增加缩进');
    assert.equal(await area.inputValue(), '    第一行\n    第二行');
    assert.equal(await activeId(page), 'body', '点“缩进”后焦点仍在正文');
    assert.deepEqual(await selection(), [0, 15]);
    // 多行时系统的编辑命令按行分几次改（每次发一个 input 事件），所以只要求“收到了”，不限定次数。
    assert.ok(await page.evaluate(() => window.inputs) >= 1, '正文收到 input 事件（自动保存靠它）');
    await press('减少缩进');
    assert.equal(await area.inputValue(), '第一行\n第二行');
    assert.equal(await activeId(page), 'body', '点“减少缩进”后焦点仍在正文');
    assert.deepEqual(await selection(), [0, 7]);
    // 光标处插入四个空格；没有缩进可减时什么都不改。
    await area.evaluate(node => node.setSelectionRange(3, 3));
    const single = await page.evaluate(() => window.inputs);
    await press('增加缩进');
    assert.equal(await area.inputValue(), '第一行    \n第二行');
    assert.deepEqual(await selection(), [7, 7]);
    assert.equal(await page.evaluate(() => window.inputs), single + 1, '只在一处插入时恰好一次 input 事件');
    await area.evaluate(node => node.setSelectionRange(9, 9));
    const before = await page.evaluate(() => window.inputs);
    await press('减少缩进');
    assert.equal(await area.inputValue(), '第一行    \n第二行', '第二行没有缩进，不改');
    assert.equal(await page.evaluate(() => window.inputs), before, '没改动就不发 input 事件');
    // 走的是系统的编辑命令：可以撤销。
    await page.keyboard.press('ControlOrMeta+z');
    assert.equal(await area.inputValue(), '第一行\n第二行', '缩进可以撤销');
    // 表情：这里只负责按钮，面板由调用方去接；点它同样不抢焦点。
    await press('插入表情');
    assert.equal(await page.evaluate(() => window.emojiClicks), 1, '调用方接在表情按钮上的点击收到了');
    assert.equal(await activeId(page), 'body', '点“表情”后焦点仍在正文');
    // 图片、拍照：打开对应的选图框，选好后交给 onImages；全程焦点不离开正文。
    for (const [name, camera, file] of [['在光标处插入图片', false, '相册.png'], ['拍照并插入正文', true, '拍照.jpg']]) {
        const chooserPromise = page.waitForEvent('filechooser');
        await press(name);
        const chooser = await chooserPromise;
        assert.equal(chooser.isMultiple(), !camera, name + (camera ? '：一次拍一张' : '：可以多选'));
        // 选图框的句柄在隔离的脚本环境里，读不到页面里的 window.tools：按它在页面上的位置判断是不是这条工具条里的那个。
        assert.deepEqual(await chooser.element().evaluate(input => [input.accept, input.getAttribute('capture'), Boolean(input.closest('#slot > .writing-tools'))]), ['image/*', camera ? 'environment' : null, true]);
        assert.equal(await activeId(page), 'body', '点“' + name + '”后焦点仍在正文');
        await chooser.setFiles(image(file, camera ? 'image/jpeg' : 'image/png'));
        await page.waitForFunction(count => window.picked.length === count, camera ? 2 : 1);
        assert.deepEqual(await page.evaluate(() => { const last = window.picked.at(-1); return [last.names, last.camera]; }), [[file], camera]);
        assert.equal(await activeId(page), 'body', '选完图片焦点仍在正文');
    }
    assert.equal(await toolbar(page).evaluate(element => element.classList.contains('is-active')), true, '点按期间工具条一直显示');
});

test('缩进按钮：正文暂时不能编辑（textarea() 返回 null、只读、停用）或没给 textarea 时什么都不做；正文没有焦点时先把焦点放回正文', async t => {
    const page = await setup(t);
    const area = page.locator('#body'), state = () => page.evaluate(() => ({ value: document.getElementById('body').value, inputs: window.inputs, active: document.activeElement.id }));
    const prepare = config => page.evaluate(config => {
        const body = document.getElementById('body'); body.value = '  原文'; body.readOnly = Boolean(config.readOnly); body.disabled = Boolean(config.disabled); body.setSelectionRange(0, 4);
        if (window.inputs === undefined) body.addEventListener('input', () => { window.inputs++; });
        window.inputs = 0; mount({ variant: 'touch', area: config.area }); window.tools.element.classList.add('is-active');
    }, config);
    for (const [name, config] of [['textarea() 返回 null', { area: 'null' }], ['没给 textarea', { area: 'none' }], ['正文只读', { readOnly: true }], ['正文停用', { disabled: true }]]) {
        await prepare(config);
        await page.locator('#title').focus();
        await tool(page, '增加缩进').click(); await tool(page, '减少缩进').click();
        assert.deepEqual(await state(), { value: '  原文', inputs: 0, active: 'title' }, name + '：正文不变、不发 input、焦点不动');
    }
    // 正文可以编辑但焦点在别处（比如刚点过标题）：先把焦点放回正文，再按正文里原来的选区缩进。
    await prepare({});
    await page.locator('#title').focus();
    await tool(page, '增加缩进').click();
    assert.deepEqual(await state(), { value: '      原文', inputs: 1, active: 'body' });
    await tool(page, '减少缩进').click();
    assert.deepEqual(await state(), { value: '  原文', inputs: 2, active: 'body' });
    assert.deepEqual(await area.evaluate(node => [node.selectionStart, node.selectionEnd]), [0, 4]);
});

test('选好图片：onImages 收到文件数组和来源（相册 / 拍照）；选完清空，同一个文件可以连选两次；没选文件不通知', async t => {
    const page = await setup(t);
    await page.evaluate(() => mount({ variant: 'touch', ids: { imageInput: 'pickImage', cameraInput: 'pickCamera' } }));
    await page.locator('#pickImage').setInputFiles([image('甲.png'), image('乙.jpg', 'image/jpeg')]);
    await page.waitForFunction(() => window.picked.length === 1);
    assert.deepEqual(await page.evaluate(() => window.picked[0]), { array: true, files: true, names: ['甲.png', '乙.jpg'], types: ['image/png', 'image/jpeg'],
        sizes: [image('甲.png').buffer.length, image('乙.jpg').buffer.length], camera: false }, '相册：一次交回选中的全部文件');
    assert.equal(await page.locator('#pickImage').evaluate(input => input.value + '|' + input.files.length), '|0', '交回后清空选图框');
    await page.locator('#pickImage').setInputFiles(image('甲.png'));
    await page.waitForFunction(() => window.picked.length === 2);
    assert.deepEqual(await page.evaluate(() => [window.picked[1].names, window.picked[1].camera]), [['甲.png'], false], '同一个文件再选一次照样通知');
    await page.locator('#pickCamera').setInputFiles(image('拍照.jpg', 'image/jpeg'));
    await page.waitForFunction(() => window.picked.length === 3);
    assert.deepEqual(await page.evaluate(() => [window.picked[2].names, window.picked[2].types, window.picked[2].camera]), [['拍照.jpg'], ['image/jpeg'], true], '拍照：来源标为 camera');
    // 打开选图框又取消（没有文件）：不通知。
    await page.locator('#pickImage').evaluate(input => input.dispatchEvent(new Event('change', { bubbles: true })));
    await tick(page);
    assert.equal(await page.evaluate(() => window.picked.length), 3);
    // 电脑样式：点“＋ 图片”打开选图框，选好同样交给 onImages（没有拍照）。
    await page.evaluate(() => mount({ variant: 'desktop' }));
    const chooserPromise = page.waitForEvent('filechooser');
    await tool(page, IMAGE_TITLE).click();
    const chooser = await chooserPromise;
    assert.equal(chooser.isMultiple(), true);
    await chooser.setFiles([image('电脑一.png'), image('电脑二.png')]);
    await page.waitForFunction(() => window.picked.length === 4);
    assert.deepEqual(await page.evaluate(() => [window.picked[3].names, window.picked[3].camera]), [['电脑一.png', '电脑二.png'], false]);
    // 调用方没给 onImages：选了图片也不出错，选图框照样清空。
    await page.evaluate(() => mount({ variant: 'touch', silent: true, ids: { imageInput: 'pickSilent' } }));
    await page.locator('#pickSilent').setInputFiles(image('没人接.png'));
    await tick(page);
    assert.equal(await page.locator('#pickSilent').evaluate(input => input.files.length), 0);
    assert.equal(await page.evaluate(() => window.picked.length), 4);
});

test('trackFocus：触屏那一行只在编辑正文时出现——正文聚焦显示，焦点移走隐藏，焦点在工具条按钮或表情面板里仍显示；取消监听后不再变', async t => {
    const page = await setup(t);
    await page.evaluate(() => {
        // 表情面板的替身：真面板也带这个类名，焦点在它里面时算“还在编辑正文”。
        const panel = document.createElement('section'); panel.className = 'chronicle-emoji-picker';
        const choice = document.createElement('button'); choice.id = 'fakeEmoji'; choice.type = 'button'; choice.textContent = '😀'; panel.append(choice); document.body.append(panel);
        mount({ variant: 'touch', track: true });
    });
    const active = () => toolbar(page).evaluate(element => element.classList.contains('is-active'));
    const becomes = value => page.waitForFunction(value => window.tools.element.classList.contains('is-active') === value, value, { timeout: 5000 });
    await tick(page);
    assert.equal(await active(), false, '还没开始写正文：不显示');
    assert.equal(await toolbar(page).evaluate(element => getComputedStyle(element).display), 'none');
    assert.equal(await toolbar(page).isVisible(), false);
    await page.locator('#body').focus(); await becomes(true);
    assert.equal(await toolbar(page).evaluate(element => getComputedStyle(element).display), 'flex', '正文聚焦：显示');
    assert.equal(await toolbar(page).isVisible(), true);
    // 焦点移到标题：隐藏。
    await page.locator('#title').focus(); await becomes(false);
    assert.equal(await toolbar(page).isVisible(), false);
    // 回到正文，再用键盘把焦点移到工具条的各个按钮上：一直显示。
    await page.locator('#body').focus(); await becomes(true);
    for (const text of ['缩进', '减少缩进', '表情', '图片', '拍照']) {
        await page.keyboard.press('Tab'); await tick(page);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), text, '按 Tab 依次到“' + text + '”');
        assert.equal(await active(), true, '焦点在“' + text + '”按钮上仍显示');
    }
    // 焦点进了表情面板：仍显示。
    await page.locator('#fakeEmoji').focus(); await tick(page);
    assert.equal(await active(), true, '焦点在表情面板里仍显示');
    // 焦点到了别的输入框：隐藏；回到正文又出现。
    await page.locator('#other').focus(); await becomes(false);
    await page.locator('#body').focus(); await becomes(true);
    // 焦点哪儿都不在了（正文失去焦点）：隐藏。
    await page.locator('#body').blur(); await becomes(false);
    // 取消监听（编辑页关闭时调用）：之后焦点怎么变都不再改。
    await page.evaluate(() => { window.untrack(); window.untrack = null; });
    await page.locator('#body').focus(); await tick(page);
    assert.equal(await active(), false, '取消监听后不再跟着焦点变');
    // 接上监听时正文已经有焦点：马上显示。
    await page.evaluate(() => mount({ variant: 'touch', track: true })); await becomes(true);
    // 用 hidden 收起时，无论哪种样式、是否 is-active 都不显示。
    assert.equal(await page.evaluate(() => { window.tools.element.hidden = true; return getComputedStyle(window.tools.element).display; }), 'none');
    assert.equal(await page.evaluate(() => { mount({ variant: 'desktop' }); window.tools.element.hidden = true; return getComputedStyle(window.tools.element).display; }), 'none');
});

test('setDisabled 停用 / 恢复全部按钮，setImagesDisabled 只管“图片”“拍照”；停用的按钮点了没有反应', async t => {
    const page = await setup(t);
    await page.evaluate(() => { document.getElementById('body').value = '原文'; mount({ variant: 'touch' }); window.tools.element.classList.add('is-active'); });
    const disabled = () => page.evaluate(() => window.tools.controls.map(control => control.disabled));
    assert.deepEqual(await disabled(), [false, false, false, false, false]);
    await page.evaluate(() => window.tools.setDisabled(true));
    assert.deepEqual(await disabled(), [true, true, true, true, true]);
    assert.equal(await toolbar(page).locator('button:disabled').count(), 5);
    // 停用时点“缩进”“表情”：正文不变，调用方接的点击也收不到。
    await page.locator('#body').focus();
    await toolbar(page).locator('button', { hasText: /^缩进$/ }).click({ force: true });
    await toolbar(page).locator('button', { hasText: /^表情$/ }).click({ force: true });
    assert.equal(await page.locator('#body').inputValue(), '原文');
    assert.equal(await page.evaluate(() => window.emojiClicks), 0);
    await page.evaluate(() => window.tools.setDisabled(false));
    assert.deepEqual(await disabled(), [false, false, false, false, false]);
    await tool(page, '增加缩进').click();
    assert.equal(await page.locator('#body').inputValue(), '原文    ', '恢复后又能用');
    await page.evaluate(() => window.tools.setImagesDisabled(true));
    assert.deepEqual(await disabled(), [false, false, false, true, true], '只停用图片和拍照');
    await page.evaluate(() => window.tools.setImagesDisabled(false));
    assert.deepEqual(await disabled(), [false, false, false, false, false]);
    // 传进来的值按真假处理。
    await page.evaluate(() => window.tools.setDisabled('只读'));
    assert.deepEqual(await disabled(), [true, true, true, true, true]);
    await page.evaluate(() => window.tools.setDisabled(0));
    assert.deepEqual(await disabled(), [false, false, false, false, false]);
    // 电脑样式同样。
    await page.evaluate(() => { mount({ variant: 'desktop' }); window.tools.setDisabled(true); });
    assert.deepEqual(await disabled(), [true, true]);
    await page.evaluate(() => { window.tools.setDisabled(false); window.tools.setImagesDisabled(true); });
    assert.deepEqual(await disabled(), [true, false], '电脑样式：只停用“＋ 图片”，表情照常');
});

test('英文界面：按钮、提示和读屏名都用译文，不夹中文', async t => {
    const page = await setup(t);
    const texts = variant => page.evaluate(variant => {
        window.ChronicleI18n.setLanguage('en');
        const tools = mount({ variant }), nodes = [tools.element, ...tools.element.querySelectorAll('button, .writing-tools-hint')];
        return nodes.flatMap(node => [node.tagName === 'DIV' ? '' : node.textContent, node.getAttribute('aria-label') || '', node.title || '']).filter(Boolean);
    }, variant);
    const expected = keys => page.evaluate(keys => keys.map(key => window.ChronicleI18n.t(key)), keys);
    const touch = await texts('touch');
    assert.deepEqual(touch, await expected(['正文工具', '缩进', '增加缩进', '减少缩进', '减少缩进', '表情', '插入表情', '图片', '在光标处插入图片', '拍照', '拍照并插入正文']));
    const desktop = await texts('desktop');
    assert.deepEqual(desktop, await expected(['正文工具', HINT, '＋ 图片', IMAGE_TITLE, IMAGE_TITLE, '☺ 表情', '插入表情', '插入表情']));
    for (const text of [...touch, ...desktop]) assert.doesNotMatch(text, /[㐀-鿿]/, '英文界面里不该有中文：' + text);
});
