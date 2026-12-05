/**
 * 电脑端日记本
 *
 * 日记存在同步文档的 diary 字段里，和日历数据共用一套合并机制，所以多端实时同步。
 * 图片不进 JSON：按内容哈希单独存成文件、单独同步，见 shared/media-store.js。
 */

// 同步文档的内存副本。sync-desktop.js 启动后会把真正的文档接进来，
// 在那之前先用本地存的，保证没开同步时日记也能正常用。
let diaryDoc = null;
let diaryMedia = null;

let diaryFilter = { keyword: '', category: '', tag: '', date: '' };
let diaryEditing = { id: null, images: [], tags: [], originalContent: '' };
let diarySearchTimer = null;
const DIARY_UNCATEGORIZED_FILTER = '__chronicle_uncategorized__';
const DIARY_MEMORY_STATE_KEY = 'diaryOnThisDayState';

function unpackDiarySource(content) {
    if (window.ChronicleDiaryNative) return window.ChronicleDiaryNative.unpackContent(content);
    return window.ChronicleDiarySource ? window.ChronicleDiarySource.unpack(content)
        : { body: String(content || ''), source: null, capsule: '' };
}

// 旧导入面板不再展示；原始封存仍留在数据中，日记使用统一原生字段。
function renderDiarySourceInfo() {
    const old = document.getElementById('diarySourceDetails');
    if (old) old.remove();
}

/** 今天的日期键，格式与日历一致（不补零） */
function todayDateKey() {
    const now = new Date();
    return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function dateKeyToInputValue(key) {
    const parts = String(key || '').split('-');
    if (parts.length < 3) return '';
    return `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`;
}

function inputValueToDateKey(value) {
    const parts = String(value || '').split('-');
    if (parts.length < 3) return todayDateKey();
    return `${Number(parts[0])}-${Number(parts[1])}-${Number(parts[2])}`;
}

/** 只统一查看时的日期比较，不重写导入数据中的原日期格式。 */
function canonicalDiaryDate(value) {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value || ''));
    if (!match) return '';
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
    return `${year}-${month}-${day}`;
}

function formatDiaryDate(key) {
    const parts = String(key || '').split('-');
    if (parts.length < 3) return key || '';
    const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    const values = { y: parts[0], m: Number(parts[1]), d: Number(parts[2]), w: date.getDay() };
    // 今年的日期省略年份，读起来更轻；往年保留年份。
    return Number(parts[0]) === new Date().getFullYear() ? T('{m|month}月{d}日 周{w|weekday}', values) : T('{y}年{m|month}月{d}日 周{w|weekday}', values);
}

const diaryPage = { query: '', limit: 60, start: 0 };
let diaryDateNavigation = null, diaryBrowsingCache = null;
function ensureDiaryDateNavigation() {
    if (diaryDateNavigation || !window.ChronicleDiaryDates) return diaryDateNavigation;
    const host = document.createElement('div'); host.id = 'diaryDateNavigation';
    document.getElementById('diarySearch').insertAdjacentElement('afterend', host);
    diaryDateNavigation = window.ChronicleDiaryDates.create({ host, mobile: false,
        onSelect() { const hadDateFilter = Boolean(diaryFilter.date); diaryFilter.date = ''; if(window.ChronicleJournalDesktop?.getView()!=='list'){window.ChronicleJournalDesktop?.setView('list');return;} renderDiaryList({ navigationOnly: !hadDateFilter }); },
        onClear() { if(window.ChronicleJournalDesktop?.getView()!=='list'){window.ChronicleJournalDesktop?.setView('list');return;} renderDiaryList({ navigationOnly: true }); } });
    return diaryDateNavigation;
}
function renderDiaryWindow() {
    const cached = diaryBrowsingCache, navigation = ensureDiaryDateNavigation();
    if (!cached || !navigation) return;
    const selected = navigation.selected;
    window.ChronicleDiaryDates.renderWindow({ host: document.getElementById('diaryList'), index: navigation.index, entries: cached.matched, selected, page: diaryPage,
        queryKey: JSON.stringify([cached.queryKey, selected]), size: 60, filtered: cached.filtered,
        createCard: entry => createDiaryCard(entry, cached.categoryName), rerender: () => renderDiaryList({ navigationOnly: true }),
        // 搜索时日历格子也一起找过了（有结果的话上面会出现“日历 N”），都没有就明说。
        emptyText: String(diaryFilter.keyword || '').trim() ? T('日记里没有找到“{keyword}”。', { keyword: String(diaryFilter.keyword).trim() }) : cached.all.length ? T('没有符合条件的日记') : T('还没有日记，点右上角「写日记」开始吧') });
}
function visibleDiaryBody(content) {
    return window.ChronicleDiaryNative ? window.ChronicleDiaryNative.visibleBody(content) : unpackDiarySource(content).body;
}

// ---------------------------------------------------------------
// 文档存取
// ---------------------------------------------------------------
function loadDiaryDoc() {
    if (diaryDoc) return diaryDoc;

    const Model = window.CalendarSyncModel;
    try {
        const stored = typeof appStorage.getDocument === 'function' ? appStorage.getDocument('syncDoc') : undefined;
        if (stored !== undefined) diaryDoc = stored ? Model.normalizeDoc(stored) : Model.createEmptyDoc();
        else { const raw = appStorage.getItem('syncDoc'); diaryDoc = raw ? Model.normalizeDoc(JSON.parse(raw)) : Model.createEmptyDoc(); }
    } catch (error) {
        diaryDoc = Model.createEmptyDoc();
    }
    return diaryDoc;
}

