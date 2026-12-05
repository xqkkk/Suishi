'use strict';
// Synthetic controls + actual platform CSS only. No app state, bridge or network.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const root = path.resolve(__dirname, '..');
let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }); });
after(async () => { await browser?.close(); });
function css(platform) {
    const dir = platform === 'mobile' ? path.join(root, 'mobile/www') : root;
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    const files = [...html.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)].map(m => m[1]);
    return files.filter(file => !file.endsWith('motion.css')).map(file => fs.readFileSync(path.join(dir, file), 'utf8')).join('\n') + '\n' + fs.readFileSync(path.join(root, 'shared/motion.css'), 'utf8');
}
async function setup(t, platform, reducedMotion = 'no-preference') {
    const context = await browser.newContext({ viewport: { width: platform === 'mobile' ? 390 : 1200, height: 900 }, reducedMotion });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    await page.setContent(`<style>${css(platform)}</style><style>body{margin:0;padding:20px;display:block}#fixture{position:relative;width:100%;height:850px}.test-body{height:180px;min-height:180px;padding:16px}.pane.visible{display:flex}</style>
      <main id="fixture">
      <section id="page" class="${platform === 'mobile' ? 'pane' : 'workspace-page'}" hidden>内容页<button>操作</button></section>
      <div id="menu" class="menu-dropdown"><div id="settings" class="${platform === 'mobile' ? 'settings-menu-panel' : 'menu-panel'}" hidden>设置内容</div></div>
      <div id="editor" class="${platform === 'mobile' ? 'sheet-mask' : 'diary-overlay'}" style="display:none"><div class="${platform === 'mobile' ? 'sheet' : 'diary-editor-window'}"><button id="save">保存</button></div></div>
      <details id="fold" class="${platform === 'mobile' ? 'journal-fold' : 'journal-secondary'}"><summary>附件与工具</summary><div class="test-body"><button id="field">添加图片</button></div></details>
      <div id="markdown" class="chronicle-md-editor" data-mode="edit"><div class="cmd-toolbar" hidden>格式工具</div><div class="cmd-panes"><textarea id="text">**原文**</textarea><div class="cmd-preview" hidden>原文</div></div><div class="cmd-footer" hidden>预览</div></div>
      </main>`);
    await page.waitForTimeout(400);
    t.after(() => context.close());
    return page;
}
function show(page, platform) {
    return page.evaluate(platform => {
        document.getElementById('page').hidden = false;
        if (platform === 'mobile') document.getElementById('page').classList.add('visible');
        document.getElementById('menu').classList.add('show');
        document.getElementById('settings').hidden = false;
        const editor = document.getElementById('editor'); editor.style.display = 'flex';
        if (platform === 'mobile') editor.classList.add('show');
    }, platform);
}
for (const platform of ['desktop', 'mobile']) test(platform + ' 页面、设置及编辑层能感知过渡，结束无持留动画，关闭立即生效', async t => {
    const page = await setup(t, platform); await show(page, platform);
    const state = await page.evaluate(() => {
        return ['page', 'menu', 'settings', 'editor'].map(id => {
            const element = document.getElementById(id); return { id, duration: getComputedStyle(element).animationDuration,
                animations: element.getAnimations().length,
                frames: element.getAnimations().flatMap(animation => animation.effect.getKeyframes()) };
        });
    });
    for (const item of state) {
        assert(Number.parseFloat(item.duration) >= .28 && Number.parseFloat(item.duration) <= .34, item.id + ' duration');
        assert(item.animations > 0, item.id + ' starts');
        assert(item.frames.every(frame => !String(frame.transform).includes('scale')), '文字不缩放');
    }
    await page.waitForTimeout(430);
    assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length), 0);
    assert.equal(await page.locator('#page').evaluate(node => getComputedStyle(node).transform), 'none');
    await page.evaluate(() => { const editor = document.getElementById('editor'); editor.style.display = 'none'; editor.classList.remove('show'); });
    assert.equal(await page.locator('#editor').isVisible(), false);
});
for (const platform of ['desktop', 'mobile']) test(platform + ' 折叠区原生键盘展开收起，快速反向后尺寸与焦点正确', async t => {
    const page = await setup(t, platform);
    const closed = await page.locator('#fold').evaluate(node => node.getBoundingClientRect().height);
    await page.locator('#fold > summary').focus(); await page.keyboard.press('Enter');
    await page.waitForTimeout(120);
    const middle = await page.locator('#fold').evaluate(node => node.getBoundingClientRect().height);
    await page.waitForTimeout(240);
    const opened = await page.locator('#fold').evaluate(node => node.getBoundingClientRect().height);
    const supports = await page.evaluate(() => CSS.supports('interpolate-size', 'allow-keywords') && CSS.supports('selector(details::details-content)'));
    assert(opened > closed + 100);
    if (supports) assert(middle > closed && middle < opened - 2, '展开过程中有真实平滑的中间高度');
    await page.keyboard.press('Enter'); await page.waitForTimeout(70); await page.keyboard.press('Enter'); await page.waitForTimeout(70); await page.keyboard.press('Enter');
    await page.waitForTimeout(420);
    assert.equal(await page.locator('#fold').evaluate(node => node.open), false);
    assert(Math.abs(await page.locator('#fold').evaluate(node => node.getBoundingClientRect().height) - closed) < 1);
    assert.equal(await page.locator('#fold > summary').evaluate(node => document.activeElement === node), true);
    assert.equal(await page.locator('#fold').evaluate(node => node.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length), 0);
    if (supports) assert.equal(await page.locator('#fold').evaluate(node => getComputedStyle(node, '::details-content').pointerEvents), 'none');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('#field').evaluate(node => document.activeElement === node), false, '收起后的附件按钮不得进入 Tab 焦点顺序');
});
test('Markdown 快速编辑/预览/对照切换不积累动画、不改文字或选区', async t => {
    const page = await setup(t, 'desktop');
    await page.evaluate(() => {
        const shell = document.getElementById('markdown'); shell.classList.add('is-markdown');
        shell.querySelector('.cmd-toolbar').hidden = false; shell.querySelector('.cmd-footer').hidden = false;
        const input = document.getElementById('text'); input.focus(); input.setSelectionRange(2, 4);
    });
    assert.equal(await page.locator('.cmd-toolbar').evaluate(node => getComputedStyle(node).animationDuration), '0.28s');
    for (const mode of ['preview', 'split', 'edit', 'preview', 'edit']) {
        await page.evaluate(mode => { document.getElementById('markdown').dataset.mode = mode; }, mode);
        await page.waitForTimeout(35);
    }
    await page.waitForTimeout(380);
    assert.deepEqual(await page.locator('#text').evaluate(node => ({ value: node.value, start: node.selectionStart, end: node.selectionEnd, focus: document.activeElement === node })), { value: '**原文**', start: 2, end: 4, focus: true });
    assert.equal(await page.locator('#markdown').evaluate(node => node.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length), 0);
    await page.evaluate(() => document.getElementById('markdown').classList.remove('is-markdown'));
    assert.equal(await page.locator('.cmd-toolbar').isVisible(), false);
});
for (const platform of ['desktop', 'mobile']) test(platform + ' 系统减少动态效果下无过渡，折叠区仍可立即操作', async t => {
    const page = await setup(t, platform, 'reduce'); await show(page, platform);
    await page.locator('#fold').evaluate(node => { node.open = true; });
    // 手机端的 refined.css 在“减少动态效果”下把所有过渡压到 0.01 毫秒（展开时小箭头转向也是这样一闪而过）：这种不算，只数看得见的。
    assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running' && Number(a.effect?.getComputedTiming().endTime) > 1).length), 0);
    assert(await page.locator('#fold').evaluate(node => node.getBoundingClientRect().height > 150));
    await page.locator('#fold').evaluate(node => { node.open = false; });
    assert(await page.locator('#fold').evaluate(node => node.getBoundingClientRect().height < 80));
});

