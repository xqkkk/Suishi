'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  normalizeDragRegions, isHeaderReachable, recoverWindowBounds, fitWindowHeight, createWindowLayoutController
} = require('../shared/window-geometry');

const desktop = { x: 0, y: 34, width: 1710, height: 983 };

test('与屏幕等宽的日历可以向左右拖动，不会被吸回 x=0', () => {
  for (const x of [-250, 200, 500]) {
    const bounds = { x, y: 100, width: 1710, height: 983 };
    assert.equal(isHeaderReachable(bounds, [desktop]), true);
    assert.deepEqual(recoverWindowBounds(bounds, [desktop]), bounds);
  }
});

test('底部超出屏幕仍保留用户位置和大小', () => {
  const bounds = { x: 220, y: 250, width: 1200, height: 900 };
  assert.deepEqual(recoverWindowBounds(bounds, [desktop]), bounds);
});

test('屏幕只剩右侧导航菜单时不能误判为仍可拖动', () => {
  for (const width of [1710, 760]) {
    const bounds = { x: -width + 220, y: 120, width, height: 900 };
    assert.equal(isHeaderReachable(bounds, [desktop]), false);
    const recovered = recoverWindowBounds(bounds, [desktop]);
    assert.equal(isHeaderReachable(recovered, [desktop]), true);
    assert.notEqual(recovered.x, bounds.x);
  }
});

test('窄窗口中间拖动区仍可见时保留用户位置', () => {
  const bounds = { x: -290, y: 120, width: 760, height: 900 };
  assert.equal(isHeaderReachable(bounds, [desktop]), true);
  assert.deepEqual(recoverWindowBounds(bounds, [desktop]), bounds);
});

test('自动适配内容只调整高度，绝不为了底部对齐而移动 x/y', () => {
  const bounds = { x: 200, y: 300, width: 1400, height: 450 };
  assert.deepEqual(fitWindowHeight(bounds, 950, desktop.height), { ...bounds, height: 950 });
  assert.deepEqual(fitWindowHeight(bounds, 2000, desktop.height), { ...bounds, height: 983 });
  assert.deepEqual(fitWindowHeight(bounds, 180, desktop.height), { ...bounds, height: 360 });
});

test('极小屏幕仍遵守屏幕高度，无效适配请求不改窗口', () => {
  const bounds = { x: 200, y: 300, width: 1400, height: 450 };
  assert.equal(fitWindowHeight(bounds, 100, 300).height, 300);
  assert.deepEqual(fitWindowHeight(bounds, NaN, 983), bounds);
  assert.deepEqual(fitWindowHeight(bounds, 500, 0), bounds);
});

test('第二块屏仍连接时，不因主屏不重叠而拉回', () => {
  const second = { x: 1710, y: 0, width: 1920, height: 1080 };
  const bounds = { x: 1800, y: 100, width: 1200, height: 900 };
  assert.deepEqual(recoverWindowBounds(bounds, [desktop, second], desktop), bounds);
});

test('外接屏拔掉或顶部完全不可达时恢复到可见屏幕', () => {
  for (const bounds of [
    { x: 2000, y: 100, width: 1200, height: 900 },
    { x: 50, y: -150, width: 1200, height: 900 },
    { x: 50, y: 1500, width: 1200, height: 900 }
  ]) {
    assert.equal(isHeaderReachable(bounds, [desktop]), false);
    const recovered = recoverWindowBounds(bounds, [desktop]);
    assert.equal(isHeaderReachable(recovered, [desktop]), true);
    assert.equal(recovered.width, bounds.width);
    assert.equal(recovered.height, bounds.height);
  }
});

test('负坐标显示器上的有效窗口位置不变', () => {
  const left = { x: -1920, y: 50, width: 1920, height: 1080 };
  const bounds = { x: -1800, y: 100, width: 1400, height: 900 };
  assert.deepEqual(recoverWindowBounds(bounds, [left, desktop]), bounds);
});