/** 同步引擎拿到新文档后调用，保证日记界面看到的是合并后的最新内容 */
function setDiaryDoc(doc, options = {}) {
    diaryDoc = doc;
    diaryBrowsingCache = null;
    if (options.render !== false && isDiaryOpen()) renderDiaryList();
    if (options.render !== false && window.activeWorkspace === 'calendar') renderCalendar();
    if (options.render !== false && window.activeWorkspace === 'review') window.refreshChronicleWorkspace?.();
    if (options.prefetch !== false) prefetchDiaryImages();
}

function saveDiaryDoc() {
    if (typeof appStorage.setDocument === 'function') appStorage.setDocument('syncDoc', diaryDoc);
    else appStorage.setItem('syncDoc', JSON.stringify(diaryDoc));
    // 通知同步引擎：日记变了，尽快推上去
    if (window.calendarSyncEngine) window.calendarSyncEngine.notifyLocalChange();
}

/**
 * 旧日记换成新写法（2.45）：以前单独挂在附件里、或为了插图改成 Markdown 的日记，换成图片直接在正文里。
 * 由同步模块在第一次同步成功后调用（没开同步时启动即调用），基于最新数据；正在编辑的那篇这次跳过。
 * 旧版本进“编辑历史”，可以恢复。返回换好的篇数。
 */
function convertOldDiaryImages() {
    const Images = window.ChronicleDiaryImages, Native = window.ChronicleDiaryNative, Model = window.CalendarSyncModel;
    if (!Images || !Images.convertOldImages || !Native || !Model) return 0;
    const doc = loadDiaryDoc();
    const result = Images.convertOldImages(doc, { Model, Native, skip: [diaryEditing.id, diaryEditing.savedEntryId] });
    if (result.failed.length) console.error('有 ' + result.failed.length + ' 篇旧日记没能换成新写法，已原样保留');
    if (!result.converted.length) return 0;
    saveDiaryDoc();
    setDiaryDoc(doc, { prefetch: false });
    return result.converted.length;
}
window.convertOldDiaryImages = convertOldDiaryImages;

function diaryEntries() {
    return window.CalendarSyncModel.listDiaryEntries(loadDiaryDoc());
}

// ---------------------------------------------------------------
// 日记本主界面
// ---------------------------------------------------------------
function isDiaryOpen() {
    const overlay = document.getElementById('diaryOverlay');
    return Boolean(overlay && !overlay.hidden && window.activeWorkspace === 'journal');
}

function openDiary() {
    if (window.switchWorkspace) window.switchWorkspace('journal');
    renderDiaryList();
    prefetchDiaryImages();
}

function closeDiary() {
    if (window.switchWorkspace) window.switchWorkspace('calendar');
}

function clearDiaryDateFilter() {
    diaryFilter.date = '';
    renderDiaryList();
}

function onDiarySearchInput() {
    clearTimeout(diarySearchTimer);
    diarySearchTimer = setTimeout(() => {
        diaryFilter.keyword = document.getElementById('diarySearch').value.trim();
        renderDiaryList();
    }, 180);
}

function setDiaryCategoryFilter(id) {
    diaryFilter.category = diaryFilter.category === id ? '' : id;
    renderDiaryList();
}

function setDiaryTagFilter(name) {
    diaryFilter.tag = diaryFilter.tag === name ? '' : name;
    renderDiaryList();
}

function renderDiaryList(options = {}) {
    // 正在阅读的那篇跟着更新（编辑保存、同步过来的修改）；被删了就关掉。
    diaryReader?.refresh();
    if (options.navigationOnly && diaryBrowsingCache && diaryDateNavigation) { renderDiaryWindow(); return; }
    if (window.ChronicleJournalDesktop && window.ChronicleJournalDesktop.renderAlternate()) return;
    const Model = window.CalendarSyncModel;
    const doc = loadDiaryDoc();
    const all = Model.listDiaryEntries(doc);
    window.ChronicleJournalDesktop?.prepareCards(all);
    const categories = Model.listDiaryCategories(doc);
    const categoryName = {};
    categories.forEach((c) => { categoryName[c.id] = c.name; });

    renderDiaryFilters(categories, Model.listDiaryTags(doc));
    renderOnThisDay(all, categoryName);

    const list = document.getElementById('diaryList');
    const searchable = String(diaryFilter.keyword ?? '').trim()
        ? all.map((entry) => ({ ...entry, content: visibleDiaryBody(entry.content) })) : all;
    const uncategorized = diaryFilter.category === DIARY_UNCATEGORIZED_FILTER;
    const activeCategoryIds = new Set(categories.map((category) => category.id));
    const query = uncategorized ? { ...diaryFilter, category: '' } : diaryFilter;
    const matched = Model.searchDiary(searchable, query).filter((entry) =>
        (!diaryFilter.date || canonicalDiaryDate(entry.date) === diaryFilter.date) &&
        (!uncategorized || !entry.category || !activeCategoryIds.has(entry.category)) &&
        (!window.ChronicleJournalDesktop || window.ChronicleJournalDesktop.matchesRecordKind(entry)));
    const dateLabel = document.getElementById('diaryDateFilterLabel');
    const dateClear = document.getElementById('diaryDateFilterClear');
    if (dateLabel) { dateLabel.hidden = !diaryFilter.date; dateLabel.textContent = diaryFilter.date ? formatDiaryDate(diaryFilter.date) : ''; }
    if (dateClear) dateClear.hidden = !diaryFilter.date;

    const eventCount = all.filter(entry => entry.details?.recordKind === 'event').length;
    document.getElementById('diaryCount').textContent = eventCount
        ? T('{n} 篇日记', { n: all.length - eventCount }) + ' · ' + T('{n} 条事件', { n: eventCount }) + (matched.length === all.length ? '' : ' · ' + T('显示 {n} 条', { n: matched.length }))
        : matched.length === all.length ? T('共 {n} 篇', { n: all.length }) : T('筛选出 {n} 篇 / 共 {total} 篇', { n: matched.length, total: all.length });

    const queryKey = JSON.stringify([diaryFilter.keyword,diaryFilter.category,diaryFilter.tag,diaryFilter.date,appStorage.getItem('journalRecordKind')]);
    const navigation = ensureDiaryDateNavigation();
    if (navigation) {
        const filtered = Boolean(diaryFilter.keyword || diaryFilter.category || diaryFilter.tag || diaryFilter.date);
        navigation.setEntries(matched, { filtered });
        diaryBrowsingCache = { all, matched, categoryName, queryKey, filtered };
        renderDiaryWindow();
    }

}

