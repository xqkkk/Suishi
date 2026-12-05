/* 日记心情：下拉选择常用心情，最后一项“自定义…”可以自己输入（最多 8 个字）。电脑端与手机端共用。
 * 下拉框本身就是数据来源（.value 即心情文字），原有读取 .value 的代码不需要改。 */
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; if (root) root.ChronicleMoodPicker = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const T = (text, params, context) => (globalThis.ChronicleI18n || require('./i18n.js')).t(text, params, context);
    const PRESETS = Object.freeze(['😊 开心', '😌 平静', '🙂 满足', '🤩 兴奋', '😐 一般', '😴 疲惫', '😟 焦虑', '😔 低落', '😢 难过', '😠 生气']);
    const CUSTOM = '__custom__', MAX = 8;
    const clean = value => Array.from(String(value || '').trim()).slice(0, MAX).join('');
    // 常用心情在界面上的文字；存进日记的仍是 PRESETS 里的中文原值。
    const presetLabels = () => ({ '😊 开心': T('😊 开心'), '😌 平静': T('😌 平静'), '🙂 满足': T('🙂 满足'), '🤩 兴奋': T('🤩 兴奋'), '😐 一般': T('😐 一般'),
        '😴 疲惫': T('😴 疲惫'), '😟 焦虑': T('😟 焦虑'), '😔 低落': T('😔 低落'), '😢 难过': T('😢 难过'), '😠 生气': T('😠 生气') });
    /** 心情的显示文字：常用心情按界面语言显示，自己写的心情原样显示。 */
    function label(value) { const mood = String(value ?? ''), labels = presetLabels(); return Object.prototype.hasOwnProperty.call(labels, mood) ? labels[mood] : mood; }

    /** 过去用过、但不在常用列表里的心情，按使用次数排序，最多 limit 个。 */
    function recent(entries, limit = 6) {
        const counts = new Map();
        for (const entry of entries || []) { const mood = clean(entry?.mood); if (mood && !PRESETS.includes(mood)) counts.set(mood, (counts.get(mood) || 0) + 1); }
        return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')).slice(0, limit).map(([mood]) => mood);
    }

    function option(select, value, label, before) {
        const node = select.ownerDocument.createElement('option'); node.value = value; node.textContent = label;
        select.insertBefore(node, before || null); return node;
    }
    /** 设置心情；列表里没有的值（以前手写的心情）会作为一项加进去，不会丢。 */
    function set(select, value) {
        const mood = clean(value), custom = select.querySelector('option[value="' + CUSTOM + '"]');
        if (mood && ![...select.options].some(item => item.value === mood)) option(select, mood, label(mood), custom);
        select.value = mood;
        select.dispatchEvent(new select.ownerDocument.defaultView.Event('chronicle-mood-set'));
    }

    /**
     * 把 select 填成心情选择器：未选择 → 常用心情 → 用过的心情 → 自定义…。
     * 选“自定义…”时在旁边出现输入框，输入的文字即心情；onChange 在用户改动时调用。
     */
    function attach(select, { value = '', entries = [], onChange } = {}) {
        const doc = select.ownerDocument, win = doc.defaultView;
        select.replaceChildren(); select.classList.add('chronicle-mood-select');
        option(select, '', T('未选择'));
        for (const mood of PRESETS) option(select, mood, label(mood));
        const used = recent(entries);
        if (used.length) { const group = doc.createElement('optgroup'); group.label = T('用过的心情'); for (const mood of used) { const node = doc.createElement('option'); node.value = mood; node.textContent = mood; group.append(node); } select.append(group); }
        option(select, CUSTOM, T('自定义…'));
        const input = doc.createElement('input');
        input.type = 'text'; input.className = 'chronicle-mood-custom'; input.maxLength = 16; input.placeholder = T('输入心情，最多 8 个字'); input.setAttribute('aria-label', T('自定义心情')); input.hidden = true;
        select.after(input);
        let previous = '';
        set(select, value); previous = select.value;
        const changed = () => { previous = select.value; onChange?.(select.value); };
        select.addEventListener('change', () => {
            if (select.value !== CUSTOM) { input.hidden = true; changed(); return; }
            // 先回到原来的心情，等用户输入；输入为空就保持原样。
            select.value = previous; input.hidden = false; input.value = PRESETS.includes(previous) ? '' : previous; input.focus();
        });
        input.addEventListener('input', () => { const mood = clean(input.value); if (!mood) return; set(select, mood); changed(); });
        input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); input.hidden = true; select.focus(); } else if (event.key === 'Escape') { input.hidden = true; select.focus(); } });
        input.addEventListener('blur', () => { win.setTimeout(() => { if (doc.activeElement !== input) input.hidden = true; }, 150); });
        select.addEventListener('chronicle-mood-set', () => { previous = select.value; });
        return { set: mood => set(select, mood), input };
    }

    return { PRESETS, CUSTOM, MAX, recent, set, attach, clean, label };
});