function harness() {
  let bounds = { x: 240, y: 140, width: 1710, height: 700 };
  let pressed = false;
  let dragRegions = null;
  const writes = [];
  const timers = new Map();
  let nextId = 0;
  const controller = createWindowLayoutController({
    getBounds: () => ({ ...bounds }),
    setBounds: value => { bounds = { ...value }; writes.push({ ...value }); },
    getWorkAreas: () => [desktop],
    getPreferredArea: () => desktop,
    getDragRegions: () => dragRegions,
    isInteractionActive: () => pressed,
    schedule: fn => { const id = ++nextId; timers.set(id, fn); return id; },
    cancel: id => timers.delete(id)
  });
  return {
    controller, writes,
    setPressed(value) { pressed = value; },
    setDragRegions(value) { dragRegions = value; },
    bounds: () => ({ ...bounds }),
    timerCount: () => timers.size,
    moveManually(value) { bounds = { ...bounds, ...value }; controller.noteBoundsChange(); },
    tick() {
      const callbacks = [...timers.values()];
      timers.clear();
      callbacks.forEach(fn => fn());
    }
  };
}

test('拖动和按住鼠标静止时都延后适配；松手只应用最新高度', () => {
  const h = harness();
  h.setPressed(true);
  h.controller.beginInteraction();
  h.controller.requestFit(800);
  h.moveManually({ x: 310, y: 200 });
  h.controller.requestFit(950);
  for (let i = 0; i < 15; i++) h.tick();
  assert.equal(h.writes.length, 0, '鼠标仍按住时不能改窗口');
  assert.equal(h.timerCount(), 1, '只能保留一个待执行适配');
  h.setPressed(false);
  h.tick();
  assert.deepEqual(h.writes, [{ x: 310, y: 200, width: 1710, height: 950 }]);
  assert.equal(h.timerCount(), 0);
});

test('纯拖动松手后位置保留，不会触发任何自动 setBounds', () => {
  const h = harness();
  h.controller.beginInteraction();
  h.moveManually({ x: -260, y: 160 });
  h.tick();
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.bounds(), { x: -260, y: 160, width: 1710, height: 700 });
});

test('拖出屏幕时也先等鼠标松开，再恢复可抓取的顶部', () => {
  const h = harness();
  h.setPressed(true);
  h.controller.beginInteraction();
  h.moveManually({ x: 2000 });
  h.controller.requestRecovery();
  h.tick();
  assert.equal(h.writes.length, 0);
  h.setPressed(false);
  h.tick();
  assert.equal(h.writes.length, 1);
  assert.equal(isHeaderReachable(h.bounds(), [desktop]), true);
});

test('普通内容变化立即适配，同样高度不产生多余窗口变化', () => {
  const h = harness();
  h.controller.requestFit(810);
  h.controller.requestFit(810);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(h.bounds(), { x: 240, y: 140, width: 1710, height: 810 });
});

test('关闭窗口清理延后任务，不再操作已销毁窗口', () => {
  const h = harness();
  h.controller.beginInteraction();
  h.controller.requestFit(900);
  h.controller.dispose();
  h.tick();
  assert.equal(h.timerCount(), 0);
  assert.equal(h.writes.length, 0);
});

test('布局行数变化后以实际拖动矩形判断，不猜导航或标题高度', () => {
  for (const width of [1200, 760]) {
    const visibleHandle = { x: 0, y: -50, width, height: 700 };
    const secondRow = [{ x: 100, y: 130, width: 200, height: 40 }];
    const topbar = [{ x: 100, y: 24, width: 200, height: 30 }];
    assert.equal(isHeaderReachable(visibleHandle, [desktop], secondRow), true);
    assert.deepEqual(recoverWindowBounds(visibleHandle, [desktop], desktop, secondRow), visibleHandle);
    assert.equal(isHeaderReachable(visibleHandle, [desktop], topbar), false);
    assert.equal(isHeaderReachable({ ...visibleHandle, y: 930 }, [desktop], secondRow), false);
  }
  assert.equal(isHeaderReachable({ x: 0, y: -100, width: 500, height: 700 }, [desktop],
    [{ x: 150, y: 176, width: 48, height: 40 }]), true);
});

test('短品牌标题也能作为抓取区，右侧非抓取控件露出不算可达', () => {
  const regions = [{ x: 24, y: 24, width: 92, height: 16 }, { x: 400, y: 20, width: 300, height: 32 }];
  const bounds = { x: 0, y: 34, width: 1200, height: 900 };
  assert.equal(isHeaderReachable(bounds, [desktop], [regions[0]]), true);
  assert.equal(isHeaderReachable({ ...bounds, x: -1080 }, [desktop], regions), false);
  assert.equal(isHeaderReachable({ ...bounds, x: -200 }, [desktop], regions), true);
});