function createDiaryCard(entry, categoryName) {
    const card = document.createElement('div');
    card.className = 'diary-card';
    const entryId = entry.id;
    card.onclick = () => openDiaryEntry(entryId);

    // 标题在前，日期、时间、心情和类别合成一行信息。
    if (entry.title) {
        const title = document.createElement('div');
        title.className = 'diary-card-title';
        title.textContent = entry.title;
        card.appendChild(title);
    }

    const head = document.createElement('div');
    head.className = 'diary-card-head';

    const date = document.createElement('span');
    date.className = 'diary-card-date';
    date.textContent = formatDiaryDate(entry.date);
    head.appendChild(date);
    const calendarName = window.ChronicleDiaryDates?.originLabel(entry, loadDiaryDoc());
    if (calendarName) { const origin = document.createElement('span'); origin.className = 'diary-calendar-origin'; origin.textContent = T('来自日历 · {name}', { name: calendarName }); head.append(origin); }

    if (entry.category && categoryName[entry.category]) {
        const badge = document.createElement('span');
        badge.className = 'diary-card-category';
        badge.textContent = categoryName[entry.category];
        head.appendChild(badge);
    }
    card.appendChild(head);

    // 卡片上的正文只显示文字；图片（正文里的在前、只在附件里的在后）统一排在下方的小图里，每张只出现一次。
    const body = visibleDiaryBody(entry.content);
    if (body) {
        const preview = document.createElement('div');
        preview.className = 'diary-card-preview';
        window.ChronicleDiaryMarkdown.render(preview, body, { format: (entry.details || window.ChronicleDiaryNative.detailsForEntry(entry)).format, attachments: diaryAttachmentList(entry), compact: true, maxChars: 520, inlineImages: false });
        if (preview.textContent.trim()) card.appendChild(preview);
    }

    const imageIds = window.ChronicleDiaryImages ? window.ChronicleDiaryImages.cardImages(entry, body) : (entry.images || []);
    if (imageIds.length > 0) {
        const strip = document.createElement('div');
        strip.className = 'diary-card-images';
        imageIds.slice(0, 4).forEach((id) => {
            const img = document.createElement('img');
            img.alt = T('日记图片');
            attachDiaryImage(img, id);
            // 点小图看原图；卡片其余位置仍是打开这篇日记。
            img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', T('查看原图'));
            const view = (event) => { event.stopPropagation(); openDiaryCardImage(entry, id); };
            img.onclick = view;
            img.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); view(event); } };
            strip.appendChild(img);
        });
        if (imageIds.length > 4) {
            const more = document.createElement('span');
            more.className = 'diary-card-more';
            more.textContent = `+${imageIds.length - 4}`;
            strip.appendChild(more);
        }
        card.appendChild(strip);
    }

    if (entry.tags && entry.tags.length > 0) {
        const tags = document.createElement('div');
        tags.className = 'diary-card-tags';
        entry.tags.forEach((tag) => {
            const chip = document.createElement('span');
            chip.className = 'diary-tag-chip';
            chip.textContent = '#' + tag;
            tags.appendChild(chip);
        });
        card.appendChild(tags);
    }

    if (window.ChronicleJournalDesktop) window.ChronicleJournalDesktop.decorateCard(card, entry);
    window.ChronicleContextMenu?.bind(card, () => diaryCardMenu(entryId), { label: T('日记操作') });
    return card;
}

// 日记卡片右键：打开、置顶、隐藏、复制正文、移入回收站。日记锁定时不提供菜单。
function diaryCardMenu(entryId) {
    if (document.body.classList.contains('journal-locked')) return null;
    const Model = window.CalendarSyncModel, entry = Model.listDiaryEntries(loadDiaryDoc(), { includeHidden: true }).find(item => item.id === entryId);
    if (!entry) return null;
    const details = entry.details || {}, update = patch => { Model.saveDiaryEntry(loadDiaryDoc(), { ...entry, details: patch }); saveDiaryDoc(); renderDiaryList(); renderCalendar(); };
    const text = window.ChronicleDiaryNative?.visibleBody ? window.ChronicleDiaryNative.visibleBody(entry.content) : entry.content;
    return [
        { label: T('打开'), action: () => openDiaryEntry(entryId) },
        { label: T('编辑'), action: () => openDiaryEditor(entryId) },
        { label: details.pinnedAt ? T('取消置顶') : T('置顶'), action: () => update({ pinnedAt: details.pinnedAt ? 0 : Date.now() }) },
        { label: details.hidden ? T('取消隐藏') : T('隐藏'), hint: details.hidden ? '' : T('只在“隐藏日记”里显示'), action: () => update({ hidden: !details.hidden }) },
        { label: T('复制正文'), disabled: !String(text || '').trim(), action: () => navigator.clipboard?.writeText(String(text || '')) },
        '-',
        { label: T('移入回收站'), danger: true, action: () => {
            if (!confirm(T('将这篇日记移入回收站？之后可以恢复。'))) return;
            if (diaryEditing.id === entryId) closeDiaryEditor();
            (Model.trashDiaryEntry || Model.deleteDiaryEntry)(loadDiaryDoc(), entryId);
            saveDiaryDoc(); renderDiaryList(); renderCalendar();
        } }
    ];
}

