/* Foreground journal tools. Device preferences and drafts never enter syncDoc. */
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const fonts = window.ChronicleFontSettings?.create({storage:localStorage,document,platform:'mobile'});
    if(fonts)window.ChronicleFonts=fonts;
    const native = () => window.Capacitor?.Plugins?.JournalContext || null;
    const clone = value => JSON.parse(JSON.stringify(value || {}));
    const pref = (key, fallback) => localStorage.getItem('chronicle.' + key) ?? fallback;
    const setPref = (key, value) => localStorage.setItem('chronicle.' + key, String(value));
    let active = null, draftTimer = null, recorder = null, recordingStream = null, recordingPending = false, recordingGeneration = 0;

    function el(tag, cls, text) { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; }
    function button(text, action) { const node = el('button', 'journal-tool', text); node.type = 'button'; node.onclick = action; return node; }
    function input(host, label, id, type, value) {
        const box = el('label', 'journal-field'); box.append(el('span', '', label));
        const field = el('input'); field.id = id; field.type = type; field.value = value ?? '';
        if (type === 'number') field.step = 'any';field.addEventListener('input',()=>{if(active){active.contextVersions=active.contextVersions||{};active.contextVersions[id]=(active.contextVersions[id]||0)+1;}}); box.append(field); host.append(box); return field;
    }
    function status(text) { if ($('journalContextStatus')) $('journalContextStatus').textContent = text || ''; }
    const Context=window.ChronicleDiaryContext;
    const automatic=()=>Context.autoPreference(pref('autoContext',null))==='auto';
    function localTime(timestamp, zone) {
        const api = window.ChronicleDiaryNative;
        if (api?.dateTimeParts) {
            const result = api.dateTimeParts(timestamp, zone);
            if (result) return { ...result, date: result.inputDate || result.date };
        }
        const date = new Date(timestamp || Date.now());
        return { date: `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`, time: `${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}` };
    }
    function detailsFor(entry) {
        const api = window.ChronicleDiaryNative;
        return api ? entry ? api.detailsForEntry(entry) : api.createDetails({ now: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })
            : { occurredAt: Date.now(), recordedAt: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    }
    function updateContextFields(editing) {
        if (!active || active.editing !== editing) return;
        const details = editing.details || {};
        [['journalAddress', details.location?.address], ['journalLatitude', details.location?.latitude], ['journalLongitude', details.location?.longitude],
         ['journalWeather', details.weather?.condition], ['journalTemperature', details.weather?.temperature], ['journalDevice', details.device?.name]].forEach(([id,value]) => { if ($(id)) $(id).value = value ?? ''; });
    }
    const CONTEXT_FIELDS={location:[['journalAddress','address'],['journalLatitude','latitude'],['journalLongitude','longitude']],weather:[['journalWeather','condition'],['journalTemperature','temperature']],device:[['journalDevice','name']]};
    function contextRetryNotice(){
        $('journalContextRecovery')?.remove();const notice=el('p','journal-context-status',T('地点、天气未能记录，原日记已保留。重新打开这篇日记可重试获取。'));
        notice.id='journalContextRecovery';notice.setAttribute('role','status');$('diaryList')?.prepend(notice);
    }
    function contextStopped(session){
        if(active!==session)return;
        status(Context.isToday($('diaryDate').value)?T('本次获取已停止，已有信息保留；可点击获取当前位置与天气重试。'):T('日期已改变，已停止获取当前环境；历史信息请手动填写。'));
    }
    function blockedContext(entry,details){return ['location','weather','device'].filter(group=>!Context.groupHasValue(group,details[group])&&Object.entries(entry?.detailsClocks||{}).some(([key,clock])=>(key==='details.'+group||key.startsWith('details.'+group+'.'))&&clock>(entry?.createdAt||0)));}
    async function collectContext(includeLocation,explicit=false){
        const session=active;if(!session||!Context||session.contextCollecting||session.cancelled||session.editing.readOnly||session.awaitingDraftChoice)return;if(!read({validate:false}))return;
        const requestedDate=$('diaryDate').value,base=clone(session.editing.details),entry=session.entry,docBase=entry?detailsFor(entry):clone(base),baseClocks=clone(entry?.detailsClocks),versions={...session.contextVersions},blocked=blockedContext(entry,base),plugin=native();
        if(includeLocation&&(!Context.isToday(requestedDate)||session.editing.details.recordKind==='event')){status(T('历史日期请手动补当时的信息，不获取当前地点与天气。'));return;}
        session.contextCollecting=true;status(includeLocation?T('正在获取当前位置和天气…'):T('正在记录本机设备信息…'));
        const allowed=()=>!session.cancelled&&!session.editing.readOnly&&!session.editing.details.hidden&&!session.editing.details.trashedAt&&!session.editing.details.template&&!session.editing.details.draft&&!session.editing.details.revisionOf&&!document.hidden&&!document.documentElement.classList.contains('journal-locked')&&Context.isToday(requestedDate)&&(explicit||automatic())&&(active===session?$('diaryDate').value===requestedDate&&session.editing.details.recordKind!=='event':Boolean(session.savedEntryId)&&session.savedContextDate===requestedDate);
        try{
            const http=window.Capacitor?.Plugins?.CapacitorHttp;
            const context=await Context.collect({platform:{getDeviceInfo:async()=>plugin?plugin.getDevice():Context.browserDevice(),getCurrentLocation:async()=>{if(!plugin)throw Error('当前环境没有原生定位');return plugin.locate({includeAddress:true});}},includeLocation,includeWeather:includeLocation,automatic:!explicit,recordDate:requestedDate,shouldContinue:allowed,request:http?async url=>(await http.get({url,connectTimeout:12000,readTimeout:12000})).data:undefined});
            const dirtyGroups=Object.entries(CONTEXT_FIELDS).filter(([,fields])=>fields.some(([id])=>(session.contextVersions?.[id]||0)!==(versions[id]||0))).map(([group])=>group);
            if(session.cancelled||session.unlinkCalendarAt||session.editing.readOnly||document.hidden||document.documentElement.classList.contains('journal-locked'))return contextStopped(session);
            if(includeLocation&&!allowed())return contextStopped(session);
            if(active===session){
                if($('diaryDate').value!==requestedDate||!read({validate:false}))return contextStopped(session);const current=session.editing.details;if(current.hidden||current.trashedAt||current.template||current.draft||current.revisionOf||current.recordKind==='event')return contextStopped(session);const patch=Context.capturedPatch(base,current,context,{replace:explicit,dirtyGroups,blockedGroups:explicit?[]:blocked,provisionalDevice:session.contextIsNew});
                const latest=session.editing.id&&session.getDoc().diary?.entries?.[session.editing.id];if(latest){const latestDetails=detailsFor(latest);if(latest.deleted||String(latest.date).split('-').map(Number).join('-')!==requestedDate.split('-').map(Number).join('-')||latestDetails.hidden||latestDetails.trashedAt||latestDetails.template||latestDetails.draft||latestDetails.revisionOf||latestDetails.recordKind==='event')return contextStopped(session);const safe=Context.capturedPatch(docBase,latestDetails,context,{replace:explicit,baseClocks,currentClocks:latest.detailsClocks,blockedGroups:explicit?[]:blocked});for(const key of Object.keys(patch))if(!safe[key])delete patch[key];}
                session.contextAuto=Context.rememberCaptured(session.contextAuto||{},current,patch,CONTEXT_FIELDS,session.contextVersions||{});
                for(const[group,value]of Object.entries(patch)){session.editing.details[group]=value;for(const[id,key]of CONTEXT_FIELDS[group])$(id).value=value[key]??'';}
                status(context.warnings?.join(T('；'))||(Object.keys(patch).length?T('已补取得的缺失信息；已有和手填信息保留，随本次保存记录。'):T('已有或刚修改的信息已保留；未新增环境信息，可按当前地点重试。')));scheduleDraft();
            }else if(session.savedEntryId&&!session.cancelled){
                try{await session.contextSavePromise;}catch(_){return;}if(!session.contextSaveConfirmed||includeLocation&&!allowed())return;
                const doc=session.getDoc(),saved=doc.diary?.entries?.[session.savedEntryId];if(!saved||saved.deleted||String(saved.date).split('-').map(Number).join('-')!==requestedDate.split('-').map(Number).join('-'))return;
                if(active&&active!==session&&active.editing.id===session.savedEntryId)return;const current=detailsFor(saved);if(current.hidden||current.trashedAt||current.template||current.draft||current.revisionOf||current.recordKind==='event')return;const expected=session.contextIsNew?Object.fromEntries(Object.keys(saved.detailsClocks||{}).map(key=>[key,saved.createdAt||0])):baseClocks;
                const patch=Context.capturedPatch(base,current,context,{baseClocks:expected,currentClocks:saved.detailsClocks,blockedGroups:blocked,dirtyGroups,provisionalDevice:session.contextIsNew});if(!Object.keys(patch).length){if(context.warnings?.length)contextRetryNotice();return;}
                const before=clone(saved),oldIds=new Set(Object.keys(doc.diary.entries)),write=window.CalendarSyncModel.saveDiaryEntryWithHistory(doc,{...saved,id:session.savedEntryId,detailsBase:current,details:{...current,...patch}}),candidate=clone(doc.diary.entries[session.savedEntryId]);
                try{session.onPersist();await window.MobileChronicle?.flushLocal?.();}
                catch(_){
                    // Restore only this uncommitted result; unrelated or newer
                    // records remain authoritative after an asynchronous failure.
                    const latest=session.getDoc();
                    if(Context.sameValue(latest.diary?.entries?.[session.savedEntryId],candidate)){
                        latest.diary.entries[session.savedEntryId]=before;
                        if(write.revisionId&&!oldIds.has(write.revisionId))delete latest.diary.entries[write.revisionId];
                        try{session.onPersist();await window.MobileChronicle?.flushLocal?.();}catch(_){}
                    }
                    session.contextRetryRequired=true;contextRetryNotice();
                }
                if(context.warnings?.length)contextRetryNotice();
            }
        }catch(_){if(active===session)status(T('信息获取失败，可手动填写或重试。'));}finally{session.contextCollecting=false;}
    }
    function read(options={}) {
        if (!active) return true;
        const editing = active.editing, details = editing.details;
        try {
            const date = $('diaryDate').value, time = $('journalTime').value;
            if (!date || (!time && !editing.id && !active.draftStorageKey&&Context.isToday(date))) { status(T('请选择有效日期与时间')); return false; }
            const api = window.ChronicleDiaryNative;
            if((active.contextIsNew&&!Context.isToday(date)&&!active.contextVersions?.journalTime)||!time&&active.contextVersions?.journalTime)details.occurredAt=null;
            else if (time && api?.timestampForDateTime) details.occurredAt = api.timestampForDateTime(date, time, details.timeZone, editing.detailsBase?.occurredAt);
            details.format = $('journalFormat').value === 'markdown' ? 'markdown' : 'plain';
            details.pinnedAt = $('journalPinned').checked ? details.pinnedAt || Date.now() : 0;
            details.hidden = $('journalHidden').checked;
            const address=$('journalAddress').value;
            if(address !== (details.location?.address || ''))details.location={...(details.location||{}),address};
            for (const key of ['latitude', 'longitude']) {
                const value = $('journal' + key[0].toUpperCase() + key.slice(1)).value;
                if (!value) { if(details.location?.[key] != null)details.location[key]=null; }
                else {
                    const number = Number(value), limit = key === 'latitude' ? 90 : 180;
                    if (!Number.isFinite(number) || Math.abs(number) > limit) { status(T('经纬度不在有效范围内')); return false; }
                    if(details.location?.[key]!==number)details.location={...(details.location||{}),[key]:number};
                }
            }
            for(const [field,id] of [['condition','journalWeather'],['temperature','journalTemperature']]){
                const value=$(id).value;if(value!==(details.weather?.[field]||''))details.weather={...(details.weather||{}),[field]:value};
            }
            if(!Context.isToday(date)&&Object.keys(active.contextAuto||{}).length){const restored=Context.retractCaptured(details,active.contextAuto,CONTEXT_FIELDS,active.contextVersions||{});for(const group of ['location','weather'])details[group]=restored[group];active.contextAuto={};updateContextFields(editing);contextStopped(active);}
            if($('journalColor').dataset.changed==='true')details.appearance={...(details.appearance||{}),color:$('journalColor').dataset.reset==='true'?'':$('journalColor').value};
            editing.mood = $('journalMood').value;
            if(active.eventEditor){const value=active.eventEditor.read(options);details.recordKind=value.recordKind;details.event=clone(value.event);editing.eventDraft=options.validate===false?clone(value):null;}
            if(active.unlinkCalendarAt){const latest=editing.id&&active.getDoc().diary?.entries?.[editing.id],patch=latest&&window.ChronicleCalendarJournal.unlinkDetails(active.getDoc(),latest,active.unlinkCalendarAt);if(!patch)throw Error(T('关联已改变，请重新打开后确认；输入仍保留。'));Object.assign(details,patch);}
            return true;
        } catch (error) { status(error.message||T('日期或时间无效，请检查后保存')); return false; }
    }
    function draftKey() { return active?.draftStorageKey || 'chronicle.draft.' + (active?.editing.id || (active?.editing.details?.recordKind==='event' ? 'event.'+(active.editing.details.event?.typeId||'new') : 'new')); }
    function saveDraft() {
        if (!active || active.awaitingDraftChoice || active.editing.readOnly || !read({validate:false})) return;
        const value = { ...(active.foreignDraft ? {foreignDraft:active.foreignDraft} : {}), date: $('diaryDate').value, title: $('diaryTitle').value, body: $('diaryContent').value,
            category: $('diaryCategory').value, editing: {...active.editing,pendingMedia:0}, pendingMedia:active.editing.pendingMedia||0,savedAt: Date.now() };
        if (!value.title.trim() && !value.body.trim() && !value.editing.images?.length && !value.editing.attachments?.length && !hasEventData()) return;
        try { localStorage.setItem(draftKey(), JSON.stringify(value)); } catch (error) { status(T('本机草稿空间不足，请及时保存')); }
    }
    function scheduleDraft() { clearTimeout(draftTimer); if (active && !active.editing.readOnly) draftTimer = setTimeout(saveDraft, 250); }
    function refreshMarkdown() {
        if (!active?.markdownEditor) return;
        $('journalReadingView')?.remove();
        const enabled=$('journalFormat')?.value === 'markdown';
        active.markdownEditor.setEnabled(enabled);
        active.markdownEditor.setReadOnly(Boolean(active.editing.readOnly));
        active.markdownEditor.refresh();
        // 纯文本里有图片时换成图文编辑；Markdown 保持源码编辑。
        active.bodyImages?.sync(true);
    }
    function editBody() {
        $('journalReadingView')?.remove();
        if (active?.markdownEditor?.enabled) active.markdownEditor.setMode('edit');
        else $('diaryContent').hidden=false;
    }

    function discardDraft() { clearTimeout(draftTimer); if (active) localStorage.removeItem(draftKey()); }
    function offerDraft(host) {
        let draft; try { draft = JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch (error) { return; }
        if (!draft) return;active.awaitingDraftChoice=true;
        const banner = el('div', 'journal-draft-banner', T('发现本机未保存的草稿'));
        banner.append(button(T('恢复草稿'), () => {
            active.awaitingDraftChoice=false;Object.assign(active.editing, clone(draft.editing),{pendingMedia:0});
            $('diaryDate').value = draft.date; $('diaryTitle').value = draft.title; $('diaryContent').value = draft.body;
            $('diaryCategory').value = draft.category; updateContextFields(active.editing);
            const time = localTime(active.editing.details.occurredAt, active.editing.details.timeZone);
            $('journalTime').value = time.time; if(window.ChronicleMoodPicker)window.ChronicleMoodPicker.set($('journalMood'),active.editing.mood||'');else $('journalMood').value = active.editing.mood || '';
            $('journalPinned').checked = Boolean(active.editing.details.pinnedAt);
            $('journalHidden').checked = Boolean(active.editing.details.hidden);$('journalFormat').value=active.editing.details.format==='markdown'?'markdown':'plain';
            refreshMarkdown();syncBodyImages();mountEventEditor();active.onMediaChange(); banner.remove(); status(T('已恢复本机草稿，点击保存后才会同步'));
        }), button(T('丢弃草稿'), () => { active.awaitingDraftChoice=false;discardDraft(); banner.remove(); }));
        host.prepend(banner);
    }
    function safePreview(text, markdown = $('journalFormat')?.value === 'markdown', attachments=window.ChronicleDiaryAttachments?.list(active?.editing||{})||active?.editing.attachments||[]) {
        const host = el('div', 'journal-reading-view');
        host.style.whiteSpace = markdown ? 'normal' : 'pre-wrap';
        return window.ChronicleDiaryMarkdown.render(host, text, { format: markdown ? 'markdown' : 'plain', attachments });
    }
    async function addFiles(files) {
        const session = active; if (!session || session.editing.readOnly || !session.media) return;
        // 图片一律插进正文（附件里不再单独加图片），其余文件照旧作为附件。
        const pictures = [...files].filter(file => /^image\//.test(file.type || '')); files = [...files].filter(file => !pictures.includes(file));
        if (pictures.length && session.bodyImages) await session.bodyImages.insertFiles(pictures);
        if (!files.length || active !== session) return;
        session.editing.pendingMedia = (session.editing.pendingMedia || 0) + 1;
        status(T('正在保存原始附件…'));
        try {
            for (const file of files) {
                if (active !== session) break;
                const attachment = session.media.addAttachment ? await session.media.addAttachment(file, { name: file.name, mime: file.type }) : await session.media.addImage(file);
                if (active !== session) break;
                if (!session.editing.attachments.some(a => a.id === attachment.id)) session.editing.attachments.push(attachment);
                // 文件类型没写明、按内容认出是图片的，同样放进正文光标处。
                if (attachment.kind === 'image') session.bodyImages?.insertExisting([attachment.id]);
            }
            if (active === session) { session.onMediaChange(); status(T('原始附件已保存')); scheduleDraft(); }
        } catch (error) { if (active === session) status(T('附件添加失败，请重试；原日记未改变')); }
        finally { session.editing.pendingMedia--; }
    }
    async function toggleRecording(buttonNode) {
        if (recorder && recorder.state === 'recording') { recorder.stop(); buttonNode.textContent = T('录音'); return; }
        if(recordingPending){stopRecording();buttonNode.textContent=T('录音');status(T('已取消录音请求'));return;}
        const session = active;
        if(session?.editing.readOnly)return;
        const generation=++recordingGeneration;recordingPending=true;
        const current=()=>active===session&&generation===recordingGeneration&&!session?.cancelled&&!document.hidden&&!document.documentElement.classList.contains('journal-locked');
        let stream=null;
        try {
            if (native()) {const permission=await native().requestMicrophone();if(!current())return;if(permission.status!=='ok'){status(T('未获得麦克风权限'));return;}}
            if(!current())return;stream=await navigator.mediaDevices.getUserMedia({ audio: true });
            if(!current()){stream.getTracks().forEach(track=>track.stop());return;}
            recordingStream=stream;
            const chunks = []; const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
            const localRecorder = new MediaRecorder(stream, { mimeType: mime });recorder=localRecorder;
            localRecorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
            localRecorder.onstop = () => {
                stream.getTracks().forEach(track => track.stop());
                if(recorder===localRecorder){recorder=null;recordingStream=null;buttonNode.textContent=T('录音');}
                if (active === session && chunks.length) addFiles([new File(chunks, T('录音', null, 'filePrefix') + '-' + Date.now() + (mime.includes('webm') ? '.webm' : '.m4a'), { type: mime })]);
            };
            localRecorder.start(); buttonNode.textContent = T('结束录音'); status(T('录音中，结束后会保留原始音频'));
        } catch (error) { stream?.getTracks().forEach(track=>track.stop());if(current()){recordingStream=null;recorder=null;status(T('录音启动失败，请检查麦克风权限'));} }
        finally{if(generation===recordingGeneration)recordingPending=false;}
    }
    function stopRecording(){recordingGeneration++;recordingPending=false;const instance=recorder,stream=recordingStream;if(instance?.state==='recording')instance.stop();stream?.getTracks().forEach(track=>track.stop());}
    // 正文里的图片在正文里看得到，这里只数“附件与工具”里列出的：正文外的图片和其他附件。
    function refreshAttachmentCount(){if(!active)return;const ids=new Set([...(active.editing.looseImages||[]),...(active.editing.attachments||[]).filter(item=>item.kind!=='image').map(item=>item.id)].filter(Boolean));if($('journalAttachmentCount'))$('journalAttachmentCount').textContent=String(ids.size);}
    /** 正文改动后：正文里出现的图片不再算“正文外”；这篇日记的图片 = 正文里的 + 仍保留的正文外图片。 */
    function refreshImages(){
        const Images=window.ChronicleDiaryImages;if(!active||!Images)return;const editing=active.editing,body=$('diaryContent').value,used=Images.idsIn(body),before=(editing.looseImages||[]).join('\n');
        editing.looseImages=(editing.looseImages||[]).filter(id=>!used.includes(id));editing.images=Images.finalize({body,loose:editing.looseImages}).images;
        if(editing.looseImages.join('\n')!==before)window.MobileDiary?.renderEditorImages?.();refreshAttachmentCount();
    }
    /** 正文里的图片：存进附件库后插到光标处，并自动加入这篇日记的附件。 */
    function insertImageFiles(files){const session=active;if(!session||session.editing.readOnly||!session.bodyImages)return Promise.resolve([]);return session.bodyImages.insertFiles(files);}
    function insertExistingImage(id){const session=active;if(!session||session.editing.readOnly||!session.bodyImages||!(session.editing.looseImages||[]).includes(id))return;session.bodyImages.insertExisting([id]);refreshImages();scheduleDraft();}
    function syncBodyImages(){if(!active)return;const editing=active.editing;editing.looseImages=window.ChronicleDiaryImages?window.ChronicleDiaryImages.looseImages(editing.images||[],$('diaryContent').value):(editing.images||[]).slice();active.bodyImages?.sync(true);refreshImages();}
    function unmountBodyImages(session){if(!session)return;session.cleanupBodyInput?.();session.cleanupBodyInput=null;session.bodyImages?.destroy();session.bodyImages=null;}
    function mountBodyImages(session){
        unmountBodyImages(session);const Images=window.ChronicleDiaryImages;if(!Images)return;let addedBytes=0;
        // 正文改动（包括在图文编辑里删掉图片）后，重新算这篇日记的图片和“正文外”的图片。
        const onBodyInput=()=>{if(active===session)refreshImages();};$('diaryContent').addEventListener('input',onBodyInput);session.cleanupBodyInput=()=>$('diaryContent').removeEventListener('input',onBodyInput);
        session.bodyImages=Images.createEditor({
            textarea:$('diaryContent'),root:$('diaryEditor'),hostId:'diaryFlow',getMedia:()=>session.media,
            isMarkdown:()=>$('journalFormat')?.value==='markdown',readOnly:()=>Boolean(session.editing.readOnly||document.documentElement.classList.contains('journal-locked')),
            markdownEditor:()=>session.markdownEditor,
            // 在正文里插入的图片自动加入这篇日记的附件（同步、备份、其他设备下载都靠它）。
            onImageAdded:meta=>{if(active!==session||!meta?.id)return;addedBytes+=meta.存储大小||meta.size||0;if(!session.editing.attachments.some(item=>item.id===meta.id))session.editing.attachments.push(meta);},
            onChange:()=>{if(active===session){refreshImages();scheduleDraft();}},
            onPending:count=>{if(active!==session)return;session.editing.pendingBodyImages=count;if(!count&&addedBytes){status(window.MobileDiary?.describeUpload?.(addedBytes)||'');addedBytes=0;}},
            notice:(text,kind)=>{if(active===session&&(kind==='progress'||text))status(text);}
        });
        session.bodyImages.sync(true);
    }
    function renderAttachments() {
        refreshAttachmentCount();
        const host = $('journalOtherAttachments'); if (!host || !active) return; host.replaceChildren();
        active.editing.attachments.filter(a => a.kind !== 'image').forEach(attachment => {
            const row = el('div', 'journal-attachment'); row.append(el('span','',attachment.name || T('附件')));
            if (['audio','video'].includes(attachment.kind)) {
                const player = el(attachment.kind); player.controls = true; player.preload = 'none';
                const promise = active.media?.urlForAttachment ? active.media.urlForAttachment(attachment) : active.media?.urlFor(attachment.id);
                if (promise) promise.then(url => { if (url) player.src = url; }).catch(() => {});
                row.append(player);
            }
            row.append(button(T('移除'), () => { active.editing.attachments = active.editing.attachments.filter(a => a.id !== attachment.id); renderAttachments(); scheduleDraft(); }));
            host.append(row);
        });
    }
    function showHistory() {
        if (!active?.editing.id || !window.CalendarSyncModel.listDiaryRevisions) { status(T('这篇日记还没有编辑历史')); return; }
        const session = active, Model = window.CalendarSyncModel;
        const revisions = Model.listDiaryRevisions(session.getDoc(), session.editing.id);
        $('journalHistory')?.remove(); const host = el('section','journal-history'); host.id='journalHistory';
        host.append(el('h3','',T('编辑历史')));
        if (!revisions.length) host.append(el('p','',T('暂无历史版本')));
        revisions.forEach(revision => {
            const row = button(Context.formatTimestamp(revision.savedAt || revision.createdAt || revision.updatedAt || Date.now(),revision.details?.timeZone), () => {
                if (!confirm(T('用此历史版本恢复日记？当前已保存版本仍会保留在历史中。'))) return;
                Model.restoreDiaryRevision(session.getDoc(), revision.id);
                session.onPersist(); session.reopen(session.editing.id);
            }); host.append(row);
        });
        host.append(button(T('关闭历史'),()=>host.remove())); $('diaryContent').after(host);
    }
    function begin(options) {
        unmountBodyImages(active);active?.emojiPicker?.destroy?.();active?.inlineEmojiPicker?.destroy?.();active?.cleanupIndentTools?.();active?.markdownEditor?.destroy?.();
        clearTimeout(draftTimer);
        ['journalTimeSlot','journalMoodSlot','journalFormatSlot','journalDisplaySlot','journalMoreInfoSlot','journalNativeMediaActions','journalOtherAttachments'].forEach(id=>$(id)?.replaceChildren());
        if($('diaryAttachmentsDetails'))$('diaryAttachmentsDetails').open=false;
        $('journalNativeFields')?.querySelectorAll('.journal-draft-banner,.journal-consent').forEach(node=>node.remove());
        status('');$('journalEditorTools')?.remove();$('journalReadingView')?.remove();$('journalHistory')?.remove();$('diaryContent').hidden=false;
        active?.eventEditor?.dispose?.();active = options;active.contextIsNew=!options.entry;active.contextVersions={};active.contextAuto={}; const editing = options.editing, entry = options.entry;
        editing.detailsBase = clone(detailsFor(entry)); editing.details = clone(editing.detailsBase);if(!entry&&!Context.isToday($('diaryDate').value)){editing.details.occurredAt=null;editing.detailsBase.occurredAt=null;}if(options.recordState){editing.details.recordKind=options.recordState.recordKind;editing.details.event=clone(options.recordState.event);}
        editing.moodBase = entry?.mood || ''; editing.mood = editing.moodBase;
        editing.attachmentsBase = clone(entry?.attachments || []); editing.attachments = clone(entry?.attachments || []); editing.pendingMedia = 0;
        const host = $('journalNativeFields');
        const grid = el('div','journal-details-grid');
        const time=input(grid,T('记录时间'),'journalTime','time',editing.details.occurredAt ? localTime(editing.details.occurredAt,editing.details.timeZone).time : '');$('journalTimeSlot').append(time.closest('label'));
        const moodBox=el('label','journal-field journal-mood-field');moodBox.append(el('span','',T('心情')));const mood=el('select');mood.id='journalMood';moodBox.append(mood);grid.prepend(moodBox);
        // 心情改成下拉选择，最后一项“自定义…”可以自己输入；以前手写的心情会出现在“用过的心情”里。
        if(window.ChronicleMoodPicker){let entries=[];try{entries=CalendarSyncModel.listDiaryEntries(active?.getDoc?.()||window.MobileDiary.getDoc());}catch(_){}window.ChronicleMoodPicker.attach(mood,{value:editing.mood,entries});}
        else{const fallback=el('option','',editing.mood||T('未选择'));fallback.value=editing.mood||'';mood.append(fallback);}// 心情用得少：收进“心情、地点、天气与记录信息”折叠菜单的第一项。
        input(grid,T('地点'),'journalAddress','text',editing.details.location?.address);
        input(grid,T('纬度'),'journalLatitude','number',editing.details.location?.latitude);
        input(grid,T('经度'),'journalLongitude','number',editing.details.location?.longitude);
        input(grid,T('天气'),'journalWeather','text',editing.details.weather?.condition);
        input(grid,T('温度'),'journalTemperature','text',editing.details.weather?.temperature);
        input(grid,T('设备'),'journalDevice','text',editing.details.device?.name).readOnly=true;
        const originalColor=String(editing.details.appearance?.color||'');
        const displayGrid=el('div','journal-details-grid');
        const customColor=/^#[0-9a-f]{6}$/i.test(originalColor)&&originalColor.toLowerCase()!=='#f8f8f8';
        const color=input(displayGrid,T('背景颜色'),'journalColor','color',customColor?originalColor:'#d9e7d7');
        // 恢复默认：保存时清掉自定义底色，列表和阅读页回到主题默认颜色。
        const resetColor=button(T('恢复默认'),()=>{color.value='#d9e7d7';color.dataset.changed='true';color.dataset.reset='true';resetColor.disabled=true;scheduleDraft();});resetColor.id='journalColorReset';resetColor.classList.add('journal-color-reset');resetColor.disabled=!customColor||Boolean(editing.readOnly);
        color.oninput=()=>{color.dataset.changed='true';delete color.dataset.reset;resetColor.disabled=false;};const colorRow=el('span','journal-color-row');color.replaceWith(colorRow);colorRow.append(color,resetColor);
        const information=el('details','journal-context-details journal-fold');information.id='journalMoreInfo';information.append(el('summary','',T('心情、地点、天气与记录信息')),grid);$('journalMoreInfoSlot').append(information);
        const flags=el('div','journal-editor-flags');
        const pin=input(flags,T('置顶'),'journalPinned','checkbox',''); pin.checked=Boolean(editing.details.pinnedAt);
        const formatLabel=el('label','journal-field');formatLabel.append(el('span','',T('正文格式')));
        const markdown=el('select');markdown.id='journalFormat';
        for(const [value,text] of [['plain',T('纯文本')],['markdown','Markdown']]){const option=el('option','',text);option.value=value;markdown.append(option);}
        markdown.value=editing.details.format==='markdown'?'markdown':'plain';markdown.onchange=()=>{refreshMarkdown();scheduleDraft();};
        formatLabel.append(markdown);$('journalFormatSlot').append(formatLabel);
        const hidden=input(flags,T('隐藏此篇'),'journalHidden','checkbox','');hidden.checked=Boolean(editing.details.hidden);
        const display=el('details','journal-display-details journal-fold');display.id='journalDisplayFields';
        const displayBody=el('div','journal-fold-body');displayBody.append(flags,displayGrid);
        display.append(el('summary','',T('显示选项')),displayBody);$('journalDisplaySlot').append(display);
        const locationSearch=el('div','journal-location-search');const query=el('input');query.type='search';query.placeholder=T('搜索附近地点或地址');query.setAttribute('aria-label',T('搜索附近地点或地址'));
        let searchGeneration=0;const results=el('div','journal-location-results');locationSearch.append(query,button(T('查找地点'),async()=>{
            if(!native()?.searchLocations){results.textContent=T('地点搜索需要 Android 版；也可直接填写地址与坐标。');return;}
            if(!query.value.trim()||!read())return;results.textContent=T('正在查找地点…');
            const session=active,generation=++searchGeneration;let result;try{result=await native().searchLocations({query:query.value,latitude:session.editing.details.location?.latitude,longitude:session.editing.details.location?.longitude});}catch(_){result={status:'unavailable'};}if(active!==session||generation!==searchGeneration)return;
            results.replaceChildren();if(result.status!=='ok'||!result.results?.length){results.textContent=T('暂未找到地点，请补充城市/地址，或手动填写。');return;}
            result.results.forEach(place=>results.append(button(place.address||place.name||T('选择此地点'),()=>{session.editing.details.location={address:place.address||place.name||'',latitude:place.latitude??null,longitude:place.longitude??null,capturedAt:Date.now()};updateContextFields(session.editing);results.replaceChildren();scheduleDraft();})));
        }),el('small','',T('按需调用系统地理编码；以日记中已有坐标为附近参考。')),results);information.append(locationSearch);
        const meta=el('p','journal-system-info');meta.textContent=[editing.details.recordedAt?T('创建：{time}',{time:Context.formatTimestamp(editing.details.recordedAt,editing.details.timeZone)}):'',editing.details.modifiedAt?T('更新：{time}',{time:Context.formatTimestamp(editing.details.modifiedAt,editing.details.timeZone)}):'',editing.details.timeZone,editing.details.device?.osVersion?T('系统：{os}',{os:editing.details.device.osVersion}):''].filter(Boolean).join(' · ');information.append(meta);
        const tools=el('div','journal-editor-tools');
        const emoji=button(T('表情'),editBody);emoji.id='journalEmojiButton';emoji.disabled=Boolean(editing.readOnly);
        // “时间戳”（与电脑端“插入时间”相同）已去掉（用户觉得没用，2.48）。
        const format=el('div','journal-format-tools');format.append(emoji);
        // 纯文本预览已去掉：保存后打开日记即是排版效果，Markdown 用编辑器自带的“预览 / 对照”。
        const mapButton=button(T('地图'),()=>{ if (!read())return; const location=editing.details.recordKind==='event'&&editing.details.event?.kind==='location'?editing.details.event.location:editing.details.location; if (!Number.isFinite(location?.latitude)||!Number.isFinite(location?.longitude)){status(T('这篇日记没有坐标'));return;} if(native())native().openMap(location); else window.open('https://www.openstreetmap.org/?mlat='+location.latitude+'&mlon='+location.longitude,'_blank','noopener'); });mapButton.dataset.tool='map';tools.append(button(T('编辑历史'),showHistory),mapButton);
        tools.append(button(T('存为模板'),()=>{
            if(!read())return;window.CalendarSyncModel.saveTemplate(active.getDoc(),{date:$('diaryDate').value.split('-').map(Number).join('-'),title:$('diaryTitle').value||T('日记模板', null, 'templateName'),content:$('diaryContent').value,
                category:$('diaryCategory').value,tags:editing.tags,images:editing.images,attachments:editing.attachments,mood:editing.mood,details:{format:editing.details.format,appearance:clone(editing.details.appearance),...(editing.details.recordKind==='event'?{recordKind:'event',event:clone(editing.details.event)}:{}),template:true}});active.onPersist();status(T('已保存为模板，可从回顾中的模板使用'));
        }));
        const mapAction=[...tools.children].find(item=>item.dataset.tool==='map');if(mapAction)information.append(mapAction);
        // 附件里只放图片以外的文件；图片在正文下方的“图片”“拍照”里插入（选到图片也会放进正文）。
        const picker=el('input');picker.type='file';picker.accept='audio/*,video/*';picker.multiple=true;picker.hidden=true;picker.onchange=()=>{addFiles([...picker.files]);picker.value='';};
        const video=el('input');video.type='file';video.accept='video/*';video.setAttribute('capture','environment');video.hidden=true;video.onchange=()=>{addFiles([...video.files]);video.value='';};
        const audio=button(T('录音'),()=>toggleRecording(audio));const mediaTools=$('journalNativeMediaActions');mediaTools.append(button(T('添加文件'),()=>picker.click()),audio,button(T('拍视频'),()=>video.click()),picker,video);if(editing.readOnly)mediaTools.querySelectorAll('button,input').forEach(control=>control.disabled=true);
        const afterBody=el('div','journal-tool-actions journal-action-row');afterBody.id='journalEditorTools';afterBody.append(format,tools);
        $('journalToolsSlot').append(afterBody);
        active.markdownEditor=window.ChronicleMarkdownEditor?.attach({textarea:$('diaryContent'),enabled:markdown.value==='markdown',readOnly:Boolean(editing.readOnly),renderPreview:(host,text)=>window.ChronicleDiaryMarkdown.render(host,text,{format:'markdown',attachments:window.ChronicleDiaryAttachments?.list(active?.editing||{})||active?.editing.attachments||[]})});
        editing.looseImages=window.ChronicleDiaryImages?window.ChronicleDiaryImages.looseImages(editing.images||[],$('diaryContent').value):(editing.images||[]).slice();
        mountBodyImages(active);
        // 手机没有 Tab 键：正文下方固定一行缩进按钮，点按时不抢走输入框的焦点（键盘不会收起）。
        document.getElementById('diaryIndentTools')?.remove();
        // 这一行与备忘录共用同一个组件（shared/writing-tools.js）：缩进、减少缩进、表情、图片、拍照。
        // 图片、拍照：存进附件库后插在光标处（图片和文字交错排版），并自动加入这篇日记的附件。
        const writingTools=window.ChronicleWritingTools.create({variant:'touch',className:'diary-indent-tools',ids:{root:'diaryIndentTools',emoji:'diaryInlineEmoji',image:'diaryBodyImageBtn',camera:'diaryBodyCameraBtn'},
            textarea:()=>{const area=active?.bodyImages?.activeTextarea()||$('diaryContent');return area.readOnly||(area.hidden&&area.id==='diaryContent')?null:area;},onImages:files=>insertImageFiles(files)});
        const indentTools=writingTools.element,inlineEmoji=writingTools.emoji;writingTools.setDisabled(Boolean(editing.readOnly));
        ($('diaryContent').closest('.chronicle-md-editor')||$('diaryContent')).after(indentTools);
        // 这一行只在编辑正文时出现（正文有焦点、或正在点这一行与表情面板）；平时查看不显示。
        // 图文编辑时，正在写的是图片前后的某一段文字（#diaryFlow 里的文本框），同样算“在编辑正文”。
        active.cleanupIndentTools=writingTools.trackFocus(document,current=>{
            const area=$('diaryContent'),flow=$('diaryFlow');if(!area||area.readOnly)return false;
            return flow&&!flow.hidden?flow.contains(current)&&current.tagName==='TEXTAREA':current===area&&!area.hidden;
        });
        active.inlineEmojiPicker=window.ChronicleEmojiPicker?.attach({button:inlineEmoji,textarea:$('diaryContent'),target:()=>active?.bodyImages?.active?active.bodyImages.activeTextarea():null});
        active.emojiPicker=window.ChronicleEmojiPicker?.attach({button:emoji,textarea:$('diaryContent'),target:()=>active?.bodyImages?.active?active.bodyImages.activeTextarea():null});renderAttachments();mountEventEditor();offerDraft(host);refreshCalendarLinkNotice();
        if(!editing.readOnly&&editing.details.recordKind!=='event'&&Context.isToday($('diaryDate').value)){
            const preference=Context.autoPreference(pref('autoContext',null));
            if(preference==='prompt'){const consent=el('div','journal-consent'),consentActions=el('div','journal-consent-actions');consent.append(el('p','',T('是否自动记录当天地点和天气？天气只接收近似坐标，可随时关闭。')),consentActions);consentActions.append(button(T('开启'),()=>{setPref('autoContext','true');consent.remove();collectContext(true);}),button(T('暂不'),()=>{setPref('autoContext','false');consent.remove();}));host.prepend(consent);}
            const retry=button(T('获取当前位置与天气'),()=>collectContext(true,true));information.append(retry);
            collectContext(preference==='auto'&&(!Context.groupHasValue('location',editing.details.location)||!Context.groupHasValue('weather',editing.details.weather)));
        }else if(!entry)collectContext(false);
        applyReadingPreferences();
    }
    function refreshCalendarLinkNotice(){
        const host=$('journalNativeFields');if(!host||!active)return;
        let notice=$('journalCalendarLinkNotice');const entry=active.editing.id?active.getDoc()?.diary?.entries?.[active.editing.id]:null,link=entry?.details?.calendarLink;
        if(!link?.active||entry?.deleted||entry.details?.revisionOf||entry.details?.template||entry.details?.draft||entry.details?.hidden||entry.details?.trashedAt||entry.date!==link.dateKey){notice?.remove();return;}
        if(!notice){notice=el('p','journal-context-status calendar-journal-notice');notice.id='journalCalendarLinkNotice';host.prepend(notice);}
        const name=active.getDoc()?.tables?.[link.tableId]?.name||T('日历');notice.replaceChildren(document.createTextNode(T('正文已关联「{name}」 · {date}。',{name,date:link.dateKey})),button(T('解除关联并移入回收站'),()=>unlinkFromEditor(active)));
        notice.querySelector('button').id='journalUnlinkCalendar';
        Object.assign(notice.querySelector('button').style,{maxWidth:'100%',minHeight:'44px',whiteSpace:'normal'});
    }
    async function unlinkFromEditor(session){
        if(!session||active!==session||session.editing.readOnly||!session.editing.id)return;
        const doc=session.getDoc(),id=session.editing.id,entry=doc.diary?.entries?.[id],api=window.ChronicleCalendarJournal;
        if(!entry||!api.unlinkDetails(doc,entry))return;
        const before=clone(entry),oldIds=new Set(Object.keys(doc.diary.entries)),details=clone(session.editing.details),draft={date:$('diaryDate').value,title:$('diaryTitle').value,body:$('diaryContent').value,category:$('diaryCategory').value,editing:clone(session.editing),savedAt:Date.now()};
        session.unlinkCalendarAt=Date.now();session.contextCollecting=false;
        try{window.MobileDiary.saveEditor();const candidate=clone(session.getDoc().diary.entries[id]);if(!candidate.details?.trashedAt)return;try{if(session.contextSavePromise)await session.contextSavePromise;else await window.MobileChronicle?.flushLocal?.();}catch(error){
            const latest=session.getDoc();if(Context.sameValue(latest.diary?.entries?.[id],candidate)){latest.diary.entries[id]=before;for(const key of Object.keys(latest.diary.entries))if(!oldIds.has(key)&&latest.diary.entries[key]?.details?.revisionOf===id)delete latest.diary.entries[key];session.onPersist();}
            throw error;
        }}catch(_){session.editing.details=details;session.unlinkCalendarAt=0;try{localStorage.setItem('chronicle.draft.'+id,JSON.stringify(draft));}catch(_){}const notice=el('p','journal-context-status',T('解除关联未能保存，原日记和日历已保留；编辑内容已留在本机草稿，可重试。'));notice.setAttribute('role','status');$('diaryList')?.prepend(notice);if(active===session)status(notice.textContent);}
    }
    function mountEventEditor(){if(!active)return;active.eventEditor?.dispose?.();active.eventEditor=window.MobileJournalEvents?.mount(active.editing,active.entry)||null;}
    function hasEventData(){return Boolean(active?.eventEditor?.hasData());}
    function end(discard) { unmountBodyImages(active);document.getElementById('diaryIndentTools')?.remove();active?.emojiPicker?.destroy?.();active?.inlineEmojiPicker?.destroy?.();active?.cleanupIndentTools?.();active?.markdownEditor?.destroy?.();clearTimeout(draftTimer); if(discard)discardDraft(); if(active&&!active.savedEntryId)active.cancelled=true;active?.eventEditor?.dispose?.();active=null;$('mobileEventFields')?.remove();$('mobileLinkedEvents')?.remove();stopRecording();recorder=null;recordingStream=null; }
    function applyReadingPreferences() {
        if(fonts)fonts.apply();
        else document.documentElement.style.setProperty('--journal-font-size',pref('fontSize','16')+'px');
        document.documentElement.style.setProperty('--journal-font-family',{system:'system-ui, sans-serif',serif:'ui-serif, Georgia, serif',mono:'ui-monospace, monospace'}[pref('fontFamily','system')]||'system-ui, sans-serif');
        document.body.classList.toggle('journal-indent',pref('indent','false')==='true');
    }
    function refreshTemplates(){const select=$('journalDefaultTemplate');if(!select)return;select.replaceChildren();const none=el('option','',T('不用模板'));none.value='';select.append(none);for(const entry of window.CalendarSyncModel.listTemplates(window.MobileDiary?.getDoc()||{})){const option=el('option','',entry.title||T('无标题模板'));option.value=entry.id;select.append(option);}select.value=pref('defaultTemplate','');}
    function applyTemplate(entry){if(!active)return;const details=detailsFor(entry);active.editing.details.format=details.format||'plain';active.editing.details.appearance=clone(details.appearance);if(details.recordKind==='event'){active.editing.details.recordKind='event';active.editing.details.event=clone(details.event);mountEventEditor();$('diaryEditorTitle').textContent=T('记录事件');}active.editing.mood=entry.mood||'';$('journalFormat').value=details.format==='markdown'?'markdown':'plain';(window.ChronicleMoodPicker?window.ChronicleMoodPicker.set($('journalMood'),active.editing.mood||''):($('journalMood').value=active.editing.mood));if(/^#[0-9a-f]{6}$/i.test(details.appearance?.color||'')){$('journalColor').value=details.appearance.color;delete $('journalColor').dataset.reset;if($('journalColorReset'))$('journalColorReset').disabled=false;}refreshMarkdown();scheduleDraft();}
    function lock() { document.documentElement.classList.add('journal-locked'); }
    async function unlock() { const p=native(); if (!p) {status(T('隐私锁需要 Android 设备'));return;} const result=await p.authenticate();if(result.status==='ok')document.documentElement.classList.remove('journal-locked'); }
    async function openFromReminder(){try{const result=await native()?.consumeOpenJournal?.();if(result?.requested)window.MobileChronicle?.switchPane('diary');}catch(_){}}
    function initialize() {
        const settings=$('settingsGeneralHost'),grid=$('settingsRecordHost'),appearance=$('settingsAppearanceHost'),privacyHost=$('settingsPrivacyHost');
        if(!grid||!settings||!privacyHost||$('journalAutoContext'))return;
        const automatic=input(grid,T('当天日历和日记自动记录地点、天气'),'journalAutoContext','checkbox','');automatic.checked=Context.autoPreference(pref('autoContext',null))==='auto';automatic.onchange=()=>{setPref('autoContext',automatic.checked);};
        grid.append(el('p','journal-context-status',T('编辑当天日历或日记时，前台定位并补充缺失信息；天气服务使用近似坐标。保留已有内容，历史日期不填入今天的地点或天气。')));
        fonts?.mount(appearance);
        const template=el('select');template.id='journalDefaultTemplate';template.setAttribute('aria-label',T('新日记默认模板'));template.onchange=()=>setPref('defaultTemplate',template.value);grid.append(el('label','',T('新日记默认模板')),template);refreshTemplates();
        const font=el('select');font.setAttribute('aria-label',T('正文字体'));for(const[value,text]of[['system',T('系统字体')],['serif',T('衬线字体')],['mono',T('等宽字体')]]){const option=el('option','',text);option.value=value;font.append(option);}font.value=pref('fontFamily','system');font.onchange=()=>{setPref('fontFamily',font.value);applyReadingPreferences();};const fontLabel=el('label','journal-field');fontLabel.append(el('span','',T('正文字体')),font);appearance.append(fontLabel);
        const indent=input(appearance,T('阅读时首行缩进'),'journalIndent','checkbox','');indent.checked=pref('indent','false')==='true';indent.onchange=()=>{setPref('indent',indent.checked);applyReadingPreferences();};
        privacyHost.append(el('h3','',T('每日提醒')),el('p','journal-context-status',T('开启后，每天在设定时间提醒你写日记。')));const reminder=input(privacyHost,T('每天提醒我写日记'),'journalReminder','checkbox','');const time=input(privacyHost,T('提醒时间'),'journalReminderTime','time','21:00');
        const custom=input(privacyHost,T('使用自定义提醒文案'),'journalReminderCustom','checkbox','');const message=input(privacyHost,T('提醒文案'),'journalReminderMessage','text','');message.maxLength=200;message.placeholder=T('留一点时间，记录今天。');message.disabled=true;
        privacyHost.append(el('p','journal-context-status',T('提醒由手机系统通知发出，省电模式下可能稍有延后。')));
        const updateReminder=async()=>{if(!native()){reminder.checked=false;return;}const[hour,minute]=time.value.split(':').map(Number);const result=await native().setReminder({enabled:reminder.checked,hour,minute,custom:custom.checked,message:message.value});if(result.status!=='ok'){reminder.checked=false;alert(T('通知权限未开启，提醒未启用。'));}};reminder.onchange=updateReminder;time.onchange=updateReminder;custom.onchange=()=>{message.disabled=!custom.checked;updateReminder();};message.onchange=updateReminder;
        const privacy=input(privacyHost,T('系统凭据隐私锁'),'journalPrivacy','checkbox','');privacy.onchange=async()=>{
            const p=native();if(!p){privacy.checked=false;return;}const verified=await p.authenticate();if(verified.status!=='ok'){privacy.checked=!privacy.checked;return;}const result=await p.setPrivacyLock({enabled:privacy.checked});if(result.status==='ok'){setPref('privacyLock',privacy.checked);document.documentElement.classList.remove('journal-locked');}else{privacy.checked=false;alert(T('请先在 Android 设置中启用屏幕锁。'));}
        };
        const screen=el('div','journal-lock-screen');screen.id='journalLockScreen';screen.append(el('h1','',T('岁时')),el('p','',T('日记已锁定')),button(T('使用设备密码解锁'),unlock));document.body.append(screen);
        if(!window.MobileJournalLock&&pref('privacyLock','false')==='true')lock();
        $('chronicleVersion')?.remove();const version=el('p','journal-context-status',T('岁时')+' '+(window.ChronicleAppInfo?.version||T('开发版')));version.id='mobileBuildVersion';settings.append(version);
        const nativeSettings=native()?.getPreferences?.();
        if(nativeSettings){[reminder,time,custom,message].forEach(field=>field.disabled=true);Promise.resolve(nativeSettings).then(value=>{if(!window.MobileJournalLock){privacy.checked=value.privacyLock;setPref('privacyLock',value.privacyLock);if(value.privacyLock)lock();}reminder.checked=value.reminderEnabled;custom.checked=Boolean(value.reminderCustom);message.value=value.reminderMessage||'';time.value=String(value.reminderHour??21).padStart(2,'0')+':'+String(value.reminderMinute??0).padStart(2,'0');if(value.appVersion)version.textContent='Chronicle '+value.appVersion;}).catch(()=>{}).finally(()=>{[reminder,time,custom].forEach(field=>field.disabled=false);message.disabled=!custom.checked;});}
        $('diaryEditor').addEventListener('input',scheduleDraft);
        document.addEventListener('visibilitychange',()=>{if(document.hidden){stopRecording();saveDraft();if(!window.MobileJournalLock&&pref('privacyLock','false')==='true')lock();}});
        openFromReminder();
        window.Capacitor?.Plugins?.App?.addListener('appStateChange',state=>{if(state.isActive)openFromReminder();if(!state.isActive){stopRecording();saveDraft();if(!window.MobileJournalLock&&pref('privacyLock','false')==='true')lock();}});
        window.MobileJournalLock?.initialize(privacyHost,screen);
        applyReadingPreferences();
    }
    window.MobileJournalFeatures={begin,read,end,insertImageFiles,insertExistingImage,syncBodyImages,refreshImages,bodyImages:()=>active?.bodyImages||null,closeEmoji:()=>active?.emojiPicker?.close(),refreshCalendarLinkNotice,refreshAttachmentCount,refreshMarkdown,editBody,hasEventData,mountEventEditor,refreshTemplates,applyTemplate,safePreview,addFiles,renderAttachments,scheduleDraft,initialize,collectContext,stopRecording,
        listDrafts:()=>Object.keys(localStorage).filter(key=>key.startsWith('chronicle.draft.')).flatMap(key=>{try{const draft=JSON.parse(localStorage.getItem(key));return[{id:key,originalId:draft.editing.id,date:draft.date,title:draft.title,content:draft.body,details:clone(draft.editing.details),createdAt:draft.savedAt}];}catch(_){return[];}}),
        restoreDraft:(key)=>{if(!active)return;const draft=JSON.parse(localStorage.getItem(key)||'null');if(!draft)return;active.awaitingDraftChoice=false;const id=active.editing.id;Object.assign(active.editing,clone(draft.editing),{id,pendingMedia:0});active.draftStorageKey=key;active.foreignDraft=draft.foreignDraft;$('diaryDate').value=draft.date;$('diaryTitle').value=draft.title;$('diaryContent').value=draft.body;$('diaryCategory').value=draft.category;updateContextFields(active.editing);$('journalTime').value=active.editing.details.occurredAt?localTime(active.editing.details.occurredAt,active.editing.details.timeZone).time:'';(window.ChronicleMoodPicker?window.ChronicleMoodPicker.set($('journalMood'),active.editing.mood||''):($('journalMood').value=active.editing.mood||''));$('journalPinned').checked=Boolean(active.editing.details.pinnedAt);$('journalHidden').checked=Boolean(active.editing.details.hidden);$('journalFormat').value=active.editing.details.format==='markdown'?'markdown':'plain';refreshMarkdown();syncBodyImages();mountEventEditor();active.onMediaChange();document.querySelectorAll('.journal-draft-banner').forEach(node=>node.remove());status(draft.pendingMedia?T('已恢复草稿；上次未完成的附件请重新添加。'):T('已恢复本机草稿'));},
        canSave:()=>{if(recorder?.state==='recording'){status(T('请先结束录音'));return false;}if(active?.editing.pendingMedia>0){status(T('请等原始附件保存完成'));return false;}if(active?.editing.pendingBodyImages>0){status(T('图片还在保存，请稍候再保存'));return false;}return true;},saved:id=>{if(active){const session=active;session.savedEntryId=id;session.savedContextDate=$('diaryDate').value;session.contextSaveConfirmed=false;session.contextSavePromise=Promise.resolve().then(()=>window.MobileChronicle?.flushLocal?.()).then(()=>{session.contextSaveConfirmed=true;});session.contextSavePromise.catch(()=>{});}discardDraft();}};
})();