// ---------- shared/motion.js：弹层、菜单关闭时的“退场” ----------
// 合成的弹层 + 应用实际加载的全部样式（按 index.html 里的先后）+ shared/motion.js；菜单用真实的 shared/context-menu.js。
// 原则是“状态不延迟”：关闭照常立即生效，已经关掉的元素只是带着 is-leaving 多画一小会儿。
function cssInOrder(platform) {
    const dir = platform === 'mobile' ? path.join(root, 'mobile/www') : root;
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    return [...html.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)].map(m => fs.readFileSync(path.join(dir, m[1]), 'utf8')).join('\n');
}
async function setupMotion(t, platform, reducedMotion = 'no-preference') {
    const context = await browser.newContext({ viewport: { width: platform === 'mobile' ? 390 : 1200, height: 900 }, reducedMotion });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const layers = platform === 'mobile'
        ? `<div id="mask" class="sheet-mask"><div class="sheet"><button>保存</button></div></div>
           <div id="full" class="full-sheet"><div class="full-sheet-header"><button class="icon-btn">✕</button><div class="full-sheet-title">整屏页</div></div><div class="full-sheet-body">内容</div></div>`
        : `<div id="diary" class="diary-overlay"><div class="diary-window diary-editor-window"><button>保存</button></div></div>
           <div id="overlay" class="overlay"><div class="modal-box"><button>确定</button></div></div>
           <div id="editOverlay" class="overlay"><div class="modal-box"><button>保存</button></div></div>
           <div id="menu" class="menu-dropdown"><button>设置</button></div>`;
    // #under：铺满窗口、垫在弹层下面的按钮，用来确认退场中的弹层“点不到”（点击落到它下面的页面上）。
    await page.setContent(`<style>${cssInOrder(platform)}</style><style>body{margin:0;display:block}#under{position:fixed;inset:0;border:0;padding:0;background:none}</style>
      <button id="under" aria-label="弹层下面的页面"></button>${layers}`);
    for (const file of ['shared/motion.js', 'shared/context-menu.js']) await page.addScriptTag({ path: path.join(root, file) });
    await page.evaluate(() => {
        // 监视类名、内联样式用的是 MutationObserver：等一轮任务，让“关闭”那一轮脚本确实结束。
        window.tick = () => new Promise(resolve => setTimeout(resolve, 0));
        // 窗口正中现在点得到的是弹层自己（'layer'）还是别的元素（给出它的 id）。
        window.hitAtCentre = element => { const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return element.contains(hit) ? 'layer' : hit ? hit.id : ''; };
        // 退场从现在起还要多久结束（毫秒）；没有在退场时马上返回。
        window.untilLeft = element => { const started = performance.now(); return new Promise(resolve => { const check = () => element.classList.contains('is-leaving') ? requestAnimationFrame(check) : resolve(performance.now() - started); check(); }); };
    });
    t.after(async () => { await context.close(); assert.deepEqual(errors, [], '页面不可出现未捕获异常'); });
    return page;
}