function renderDiaryFilters(categories, tags) {
    const categoryHost = document.getElementById('diaryCategoryChips');
    categoryHost.innerHTML = '';

    const allChip = document.createElement('button');
    allChip.className = 'diary-chip' + (diaryFilter.category ? '' : ' active');
    allChip.textContent = T('全部');
    allChip.onclick = () => { diaryFilter.category = ''; renderDiaryList(); };
    categoryHost.appendChild(allChip);

    const uncategorizedChip = document.createElement('button');
    uncategorizedChip.type = 'button';
    uncategorizedChip.className = 'diary-chip' + (diaryFilter.category === DIARY_UNCATEGORIZED_FILTER ? ' active' : '');
    uncategorizedChip.textContent = T('未分类');
    uncategorizedChip.setAttribute('aria-pressed', String(diaryFilter.category === DIARY_UNCATEGORIZED_FILTER));
    uncategorizedChip.onclick = () => setDiaryCategoryFilter(DIARY_UNCATEGORIZED_FILTER);
    categoryHost.appendChild(uncategorizedChip);

    categories.forEach((category) => {
        const chip = document.createElement('button');
        chip.className = 'diary-chip' + (diaryFilter.category === category.id ? ' active' : '');
        chip.textContent = category.name;
        chip.onclick = () => setDiaryCategoryFilter(category.id);
        chip.oncontextmenu = (event) => {
            event.preventDefault();
            if (confirm(T('删除类别「{name}」？属于它的日记会变成未分类。', { name: category.name }))) {
                window.CalendarSyncModel.deleteDiaryCategory(loadDiaryDoc(), category.id);
                if (diaryFilter.category === category.id) diaryFilter.category = '';
                saveDiaryDoc();
                renderDiaryList();
            }
        };
        chip.title = T('右键可删除');
        categoryHost.appendChild(chip);
    });

    const tagHost = document.getElementById('diaryTagChips');
    tagHost.innerHTML = '';
    if (tags.length === 0) {
        const hint = document.createElement('span');
        hint.className = 'diary-hint';
        hint.textContent = T('写日记时加的标签会出现在这里');
        tagHost.appendChild(hint);
        return;
    }
    tags.forEach((tag) => {
        const chip = document.createElement('button');
        chip.className = 'diary-chip' + (diaryFilter.tag === tag ? ' active' : '');
        chip.textContent = '#' + tag;
        chip.onclick = () => setDiaryTagFilter(tag);
        chip.oncontextmenu = (event) => {
            event.preventDefault();
            if (confirm(T('删除标签「{name}」？所有日记上的这个标签都会被移除。', { name: tag }))) {
                window.CalendarSyncModel.deleteDiaryTag(loadDiaryDoc(), tag);
                if (diaryFilter.tag === tag) diaryFilter.tag = '';
                saveDiaryDoc();
                renderDiaryList();
            }
        };
        chip.title = T('右键可删除');
        tagHost.appendChild(chip);
    });
}

/** 那年今日：往年同一天写的日记 */
function renderOnThisDay(entries, categoryName) {
    entries = entries.filter(entry => entry.details?.recordKind !== 'event');
    const host = document.getElementById('diaryOnThisDay');
    const found = window.CalendarSyncModel.findOnThisDay(entries);
    const savedState = appStorage.getItem(DIARY_MEMORY_STATE_KEY);
    const state = ['collapsed', 'expanded', 'hidden'].includes(savedState) ? savedState : 'collapsed';
    const setState = (next) => {
        appStorage.setItem(DIARY_MEMORY_STATE_KEY, next);
        renderOnThisDay(diaryEntries());
    };
    let reopen = document.getElementById('diaryOnThisDayShowBtn');
    if (!reopen) {
        reopen = document.createElement('button');
        reopen.id = 'diaryOnThisDayShowBtn';
        reopen.type = 'button';
        reopen.className = 'diary-history-button';
        reopen.textContent = T('那年今日');
        const sidebar = document.querySelector('#diaryOverlay .diary-sidebar');
        if (sidebar) sidebar.insertBefore(reopen, document.getElementById('journalViewTools'));
    }
    reopen.hidden = found.length === 0;
    reopen.setAttribute('aria-controls', 'diaryOnThisDay');
    reopen.setAttribute('aria-expanded', String(found.length > 0 && state === 'expanded'));
    reopen.setAttribute('aria-pressed', String(state !== 'hidden'));
    reopen.title = state === 'hidden' ? T('开启那年今日') : T('关闭那年今日');
    reopen.onclick = () => setState(state === 'hidden' ? 'expanded' : 'hidden');

    host.innerHTML = '';
    if (found.length === 0 || state === 'hidden') {
        host.style.display = 'none';
        return;
    }
    host.style.display = 'block';
    const header = document.createElement('div');
    header.className = 'diary-memory-header';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'diary-memory-toggle';
    toggle.setAttribute('aria-expanded', String(state === 'expanded'));
    toggle.setAttribute('aria-controls', 'diaryMemoryList');
    toggle.textContent = T('那年今日 · {n} 篇', { n: found.length });
    const action = document.createElement('span');
    action.className = 'diary-memory-action';
    action.textContent = state === 'expanded' ? T('收起') : T('展开');
    toggle.appendChild(action);
    toggle.onclick = () => setState(state === 'expanded' ? 'collapsed' : 'expanded');
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'diary-memory-close';
    close.textContent = '×'; close.setAttribute('aria-label', T('关闭那年今日'));
    close.title = T('关闭后可从侧栏重新打开');
    close.onclick = () => setState('hidden');
    header.append(toggle, close);
    const list = document.createElement('div');
    list.id = 'diaryMemoryList'; list.className = 'diary-memory-list';
    list.hidden = state !== 'expanded';
    host.append(header, list);

    found.forEach(({ entry, yearsAgo }) => {
        const row = document.createElement('div');
        row.className = 'diary-onthisday-item';
        row.onclick = () => openDiaryEntry(entry.id);
        row.tabIndex = 0; row.setAttribute('role', 'button');
        row.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDiaryEntry(entry.id); } };

        const badge = document.createElement('span');
        badge.className = 'diary-years-badge';
        badge.textContent = window.ChronicleDiaryReader.yearsAgoLabel(yearsAgo);
        row.appendChild(badge);

        const text = document.createElement('div');
        text.className = 'diary-onthisday-text';
        if (entry.title) {
            const title = document.createElement('span'); title.className = 'diary-memory-title';
            title.textContent = entry.title; text.appendChild(title);
        }
        const excerpt = window.ChronicleDiaryMarkdown.summary(visibleDiaryBody(entry.content), (entry.details || window.ChronicleDiaryNative.detailsForEntry(entry)).format, 420);
        if (excerpt) {
            const preview = document.createElement('span'); preview.className = 'diary-memory-preview';
            preview.textContent = excerpt; text.appendChild(preview);
        } else if (!entry.title) text.textContent = T('（无标题）');
        row.appendChild(text);

        list.appendChild(row);
    });
}

