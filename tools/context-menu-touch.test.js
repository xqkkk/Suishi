'use strict';
// 长按菜单（2.47）：shared/context-menu.js 的触屏长按与底部菜单。合成页面，不读本机数据、不联网。
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const root = path.resolve(__dirname, '..');
let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }); });
after(async () => { await browser?.close(); });

async function fixture(t, { width = 390, touch = true } = {}) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: touch, isMobile: touch, locale: 'zh-CN', reducedMotion: 'reduce' });
    t.after(() => context.close());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message)); t.after(() => assert.deepEqual(errors, []));
    await page.route('**/*', route => route.abort());
    await page.clock.install({ time: new Date('2026-11-21T04:00:00Z') });
    await page.setContent('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;font:16px system-ui"><div id="card" style="margin:200px 20px;padding:20px;border:1px solid #ccc">长按这张卡片 <b>合成文字</b><textarea id="note">可以选字</textarea></div><div id="below" style="height:400px"></div></body>');
    await page.addStyleTag({ path: path.join(root, 'shared/context-menu.css') });
    await page.addScriptTag({ path: path.join(root, 'shared/context-menu.js') });
    await page.evaluate(() => {
        window.calls = []; window.backListeners = []; window.removed = 0;
        // 模拟安卓 App 插件的返回键监听。
        window.Capacitor = { Plugins: { App: { addListener(name, callback) { const binding = { name, callback, remove() { window.removed++; window.backListeners = window.backListeners.filter(item => item !== binding); } }; window.backListeners.push(binding); return Promise.resolve(binding); } } } };
        const card = document.getElementById('card');
        card.addEventListener('click', () => calls.push('card-click'));
        document.getElementById('below').addEventListener('click', () => calls.push('below-click'));
        window.unbind = ChronicleContextMenu.bind(card, () => [
            { label: '打开', action: () => calls.push('open') },
            { label: '置顶', hint: '合成', action: () => calls.push('pin') },
            '-',
            { label: '删除', danger: true, action: () => calls.push('delete') }
        ], { label: '卡片操作', title: () => '合成卡片标题' });
    });
    return page;
}
// 合成触控：按下、（可选）移动、等待、松手，再补一次点击（真实系统松手后可能会发 click）。
async function touch(page, { hold = 520, move = 0, selector = '#card', contextAt = -1, cancelAt = -1 } = {}) {
    const box = await page.locator(selector).boundingBox(), x = box.x + 30, y = box.y + 20;
    const fire = (type, dx = 0, extra = {}) => page.evaluate(({ selector, type, x, y, extra }) => {
        const target = document.querySelector(selector).firstChild?.nodeType === 3 ? document.querySelector(selector) : document.querySelector(selector);
        const Event = type === 'click' ? MouseEvent : type === 'contextmenu' ? PointerEvent : PointerEvent;
        target.dispatchEvent(new Event(type, { pointerId: 9, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === 'pointerup' ? 0 : 1, ...extra }));
    }, { selector, type, x: x + dx, y, extra });
    await fire('pointerdown');
    if (move) await fire('pointermove', move);
    if (contextAt >= 0) { await page.clock.runFor(contextAt); await fire('contextmenu'); await page.clock.runFor(Math.max(0, hold - contextAt)); }
    else if (cancelAt >= 0) { await page.clock.runFor(cancelAt); await fire('pointercancel'); await page.clock.runFor(Math.max(0, hold - cancelAt)); return; }
    else await page.clock.runFor(hold);
    await fire('pointerup', move); await fire('click', move);
}
const sheet = page => page.locator('.chronicle-context-menu.is-sheet');

test('长按半秒从底部弹出菜单：顶部写着长按的那一项，危险操作标红，松手不算点击', async t => {
    const page = await fixture(t);
    await touch(page);
    assert.equal(await sheet(page).count(), 1);
    assert.equal(await page.locator('.chronicle-context-title').textContent(), '合成卡片标题');
    assert.deepEqual(await sheet(page).getByRole('menuitem').allTextContents(), ['打开', '置顶合成', '删除', '取消']);
    assert.equal(await sheet(page).getByRole('menuitem', { name: '删除' }).evaluate(node => node.classList.contains('is-danger')), true);
    assert.equal(await page.getByRole('menu', { name: '卡片操作：合成卡片标题' }).count(), 1);
    assert.deepEqual(await page.evaluate(() => calls), [], '长按后的松手和点击都没有触发卡片本身');
    // 底部铺满、贴着屏幕底边，按钮够大。
    const geometry = await page.evaluate(() => { const r = document.querySelector('.is-sheet').getBoundingClientRect(), item = document.querySelector('.is-sheet .chronicle-context-item').getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight, item: item.height }; });
    assert.equal(geometry.left, 0); assert.equal(Math.round(geometry.right), geometry.width); assert.equal(Math.round(geometry.bottom), geometry.height); assert.ok(geometry.item >= 48, '按钮高度 ' + geometry.item);
    await sheet(page).getByRole('menuitem', { name: '置顶' }).click();
    await page.clock.runFor(10);
    assert.deepEqual(await page.evaluate(() => calls), ['pin']); assert.equal(await sheet(page).count(), 0);
    assert.equal(await page.locator('.chronicle-context-backdrop').count(), 0);
});

