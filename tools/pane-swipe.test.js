'use strict';
// 左右拖动切换页面：识别手势和“两页一起跟着手走”的 shared/pane-swipe.js 三端共用，
// 手机（mobile/www/js/pane-swipe.js）认手指横滑，电脑（scripts/pane-swipe.js）另外认鼠标按住拖动、触控板两指轻扫 / 鼠标横向滚轮。
// 这里用合成页面 + 真实的触摸、鼠标、滚轮事件（CDP），加载两端真实的接线脚本和样式，不加载应用数据；
// 真实页面上的翻月、位置是否对得上在 tools/pane-slide.test.js。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const ROOT = path.resolve(__dirname, '..');
const Swipe = require('../shared/pane-swipe.js');
const PANES = ['calendar', 'diary', 'todo', 'memos', 'usage', 'review'];
let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }); });
after(async () => { await browser?.close(); });
const paneId = name => 'pane' + name[0].toUpperCase() + name.slice(1);
const near = (actual, expected, message, slack = 1.5) => assert.ok(Math.abs(actual - expected) <= slack, `${message}：${actual}，应为 ${expected}`);

// ---------- 手机：手指横滑 ----------
async function setup(t, { reducedMotion = 'no-preference', start = 'diary' } = {}) {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, reducedMotion });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const sections = PANES.map(name => `<section class="pane${name === start ? ' visible' : ''}" id="${paneId(name)}"><div class="list"><div class="tall">${name}</div></div></section>`).join('');
    // 骨架和手机页面一样：顶栏、页签行（只有日历页显示）、主体、底部导航；样式用真实的 mobile-workspaces.css（旁边那一页怎么显示写在那里）。
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>
        html,body{margin:0;height:100%;overflow:hidden}body{display:flex;flex-direction:column}
        .app-bar{height:48px;flex:none}.table-tabs{height:40px;flex:none;display:flex;background:#eee}
        .app-body{flex:1;display:flex;min-height:0;overflow:hidden}
        .pane{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0}
        #bottomNav{height:56px;flex:none}
        .list{flex:1;min-height:0;overflow-y:auto}.tall{height:2400px}
        #tabs{overflow-x:auto;width:300px;white-space:nowrap;flex:none}#tabs>div{width:1200px;height:40px}
        .ut-ribbon{height:44px;flex:none}#field{display:block;width:300px;height:40px;flex:none}
        .sheet-mask{display:none}.sheet-mask.show{display:block;position:fixed;inset:0}
    </style>
    <body data-active-pane="${start}"><header class="app-bar">顶栏</header><nav class="table-tabs" id="tableTabs">页签行</nav>
    <main class="app-body" id="appBody">${sections}</main>
    <nav id="bottomNav">${PANES.map(name => `<button class="nav-item" data-pane="${name}">${name}</button>`).join('')}</nav>
    <div class="sheet-mask" id="mask"></div></body>`);
    await page.addStyleTag({ path: path.join(ROOT, 'mobile/www/css/mobile-workspaces.css') });
    // 每一页顶部放几种“不该翻页”的起手位置。
    await page.evaluate(() => {
        const pane = document.querySelector('.pane.visible');
        pane.insertAdjacentHTML('afterbegin', '<input id="field"><div id="tabs"><div>页签</div></div><div class="ut-ribbon" id="ribbon">时间条</div>');
        window.calls = [];
        const paneId = name => 'pane' + name[0].toUpperCase() + name.slice(1);
        // switchResult：让“切换”像离开备忘录那样先等一下（Promise），或者干脆没换成。
        window.MobileChronicle = { switchPane(name) {
            window.calls.push(name);
            const apply = () => { document.body.dataset.activePane = name; for (const el of document.querySelectorAll('.pane')) el.classList.toggle('visible', el.id === paneId(name)); };
            if (window.switchResult) return window.switchResult(apply);
            apply();
        } };
    });
    await page.addScriptTag({ path: path.join(ROOT, 'shared/pane-swipe.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'mobile/www/js/pane-swipe.js') });
    const cdp = await context.newCDPSession(page);
    // 触摸事件带明确的时间戳（秒），手势的快慢由 duration 决定，不受测试机器快慢影响。
    let clock = Date.now() / 1000;
    async function swipe(from, to, { steps = 6, duration = 120, hold = false } = {}) {
        clock += 1; const begin = clock;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', timestamp: begin, touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
        for (let i = 1; i <= steps; i++) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: begin + duration / 1000 * i / steps, touchPoints: [{ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps, id: 1 }] });
            await page.waitForTimeout(12);
        }
        clock = begin + duration / 1000 + 0.005;
        if (!hold) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: clock, touchPoints: [] });
        // 连续的触摸移动是跟着画面刷新一批批送到页面的：按住不放时，等页面把最后几下处理完再量位置。
        else await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 40))));
    }
    const release = () => { clock += 0.01; return cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: clock, touchPoints: [] }); };
    /** 等这一次滑动（连同松手后的滑到位 / 滑回）结束。 */
    const settled = () => page.waitForFunction(() => !window.MobilePaneSwipe.sliding(), null, { timeout: 5000 });
    const active = () => page.evaluate(() => document.body.dataset.activePane);
    const calls = () => page.evaluate(() => window.calls.slice());
    /** 各部分现在画在哪（包含滑动的位移）。 */
    const boxes = () => page.evaluate(() => Object.fromEntries(['tableTabs', 'appBody', ...[...document.querySelectorAll('.pane')].map(node => node.id)].map(id => { const node = document.getElementById(id), r = node.getBoundingClientRect(); return [id, { shown: node.getClientRects().length > 0, left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom, peer: node.classList.contains('pane-swipe-peer') }]; })));
    /** 滑动留下的临时东西：类名、内联样式。结束之后应该一样不剩。 */
    const leftovers = () => page.evaluate(() => [
        ...[...document.querySelectorAll('.pane, #tableTabs, #appBody')].filter(node => node.getAttribute('style')).map(node => node.id + ' style=' + node.getAttribute('style')),
        ...[...document.querySelectorAll('.pane-swipe-peer')].map(node => node.id + ' 还带着 pane-swipe-peer'),
        ...(document.documentElement.classList.contains('pane-sliding') ? ['html 还带着 pane-sliding'] : []),
        ...(document.body.classList.contains('pane-swiping') ? ['body 还带着 pane-swiping'] : []),
    ]);
    t.after(() => assert.deepEqual(errors, [], '页面不应报错'));
    return { page, swipe, release, settled, active, calls, boxes, leftovers };
}

test('手机：向左滑到下一页、向右滑回上一页；途中当前页和旁边那一页一起跟着手走，松手后滑到位，不留临时样式', async t => {
    const { page, swipe, release, settled, active, calls, boxes, leftovers } = await setup(t);
    const before = await boxes();
    await swipe({ x: 300, y: 400 }, { x: 180, y: 404 }, { hold: true });
    const mid = await boxes();
    near(mid.paneDiary.left, -120, '当前页跟着手向左移动 120px');
    assert.equal(mid.paneTodo.shown && mid.paneTodo.peer, true, '下一页在途中就显示出来');
    near(mid.paneTodo.left, 390 - 120, '下一页紧跟在右边，一起移动');
    near(mid.paneTodo.top, before.paneDiary.top, '下一页和当前页一样高（上边）'); near(mid.paneTodo.bottom, before.paneDiary.bottom, '下一页和当前页一样高（下边）');
    assert.equal(mid.paneCalendar.shown, false, '另一边的页面不显示');
    assert.deepEqual(await page.evaluate(() => [document.documentElement.classList.contains('pane-sliding'), document.body.classList.contains('pane-swiping')]), [true, true], '滑动期间带标记');
    assert.equal(await active(), 'diary', '还没松手：没有切换');
    await release(); await settled();
    assert.equal(await active(), 'todo', '向左滑应到下一页');
    const done = await boxes();
    near(done.paneTodo.left, 0, '新页面停在原位'); assert.equal(done.paneDiary.shown, false);
    assert.deepEqual(await leftovers(), [], '结束后不留临时样式');
    await swipe({ x: 100, y: 400 }, { x: 290, y: 395 }); await settled();
    assert.equal(await active(), 'diary', '向右滑应回上一页');
    assert.deepEqual(await calls(), ['todo', 'diary']);
    assert.deepEqual(await leftovers(), []);
});

test('手机：快速一划距离短也算；慢慢拖一小段不算，两页一起滑回原位', async t => {
    const { swipe, settled, active, boxes, leftovers } = await setup(t);
    await swipe({ x: 250, y: 400 }, { x: 200, y: 402 }, { steps: 3, duration: 45 }); await settled();
    assert.equal(await active(), 'todo', '快速短划应切换');
    await swipe({ x: 250, y: 400 }, { x: 205, y: 402 }, { steps: 8, duration: 900 }); await settled();
    assert.equal(await active(), 'todo', '慢慢拖 45px 不应切换');
    const rest = await boxes();
    near(rest.paneTodo.left, 0, '没切换时页面回到原位'); assert.equal(rest.paneMemos.shown, false, '旁边那一页收起来');
    assert.deepEqual(await leftovers(), [], '没切换时也不留临时样式');
});

test('手机：拖动途中改方向，换成另一边的页面；回到起点附近松手不切换', async t => {
    const { page, cdp, settled, active, calls, boxes, leftovers } = await (async () => { const all = await setup(t); return { ...all, cdp: await all.page.context().newCDPSession(all.page) }; })();
    let clock = Date.now() / 1000 + 5;
    const touch = (type, x, y) => { clock += 0.03; return cdp.send('Input.dispatchTouchEvent', { type, timestamp: clock, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] }); };
    await touch('touchStart', 200, 400);
    for (const x of [180, 150, 120]) await touch('touchMove', x, 401);
    await page.waitForTimeout(30);
    let mid = await boxes();
    assert.equal(mid.paneTodo.shown, true, '向左拖：右边是下一页'); near(mid.paneTodo.left, 390 - 80, '下一页的位置');
    for (const x of [160, 200, 240, 290]) await touch('touchMove', x, 401);
    await page.waitForTimeout(30);
    mid = await boxes();
    assert.equal(mid.paneTodo.shown, false, '改成向右拖：下一页收起');
    assert.equal(mid.paneCalendar.shown && mid.paneCalendar.peer, true, '左边换成上一页');
    near(mid.paneDiary.left, 90, '当前页跟着手到右边'); near(mid.paneCalendar.left, 90 - 390, '上一页紧跟在左边');
    for (const x of [240, 215]) await touch('touchMove', x, 401);
    // 慢慢回到起点附近再松手：不切换。
    clock += 0.6; await touch('touchEnd');
    await settled();
    assert.equal(await active(), 'diary'); assert.deepEqual(await calls(), []);
    assert.deepEqual(await leftovers(), []);
});

test('手机：系统减弱动态效果时不跟手、不提前显示旁边那一页，但仍可切换', async t => {
    const still = await setup(t, { reducedMotion: 'reduce' });
    await still.swipe({ x: 300, y: 400 }, { x: 180, y: 404 }, { hold: true });
    const mid = await still.boxes();
    near(mid.paneDiary.left, 0, '减弱动态效果时当前页不动'); assert.equal(mid.paneTodo.shown, false, '旁边那一页不提前显示');
    await still.release(); await still.settled();
    assert.equal(await still.active(), 'todo', '减弱动态效果时仍然可以滑动切换');
    assert.deepEqual(await still.leftovers(), []);
});

test('手机：第一页再往前、最后一页再往后：只有一点阻尼，松手弹回，不切换', async t => {
    const last = await setup(t, { start: 'review' });
    await last.swipe({ x: 300, y: 400 }, { x: 100, y: 400 }, { hold: true });
    const mid = await last.boxes();
    assert.ok(mid.paneReview.left < -20 && mid.paneReview.left >= -56, '没有下一页时只跟一点：' + mid.paneReview.left);
    assert.ok(Object.entries(mid).every(([id, box]) => id === 'paneReview' || !id.startsWith('pane') || !box.shown), '没有别的页面显示出来');
    await last.release(); await last.settled();
    assert.equal(await last.active(), 'review'); near((await last.boxes()).paneReview.left, 0, '弹回原位');
    // 第一页（日历）往前：这里的合成页面没有“翻月”，同样只有阻尼。
    const first = await setup(t, { start: 'calendar' });
    await first.swipe({ x: 100, y: 400 }, { x: 300, y: 400 }); await first.settled();
    assert.equal(await first.active(), 'calendar');
    assert.deepEqual([await first.calls(), await last.calls()], [[], []]);
    assert.deepEqual([await first.leftovers(), await last.leftovers()], [[], []]);
});

test('手机：竖着滚动、斜着滑、从屏幕边缘起手都不翻页（监听都是被动的，不拦截滚动）', async t => {
    const { swipe, settled, active, calls, boxes, leftovers } = await setup(t);
    await swipe({ x: 200, y: 600 }, { x: 205, y: 300 }, { hold: true });
    near((await boxes()).paneDiary.left, 0, '竖向滑动时页面不横向移动');
    await swipe({ x: 300, y: 300 }, { x: 180, y: 420 });
    await swipe({ x: 12, y: 400 }, { x: 220, y: 400 });
    await swipe({ x: 380, y: 400 }, { x: 150, y: 400 });
    await settled();
    assert.equal(await active(), 'diary');
    assert.deepEqual(await calls(), []); assert.deepEqual(await leftovers(), []);
});

test('手机：输入框、能横向滚动的区域、时间条上起手不翻页；弹层开着或键盘弹出时不翻页', async t => {
    const { page, swipe, settled, active, calls } = await setup(t);
    const center = async selector => page.evaluate(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, selector);
    for (const selector of ['#field', '#tabs', '#ribbon']) { const from = await center(selector); await swipe({ x: 280, y: from.y }, { x: 90, y: from.y + 2 }); await settled(); assert.equal(await active(), 'diary', selector + ' 上起手不应翻页'); }
    await page.evaluate(() => document.getElementById('mask').classList.add('show'));
    await swipe({ x: 300, y: 500 }, { x: 100, y: 500 }); await settled();
    assert.equal(await active(), 'diary', '弹层开着不应翻页');
    await page.evaluate(() => { document.getElementById('mask').classList.remove('show'); document.body.classList.add('keyboard-open'); });
    await swipe({ x: 300, y: 500 }, { x: 100, y: 500 }); await settled();
    assert.equal(await active(), 'diary', '键盘弹出时不应翻页');
    await page.evaluate(() => document.body.classList.remove('keyboard-open'));
    await swipe({ x: 300, y: 500 }, { x: 100, y: 500 }); await settled();
    assert.deepEqual(await calls(), ['todo'], '限制解除后可以翻页');
});

test('手机：日历页是“页签行 + 月历”一起滑；别的页滑进来时占到页签行那一块，滑回日历时页签行先显示出来——位置和切换之后一样', async t => {
    const { swipe, release, settled, active, boxes, leftovers } = await setup(t, { start: 'calendar' });
    const start = await boxes();
    assert.equal(start.tableTabs.shown, true, '日历页上面有页签行'); near(start.paneCalendar.top, start.tableTabs.bottom, '月历在页签行下面');
    await swipe({ x: 300, y: 500 }, { x: 150, y: 503 }, { hold: true });
    let mid = await boxes();
    near(mid.tableTabs.left, -150, '页签行跟着月历一起滑走'); near(mid.paneCalendar.left, -150, '月历跟着手');
    near(mid.paneDiary.left, 390 - 150, '日记页从右边跟进来');
    near(mid.paneDiary.top, start.tableTabs.top, '日记页占到页签行那一块（上边对齐页签行）'); near(mid.paneDiary.bottom, start.paneCalendar.bottom, '下边不变');
    await release(); await settled();
    assert.equal(await active(), 'diary');
    let done = await boxes();
    assert.equal(done.tableTabs.shown, false, '别的页没有页签行');
    near(done.paneDiary.top, mid.paneDiary.top, '切换之后日记页就在滑进来的位置，不跳'); near(done.paneDiary.height, mid.paneDiary.height, '高度也一样');
    assert.deepEqual(await leftovers(), []);
    // 滑回日历。
    await swipe({ x: 100, y: 500 }, { x: 260, y: 497 }, { hold: true });
    mid = await boxes();
    assert.equal(mid.tableTabs.shown && mid.tableTabs.peer && mid.paneCalendar.shown && mid.paneCalendar.peer, true, '页签行和月历都先显示出来');
    near(mid.tableTabs.left, 160 - 390, '页签行在左边跟进来'); near(mid.paneCalendar.left, 160 - 390, '月历在左边跟进来');
    near(mid.tableTabs.top, start.tableTabs.top, '页签行在它切换之后的位置'); near(mid.paneCalendar.top, start.paneCalendar.top, '月历在页签行下面'); near(mid.paneCalendar.bottom, start.paneCalendar.bottom, '月历的下边');
    await release(); await settled();
    assert.equal(await active(), 'calendar');
    done = await boxes();
    for (const id of ['tableTabs', 'paneCalendar']) for (const side of ['left', 'top', 'width', 'height']) near(done[id][side], start[id][side], id + ' 回到原来的 ' + side);
    assert.deepEqual(await leftovers(), []);
});

test('手机：日历页先翻月（MobileChronicle.monthSlide 给出目标时用它）；它说翻不了才换页', async t => {
    const { page, swipe, release, settled, active, calls, boxes, leftovers } = await setup(t, { start: 'calendar' });
    await page.evaluate(() => {
        window.months = [];
        // 往前总能翻；往后“已经是本月”翻不了。
        window.MobileChronicle.monthSlide = direction => {
            if (direction > 0) return null;
            const pane = document.getElementById('paneCalendar'), grid = pane.querySelector('.list'); let ghost = null;
            return { key: 'month', width: pane.clientWidth, from: [grid],
                enter() { ghost = document.createElement('div'); ghost.id = 'ghost'; ghost.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100px;background:#ccc'; pane.appendChild(ghost); return [ghost]; },
                leave() { ghost?.remove(); ghost = null; }, commit() { window.months.push('prev'); return true; } };
        };
    });
    const gridLeft = await page.evaluate(() => document.querySelector('#paneCalendar .list').getBoundingClientRect().left);
    await swipe({ x: 100, y: 500 }, { x: 260, y: 503 }, { hold: true });
    const mid = await boxes();
    near(mid.paneCalendar.left, 0, '翻月时整页不动，只有月历在滑'); near(mid.tableTabs.left, 0, '页签行不动');
    const inner = await page.evaluate(() => ['#paneCalendar .list', '#ghost'].map(selector => document.querySelector(selector).getBoundingClientRect().left));
    near(inner[0], gridLeft + 160, '眼前的月历跟着手'); near(inner[1], 160 - 390, '上一个月从左边跟进来');
    await release(); await settled();
    assert.deepEqual(await page.evaluate(() => [window.months, Boolean(document.getElementById('ghost'))]), [['prev'], false], '滑到位后翻月，临时的那份拿掉');
    assert.equal(await active(), 'calendar'); assert.deepEqual(await calls(), []);
    assert.deepEqual(await leftovers(), []);
    // 往后：翻不了月，换到下一页。
    await swipe({ x: 300, y: 500 }, { x: 150, y: 503 }); await settled();
    assert.equal(await active(), 'diary');
});

test('手机：连着快速滑两次，上一次还没滑到位就立刻到位，两次都算', async t => {
    const { swipe, settled, active, calls, leftovers } = await setup(t);
    await swipe({ x: 300, y: 400 }, { x: 150, y: 402 }, { steps: 4, duration: 60 });
    await swipe({ x: 300, y: 400 }, { x: 150, y: 402 }, { steps: 4, duration: 60 });
    await settled();
    assert.deepEqual(await calls(), ['todo', 'memos']); assert.equal(await active(), 'memos');
    assert.deepEqual(await leftovers(), []);
});

test('手机：切换要等一下时（像离开备忘录先保存）两页留在滑完的位置，这期间不接新的手势；没换成就回到原来的页面', async t => {
    const { page, swipe, settled, active, calls, boxes, leftovers } = await setup(t);
    // 第一次：等 250ms 后换成。
    await page.evaluate(() => { window.switchResult = apply => new Promise(resolve => setTimeout(() => { apply(); resolve(); }, 250)); });
    await swipe({ x: 300, y: 400 }, { x: 150, y: 402 }, { steps: 4, duration: 60 });
    await page.waitForFunction(() => window.calls.length === 1);
    const waiting = await boxes();
    near(waiting.paneTodo.left, 0, '等结果时新页面已经在位'); assert.ok(waiting.paneDiary.left <= -389, '原来的页面在屏幕外');
    assert.equal(await active(), 'diary', '还没真正切换');
    // 等待期间再滑：不接。
    await swipe({ x: 300, y: 400 }, { x: 150, y: 402 }, { steps: 4, duration: 60 });
    await settled();
    assert.equal(await active(), 'todo'); assert.deepEqual(await calls(), ['todo'], '等待期间的那一划不算');
    assert.deepEqual(await leftovers(), []);
    // 第二次：没换成（保存失败）。
    await page.evaluate(() => { window.switchResult = () => new Promise(resolve => setTimeout(resolve, 60)); });
    await swipe({ x: 300, y: 400 }, { x: 150, y: 402 }, { steps: 4, duration: 60 });
    await page.waitForFunction(() => window.calls.length === 2); await settled();
    assert.equal(await active(), 'todo', '没换成：还在原来的页面');
    const back = await boxes();
    near(back.paneTodo.left, 0, '原来的页面回到原位'); assert.equal(back.paneMemos.shown, false, '没换成的那一页收起来');
    assert.deepEqual(await leftovers(), []);
});

test('手机：松手后还在滑到位的时候点了底部导航去别的页面，以点的那一次为准，滑的这一次不算', async t => {
    const { page, swipe, settled, active, calls, boxes, leftovers } = await setup(t);
    await swipe({ x: 300, y: 400 }, { x: 150, y: 402 }, { steps: 4, duration: 60 });
    assert.equal(await page.evaluate(() => window.MobilePaneSwipe.sliding()), true, '正在滑到位');
    await page.evaluate(() => window.MobileChronicle.switchPane('usage'));
    await settled();
    assert.equal(await active(), 'usage'); assert.deepEqual(await calls(), ['usage'], '滑动没有再切一次');
    const done = await boxes();
    near(done.paneUsage.left, 0, '点到的页面在原位'); assert.equal(done.paneTodo.shown || done.paneDiary.shown, false, '滑动那两页都收起来');
    assert.deepEqual(await leftovers(), []);
});

test('手机端不认滚轮、不认鼠标拖动（只认手指）；对外的接口', async t => {
    const { page, active, calls } = await setup(t);
    await page.mouse.move(200, 400);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(60, 0);
    await page.mouse.down(); for (const x of [180, 140, 100, 60]) await page.mouse.move(x, 401); await page.mouse.up();
    await page.waitForTimeout(80);
    assert.equal(await active(), 'diary'); assert.deepEqual(await calls(), []);
    assert.deepEqual(await page.evaluate(() => [typeof MobilePaneSwipe.order, MobilePaneSwipe.neighbour(-1), MobilePaneSwipe.neighbour(1), MobilePaneSwipe.sliding()]), ['function', 'todo', 'calendar', false], '手机端对外的接口');
});

// ---------- 滚轮手势的识别（纯计算） ----------
// 触控板扫一下：手指移动时越来越快，松手后惯性越来越慢。每个数字是一次滚轮事件的横向位移，事件间隔 16ms。
const FLING = [4, 9, 16, 25, 34, 40, 44, 45, 43, 41, 38, 35, 32, 29, 26, 23, 20, 17, 14, 11, 8, 6, 4, 3, 2, 1, 1];
/** 把一串事件喂给识别器：deltas 的每一项是 dx 或 [dx, dy]；返回每一下的结论和结束时的时间。 */
function feed(tracker, deltas, { start = 1000, gap = 16 } = {}) {
    let time = start; const steps = [];
    for (const delta of deltas) { const [dx, dy = 0] = [].concat(delta); steps.push(tracker.push(dx, dy, time)); time += gap; }
    return { steps, end: time, fires: steps.filter(step => step.type === 'fire').map(step => step.direction), begins: steps.filter(step => step.begin).length };
}

test('滚轮识别：一次横向轻扫（连同惯性）只给出一次切换，方向按滚动方向；途中给出累计位移用来跟手', () => {
    const forward = feed(Swipe.wheelTracker(), FLING);
    assert.deepEqual(forward.fires, [1], '向右滚（内容向左走）是往后一页');
    assert.equal(forward.begins, 1, '整串事件是同一次手势');
    const fired = forward.steps.findIndex(step => step.type === 'fire');
    assert.deepEqual(forward.steps.slice(0, fired).map(step => step.type), ['idle', 'track', 'track', 'track'], '看出方向之前不动，之后跟手');
    assert.deepEqual(forward.steps.slice(1, fired).map(step => step.offset), [13, 29, 54], '跟手用的是累计位移');
    assert.ok(forward.steps.slice(fired + 1).every(step => step.type === 'idle'), '切换之后，剩下的惯性不再起作用');
    assert.deepEqual(feed(Swipe.wheelTracker(), FLING.map(value => -value)).fires, [-1], '向左滚是往前一页');
});

test('滚轮识别：竖向滚动、斜着滚都不算；竖向滚动途中的横向晃动也不算', () => {
    assert.deepEqual(feed(Swipe.wheelTracker(), FLING.map(value => [0, value])).fires, []);
    assert.deepEqual(feed(Swipe.wheelTracker(), FLING.map(value => [value, value])).fires, [], '横竖一样多：不够“明显横向”');
    assert.deepEqual(feed(Swipe.wheelTracker(), FLING.map(value => [Math.round(value / 2), value])).fires, []);
    // 先竖向滚起来，之后手指偏成横向：这一串已经判成滚动，不翻页。
    assert.deepEqual(feed(Swipe.wheelTracker(), [[0, 12], [1, 30], [2, 40], [30, 38], [45, 30], [50, 20], [50, 10], [48, 4]]).fires, []);
});

test('滚轮识别：滑得不够远不切换；隔一会儿再来是新的一次，从头算起', () => {
    const tracker = Swipe.wheelTracker();
    const short = feed(tracker, [6, 10, 14, 12, 8]);
    assert.deepEqual(short.fires, []); assert.deepEqual(short.steps.map(step => step.type), ['idle', 'track', 'track', 'track', 'track']);
    assert.equal(tracker.tracking(), true);
    // 间隔不到 140ms：还是同一次，接着累计（50 + 20 + 20 ≥ 80）。
    const more = feed(tracker, [20, 20], { start: short.end + 100 });
    assert.equal(more.begins, 0); assert.deepEqual(more.fires, [1]);
    // 另起一个：停了 200ms 之后再来，之前的 50 不算。
    const again = Swipe.wheelTracker(), first = feed(again, [6, 10, 14, 12, 8]);
    const later = feed(again, [20, 20], { start: first.end + 200 });
    assert.equal(later.begins, 1, '隔了 140ms 以上是新的一次'); assert.deepEqual(later.fires, []);
});

test('滚轮识别：上一次的惯性还没停就又扫一次，算两次；切换之后短时间内的快慢起伏不会再切一次', () => {
    // 第一次扫完，惯性衰减到一半（约 350ms）手指又扫了一次。
    const twice = feed(Swipe.wheelTracker(), [...FLING.slice(0, 22), ...FLING]);
    assert.deepEqual(twice.fires, [1, 1]); assert.equal(twice.begins, 2);
    // 往回扫：先往后一页，紧接着往前一页。
    assert.deepEqual(feed(Swipe.wheelTracker(), [...FLING.slice(0, 22), ...FLING.map(value => -value)]).fires, [1, -1]);
    // 同一次轻扫里手指忽快忽慢（事件被合并、丢帧）：切换后 280ms 内不再切。
    assert.deepEqual(feed(Swipe.wheelTracker(), [4, 9, 16, 25, 34, 40, 3, 20, 45, 60, 44, 30, 20, 12, 6, 3, 1]).fires, [1]);
    // 竖向滚动的惯性里接一次横向轻扫：横向那次照样算。
    const mixed = feed(Swipe.wheelTracker(), [...FLING.slice(0, 22).map(value => [0, value]), ...FLING]);
    assert.deepEqual(mixed.fires, [1]);
});

test('滚轮识别：鼠标的横向滚轮一格一格来，连着拨只算一次，停一下再拨算下一次；ignore() 之后这一次不再理会', () => {
    const tracker = Swipe.wheelTracker();
    const burst = feed(tracker, [100, 100, 100], { gap: 90 });
    assert.deepEqual(burst.fires, [1]); assert.equal(burst.steps[0].type, 'fire', '一格就够远');
    assert.deepEqual(feed(tracker, [-100], { start: burst.end + 300 }).fires, [-1]);
    const ignored = Swipe.wheelTracker();
    assert.equal(ignored.push(6, 0, 1000).begin, true); ignored.ignore(1000);
    assert.deepEqual(feed(ignored, FLING.slice(1), { start: 1016 }).fires, [], '这一次已经放弃');
    assert.deepEqual(feed(ignored, FLING, { start: 3000 }).fires, [1], '下一次照常');
});

// ---------- 电脑端：鼠标按住拖动、触控板两指轻扫 / 鼠标横向滚轮、触摸屏 ----------
const WORKSPACES = ['calendar', 'journal', 'tasks', 'memos', 'usage', 'review'];
async function desktop(t, { reducedMotion = 'no-preference', start = 'journal', hasTouch = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, hasTouch, reducedMotion });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const panels = WORKSPACES.map(name => `<section class="workspace-page" ${name === 'calendar' ? 'id="calendarWorkspace" ' : ''}data-workspace-panel="${name}"${name === start ? '' : ' hidden'}>
        <input class="field"><div class="tabs"><div>页签</div></div><div class="ut-ribbon">时间条</div><div class="grab">自己处理滚轮</div>
        <button class="hit" type="button">按钮</button><p class="words">这是一段可以选中的文字，用来试按住鼠标拖动的时候会不会选中它。</p><a class="link" href="https://example.invalid/">一个链接</a>
        <div class="memo-note-card">备忘录卡片</div><div class="memo-reading"><span class="memo-text">备忘录正文，可以选文字</span></div>
        <div class="list"><div class="tall">${name}</div></div></section>`).join('');
    // 骨架和电脑页面一样：顶栏（导航）、页头行（只有日历显示）、六个工作区；样式用真实的 styles/workspace.css（旁边那一页怎么显示写在那里）。
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>
        html,body{margin:0;height:100%}.app-shell{position:relative;width:1000px;box-sizing:border-box}
        #calendarWorkspace{min-height:420px}.workspace-page{overflow:hidden}
        .list{height:200px;overflow-y:auto;flex:none}.tall{height:2400px}
        .tabs{overflow-x:auto;width:300px;white-space:nowrap;flex:none}.tabs>div{width:1200px;height:30px}
        .ut-ribbon,.grab{height:34px;flex:none}.field{display:block;width:300px;height:30px;flex:none}
        .hit,.link,.memo-note-card{display:block;width:300px;height:30px;flex:none}
        .memo-reading{display:block;width:640px;height:60px;flex:none;font-size:16px;line-height:20px}.words{margin:0;height:40px;flex:none;font-size:16px;line-height:20px}
        .overlay{display:none;position:fixed;inset:0;height:40px}.menu-dropdown{display:none;height:10px}.menu-dropdown.show{display:block}
    </style>
    <body data-workspace="${start}"><div class="app-layout"><div class="app-shell calendar-container">
        <header class="app-topbar"><nav class="primary-navigation">${WORKSPACES.map(name => `<button data-workspace="${name}">${name}</button>`).join('')}</nav><div class="menu-dropdown" id="menu"></div></header>
        <div class="calendar-header workspace-contextbar">页头行</div>
        ${panels}</div></div>
    <div class="overlay" id="mask"></div><dialog id="dialog">对话框</dialog></body>`);
    await page.addStyleTag({ path: path.join(ROOT, 'styles/workspace.css') });
    await page.addStyleTag({ path: path.join(ROOT, 'shared/motion.css') });
    await page.evaluate(start => {
        window.calls = []; window.clicks = 0; window.activeWorkspace = start;
        // switchResult：让“切换”像离开备忘录那样先等一下（Promise），或者干脆没换成。
        window.switchWorkspace = name => {
            window.calls.push(name);
            const apply = () => { window.activeWorkspace = name; document.body.dataset.workspace = name; for (const el of document.querySelectorAll('[data-workspace-panel]')) el.hidden = el.dataset.workspacePanel !== name; };
            if (window.switchResult) return window.switchResult(apply);
            apply();
        };
        // “自己处理滚轮”的区域：像时间条缩放那样把滚轮用掉。
        for (const grab of document.querySelectorAll('.grab')) grab.addEventListener('wheel', event => event.preventDefault(), { passive: false });
        document.addEventListener('click', () => { window.clicks++; });
    }, start);
    await page.addScriptTag({ path: path.join(ROOT, 'shared/pane-swipe.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'scripts/pane-swipe.js') });
    // 跟手时各页的横向位移由观察器记下来：滑回靠真实时间的定时器，“发完马上读位置”在慢机器上会读晚。
    await page.evaluate(() => {
        window.shifts = [];
        const label = node => node.dataset.workspacePanel || 'bar', seen = new Map();
        // 一次跟手会连着改几项样式，观察器读到的都是最后的值：同一个元素位移没变就不重复记。
        new MutationObserver(records => { for (const record of records) { const match = /translate3d\((-?[\d.]+)px/.exec(record.target.style.transform || ''); if (!match) { seen.delete(record.target); continue; } const entry = label(record.target) + ' ' + Number(match[1]); if (seen.get(record.target) !== entry) { seen.set(record.target, entry); window.shifts.push(entry); } } })
            .observe(document.querySelector('.app-shell'), { attributes: true, attributeFilter: ['style'], subtree: true });
    });
    const shifts = () => page.evaluate(() => window.shifts.splice(0));
    // 刚打开时工作区自己有一下进场的淡入（带一点位移）：等它播完再开始，量出来的才是摆好的位置。
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    const cdp = await context.newCDPSession(page);
    // 滚轮事件带明确的时间戳（秒）：一串事件之间隔 16ms，两串之间默认隔开 1 秒，不受测试机器快慢影响。
    // 页面上的监听是被动的，浏览器不等脚本处理完就回应；所以每串发完再等页面把这些事件处理掉，之后的断言才看得到结果。
    let clock = Date.now() / 1000;
    const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 30))));
    async function sweep(point, deltas, { gap = 16, pause = 1000, modifiers = 0 } = {}) {
        clock += pause / 1000;
        for (const delta of deltas) {
            const [dx, dy = 0] = [].concat(delta);
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX: dx, deltaY: dy, timestamp: clock, modifiers });
            clock += gap / 1000;
        }
        await flush();
    }
    /** 按住鼠标从 from 拖到 to；hold 为 true 时不松开。 */
    async function drag(from, to, { steps = 6, pause = 12, hold = false, button = 'left' } = {}) {
        await page.mouse.move(from.x, from.y); await page.mouse.down({ button });
        for (let i = 1; i <= steps; i++) { await page.mouse.move(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); await page.waitForTimeout(pause); }
        if (!hold) await page.mouse.up({ button });
        // 连续的鼠标移动是跟着画面刷新一批批送到页面的：按住不放时，等页面把最后几下处理完再量位置。
        else await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 40))));
    }
    /** 等这一次滑动（连同松手后的滑到位 / 滑回）结束。 */
    const settled = () => page.waitForFunction(() => !window.ChronicleDesktopPaneSwipe.sliding(), null, { timeout: 5000 });
    const active = () => page.evaluate(() => window.activeWorkspace);
    const calls = () => page.evaluate(() => window.calls.slice());
    const width = () => page.evaluate(() => document.querySelector('.app-shell').clientWidth);
    const boxes = () => page.evaluate(() => Object.fromEntries([['bar', document.querySelector('.workspace-contextbar')], ...[...document.querySelectorAll('[data-workspace-panel]')].map(node => [node.dataset.workspacePanel, node])].map(([name, node]) => { const r = node.getBoundingClientRect(); return [name, { shown: node.getClientRects().length > 0, left: r.left, top: r.top, width: r.width, height: r.height, peer: node.classList.contains('pane-swipe-peer') }]; })));
    const leftovers = () => page.evaluate(() => [
        ...[...document.querySelectorAll('[data-workspace-panel], .workspace-contextbar, .app-shell')].filter(node => node.getAttribute('style')).map(node => (node.dataset.workspacePanel || node.className) + ' style=' + node.getAttribute('style')),
        ...[...document.querySelectorAll('.pane-swipe-peer, .pane-swipe-host')].map(node => (node.dataset.workspacePanel || node.className) + ' 还带着临时的类'),
        ...['pane-sliding', 'pane-dragging'].filter(name => document.documentElement.classList.contains(name)).map(name => 'html 还带着 ' + name),
        ...(document.body.classList.contains('pane-swiping') ? ['body 还带着 pane-swiping'] : []),
    ]);
    const center = selector => page.evaluate(sel => { const r = document.querySelector('[data-workspace-panel]:not([hidden]) ' + sel).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, selector);
    t.after(() => assert.deepEqual(errors, [], '页面不应报错'));
    return { page, cdp, sweep, drag, settled, active, calls, width, boxes, leftovers, shifts, center, LIST: await center('.list') };
}