// ---------------------------------------------------------------
// 编辑器
// ---------------------------------------------------------------
// 阅读页：点开日记先看排版好的内容，点“编辑”才进入编辑器（shared/diary-reader.js，与手机端共用）。
let diaryReader = null;
function allDiaryRecords() {
    const Model = window.CalendarSyncModel, doc = loadDiaryDoc();
    return Model.listAllDiaryEntries ? Model.listAllDiaryEntries(doc) : Model.listDiaryEntries(doc);
}
function ensureDiaryReader() {
    if (!diaryReader && window.ChronicleDiaryReader) diaryReader = window.ChronicleDiaryReader.create({
        getEntry: id => allDiaryRecords().find(entry => entry.id === id && !entry.deleted && !entry.details?.trashedAt) || null,
        getDoc: () => loadDiaryDoc(),
        categoryName: id => window.CalendarSyncModel.listDiaryCategories(loadDiaryDoc()).find(category => category.id === id)?.name || '',
        linked: entry => window.ChronicleJournalDesktop?.linkedEvents?.(entry.id) || [],
        onEdit: id => openDiaryEditor(id),
        // “更多”：与卡片右键菜单同一份，去掉已经在面板上的“打开”“编辑”。
        menu: id => (diaryCardMenu(id) || []).slice(2),
        onOpenEntry: id => openDiaryEntry(id)
    });
    return diaryReader;
}
/** 打开已有的一篇：进阅读页。历史版本、回收站、模板和草稿仍按原来的方式直接进编辑器。 */
function openDiaryEntry(entryId) {
    if (window.ChronicleJournalSettings?.isLocked()) { window.ChronicleJournalSettings.requestUnlock().then(ok => { if (ok) openDiaryEntry(entryId); }); return; }
    const entry = allDiaryRecords().find(item => item.id === entryId);
    // 同步可能刚删除列表中被点中的旧条目。
    if (!entry) { renderDiaryList(); return; }
    const details = entry.details || {};
    if (details.revisionOf || details.trashedAt || details.template || details.draft || details.recordKind === 'event-type' || !ensureDiaryReader()) { openDiaryEditor(entryId); return; }
    document.getElementById('menuDropdown').classList.remove('show');
    diaryReader.open(entryId);
}

function closeDiaryReader() { diaryReader?.close(); }

function openDiaryEditor(entryId, date) {
    if (window.ChronicleJournalSettings?.isLocked()) { window.ChronicleJournalSettings.requestUnlock().then(ok => { if (ok) openDiaryEditor(entryId, date); }); return; }
    const Model = window.CalendarSyncModel;
    const doc = loadDiaryDoc();
    const entry = entryId
        ? (Model.listAllDiaryEntries ? Model.listAllDiaryEntries(doc) : Model.listDiaryEntries(doc)).find((e) => e.id === entryId)
        : null;
    // 同步可能刚删除列表中被点中的旧条目，不能把“打开旧日记”变成新建。
    if (entryId && !entry) { renderDiaryList(); return; }

    diaryEditing = { id: entry ? entry.id : null,
        tags: entry ? entry.tags.slice() : [], images: entry ? entry.images.slice() : [],
        originalContent: entry ? entry.content : '', pendingImages: 0, pendingBodyImages: 0, saveAfterImages: false };
    // 正文外的图片：以前单独加在附件里、没放进正文的（旧日记、导入的日记），在“附件与工具”里列出。
    diaryEditing.looseImages = window.ChronicleDiaryImages ? window.ChronicleDiaryImages.looseImages(diaryEditing.images, visibleDiaryBody(diaryEditing.originalContent)) : diaryEditing.images.slice();

    document.getElementById('diaryEditorTitle').textContent = entry ? T('编辑日记') : T('写日记');
    const dateInput = document.getElementById('diaryDate');
    dateInput.value = dateKeyToInputValue(entry ? entry.date : (date || todayDateKey()));
    dateInput.required = true;
    dateInput.setCustomValidity('');
    dateInput.oninput = () => dateInput.setCustomValidity('');
    document.getElementById('diaryTitle').value = entry ? entry.title : '';
    document.getElementById('diaryContent').value = visibleDiaryBody(diaryEditing.originalContent);
    document.getElementById('diaryDeleteBtn').style.display = entry ? '' : 'none';
    document.getElementById('diaryImageHint').textContent = '';

    renderDiaryCategorySelect(entry ? entry.category : '');
    renderDiaryEditorTags();
    renderDiaryEditorImages();
    renderDiarySourceInfo();
    if (window.ChronicleJournalDesktop) window.ChronicleJournalDesktop.openEditor(entry, diaryEditing);

    document.getElementById('diaryEditorOverlay').style.display = 'flex';
    document.getElementById('menuDropdown').classList.remove('show');
    document.querySelector('#diaryEditorOverlay .diary-editor-body').scrollTop = 0;
    document.getElementById('diaryTitle').focus({ preventScroll: true });
}

