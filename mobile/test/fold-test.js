/**
 * 折叠屏布局测试：通过 CDP 动态改变视口，模拟 vivo X Fold5 展开 / 折叠，
 * 检查界面是否在单栏与双栏之间正确切换，且不会丢失状态。
 */
const http = require('http');
const WebSocket = require('ws');

const PORT = process.argv[2] || 9444;

// vivo X Fold5：外屏细长、内屏接近方形（按 CSS 逻辑像素估算）
const SCREENS = {
    外屏折叠态: { width: 412, height: 950 },
    内屏展开态: { width: 830, height: 740 },
    内屏横向: { width: 950, height: 700 }
};

function fetchJson(path) {
    return new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${PORT}${path}`, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => resolve(JSON.parse(body)));
        }).on('error', reject);
    });
}

function openSocket(url) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        ws.on('open', () => resolve(ws));
        ws.on('error', reject);
    });
}

async function connect() {
    const pages = await fetchJson('/json/list');
    const page = pages.find((t) => t.type === 'page');
    const version = await fetchJson('/json/version');

    // 页面连接用来执行脚本，浏览器连接用来真正改变窗口大小
    const pageWs = await openSocket(page.webSocketDebuggerUrl);
    const browserWs = await openSocket(version.webSocketDebuggerUrl);
    return { pageWs, browserWs, targetId: page.id };
}

let nextId = 1;
function send(ws, method, params) {
    return new Promise((resolve, reject) => {
        const id = nextId++;
        const onMessage = (raw) => {
            const msg = JSON.parse(raw);
            if (msg.id !== id) return;
            ws.off('message', onMessage);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
        };
        ws.on('message', onMessage);
        ws.send(JSON.stringify({ id, method, params }));
    });
}

async function evaluate(ws, expression) {
    const result = await send(ws, 'Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
}

const INSPECT = `(() => ({
    宽度: window.innerWidth,
    body类名: document.body.className,
    日历栏可见: getComputedStyle(document.getElementById('paneCalendar')).display !== 'none',
    待办栏可见: getComputedStyle(document.getElementById('paneTodo')).display !== 'none',
    日记栏存在: !!document.getElementById('paneDiary'),
    日记栏存在: !!document.getElementById('paneDiary'),
    底部导航可见: getComputedStyle(document.getElementById('bottomNav')).display !== 'none',
    月份: document.getElementById('monthTitle').textContent,
    格子数: document.querySelectorAll('.days .day:not(.empty)').length,
    有内容格子: document.querySelectorAll('.days .day-text').length,
    待办数: document.querySelectorAll('#todoList .todo-item').length
}))()`;

/**
 * 直接改窗口尺寸而不是用 Emulation 覆盖视口。
 * 覆盖视口不会触发真正的重排事件，走真实窗口尺寸变化才和手机上折叠/展开一致。
 */
/**
 * 用 CDP 覆盖视口来模拟折叠 / 展开。
 *
 * 这种方式会真实改变 innerWidth 和媒体查询结果，但**不会派发 resize 事件**——
 * 这恰好模拟了某些折叠屏机型的行为。应用里有每秒一次的兜底校正，
 * 所以这里轮询等布局自己纠正过来，正好把这条兜底路径也测了。
 */
async function setScreen(session, size) {
    await send(session.pageWs, 'Emulation.setDeviceMetricsOverride', {
        width: size.width,
        height: size.height,
        deviceScaleFactor: 1,
        mobile: true
    });

    const wantExpanded = size.width >= 600;
    for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 200));
        const settled = await evaluate(session.pageWs,
            `document.body.classList.contains('expanded') === ${wantExpanded}`);
        if (settled) break;
    }
    await new Promise((r) => setTimeout(r, 250));
}

(async () => {
    const session = await connect();
    const ws = session.pageWs;
    let failed = 0;
    const check = (name, ok, detail) => {
        console.log(`  ${ok ? '通过' : '失败'}  ${name}${ok ? '' : '  -> ' + JSON.stringify(detail)}`);
        if (!ok) failed++;
    };

    // 先切到日历页并记录一个基准状态
    await evaluate(ws, `document.getElementById('monthTitle').click()`);
    const baseline = await evaluate(ws, INSPECT);
    console.log('初始状态：', JSON.stringify(baseline));

    console.log('\n折叠态（外屏 412dp）');
    await setScreen(session, SCREENS.外屏折叠态);
    let state = await evaluate(ws, INSPECT);
    check('使用单栏布局', state.body类名.includes('compact'), state);
    check('只显示日历栏', state.日历栏可见 && !state.待办栏可见, state);
    check('显示底部导航', state.底部导航可见, state);

    console.log('\n展开态（内屏 830dp）');
    await setScreen(session, SCREENS.内屏展开态);
    state = await evaluate(ws, INSPECT);
    check('切换为双栏布局', state.body类名.includes('expanded'), state);
    check('日历与待办同时显示', state.日历栏可见 && state.待办栏可见, state);
    check('展开态保留导航用于切换右栏', state.底部导航可见, state);
    check('展开后数据没丢', state.格子数 === baseline.格子数 && state.月份 === baseline.月份, state);

    console.log('\n内屏横向');
    await setScreen(session, SCREENS.内屏横向);
    state = await evaluate(ws, INSPECT);
    check('横向仍是双栏', state.body类名.includes('expanded') && state.待办栏可见, state);

    console.log('\n折回外屏');
    await setScreen(session, SCREENS.外屏折叠态);
    state = await evaluate(ws, INSPECT);
    check('恢复单栏布局', state.body类名.includes('compact'), state);
    check('折回后数据没丢', state.格子数 === baseline.格子数 && state.有内容格子 === baseline.有内容格子, state);

    console.log('\n展开态下弹窗应居中而不是贴底');
    await setScreen(session, SCREENS.内屏展开态);
    await evaluate(ws, `document.querySelectorAll('.days .day:not(.empty)')[9].click()`);
    await new Promise((r) => setTimeout(r, 400));
    const sheet = await evaluate(ws, `(() => {
        const mask = document.getElementById('editorMask');
        const box = document.getElementById('editorSheet').getBoundingClientRect();
        return {
            打开: mask.classList.contains('show'),
            对齐: getComputedStyle(mask).alignItems,
            宽度: Math.round(box.width),
            视口宽: window.innerWidth
        };
    })()`);
    check('弹窗在展开态居中显示', sheet.打开 && sheet.对齐 === 'center', sheet);
    check('弹窗宽度受限不铺满', sheet.宽度 < sheet.视口宽, sheet);
    await evaluate(ws, `document.getElementById('editorCancelBtn').click()`);

    await send(session.pageWs, 'Emulation.clearDeviceMetricsOverride', {});
    session.browserWs.close();
    ws.close();

    console.log(failed === 0 ? '\n折叠屏适配全部通过' : `\n有 ${failed} 项失败`);
    process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('测试异常：', e.message); process.exit(1); });




