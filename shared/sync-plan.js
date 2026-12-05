/* 坚果云账号的套餐与流量清零周期，三端共用。
 *
 * 依用户决定（2026-11-09）写死为软件默认配置，不再手填：
 * - 免费版：每月上传 1 GB、下载 3 GB。
 * - 坚果云的免费流量“在账号存在时间每满一个月后自动清零”（官方帮助 ?p=29）。
 *   本账号是每月 3 日 0:00（北京时间）清零，也就是每月 2 日结束时。
 *   推算依据：坚果云网页在 2026-10-10 与 2026-11-09 都显示“23 天后清零”（按整天数），
 *   本机记录 2026-11-02 23:35 仍收到“上传流量用尽”，过了午夜即恢复上传。
 * 更换套餐或账号时只改这个文件，并三端一起发布。
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleSyncPlan = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };
    const DAY_MS = 24 * 60 * 60 * 1000;
    const PLAN = Object.freeze({
        id: 'free',
        name: T('免费版'),
        uploadBytes: 1024 ** 3,
        downloadBytes: 3 * 1024 ** 3,
        resetDay: 3,            // 每月几号 0:00 清零；只取 1–28，避免小月没有这一天
        utcOffsetMinutes: 480   // 按北京时间计算，与设备时区无关
    });

    // 某一时刻在北京时间下的年月日时分。
    function wall(time, plan) {
        const value = new Date(time + (plan || PLAN).utcOffsetMinutes * 60000);
        return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate(), hour: value.getUTCHours(), minute: value.getUTCMinutes() };
    }

    /** 包含 now 的清零周期 [start, end)，daysLeft 与坚果云网页一样按整天数向下取整。 */
    function cycle(now, plan) {
        const config = plan || PLAN, time = Number.isFinite(now) ? now : Date.now();
        const offset = config.utcOffsetMinutes * 60000, today = wall(time, config);
        const month = today.month - 1 - (today.day < config.resetDay ? 1 : 0);
        const start = Date.UTC(today.year, month, config.resetDay) - offset;
        const end = Date.UTC(today.year, month + 1, config.resetDay) - offset;
        return { start, end, daysLeft: Math.max(0, Math.floor((end - time) / DAY_MS)) };
    }

    const monthDay = (time, plan) => { const value = wall(time, plan); return T('{m|month} 月 {d} 日', { m: value.month, d: value.day }); };
    const clock = (time, plan) => { const value = wall(time, plan); return String(value.hour).padStart(2, '0') + ':' + String(value.minute).padStart(2, '0'); };

    /** “23 天后清零”；最后一天写“今天 24:00 清零”。 */
    function countdown(now, plan) {
        const value = cycle(now, plan);
        return value.daysLeft >= 1 ? T('{n} 天后清零', { n: value.daysLeft }) : T('今天 24:00 清零');
    }

    /**
     * 这份套餐只适用于坚果云。服务器没填时按默认的坚果云算；
     * 同步到其他 WebDAV 服务（Nextcloud、NAS 等）时不套用这里的流量额度、清零周期和图片专项预算。
     */
    function appliesTo(baseUrl) {
        const text = String(baseUrl || '').trim();
        if (!text) return true;
        try { const host = new URL(text).hostname.toLowerCase(); return host === 'jianguoyun.com' || host.endsWith('.jianguoyun.com'); }
        catch (_) { return false; }
    }

    return { PLAN, DAY_MS, wall, cycle, monthDay, clock, countdown, appliesTo };
});