function closeDiaryEditor(options) {
    if (window.ChronicleJournalDesktop) window.ChronicleJournalDesktop.closeEditor(diaryEditing, options || {});
    document.getElementById('diaryEditorOverlay').style.display = 'none';
    diaryEditing = { id: null, images: [], tags: [], originalContent: '' };
    // 从阅读页进的编辑器：关掉后回到阅读页，显示最新内容（已删除就关掉阅读页）。
    diaryReader?.refresh();
}

function renderDiaryCategorySelect(selected) {
    const select = document.getElementById('diaryCategory');
    const categories = window.CalendarSyncModel.listDiaryCategories(loadDiaryDoc());

    select.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = T('未分类');
    select.appendChild(none);

    categories.forEach((category) => {
        const option = document.createElement('option');
        option.value = category.id;
        option.textContent = category.name;
        select.appendChild(option);
    });
    select.value = selected || '';
}

function renderDiaryEditorTags() {
    const host = document.getElementById('diaryEditorTags');
    const known = window.CalendarSyncModel.listDiaryTags(loadDiaryDoc());
    const shown = known.slice();
    diaryEditing.tags.forEach((tag) => { if (shown.indexOf(tag) < 0) shown.push(tag); });

    host.innerHTML = '';
    if (shown.length === 0) {
        const hint = document.createElement('span');
        hint.className = 'diary-hint';
        hint.textContent = T('还没有标签，在右边输入新建');
        host.appendChild(hint);
        return;
    }
    shown.forEach((tag) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        const on = diaryEditing.tags.indexOf(tag) >= 0;
        chip.className = 'diary-chip' + (on ? ' active' : '');
        chip.textContent = '#' + tag;
        chip.onclick = () => {
            const at = diaryEditing.tags.indexOf(tag);
            if (at >= 0) diaryEditing.tags.splice(at, 1);
            else diaryEditing.tags.push(tag);
            renderDiaryEditorTags();
        };
        host.appendChild(chip);
    });
}

function addDiaryTagFromInput() {
    const input = document.getElementById('diaryNewTag');
    const name = input.value.trim().slice(0, 20);
    if (!name) return;
    if (diaryEditing.tags.indexOf(name) < 0) diaryEditing.tags.push(name);
    input.value = '';
    renderDiaryEditorTags();
}

function addDiaryCategory() {
    const input = document.getElementById('diaryNewCategory');
    const name = input.value.trim().slice(0, 20);
    if (!name) return;

    window.CalendarSyncModel.saveDiaryCategory(loadDiaryDoc(), { name: name });
    input.value = '';
    saveDiaryDoc();
    renderDiaryList();
}

// ---------------------------------------------------------------
// 图片
// ---------------------------------------------------------------
function getDiaryMedia() {
    if (diaryMedia) return diaryMedia;
    if (!window.createDesktopMediaStore) return null;
    diaryMedia = window.createDesktopMediaStore();
    return diaryMedia;
}

/** 正文下方“＋ 图片”选好的图片：存进附件库后插到正文光标处，同时加入这篇日记的附件。 */
function diaryImagesPicked(files) {
    files = Array.from(files || []);
    if (files.length === 0) return;
    if (!getDiaryMedia()) { document.getElementById('journalEditorStatus').textContent = T('当前环境不支持图片'); return; }
    if (window.ChronicleJournalDesktop) window.ChronicleJournalDesktop.insertImageFiles(files);
}
function onDiaryImagePicked(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    diaryImagesPicked(files);
}

/** 卡片小图：与正文里的图片同一种打开方式（可保存原文件）；没有附件描述时按编号打开。 */
function diaryAttachmentList(entry) {
    return window.ChronicleDiaryAttachments ? window.ChronicleDiaryAttachments.list(entry) : (entry.attachments || []);
}
function openDiaryCardImage(entry, id) {
    const asset = diaryAttachmentList(entry).find(item => item.id === id) || { id, kind: 'image', mime: '', name: id, size: 0 };
    if (!window.ChronicleDiaryMarkdown?.open || !window.ChronicleDiaryMarkdown.open(asset)) openImageViewer(id);
}

function formatBytes(bytes) {
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return Math.round(bytes / 1024) + ' KB';
}

/** 菜单里的流量面板：本周期用了多少、什么时候清零 */
function renderUsagePanel() {
    window.ChronicleTrafficSettings?.render();
    const summary = document.getElementById('usageSummary');
    if (!summary) return;

    const Model = window.CalendarSyncModel;
    const media = getDiaryMedia();
    const doc = loadDiaryDoc();

    const used = Model.uploadUsage(doc);
    // 同步到其他 WebDAV 服务时没有图片专项预算（budgetTotal 为 Infinity），只显示已上传多少。
    const budget = media ? media.budgetTotal() : 0, total = Number.isFinite(budget) ? budget : 0;
    // 与坚果云流量同一周期（shared/sync-plan.js 写死），不再手动设置周期起点。
    const cycle = Model.currentUsageCycle(doc);
    const Plan = window.ChronicleSyncPlan;
    const reset = new Date(cycle.end);
    const 剩余天 = Model.daysUntilUsageReset(doc);

    summary.textContent =
        (total ? T('图片已上传 {used} / {total}', { used: formatBytes(used), total: formatBytes(total) }) : T('图片已上传 {used}', { used: formatBytes(used) })) +
        (Plan ? '' : T('　预算重置：{m|month} 月 {d} 日（{n} 天后）', { m: reset.getMonth() + 1, d: reset.getDate(), n: 剩余天 }));

    const fill = document.getElementById('usageBarFill');
    if (fill && total > 0) {
        const ratio = Math.min(1, used / total);
        fill.style.width = (ratio * 100).toFixed(1) + '%';
        fill.classList.toggle('warn', ratio >= 0.8);
    }

    const note = document.getElementById('usageCycleNote');
    if (note && Plan) note.textContent = T('岁时自设的上限，为其他内容的同步留出余量；与流量额度一同清零。');
}