test('watch()：去掉 show 后状态立即关闭，画面带 is-leaving 多留一小会儿（看得见、点不到、读屏读不到），播完后隐藏且不留痕迹', async t => {
    const page = await setupMotion(t, 'mobile');
    assert.equal(await page.evaluate(() => ChronicleMotion.reduced()), false);
    for (const [id, exit, hiddenBefore] of [['mask', 'chronicleBackdropLeave', null], ['full', 'chronicleFullLeave', 'false']]) {
        const shown = await page.evaluate(async ({ id, hiddenBefore }) => {
            const element = document.getElementById(id), stop = ChronicleMotion.watch(element);
            if (hiddenBefore !== null) element.setAttribute('aria-hidden', hiddenBefore);
            element.classList.add('show'); await tick();
            return { once: ChronicleMotion.watch(element) === stop, leaving: element.classList.contains('is-leaving'), display: getComputedStyle(element).display, hit: hitAtCentre(element) };
        }, { id, hiddenBefore });
        assert.deepEqual(shown, { once: true, leaving: false, display: 'flex', hit: 'layer' }, id + ' 打开着：同一个元素重复登记只算一次');
        const leaving = await page.evaluate(async id => {
            const element = document.getElementById(id);
            element.classList.remove('show'); await tick();
            const style = getComputedStyle(element), box = element.getBoundingClientRect();
            window.exitEnded = untilLeft(element);
            return { shown: element.classList.contains('show'), leaving: element.classList.contains('is-leaving'), api: ChronicleMotion.isLeaving(element), hidden: element.getAttribute('aria-hidden'),
                display: style.display, onScreen: box.width > 0 && box.height > 0, pointer: style.pointerEvents, innerPointer: getComputedStyle(element.querySelector('button')).pointerEvents,
                animation: style.animationName, hit: hitAtCentre(element) };
        }, id);
        assert.deepEqual(leaving, { shown: false, leaving: true, api: true, hidden: 'true', display: 'flex', onScreen: true, pointer: 'none', innerPointer: 'none', animation: exit, hit: 'under' }, id + ' 刚关掉');
        const lasted = await page.evaluate(() => window.exitEnded);
        assert.ok(lasted >= 100 && lasted < 3000, id + ' 的退场播了一小会儿就结束：' + Math.round(lasted) + ' 毫秒');
        const after = await page.evaluate(id => {
            const element = document.getElementById(id), style = getComputedStyle(element), box = element.getBoundingClientRect();
            return { cls: element.className, api: ChronicleMotion.isLeaving(element), hidden: element.getAttribute('aria-hidden'), keep: element.hasAttribute('data-leaving-display'), display: style.display, onScreen: box.width > 0 || box.height > 0, hit: hitAtCentre(element) };
        }, id);
        assert.deepEqual(after, { cls: id === 'mask' ? 'sheet-mask' : 'full-sheet', api: false, hidden: hiddenBefore, keep: false, display: 'none', onScreen: false, hit: 'under' }, id + ' 退场结束：隐藏，is-leaving 去掉，aria-hidden 放回原样');
    }
});