test('电脑：按住鼠标向左拖到下一个工作区，向右拖回上一个；途中两页一起跟着鼠标走，松开后滑到位；拖完补的那一下 click 不算点击', async t => {
    const { page, drag, settled, active, calls, width, boxes, leftovers, center } = await desktop(t);
    const W = await width(), middle = await center('.hit'), from = { x: middle.x + 120, y: middle.y }, before = await boxes();
    await drag(from, { x: from.x - 200, y: from.y + 3 }, { hold: true });
    const mid = await boxes();
    near(mid.journal.left, before.journal.left - 200, '当前工作区跟着鼠标向左移动 200px');
    assert.equal(mid.tasks.shown && mid.tasks.peer, true, '下一个工作区在途中就显示出来');
    near(mid.tasks.left, before.journal.left - 200 + W, '下一个工作区紧跟在右边'); near(mid.tasks.top, before.journal.top, '和当前工作区上边对齐'); near(mid.tasks.width, before.journal.width, '一样宽');
    assert.deepEqual(await page.evaluate(() => ['pane-sliding', 'pane-dragging'].map(name => document.documentElement.classList.contains(name))), [true, true], '拖动期间带标记（不选文字、指针是抓住的样子）');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.words')).userSelect), 'none', '拖动期间不能选文字');
    await page.mouse.up(); await settled();
    assert.equal(await active(), 'tasks', '向左拖应到下一个工作区');
    assert.equal(await page.evaluate(() => window.clicks), 0, '按在按钮上拖完松开，不算点了按钮');
    assert.equal(await page.evaluate(() => document.activeElement === document.body || !document.activeElement.closest('[data-workspace-panel][hidden]')), true, '键盘焦点不留在已经滑走的工作区里');
    assert.deepEqual(await leftovers(), [], '结束后不留临时样式');
    // 之后正常的点击照常。
    await page.waitForTimeout(400); await page.mouse.click(from.x, from.y);
    assert.equal(await page.evaluate(() => window.clicks), 1, '之后的点击照常');
    await drag(from, { x: from.x + 220, y: from.y - 2 }); await settled();
    assert.equal(await active(), 'journal', '向右拖应回上一个工作区');
    assert.deepEqual(await calls(), ['tasks', 'journal']); assert.deepEqual(await leftovers(), []);
});