/** 告诉用户这次加了多大、本月图片流量还剩多少 */
function describeUploadState(addedBytes) {
    const media = getDiaryMedia();
    if (!media) return '';

    const parts = [];
    if (addedBytes > 0) parts.push(T('已添加 {size}（原图）', { size: formatBytes(addedBytes) }));

    const left = media.budgetLeft();
    const total = media.budgetTotal();
    if (left <= 0) {
        parts.push(T('本周期图片专项预算已用尽，已暂停上传图片；其他内容仍可尝试同步'));
    } else if (left < total * 0.2) {
        parts.push(T('本周期图片专项预算剩余 {size}', { size: formatBytes(left) }));
    }
    return parts.join(T('　'));
}

function renderDiaryEditorImages() {
    const host = document.getElementById('diaryImages');
    host.innerHTML = '';
    const loose = diaryEditing.looseImages || [];
    if (loose.length) {
        const label = document.createElement('div');
        label.className = 'diary-loose-images-label';
        label.textContent = T('这些图片还没放进正文：点“插入正文”放到光标处，或点 × 从这篇日记移除。');
        host.appendChild(label);
    }

    loose.forEach((id) => {
        const box = document.createElement('div');
        box.className = 'diary-image-box';

        const img = document.createElement('img');
        img.alt = '';
        img.onclick = () => openImageViewer(id);
        attachDiaryImage(img, id);
        box.appendChild(img);

        const remove = document.createElement('button');
        remove.className = 'diary-image-remove';
        remove.textContent = '×';
        remove.title = T('从这篇日记里移除');
        remove.onclick = (event) => {
            event.stopPropagation();
            if (diaryEditing.readOnly) return;
            diaryEditing.looseImages = (diaryEditing.looseImages || []).filter((x) => x !== id);
            diaryEditing.images = diaryEditing.images.filter((x) => x !== id);
            if (diaryEditing.attachments) diaryEditing.attachments = diaryEditing.attachments.filter((item) => item.id !== id);
            renderDiaryEditorImages();
            window.ChronicleJournalDesktop?.scheduleDraft?.();
        };
        box.appendChild(remove);
        const insert = document.createElement('button'); insert.type = 'button'; insert.className = 'diary-image-insert'; insert.textContent = T('插入正文');
        insert.onclick = event => { event.stopPropagation(); window.ChronicleJournalDesktop?.insertImage(id); };
        box.appendChild(insert);

        host.appendChild(box);
    });
    window.ChronicleJournalDesktop?.updateAttachmentCount(diaryEditing);
}

/**
 * 图片可能还没下载下来，取到地址后再填进去。
 * 列表和网格一律用缩略图——直接拿几千万像素的原图当 62×62 的缩略图，
 * 光解码就要几百 MB 内存，几张并排就能把界面拖垮。
 */
function attachDiaryImage(imgElement, id) {
    const media = getDiaryMedia();
    if (!media) return;
    imgElement.classList.add('loading');
    media.thumbUrlFor(id).then((url) => {
        if (url) {
            imgElement.src = url;
            imgElement.classList.remove('loading');
        }
    }).catch(() => { /* 拉不到就保持占位 */ });
}

function openImageViewer(id) {
    const media = getDiaryMedia();
    if (!media) return;
    media.urlFor(id).then((url) => {
        if (!url) return;
        document.getElementById('imageViewerImg').src = url;
        document.getElementById('imageViewer').style.display = 'flex';
    });
}

function closeImageViewer() {
    document.getElementById('imageViewer').style.display = 'none';
}

/** 把日记里引用到、但本地还没有的图片提前拉下来 */
function prefetchDiaryImages() {
    const media = getDiaryMedia();
    if (!media) return;
    const doc = loadDiaryDoc();
    const all = window.CalendarSyncModel.listAllDiaryEntries ? window.CalendarSyncModel.listAllDiaryEntries(doc) : diaryEntries();
    all.push(...(window.CalendarSyncModel.collectCellSourceEntries?.(doc) || []));
    // 待办图片与日记附件同一个附件库：一起补传、提前下载缩略图。
    const attachments = all.flatMap(entry => entry.attachments || []).concat(window.CalendarSyncModel.collectTodoImages?.(doc) || []);
    const ids = window.CalendarSyncModel.collectDiaryImages(all);
    if (attachments.length && media.ensureAttachments) media.ensureAttachments(attachments, { preview: true }).catch(() => {});
    if (ids.length) media.ensureMany(ids).catch(() => {});
    if (media.reconcileReferencedAttachments) media.reconcileReferencedAttachments([...attachments, ...ids]).then(() => media.flushUploads()).catch(() => {});
}

