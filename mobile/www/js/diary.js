/**
 * 手机端日记
 *
 * 数据和电脑端完全一致（都存在同步文档的 diary 字段），所以两端实时同步。
 * 图片存在应用私有目录里，按内容哈希命名，同步逻辑与电脑端共用 media-store.js。
 */
(function () {
    'use strict';

    const Model = window.CalendarSyncModel;
    const MediaStore = window.CalendarMediaStore;

    const MEDIA_FOLDER = 'diary-media';
    const UNCATEGORIZED_FILTER = '__chronicle_uncategorized__';
    const MEMORY_STATE_KEY = 'diaryOnThisDayState';
    const RECORD_KIND_KEY = 'chronicle.journalRecordKind';
    const savedRecordKind=localStorage.getItem(RECORD_KIND_KEY)??localStorage.getItem('journalRecordKind');
    const initialRecordKind=savedRecordKind==='all'?'all':['event','events'].includes(savedRecordKind)?'event':'diary';

    function plugin(name) {
        const cap = window.Capacitor;
        return cap && cap.Plugins && cap.Plugins[name] ? cap.Plugins[name] : null;
    }

    // ---------------------------------------------------------------
    // 图片存储：优先用 Capacitor 文件系统，退化到 IndexedDB（电脑上调试时）
    // ---------------------------------------------------------------
    function createFilesystemStorage() {
        const fsPlugin = plugin('Filesystem');
        if (!fsPlugin) return null;

        const DIRECTORY = 'DATA';
        let folderReady = null;

        function ensureFolder() {
            if (!folderReady) {
                folderReady = fsPlugin.mkdir({
                    path: MEDIA_FOLDER, directory: DIRECTORY, recursive: true
                }).catch(function () { /* 已存在 */ });
            }
            return folderReady;
        }

        function fullPath(name) {
            return MEDIA_FOLDER + '/' + name;
        }

        return {
            has: function (name) {
                return ensureFolder()
                    .then(function () { return fsPlugin.stat({ path: fullPath(name), directory: DIRECTORY }); })
                    .then(function () { return true; })
                    .catch(function () { return false; });
            },
            write: function (name, bytes) {
                return ensureFolder().then(function () {
                    return fsPlugin.writeFile({
                        path: fullPath(name),
                        directory: DIRECTORY,
                        data: MediaStore.bytesToBase64(bytes)
                    });
                });
            },
            readBase64: function (name) {
                return fsPlugin.readFile({ path: fullPath(name), directory: DIRECTORY })
                    .then(function (res) { return res.data; })
                    .catch(function () { return null; });
            },
            url: function (name) {
                return fsPlugin.getUri({ path: fullPath(name), directory: DIRECTORY })
                    .then(function (res) {
                        // WebView 不能直接读 file://，要转成 capacitor 自己的协议
                        return window.Capacitor.convertFileSrc
                            ? window.Capacitor.convertFileSrc(res.uri)
                            : res.uri;
                    })
                    .catch(function () { return ''; });
            },
            list: function () {
                return ensureFolder()
                    .then(function () { return fsPlugin.readdir({ path: MEDIA_FOLDER, directory: DIRECTORY }); })
                    .then(function (res) {
                        return (res.files || []).map(function (f) {
                            return typeof f === 'string' ? f : f.name;
                        });
                    })
                    .catch(function () { return []; });
            },
            remove: function (name) {
                return fsPlugin.deleteFile({ path: fullPath(name), directory: DIRECTORY })
                    .catch(function () { /* 不存在就算了 */ });
            }
        };
    }

    /** 电脑上跑测试时用，行为等价 */
    function createMemoryStorage() {
        const files = {};
        const urls = {};
        const urlTypes = {};
        return {
            has: function (name) { return Promise.resolve(!!files[name]); },
            write: function (name, bytes) {
                files[name] = bytes;
                if (urls[name]) URL.revokeObjectURL(urls[name]);
                // 同步路径为兼容旧协议统一使用 .jpg，实际原图可能是 PNG。
                const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
                const isPng = view.length >= 8 && view[0] === 0x89 && view[1] === 0x50 && view[2] === 0x4e && view[3] === 0x47;
                const isJpeg = view.length >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff;
                urlTypes[name] = isPng ? 'image/png' : isJpeg ? 'image/jpeg' : 'application/octet-stream';
                urls[name] = URL.createObjectURL(new Blob([bytes], { type: urlTypes[name] }));
                return Promise.resolve();
            },
            readBase64: function (name) {
                return Promise.resolve(files[name] ? MediaStore.bytesToBase64(files[name]) : null);
            },
            url: function (name, mime) {
                if (files[name] && mime && urlTypes[name] === 'application/octet-stream') {
                    if (urls[name]) URL.revokeObjectURL(urls[name]);
                    urlTypes[name] = mime; urls[name] = URL.createObjectURL(new Blob([files[name]], { type: mime }));
                }
                return Promise.resolve(urls[name] || '');
            },
            list: function () { return Promise.resolve(Object.keys(files)); },
            remove: function (name) {
                delete files[name];
                if (urls[name]) { URL.revokeObjectURL(urls[name]); delete urls[name]; }
                delete urlTypes[name];
                return Promise.resolve();
            }
        };
    }

    // ---------------------------------------------------------------
    // 状态
    // ---------------------------------------------------------------
    const state = {
        doc: null,
        media: null,
        filter: { keyword: '', category: '', tag: '', kind: initialRecordKind },
        editing: { id: null, tags: [], images: [], originalContent: '' },
        searchTimer: null, listLimit:40, queryKey:'', dateNavigation:null, browsingCache:null, datePage:{query:'',start:0,limit:40},
        onChange: function () {},
        onSave: function () {}
    };

    const $ = (id) => document.getElementById(id);

    function unpackSource(content) {
        if (window.ChronicleDiaryNative) return { body: window.ChronicleDiaryNative.visibleBody(content), source: null, capsule: '' };
        return window.ChronicleDiarySource
            ? window.ChronicleDiarySource.unpack(content)
            : { body: String(content || ''), source: null, capsule: '' };
    }

    function renderSourceInfo(content) {
        const previous = $('diarySourceDetails');
        if (previous) previous.remove();
        const unpacked = unpackSource(content);
        if (!unpacked.source) return;
        const details = document.createElement('details');
        details.id = 'diarySourceDetails';
        details.className = 'diary-source-details';
        const summary = document.createElement('summary');
        summary.textContent = T('原日记信息');
        details.appendChild(summary);
        const fields = document.createElement('dl');
        fields.className = 'diary-source-fields';
        window.ChronicleDiarySource.metadataRows(unpacked.source).forEach((row) => {
            const label = document.createElement('dt'); label.textContent = String(row.label);
            const value = document.createElement('dd'); value.textContent = String(row.value);
            fields.append(label, value);
        });
        if (fields.childElementCount) details.appendChild(fields);
        const raw = document.createElement('details'); raw.className = 'diary-source-raw';
        const rawSummary = document.createElement('summary'); rawSummary.textContent = T('原始记录');
        const record = document.createElement('pre');
        const rawRecord = unpacked.source.catalogs !== undefined
            ? { record: unpacked.source.record, catalogs: unpacked.source.catalogs }
            : unpacked.source.record;
        record.textContent = JSON.stringify(rawRecord === undefined ? null : rawRecord, null, 2);
        raw.append(rawSummary, record);
        details.appendChild(raw);
        $('diaryContent').insertAdjacentElement('afterend', details);
    }

    function todayKey() {
        const now = new Date();
        return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    }

    function keyToInput(key) {
        const parts = String(key || '').split('-');
        if (parts.length < 3) return '';
        return `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`;
    }

    function inputToKey(value) {
        const parts = String(value || '').split('-');
        if (parts.length < 3) return todayKey();
        return `${Number(parts[0])}-${Number(parts[1])}-${Number(parts[2])}`;
    }

    function formatDate(key) {
        const parts = String(key || '').split('-');
        if (parts.length < 3) return key || '';
        const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        return T('{m}月{d}日 周{w|weekday}', { m: parts[1], d: parts[2], w: date.getDay() });
    }

    function entries() {
        return Model.listDiaryEntries(state.doc || Model.createEmptyDoc()).filter(entry=>!window.MobileJournalEvents?.isEventType(entry));
    }

    // ---------------------------------------------------------------
    // 列表
    // ---------------------------------------------------------------
    function render(options = {}) {
        if (!state.doc) return;
        if (options.navigationOnly && state.browsingCache && state.dateNavigation) { renderDateWindow(); return; }
        // 正在阅读的那篇：内容变了（编辑保存、同步过来）就跟着更新，被删了就关掉。
        state.reader?.refresh();

        const all = entries();
        const categories = Model.listDiaryCategories(state.doc);
        const categoryName = {};
        categories.forEach((c) => { categoryName[c.id] = c.name; });

        renderFilters(categories, Model.listDiaryTags(state.doc));
        renderOnThisDay(all);
        window.MobileJournalEvents?.update(all,state.filter.kind);
        const filterSummary = $('diaryFilterSummary');
        if (filterSummary) {
            const count = Number(Boolean(state.filter.category)) + Number(Boolean(state.filter.tag)) + Number(state.filter.kind !== 'diary');
            filterSummary.textContent = count ? T('筛选 · {n}', { n: count }) : T('筛选');
            filterSummary.dataset.active = String(count > 0);
        }

        const host = $('diaryList');
        const uncategorized = state.filter.category === UNCATEGORIZED_FILTER;
        const activeCategoryIds = new Set(categories.map(category => category.id));
        const query = uncategorized ? { ...state.filter, category: '' } : state.filter;
        const searchable=String(query.keyword??'').trim()?all.map((entry)=>({...entry,content:unpackSource(entry.content).body+(entry.details?.recordKind==='event'?'\n'+window.MobileJournalEvents.summary(entry,state.doc):'')})):all;
        const filteredIds = new Set(Model.searchDiary(searchable, query).map(entry=>entry.id));
        const matched = all.filter(entry=>filteredIds.has(entry.id))
            .filter(entry=>state.filter.kind==='all'||(window.MobileJournalEvents?.isEvent(entry)?'event':'diary')===state.filter.kind)
            .filter(entry => !uncategorized || !entry.category || !activeCategoryIds.has(entry.category));
        const navigation = ensureDateNavigation();
        if (navigation) {
            const filtered = Boolean(state.filter.keyword || state.filter.category || state.filter.tag);
            navigation.setEntries(matched, { filtered });
            state.browsingCache = { all, matched, categoryName, filtered, queryKey: JSON.stringify(state.filter) };
            renderDateWindow();
        }
    }

    function ensureDateNavigation() {
        if (!state.dateNavigation && window.ChronicleDiaryDates) state.dateNavigation = window.ChronicleDiaryDates.create({
            host: $('diaryDateNavigation'), mobile: true, onSelect: () => render({ navigationOnly: true }), onClear: () => render({ navigationOnly: true }) });
        return state.dateNavigation;
    }
    function renderDateWindow() {
        const cached = state.browsingCache, navigation = state.dateNavigation;
        window.ChronicleDiaryDates.renderWindow({ host: $('diaryList'), index: navigation.index, entries: cached.matched, selected: navigation.selected, page: state.datePage,
            queryKey: JSON.stringify([cached.queryKey, navigation.selected]), size: 40, filtered: cached.filtered,
            createCard: entry => createCard(entry, cached.categoryName), rerender: () => render({ navigationOnly: true }),
            // 搜索时日历格子也一起找过了（有结果的话上面会出现“日历 N”），都没有就明说。
            emptyText: String(state.filter.keyword || '').trim() ? T('日记里没有找到“{keyword}”。', { keyword: String(state.filter.keyword).trim() }) : cached.all.length ? T('没有符合条件的日记') : T('还没有日记，点「写今天」开始吧') });
        const more = $('diaryLoadMore'); if (more) more.id = 'diaryLoadMoreBtn';
    }

    function createCard(entry, categoryName) {
        const card = document.createElement('div');
        card.className = 'diary-card';
        card.onclick = () => openEntry(entry.id);

        const head = document.createElement('div');
        head.className = 'diary-card-head';

        const date = document.createElement('span');
        date.className = 'diary-card-date';
        date.textContent = formatDate(entry.date);
        head.appendChild(date);
        const details = entry.details || window.ChronicleDiaryNative?.detailsForEntry(entry);
        const calendarName = window.ChronicleDiaryDates?.originLabel(entry, state.doc);
        if (calendarName) { const origin = document.createElement('span'); origin.className = 'diary-calendar-origin'; origin.textContent = T('来自日历'); origin.title = T('来自日历 · {name}', { name: calendarName }); head.append(origin); }
        if (/^#[\da-f]{6}$/i.test(details?.appearance?.color || '') && details.appearance.color.toLowerCase() !== '#f8f8f8') {
            if (!window.ChronicleTheme?.applyCustomSurface(card, details.appearance.color)) card.style.backgroundColor = details.appearance.color;
        }
        if (details?.occurredAt) {
            const time = document.createElement('span'); time.className = 'diary-card-time';
            time.textContent = window.ChronicleDiaryNative.dateTimeParts(details.occurredAt, details.timeZone)?.time || ''; head.appendChild(time);
        }
        if(details?.pinnedAt){
            card.classList.add('is-pinned');const badge=document.createElement('span');badge.className='diary-pin-badge';
            const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','1.7');icon.setAttribute('stroke-linecap','round');icon.setAttribute('stroke-linejoin','round');
            const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M9 3h6l-1 6 4 4v2H6v-2l4-4-1-6M12 15v6');icon.append(path);badge.append(icon,document.createTextNode(T('置顶',null,'state')));head.prepend(badge);
        }
        if(entry.mood){const mood=document.createElement('span');mood.className='diary-card-mood';mood.textContent=window.ChronicleMoodPicker?.label?window.ChronicleMoodPicker.label(entry.mood):entry.mood;head.appendChild(mood);}

        if (entry.category && categoryName[entry.category]) {
            const badge = document.createElement('span');
            badge.className = 'diary-card-category';
            badge.textContent = categoryName[entry.category];
            head.appendChild(badge);
        }
        if(window.MobileJournalEvents?.isEvent(entry)){const badge=document.createElement('span');badge.className='diary-record-kind';badge.textContent=T('事件');head.appendChild(badge);}
        card.appendChild(head);

        if (entry.title) {
            const title = document.createElement('div');
            title.className = 'diary-card-title';
            title.textContent = entry.title;
            card.appendChild(title);
        }

        if(window.MobileJournalEvents?.isEvent(entry)){const summary=document.createElement('div');summary.className='diary-event-summary';summary.textContent=window.MobileJournalEvents.summary(entry,state.doc);card.appendChild(summary);}
        if(!window.MobileJournalEvents?.isEvent(entry)){const related=window.MobileJournalEvents?.linked(entry)||[];if(related.length){const group=document.createElement('div');group.className='diary-linked-events';for(const item of related){const button=document.createElement('button');button.type='button';button.textContent=window.MobileJournalEvents.summary(item,state.doc);button.onclick=event=>{event.stopPropagation();openEntry(item.id);};group.appendChild(button);}card.appendChild(group);}}
        // 卡片上的正文只显示文字；图片（正文里的在前、只在附件里的在后）统一排在下方的小图里，每张只出现一次。
        const body = unpackSource(entry.content).body, assets = window.ChronicleDiaryAttachments?.list(entry) || entry.attachments || [];
        if (body) {
            const preview = document.createElement('div');
            preview.className = 'diary-card-preview';
            window.ChronicleDiaryMarkdown.render(preview, body, { format: details?.format, compact: true, maxChars: 360, attachments: assets, inlineImages: false });
            if (preview.textContent.trim()) card.appendChild(preview);
        }

        const imageIds = window.ChronicleDiaryImages ? window.ChronicleDiaryImages.cardImages(entry, body) : (entry.images || []);
        if (imageIds.length) {
            const strip = document.createElement('div');
            strip.className = 'diary-card-images';
            imageIds.slice(0, 3).forEach((id) => {
                const img = document.createElement('img');
                img.alt = T('日记图片');
                attachImage(img, id);
                // 点小图看原图；卡片其余位置仍是打开这篇日记。
                img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', T('查看原图'));
                img.onclick = (event) => {
                    event.stopPropagation();
                    const asset = assets.find(item => item.id === id) || { id, kind: 'image', mime: '', name: id, size: 0 };
                    if (!window.ChronicleDiaryMarkdown?.open || !window.ChronicleDiaryMarkdown.open(asset)) viewImage(id);
                };
                strip.appendChild(img);
            });
            if (imageIds.length > 3) {
                const more = document.createElement('span');
                more.className = 'diary-card-more';
                more.textContent = '+' + (imageIds.length - 3);
                strip.appendChild(more);
            }
            card.appendChild(strip);
        }

        if (entry.tags && entry.tags.length) {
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
        // 长按（电脑上右键）：与电脑端日记卡片的右键菜单相同。
        window.ChronicleContextMenu?.bind(card, () => cardMenu(entry.id), { label: T('日记操作'), title: () => entry.title || formatDate(entry.date) });

        return card;
    }

    /** 日记卡片的长按菜单：打开、置顶、隐藏、复制正文、移入回收站。锁定时不弹。 */
    function cardMenu(entryId) {
        if (document.documentElement.classList.contains('journal-locked') || !state.doc) return null;
        const entry = Model.listDiaryEntries(state.doc, { includeHidden: true }).find(item => item.id === entryId);
        if (!entry) return null;
        const details = entry.details || {}, text = window.ChronicleDiaryNative ? window.ChronicleDiaryNative.visibleBody(entry.content) : String(entry.content || '');
        const update = patch => { Model.saveDiaryEntry(state.doc, { ...entry, details: patch }); state.onSave(); state.onChange(); render(); };
        return [
            { label: T('打开'), action: () => openEntry(entryId) },
            { label: T('编辑'), action: () => openEditor(entryId) },
            { label: details.pinnedAt ? T('取消置顶') : T('置顶'), action: () => update({ pinnedAt: details.pinnedAt ? 0 : Date.now() }) },
            { label: details.hidden ? T('取消隐藏') : T('隐藏'), hint: details.hidden ? '' : T('只在“隐藏日记”里显示'), action: () => update({ hidden: !details.hidden }) },
            { label: T('复制正文'), disabled: !String(text || '').trim(), action: () => copyText(window.ChronicleDiaryImages ? window.ChronicleDiaryImages.strip(text, T('[图片]')) : text) },
            '-',
            { label: T('移入回收站'), danger: true, action: () => {
                if (!confirm(T('将这篇日记移入回收站？之后可以恢复。'))) return;
                if ($('diaryEditor').classList.contains('show') && state.editing?.id === entryId) closeEditor();
                (Model.trashDiaryEntry || Model.deleteDiaryEntry)(state.doc, entryId);
                state.onSave(); state.onChange(); render();
            } }
        ];
    }
    async function copyText(text) {
        const toast = window.MobileChronicle?.toast || (message => console.log(message));
        try { await navigator.clipboard.writeText(String(text || '')); toast(T('已复制')); }
        catch (_) { toast(T('没能复制，请打开日记后长按选择文字复制')); }
    }

    function renderFilters(categories, tags) {
        const done=$('diaryFiltersDone');if(done)done.onclick=()=>{$('diaryFilters').open=false;$('diaryFilterSummary').focus();};
        const clear=$('diaryClearFilters');if(clear)clear.onclick=()=>{state.filter={keyword:'',category:'',tag:'',kind:'diary'};$('diarySearch').value='';localStorage.setItem(RECORD_KIND_KEY,'diaries');render();};
        const categoryHost = $('diaryCategoryChips');
        categoryHost.innerHTML = '';

        const all = document.createElement('button');
        all.className = 'chip' + (state.filter.category ? '' : ' active');
        all.textContent = T('全部');
        all.onclick = () => { state.filter.category = ''; render(); };
        categoryHost.appendChild(all);

        const uncategorizedChip = document.createElement('button');
        uncategorizedChip.type = 'button';
        uncategorizedChip.className = 'chip' + (state.filter.category === UNCATEGORIZED_FILTER ? ' active' : '');
        uncategorizedChip.textContent = T('未分类');
        uncategorizedChip.setAttribute('aria-pressed', String(state.filter.category === UNCATEGORIZED_FILTER));
        uncategorizedChip.onclick = () => {
            state.filter.category = state.filter.category === UNCATEGORIZED_FILTER ? '' : UNCATEGORIZED_FILTER;
            render();
        };
        categoryHost.appendChild(uncategorizedChip);

        categories.forEach((category) => {
            const chip = document.createElement('button');
            chip.className = 'chip' + (state.filter.category === category.id ? ' active' : '');
            chip.textContent = category.name;
            chip.onclick = () => {
                state.filter.category = state.filter.category === category.id ? '' : category.id;
                render();
            };
            bindLongPress(chip, () => {
                if (confirm(T('删除类别「{name}」？属于它的日记会变成未分类。', { name: category.name }))) {
                    Model.deleteDiaryCategory(state.doc, category.id);
                    if (state.filter.category === category.id) state.filter.category = '';
                    state.onSave();
                    render();
                }
            });
            categoryHost.appendChild(chip);
        });

        const tagHost = $('diaryTagChips');
        tagHost.innerHTML = '';
        tags.forEach((tag) => {
            const chip = document.createElement('button');
            chip.className = 'chip' + (state.filter.tag === tag ? ' active' : '');
            chip.textContent = '#' + tag;
            chip.onclick = () => {
                state.filter.tag = state.filter.tag === tag ? '' : tag;
                render();
            };
            bindLongPress(chip, () => {
                if (confirm(T('删除标签「{tag}」？所有日记上的这个标签都会被移除。', { tag }))) {
                    Model.deleteDiaryTag(state.doc, tag);
                    if (state.filter.tag === tag) state.filter.tag = '';
                    state.onSave();
                    render();
                }
            });
            tagHost.appendChild(chip);
        });
    }

    /** 手机上没有右键，用长按代替删除 */
    function bindLongPress(element, handler) {
        let timer = null;
        const start = () => { timer = setTimeout(handler, 650); };
        const cancel = () => clearTimeout(timer);
        element.addEventListener('pointerdown', start);
        element.addEventListener('pointerup', cancel);
        element.addEventListener('pointerleave', cancel);
        element.addEventListener('pointercancel', cancel);
    }

    function renderOnThisDay(all) {
        const host = $('diaryOnThisDay');
        const found = Model.findOnThisDay(all);
        const savedState = localStorage.getItem(MEMORY_STATE_KEY);
        const mode = ['collapsed', 'expanded', 'hidden'].includes(savedState) ? savedState : 'collapsed';
        const setMode = next => {
            localStorage.setItem(MEMORY_STATE_KEY, next);
            renderOnThisDay(entries());
        };
        let reopen = $('diaryOnThisDayShowBtn');
        if (!reopen || reopen.tagName !== 'INPUT') {
            if (reopen) reopen.remove();
            const label = document.createElement('label'); label.id = 'diaryMemorySwitch'; label.className = 'diary-memory-setting';
            const text = document.createElement('span'); text.textContent = T('那年今日');
            reopen = document.createElement('input'); reopen.id = 'diaryOnThisDayShowBtn'; reopen.type = 'checkbox';
            reopen.setAttribute('role', 'switch'); label.append(text, reopen);
            if($('diaryFilterOptions'))$('diaryFilterOptions').append(label);
            else $('diaryCategoryChips').insertAdjacentElement('beforebegin', label);
        }
        $('diaryMemorySwitch').hidden = found.length === 0;
        if($('diaryFilterOptions'))$('diaryFilterOptions').hidden=found.length===0;
        reopen.checked = mode !== 'hidden';
        reopen.setAttribute('aria-controls', 'diaryOnThisDay');
        reopen.setAttribute('aria-expanded', String(found.length > 0 && mode === 'expanded'));
        reopen.onchange = () => setMode(reopen.checked ? 'expanded' : 'hidden');

        host.innerHTML = '';
        if (found.length === 0 || mode === 'hidden') {
            host.style.display = 'none';
            return;
        }
        host.style.display = 'block';
        const header = document.createElement('div'); header.className = 'diary-memory-header';
        const toggle = document.createElement('button'); toggle.type = 'button';
        toggle.className = 'diary-memory-toggle'; toggle.textContent = T('那年今日 · {n} 篇', { n: found.length });
        toggle.setAttribute('aria-expanded', String(mode === 'expanded'));
        toggle.setAttribute('aria-controls', 'diaryMemoryList');
        const action = document.createElement('span'); action.className = 'diary-memory-action';
        action.textContent = mode === 'expanded' ? T('收起') : T('展开');
        toggle.appendChild(action);
        toggle.onclick = () => setMode(mode === 'expanded' ? 'collapsed' : 'expanded');
        const close = document.createElement('button'); close.type = 'button';
        close.className = 'diary-memory-close'; close.textContent = '×';
        close.setAttribute('aria-label', T('关闭那年今日')); close.title = T('关闭后可从筛选中重新打开');
        close.onclick = () => setMode('hidden');
        header.append(toggle, close);
        const list = document.createElement('div'); list.id = 'diaryMemoryList';
        list.className = 'diary-memory-list'; list.hidden = mode !== 'expanded';
        host.append(header, list);

        found.forEach(({ entry, yearsAgo }) => {
            const row = document.createElement('div');
            row.className = 'diary-onthisday-item';
            row.onclick = () => openEntry(entry.id);
            row.tabIndex = 0; row.setAttribute('role', 'button');
            row.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openEntry(entry.id); } };

            const badge = document.createElement('span');
            badge.className = 'diary-years-badge';
            badge.textContent = window.ChronicleDiaryReader.yearsAgoLabel(yearsAgo);
            row.appendChild(badge);

            const text = document.createElement('div');
            text.className = 'diary-onthisday-text';
            const eventEntry = window.MobileJournalEvents?.isEvent(entry);
            const heading = eventEntry ? window.MobileJournalEvents.summary(entry,state.doc) : entry.title;
            if (heading) {
                const title = document.createElement('span'); title.className = 'diary-memory-title';
                title.textContent = heading; text.appendChild(title);
            }
            const excerpt = eventEntry && heading ? '' : window.ChronicleDiaryMarkdown.summary(unpackSource(entry.content).body, (entry.details||window.ChronicleDiaryNative.detailsForEntry(entry)).format, 420);
            if (excerpt) {
                const preview = document.createElement('span'); preview.className = 'diary-memory-preview';
                preview.textContent = excerpt; text.appendChild(preview);
            } else if (!heading) text.textContent = T('（无标题）');
            row.appendChild(text);

            list.appendChild(row);
        });
    }

    // ---------------------------------------------------------------
    // 编辑
    // ---------------------------------------------------------------
    // ---------------------------------------------------------------
    // 阅读页：点开日记先看排版好的内容，点“编辑”才进入编辑器（shared/diary-reader.js，与电脑端共用）
    // ---------------------------------------------------------------
    const allEntries = () => Model.listAllDiaryEntries ? Model.listAllDiaryEntries(state.doc) : entries();
    let readerBack = null, readerBackTicket = 0;
    /** 阅读页开着时接管返回键：先关菜单、看图，再关阅读页；编辑器盖在上面时不处理（和原来一样）。 */
    async function bindReaderBack(open) {
        const ticket = ++readerBackTicket;
        if (readerBack) { const binding = readerBack; readerBack = null; try { await binding.remove(); } catch (_) { /* 监听已失效 */ } }
        const app = window.Capacitor?.Plugins?.App; if (!open || !app?.addListener) return;
        try {
            const binding = await app.addListener('backButton', () => {
                if (window.ChronicleContextMenu?.consumeBack?.()) return;
                if (document.querySelector('dialog[open]') || document.querySelector('.journal-attachment-viewer')) return;
                if ($('imageViewer').classList.contains('show')) { $('imageViewer').classList.remove('show'); return; }
                if ($('diaryEditor').classList.contains('show')) return;
                state.reader?.close();
            });
            if (ticket !== readerBackTicket || !state.reader?.isOpen()) await binding.remove(); else readerBack = binding;
        } catch (_) { /* 没有 App 插件（浏览器预览）时只是少了返回键支持 */ }
    }
    function ensureReader() {
        if (!state.reader && window.ChronicleDiaryReader) state.reader = window.ChronicleDiaryReader.create({
            mobile: true,
            getEntry: id => state.doc ? allEntries().find(entry => entry.id === id && !entry.deleted && !entry.details?.trashedAt) || null : null,
            getDoc: () => state.doc,
            categoryName: id => Model.listDiaryCategories(state.doc).find(category => category.id === id)?.name || '',
            linked: entry => window.MobileJournalEvents?.linked(entry) || [],
            onEdit: id => openEditor(id),
            // “更多”：与卡片长按菜单同一份，去掉已经在页面上的“打开”“编辑”。
            menu: id => (cardMenu(id) || []).slice(2),
            onOpenEntry: id => openEntry(id),
            onVisibility: open => { bindReaderBack(open); }
        });
        return state.reader;
    }
    /** 打开已有的一篇：进阅读页。事件类型、历史版本、回收站里的仍按原来的方式打开。 */
    function openEntry(entryId) {
        if (document.documentElement.classList.contains('journal-locked')) return false;
        const entry = state.doc ? allEntries().find(item => item.id === entryId) : null;
        if (!entry) { render(); return false; }
        if (window.MobileJournalEvents?.isEventType(entry) || entry.details?.revisionOf || entry.details?.trashedAt || !ensureReader()) return openEditor(entryId);
        return state.reader.open(entryId);
    }

    function openEditor(entryId, date, skipDefaultTemplate, recordState) {
        if(document.documentElement.classList.contains('journal-locked'))return false;
        if(!entryId&&!skipDefaultTemplate){const template=Model.listTemplates?.(state.doc).find(item=>item.id===localStorage.getItem('chronicle.defaultTemplate'));if(template){composeFromTemplate(template,date);return;}}
        const entry = entryId ? (Model.listAllDiaryEntries ? Model.listAllDiaryEntries(state.doc) : entries()).find((e) => e.id === entryId) : null;
        if (entryId && !entry) { render(); return; }
        if(entry&&window.MobileJournalEvents?.isEventType(entry)){window.MobileChronicle.switchPane('review');window.MobileJournalReview.show('event-types');return;}
        state.editing = { id: entry ? entry.id : null, tags: entry ? entry.tags.slice() : [],
            images: entry ? entry.images.slice() : [], originalContent: entry ? entry.content : '', readOnly: Boolean(entry?.details?.revisionOf) };
        // 正文外的图片：以前单独加在附件里、没放进正文的（旧日记、导入的日记），在“附件与工具”里列出。
        state.editing.looseImages = window.ChronicleDiaryImages ? window.ChronicleDiaryImages.looseImages(state.editing.images, unpackSource(state.editing.originalContent).body) : state.editing.images.slice();

        const eventMode=recordState?.recordKind==='event'||window.MobileJournalEvents?.isEvent(entry||{});
        $('diaryEditorTitle').textContent = eventMode ? (entry?T('编辑事件'):T('记录事件')) : entry ? T('编辑日记') : T('写日记');
        const bodyInput=$('diaryContent');bodyInput.dataset.diaryPlaceholder ||= bodyInput.placeholder;bodyInput.placeholder=eventMode?T('补充说明（可选）'):bodyInput.dataset.diaryPlaceholder;
        $('diaryDate').value = keyToInput(entry ? entry.date : (date || todayKey()));
        $('diaryTitle').value = entry ? entry.title : '';
        $('diaryContent').value = unpackSource(state.editing.originalContent).body;
        $('diaryDeleteBtn').style.display = entry ? '' : 'none';
        $('diaryImageHint').textContent = '';

        renderCategorySelect(entry ? entry.category : '');
        renderEditorTags();
        renderEditorImages();
        $('diarySourceDetails')?.remove();

        $('diaryEditor').classList.add('show');
        $('diaryEditor').querySelector('.full-sheet-body').scrollTop=0;window.MobileJournalEditorLayout?.refresh();
        if (window.MobileJournalFeatures) window.MobileJournalFeatures.begin({ entry, recordState, editing: state.editing,
            getDoc: () => state.doc, media: state.media, onMediaChange: () => { renderEditorTags(); renderEditorImages(); window.MobileJournalFeatures.renderAttachments(); },
            onPersist: () => { state.onSave(); state.onChange(); render(); }, reopen: openEditor });
        state.editing.readOnly = Boolean(entry?.details?.revisionOf);
        $('diaryContent').readOnly = state.editing.readOnly;
        $('diarySaveBtn').disabled = state.editing.readOnly;
        $('diaryDeleteBtn').disabled = state.editing.readOnly;
        if(state.editing.readOnly)$('diaryEditorTitle').textContent=T('历史版本（只读）');
        for(const id of ['diaryDate','diaryTitle','diaryCategory','diaryNewTag','diaryAddTagBtn','diaryNewCategory','diaryAddCategoryBtn','diaryBodyImageBtn','diaryBodyCameraBtn','journalEmojiButton','journalTime','journalMood','journalFormat']){const control=$(id);if(control)control.disabled=state.editing.readOnly;}
        $('journalNativeFields')?.querySelectorAll('input,select').forEach(input=>input.disabled=state.editing.readOnly);
    }

    function composeFromTemplate(entry,date) {
        const templateDetails=window.ChronicleDiaryNative.detailsForEntry(entry);
        openEditor(null,date||todayKey(),true,templateDetails.recordKind==='event'?{recordKind:'event',event:templateDetails.event}:undefined);$('diaryTitle').value=entry.title||'';$('diaryContent').value=unpackSource(entry.content).body;
        state.editing.tags=(entry.tags||[]).slice();state.editing.images=(entry.images||[]).slice();state.editing.attachments=JSON.parse(JSON.stringify(entry.attachments||[]));
        state.editing.looseImages=window.ChronicleDiaryImages?window.ChronicleDiaryImages.looseImages(state.editing.images,$('diaryContent').value):state.editing.images.slice();
        $('diaryCategory').value=entry.category||'';window.MobileJournalFeatures?.applyTemplate(entry);window.MobileJournalFeatures?.syncBodyImages?.();renderEditorTags();renderEditorImages();
        window.MobileJournalFeatures?.renderAttachments();window.MobileJournalFeatures?.scheduleDraft();
    }

    function closeEditor() {
        if (window.MobileJournalFeatures) window.MobileJournalFeatures.end(true);
        $('diaryEditor').classList.remove('show');
        state.editing = { id: null, tags: [], images: [], originalContent: '' };
        // 从阅读页进的编辑器：关掉后回到阅读页，显示最新内容。
        state.reader?.refresh();
    }

    function renderCategorySelect(selected) {
        const select = $('diaryCategory');
        select.innerHTML = '';
        const none = document.createElement('option');
        none.value = '';
        none.textContent = T('未分类');
        select.appendChild(none);

        Model.listDiaryCategories(state.doc).forEach((category) => {
            const option = document.createElement('option');
            option.value = category.id;
            option.textContent = category.name;
            select.appendChild(option);
        });
        select.value = selected || '';
    }

    function renderEditorTags() {
        window.MobileJournalFeatures?.scheduleDraft();
        const host = $('diaryEditorTags');
        const known = Model.listDiaryTags(state.doc).slice();
        state.editing.tags.forEach((t) => { if (known.indexOf(t) < 0) known.push(t); });

        host.innerHTML = '';
        if (known.length === 0) {
            const hint = document.createElement('span');
            hint.className = 'chip-label';
            hint.textContent = T('还没有标签');
            host.appendChild(hint);
            return;
        }
        known.forEach((tag) => {
            const chip = document.createElement('button');
            const on = state.editing.tags.indexOf(tag) >= 0;
            chip.className = 'chip' + (on ? ' active' : '');
            chip.textContent = '#' + tag;
            chip.onclick = () => {
                const at = state.editing.tags.indexOf(tag);
                if (at >= 0) state.editing.tags.splice(at, 1);
                else state.editing.tags.push(tag);
                renderEditorTags();
            };
            host.appendChild(chip);
        });
    }

    function renderEditorImages() {
        const host = $('diaryImages');
        host.innerHTML = '';
        const loose = state.editing.looseImages || [];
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
            img.onclick = () => viewImage(id);
            attachImage(img, id);
            box.appendChild(img);

            const remove = document.createElement('button');
            remove.className = 'diary-image-remove';
            remove.textContent = '×';
            remove.onclick = (event) => {
                event.stopPropagation();
                if (state.editing.readOnly) return;
                state.editing.looseImages = (state.editing.looseImages || []).filter((x) => x !== id);
                state.editing.images = state.editing.images.filter((x) => x !== id);
                if (state.editing.attachments) state.editing.attachments = state.editing.attachments.filter(item => item.id !== id);
                renderEditorImages();
                window.MobileJournalFeatures?.scheduleDraft();
            };
            remove.disabled=Boolean(state.editing.readOnly);box.appendChild(remove);
            const insert=document.createElement('button');insert.type='button';insert.className='diary-image-insert';insert.textContent=T('插入正文');insert.disabled=Boolean(state.editing.readOnly);
            // 放到正文光标处（纯文本日记也不必改成 Markdown）。
            insert.onpointerdown=event=>event.preventDefault();insert.onclick=event=>{event.stopPropagation();if(state.editing.readOnly)return;window.MobileJournalFeatures?.insertExistingImage(id);};
            box.appendChild(insert);host.appendChild(box);
        });
        window.MobileJournalFeatures?.refreshAttachmentCount();
    }

    /**
     * 列表和网格一律用缩略图。直接拿几千万像素的原图当小图显示，
     * 光解码就要几百 MB 内存，手机 WebView 会直接卡死。
     */
    function attachImage(img, id) {
        if (!state.media) return;
        img.loading='lazy';img.classList.add('loading');
        state.media.thumbUrlFor(id).then((url) => {
            if (url) { img.src = url; img.classList.remove('loading'); }
        }).catch(() => {});
    }

    function viewImage(id) {
        if (!state.media) return;
        state.media.urlFor(id).then((url) => {
            if (!url) return;
            $('imageViewerImg').src = url;
            $('imageViewer').classList.add('show');
        });
    }

    function formatBytes(bytes) {
        if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
        return Math.round(bytes / 1024) + ' KB';
    }

    /** 提示这次加了多大、本月图片流量还剩多少 */
    function describeUploadState(addedBytes) {
        if (!state.media) return '';
        const parts = [];
        if (addedBytes > 0) parts.push(T('已添加 {size}（原图）', { size: formatBytes(addedBytes) }));

        const left = state.media.budgetLeft();
        const total = state.media.budgetTotal();
        if (left <= 0) {
            parts.push(T('本周期图片专项预算已用尽，已暂停上传图片；其他内容仍可尝试同步'));
        } else if (left < total * 0.2) {
            parts.push(T('本月剩余 {size}', { size: formatBytes(left) }));
        }
        return parts.join(T('　'));
    }

    function save() {
        if (state.editing.readOnly || document.documentElement.classList.contains('journal-locked')) return;
        const features = window.MobileJournalFeatures;
        if (features && (!features.canSave() || !features.read())) return;
        if (!$('diaryDate').value) { $('diaryDate').required = true; $('diaryDate').reportValidity(); return; }
        if (!state.editing.id && !$('diaryTitle').value.trim() && !$('diaryContent').value.trim()
            && !state.editing.images.length && !(state.editing.attachments || []).length && !features?.hasEventData()) { closeEditor(); return; }
        const existing = state.editing.id && state.doc.diary && state.doc.diary.entries[state.editing.id];
        // 图片跟着正文走：正文里的加上仍保留的正文外图片；附件里只留属于这篇日记的图片描述。
        const finalImages = window.ChronicleDiaryImages ? window.ChronicleDiaryImages.finalize({ body: $('diaryContent').value, loose: state.editing.looseImages || [], attachments: state.editing.attachments || [] }) : null;
        if (finalImages) { state.editing.images = finalImages.images; if (state.editing.attachments) state.editing.attachments = finalImages.attachments; }
        const result = (Model.saveDiaryEntryWithHistory || Model.saveDiaryEntry)(state.doc, {
            id: state.editing.id,
            date: inputToKey($('diaryDate').value),
            title: $('diaryTitle').value,
            content: window.ChronicleDiaryNative
                ? window.ChronicleDiaryNative.replaceBody(state.editing.originalContent, $('diaryContent').value)
                : window.ChronicleDiarySource ? window.ChronicleDiarySource.replaceBody(state.editing.originalContent, $('diaryContent').value)
                : $('diaryContent').value,
            category: $('diaryCategory').value,
            tags: state.editing.tags,
            images: state.editing.images,
            mood: state.editing.mood !== undefined ? state.editing.mood : existing && !existing.deleted ? existing.mood : '',
            moodBase: state.editing.moodBase,
            detailsBase: state.editing.detailsBase, details: state.editing.details,
            attachmentsBase: state.editing.attachmentsBase, attachments: state.editing.attachments
        });

        if (result && result.changed) {
            state.onSave(result);
            if (state.media) state.media.flushUploads().catch(() => {});
        }
        if (features) features.saved(result && result.id);
        closeEditor();
        render();
        state.onChange();
    }

    function remove() {
        if (state.editing.readOnly || document.documentElement.classList.contains('journal-locked')) return;
        if (!state.editing.id) return;
        if (!confirm(T('将这篇日记移入回收站？之后可以恢复。'))) return;
        (Model.trashDiaryEntry || Model.deleteDiaryEntry)(state.doc, state.editing.id);
        state.onSave();
        closeEditor();
        render();
        state.onChange();
    }

    function addTagFromInput() {
        const input = $('diaryNewTag');
        const name = input.value.trim().slice(0, 20);
        if (!name) return;
        if (state.editing.tags.indexOf(name) < 0) state.editing.tags.push(name);
        input.value = '';
        renderEditorTags();
    }

    function addCategory() {
        const input = $('diaryNewCategory');
        const name = input.value.trim().slice(0, 20);
        if (!name) return;
        const saved = Model.saveDiaryCategory(state.doc, { name: name });
        input.value = '';
        state.onSave();
        // 新建的类别直接选上，和“添加标签”会把标签加到这篇日记上一致。
        const created = (saved && saved.id) || Object.entries(state.doc.diary?.categories || {}).find(([, value]) => value && !value.deleted && value.name === name)?.[0];
        renderCategorySelect(created || $('diaryCategory').value);
        render();
    }

    /** 把日记里引用到但本地没有的图片提前拉下来 */
    function prefetchImages() {
        if (!state.media) return Promise.resolve(0);
        const all = Model.listAllDiaryEntries ? Model.listAllDiaryEntries(state.doc || Model.createEmptyDoc()) : entries();
        all.push(...(Model.collectCellSourceEntries?.(state.doc) || []));
        // 待办图片与日记附件同一个附件库：一起补传、提前下载缩略图。
        const ids = Model.collectDiaryImages(all), attachments = all.flatMap(entry => entry.attachments || []).concat(Model.collectTodoImages?.(state.doc) || []);
        const attachedIds=new Set(attachments.map(item=>item.id));
        const refs = attachments.concat(ids.filter(id => !attachedIds.has(id)));
        const reconcile = state.media.reconcileReferencedAttachments ? state.media.reconcileReferencedAttachments(refs) : Promise.resolve();
        return reconcile.then(() => Promise.all([state.media.ensureMany(ids), state.media.ensureAttachments ? state.media.ensureAttachments(attachments) : 0]))
            .then(() => state.media.flushUploads()).catch(() => 0);
    }

    function bindEvents() {
        $('diarySearch').oninput = () => {
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(() => {
                state.filter.keyword = $('diarySearch').value.trim();
                render();
            }, 200);
        };

        $('diaryNewBtn').onclick = () => openEditor(null, todayKey());
        $('diaryCancelBtn').onclick = closeEditor;
        $('diarySaveBtn').onclick = save;
        $('diaryDeleteBtn').onclick = remove;
        $('diaryAddTagBtn').onclick = addTagFromInput;
        $('diaryNewTag').onkeydown = (e) => { if (e.key === 'Enter') addTagFromInput(); };
        $('diaryAddCategoryBtn').onclick = addCategory;
        $('diaryNewCategory').onkeydown = (e) => { if (e.key === 'Enter') addCategory(); };
        $('imageViewer').onclick = () => $('imageViewer').classList.remove('show');
    }

    // ---------------------------------------------------------------
    // 对外接口
    // ---------------------------------------------------------------
    window.MobileDiary = {
        init: function (options) {
            state.onChange = options.onChange || function () {};
            state.onSave = options.onSave || function () {};
            state.media = MediaStore.create({
                storage: createFilesystemStorage() || createMemoryStorage(),
                getWebdav: options.getWebdav || function () { return null; },
                model: Model,
                // 流量统计要跨设备汇总，所以记在同步文档里
                getSyncDoc: function () { return state.doc; },
                // 图片专项预算只在同步到坚果云时生效（由 app.js 按当前服务器判断）；其他 WebDAV 服务不设上限。
                budgetApplies: options.budgetApplies,
                onUploaded: function (bytes) {
                    if (!state.doc) return;
                    Model.recordUpload(state.doc, options.deviceId || 'phone', bytes);
                    state.onSave();
                },
                log: function (msg) { console.log('[图片]', msg); }
            });
            window.ChronicleDiaryMarkdown?.configure({getMedia:()=>state.media,openAttachment:attachment=>window.MobileJournalReview?.openAttachment(attachment)});
            bindEvents();
            window.ChronicleTextIndent?.bind($('diaryContent'));
            if (window.MobileJournalFeatures) window.MobileJournalFeatures.initialize();
            window.MobileJournalReview?.initializeSettings();
            window.MobileJournalEvents?.install(kind=>{if(!['all','diary','event'].includes(kind))return;state.filter.kind=kind;localStorage.setItem(RECORD_KIND_KEY,{all:'all',diary:'diaries',event:'events'}[kind]);render();});
        },
        setDoc: function (doc,options={}) {
            state.doc = doc;state.browsingCache = null;window.MobileJournalFeatures?.refreshCalendarLinkNotice();if(options.render===false)return;
            render();
            prefetchImages();
            window.MobileJournalReview?.refresh();
            window.MobileJournalFeatures?.refreshTemplates();
        },
        render: render,
        getDoc: () => state.doc,
        getMedia: () => state.media,
        describeUpload: describeUploadState,
        renderEditorImages: () => renderEditorImages(),
        persist: result => { state.onSave(result); state.onChange(); render(); },
        // 旧日记换成新写法（2.45）：以前单独挂在附件里、或为了插图改成 Markdown 的日记，换成图片直接在正文里。
        // 由 app.js 在第一次同步成功后调用（没开同步时启动即调用）；正在编辑的那篇这次跳过。旧版本进“编辑历史”。
        convertOldImages: function () {
            const Images = window.ChronicleDiaryImages, Native = window.ChronicleDiaryNative;
            if (!state.doc || !Images || !Images.convertOldImages || !Native) return 0;
            const editing = $('diaryEditor').classList.contains('show') && state.editing ? [state.editing.id] : [];
            const result = Images.convertOldImages(state.doc, { Model, Native, skip: editing });
            if (result.failed.length) console.error('有 ' + result.failed.length + ' 篇旧日记没能换成新写法，已原样保留');
            if (!result.converted.length) return 0;
            state.onSave({ calendarChanges: result.calendarChanges });
            state.onChange();
            render();
            return result.converted.length;
        },
        composeFromTemplate,
        openEditor: openEditor,
        // 打开已有的一篇日记：先进阅读页（点“编辑”再进编辑器）。
        openEntry: openEntry,
        isReading: function () { return Boolean(state.reader?.isOpen()); },
        closeReader: function () { state.reader?.close(); },
        saveEditor: save,
        openForDate: function (dateKey) {
            if(document.documentElement.classList.contains('journal-locked'))return;
            const found=window.ChronicleCalendarJournal?window.ChronicleCalendarJournal.listForDate(state.doc,dateKey):entries().filter(e=>e.date===dateKey&&!window.MobileJournalEvents?.isEvent(e));
            if(found.length===1)openEntry(found[0].id);else if(found.length>1)window.MobileChronicle.openJournalDay(dateKey);else openEditor(null,dateKey);
        },
        dateCounts: function () {
            return Model.diaryDateCounts(state.doc,'diary');
        },
        eventDateCounts:()=>Model.diaryDateCounts(state.doc,'event'),
        flushUploads: function () {
            return state.media ? state.media.flushUploads() : Promise.resolve(0);
        },
        prefetchImages: prefetchImages,
        isEditing: function () { return $('diaryEditor').classList.contains('show'); },
        todayKey: todayKey
    };
})();