test('电脑：鼠标快速一甩距离短也算；慢慢拖一小段不算，滑回原位；系统减弱动态效果时不跟手但仍可切换', async t => {
    const { drag, settled, active, boxes, leftovers, center } = await desktop(t);
    const from = await center('.list');
    await drag(from, { x: from.x - 60, y: from.y + 1 }, { steps: 3, pause: 5 }); await settled();
    assert.equal(await active(), 'tasks', '快速一甩应切换');
    await drag(from, { x: from.x - 50, y: from.y + 1 }, { steps: 8, pause: 110 }); await settled();
    assert.equal(await active(), 'tasks', '慢慢拖 50px 不应切换'); assert.equal((await boxes()).memos.shown, false, '旁边那一页收起来');
    assert.deepEqual(await leftovers(), []);
    const still = await desktop(t, { reducedMotion: 'reduce' });
    await still.drag(from, { x: from.x - 300, y: from.y + 2 }, { hold: true });
    const mid = await still.boxes();
    assert.equal(mid.tasks.shown, false, '减弱动态效果时旁边那一页不提前显示'); assert.deepEqual(await still.shifts(), [], '也不跟手');
    await still.page.mouse.up(); await still.settled();
    assert.equal(await still.active(), 'tasks', '减弱动态效果时仍然可以切换');
});