test('退场期间又被打开：立刻取消退场，之后不会被残留的收尾再关掉；取消监视后不再退场', async t => {
    const page = await setupMotion(t, 'mobile');
    const result = await page.evaluate(async () => {
        const element = document.getElementById('mask'), calls = [];
        ChronicleMotion.watch(element); element.classList.add('show'); await tick();
        element.classList.remove('show'); await tick();
        const during = element.classList.contains('is-leaving');
        // 已经在退场的元素不重播，只多带上这次的 done；被重新打开而取消时 done 收到 true。
        const again = ChronicleMotion.leave(element, { done: cancelled => calls.push(cancelled) });
        element.classList.add('show'); await tick();
        const style = getComputedStyle(element);
        const reopened = { leaving: element.classList.contains('is-leaving'), api: ChronicleMotion.isLeaving(element), hidden: element.getAttribute('aria-hidden'), display: style.display, pointer: style.pointerEvents, hit: hitAtCentre(element), calls: calls.slice() };
        await new Promise(resolve => setTimeout(resolve, 600));   // 比原来那次退场长得多
        const later = { shown: element.classList.contains('show'), leaving: element.classList.contains('is-leaving'), hidden: element.getAttribute('aria-hidden'), display: getComputedStyle(element).display, calls: calls.slice() };
        return { during, again, reopened, later };
    });
    assert.deepEqual(result, { during: true, again: true,
        reopened: { leaving: false, api: false, hidden: null, display: 'flex', pointer: 'auto', hit: 'layer', calls: [true] },
        later: { shown: true, leaving: false, hidden: null, display: 'flex', calls: [true] } });
    const stopped = await page.evaluate(async () => {
        const element = document.getElementById('full'), stop = ChronicleMotion.watch(element);
        element.classList.add('show'); await tick(); stop();
        element.classList.remove('show'); await tick();
        return { leaving: element.classList.contains('is-leaving'), hidden: element.getAttribute('aria-hidden'), display: getComputedStyle(element).display };
    });
    assert.deepEqual(stopped, { leaving: false, hidden: null, display: 'none' });
});

