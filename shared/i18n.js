/* 界面语言：简体中文（原文）与英文，三端共用。
 *
 * 写法：界面上显示的文字用 T('中文原文') 包起来，英文译文在 shared/i18n-en.js 里按中文原文查；查不到就显示中文原文。
 *   - 带变量：T('{n} 项', { n: 3 })。译文里用同名占位符；英文单复数写成 { one: '{n} item', other: '{n} items' }（看 n 或 count）。
 *   - 占位符可带格式：{m|month}（中文是数字，英文是 Jan…）、{m|monthLong}（January…）、
 *     {w|weekday}（中文“日一二三四五六”，英文 Sun…；0 是周日）、{w|weekdayLong}（星期日 / Sunday）。
 *   - 同一个中文在不同场合译法不同：T('日', null, 'weekday') 先查 'weekday::日'，再查 '日'。
 * 语言设置 chronicleLanguage = 'system' | 'zh' | 'en'，每台设备各自保存；没设置过按中文（老用户升级后不变，测试也固定是中文），
 * 新装的正式版第一次启动时写入 'system'（跟随系统：中文系统用中文，其他用英文）。切换后重新载入界面。
 * 只读不写用户数据：表格名、日记、待办等内容原样显示，不翻译。 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && !root.ChronicleI18n) root.ChronicleI18n = api;
    // 浏览器页面里提供全局 T()：scripts/、mobile/www/js/ 里的脚本直接用；shared/ 模块在自己作用域里另定义 T（Node 测试里也能用）。
    if (root && root.document && typeof root.T === 'undefined') root.T = api.t;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    if (root && root.ChronicleI18n) return root.ChronicleI18n;
    const STORAGE_KEY = 'chronicleLanguage';
    const LANGUAGES = Object.freeze(['zh', 'en']);
    const PREFERENCES = Object.freeze(['system', 'zh', 'en']);
    const CJK = /[㐀-鿿豈-﫿　-〿！-｠]/;
    const dictionaries = { en: Object.create(null) };
    const WEEKDAYS = { zh: ['日', '一', '二', '三', '四', '五', '六'], en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] };
    const WEEKDAYS_LONG = { zh: ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'], en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] };
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    let language = 'zh', preference = 'zh';

    const wrap = (value, size) => ((Math.trunc(Number(value)) % size) + size) % size;
    const formatters = {
        weekday: value => (WEEKDAYS[language] || WEEKDAYS.zh)[wrap(value, 7)],
        weekdayLong: value => (WEEKDAYS_LONG[language] || WEEKDAYS_LONG.zh)[wrap(value, 7)],
        month: value => language === 'en' ? MONTHS[wrap(Number(value) - 1, 12)] : String(Number(value)),
        monthLong: value => language === 'en' ? MONTHS_LONG[wrap(Number(value) - 1, 12)] : String(Number(value))
    };

    function normalize(value) {
        const text = String(value || '').trim().toLowerCase();
        if (text.startsWith('zh')) return 'zh';
        if (text.startsWith('en')) return 'en';
        return '';
    }
    /** 系统语言：中文系统用中文，其他语言的系统用英文；读不到时用中文。 */
    function systemLanguage(list) {
        const nav = root && root.navigator;
        const candidates = (list || (nav && nav.languages && nav.languages.length ? nav.languages : [nav && nav.language])).filter(Boolean);
        if (!candidates.length) return 'zh';
        return normalize(candidates[0]) === 'zh' ? 'zh' : 'en';
    }
    /** 没设置过（或值不认识）时按中文：老用户升级后界面不变；新装的正式版会在第一次启动时写入“跟随系统”。 */
    function normalizePreference(value) { const text = String(value || '').trim().toLowerCase(); return PREFERENCES.includes(text) ? text : 'zh'; }
    /** 设置值（'system' / 'zh' / 'en'）对应的实际语言。 */
    function resolve(value, systemList) { const chosen = normalizePreference(value); return chosen === 'system' ? systemLanguage(systemList) : chosen; }
    function setLanguage(value) {
        language = LANGUAGES.includes(value) ? value : 'zh';
        const doc = root && root.document;
        if (doc && doc.documentElement) doc.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
        return language;
    }
    /** 启动时调用一次：传入保存的设置值（可空），返回实际语言。 */
    function init(savedPreference, systemList) { preference = normalizePreference(savedPreference); return setLanguage(resolve(preference, systemList)); }
    function addDictionary(lang, entries) {
        if (!entries || typeof entries !== 'object') return;
        const target = dictionaries[lang] || (dictionaries[lang] = Object.create(null));
        for (const key of Object.keys(entries)) target[key] = entries[key];
    }
    function lookup(text, context) {
        if (language === 'zh') return undefined;
        const dict = dictionaries[language];
        if (!dict) return undefined;
        if (context) { const hit = dict[context + '::' + text]; if (hit !== undefined) return hit; }
        return dict[text];
    }
    function plural(entry, params) {
        if (!entry || typeof entry !== 'object') return entry;
        const count = params ? Number(params.n !== undefined ? params.n : params.count) : NaN;
        return (count === 1 && entry.one !== undefined) ? entry.one : (entry.other !== undefined ? entry.other : entry.one);
    }
    function format(template, params) {
        if (!params) return template;
        return template.replace(/\{(\w+)(?:\|(\w+))?\}/g, (whole, name, kind) => {
            if (!Object.prototype.hasOwnProperty.call(params, name)) return whole;
            const value = params[name];
            if (kind && formatters[kind]) return formatters[kind](value);
            return value === null || value === undefined ? '' : String(value);
        });
    }
    /** 翻译一段界面文字。text 是中文原文；params 填占位符；context 区分同字异义。 */
    function t(text, params, context) {
        const source = text === null || text === undefined ? '' : String(text);
        let template = plural(lookup(source, context), params);
        if (typeof template !== 'string') template = source;
        return format(template, params);
    }
    /** 只查表、不填占位符：查不到返回 undefined。用于判断某句是否已有译文。 */
    function has(text, context) { return language === 'zh' || lookup(String(text), context) !== undefined; }
    const locale = () => language === 'en' ? 'en-US' : 'zh-CN';
    /** 列表连接：中文用顿号，英文用逗号。 */
    const list = items => (items || []).filter(item => item !== null && item !== undefined && item !== '').join(language === 'en' ? ', ' : '、');

    // ---- 静态页面：把 index.html 里写死的中文换成英文（只换整段完全对上的文字，不碰输入框和正文）。 ----
    const ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'alt', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'data-tooltip', 'data-placeholder', 'label'];
    const SKIP = '[data-i18n-skip],[translate="no"],script,style,textarea,[contenteditable="true"],[contenteditable=""]';
    function translateValue(value, context) {
        const raw = String(value), trimmed = raw.trim();
        if (!trimmed || !CJK.test(trimmed)) return raw;
        const hit = plural(lookup(trimmed, context), null);
        return typeof hit === 'string' ? raw.replace(trimmed, hit) : raw;
    }
    function translateDom(node) {
        if (language === 'zh' || !node) return 0;
        let changed = 0;
        const doc = node.ownerDocument || node;
        const contextOf = element => { const holder = element.closest && element.closest('[data-i18n-context]'); return holder ? holder.getAttribute('data-i18n-context') : undefined; };
        const elements = [];
        if (node.nodeType === 1) elements.push(node);
        if (node.querySelectorAll) elements.push(...node.querySelectorAll('*'));
        for (const element of elements) {
            if (element.closest && element.closest(SKIP)) continue;
            const context = contextOf(element);
            for (const name of ATTRIBUTES) {
                if (!element.hasAttribute(name)) continue;
                const before = element.getAttribute(name), after = translateValue(before, context);
                if (after !== before) { element.setAttribute(name, after); changed++; }
            }
            if (element.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(element.type) && element.value) {
                const after = translateValue(element.value, context); if (after !== element.value) { element.value = after; changed++; }
            }
            if (element.tagName === 'TEMPLATE' && element.content) changed += translateDom(element.content);
        }
        const walker = doc.createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */);
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            const parent = text.parentElement;
            if (!parent || (parent.closest && parent.closest(SKIP))) continue;
            const after = translateValue(text.nodeValue, contextOf(parent));
            if (after !== text.nodeValue) { text.nodeValue = after; changed++; }
        }
        return changed;
    }

    // ---- 设置里的“语言”选项：跟随系统 / 简体中文 / English。选中后保存，语言有变化时重新载入界面。 ----
    /** before：插在这个子元素（或选择器）前面；不给或找不到就放在最后。语言不常改，放在设置靠下的位置。 */
    function mountPicker(parent, { storage, reload, onChange, before, document: givenDocument } = {}) {
        const doc = givenDocument || (parent && parent.ownerDocument) || (root && root.document);
        if (!parent || !doc) return null;
        const existing = parent.querySelector && parent.querySelector(':scope > .chronicle-language-picker');
        if (existing) return existing;
        const el = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
        const section = el('section', 'chronicle-language-picker');
        section.setAttribute('aria-label', t('语言'));
        const heading = el('h3', 'chronicle-language-title', t('语言'));
        const hint = el('p', 'chronicle-language-hint', t('切换后界面会重新载入，表格、日记等内容不变。'));
        const group = el('div', 'chronicle-language-options');
        group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', t('语言'));
        const status = el('p', 'chronicle-language-status'); status.setAttribute('role', 'status'); status.hidden = true;
        const systemName = systemLanguage() === 'zh' ? '简体中文' : 'English';
        const options = [
            { id: 'system', label: t('跟随系统'), note: systemName },
            { id: 'zh', label: '简体中文', note: 'Chinese' },
            { id: 'en', label: 'English', note: '英文' }
        ];
        const read = () => { try { return normalizePreference(storage && storage.getItem(STORAGE_KEY)); } catch (_) { return preference; } };
        let current = read();
        const buttons = options.map(option => {
            const button = el('button', 'chronicle-language-option');
            button.type = 'button'; button.setAttribute('role', 'radio'); button.dataset.language = option.id;
            button.append(el('span', 'chronicle-language-label', option.label), el('small', 'chronicle-language-note', option.note));
            button.addEventListener('click', () => choose(option.id));
            button.addEventListener('keydown', event => {
                const index = options.findIndex(item => item.id === option.id);
                const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
                if (!step) return;
                event.preventDefault(); const next = buttons[(index + step + buttons.length) % buttons.length]; next.focus(); next.click();
            });
            return button;
        });
        const paint = () => { for (const button of buttons) { const on = button.dataset.language === current; button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1; button.classList.toggle('is-selected', on); } };
        function choose(id) {
            if (!PREFERENCES.includes(id) || id === current) return;
            const before = current;
            try {
                if (!storage || typeof storage.setItem !== 'function') throw new Error('Storage unavailable');
                storage.setItem(STORAGE_KEY, id);
                if (typeof storage.flush === 'function') storage.flush();
            } catch (_) {
                status.textContent = t('语言设置未能保存，请稍后重试。'); status.hidden = false; status.classList.add('is-error');
                current = before; paint(); return;
            }
            current = id; preference = id; paint();
            const next = resolve(id);
            if (typeof onChange === 'function') { try { onChange(next, id); } catch (_) { /* 通知失败不影响切换 */ } }
            if (next !== language && typeof reload === 'function') reload(next, id);
        }
        group.append(...buttons); paint();
        section.append(heading, hint, group, status);
        const anchors = [].concat(before || []).map(item => typeof item === 'string' ? parent.querySelector(':scope > ' + item) : item);
        const anchor = anchors.find(item => item && item.parentNode === parent);
        if (anchor) parent.insertBefore(section, anchor); else parent.append(section);
        return section;
    }

    return Object.freeze({
        STORAGE_KEY, LANGUAGES, PREFERENCES, t, has, init, resolve, setLanguage, systemLanguage, normalizePreference,
        addDictionary, translateDom, mountPicker, locale, list, formatters,
        get language() { return language; }, get preference() { return preference; },
        isEnglish: () => language === 'en',
        weekday: (index, long) => (long ? formatters.weekdayLong : formatters.weekday)(index),
        month: (number, long) => (long ? formatters.monthLong : formatters.month)(number),
        _dictionary: lang => dictionaries[lang]
    });
});
// Node（主进程、测试）里自动带上英文译文；浏览器里由 i18n-en.js 自己登记。
if (typeof module === 'object' && module.exports && typeof require === 'function') {
    try { module.exports.addDictionary('en', require('./i18n-en.js')); } catch (_) { /* 译文文件缺失时只显示中文 */ }
}