// ---------------------------------------------------------------
// 保存与删除
// ---------------------------------------------------------------
function saveCurrentDiary() {
    if (window.ChronicleJournalDesktop && window.ChronicleJournalDesktop.finishRecording(diaryEditing)) return;
    if (diaryEditing.readOnly) { closeDiaryEditor(); return; }
    if (diaryEditing.pendingImages > 0 || diaryEditing.pendingBodyImages > 0) {
        diaryEditing.saveAfterImages = true;
        const notice = diaryEditing.pendingBodyImages > 0 ? document.getElementById('journalEditorStatus') : document.getElementById('diaryImageHint');
        (notice || document.getElementById('diaryImageHint')).textContent = T('图片处理中，完成后自动保存…');
        return;
    }
    if (!diaryEditing.id && !document.getElementById('diaryTitle').value.trim() &&
        !document.getElementById('diaryContent').value.trim() && diaryEditing.images.length === 0 &&
        !(diaryEditing.attachments || []).length && !(window.ChronicleJournalDesktop && (window.ChronicleJournalDesktop.hasMood() || window.ChronicleJournalDesktop.hasEventData()))) {
        closeDiaryEditor();
        return;
    }
    const Model = window.CalendarSyncModel;
    const dateInput = document.getElementById('diaryDate');
    const dateKey = canonicalDiaryDate(dateInput.value);
    if (!dateKey) {
        dateInput.setCustomValidity(T('请选择有效的日记日期'));
        dateInput.reportValidity();
        return;
    }
    dateInput.setCustomValidity('');
    const doc = loadDiaryDoc();
    const existing = diaryEditing.id && doc.diary && doc.diary.entries[diaryEditing.id];
    let nativeFields = {};
    if (window.ChronicleJournalDesktop) {
        for (const id of ['journalLatitude', 'journalLongitude', 'journalTime']) { const field = document.getElementById(id); if (field && !field.checkValidity()) { const section=field.closest('details');if(section)section.open=true;field.reportValidity(); return; } }
        try { nativeFields = window.ChronicleJournalDesktop.readEditor(diaryEditing); }
        catch (_) { (document.getElementById('journalEditorStatus') || document.getElementById('journalContextHint')).textContent = T('请检查日期、时间或坐标，再保存'); return; }
    }
    const save = Model.saveDiaryEntryWithHistory || Model.saveDiaryEntry;
    const result = save(doc, {
        id: diaryEditing.id,
        date: existing && !existing.deleted && canonicalDiaryDate(existing.date) === dateKey ? existing.date : dateKey,
        title: document.getElementById('diaryTitle').value,
        content: window.ChronicleDiaryNative
            ? window.ChronicleDiaryNative.replaceBody(diaryEditing.originalContent, document.getElementById('diaryContent').value)
            : window.ChronicleDiarySource
                ? window.ChronicleDiarySource.replaceBody(diaryEditing.originalContent, document.getElementById('diaryContent').value)
                : document.getElementById('diaryContent').value,
        category: document.getElementById('diaryCategory').value,
        tags: diaryEditing.tags,
        images: diaryEditing.images,
        // 当前编辑器没有心情输入项，不应在修改标题/正文时清除已有心情。
        mood: existing && !existing.deleted ? existing.mood : '',
        ...nativeFields
    });

    if (!result) {
        closeDiaryEditor();
        return;
    }

    diaryEditing.savedEntryId = result.id;
    diaryEditing.savedContextDate = document.getElementById('diaryDate').value;
    if (result.changed) {
        saveDiaryDoc();
        const media = getDiaryMedia();
        if (media) {
            media.flushUploads().then((state) => {
                if (state && state.因流量暂停 > 0) {
                    console.warn('本周期图片专项预算接近上限，部分图片暂未上传');
                }
            }).catch(() => { /* 之后会重试 */ });
        }
    }

    diaryEditing.contextSaveConfirmed=true;
    closeDiaryEditor();
    renderDiaryList();
    renderCalendar();
}

function deleteCurrentDiary() {
    if (!diaryEditing.id) return;
    if (!confirm(T('将这篇日记移入回收站？之后可以恢复。'))) return;

    const Model = window.CalendarSyncModel;
    (Model.trashDiaryEntry || Model.deleteDiaryEntry)(loadDiaryDoc(), diaryEditing.id);
    saveDiaryDoc();
    closeDiaryEditor();
    renderDiaryList();
    renderCalendar();
}

/** 点日历上的日记小圆点：打开日记本并只看这一天 */
function openDiaryForDate(dateKey) {
    const selectedDate = canonicalDiaryDate(dateKey);
    if (!selectedDate) return;
    diaryDateNavigation?.clear();
    diaryFilter = { keyword: '', category: '', tag: '', date: selectedDate };
    document.getElementById('diarySearch').value = '';
    openDiary();
    const entries = diaryEntries().filter((entry) => canonicalDiaryDate(entry.date) === selectedDate);
    if (entries.length === 1) openDiaryEntry(entries[0].id);
}

/** 日历格子上用小圆点标出这天写过日记 */
function getDiaryDateCounts() {
    if (!window.CalendarSyncModel) return {};
    return window.CalendarSyncModel.diaryDateCounts(loadDiaryDoc());
}

// Esc 关闭最上层的日记窗口；输入法组字时的 Esc 只取消组字。
// 关闭编辑器时未保存的输入留在草稿箱，只有“取消”按钮才明确丢弃。
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
    if (document.getElementById('imageViewer').style.display === 'flex') {
        closeImageViewer();
    } else if (document.getElementById('diaryEditorOverlay').style.display === 'flex') {
        closeDiaryEditor({ keepDraft: true });
    }
});

// 仅完整点击遮罩才保存；从正文拖选到外部不算点击空白。
(function () {
    const overlay = document.getElementById('diaryEditorOverlay');
    let startedOutside = false;
    overlay.addEventListener('pointerdown', event => {
        startedOutside = event.target === overlay && event.button === 0;
    });
    overlay.addEventListener('pointercancel', () => { startedOutside = false; });
    overlay.addEventListener('click', event => {
        const shouldSave = event.target === overlay && (startedOutside || event.detail === 0);
        startedOutside = false;
        if (shouldSave) saveCurrentDiary();
    });
})();