test('watchDisplay()：内联 display 从可见改成 none 时退场，期间保持原来的 display（flex / block / grid）；又打开就取消；没显示过的、只改别的样式的不退场', async t => {
    const page = await setupMotion(t, 'desktop');
    for (const [id, display] of [['diary', 'flex'], ['overlay', 'block'], ['editOverlay', 'grid']]) {
        const leaving = await page.evaluate(async ({ id, display }) => {
            const element = document.getElementById(id); ChronicleMotion.watchDisplay(element);
            // 从没显示过：把 display 设成 none 不算关闭。
            element.style.display = 'none'; await tick();
            const never = element.classList.contains('is-leaving');
            element.style.display = display; await tick();
            const open = { leaving: element.classList.contains('is-leaving'), display: getComputedStyle(element).display, hit: hitAtCentre(element) };
            // 开着时改别的内联样式：不退场。
            element.style.outlineColor = 'red'; await tick();
            const restyled = element.classList.contains('is-leaving');
            element.style.display = 'none'; await tick();
            const style = getComputedStyle(element), box = element.getBoundingClientRect();
            window.exitEnded = untilLeft(element);
            return { never, open, restyled, inline: element.style.display, leaving: element.classList.contains('is-leaving'), api: ChronicleMotion.isLeaving(element), keep: element.getAttribute('data-leaving-display'),
                display: style.display, onScreen: box.width > 0 && box.height > 0, pointer: style.pointerEvents, hidden: element.getAttribute('aria-hidden'),
                animation: style.animationName, panel: getComputedStyle(element.firstElementChild).animationName, hit: hitAtCentre(element) };
        }, { id, display });
        assert.deepEqual(leaving, { never: false, open: { leaving: false, display, hit: 'layer' }, restyled: false, inline: 'none', leaving: true, api: true, keep: display,
            display, onScreen: true, pointer: 'none', hidden: 'true', animation: 'chronicleBackdropLeave', panel: 'chroniclePanelLeave', hit: 'under' }, id + ' 刚关掉');
        const lasted = await page.evaluate(() => window.exitEnded);
        assert.ok(lasted >= 80 && lasted < 3000, id + ' 的退场播了一小会儿就结束：' + Math.round(lasted) + ' 毫秒');
        const after = await page.evaluate(async id => {
            const element = document.getElementById(id);
            // 已经关着时再改别的内联样式：也不会又播一次退场。
            element.style.outlineColor = 'blue'; await tick();
            return { inline: element.style.display, leaving: element.classList.contains('is-leaving'), keep: element.getAttribute('data-leaving-display'), hidden: element.getAttribute('aria-hidden'), display: getComputedStyle(element).display, hit: hitAtCentre(element) };
        }, id);
        assert.deepEqual(after, { inline: 'none', leaving: false, keep: null, hidden: null, display: 'none', hit: 'under' }, id + ' 退场结束');
    }
    // 退场期间又打开：立刻取消，照常显示。
    const reopened = await page.evaluate(async () => {
        const element = document.getElementById('diary');
        element.style.display = 'flex'; await tick(); element.style.display = 'none'; await tick();
        const during = element.classList.contains('is-leaving');
        element.style.display = 'flex'; await tick();
        const now = { leaving: element.classList.contains('is-leaving'), keep: element.getAttribute('data-leaving-display'), hidden: element.getAttribute('aria-hidden'), pointer: getComputedStyle(element).pointerEvents, hit: hitAtCentre(element) };
        await new Promise(resolve => setTimeout(resolve, 500));
        return { during, now, later: { inline: element.style.display, display: getComputedStyle(element).display, leaving: element.classList.contains('is-leaving') } };
    });
    assert.deepEqual(reopened, { during: true, now: { leaving: false, keep: null, hidden: null, pointer: 'auto', hit: 'layer' }, later: { inline: 'flex', display: 'flex', leaving: false } });
    await page.evaluate(() => { document.getElementById('diary').style.display = 'none'; });
    await page.waitForFunction(() => !document.getElementById('diary').classList.contains('is-leaving'), null, { timeout: 5000 });
    // 电脑右上的菜单靠 show 类开关：同样退场，期间按原来的 display（block）画着。
    const menu = await page.evaluate(async () => {
        const element = document.getElementById('menu'); ChronicleMotion.watch(element);
        element.classList.add('show'); await tick(); element.classList.remove('show'); await tick();
        const style = getComputedStyle(element); window.exitEnded = untilLeft(element);
        return { leaving: element.classList.contains('is-leaving'), display: style.display, pointer: style.pointerEvents, animation: style.animationName };
    });
    assert.deepEqual(menu, { leaving: true, display: 'block', pointer: 'none', animation: 'chroniclePopLeave' });
    await page.evaluate(() => window.exitEnded);
    assert.equal(await page.locator('#menu').isVisible(), false);
});

