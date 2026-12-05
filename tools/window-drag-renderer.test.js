'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../scripts/window-drag.js'), 'utf8');

function eventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, listener, capture) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ listener, capture });
    },
    emit(type, values = {}) {
      const event = { type, button: 0, buttons: 1, pointerId: 7,
        screenX: 100, screenY: 80, target: this, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, ...values };
      for (const { listener } of listeners.get(type) || []) listener(event);
      return event;
    }
  };
}

function fixture() {
  const sent = [];
  let menuOpen = false;
  const frames = new Map();
  let nextFrame = 0;
  const observers = [];
  function handle() {
    const element = eventTarget();
    element.rect = { x: 300, y: 24, width: 500, height: 32 };
    element.style = { visibility: 'visible', display: 'block' };
    element.hidden = false;
    element.getClientRects = () => element.hidden ? [] : [element.rect];
    element.getBoundingClientRect = () => ({ left: element.rect.x, top: element.rect.y,
      right: element.rect.x + element.rect.width, bottom: element.rect.y + element.rect.height });
    const captured = new Set();
    element.setPointerCapture = id => captured.add(id);
    element.hasPointerCapture = id => captured.has(id);
    element.releasePointerCapture = id => {
      captured.delete(id);
      element.emit('lostpointercapture', { pointerId: id });
    };
    return element;
  }
  const grip = handle();
  const kicker = handle();
  kicker.rect = { x: 24, y: 30, width: 92, height: 16 };
  const document = eventTarget();
  document.readyState = 'loading';
  document.documentElement = {};
  document.querySelectorAll = () => [grip, kicker];
  document.getElementById = id => {
    assert.equal(id, 'menuDropdown');
    return { classList: { contains: name => name === 'show' && menuOpen } };
  };
  const window = eventTarget();
  window.innerWidth = 1200;
  window.innerHeight = 800;
  window.getComputedStyle = element => element.style;
  window.requestAnimationFrame = callback => { const id = ++nextFrame; frames.set(id, callback); return id; };
  window.cancelAnimationFrame = id => frames.delete(id);
  window.require = name => {
    assert.equal(name, 'electron');
    return { ipcRenderer: { send(...args) {
      // Normalize objects from the VM realm before comparing event payloads.
      sent.push(JSON.parse(JSON.stringify(args)));
    } } };
  };
  class ResizeObserver {
    constructor(callback) { this.callback = callback; this.observed = []; this.disconnected = false; observers.push(this); }
    observe(element) { this.observed.push(element); }
    disconnect() { this.disconnected = true; }
  }
  vm.runInNewContext(source, { window, document, ResizeObserver });
  return { grip, kicker, document, window, sent, observers,
    flushFrames() { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); },
    pendingFrames: () => frames.size,
    setMenuOpen(value) { menuOpen = value; } };
}

test('buttons=0 的移动仍发送位移，document pointerup发送最终坐标再结束', () => {
  const h = fixture();
  const down = h.grip.emit('pointerdown');
  assert.equal(down.defaultPrevented, true);
  assert.equal(h.grip.hasPointerCapture(7), true);
  h.document.emit('pointermove', { buttons: 0, screenX: 160, screenY: 120 });
  assert.equal(h.grip.hasPointerCapture(7), true, 'buttons=0不能提前结束拖动');
  h.document.emit('pointerup', {
    buttons: 0, screenX: 220, screenY: 180, target: { className: 'table-manager' }
  });
  assert.deepEqual(h.sent, [
    ['window-drag-start', { screenX: 100, screenY: 80 }],
    ['window-drag-move', { screenX: 160, screenY: 120 }],
    ['window-drag-move', { screenX: 220, screenY: 180 }],
    ['window-drag-end']
  ]);
  assert.equal(h.grip.hasPointerCapture(7), false);
  for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
    assert.equal(h.document.listeners.get(type)[0].capture, true);
  }
  h.document.emit('pointermove');
  h.document.emit('pointerup');
  assert.equal(h.sent.length, 4, '结束后到达的事件不能继续移动');
});

test('菜单打开或非左键时不能从把手和标题开始拖动', () => {
  const h = fixture();
  h.setMenuOpen(true);
  for (const handle of [h.grip, h.kicker]) {
    assert.equal(handle.emit('pointerdown').defaultPrevented, false);
    assert.equal(handle.hasPointerCapture(7), false);
  }
  h.setMenuOpen(false);
  h.grip.emit('pointerdown', { button: 2 });
  assert.deepEqual(h.sent, []);
});