test('小屏恢复会把真实拖区带回来，而非仅把大窗口左上角归位', () => {
  const small = { x: 0, y: 34, width: 800, height: 566 };
  const bounds = { x: 1600, y: 80, width: 1710, height: 983 };
  const regions = [{ x: 1300, y: 20, width: 200, height: 32 }];
  const recovered = recoverWindowBounds(bounds, [small], small, regions);
  assert.equal(isHeaderReachable(recovered, [small], regions), true);
  assert.ok(recovered.x < 0, '应允许窗口部分出屏以露出实际拖区');
  assert.equal(recovered.width, bounds.width);
  assert.equal(recovered.height, bounds.height);
});

test('报告所有拖区暂时隐藏时不根据臆测位置移动窗口', () => {
  const bounds = { x: 200, y: 150, width: 1710, height: 983 };
  assert.equal(isHeaderReachable(bounds, [desktop], []), false);
  assert.deepEqual(recoverWindowBounds(bounds, [desktop], desktop, []), bounds);
});

test('矩形报告限制数量和有限坐标，裁剪出界部分并支持页面缩放', () => {
  const size = { width: 200, height: 100 };
  for (const value of [null, {}, Array(17).fill({ x: 0, y: 0, width: 5, height: 5 }),
    [{ x: NaN, y: 0, width: 5, height: 5 }], [{ x: 0, y: Infinity, width: 5, height: 5 }],
    [{ x: '1', y: 0, width: 5, height: 5 }], [{ x: 1e20, y: 0, width: 5, height: 5 }],
    [{ x: 0, y: 0, width: -5, height: 5 }]]) assert.equal(normalizeDragRegions(value, size), null);
  assert.deepEqual(normalizeDragRegions([], size), []);
  assert.deepEqual(normalizeDragRegions([{ x: -5, y: -5, width: 50, height: 40 },
    { x: 0, y: 0, width: 0, height: 10 }, { x: 250, y: 0, width: 20, height: 20 }], size),
    [{ x: 0, y: 0, width: 45, height: 35 }]);
  assert.deepEqual(normalizeDragRegions([{ x: 10, y: 20, width: 30, height: 25 }], size, 2),
    [{ x: 20, y: 40, width: 60, height: 50 }]);
});

test('布局控制器在松手恢复时读取最新真实矩形', () => {
  const h = harness();
  h.controller.beginInteraction();
  h.moveManually({ x: 0, y: -50 });
  h.setDragRegions([{ x: 100, y: 130, width: 100, height: 32 }]);
  h.tick();
  assert.equal(h.writes.length, 0);
  h.setDragRegions([{ x: 100, y: 20, width: 100, height: 32 }]);
  h.controller.requestRecovery();
  assert.equal(h.writes.length, 1);
});

test('真实矩形IPC只接受主窗口sender，坏报告不覆盖最后有效值', () => {
  const sender = { getZoomFactor: () => 1.5 };
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const context = vm.createContext({ normalizeDragRegions, windowPointerDrag: {}, windowDragRegions: null,
    mainWindow: { isDestroyed: () => false, webContents: sender,
      getBounds: () => ({ x: 80, y: 50, width: 1212, height: 834 }),
      getContentBounds: () => ({ x: 86, y: 78, width: 1200, height: 800 }) } });
  for (const name of ['isMainWindowDragEvent', 'updateWindowDragRegions']) {
    const start = source.indexOf('function ' + name + '(');
    const end = source.indexOf('\n}', start) + 2;
    assert.ok(start >= 0 && end > start);
    vm.runInContext(source.slice(start, end), context);
  }
  const regions = [{ x: 20, y: 30, width: 100, height: 20 }];
  assert.equal(context.updateWindowDragRegions({ sender: {} }, regions), false);
  assert.equal(context.windowDragRegions, null);
  assert.equal(context.updateWindowDragRegions({ sender }, regions), true);
  assert.deepEqual(JSON.parse(JSON.stringify(context.windowDragRegions)), [{ x: 36, y: 73, width: 150, height: 30 }]);
  assert.equal(context.updateWindowDragRegions({ sender }, [{ x: Infinity }]), false);
  assert.deepEqual(JSON.parse(JSON.stringify(context.windowDragRegions)), [{ x: 36, y: 73, width: 150, height: 30 }]);
  context.mainWindow.getContentBounds = () => ({ x: 80, y: 50, width: 1212, height: 834 });
  assert.equal(context.updateWindowDragRegions({ sender }, regions), true);
  assert.deepEqual(JSON.parse(JSON.stringify(context.windowDragRegions)), [{ x: 30, y: 45, width: 150, height: 30 }],
    'Mac无边框的内容/外框原点一致，不应添加偏移');
});