test('remove()：关掉的菜单、临时弹层带着 is-leaving 多留一小会儿（inert、读屏读不到、id 去掉），播完才真正移除', async t => {
    const page = await setupMotion(t, 'desktop');
    // 真实的共享菜单：close() 之后状态已经是“关了”，节点由 remove() 多留一小会儿。
    await page.evaluate(() => { window.ran = 0; window.menuNode = ChronicleContextMenu.open({ x: 40, y: 40, label: '合成菜单', items: [{ label: '合成操作', action() { window.ran++; } }] }); });
    assert.equal(await page.getByRole('menu', { name: '合成菜单' }).count(), 1);
    const closing = await page.evaluate(() => {
        ChronicleContextMenu.close();
        const node = window.menuNode, style = getComputedStyle(node);
        return { open: ChronicleContextMenu.isOpen(), connected: node.isConnected, leaving: node.classList.contains('is-leaving'), inert: node.hasAttribute('inert'), hidden: node.getAttribute('aria-hidden'), pointer: style.pointerEvents, animation: style.animationName };
    });
    assert.deepEqual(closing, { open: false, connected: true, leaving: true, inert: true, hidden: 'true', pointer: 'none', animation: 'chronicleContextOut' });
    assert.equal(await page.getByRole('menu', { name: '合成菜单' }).count(), 0, '退场中的菜单按角色已经找不到');
    await page.waitForFunction(() => !window.menuNode.isConnected, null, { timeout: 5000 });
    assert.equal(await page.locator('.chronicle-context-menu').count(), 0);
    assert.equal(await page.evaluate(() => window.ran), 0);
    // 直接调用：带 id 的临时弹层（备忘录的“编辑历史”那一种）。
    const direct = await page.evaluate(async () => {
        const node = document.createElement('section'); node.id = 'tempLayer'; node.className = 'memo-history-overlay'; node.innerHTML = '<div class="memo-history">合成弹层</div>'; document.body.append(node);
        await tick();
        let done = 0; const started = performance.now(), playing = ChronicleMotion.remove(node, { done: () => { done++; } });
        const during = { playing, connected: node.isConnected, byId: Boolean(document.getElementById('tempLayer')), leaving: node.classList.contains('is-leaving'), inert: node.hasAttribute('inert'), hidden: node.getAttribute('aria-hidden'), done };
        await new Promise(resolve => { const check = () => node.isConnected ? requestAnimationFrame(check) : resolve(); check(); });
        return { during, lasted: performance.now() - started, after: { connected: node.isConnected, done },
            nothing: ChronicleMotion.remove(null), detached: ChronicleMotion.remove(document.createElement('div')) };
    });
    assert.deepEqual(direct.during, { playing: true, connected: true, byId: false, leaving: true, inert: true, hidden: 'true', done: 0 });
    assert.deepEqual(direct.after, { connected: false, done: 1 }, '播完后移除，done 只调用一次');
    assert.ok(direct.lasted >= 80 && direct.lasted < 3000, '退场播了一小会儿：' + Math.round(direct.lasted) + ' 毫秒');
    assert.deepEqual([direct.nothing, direct.detached], [false, false], '没有节点、节点不在页面上时什么都不播');
});

