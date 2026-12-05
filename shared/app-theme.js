/* Device-local appearance. No archive writes, network requests, or polling. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleAppTheme = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // 界面文字的翻译（见 shared/i18n.js）。没有语言模块的环境（如后台同步线程）按中文原文显示。
    const T = (text, params, context) => {
        let translator = typeof globalThis !== 'undefined' ? globalThis.ChronicleI18n : null;
        if (!translator && typeof require === 'function') { try { translator = require('./i18n.js'); } catch (_) { translator = null; } }
        return translator ? translator.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    const KEY = 'chronicleTheme', DEFAULT = 'paper';
    const THEMES = Object.freeze([
        { id: 'paper', name: T('暖纸'), note: T('温润米白'), mode: 'light', paper: '#eeebe5', panel: '#fffdf8', ink: '#302f2b', accent: '#766043' },
        { id: 'sage', name: T('青苔'), note: T('清新浅绿'), mode: 'light', paper: '#e8eeea', panel: '#f8fbf7', ink: '#253a2f', accent: '#416b53' },
        { id: 'porcelain', name: T('月白'), note: T('清透蓝灰'), mode: 'light', paper: '#e9eef3', panel: '#fafcff', ink: '#243446', accent: '#456b93' },
        { id: 'rose', name: T('蔷薇'), note: T('柔和灰粉'), mode: 'light', paper: '#f0e8ea', panel: '#fffafa', ink: '#452e38', accent: '#96586f' },
        { id: 'sand', name: T('麦田'), note: T('安静暖沙'), mode: 'light', paper: '#eee7dc', panel: '#fffaf0', ink: '#403526', accent: '#916a30' },
        { id: 'ink', name: T('夜墨'), note: T('低光深色'), mode: 'dark', paper: '#171d23', panel: '#20272f', ink: '#e9edf0', accent: '#a1c7c0' },
        { id: 'mist', name: T('远山'), note: T('晨雾山水'), mode: 'light', paper: '#e4ece9', panel: '#fbfdfa', ink: '#293d35', accent: '#426d5e', image: 'styles/themes/mist.png' },
        { id: 'dusk', name: T('暮色'), note: T('暮光深蓝'), mode: 'dark', paper: '#171d2b', panel: '#222a3b', ink: '#edf0f7', accent: '#bcb6dd', image: 'styles/themes/dusk.png' }
    ].map(Object.freeze));
    const byId = id => THEMES.find(theme => theme.id === id);
    const legacyTheme = value => ({ paper: 'paper', dark: 'ink', night: 'ink', light: 'porcelain', white: 'porcelain' })[value] || DEFAULT;
    function rgb(hex) { return hex.slice(1).match(/../g).map(value => parseInt(value, 16)); }
    function hex(channels) { return '#' + channels.map(value => Math.round(value).toString(16).padStart(2, '0')).join(''); }
    function luminance(color) { return rgb(color).map(value => { value /= 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0); }
    function contrast(left, right) { const a = luminance(left), b = luminance(right); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); }
    function mix(background, foreground, amount) { const a = rgb(background), b = rgb(foreground); return hex(a.map((value, index) => value * (1 - amount) + b[index] * amount)); }
    function readableBlend(background, foreground, start, minimum) {
        for (let amount = start; amount < 1; amount += .025) { const value = mix(background, foreground, amount); if (contrast(background, value) >= minimum) return value; }
        return foreground;
    }
    function customSurfacePalette(color) {
        if (!/^#[\da-f]{6}$/i.test(color || '')) return null;
        const background = color.toLowerCase();
        const ink = contrast(background, '#000000') >= contrast(background, '#ffffff') ? '#000000' : '#ffffff';
        const muted = readableBlend(background, ink, .65, 4.5);
        const line = readableBlend(background, ink, .25, 3);
        const soft = mix(background, ink, .08);
        return { background, ink, muted, line, soft };
    }
    function applyCustomSurface(card, color) {
        const palette = customSurfacePalette(color); if (!card || !palette) return false;
        card.dataset.customBackground = 'true'; card.style.backgroundColor = palette.background;
        const tokens = {
            '--ink': palette.ink, '--ink-mid': palette.muted, '--ink-soft': palette.muted, '--ink-faint': palette.muted,
            '--text': palette.ink, '--text-primary': palette.ink, '--text-secondary': palette.muted, '--text-muted': palette.muted,
            '--journal-ink': palette.ink, '--journal-muted': palette.muted, '--journal-paper': palette.background, '--journal-line': palette.line,
            '--surface': palette.background, '--surface-alt': palette.soft, '--surface-sunken': palette.soft, '--paper': palette.background,
            '--accent': palette.ink, '--accent-strong': palette.ink, '--accent-soft': palette.soft, '--accent-line': palette.line,
            '--line': palette.line, '--line-strong': palette.line, '--on-accent': palette.background,
            '--journal-pin-ink': palette.ink, '--journal-pin-bg': palette.soft, '--journal-pin-border': palette.line, '--journal-pin-edge': palette.ink
        };
        for (const [name, value] of Object.entries(tokens)) card.style.setProperty(name, value);
        return true;
    }
    function create({ document: doc, storage, key = KEY, legacyKeys = ['journalTheme', 'chronicle.theme'] } = {}) {
        let selected = DEFAULT, lastError = '', mounted = null;
        // CSS custom-property URLs otherwise resolve against the consuming stylesheet.
        const imageURL = image => new URL(image, doc.baseURI).href;
        const read = name => storage?.getItem(name) ?? null;
        const setMessage = () => {
            if (!mounted) return;
            mounted.status.textContent = lastError;
            mounted.status.classList.toggle('is-error', Boolean(lastError));
        };
        function apply() {
            const theme = byId(selected);
            if (doc) {
                const root = doc.documentElement;
                root.dataset.appTheme = theme.id; root.dataset.themeMode = theme.mode;
                root.style.setProperty('--theme-background-image', theme.image ? 'url("' + imageURL(theme.image) + '")' : 'none');
                if (doc.body) delete doc.body.dataset.journalTheme;
                for (const node of mounted?.choices || []) {
                    const active = node.dataset.themeChoice === selected;
                    node.setAttribute('aria-checked', String(active)); node.tabIndex = active ? 0 : -1;
                    node.classList.toggle('is-selected', active);
                }
            }
            setMessage();
        }
        function restore() {
            lastError = '';
            try {
                const saved = read(key);
                if (byId(saved)) selected = saved;
                else {
                    const legacy = legacyKeys.map(read).find(value => value !== null);
                    selected = legacyTheme(legacy);
                }
            } catch (_) { selected = DEFAULT; lastError = T('外观设置暂时无法读取，正在使用默认配色。'); }
            apply(); return selected;
        }
        function select(id) {
            if (!byId(id)) return false;
            let previous;
            try {
                previous = read(key);
                if (!storage || typeof storage.setItem !== 'function') throw new Error('Storage unavailable');
                // Persist before presenting success; some adapters mutate cache before disk I/O.
                storage.setItem(key, id);
            } catch (_) {
                try { if (previous === null) storage?.removeItem?.(key); else if (previous !== undefined) storage?.setItem?.(key, previous); } catch (_) { /* Keep the previous visual selection. */ }
                lastError = T('配色未能保存，已保留原来的外观。请稍后重试。'); setMessage(); return false;
            }
            const changed = selected !== id;
            selected = id; lastError = ''; apply();
            if (changed && doc?.defaultView?.CustomEvent) doc.dispatchEvent(new doc.defaultView.CustomEvent('chronicle-theme-changed', { detail: { theme: id } }));
            return true;
        }
        function mount(parent) {
            if (!parent || !doc) return null;
            if (mounted?.root.isConnected) return mounted.root;
            const el = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
            const root = el('section', 'chronicle-theme-picker'), header = el('div', 'chronicle-theme-heading');
            const heading = el('h3', '', T('整体配色')), hint = el('p', 'chronicle-theme-hint', T('点选即生效，所有板块一起切换。'));
            header.append(heading, hint); root.append(header);
            const grid = el('div', 'chronicle-theme-grid'); grid.setAttribute('role', 'radiogroup'); grid.setAttribute('aria-label', T('整体配色'));
            const choices = THEMES.map(theme => {
                const node = el('button', 'chronicle-theme-choice'); node.type = 'button'; node.dataset.themeChoice = theme.id;
                node.setAttribute('role', 'radio'); node.setAttribute('aria-label', theme.name + ' · ' + theme.note);
                const preview = el('span', 'chronicle-theme-preview'); preview.setAttribute('aria-hidden', 'true');
                for (const token of ['paper', 'panel', 'ink', 'accent']) preview.style.setProperty('--preview-' + token, theme[token]);
                if (theme.image) preview.style.setProperty('--preview-image', 'url("' + imageURL(theme.image) + '")');
                const bar = el('span', 'chronicle-theme-preview-bar'), sheet = el('span', 'chronicle-theme-preview-sheet');
                sheet.append(el('span', 'chronicle-theme-preview-title'), el('span', 'chronicle-theme-preview-line'), el('span', 'chronicle-theme-preview-line short'));
                preview.append(bar, sheet);
                const caption = el('span', 'chronicle-theme-caption'); caption.append(el('span', 'chronicle-theme-name', theme.name), el('span', 'chronicle-theme-note', theme.note));
                const check = el('span', 'chronicle-theme-check', '✓'); check.setAttribute('aria-hidden', 'true');
                node.append(preview, caption, check); node.addEventListener('click', () => select(theme.id)); grid.append(node); return node;
            });
            grid.addEventListener('keydown', event => {
                const current = choices.indexOf(event.target); if (current < 0) return;
                const columns = Math.max(1, (doc.defaultView.getComputedStyle(grid).gridTemplateColumns || '').split(' ').length);
                let next = current;
                if (event.key === 'ArrowRight') next++;
                else if (event.key === 'ArrowLeft') next--;
                else if (event.key === 'ArrowDown') next += columns;
                else if (event.key === 'ArrowUp') next -= columns;
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = choices.length - 1;
                else return;
                event.preventDefault(); next = (next + choices.length) % choices.length;
                if (select(THEMES[next].id)) choices[next].focus();
            });
            const footer = el('div', 'chronicle-theme-footer'), reset = el('button', 'chronicle-theme-reset', T('恢复默认 · 暖纸')); reset.type = 'button'; reset.dataset.themeReset = '';
            reset.addEventListener('click', () => select(DEFAULT));
            footer.append(el('span', 'chronicle-theme-local', T('在此设备上生效')), reset);
            const status = el('p', 'chronicle-theme-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
            root.append(grid, footer, status); parent.prepend(root); mounted = { root, status, choices }; apply(); return root;
        }
        restore();
        return Object.freeze({ current: () => selected, restore, select, mount, getError: () => lastError, applyCustomSurface });
    }
    return Object.freeze({ KEY, DEFAULT, THEMES, legacyTheme, customSurfacePalette, applyCustomSurface, create });
});
