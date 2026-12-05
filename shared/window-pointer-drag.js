'use strict';

function validPoint(point) {
  return Boolean(point && Number.isFinite(point.screenX) && Number.isFinite(point.screenY));
}

// Pointer capture in the renderer supplies global screen coordinates. Always
// measure from the initial pointer/window pair: changing the window position
// changes client coordinates and must not feed back into the next move.
function createWindowPointerDrag({
  getBounds, setPosition, beginInteraction, endInteraction, saveBounds,
  isAvailable = () => true
}) {
  let state = null;

  function reset() {
    if (!state) return false;
    state = null;
    endInteraction();
    saveBounds();
    return true;
  }

  function move(point) {
    if (!state) return false;
    if (!isAvailable()) {
      reset();
      return false;
    }
    if (!validPoint(point)) return false;
    const x = Math.round(state.x + point.screenX - state.screenX);
    const y = Math.round(state.y + point.screenY - state.screenY);
    if (![x, y].every(value => Number.isSafeInteger(value) && value >= -2147483648 && value <= 2147483647)) {
      return false;
    }
    if (state.lastX === x && state.lastY === y) return true;
    setPosition(x, y);
    state.lastX = x;
    state.lastY = y;
    return true;
  }

  return {
    start(point) {
      if (state || !validPoint(point) || !isAvailable()) return false;
      const { x, y } = getBounds();
      state = { x, y, screenX: point.screenX, screenY: point.screenY, lastX: x, lastY: y };
      beginInteraction();
      return true;
    },
    move,
    end(point) {
      if (validPoint(point)) move(point);
      return reset();
    },
    reset,
    isActive() { return state !== null; }
  };
}

module.exports = { createWindowPointerDrag };
