(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryExplorer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const I18N = () => globalThis.ChronicleI18n || require('./i18n.js');
    const T = (text, params, context) => I18N().t(text, params, context);
    function create(options) {
        const cfg = options || {}, Model = root.CalendarSyncModel, Native = root.ChronicleDiaryNative;
        let map = null, host = null, mode = 'statistics', selection = {}, disposed = false;
        const body = entry => Native ? Native.visibleBody(entry.content || '') : entry.content || '';
        const details = entry => Native ? Native.detailsForEntry(entry) : entry.details || {};
        const el = (tag, className, text) => { const n = document.createElement(tag); n.className = className || ''; if (text !== undefined) n.textContent = String(text); return n; };
        const button = (text, fn, className = '') => { const n = el('button', 'journal-tool-button ' + className, text); n.type = 'button'; n.onclick = fn; return n; };
        const entries = () => cfg.getEntries ? cfg.getEntries() : Model.listDiaryEntries(cfg.getDoc());
        const all = () => Model.listAllDiaryEntries ? Model.listAllDiaryEntries(cfg.getDoc()) : Model.listDiaryEntries(cfg.getDoc());
        const save = () => { if (cfg.onSave) cfg.onSave(); render(host, mode, selection); };
        const open = entry => cfg.openEntry && cfg.openEntry(entry.id);
        function empty(text) { host.append(el('p', 'journal-explorer-empty', text)); }
        function title(text, sub) { const head = el('div', 'journal-explorer-heading'); head.append(el('h3', '', text)); if (sub) head.append(el('p', '', sub)); host.append(head); }
        function row(entry, actions = []) {
            const excerpt = root.ChronicleDiaryMarkdown.summary(body(entry), details(entry).format, 110);
            const node = el('article', 'journal-explorer-row'), text = button(entry.title || excerpt.slice(0, 48) || T('无标题日记'), () => open(entry), 'journal-entry-link');
            const info = el('div', 'journal-explorer-entry'); info.append(el('small', '', entry.date || ''), text, el('p', '', excerpt));
            node.append(info);
            const actionsNode = el('div', 'journal-explorer-actions'); actions.forEach(action => actionsNode.append(button(action.name, action.run, action.danger ? 'danger' : '')));
            if (actions.length) node.append(actionsNode); host.append(node);
            // 右键（手机上长按）菜单与行内按钮相同（打开 + 各项操作）。
            if (cfg.contextMenu && root.ChronicleContextMenu && actions.length) root.ChronicleContextMenu.bind(node, () => [{ label: T('打开'), action: () => open(entry) }, '-', ...actions.map(action => ({ label: action.name, danger: action.danger, action: action.run }))], { label: T('日记操作'), title: () => entry.title || entry.date || T('日记', null, 'entry') });
        }
        function stats() {
            const list = entries().filter(entry => !root.ChronicleDiaryEvents?.isEvent(entry)), years = [...new Set(list.map(e => Number(String(e.date).split('-')[0])).filter(Number.isFinite))].sort((a, b) => b - a);
            if (!years.length) years.push(new Date().getFullYear());
            if (!years.includes(Number(selection.year))) selection.year = years[0];
            title(T('年度回顾'), T('这一年写了多少、写在哪些日子。'));
            const picker = el('select', 'journal-year-picker'); picker.setAttribute('aria-label', T('统计年份'));
            years.forEach(year => { const option = el('option', '', T('{year} 年', { year })); option.value = year; picker.append(option); });
            picker.value = selection.year; picker.onchange = () => { selection.year = Number(picker.value); render(host, mode, selection); }; host.append(picker);
            const records = list.filter(e => Number(String(e.date).split('-')[0]) === Number(selection.year));
            const days = new Set(records.map(e => e.date)), monthly = Array(12).fill(0);
            records.forEach(e => { const month = Number(e.date.split('-')[1]); if (month >= 1 && month <= 12) monthly[month - 1]++; });
            const words = records.reduce((sum, entry) => sum + [...body(entry)].filter(c => /[\p{L}\p{N}]/u.test(c)).length, 0);
            const counts = el('div', 'journal-stat-cards');
            [[records.length, T('篇日记', { n: records.length })], [days.size, T('天写了日记', { n: days.size })], [words.toLocaleString(I18N().locale()), T('个字', { n: words })]].forEach(([n, label]) => { const card = el('div', 'journal-stat-card'); card.append(el('strong', '', n), el('span', '', label)); counts.append(card); }); host.append(counts);
            const bars = el('div', 'journal-month-bars'); const peak = Math.max(1, ...monthly), monthUnit = T('月', null, 'month-unit');
            monthly.forEach((n, index) => { const column = el('div', 'journal-month-column'); column.title = T('{m|month}月：{n}篇', { m: index + 1, n }); const bar = el('div', 'journal-month-bar'); bar.style.height = (n ? Math.max(3, n / peak * 120) : 2) + 'px'; const label = el('span', 'journal-month-label', I18N().month(index + 1)); if (monthUnit) label.append(el('span', 'journal-month-unit', monthUnit)); column.append(el('small', '', n ? n : ''), bar, label); bars.append(column); }); host.append(bars);
            const moods = new Map(); records.forEach(e => { if (e.mood) moods.set(e.mood, (moods.get(e.mood) || 0) + 1); });
            if (moods.size) { const line = el('p', 'journal-mood-summary', T('心情：{list}', { list: [...moods].sort((a, b) => b[1] - a[1]).map(([m, n]) => T('{mood} {n} 篇', { mood: globalThis.ChronicleMoodPicker?.label ? globalThis.ChronicleMoodPicker.label(m) : m, n })).join(' · ') })); host.append(line); }
        }
        function gallery() {
            title(T('图库与附件'), T('打开原文件，或返回它所属的日记。'));
            const seen = new Set(), grid = el('div', 'journal-media-grid'); let count = 0;
            entries().forEach(entry => {
                const attachments = (entry.attachments || []).slice();
                (entry.images || []).forEach(id => { if (!attachments.some(a => a.id === id)) attachments.push({ id, kind: 'image', name: T('图片') }); });
                attachments.forEach(asset => {
                    if (seen.has(asset.id)) return; seen.add(asset.id); count++;
                    const tile = el('div', 'journal-media-tile');
                    if (asset.kind === 'image') {
                        const image = el('img'); image.alt = asset.name || T('日记图片'); image.loading = 'lazy'; tile.append(image);
                        const media = cfg.getMedia && cfg.getMedia();
                        if (media) Promise.resolve(media.urlForAttachment ? media.urlForAttachment(asset, { preview: true }) : media.thumbUrlFor(asset.id)).then(url => { if (url && image.isConnected) image.src = url; }).catch(() => {});
                    } else tile.append(el('div', 'journal-file-icon', asset.kind === 'audio' ? T('音频') : asset.kind === 'video' ? T('视频') : T('附件')));
                    tile.append(button(asset.kind === 'image' ? T('查看原图') : asset.name || T('查看附件'), () => cfg.openAttachment ? cfg.openAttachment(asset) : open(entry)), button(entry.date || T('查看日记'), () => open(entry), 'secondary'));
                    grid.append(tile);
                });
            });
            if (count) host.append(grid); else empty(T('还没有附件。写日记时可以添加图片、视频或录音。'));
        }
        function photoCalendar() {
            const list = entries(), now = new Date();
            const month = selection.month || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            title(T('照片日历'), T('按拍照记录的日记日期浏览，点日期打开那天的日记。'));
            const picker = el('input', 'journal-year-picker'); picker.type = 'month'; picker.value = month;
            picker.setAttribute('aria-label', T('照片日历月份')); picker.onchange = () => render(host, mode, { month: picker.value }); host.append(picker);
            const [year, number] = month.split('-').map(Number), grid = el('div', 'journal-photo-calendar');
            for (let weekday = 0; weekday < 7; weekday++) grid.append(el('span', 'journal-photo-weekday', I18N().weekday(weekday)));
            const offset = new Date(year, number - 1, 1).getDay();
            for (let n = 0; n < offset; n++) grid.append(el('div', 'journal-photo-day empty'));
            for (let day = 1; day <= new Date(year, number, 0).getDate(); day++) {
                const key = `${year}-${number}-${day}`, records = list.filter(e => e.date.split('-').map(Number).join('-') === key);
                const tile = el('button', 'journal-photo-day'); tile.type = 'button'; tile.append(el('span', '', day));
                const match = records.map(entry => ({ entry, asset: (entry.attachments || []).find(a => a.kind === 'image') || (entry.images?.length ? { id: entry.images[0], kind: 'image' } : null) })).find(item => item.asset);
                if (match) {
                    const image = el('img'); image.alt = T('{y}-{m}-{d}的照片', { y: year, m: number, d: day }); tile.append(image);
                    const media = cfg.getMedia && cfg.getMedia();
                    if (media) Promise.resolve(media.urlForAttachment ? media.urlForAttachment(match.asset, { preview: true }) : media.thumbUrlFor(match.asset.id)).then(url => { if (url && image.isConnected) image.src = url; }).catch(() => {});
                    tile.onclick = () => open(match.entry);
                } else if (records.length) { tile.append(el('small', '', T('{n}篇', { n: records.length }))); tile.onclick = () => open(records[0]); }
                else tile.disabled = true;
                grid.append(tile);
            }
            host.append(grid);
        }
        function places() {
            const place = entry => details(entry).event?.kind === 'location' ? details(entry).event.location : details(entry).location;
            const records = entries().filter(e => { const p = place(e); return p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180; });
            title(T('足迹'), T('{n} 篇日记记录了位置。地图只在你选择加载时连接地图服务。', { n: records.length }));
            if (!records.length) return empty(T('还没有位置信息。授权自动记录，或在日记中手动填写地点和坐标。'));
            const simple = cfg.getSetting && cfg.getSetting('journalMapMode') === 'simple';
            const modes = el('div', 'journal-explorer-actions');
            [['simple', T('简洁列表')], ['detailed', T('详细地图')]].forEach(([value, label]) => {
                const control = button(label, () => { cfg.setSetting?.('journalMapMode', value); render(host, mode, selection); });
                control.setAttribute('aria-pressed', String(simple === (value === 'simple'))); modes.append(control);
            }); host.append(modes);
            const container = el('div', 'journal-map'); if (!simple) host.append(container);
            const draw = () => {
                if (!root.L) { container.textContent = T('地图组件尚未加载，仍可从下方查看地点记录。'); return; }
                container.replaceChildren();
                map = root.L.map(container, { preferCanvas: true });
                root.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>'
                }).addTo(map);
                const points = [];
                records.forEach(entry => { const p = place(entry), point = [p.latitude, p.longitude]; points.push(point);
                    const info = el('div'); info.append(el('strong', '', p.address || entry.date), el('p', '', entry.date), button(T('查看日记'), () => open(entry)));
                    root.L.circleMarker(point, { radius: 5, color: '#3e6b61', fillOpacity: .7 }).addTo(map).bindPopup(info);
                });
                map.fitBounds(points, { padding: [20, 20], maxZoom: 14 });
                requestAnimationFrame(() => map && map.invalidateSize());
            };
            const allowed = cfg.getSetting && cfg.getSetting('journalMapAllowed') === 'true';
            if (!simple && allowed) draw();
            else if (!simple) { container.classList.add('journal-map-consent'); container.append(el('p', '', T('加载 OpenStreetMap 查看记录过的地点。')), button(T('加载地图'), () => { if (cfg.setSetting) cfg.setSetting('journalMapAllowed', 'true'); container.classList.remove('journal-map-consent'); draw(); })); }
            records.forEach(entry => { const line = el('div', 'journal-place-row'); line.append(button(place(entry).address || T('已记录坐标'), () => open(entry)), el('small', '', entry.date)); host.append(line); });
        }
        function specialList() {
            let records;
            if (mode === 'trash') records = all().filter(e => details(e).trashedAt && !details(e).revisionOf);
            else if (mode === 'hidden') records = all().filter(e => details(e).hidden && !details(e).trashedAt && !details(e).revisionOf);
            else if (mode === 'templates') records = Model.listTemplates(cfg.getDoc());
            else if (mode === 'history') records = Model.listDiaryRevisions(cfg.getDoc(), selection.entryId);
            else records = cfg.getDrafts ? cfg.getDrafts() : Model.listDrafts(cfg.getDoc());
            title({ trash: T('回收站'), hidden: T('隐藏日记'), templates: T('日记模板'), history: T('编辑历史'), drafts: T('草稿箱') }[mode],
                mode === 'trash' ? T('可恢复日记，或选择永久删除。') : mode === 'drafts' ? T('尚未提交的本机草稿。') : '');
            if (!records.length) return empty(T('这里暂时没有记录。'));
            // 清空回收站：二次确认后逐篇永久删除（连同编辑历史），删除记录会同步到其他设备。
            if (mode === 'trash') { const bar = el('div', 'journal-explorer-bulk'); bar.append(button(T('清空回收站'), () => {
                if (!confirm(T('清空回收站？其中 {n} 篇日记及其编辑历史会被永久删除，无法恢复，其他设备同步后也会删除。', { n: records.length }))) return;
                records.forEach(entry => Model.permanentlyDeleteDiaryEntry(cfg.getDoc(), entry.id)); save();
            }, 'danger')); host.append(bar); }
            records.forEach(entry => {
                const actions = [];
                if (mode === 'trash') {
                    actions.push({ name: T('恢复'), run: () => { Model.restoreDiaryEntry(cfg.getDoc(), entry.id); save(); } });
                    actions.push({ name: T('永久删除'), danger: true, run: () => { if (confirm(T('永久删除这篇日记及其全部编辑历史？删除后无法恢复，其他设备同步后也会删除。'))) { Model.permanentlyDeleteDiaryEntry(cfg.getDoc(), entry.id); save(); } } });
                } else if (mode === 'hidden') actions.push({ name: T('取消隐藏'), run: () => { Model.saveDiaryEntry(cfg.getDoc(), { ...entry, details: { hidden: false } }); save(); } });
                else if (mode === 'templates') actions.push({ name: T('使用模板'), run: () => cfg.composeFromTemplate && cfg.composeFromTemplate(entry) }, { name: T('删除模板'), run: () => { Model.trashDiaryEntry(cfg.getDoc(), entry.id); save(); } });
                else if (mode === 'history') actions.push({ name: T('恢复此版本'), run: () => { if (confirm(T('恢复此版本？当前已保存版本也会保留在编辑历史中。'))) { Model.restoreDiaryRevision(cfg.getDoc(), entry.id); save(); if (cfg.openEntry) cfg.openEntry(selection.entryId); } } });
                else actions.push({ name: T('继续编辑'), run: () => cfg.resumeDraft && cfg.resumeDraft(entry) }, { name: T('丢弃草稿'), run: () => { if (cfg.removeDraft) cfg.removeDraft(entry.id); render(host, mode, selection); } });
                row(entry, actions);
            });
        }
        function render(target, nextMode, opts = {}) {
            if (!target || disposed) return;
            if (map) { map.remove(); map = null; }
            host = target; mode = nextMode; selection = opts; host.classList.add('journal-explorer'); host.replaceChildren();
            if (mode === 'statistics') stats(); else if (mode === 'gallery') gallery(); else if (mode === 'map') places(); else if (mode === 'photo-calendar') photoCalendar(); else specialList();
        }
        function random() {
            const list = entries(); if (!list.length) return null;
            const bytes = new Uint32Array(1); root.crypto.getRandomValues(bytes);
            const entry = list[bytes[0] % list.length]; open(entry); return entry.id;
        }
        return { render, random, refresh: () => host && render(host, mode, selection), dispose: () => { disposed = true; if (map) map.remove(); map = null; } };
    }
    return { create };
});
