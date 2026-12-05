'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWindowPointerDrag } = require('../shared/window-pointer-drag');

function harness() {
  let bounds = { x: 80, y: 34, width: 1710, height: 983 };
  let available = true;
  const calls = [];
  const drag = createWindowPointerDrag({
    getBounds: () => ({ ...bounds }),
    setPosition: (x, y) => { bounds.x = x; bounds.y = y; calls.push(['position', x, y]); },
    beginInteraction: () => calls.push(['begin']),
    endInteraction: () => calls.push(['end']),
    saveBounds: () => calls.push(['save']),
    isAvailable: () => available
  });
  return { drag, calls, bounds: () => ({ ...bounds }), setAvailable(value) { available = value; } };
}

test('指针屏幕坐标以起点计算，连续移动不会累积抖动且保持大小', () => {
  const h = harness();
  assert.equal(h.drag.start({ screenX: 700, screenY: 90 }), true);
  h.drag.move({ screenX: 760, screenY: 130 });
  h.drag.move({ screenX: 800, screenY: 150 });
  assert.deepEqual(h.bounds(), { x: 180, y: 94, width: 1710, height: 983 });
  assert.equal(h.drag.isActive(), true);
  assert.deepEqual(h.calls, [['begin'], ['position', 140, 74], ['position', 180, 94]]);
});

test('没有开始的 move/end 不改变窗口，结束后迟到 move 无效', () => {
  const h = harness();
  assert.equal(h.drag.move({ screenX: 10, screenY: 20 }), false);
  assert.equal(h.drag.end(), false);
  assert.deepEqual(h.calls, []);
  h.drag.start({ screenX: 700, screenY: 90 });
  h.drag.end({ screenX: 800, screenY: 150 });
  assert.equal(h.drag.isActive(), false);
  assert.equal(h.drag.move({ screenX: 900, screenY: 200 }), false);
  assert.deepEqual(h.calls, [['begin'], ['position', 180, 94], ['end'], ['save']]);
});

test('释放时应用最后坐标，重复结束只保存一次', () => {
  const h = harness();
  h.drag.start({ screenX: 700, screenY: 90 });
  h.drag.move({ screenX: 760, screenY: 130 });
  h.drag.end({ screenX: 810, screenY: 180 });
  h.drag.end();
  assert.deepEqual(h.bounds(), { x: 190, y: 124, width: 1710, height: 983 });
  assert.deepEqual(h.calls.slice(-2), [['end'], ['save']]);
  assert.equal(h.calls.filter(call => call[0] === 'save').length, 1);
});

test('无效坐标及整数溢出不移动窗口', () => {
  const h = harness();
  for (const point of [undefined, {}, { screenX: NaN, screenY: 2 }, { screenX: 1, screenY: Infinity }, { screenX: '1', screenY: 2 }]) {
    assert.equal(h.drag.start(point), false);
  }
  h.drag.start({ screenX: 700, screenY: 90 });
  assert.equal(h.drag.move({ screenX: Number.MAX_VALUE, screenY: 90 }), false);
  assert.equal(h.drag.move({ screenX: 1, screenY: NaN }), false);
  assert.deepEqual(h.calls, [['begin']]);
  h.drag.end({ screenX: NaN, screenY: NaN });
  assert.equal(h.drag.isActive(), false, '无效的结束坐标仍须解除拖动状态');
});

test('重复 start 不重新锚定，blur/reset 结束并允许下一次拖动', () => {
  const h = harness();
  h.drag.start({ screenX: 700, screenY: 90 });
  assert.equal(h.drag.start({ screenX: 100, screenY: 100 }), false);
  h.drag.move({ screenX: 750, screenY: 100 });
  h.drag.reset();
  h.drag.reset();
  assert.equal(h.drag.isActive(), false);
  h.drag.start({ screenX: 200, screenY: 200 });
  h.drag.move({ screenX: 250, screenY: 220 });
  assert.deepEqual(h.bounds(), { x: 180, y: 64, width: 1710, height: 983 });
});

test('窗口不可操作时不开始；中途失效结束拖动', () => {
  const h = harness();
  h.setAvailable(false);
  assert.equal(h.drag.start({ screenX: 200, screenY: 200 }), false);
  h.setAvailable(true);
  h.drag.start({ screenX: 200, screenY: 200 });
  h.setAvailable(false);
  assert.equal(h.drag.move({ screenX: 250, screenY: 250 }), false);
  assert.equal(h.drag.isActive(), false);
  assert.deepEqual(h.calls, [['begin'], ['end'], ['save']]);
});