test('电脑：按住鼠标竖着拖是在选文字，不翻页；横着拖时刚拖出来的选区会清掉', async t => {
    const { page, drag, settled, active, calls, center, leftovers } = await desktop(t);
    const words = await page.evaluate(() => { const r = document.querySelector('[data-workspace-panel]:not([hidden]) .words').getBoundingClientRect(); return { left: r.left, top: r.top }; });
    // 从文字第一行拖到第二行（竖向为主）：选中了文字，页面不动。
    await drag({ x: words.left + 40, y: words.top + 8 }, { x: words.left + 60, y: words.top + 32 });
    await settled();
    assert.ok((await page.evaluate(() => String(getSelection()))).length > 0, '竖着拖照常选中文字');
    assert.deepEqual(await calls(), []); assert.equal(await active(), 'journal');
    await page.evaluate(() => getSelection().removeAllRanges());
    // 在文字上横着拖：翻页，而且没有选中文字。
    await drag({ x: words.left + 260, y: words.top + 8 }, { x: words.left + 20, y: words.top + 10 }, { hold: true });
    assert.equal(await page.evaluate(() => String(getSelection())), '', '横着拖时不留下选区');
    await page.mouse.up(); await settled();
    assert.equal(await active(), 'tasks'); assert.deepEqual(await leftovers(), []);
});