test('按住时移动、滚动或很快松手都不弹菜单；轻点照常是点击', async t => {
    const page = await fixture(t);
    await touch(page, { move: 14 }); assert.equal(await sheet(page).count(), 0, '移动超过 10px 取消');
    await touch(page, { cancelAt: 200 }); assert.equal(await sheet(page).count(), 0, '页面开始滚动（pointercancel）取消');
    await page.evaluate(() => { calls.length = 0; });
    await touch(page, { hold: 200 }); assert.equal(await sheet(page).count(), 0); assert.deepEqual(await page.evaluate(() => calls), ['card-click'], '轻点照常点开');
    await touch(page, { selector: '#note' }); assert.equal(await sheet(page).count(), 0, '输入框里长按留给系统选字');
});

test('系统的长按“右键”和计时器只弹一次；鼠标右键仍是小菜单', async t => {
    const page = await fixture(t);
    await touch(page, { contextAt: 300 });
    assert.equal(await sheet(page).count(), 1, '系统的长按事件先到，立即弹出');
    assert.equal(await page.locator('.chronicle-context-menu').count(), 1, '计时器到点不再弹第二个');
    await page.keyboard.press('Escape'); assert.equal(await sheet(page).count(), 0);
    // 系统先取消了按下、只发来触控来源的右键：同样从底部弹出。
    await page.evaluate(() => { const card = document.getElementById('card'), r = card.getBoundingClientRect(); card.dispatchEvent(new PointerEvent('contextmenu', { pointerType: 'touch', bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })); });
    assert.equal(await sheet(page).count(), 1); await page.keyboard.press('Escape');
    const box = await page.locator('#card').boundingBox();
    await page.mouse.click(box.x + 20, box.y + 20, { button: 'right' });
    assert.equal(await page.locator('.chronicle-context-menu:not(.is-sheet)').count(), 1, '鼠标右键是指针处的小菜单');
    assert.equal(await page.locator('.chronicle-context-backdrop').count(), 0);
});

test('点遮罩只关菜单、不会点到下面；“取消”关闭；返回键先关菜单，同一次返回不再往下传', async t => {
    const page = await fixture(t);
    await touch(page); await page.clock.runFor(50);
    assert.equal(await page.evaluate(() => backListeners.length), 1, '弹出时接管返回键');
    await page.mouse.click(195, 100);
    assert.equal(await sheet(page).count(), 0); assert.deepEqual(await page.evaluate(() => calls), [], '没有点到下面的内容');
    assert.equal(await page.evaluate(() => backListeners.length), 0, '关掉后交还返回键');
    await touch(page); await sheet(page).getByRole('menuitem', { name: '取消' }).click(); assert.equal(await sheet(page).count(), 0);
    await touch(page); await page.clock.runFor(50);
    const back = await page.evaluate(() => { backListeners[0].callback(); return [document.querySelectorAll('.chronicle-context-menu').length, ChronicleContextMenu.consumeBack()]; });
    assert.deepEqual(back, [0, true], '返回键关掉菜单；同一次返回里别的监听再问也算已处理');
    await page.clock.runFor(500);
    assert.equal(await page.evaluate(() => ChronicleContextMenu.consumeBack()), false, '之后的返回键照常交给页面');
});

test('触屏上能长按的地方按住不选字（输入框照常能选），展开屏上底部菜单居中不超过 520px', async t => {
    const page = await fixture(t);
    const style = await page.evaluate(() => [getComputedStyle(document.getElementById('card')).userSelect, getComputedStyle(document.getElementById('note')).userSelect]);
    assert.deepEqual(style, ['none', 'text']);
    const wide = await fixture(t, { width: 840 });
    await touch(wide);
    const r = await wide.evaluate(() => { const box = document.querySelector('.is-sheet').getBoundingClientRect(); return { width: box.width, center: box.left + box.width / 2, view: innerWidth }; });
    assert.ok(r.width <= 520.5 && Math.abs(r.center - r.view / 2) < 1, JSON.stringify(r));
    // 电脑（鼠标）上不改选字。
    const desktop = await fixture(t, { width: 1200, touch: false });
    assert.equal(await desktop.evaluate(() => getComputedStyle(document.getElementById('card')).userSelect), 'auto');
    // 解绑后不再响应。
    await page.evaluate(() => unbind());
    await touch(page); assert.equal(await sheet(page).count(), 0);
});
