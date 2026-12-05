/* Chronicle desktop journal: native metadata, reading, attachments and recovery. */
(function () {
    'use strict';
    const Model = window.CalendarSyncModel, Native = window.ChronicleDiaryNative, Context = window.ChronicleDiaryContext;
    const $ = id => document.getElementById(id), copy = value => JSON.parse(JSON.stringify(value));
    const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = String(text); return n; };
    const button = (text, fn, className = 'journal-tool-button') => { const n = el('button', className, text); n.type = 'button'; n.onclick = fn; return n; };
    const get = key => appStorage.getItem(key), set = (key, value) => appStorage.setItem(key, String(value));
    const DRAFT_KEY = 'chronicleDiaryDrafts';
    let view = get('journalView') || 'list', explorer, draftTimer, recording, currentStream, recordingGeneration = 0, recordingStartPending = false, emojiPicker;
    // 正文里的图片（shared/diary-images.js）：每次打开编辑器新建，关闭时释放，图片不会插进另一篇日记。
    let bodyImages = null;
    let recordKind = get('journalRecordKind') || 'diaries', eventView, eventViewMode;
    let linkedEvents = new Map(), markdownEditor;
    const Events = window.ChronicleDiaryEvents;
    // These entries come from Model.listDiaryEntries and already contain resolved
    // native fields. Resolving the original capsule again for every filter makes
    // changing views scale with the size of the entire archive.
    function listedEvent(entry) { return Boolean(entry && !entry.deleted && entry.details?.recordKind === 'event'); }
    function prepareCards(entries) { linkedEvents = new Map(); entries.filter(listedEvent).forEach(entry => { const id = Events.readEvent(entry).linkedDiaryId; if (id) { if (!linkedEvents.has(id)) linkedEvents.set(id, []); linkedEvents.get(id).push(entry); } }); }
    function matchesRecordKind(entry) { return recordKind === 'all' || (recordKind === 'events' ? listedEvent(entry) : !listedEvent(entry)); }
    let capabilities = { location: !window.require };
    const ipc = (() => { try { return window.require && window.require('electron').ipcRenderer; } catch (_) { return null; } })();
    async function invoke(channel, data) { if (!ipc) throw new Error(T('该操作需要桌面版')); const result = await ipc.invoke(channel, data); if (result?.status === 'error') throw new Error(result.error || T('操作未完成')); return result; }
    function drafts() { try { return JSON.parse(get(DRAFT_KEY) || '{}'); } catch (_) { return {}; } }
    function saveDraftMap(map) { set(DRAFT_KEY, JSON.stringify(map)); }
    function removeDraft(id) { const map = drafts(); delete map[id]; saveDraftMap(map); }
    function filteredEntries() {
        const all = diaryEntries(), categoryIds = new Set(Model.listDiaryCategories(loadDiaryDoc()).map(c => c.id));
        const unclassified = diaryFilter.category === DIARY_UNCATEGORIZED_FILTER;
        const query = { ...diaryFilter, category: unclassified ? '' : diaryFilter.category };
        const searchable = String(query.keyword ?? '').trim() ? all.map(e => ({ ...e, content: Native.visibleBody(e.content) })) : all;
        const matched = Model.searchDiary(searchable, query);
        const ids = new Set(matched.filter(e => (!unclassified || !e.category || !categoryIds.has(e.category)) &&
            (!diaryFilter.date || canonicalDiaryDate(e.date) === diaryFilter.date)).map(e => e.id));
        return all.filter(e => ids.has(e.id) && matchesRecordKind(e));
    }
    function setView(next, opts = {}) {
        view = next; set('journalView', next === 'history' ? 'list' : next);
        if ($('journalViewSelect')) $('journalViewSelect').value = next === 'history' ? 'list' : next;
        if (next === 'list') renderDiaryList(); else renderAlternate(opts);
    }
    function ensureExplorer() {
        if (explorer) return;
        explorer = window.ChronicleDiaryExplorer.create({ getDoc: loadDiaryDoc, getMedia: getDiaryMedia, getEntries: filteredEntries,
            onSave: () => { saveDiaryDoc(); renderCalendar(); }, openEntry: id => openDiaryEntry(id), openAttachment,
            composeFromTemplate, getSetting: get, setSetting: set,
            getDrafts: () => Object.values(drafts()).map(d => ({ ...d, content: d.body || '', details: d.fields?.details })),
            resumeDraft, removeDraft, contextMenu: true });
    }
    function renderAlternate(opts = {}) {
        if (!Native || !window.ChronicleDiaryExplorer) return false;
        ensureExplorer();
        let host = $('journalExplorer');
        if (!host) { host = el('div'); host.id = 'journalExplorer'; $('diaryList').insertAdjacentElement('afterend', host); }
        const alternate = view !== 'list'; host.hidden = !alternate; $('diaryList').hidden = alternate;
        $('diaryOnThisDay').hidden = alternate;
        if (eventView && eventViewMode === view) { eventView.refresh(); return true; }
        if (eventView) { eventView.dispose(); eventView = null; }
        if (!alternate) return false;
        if (['events', 'event-types', 'event-stats'].includes(view)) {
            eventView = window.ChronicleDiaryEventUI.render(host, view, { getDoc: loadDiaryDoc, onSave: () => { saveDiaryDoc(); renderCalendar(); }, openEntry: id => openDiaryEntry(id), onCreateEvent: newEvent });
            eventViewMode = view;
            return true;
        }
        explorer.render(host, view, opts);
        return true;
    }
    function mountEventEditor(state) {
        state.eventEditor?.dispose(); $('journalEventFields')?.remove();
        if (state.details.recordKind !== 'event') return;
        const host = el('div'); host.id = 'journalEventFields'; $('journalPrimaryMeta').insertAdjacentElement('afterend', host);
        state.eventEditor = window.ChronicleDiaryEventUI.mountEditor(host, { doc: loadDiaryDoc(), entry: { details: state.details }, state, onChange: scheduleDraft });
        if (state.readOnly) host.querySelectorAll('input,select,button,textarea').forEach(control => { control.disabled = true; });
        $('diaryEditorTitle').textContent = state.id ? T('编辑事件') : T('记录事件');
    }
    function newEvent(typeId) {
        if (window.ChronicleJournalSettings?.isLocked()) { window.ChronicleJournalSettings.requestUnlock().then(ok => { if (ok) newEvent(typeId); }); return; }
        const types = Events.listEventTypes(loadDiaryDoc());
        if (!typeId) {
            if (!types.length) { setView('event-types'); return; }
            const mask = el('div', 'jls-overlay'), box = el('section', 'jls-dialog'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', T('记录事件'));
            const body = el('div', 'jls-body'); body.append(el('h3', '', T('选择事件类型')));
            const picker = el('select', 'journal-event-type-picker'); picker.setAttribute('aria-label', T('事件类型'));
            types.forEach(entry => { const option = el('option', '', Events.readEventType(entry).name); option.value = entry.id; picker.append(option); });
            const footer = el('div', 'jls-footer'); footer.append(button(T('取消'), () => mask.remove()), button(T('开始记录'), () => { const id = picker.value; mask.remove(); newEvent(id); }));
            body.append(picker); box.append(body, footer); mask.append(box); mask.onclick = event => { if (event.target === mask) mask.remove(); }; document.body.append(mask); picker.focus(); return;
        }
        const type = Events.getEventType(loadDiaryDoc(), typeId); if (!type) return;
        openDiaryEditor(null); const state = diaryEditing, definition = Events.readEventType(type);
        state.details.recordKind = 'event'; state.details.event = Events.normalizeEvent({ typeId, kind: definition.kind, unit: definition.unit });
        $('diaryTitle').value = definition.name; $('diaryContent').value = ''; $('diaryCategory').value = '';
        state.images = []; state.attachments = []; state.tags = []; $('journalFormat').value = 'plain'; refreshWritingFormat();
        mountEventEditor(state); renderDiaryEditorImages(); renderDiaryEditorTags(); renderAttachments(state);
        state.initialForm = JSON.stringify(draftSnapshot(state));
    }
    function field(parent, label, id, type = 'text', value = '') {
        const wrap = el('label', 'journal-native-field'); wrap.append(el('span', '', label));
        const input = el('input'); input.id = id; input.type = type; input.value = value ?? '';
        input.oninput = () => { input.dataset.changed = 'true';if(diaryEditing){diaryEditing.contextInputVersions=diaryEditing.contextInputVersions||{};diaryEditing.contextInputVersions[id]=(diaryEditing.contextInputVersions[id]||0)+1;} scheduleDraft(); };
        wrap.append(input); parent.append(wrap); return input;
    }
    function select(parent, label, id, choices, value) {
        const wrap = el('label', 'journal-native-field'); wrap.append(el('span', '', label));
        const input = el('select'); input.id = id;
        if (value && !choices.some(x => x[0] === value)) choices.push([value, value]);
        choices.forEach(([key, name]) => { const option = el('option', '', name); option.value = key; input.append(option); });
        input.value = value || ''; input.onchange = () => { input.dataset.changed = 'true';if(diaryEditing){diaryEditing.contextInputVersions=diaryEditing.contextInputVersions||{};diaryEditing.contextInputVersions[id]=(diaryEditing.contextInputVersions[id]||0)+1;} scheduleDraft(); };
        wrap.append(input); parent.append(wrap); return input;
    }
    function checkbox(parent, text, id, checked) {
        const label = el('label', 'journal-native-check'), input = el('input'); input.type = 'checkbox'; input.id = id; input.checked = Boolean(checked);
        input.onchange = scheduleDraft; label.append(input, document.createTextNode(text)); parent.append(label); return input;
    }
    function openEditor(entry, state) {
        state.contextIsNew=!entry;state.contextInputVersions={};state.contextAuto={};state.details = entry ? Native.detailsForEntry(entry) : Native.createDetails({ device: Context.browserDevice(), timeZone: Context.timeZone() });
        if(!entry&&!Context.isToday($('diaryDate').value))state.details.occurredAt=null;
        state.detailsBase = copy(state.details);
        state.attachments = copy(entry?.attachments || []); state.attachmentsBase = copy(state.attachments);
        state.moodBase = entry?.mood || ''; state.draftId = 'draft_' + crypto.randomUUID();
        state.readOnly = Boolean(state.details.trashedAt || state.details.revisionOf);
        state.initialForm = null;
        state.lastAttachmentCount = undefined;
        $('journalEditorStatus').textContent = '';
        const old = $('journalNativeEditor'); if (old) old.remove();
        $('journalTimeSlot').replaceChildren();
        $('journalFormatSlot').replaceChildren();
        $('journalDisplaySection')?.remove();
        $('journalEditorTools')?.remove();
        $('journalAttachmentSection').open = false;
        const host = el('details', 'journal-native-editor journal-native-more journal-secondary'); host.id = 'journalNativeEditor';
        host.append(el('summary', '', T('心情、地点、天气与记录信息')));
        const hostBody = el('div', 'journal-secondary-body'); host.append(hostBody);
        // 心情用得少，收进这个折叠菜单的第一项，不再单独占一行。
        const moodSlot = el('div', 'journal-native-grid journal-location-grid journal-mood-grid'); hostBody.append(moodSlot);
        const display = el('details', 'journal-secondary'); display.id = 'journalDisplaySection';
        display.append(el('summary', '', T('显示选项')));
        const displayBody = el('div', 'journal-secondary-body'); display.append(displayBody);
        const main = el('div', 'journal-native-grid journal-display-grid');
        const parts = Native.dateTimeParts(state.details.occurredAt, state.details.timeZone);
        field($('journalTimeSlot'), T('记录时间'), 'journalTime', 'time', parts?.time || '');
        const moodSelect = select(moodSlot, T('心情'), 'journalMood', [['', T('未选择')], ['😊 开心', T('😊 开心')], ['😌 平静', T('😌 平静')], ['🤩 兴奋', T('🤩 兴奋')], ['😴 疲惫', T('😴 疲惫')], ['😟 焦虑', T('😟 焦虑')], ['😢 难过', T('😢 难过')], ['😠 生气', T('😠 生气')]], entry?.mood || '');
        // 共用的心情选择：常用心情、用过的心情，最后一项“自定义…”可以自己输入（与手机端一致）。
        window.ChronicleMoodPicker?.attach(moodSelect, { value: entry?.mood || '', entries: window.CalendarSyncModel.listDiaryEntries(loadDiaryDoc()), onChange: () => { moodSelect.dataset.changed = 'true'; scheduleDraft(); } });
        select($('journalFormatSlot'), T('正文格式'), 'journalFormat', [['plain', T('纯文本')], ['markdown', 'Markdown']], state.details.format);
        const savedColor = state.details.appearance?.color || '', customColor = /^#[a-f0-9]{6}$/i.test(savedColor) && savedColor.toLowerCase() !== '#f8f8f8';
        const background = field(main, T('背景颜色'), 'journalBackground', 'color', customColor ? savedColor : '#fafaf6');
        // 恢复默认：保存时清掉自定义底色，列表和阅读页回到主题默认颜色。
        const resetColor = button(T('恢复默认'), () => { background.value = '#fafaf6'; background.dataset.changed = 'true'; background.dataset.reset = 'true'; resetColor.dataset.available = ''; resetColor.disabled = true; scheduleDraft(); }, 'journal-tool-button journal-color-reset');
        resetColor.id = 'journalBackgroundReset'; resetColor.title = T('去掉自定义底色，回到主题默认颜色'); resetColor.dataset.available = customColor ? 'true' : ''; resetColor.disabled = !customColor;
        background.addEventListener('input', () => { delete background.dataset.reset; resetColor.dataset.available = 'true'; resetColor.disabled = Boolean(state.readOnly); });
        const colorRow = el('span', 'journal-color-row'); background.replaceWith(colorRow); colorRow.append(background, resetColor);
        displayBody.append(main);
        const linkInfo = $('journalLinkInfo'); linkInfo.hidden = !state.details.calendarLink?.active; linkInfo.textContent = '';
        if (state.details.calendarLink?.active) {
            const link = state.details.calendarLink, tableName = typeof tables !== 'undefined' ? tables[link.tableId]?.name : '';
            linkInfo.append(document.createTextNode(T('正文已关联「{name}」· {date}。', { name: tableName || T('日历'), date: link.dateKey })),button(T('解除关联并移入回收站'),()=>unlinkFromEditor(state)));
            linkInfo.querySelector('button').id='journalUnlinkCalendar';
            Object.assign(linkInfo.querySelector('button').style,{maxWidth:'100%',minHeight:'44px',whiteSpace:'normal'});
        }
        const extra = el('div', 'journal-place-details');
        const grid = el('div', 'journal-native-grid journal-location-grid');
        field(grid, T('地点'), 'journalAddress', 'text', state.details.location?.address);
        field(grid, T('天气'), 'journalWeather', 'text', state.details.weather?.condition);
        field(grid, T('温度'), 'journalTemperature', 'text', state.details.weather?.temperature);
        const lat = field(grid, T('纬度'), 'journalLatitude', 'number', state.details.location?.latitude); lat.step = 'any'; lat.min = '-90'; lat.max = '90';
        const lon = field(grid, T('经度'), 'journalLongitude', 'number', state.details.location?.longitude); lon.step = 'any'; lon.min = '-180'; lon.max = '180';
        extra.append(grid);
        const actions = el('div', 'journal-inline-actions');
        if (capabilities.location) actions.append(button(T('获取当前位置'), () => captureContext(state, true)));
        actions.append(button(T('按坐标获取当前天气'), () => updateWeather(state)));
        extra.append(actions);
        const recordInfo = el('p', 'journal-record-info'); recordInfo.id = 'journalDeviceInfo';
        recordInfo.textContent = [state.details.device?.name || T('设备未记录'), state.details.recordedAt ? T('记录于 {time}', { time: Context.formatTimestamp(state.details.recordedAt,state.details.timeZone) }) : '', state.details.modifiedAt ? T('修改于 {time}', { time: Context.formatTimestamp(state.details.modifiedAt,state.details.timeZone) }) : ''].filter(Boolean).join(' · ');
        extra.append(recordInfo); hostBody.append(extra);
        const flags = el('div', 'journal-inline-actions'); checkbox(flags, T('置顶'), 'journalPinned', state.details.pinnedAt); checkbox(flags, T('隐藏日记', null, 'action'), 'journalHidden', state.details.hidden); displayBody.append(flags);
        const hint = el('p', 'journal-context-hint'); hint.id = 'journalContextHint'; hostBody.append(hint);
        const toolbar = el('div', 'journal-inline-actions');
        // 工具不多，全部直接排出来，不再收进“更多工具”下拉；纯文本预览已去掉（Markdown 自带预览）。
        const copyBody = () => { const text = $('diaryContent').value; if (window.require) window.require('electron').clipboard.writeText(text); else navigator.clipboard?.writeText(text); if ($('journalEditorStatus')) $('journalEditorStatus').textContent = T('已复制正文'); };
        // “插入时间”已去掉（用户觉得没用，2.48）。
        toolbar.append(button(T('复制正文'), copyBody), button(T('保存为模板'), saveAsTemplate));
        if (entry) toolbar.append(button(T('编辑历史'), () => { saveCurrentDiary(); switchWorkspace('journal'); setView('history', { entryId:entry.id }); }));
        toolbar.id = 'journalEditorTools';
        $('journalToolSlot').append(toolbar);
        $('journalPrimaryMeta').insertAdjacentElement('afterend', display);
        $('journalAttachmentSection').insertAdjacentElement('afterend', host);
        let preview = $('journalReadPreview'); if (!preview) { preview = el('div', 'journal-read-preview'); preview.id = 'journalReadPreview'; $('diaryContent').insertAdjacentElement('afterend', preview); } preview.hidden = true; $('diaryContent').hidden = false;
        if (!markdownEditor) markdownEditor = window.ChronicleMarkdownEditor?.attach({ textarea: $('diaryContent'), preview,
            // 旧日记只记了编号的图片（没有附件描述）也能在预览里显示。
            renderPreview: (host, text) => window.ChronicleDiaryMarkdown.render(host, text, { format: 'markdown', attachments: window.ChronicleDiaryAttachments ? window.ChronicleDiaryAttachments.list(diaryEditing) : (diaryEditing.attachments || []) }) });
        markdownEditor?.setReadOnly(state.readOnly); refreshWritingFormat();
        $('journalFormat').addEventListener('change', refreshWritingFormat);
        mountBodyImages(state);
        let attachments = $('journalAttachmentList'); if (!attachments) { attachments = el('div', 'journal-attachments'); attachments.id = 'journalAttachmentList'; $('diaryImages').insertAdjacentElement('afterend', attachments); }
        const mediaTools = $('journalMediaTools');
        if (!$('journalAttachmentInput')) {
            const picker = el('input'); picker.id = 'journalAttachmentInput'; picker.type = 'file'; picker.multiple = true; picker.hidden = true; picker.onchange = event => addFiles(Array.from(event.target.files || []), stateForEditor());
            const addFile = button(T('添加文件'), () => picker.click()); addFile.title = T('添加音频、视频或其他文件');
            mediaTools.append(addFile, button(T('录音 / 停止'), toggleRecording), picker); }
        renderAttachments(state);
        $('diaryContent').readOnly = state.readOnly; $('diaryTitle').readOnly = state.readOnly;
        $('diaryEmojiButton').disabled = state.readOnly;
        if ($('diaryImageButton')) $('diaryImageButton').disabled = state.readOnly;
        document.querySelector('#diaryEditorOverlay .primary-btn').disabled = state.readOnly;
        host.querySelectorAll('input,select,button').forEach(control => { control.disabled = state.readOnly; });
        document.querySelectorAll('#journalPrimaryMeta input,#journalPrimaryMeta select,#journalPrimaryMeta button,#journalDisplaySection input,#journalDisplaySection select,#journalDisplaySection button,#journalAttachmentSection input,#journalAttachmentSection button,#journalAttachmentSection select').forEach(control => { control.disabled = state.readOnly; });
        resetColor.disabled = state.readOnly || !resetColor.dataset.available;
        if (state.readOnly) hint.textContent = T('这是回收站或历史版本。请在对应页面恢复后编辑。');
        for (const id of ['diaryDate', 'diaryTitle', 'diaryContent', 'diaryCategory']) $(id).addEventListener('input', scheduleDraft, { once: false });
        if (!entry) { const template = Model.listTemplates(loadDiaryDoc()).find(item => item.id === get('journalDefaultTemplate')); if (template) applyTemplate(template, state); }
        mountEventEditor(state);
        state.initialForm = JSON.stringify(draftSnapshot(state));
        const preference=Context.autoPreference(get('journalAutoContext'));
        if(Context.isToday($('diaryDate').value)&&state.details.recordKind!=='event'&&!state.readOnly){
            if(!capabilities.location)hint.textContent=T('时间与设备可自动记录；地点和天气可手动填写。');
            else if(preference==='prompt'){hint.append(document.createTextNode(T('是否自动记录当天日历和日记的地点、天气？天气只接收近似坐标。')),button(T('开启自动记录'),()=>{set('journalAutoContext','auto');captureContext(state,false);}),button(T('暂不开启'),()=>{set('journalAutoContext','off');hint.replaceChildren();}));}
            else if(preference==='auto'&&(!Context.groupHasValue('location',state.details.location)||!Context.groupHasValue('weather',state.details.weather)))captureContext(state,false);
        }
        if(!entry||Context.isToday($('diaryDate').value)&&!Context.groupHasValue('device',state.details.device))captureDevice(state);
    }

    function stateForEditor() { return diaryEditing; }
    function unlinkFromEditor(state){
        if(diaryEditing!==state||state.readOnly||!state.id)return;
        const doc=loadDiaryDoc(),entry=doc.diary.entries[state.id];if(!entry||!window.ChronicleCalendarJournal.unlinkDetails(doc,entry))return;
        const entries={...doc.diary.entries},tags={...doc.diary.tags},link=entry.details?.calendarLink,table=link&&doc.tables?.[link.tableId],days=table&&{...table.days};
        state.unlinkCalendarAt=Date.now();state.contextCancelled=true;
        try{saveCurrentDiary();}
        catch(_){doc.diary.entries=entries;doc.diary.tags=tags;if(table)table.days=days;$('journalEditorStatus').textContent=T('解除关联未能保存，原日记和日历已保留；输入仍在，可重新保存。');}
    }
    function numberValue(id, original) { const input = $(id); if (!input || !input.dataset.changed) return original; return input.value === '' ? null : Number(input.value); }
    function readEditor(state, options = {}) {
        if(!Context.isToday($('diaryDate').value)&&Object.keys(state.contextAuto||{}).length){
            const current=copy(state.details);
            for(const[group,fields]of Object.entries(CONTEXT_FIELDS)){current[group]={...(current[group]||{})};for(const[id,key]of fields)current[group][key]=key==='latitude'||key==='longitude'?numberValue(id,current[group][key]??null):$(id).value;}
            const restored=Context.retractCaptured(current,state.contextAuto,CONTEXT_FIELDS,state.contextInputVersions||{});
            for(const[group,fields]of Object.entries(CONTEXT_FIELDS)){state.details[group]=restored[group];for(const[id,key]of fields)$(id).value=restored[group]?.[key]??'';}
            state.contextAuto={};contextStopped(state);
        }
        const details = copy(state.details), base = state.detailsBase;
        const inferredHistoricalTime = state.contextIsNew && !Context.isToday($('diaryDate').value) && !state.contextInputVersions?.journalTime;
        if (inferredHistoricalTime||!$('journalTime').value&&state.contextInputVersions?.journalTime) details.occurredAt = null;
        else if ($('journalTime').value) details.occurredAt = Native.timestampForDateTime($('diaryDate').value, $('journalTime').value, details.timeZone, details.occurredAt);
        details.format = $('journalFormat').value;
        details.pinnedAt = $('journalPinned').checked ? (details.pinnedAt || Date.now()) : 0;
        details.hidden = $('journalHidden').checked;
        details.location = { ...(details.location || {}), address: $('journalAddress').value,
            latitude: numberValue('journalLatitude', details.location?.latitude ?? null), longitude: numberValue('journalLongitude', details.location?.longitude ?? null) };
        details.weather = { ...(details.weather || {}), condition: $('journalWeather').value, temperature: $('journalTemperature').value };
        if ($('journalBackground').dataset.changed) details.appearance = { ...(details.appearance || {}), color: $('journalBackground').dataset.reset ? '' : $('journalBackground').value };
        if (state.eventEditor) Object.assign(details, state.eventEditor.read(options));
        if(state.unlinkCalendarAt){const latest=state.id&&loadDiaryDoc().diary.entries[state.id],patch=latest&&window.ChronicleCalendarJournal.unlinkDetails(loadDiaryDoc(),latest,state.unlinkCalendarAt);if(!patch)throw Error(T('关联已改变，请重新打开后确认；输入仍保留。'));Object.assign(details,patch);}
        // 图片跟着正文走：正文里的加上仍保留的正文外图片；附件里只留属于这篇日记的图片描述。
        const images = window.ChronicleDiaryImages?.finalize({ body: $('diaryContent').value, loose: state.looseImages || [], attachments: state.attachments });
        if (images) state.images = images.images;
        return { details, detailsBase: base, mood: $('journalMood').value, moodBase: state.moodBase,
            attachments: images ? images.attachments : state.attachments.filter(a => a.kind !== 'image' || state.images.includes(a.id)), attachmentsBase: state.attachmentsBase };
    }
    function draftSnapshot(state) {
        if (!$('journalTime')) return null;
        return { id: state.draftId, entryId: state.id, date: $('diaryDate').value, title: $('diaryTitle').value,
            body: $('diaryContent').value, category: $('diaryCategory').value, tags: copy(state.tags), images: copy(state.images),
            originalContent: state.originalContent, fields: readEditor(state, { validate: false }) };
    }
    function scheduleDraft() {
        clearTimeout(draftTimer); draftTimer = setTimeout(persistDraft, 1200);
    }
    function persistDraft() {
        if ($('diaryEditorOverlay').style.display !== 'flex' || diaryEditing.readOnly || !diaryEditing.draftId) return;
        let snapshot; try { snapshot = draftSnapshot(diaryEditing); } catch (_) { snapshot = { id: diaryEditing.draftId, entryId: diaryEditing.id, date: $('diaryDate').value, title: $('diaryTitle').value, body: $('diaryContent').value, category: $('diaryCategory').value, tags: copy(diaryEditing.tags), images: copy(diaryEditing.images), originalContent: diaryEditing.originalContent, fields: { details: copy(diaryEditing.details), detailsBase: copy(diaryEditing.detailsBase), attachments: copy(diaryEditing.attachments), attachmentsBase: copy(diaryEditing.attachmentsBase), mood: $('journalMood').value } }; }
        if (!snapshot || JSON.stringify(snapshot) === diaryEditing.initialForm) return;
        const map = drafts(); map[snapshot.id] = { ...snapshot, savedAt: Date.now() }; saveDraftMap(map);
    }
    // keepDraft：Esc 关闭时先保存未提交的输入到草稿箱；“取消”按钮仍明确丢弃。
    function closeEditor(state, options = {}) {
        if (options.keepDraft) { clearTimeout(draftTimer); try { persistDraft(); } catch (_) { /* 草稿保存失败时保留原有草稿记录 */ } }
        if(!state.savedEntryId||!state.contextSaveConfirmed)state.contextCancelled=true;
        emojiPicker?.close();
        markdownEditor?.setMode('edit');
        state.eventEditor?.dispose();
        recordingGeneration++; recordingStartPending = false;
        clearTimeout(draftTimer); if (state.draftId && !options.keepDraft) removeDraft(state.draftId);
        bodyImages?.destroy(); bodyImages = null;
        if (recording) { recording.ondataavailable = null; recording.onstop = null; if (recording.state !== 'inactive') recording.stop(); }
        if (currentStream) currentStream.getTracks().forEach(track => track.stop()); currentStream = null; recording = null;
    }
    function resumeDraft(draft) {
        const originalEntry = draft.entryId && loadDiaryDoc().diary.entries[draft.entryId];
        openDiaryEditor(originalEntry && !originalEntry.deleted ? draft.entryId : null, inputValueToDateKey(draft.date));
        diaryEditing.restoringDraft = true;
        $('diaryDate').value = draft.date; $('diaryTitle').value = draft.title; $('diaryContent').value = draft.body; $('diaryCategory').value = draft.category;
        diaryEditing.tags = copy(draft.tags || []); diaryEditing.images = copy(draft.images || []); diaryEditing.originalContent = draft.originalContent || '';
        const current = diaryEditing; current.details = copy(draft.fields.details); current.detailsBase = copy(draft.fields.detailsBase); current.attachments = copy(draft.fields.attachments); current.attachmentsBase = copy(draft.fields.attachmentsBase);
        // The saved carrier contains older field clocks; a local draft is the
        // authoritative editor snapshot until it is submitted. Restore its
        // fields without letting the original carrier replace half-filled input.
        const virtual = { id: current.id, content: draft.body, details: current.details, attachments: current.attachments, mood: draft.fields.mood };
        openEditor(virtual, current); current.detailsBase = copy(draft.fields.detailsBase); current.attachmentsBase = copy(draft.fields.attachmentsBase); current.originalContent = draft.originalContent || ''; current.moodBase = draft.fields.moodBase ?? current.moodBase; $('diaryContent').value = draft.body; current.draftId = draft.id; markdownEditor?.refresh();
        current.looseImages = window.ChronicleDiaryImages ? window.ChronicleDiaryImages.looseImages(current.images, draft.body) : current.images.slice(); bodyImages?.sync(true);
        renderDiaryEditorTags(); renderDiaryEditorImages();
    }
    const CONTEXT_FIELDS={location:[['journalAddress','address'],['journalLatitude','latitude'],['journalLongitude','longitude']],weather:[['journalWeather','condition'],['journalTemperature','temperature']]};
    function contextRetryNotice(){
        $('journalContextRecovery')?.remove();const notice=el('p','journal-context-hint',T('地点、天气未能记录，原日记已保留。重新打开这篇日记可重试获取。'));
        notice.id='journalContextRecovery';notice.setAttribute('role','status');$('diaryList')?.prepend(notice);
    }
    function contextStopped(state){
        if(diaryEditing!==state||$('diaryEditorOverlay').style.display!=='flex'||!$('journalContextHint'))return;
        $('journalContextHint').textContent=Context.isToday($('diaryDate').value)?T('本次获取已停止，已有信息保留；可点击获取当前位置重试。'):T('日期已改变，已停止获取当前环境；历史信息请手动填写。');
    }
    function contextBlocked(entry,details){return ['location','weather','device'].filter(group=>!Context.groupHasValue(group,details[group])&&Object.entries(entry?.detailsClocks||{}).some(([key,clock])=>(key==='details.'+group||key.startsWith('details.'+group+'.'))&&clock>(entry?.createdAt||0)));}
    function contextRequest(state,explicit){const id=state.id||state.savedEntryId,entry=id&&loadDiaryDoc().diary.entries[id],base=readEditor(state,{validate:false}).details;return{date:$('diaryDate').value,base,docBase:entry?Native.detailsForEntry(entry):copy(base),clocks:copy(entry?.detailsClocks||{}),versions:{...state.contextInputVersions},explicit,blocked:contextBlocked(entry,base)};}
    function applyContext(state,result,request){
        if(state.restoringDraft||state.contextCancelled||state.readOnly||state.details.recordKind==='event'||document.hidden||window.ChronicleJournalSettings?.isLocked?.())return contextStopped(state);
        if(request.date&&!Context.isToday(request.date))return contextStopped(state);if(!request.explicit&&Context.autoPreference(get('journalAutoContext'))!=='auto'){result={device:result.device};}
        const dirtyGroups=Object.entries(CONTEXT_FIELDS).filter(([,fields])=>fields.some(([id])=>(state.contextInputVersions?.[id]||0)!==(request.versions[id]||0))).map(([group])=>group);
        if(diaryEditing===state&&$('diaryEditorOverlay').style.display==='flex'){
            if($('diaryDate').value!==request.date)return contextStopped(state);const current=readEditor(state).details;if(current.hidden||current.trashedAt||current.template||current.draft||current.revisionOf||current.recordKind==='event')return contextStopped(state);const patch=Context.capturedPatch(request.base,current,result,{replace:request.explicit,provisionalDevice:state.contextIsNew,dirtyGroups,blockedGroups:request.explicit?[]:request.blocked});
            const entry=state.id&&loadDiaryDoc().diary.entries[state.id];if(entry){const latest=Native.detailsForEntry(entry);if(entry.deleted||entry.date!==inputValueToDateKey(request.date)||latest.hidden||latest.trashedAt||latest.template||latest.draft||latest.revisionOf||latest.recordKind==='event')return contextStopped(state);const safe=Context.capturedPatch(request.docBase,latest,result,{replace:request.explicit,baseClocks:request.clocks,currentClocks:entry.detailsClocks,weatherDependencyVerified:Boolean(patch.weather),blockedGroups:request.explicit?[]:request.blocked});for(const key of Object.keys(patch))if(!safe[key])delete patch[key];}
            state.contextAuto=Context.rememberCaptured(state.contextAuto||{},current,patch,CONTEXT_FIELDS,state.contextInputVersions||{});
            for(const[group,value]of Object.entries(patch)){state.details[group]=value;for(const[id,key]of CONTEXT_FIELDS[group]||[])$(id).value=value[key]??'';}
            if(patch.device&&$('journalDeviceInfo'))$('journalDeviceInfo').textContent=[patch.device.name||T('设备未记录'),state.details.recordedAt?T('记录于 {time}',{time:Context.formatTimestamp(state.details.recordedAt,state.details.timeZone)}):''].filter(Boolean).join(' · ');
            $('journalContextHint').textContent=result.warnings?.join(T('；'))||(Object.keys(patch).length?T('已补取得的缺失环境信息；已有和手填信息保留，随本次保存记录。'):T('已有或刚修改的信息已保留；未新增环境信息，可按当前地点重试。'));scheduleDraft();
        }else if(state.savedEntryId&&state.contextSaveConfirmed){
            const doc=loadDiaryDoc(),entry=doc.diary.entries[state.savedEntryId];if(!entry||entry.deleted||inputValueToDateKey(request.date)!==entry.date)return;
            if(diaryEditing!==state&&diaryEditing?.id===state.savedEntryId&&$('diaryEditorOverlay').style.display==='flex')return;const details=Native.detailsForEntry(entry);if(details.hidden||details.trashedAt||details.template||details.draft||details.revisionOf||details.recordKind==='event')return;const expectedClocks=state.contextIsNew?Object.fromEntries(Object.keys(entry.detailsClocks||{}).map(key=>[key,entry.createdAt||0])):request.clocks;
            const patch=Context.capturedPatch(request.base,details,result,{baseClocks:expectedClocks,currentClocks:entry.detailsClocks,dirtyGroups,blockedGroups:request.blocked,provisionalDevice:state.contextIsNew});
            if(Object.keys(patch).length){
                const before=copy(doc),result=Model.saveDiaryEntryWithHistory(doc,{...entry,id:state.savedEntryId,detailsBase:details,details:{...details,...patch}});
                try{saveDiaryDoc();renderDiaryList();}
                catch(_){setDiaryDoc(before,{render:false,prefetch:false});state.contextRetryRequired=true;renderDiaryList();contextRetryNotice();}
            }
            if(result.warnings?.length)contextRetryNotice();
        }
    }
    async function captureDevice(state){const request=contextRequest(state,false);const result=await Context.collect({platform:{getDeviceInfo:()=>invoke('journal-device-info')},includeLocation:false});if(state.contextIsNew&&!Context.isToday(request.date)){if(diaryEditing===state&&$('diaryDate').value===request.date&&!state.restoringDraft){state.details.device=result.device;state.detailsBase.device=copy(result.device);}return;}applyContext(state,result,request);}
    async function captureContext(state,explicit){
        if(state.readOnly||!Context.isToday($('diaryDate').value)||state.details.recordKind==='event'){if($('journalContextHint'))$('journalContextHint').textContent=T('历史日期请手动补当时的信息，不获取当前地点或天气。');return;}
        const request=contextRequest(state,explicit),allowed=()=>!state.contextCancelled&&!state.restoringDraft&&!state.readOnly&&!state.details.hidden&&!state.details.trashedAt&&!state.details.template&&!state.details.draft&&!state.details.revisionOf&&!document.hidden&&!window.ChronicleJournalSettings?.isLocked?.()&&Context.isToday(request.date)&&(explicit||Context.autoPreference(get('journalAutoContext'))==='auto')&&(diaryEditing===state?$('diaryDate').value===request.date&&state.details.recordKind!=='event':Boolean(state.savedEntryId)&&state.savedContextDate===request.date);
        $('journalContextHint').textContent=T('正在获取当前位置和天气…');
        const result=await Context.collect({platform:{getDeviceInfo:()=>invoke('journal-device-info'),getCurrentLocation:()=>invoke('journal-current-location')},includeLocation:true,includeWeather:true,automatic:!explicit,recordDate:request.date,shouldContinue:allowed,request:url=>invoke('journal-weather',{url})});
        if(allowed())applyContext(state,result,request);else contextStopped(state);
    }
    async function updateWeather(state){
        if(!Context.isToday($('diaryDate').value)){if($('journalContextHint'))$('journalContextHint').textContent=T('历史日期请手动填写当时的天气，不获取当前天气。');return;}
        try{const request=contextRequest(state,true),fields=readEditor(state);$('journalContextHint').textContent=T('正在按已记录坐标获取当前天气…');const weather=await Context.fetchWeather(fields.details.location,{request:url=>invoke('journal-weather',{url})});applyContext(state,{weather,weatherLocation:copy(fields.details.location)},request);}catch(_){if(diaryEditing===state)$('journalContextHint').textContent=T('天气获取失败，可手动填写或重试。');}
    }
    /** “附件与工具”里正文外的图片：放到正文光标处（纯文本日记也不必改成 Markdown）。 */
    function insertImage(id) {
        if (!(diaryEditing.looseImages || []).includes(id) || diaryEditing.readOnly) return;
        bodyImages?.insertExisting([id]);
        refreshImages(diaryEditing);
    }
    /** 正文下方“＋ 图片”、粘贴、拖入：存进附件库后插到光标处，并自动加入这篇日记的附件。 */
    function insertImageFiles(files) {
        if (!diaryEditing || diaryEditing.readOnly || !bodyImages) return Promise.resolve([]);
        return bodyImages.insertFiles(files);
    }
    /** 正文改动后：正文里出现的图片不再算“正文外”；这篇日记的图片 = 正文里的 + 仍保留的正文外图片。 */
    function refreshImages(state) {
        const Images = window.ChronicleDiaryImages; if (!Images || !state) return;
        const body = $('diaryContent').value, used = Images.idsIn(body), before = (state.looseImages || []).join('\n');
        state.looseImages = (state.looseImages || []).filter(id => !used.includes(id));
        state.images = Images.finalize({ body, loose: state.looseImages }).images;
        if (state.looseImages.join('\n') !== before && diaryEditing === state) renderDiaryEditorImages();
    }
    function mountBodyImages(state) {
        bodyImages?.destroy(); bodyImages = null;
        const Images = window.ChronicleDiaryImages; if (!Images) return;
        let addedBytes = 0;
        const status = text => { if (diaryEditing === state && $('journalEditorStatus')) $('journalEditorStatus').textContent = text || ''; };
        bodyImages = Images.createEditor({
            textarea: $('diaryContent'), root: $('diaryEditorOverlay'), hostClass: 'diary-content-input', hostId: 'diaryFlow',
            getMedia: () => getDiaryMedia(), isMarkdown: () => $('journalFormat')?.value === 'markdown',
            readOnly: () => Boolean(state.readOnly || window.ChronicleJournalSettings?.isLocked?.()),
            markdownEditor: () => markdownEditor,
            // 在正文里插入的图片自动加入这篇日记的附件（同步、备份、其他设备下载都靠它）。
            onImageAdded: meta => { if (diaryEditing !== state || !meta?.id) return; addedBytes += meta.存储大小 || meta.size || 0; if (!state.attachments.some(item => item.id === meta.id)) state.attachments.push(meta); },
            onChange: () => { if (diaryEditing === state) { refreshImages(state); scheduleDraft(); } },
            onPending: count => {
                if (diaryEditing !== state) return;
                state.pendingBodyImages = count;
                if (count) return;
                if (addedBytes) { status(typeof describeUploadState === 'function' ? describeUploadState(addedBytes) : ''); addedBytes = 0; }
                if (!state.pendingImages && state.saveAfterImages) { state.saveAfterImages = false; saveCurrentDiary(); }
            },
            notice: (text, kind) => { if (kind === 'progress' || text) status(text); },
            openImage: id => openAttachment((state.attachments || []).find(item => item.id === id) || { id, kind: 'image', mime: '', name: id, size: 0 })
        });
        bodyImages.sync(true);
    }
    function refreshWritingFormat() {
        const markdown = $('journalFormat')?.value === 'markdown';
        markdownEditor?.setEnabled(markdown);
        // 纯文本里有图片时换成图文编辑；Markdown 保持源码编辑。
        bodyImages?.sync(true);
    }
    function applyTemplate(template, state) {
        $('diaryTitle').value = template.title; $('diaryContent').value = Native.visibleBody(template.content);
        $('diaryCategory').value = template.category; state.tags = copy(template.tags || []); state.images = copy(template.images || []); state.attachments = copy(template.attachments || []);
        const prefs = Native.detailsForEntry(template); state.details.appearance = copy(prefs.appearance); $('journalFormat').value = prefs.format; if (window.ChronicleMoodPicker) window.ChronicleMoodPicker.set($('journalMood'), template.mood || ''); else $('journalMood').value = template.mood || ''; if (/^#[a-f0-9]{6}$/i.test(prefs.appearance?.color || '')) { $('journalBackground').value = prefs.appearance.color; delete $('journalBackground').dataset.reset; const reset = $('journalBackgroundReset'); if (reset) { reset.dataset.available = 'true'; reset.disabled = Boolean(diaryEditing?.readOnly); } }
        state.looseImages = window.ChronicleDiaryImages ? window.ChronicleDiaryImages.looseImages(state.images, $('diaryContent').value) : state.images.slice();
        refreshWritingFormat();
        if (prefs.recordKind === 'event') { state.details.recordKind = 'event'; state.details.event = copy(prefs.event); mountEventEditor(state); }
        renderDiaryEditorImages(); renderDiaryEditorTags(); renderAttachments(state);
    }
    function composeFromTemplate(template) { openDiaryEditor(null); applyTemplate(template, diaryEditing); scheduleDraft(); }
    function saveAsTemplate() {
        const fields = readEditor(diaryEditing), title = $('diaryTitle').value || prompt(T('模板名称')); if (!title) return;
        Model.saveTemplate(loadDiaryDoc(), { title, content: $('diaryContent').value, date: inputValueToDateKey($('diaryDate').value), category: $('diaryCategory').value,
            tags: diaryEditing.tags.slice(), images: (diaryEditing.images || []).slice(), attachments: fields.attachments, mood: fields.mood, details: { ...fields.details, template: true, pinnedAt: 0, hidden: false, trashedAt: 0 } });
        saveDiaryDoc(); $('journalEditorStatus').textContent = T('模板已保存，可从日记视图中选择“模板”使用');
    }
    function updateAttachmentCount(state) {
        // 正文里的图片在正文里看得到，这里只数“附件与工具”里列出的：正文外的图片和其他附件。
        const count = new Set([...(state.looseImages || []), ...(state.attachments || []).filter(asset => asset.kind !== 'image').map(asset => asset.id)]).size;
        const label = $('journalAttachmentCount'); if (label) label.textContent = count ? String(count) : '';
        if (state.lastAttachmentCount !== undefined && count > state.lastAttachmentCount) $('journalAttachmentSection').open = true;
        state.lastAttachmentCount = count;
    }
    function renderAttachments(state) {
        updateAttachmentCount(state);
        const host = $('journalAttachmentList'); if (!host) return; host.replaceChildren();
        (state.attachments || []).filter(asset => asset.kind !== 'image').forEach(asset => { const row = el('div', 'journal-attachment-row');
            row.append(button(`${asset.kind === 'audio' ? T('音频') : asset.kind === 'video' ? T('视频') : T('附件')} · ${asset.name}`, () => openAttachment(asset)),
                button(T('移除'), () => { state.attachments = state.attachments.filter(a => a.id !== asset.id); renderAttachments(state); scheduleDraft(); })); host.append(row); });
    }
    async function addFiles(files, state) {
        if (!files.length || state.readOnly) return;
        // 图片一律插进正文（附件里不再单独加图片），其余文件照旧作为附件。
        const pictures = files.filter(file => /^image\//.test(file.type || '')); files = files.filter(file => !pictures.includes(file));
        if (pictures.length && diaryEditing === state && bodyImages) await bodyImages.insertFiles(pictures);
        if (!files.length) return;
        const media = getDiaryMedia(); if (!media) return;
        state.pendingImages = (state.pendingImages || 0) + 1; $('diaryImageHint').textContent = T('正在保存原始附件…');
        try {
            for (const file of files) {
                const asset = await media.addAttachment(file, { duration: file.chronicleDuration }); if (diaryEditing !== state) continue;
                if (!state.attachments.some(a => a.id === asset.id)) state.attachments.push(asset);
                // 文件类型没写明、按内容认出是图片的，同样放进正文光标处。
                if (asset.kind === 'image') bodyImages?.insertExisting([asset.id]);
            }
            if (diaryEditing === state) { renderDiaryEditorImages(); renderAttachments(state); $('diaryImageHint').textContent = T('附件原文件已保存'); scheduleDraft(); }
        } catch (_) { state.saveAfterImages = false; if (diaryEditing === state) $('diaryImageHint').textContent = T('附件保存失败，请重试；编辑内容仍保留'); }
        finally { state.pendingImages--; if (diaryEditing === state && !state.pendingImages && state.saveAfterImages) { state.saveAfterImages = false; saveCurrentDiary(); } }
    }
    async function toggleRecording() {
        if (recording && recording.state === 'recording') { recording.stop(); return; }
        if (recordingStartPending || diaryEditing.readOnly || window.ChronicleJournalSettings?.isLocked()) return;
        const state = diaryEditing, generation = ++recordingGeneration; recordingStartPending = true;
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (generation !== recordingGeneration || diaryEditing !== state || window.ChronicleJournalSettings?.isLocked()) { stream.getTracks().forEach(t => t.stop()); return; }
            currentStream = stream;
            state.recordingDraftOnly = false;
            const chunks = [], started = Date.now(), recorder = new MediaRecorder(stream); recording = recorder;
            recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
            state.recordingStopped = new Promise(resolve => { state.resolveRecordingStopped = resolve; });
            recorder.onstop = async () => {
                const type = recorder.mimeType || 'audio/webm', blob = new Blob(chunks, { type }); stream.getTracks().forEach(t => t.stop());
                if (recording === recorder) recording = null;
                if (currentStream === stream) currentStream = null;
                if (state.finishingRecording) { state.pendingImages--; state.finishingRecording = false; state.saveAfterImages = !state.recordingDraftOnly; }
                const stamp = new Date().toISOString().slice(0,16).replace(/[T:]/g,'-');
                const file = new File([blob], T('录音', null, 'filePrefix') + '-' + stamp + '.webm', { type }); file.chronicleDuration = (Date.now() - started) / 1000;
                try { if (diaryEditing === state && blob.size) await addFiles([file], state); }
                finally { if (state.recordingDraftOnly && diaryEditing === state) persistDraft(); state.resolveRecordingStopped?.(); state.resolveRecordingStopped = null; }
            };
            recorder.start(); $('diaryImageHint').textContent = T('正在录音，再点一次停止并保存附件');
        } catch (_) { if (diaryEditing === state) $('diaryImageHint').textContent = T('无法使用麦克风，请检查系统权限'); }
        finally { if (generation === recordingGeneration) recordingStartPending = false; }
    }
    async function onPrivacyLock() {
        emojiPicker?.close();
        recordingGeneration++; recordingStartPending = false;
        const state = diaryEditing;
        if (state) { state.recordingDraftOnly = true; state.saveAfterImages = false; }
        if (recording && recording.state !== 'inactive') recording.stop();
        if (currentStream) currentStream.getTracks().forEach(track => track.stop());
        if (state?.recordingStopped) await state.recordingStopped;
        persistDraft();
    }
    function finishRecording(state) {
        if (!recording || recording.state !== 'recording') return false;
        state.finishingRecording = true; state.pendingImages = (state.pendingImages || 0) + 1; recording.stop(); return true;
    }
    async function openAttachment(asset) {
        if (window.ChronicleJournalSettings?.isLocked() && !(await window.ChronicleJournalSettings.requestUnlock())) return;
        const media = getDiaryMedia(); if (!media) return;
        const url = media.urlForAttachment ? await media.urlForAttachment(asset) : await media.urlFor(asset.id); if (!url) return alert(T('原文件暂未下载，请稍后重试'));
        if (window.ChronicleJournalSettings?.isLocked()) return;
        document.querySelector('.journal-attachment-viewer')?.closeViewer?.();
        const mask = el('div', 'journal-attachment-viewer');
        const close = () => { mask.querySelectorAll('audio,video').forEach(n => n.pause()); mask.remove(); };
        mask.closeViewer = close;
        const box = el('div', 'journal-attachment-viewer-box'), actions = el('div', 'journal-inline-actions');
        actions.append(button(T('关闭'), close), button(T('保存原文件'), async () => { await invoke('journal-export-attachment', { id: asset.id, name: asset.name }); })); box.append(actions);
        if (['image', 'video', 'audio'].includes(asset.kind)) { const node = el(asset.kind === 'image' ? 'img' : asset.kind); node.src = url; if (asset.kind !== 'image') node.controls = true; box.append(node); }
        else box.append(el('p', '', asset.name || T('附件')));
        mask.onclick = e => { if (e.target === mask) close(); }; mask.append(box); document.body.append(mask);
    }
    function decorateCard(card, entry) {
        const d = entry.details || Native.detailsForEntry(entry), parts = Native.dateTimeParts(d.occurredAt, d.timeZone);
        card.classList.toggle('is-pinned', Boolean(d.pinnedAt));
        if (d.pinnedAt) {
            const badge = el('span', 'journal-pin-badge'); badge.setAttribute('aria-label', T('置顶日记'));
            const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), mark = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true');
            mark.setAttribute('d', 'M9 3h6l-1 6 4 4v2H6v-2l4-4-1-6zM12 15v6');
            icon.append(mark); badge.append(icon, document.createTextNode(T('置顶', null, 'badge'))); card.querySelector('.diary-card-head').append(badge);
        }
        const text = [parts?.time || '', (window.ChronicleMoodPicker?.label ? window.ChronicleMoodPicker.label(entry.mood) : entry.mood) || '', (window.ChronicleDiaryContext?.weatherLabel ? window.ChronicleDiaryContext.weatherLabel(d.weather?.condition) : d.weather?.condition) || '', d.weather?.temperature || '', d.location?.address || ''].filter(Boolean).join(' · ');
        if (text) { const line = el('span', 'journal-card-context', text); line.title = text; card.querySelector('.diary-card-date')?.insertAdjacentElement('afterend', line); }
        if (listedEvent(entry)) { const line = el('div', 'journal-event-summary', Events.summarizeEvent(entry, loadDiaryDoc())); card.querySelector('.diary-card-head').insertAdjacentElement('afterend', line); }
        else { const linked = linkedEvents.get(entry.id) || []; if (linked.length) { const group = el('div', 'journal-linked-events'); linked.forEach(event => group.append(button(Events.summarizeEvent(event, loadDiaryDoc()), click => { click.stopPropagation(); openDiaryEntry(event.id); }))); card.append(group); } }
        if (/^#[\da-f]{6}$/i.test(d.appearance?.color || '') && d.appearance.color.toLowerCase() !== '#f8f8f8') {
            if (!window.ChronicleTheme?.applyCustomSurface(card, d.appearance.color)) card.style.backgroundColor = d.appearance.color;
        }
    }
    function init() {
        window.ChronicleDiaryMarkdown.configure({ getMedia: getDiaryMedia, openAttachment });
        window.ChronicleTextIndent?.bind($('diaryContent'));
        // 正文工具条（键盘提示、＋ 图片、☺ 表情）与备忘录共用同一个组件；元素 id 沿用原来的。
        const writingTools = window.ChronicleWritingTools?.create({ variant: 'desktop', className: 'diary-writing-tools', ids: { hint: 'diaryIndentHint', image: 'diaryImageButton', imageInput: 'diaryBodyImageInput', emoji: 'diaryEmojiButton' }, onImages: files => window.diaryImagesPicked?.(files) });
        if (writingTools) $('diaryWritingTools')?.replaceWith(writingTools.element);
        emojiPicker=window.ChronicleEmojiPicker?.attach({button:$('diaryEmojiButton'),textarea:$('diaryContent'),target:()=>bodyImages?.active?bodyImages.activeTextarea():null});
        // 正文改动（包括在图文编辑里删掉图片）后，重新算这篇日记的图片和“正文外”的图片。
        $('diaryContent').addEventListener('input', () => { if (diaryEditing && diaryEditing.looseImages) refreshImages(diaryEditing); });
        invoke('journal-capabilities').then(value => { capabilities = value; }).catch(() => {});
        // Warm the local, non-identifying device lookup before the first draft.
        invoke('journal-device-info').catch(() => {});
        const controls = el('div', 'journal-view-tools'); controls.id = 'journalViewTools';
        controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', T('更多日记浏览工具'));
        const picker = el('select'); picker.id = 'journalViewSelect'; picker.setAttribute('aria-label', T('日记视图'));
        [['list',T('日记列表')],['events',T('事件记录')],['event-types',T('事件类型',null,'view')],['event-stats',T('事件统计')],['gallery',T('图库与附件')],['photo-calendar',T('照片日历')],['map',T('足迹地图')],['statistics',T('年度统计')],['templates',T('模板',null,'view')],['drafts',T('草稿箱')],['hidden',T('隐藏日记',null,'view')],['trash',T('回收站')]].forEach(([key,label]) => { const option=el('option','',label);option.value=key;picker.append(option); });
        picker.value = view; picker.onchange = () => setView(picker.value);
        controls.append(picker, button(T('记录事件'), () => newEvent()), button(T('随机回顾'), () => { ensureExplorer(); explorer.random(); }));
        const filters = el('div', 'journal-record-kind');
        [['all',T('全部')],['diaries',T('日记',null,'kind')],['events',T('事件',null,'kind')]].forEach(([kind,label]) => { const control = button(label, () => { recordKind = kind; set('journalRecordKind',kind); filters.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.kind===kind))); setView('list'); }); control.dataset.kind=kind;control.setAttribute('aria-pressed',String(kind===recordKind));filters.append(control); }); controls.append(filters);
        document.querySelector('#diaryOverlay .diary-sidebar').append(controls);
        window.addEventListener('beforeunload', persistDraft);
        document.addEventListener('keydown', event => { const viewer = document.querySelector('.journal-attachment-viewer'); if (event.key === 'Escape' && viewer) { event.stopImmediatePropagation(); event.preventDefault(); viewer.closeViewer(); } }, true);
    }
    window.ChronicleJournalDesktop = { openEditor, closeEditor, readEditor, hasMood: () => Boolean($('journalMood')?.value),
        renderAlternate, decorateCard, openAttachment, setView, getView: () => view, filteredEntries, updateAttachmentCount,
        persistDraft, drafts, removeDraft, resumeDraft, addFiles, renderAttachments, finishRecording, onPrivacyLock,
        matchesRecordKind, prepareCards, linkedEvents: id => linkedEvents.get(id) || [], newEvent, insertImage, insertImageFiles, scheduleDraft, bodyImages: () => bodyImages, hasEventData: () => Boolean(diaryEditing.eventEditor?.hasData()) };
    init();
})();