test('电脑：鼠标按在顶栏、输入框、能横向滚动的区域、时间条上拖动不翻页；右键、带修饰键的拖动不翻页；按在链接上照样能拖', async t => {
    const { page, drag, settled, active, calls, center } = await desktop(t);
    const nav = await page.evaluate(() => { const r = document.querySelector('.primary-navigation button:nth-child(3)').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await drag(nav, { x: nav.x - 240, y: nav.y + 2 }); await settled();
    assert.equal(await active(), 'journal', '顶栏上拖动不应翻页');
    for (const selector of ['.field', '.tabs', '.ut-ribbon']) {
        const from = await center(selector); await drag({ x: from.x + 100, y: from.y }, { x: from.x - 140, y: from.y + 2 }); await settled();
        assert.equal(await active(), 'journal', selector + ' 上拖动不应翻页');
    }
    const list = await center('.list');
    await drag(list, { x: list.x - 240, y: list.y + 2 }, { button: 'right' }); await settled();
    assert.equal(await active(), 'journal', '右键拖动不应翻页');
    for (const key of ['Shift', 'Alt', 'Control', 'Meta']) { await page.keyboard.down(key); await drag(list, { x: list.x - 240, y: list.y + 2 }); await page.keyboard.up(key); await settled(); assert.equal(await active(), 'journal', '按着 ' + key + ' 拖动不应翻页'); }
    assert.deepEqual(await calls(), []);
    // 链接、图片这类浏览器会“拖起来”的东西：按在上面横着拖照样翻页。
    const link = await center('.link');
    await drag({ x: link.x - 100, y: link.y }, { x: link.x - 340, y: link.y + 2 }); await settled();
    assert.deepEqual(await calls(), ['tasks'], '按在链接上拖动应翻页');
});

test('电脑：备忘录右边的阅读区——按在文字上横着拖是选文字，按在文字旁边、下面的空白处照样拖动换页；备忘录卡片上横着拖也换页（竖着拖是调整顺序，见 tools/memo-order.test.js）', async t => {
    const { page, drag, settled, active, calls, center } = await desktop(t);
    const text = () => page.evaluate(() => { const r = document.querySelector('[data-workspace-panel]:not([hidden]) .memo-text').getBoundingClientRect(), box = document.querySelector('[data-workspace-panel]:not([hidden]) .memo-reading').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, boxRight: box.right, boxBottom: box.bottom }; });
    let t0 = await text();
    // 按在字上（第二个字的中间），往右拖：选中了一段文字，不翻页。
    await drag({ x: t0.left + 24, y: (t0.top + t0.bottom) / 2 }, { x: t0.right - 4, y: (t0.top + t0.bottom) / 2 + 1 }); await settled();
    assert.equal(await active(), 'journal', '按在文字上拖动不应翻页');
    assert.ok((await page.evaluate(() => String(getSelection()))).length >= 3, '按在文字上横着拖是选文字');
    await page.evaluate(() => getSelection().removeAllRanges());
    // 文字右边的空白（同一行）：照样换页。
    await drag({ x: t0.right + 200, y: (t0.top + t0.bottom) / 2 }, { x: t0.right - 60, y: (t0.top + t0.bottom) / 2 + 2 }); await settled();
    assert.equal(await active(), 'tasks', '文字右边的空白处拖动应翻页');
    assert.equal(await page.evaluate(() => String(getSelection())), '', '换页时没有顺手选中文字');
    // 文字下面的空白：照样换页（往回）。
    t0 = await text();
    await drag({ x: t0.left + 40, y: t0.boxBottom - 8 }, { x: t0.left + 300, y: t0.boxBottom - 6 }); await settled();
    assert.equal(await active(), 'journal', '文字下面的空白处拖动应翻页');
    // 备忘录卡片：横着拖换页。
    const card = await center('.memo-note-card');
    await drag({ x: card.x + 100, y: card.y }, { x: card.x - 160, y: card.y + 2 }); await settled();
    assert.deepEqual(await calls(), ['tasks', 'journal', 'tasks'], '卡片上横着拖应翻页');
});

test('电脑：两指向左扫（向右滚）到下一个工作区，向右扫回上一个；途中两页跟着手指走，一次轻扫连同惯性只翻一页', async t => {
    const { page, sweep, settled, active, calls, width, leftovers, shifts, LIST } = await desktop(t);
    const W = await width();
    // 先发到够远为止（手指还在加速），再把剩下的惯性发完。
    await sweep(LIST, FLING.slice(0, 6));
    const moved = await shifts();
    // 累计 13、29、54px 的三下各跟手一次（一比一），第五下累计 88px 够远：从那里滑到位。
    assert.deepEqual(moved.slice(0, 6), ['journal -13', 'tasks ' + (W - 13), 'journal -29', 'tasks ' + (W - 29), 'journal -54', 'tasks ' + (W - 54)], '跟手：当前工作区和下一个一起移动');
    await sweep(LIST, FLING.slice(6), { pause: 0 });
    await settled();
    assert.equal(await active(), 'tasks', '向右滚应到下一个工作区');
    assert.deepEqual(await calls(), ['tasks'], '惯性不会再翻一页');
    assert.deepEqual(await leftovers(), [], '新页面上没有临时样式');
    await sweep(LIST, FLING.map(value => -value)); await settled();
    assert.equal(await active(), 'journal', '向左滚应回上一个工作区');
    // 上一次的惯性还没停又扫一次：再翻一页（上一次还在滑到位的话立刻到位）。
    await sweep(LIST, [...FLING.slice(0, 22), ...FLING]); await settled();
    assert.deepEqual(await calls(), ['tasks', 'journal', 'tasks', 'memos']);
    assert.deepEqual(await leftovers(), []);
    assert.equal(await page.evaluate(() => document.body.classList.contains('pane-swiping')), false);
});

test('电脑：没扫够就停住，两页跟着移动然后滑回；系统减弱动态效果时不跟手，但仍可切换', async t => {
    const moving = await desktop(t);
    const W = await moving.width();
    await moving.sweep(moving.LIST, [6, 10, 14, 12, 8]);
    await moving.settled();
    const moved = await moving.shifts();
    // 累计 16、30、42、50px 的四下各跟手一次，之后滑回 0。
    assert.deepEqual(moved.slice(0, 8), ['journal -16', 'tasks ' + (W - 16), 'journal -30', 'tasks ' + (W - 30), 'journal -42', 'tasks ' + (W - 42), 'journal -50', 'tasks ' + (W - 50)], '向右滚时两页一起向左移动：' + JSON.stringify(moved));
    assert.deepEqual(await moving.calls(), [], '没扫够不切换');
    assert.deepEqual(await moving.leftovers(), [], '滑回之后不留临时样式');
    const still = await desktop(t, { reducedMotion: 'reduce' });
    await still.sweep(still.LIST, [6, 10, 14, 12, 8]);
    await still.sweep(still.LIST, FLING); await still.settled();
    assert.deepEqual(await still.shifts(), [], '减弱动态效果时不应跟手移动');
    assert.equal(await still.active(), 'tasks', '减弱动态效果时仍然可以切换');
});

test('电脑：最后一个工作区再往后不切换，页面只轻轻动一下就弹回；第一个（日历）往前没有“翻月”时同样', async t => {
    const first = await desktop(t, { start: 'calendar' });
    await first.sweep(first.LIST, FLING.map(value => -value)); await first.settled();
    assert.equal(await first.active(), 'calendar');
    const last = await desktop(t, { start: 'review' });
    await last.sweep(last.LIST, FLING); await last.settled();
    assert.equal(await last.active(), 'review');
    const damped = await last.shifts();
    assert.ok(damped.length >= 3 && damped.every(item => /^review -?[\d.]+$/.test(item) && Math.abs(Number(item.split(' ')[1])) <= 56), '没有下一页时只有一点阻尼，也没有别的页面跟着动：' + JSON.stringify(damped));
    assert.deepEqual([await first.calls(), await last.calls()], [[], []]);
    assert.deepEqual([await first.leftovers(), await last.leftovers()], [[], []]);
});

test('电脑：竖向滚动、斜着滚、捏合缩放都不翻页，列表照常滚动（监听是被动的，不拦截滚轮）', async t => {
    const { page, sweep, settled, active, calls, shifts, LIST } = await desktop(t);
    await sweep(LIST, FLING.map(value => [0, value]));
    await page.waitForFunction(() => document.querySelector('[data-workspace-panel]:not([hidden]) .list').scrollTop > 100);
    assert.deepEqual(await shifts(), [], '竖向滚动时页面不应横向移动');
    await sweep(LIST, FLING.map(value => [value, value]));
    await sweep(LIST, FLING.map(value => [Math.round(value / 3), value]));
    // 触控板双指捏合在页面里是带 ctrlKey 的滚轮事件。
    await page.evaluate(() => { const target = document.querySelector('[data-workspace-panel]:not([hidden]) .tall'); for (let i = 0; i < 8; i++) target.dispatchEvent(new WheelEvent('wheel', { deltaX: 60, ctrlKey: true, bubbles: true, cancelable: true })); });
    await settled();
    assert.equal(await active(), 'journal'); assert.deepEqual(await calls(), []);
});

test('电脑：输入框、能横向滚动的区域、时间条上，以及被别处用掉的滚轮不翻页；弹层、菜单、对话框开着时不翻页，退场中的弹层不算', async t => {
    const { page, sweep, settled, active, calls, center, LIST } = await desktop(t);
    for (const selector of ['.field', '.tabs', '.ut-ribbon', '.grab']) { await sweep(await center(selector), FLING); await settled(); assert.equal(await active(), 'journal', selector + ' 上不应翻页'); }
    // 工作区之外（弹层自己身上）滚动不算。
    await page.evaluate(() => { document.getElementById('mask').style.display = 'block'; });
    await sweep({ x: 500, y: 20 }, FLING); await sweep(LIST, FLING); await settled();
    assert.equal(await active(), 'journal', '弹层开着不应翻页');
    await page.evaluate(() => { document.getElementById('mask').classList.add('is-leaving'); });
    await sweep(LIST, FLING); await settled();
    assert.equal(await active(), 'tasks', '弹层已经关掉、只是还在播退场动画：可以翻页');
    await page.evaluate(() => { const mask = document.getElementById('mask'); mask.style.display = 'none'; mask.classList.remove('is-leaving'); document.getElementById('menu').classList.add('show'); });
    await sweep(LIST, FLING); await settled();
    assert.equal(await active(), 'tasks', '菜单开着不应翻页');
    await page.evaluate(() => { document.getElementById('menu').classList.remove('show'); document.getElementById('dialog').show(); });
    await sweep(LIST, FLING); await settled();
    assert.equal(await active(), 'tasks', '对话框开着不应翻页');
    await page.evaluate(() => document.getElementById('dialog').close());
    await sweep(LIST, FLING); await settled();
    assert.deepEqual(await calls(), ['tasks', 'memos'], '限制解除后可以翻页');
});

test('电脑：鼠标的横向滚轮拨一下翻一页，连着拨只算一次', async t => {
    const { sweep, settled, calls, LIST } = await desktop(t);
    await sweep(LIST, [100, 100, 100], { gap: 90 }); await settled();
    await sweep(LIST, [-100]); await settled();
    assert.deepEqual(await calls(), ['tasks', 'journal']);
});

test('电脑：没有横向滚轮的鼠标，按住 Shift 滚动滚轮同样翻页（一格一页，连着滚只算一次）；不按 Shift 的竖向滚动不翻页', async t => {
    const { page, sweep, settled, calls, LIST } = await desktop(t);
    // 记下页面实际收到的事件：竖向位移加 Shift（没有横向位移）也要认。
    await page.evaluate(() => { window.seen = []; document.addEventListener('wheel', event => window.seen.push([event.deltaX, event.deltaY, event.shiftKey]), { passive: true }); });
    const SHIFT = 8;
    await sweep(LIST, [[0, 100]], { modifiers: SHIFT }); await settled();
    assert.deepEqual(await calls(), ['tasks'], 'Shift + 向下滚一格：下一个工作区');
    assert.deepEqual(await page.evaluate(() => window.seen.map(([x, y, shift]) => [Math.abs(x) + Math.abs(y), shift])), [[100, true]]);
    await sweep(LIST, [[0, 100], [0, 100], [0, 100]], { gap: 90, modifiers: SHIFT }); await settled();
    assert.deepEqual(await calls(), ['tasks', 'memos'], '连着滚几格只翻一页');
    await sweep(LIST, [[0, -100]], { modifiers: SHIFT }); await settled();
    assert.deepEqual(await calls(), ['tasks', 'memos', 'tasks'], 'Shift + 向上滚：回上一个工作区');
    await sweep(LIST, [[0, 100]]);
    await sweep(LIST, [[0, -100], [0, -100]], { gap: 90 }); await settled();
    assert.deepEqual(await calls(), ['tasks', 'memos', 'tasks'], '不按 Shift 只是竖向滚动');
});

test('带触摸屏的电脑：手指横滑同样可以切换（没有“屏幕边缘留给系统”的限制）', async t => {
    const { cdp, settled, active, calls } = await desktop(t, { hasTouch: true });
    let clock = Date.now() / 1000;
    async function finger(from, to) {
        clock += 1;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', timestamp: clock, touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
        for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: clock + 0.02 * i, touchPoints: [{ x: from.x + (to.x - from.x) * i / 6, y: from.y + (to.y - from.y) * i / 6, id: 1 }] });
        clock += 0.13;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: clock, touchPoints: [] });
        await settled();
    }
    await finger({ x: 600, y: 500 }, { x: 300, y: 506 });
    assert.equal(await active(), 'tasks', '向左滑应到下一个工作区');
    await finger({ x: 8, y: 500 }, { x: 320, y: 498 });
    assert.equal(await active(), 'journal', '从窗口左边缘起手向右滑，回上一个工作区');
    await finger({ x: 500, y: 560 }, { x: 505, y: 300 });
    assert.deepEqual(await calls(), ['tasks', 'journal'], '竖着滑不翻页');
});