for (const platform of ['desktop', 'mobile']) test(platform + ' 减少动态效果：关闭后没有 is-leaving，立即隐藏、立即移除', async t => {
    const page = await setupMotion(t, platform, 'reduce');
    const state = await page.evaluate(async platform => {
        const result = { reduced: ChronicleMotion.reduced() };
        if (platform === 'mobile') {
            const element = document.getElementById('mask'); ChronicleMotion.watch(element);
            element.classList.add('show'); await tick(); element.classList.remove('show'); await tick();
            result.layer = { leaving: element.classList.contains('is-leaving'), api: ChronicleMotion.isLeaving(element), hidden: element.getAttribute('aria-hidden'), keep: element.getAttribute('data-leaving-display'), display: getComputedStyle(element).display, hit: hitAtCentre(element) };
        } else {
            const element = document.getElementById('diary'); ChronicleMotion.watchDisplay(element);
            element.style.display = 'flex'; await tick(); element.style.display = 'none'; await tick();
            result.layer = { leaving: element.classList.contains('is-leaving'), api: ChronicleMotion.isLeaving(element), hidden: element.getAttribute('aria-hidden'), keep: element.getAttribute('data-leaving-display'), display: getComputedStyle(element).display, hit: hitAtCentre(element) };
        }
        // 手动 leave：不播，done 立即收到 false。
        const calls = [], target = document.getElementById(platform === 'mobile' ? 'full' : 'overlay');
        result.leave = [ChronicleMotion.leave(target, { done: cancelled => calls.push(cancelled) }), calls.slice(), target.classList.contains('is-leaving')];
        // remove：立即移除。
        const node = document.createElement('section'); node.id = 'tempLayer'; node.className = 'memo-history-overlay'; document.body.append(node);
        let done = 0; result.remove = [ChronicleMotion.remove(node, { done: () => { done++; } }), node.isConnected, done, node.classList.contains('is-leaving')];
        // 共享菜单：关掉就没了。
        const menu = ChronicleContextMenu.open({ x: 20, y: 20, label: '合成菜单', items: [{ label: '合成操作' }] }); ChronicleContextMenu.close();
        result.menu = [menu.isConnected, document.querySelectorAll('.chronicle-context-menu').length];
        // “刚被动过的那一项”在减少动态效果下也不播。
        ChronicleMotion.mark('todo:1'); result.marked = ChronicleMotion.marked('todo:1');
        return result;
    }, platform);
    assert.deepEqual(state, { reduced: true, layer: { leaving: false, api: false, hidden: null, keep: null, display: 'none', hit: 'under' },
        leave: [false, [false], false], remove: [false, false, 1, false], menu: [false, 0], marked: false });
});

test('direction()、mark() / marked()：同层切换的方向按导航里的先后；“刚被动过的那一项”只在同一轮脚本里有效', async t => {
    const page = await setupMotion(t, 'mobile');
    const result = await page.evaluate(async () => {
        const M = ChronicleMotion;
        M.mark('todo:1'); M.mark(7);
        const now = [M.marked('todo:1'), M.marked('7'), M.marked('todo:2')];
        await tick();
        return { directions: [M.direction(0, 2), M.direction(2, 0), M.direction(1, 1), M.direction(-1, 2), M.direction(0, undefined)], now, later: [M.marked('todo:1'), M.marked(7)] };
    });
    assert.deepEqual(result, { directions: ['forward', 'back', '', '', ''], now: [true, true, false], later: [false, false] });
});
