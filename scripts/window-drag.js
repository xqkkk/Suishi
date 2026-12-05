// 桌面层 NSWindow 的原生 app-region 拖动在部分 macOS 布局下不稳定。
// 使用显式指针捕获移动窗口；控件仍由正常鼠标事件处理。
(function () {
    if (!window.require) return;
    const { ipcRenderer } = window.require('electron');
    const handleSelector = '.window-drag-handle, .calendar-kicker';
    let reportFrame = null;
    let lastReport = null;
    let unloading = false;
    function reportDragRegions() {
        reportFrame = null;
        if (unloading) return;
        const regions = [];
        for (const handle of document.querySelectorAll(handleSelector)) {
            if (!handle.getClientRects().length) continue;
            const style = window.getComputedStyle(handle);
            if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none') continue;
            const rect = handle.getBoundingClientRect();
            const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
            const right = Math.min(window.innerWidth, rect.right), bottom = Math.min(window.innerHeight, rect.bottom);
            if (right <= left || bottom <= top) continue;
            regions.push({ x: left, y: top, width: right - left, height: bottom - top });
            if (regions.length === 16) break;
        }
        const signature = JSON.stringify(regions);
        if (signature !== lastReport) {
            lastReport = signature;
            ipcRenderer.send('window-drag-regions', regions);
        }
    }
    function scheduleRegionReport() {
        if (!unloading && reportFrame === null) reportFrame = window.requestAnimationFrame(reportDragRegions);
    }
    const regionObserver = new ResizeObserver(scheduleRegionReport);
    regionObserver.observe(document.documentElement);
    for (const handle of document.querySelectorAll(handleSelector)) {
        regionObserver.observe(handle);
        if (handle.parentElement) regionObserver.observe(handle.parentElement);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scheduleRegionReport, { once: true });
    else scheduleRegionReport();
    window.addEventListener('resize', scheduleRegionReport);
    document.addEventListener('scroll', scheduleRegionReport, true);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleRegionReport);
    let active = null;
    const point = (event) => ({ screenX: event.screenX, screenY: event.screenY });
    function finish(event) {
        if (!active || (event && event.pointerId !== active.pointerId)) return;
        const previous = active;
        active = null;
        if (event && event.type === 'pointerup') ipcRenderer.send('window-drag-move', point(event));
        ipcRenderer.send('window-drag-end');
        if (previous.handle.hasPointerCapture(previous.pointerId)) {
            previous.handle.releasePointerCapture(previous.pointerId);
        }
    }
    for (const handle of document.querySelectorAll(handleSelector)) {
        handle.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || document.getElementById('menuDropdown').classList.contains('show')) return;
            event.preventDefault();
            if (active) finish();
            active = { handle, pointerId: event.pointerId };
            handle.setPointerCapture(event.pointerId);
            ipcRenderer.send('window-drag-start', point(event));
        });
    }
    // Reordering a desktop NSWindow can lose element capture transiently.
    // Keep the gesture until its actual pointer release/cancel, including releases
    // delivered to a different element after that capture transition.
    document.addEventListener('pointermove', (event) => {
        if (!active || event.pointerId !== active.pointerId) return;
        // Some macOS event sources report buttons=0 during a captured move.
        // Only pointerup/cancel ends the gesture; capture owns the pointer.
        ipcRenderer.send('window-drag-move', point(event));
    }, true);
    document.addEventListener('pointerup', finish, true);
    document.addEventListener('pointercancel', finish, true);
    window.addEventListener('beforeunload', () => {
        finish();
        unloading = true;
        regionObserver.disconnect();
        if (reportFrame !== null) window.cancelAnimationFrame(reportFrame);
        reportFrame = null;
    });
})();