test('电脑：日历是“页头行 + 月历”一起滑；别的工作区滑进来时从页头行的位置排起，滑回日历时页头行先显示出来——位置和切换之后一样', async t => {
    const { page, drag, settled, active, width, boxes, leftovers, center } = await desktop(t, { start: 'calendar' });
    const W = await width(), start = await boxes(), from = await center('.list');
    assert.equal(start.bar.shown, true, '日历上面有页头行'); assert.ok(start.calendar.top > start.bar.top + start.bar.height - 1, '月历在页头行下面');
    await drag(from, { x: from.x - 240, y: from.y + 2 }, { hold: true });
    let mid = await boxes();
    near(mid.bar.left, start.bar.left - 240, '页头行跟着月历一起滑走'); near(mid.calendar.left, start.calendar.left - 240, '月历跟着鼠标');
    near(mid.journal.left, start.calendar.left - 240 + W, '日记从右边跟进来'); near(mid.journal.top, start.bar.top, '日记从页头行的位置排起');
    await page.mouse.up(); await settled();
    assert.equal(await active(), 'journal');
    let done = await boxes();
    assert.equal(done.bar.shown, false, '别的工作区没有页头行');
    near(done.journal.top, mid.journal.top, '切换之后日记就在滑进来的位置，不跳'); near(done.journal.left, start.calendar.left, '左边对齐'); near(done.journal.width, mid.journal.width, '一样宽');
    assert.deepEqual(await leftovers(), []);
    // 滑回日历。
    const back = await center('.list');
    await drag(back, { x: back.x + 260, y: back.y - 2 }, { hold: true });
    mid = await boxes();
    assert.equal(mid.bar.shown && mid.bar.peer && mid.calendar.shown && mid.calendar.peer, true, '页头行和月历都先显示出来');
    near(mid.bar.left, start.bar.left + 260 - W, '页头行在左边跟进来'); near(mid.calendar.left, start.calendar.left + 260 - W, '月历在左边跟进来');
    near(mid.bar.top, start.bar.top, '页头行在它切换之后的位置'); near(mid.calendar.top, start.calendar.top, '月历在页头行下面'); near(mid.bar.width, start.bar.width, '页头行一样宽');
    await page.mouse.up(); await settled();
    assert.equal(await active(), 'calendar');
    done = await boxes();
    for (const name of ['bar', 'calendar']) for (const side of ['left', 'top', 'width', 'height']) near(done[name][side], start[name][side], name + ' 回到原来的 ' + side);
    assert.deepEqual(await leftovers(), []);
});