test('桌面层重排导致失去capture或blur时仍等待真实pointerup', () => {
  const h = fixture();
  h.grip.emit('pointerdown');
  h.grip.releasePointerCapture(7);
  h.window.emit('blur');
  assert.equal(h.sent.length, 1, '失去capture和失焦不得发送end');
  h.document.emit('pointermove', { buttons: 0, screenX: 180, screenY: 150 });
  h.document.emit('pointerup', { buttons: 0, screenX: 240, screenY: 200 });
  assert.deepEqual(h.sent.slice(1), [
    ['window-drag-move', { screenX: 180, screenY: 150 }],
    ['window-drag-move', { screenX: 240, screenY: 200 }],
    ['window-drag-end']
  ]);
});

test('beforeunload清理正在拖动的状态和capture，重复卸载不重复结束', () => {
  const h = fixture();
  h.kicker.emit('pointerdown');
  h.window.emit('beforeunload');
  h.window.emit('beforeunload');
  h.document.emit('pointermove');
  h.document.emit('pointerup');
  assert.equal(h.kicker.hasPointerCapture(7), false);
  assert.deepEqual(h.sent, [
    ['window-drag-start', { screenX: 100, screenY: 80 }], ['window-drag-end']
  ]);
});

test('无关pointer不能移动或结束，pointercancel只清理不应用取消坐标', () => {
  const h = fixture();
  h.grip.emit('pointerdown');
  h.document.emit('pointermove', { pointerId: 99 });
  h.document.emit('pointerup', { pointerId: 99 });
  assert.equal(h.sent.length, 1);
  h.document.emit('pointercancel', { screenX: 9999, screenY: 9999 });
  assert.deepEqual(h.sent, [
    ['window-drag-start', { screenX: 100, screenY: 80 }], ['window-drag-end']
  ]);
  assert.equal(h.grip.hasPointerCapture(7), false);
});

test('DOMContentLoaded上报真实拖区，ResizeObserver与resize合并更新且相同值不重复发', () => {
  const h = fixture();
  h.document.emit('DOMContentLoaded');
  h.flushFrames();
  assert.deepEqual(h.sent, [['window-drag-regions', [
    { x: 300, y: 24, width: 500, height: 32 }, { x: 24, y: 30, width: 92, height: 16 }
  ]]]);
  assert.ok(h.observers[0].observed.includes(h.grip));
  assert.ok(h.observers[0].observed.includes(h.kicker));
  h.grip.rect.y = 94;
  h.observers[0].callback();
  h.window.emit('resize');
  assert.equal(h.pendingFrames(), 1);
  h.flushFrames();
  assert.equal(h.sent.at(-1)[1][0].y, 94);
  h.window.emit('resize');
  h.flushFrames();
  assert.equal(h.sent.length, 2);
});

test('上报过滤隐藏和零面积节点，矩形按可视内容裁剪', () => {
  const h = fixture();
  h.window.innerWidth = 640;
  h.kicker.hidden = true;
  h.document.emit('DOMContentLoaded');
  h.flushFrames();
  assert.deepEqual(h.sent.at(-1), ['window-drag-regions', [{ x: 300, y: 24, width: 340, height: 32 }]]);
  h.grip.rect.width = 0;
  h.observers[0].callback();
  h.flushFrames();
  assert.deepEqual(h.sent.at(-1), ['window-drag-regions', []]);
  h.grip.rect.width = 500;
  h.grip.style.visibility = 'hidden';
  h.window.emit('resize');
  h.flushFrames();
  assert.equal(h.sent.length, 2);
});

test('卸载时断开布局观察并取消尚未发送的矩形报告', () => {
  const h = fixture();
  h.document.emit('DOMContentLoaded');
  assert.equal(h.pendingFrames(), 1);
  h.window.emit('beforeunload');
  h.flushFrames();
  assert.equal(h.observers[0].disconnected, true);
  assert.equal(h.pendingFrames(), 0);
  assert.deepEqual(h.sent, []);
  h.window.emit('resize');
  assert.equal(h.pendingFrames(), 0);
});
