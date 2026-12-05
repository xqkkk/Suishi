/* 日历与备忘录的联系：编辑某一天时列出当天创建的备忘录（已删除的不显示）。桌面与手机共用。 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleCalendarMemos = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    // 界面文字的翻译（见 shared/i18n.js）。没有语言模块的环境（如后台同步线程）按中文原文显示。
    const T = (text, params, context) => {
        let translator = typeof globalThis !== 'undefined' ? globalThis.ChronicleI18n : null;
        if (!translator && typeof require === 'function') { try { translator = require('./i18n.js'); } catch (_) { translator = null; } }
        return translator ? translator.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    function parseKey(key) {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
        return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
    }
    /** 按本机时区判断备忘录是不是在这一天创建的。 */
    function sameDay(time, key) {
        const parts = parseKey(key), date = new Date(Number(time));
        if (!parts || !Number.isFinite(date.getTime()) || !Number(time)) return false;
        return date.getFullYear() === parts[0] && date.getMonth() + 1 === parts[1] && date.getDate() === parts[2];
    }
    function forDate(notes, key) {
        return (Array.isArray(notes) ? notes : [])
            .filter(note => note && typeof note.id === 'string' && note.deletedAt == null && sameDay(note.createdAt, key))
            .sort((a, b) => Number(a.createdAt) - Number(b.createdAt) || a.id.localeCompare(b.id));
    }
    function titleOf(note) {
        const title = String(note?.title || '').trim();
        if (title) return title;
        const images = root && root.ChronicleMemoImages, plainBody = images ? images.strip(note?.body || '', '') : String(note?.body || '');
        const first = plainBody.split('\n').map(line => line.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) || '';
        return first.slice(0, 40) || T('未命名备忘录');
    }
    function preview(note, max = 120) {
        const markdown = root && root.ChronicleDiaryMarkdown;
        // 图片在摘要里写成“[图片]”。
        let text = root && root.ChronicleMemoImages ? root.ChronicleMemoImages.strip(note?.body || '') : String(note?.body || '');
        // 没有标题时，标题取的是正文第一行的前 40 个字；摘要从标题之后接着写，避免同一句话上下重复两遍。
        if (!String(note?.title || '').trim()) {
            // 与 titleOf 一致：只含图片的行不算标题行。图片写成的“[图片]”在英文界面可能是译文，两种都去掉。
            const markers = [...new Set(['[图片]', T('[图片]')])], withoutImages = line => markers.reduce((value, marker) => value.split(marker).join(''), line);
            const lines = text.split('\n'), first = lines.findIndex(line => withoutImages(line).replace(/^[#>*\-\s]+/, '').trim());
            if (first >= 0) { const rest = lines[first].replace(/^[#>*\-\s]+/, '').trim().slice(40); text = [rest, ...lines.slice(first + 1)].filter((line, index) => index || line).join('\n'); }
        }
        if (markdown && typeof markdown.summary === 'function') { try { text = markdown.summary(text, note?.format === 'markdown' ? 'markdown' : 'plain', max); } catch (_) { /* 摘要失败时用原文 */ } }
        text = text.replace(/\s+/g, ' ').trim();
        return text.length > max ? text.slice(0, max) + '…' : text;
    }
    /** 读取当天的备忘录；读不到（如浏览器预览、服务未就绪）时返回空列表，不影响日历编辑。 */
    async function load(adapter, key) {
        if (!adapter || typeof adapter.list !== 'function') return [];
        try { return forDate(await adapter.list({}), key); } catch (_) { return []; }
    }
    return { sameDay, forDate, titleOf, preview, load };
});