test('电脑：切换要等一下时（离开备忘录先保存）两页留在滑完的位置，没换成就回到原来的工作区；新工作区滑到位后不再播切换时的淡入动画', async t => {
    const { page, drag, settled, active, calls, boxes, leftovers, center } = await desktop(t);
    const from = await center('.list');
    // 滑到位之后，新工作区身上没有在播的“页面进场”动画（它已经跟着手滑进来了）。
    await drag(from, { x: from.x - 260, y: from.y + 2 }); await settled();
    assert.equal(await active(), 'tasks');
    assert.deepEqual(await page.evaluate(() => document.querySelector('[data-workspace-panel="tasks"]').getAnimations().map(animation => animation.animationName + ':' + animation.playState).filter(text => /chroniclePage/.test(text) && !/idle|finished/.test(text))), [], '拖过来的工作区不再播淡入');
    // 点导航切换的（不经过拖动）照常有淡入：确认上面那条不是因为样式没加载。
    await page.evaluate(() => { document.body.dataset.motionDirection = 'forward'; window.switchWorkspace('memos'); });
    assert.ok((await page.evaluate(() => document.querySelector('[data-workspace-panel="memos"]').getAnimations().map(animation => animation.animationName))).some(name => /^chroniclePage/.test(name)), '点导航切换时照常淡入');
    await page.waitForTimeout(400);
    // 没换成（保存失败）。
    await page.evaluate(() => { window.switchResult = () => new Promise(resolve => setTimeout(resolve, 80)); });
    await drag(from, { x: from.x - 260, y: from.y + 2 });
    await page.waitForFunction(() => window.calls.at(-1) === 'usage'); await settled();
    assert.equal(await active(), 'memos', '没换成：还在原来的工作区');
    const back = await boxes();
    assert.equal(back.usage.shown, false, '没换成的那一页收起来'); assert.equal(back.memos.shown, true);
    assert.deepEqual(await leftovers(), []);
    assert.deepEqual(await calls(), ['tasks', 'memos', 'usage']);
});
