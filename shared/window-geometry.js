'use strict';

const MAX_DRAG_REGIONS = 16;

// Validate untrusted renderer input, convert CSS pixels to window DIP, and clip
// each rectangle to the current content area. Null means reject the whole report;
// an empty list is a valid report that all drag targets are temporarily hidden.
function normalizeDragRegions(regions, contentBounds, zoomFactor = 1) {
  if (!Array.isArray(regions) || regions.length > MAX_DRAG_REGIONS ||
      !Number.isFinite(zoomFactor) || zoomFactor <= 0) return null;
  const result = [];
  for (const region of regions) {
    if (!region || !['x', 'y', 'width', 'height'].every(key =>
      typeof region[key] === 'number' && Number.isFinite(region[key]) && Math.abs(region[key]) <= 1000000
    ) || region.width < 0 || region.height < 0) return null;
    const left = Math.max(0, region.x * zoomFactor);
    const top = Math.max(0, region.y * zoomFactor);
    const right = Math.min(contentBounds.width, (region.x + region.width) * zoomFactor);
    const bottom = Math.min(contentBounds.height, (region.y + region.height) * zoomFactor);
    if (right > left && bottom > top) result.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  return result;
}

function fallbackDragRegions(bounds) {
  // Startup only, before the first renderer layout report. No assumptions about
  // navigation/header row counts survive once real drag targets are available.
  const width = Math.min(bounds.width, bounds.width > 850 ? 200 : 48);
  return [{ x: (bounds.width - width) / 2, y: 16, width, height: 64 }];
}

function isHeaderReachable(bounds, workAreas, dragRegions = null) {
  const regions = dragRegions === null ? fallbackDragRegions(bounds) : dragRegions;
  return regions.some(region => {
    const left = bounds.x + region.x, right = left + region.width;
    const top = bounds.y + region.y, bottom = top + region.height;
    const neededWidth = Math.min(dragRegions === null ? 160 : 48, region.width);
    const neededHeight = Math.min(dragRegions === null ? 32 : 16, region.height);
    return workAreas.some(area =>
      Math.min(right, area.x + area.width) - Math.max(left, area.x) >= neededWidth &&
      Math.min(bottom, area.y + area.height) - Math.max(top, area.y) >= neededHeight
    );
  });
}

function recoverWindowBounds(bounds, workAreas, preferredArea = workAreas[0], dragRegions = null) {
  if (!preferredArea || (dragRegions && dragRegions.length === 0) ||
      isHeaderReachable(bounds, workAreas, dragRegions)) return { ...bounds };
  // Only a genuinely unreachable header warrants changing the chosen position.
  // Preserve the size and put as much of the window as possible back on screen.
  const area = preferredArea;
  const x = Math.max(area.x, Math.min(bounds.x, area.x + Math.max(0, area.width - bounds.width)));
  const y = Math.max(area.y, Math.min(bounds.y, area.y + Math.max(0, area.height - bounds.height)));
  const recovered = { ...bounds, x: Math.round(x), y: Math.round(y) };
  if (isHeaderReachable(recovered, workAreas, dragRegions)) return recovered;

  // A retained wide window may have its only handle beyond a smaller display.
  // In that case place a real handle on screen rather than merely the window's
  // top-left corner; preserve the user's size and choose the shortest move.
  const regions = dragRegions === null ? fallbackDragRegions(bounds) : dragRegions;
  let best = recovered, distance = Infinity;
  for (const area of workAreas) for (const region of regions) {
    const targetX = Math.max(area.x, Math.min(bounds.x + region.x, area.x + Math.max(0, area.width - region.width)));
    const targetY = Math.max(area.y, Math.min(bounds.y + region.y, area.y + Math.max(0, area.height - region.height)));
    const candidate = { ...bounds, x: Math.round(targetX - region.x), y: Math.round(targetY - region.y) };
    const change = (candidate.x - bounds.x) ** 2 + (candidate.y - bounds.y) ** 2;
    if (change < distance && isHeaderReachable(candidate, workAreas, dragRegions)) {
      best = candidate;
      distance = change;
    }
  }
  return best;
}

function fitWindowHeight(bounds, requestedHeight, workAreaHeight) {
  const requested = Math.ceil(Number(requestedHeight));
  if (!Number.isFinite(requested) || !Number.isFinite(workAreaHeight) || workAreaHeight <= 0) {
    return { ...bounds };
  }
  // Never change x/y as a side effect of content changing or a ResizeObserver.
  const height = Math.min(workAreaHeight, Math.max(360, requested));
  return { ...bounds, height: Math.round(height) };
}

function boundsDiffer(a, b) {
  return ['x', 'y', 'width', 'height'].some(key => Math.abs(a[key] - b[key]) >= 2);
}

/**
 * Coalesce layout while the user moves/resizes the native window. On macOS
 * `moved` is an alias of `move`, so it cannot be used as a mouse-release event.
 * `isInteractionActive` checks the native pressed buttons only at this short
 * deferred flush, including when the mouse is held still during a drag.
 */
function createWindowLayoutController({
  getBounds, setBounds, getWorkAreas, getPreferredArea, getDragRegions = () => null,
  canAutoFit = () => true,
  isAvailable = () => true, isInteractionActive = () => false,
  schedule = setTimeout, cancel = clearTimeout, delay = 200
}) {
  let timer = null;
  let interacting = false;
  let pendingHeight = null;
  let pendingRecovery = false;
  let disposed = false;

  function defer() {
    if (timer !== null) cancel(timer);
    timer = schedule(flush, delay);
  }

  function flush() {
    if (timer !== null) cancel(timer);
    timer = null;
    if (disposed || !isAvailable()) return;
    if (interacting && isInteractionActive()) {
      defer();
      return;
    }
    interacting = false;
    let bounds = getBounds();
    if (pendingRecovery) {
      pendingRecovery = false;
      const recovered = recoverWindowBounds(bounds, getWorkAreas(), getPreferredArea(), getDragRegions());
      if (boundsDiffer(bounds, recovered)) {
        setBounds(recovered);
        bounds = getBounds();
      }
    }
    if (pendingHeight !== null) {
      const requestedHeight = pendingHeight;
      pendingHeight = null;
      if (canAutoFit()) {
        const fitted = fitWindowHeight(bounds, requestedHeight, getPreferredArea().height);
        if (boundsDiffer(bounds, fitted)) setBounds(fitted);
      }
    }
  }

  function requestFlush() {
    if (disposed) return;
    if (interacting) defer();
    else flush();
  }

  return {
    beginInteraction() {
      if (disposed) return;
      interacting = true;
      pendingRecovery = true;
      defer();
    },
    noteBoundsChange() {
      if (!disposed && interacting) defer();
    },
    endInteraction() {
      if (disposed) return;
      defer();
    },
    requestFit(height) {
      if (!canAutoFit()) { pendingHeight = null; return; }
      if (!Number.isFinite(Number(height))) return;
      pendingHeight = height;
      requestFlush();
    },
    requestRecovery() {
      pendingRecovery = true;
      requestFlush();
    },
    dispose() {
      disposed = true;
      if (timer !== null) cancel(timer);
      timer = null;
    }
  };
}

module.exports = { normalizeDragRegions, isHeaderReachable, recoverWindowBounds, fitWindowHeight, createWindowLayoutController };
