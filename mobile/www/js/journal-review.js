(function () {
    'use strict';
    const $=id=>document.getElementById(id);
    let explorer=null,eventExplorer=null,mode='recent',reviewRange='30',pendingRefresh=false;
    const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
    const button=(text,action)=>{const el=node('button','journal-tool',text);el.type='button';el.onclick=action;return el;};
    let closeAttachmentViewer=null;
    async function openAttachment(attachment) {
        const media=window.MobileDiary.getMedia();
        closeAttachmentViewer?.();$('journalAttachmentViewer')?.remove();const viewer=node('div','journal-attachment-viewer');viewer.id='journalAttachmentViewer';
        // 手机返回键先关掉查看器（日记、备忘录的阅读页和编辑页里点开图片时都一样），再轮到下面的页面。
        const releaseBack=window.ChronicleContextMenu?.pushBackLayer?.(()=>close()),close=()=>{releaseBack?.();if(closeAttachmentViewer===close)closeAttachmentViewer=null;viewer.remove();};closeAttachmentViewer=close;
        const message=node('p','journal-context-status');viewer.append(button(T('关闭'),close),node('strong','',attachment.name||T('附件原件')));
        viewer.append(button(T('保存原件'),async()=>{try{if(!await media.ensureAttachment(attachment))throw new Error(T('原件尚未下载，请联网同步后重试。'));const bytes=await media.readFile(attachment.original?.path||CalendarMediaStore.fileName(attachment.id));if(bytes===null)throw new Error(T('原件暂不可用'));
            const plugin=window.Capacitor?.Plugins?.JournalContext;if(plugin)await plugin.saveDocument({name:attachment.name||attachment.id,mime:attachment.mime||'application/octet-stream',base64:CalendarMediaStore.bytesToBase64(bytes)});
            else{const url=URL.createObjectURL(new Blob([bytes],{type:attachment.mime||'application/octet-stream'}));const link=node('a');link.href=url;link.download=attachment.name||attachment.id;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}message.textContent=T('原件已交给保存界面。');
        }catch(error){message.textContent=error.message||T('保存原件失败');}}),message);document.body.append(viewer);
        if(!['image','audio','video'].includes(attachment.kind)){message.textContent=T('{type} · 可保存原件后用系统应用查看。',{type:attachment.mime||T('文件')});return;}
        try{const url=await media.urlForAttachment(attachment);if(!url){message.textContent=T('原件暂未下载，请联网同步后重试。');return;}if(!viewer.isConnected)return;
            const content=node(attachment.kind==='video'?'video':attachment.kind==='audio'?'audio':'img');content.src=url;if(content.tagName!=='IMG')content.controls=true;viewer.append(content);
        }catch(error){message.textContent=T('读取原件失败，请重试。');}
    }
    function drafts(){return window.MobileJournalFeatures?.listDrafts()||[];}
    function draftStorage(){const values={};for(const key of Object.keys(localStorage).filter(key=>key.startsWith('chronicle.draft.'))){try{values[key]=JSON.parse(localStorage.getItem(key));}catch(_){throw new Error(T('有本机草稿无法读取，完整备份未生成。'));}}return {chronicleMobileDiaryDrafts:values};}
    function mergeDraftStorage(storageData){
        const parse=value=>typeof value==='string'?JSON.parse(value):value||{};
        const values={...parse(storageData?.chronicleMobileDiaryDrafts)};
        for(const [key,raw]of Object.entries(parse(storageData?.chronicleDiaryDrafts))){
            const draft=parse(raw);if(!draft||typeof draft!=='object')continue;
            const fields=draft.fields||{},entry=window.MobileDiary.getDoc().diary?.entries?.[draft.entryId];
            const details=fields.details||ChronicleDiaryNative.detailsForEntry(entry||{content:draft.originalContent||'',date:draft.date});
            values['chronicle.draft.desktop.'+encodeURIComponent(key)]={date:draft.date,title:draft.title||'',body:draft.body||'',category:draft.category||'',savedAt:draft.savedAt||draft.updatedAt||Date.now(),
                editing:{...fields,id:draft.entryId||null,tags:draft.tags||[],images:draft.images||[],originalContent:draft.originalContent||'',details,detailsBase:fields.detailsBase||details,attachments:fields.attachments||[],attachmentsBase:fields.attachmentsBase||[],mood:fields.mood||'',moodBase:fields.moodBase||'',pendingMedia:0},foreignDraft:{platform:'desktop',key,record:draft}};
        }
        for(const [key,value] of Object.entries(values)){
            if(!key.startsWith('chronicle.draft.'))continue;const data=typeof value==='string'?JSON.parse(value):value;
            if(!data||typeof data!=='object'||!data.editing)continue;
            const serialized=JSON.stringify(data),previous=localStorage.getItem(key);let target=key;
            if(previous&&previous!==serialized){let index=1;while(localStorage.getItem(target=key+'.restored.'+index))index++;}
            if(previous!==serialized)localStorage.setItem(target,serialized);
        }
    }
    async function restoreDoc(doc,storageData){await window.MobileChronicle.flushLocal();mergeDraftStorage(storageData);await window.MobileChronicle.restoreDoc(doc);}
    function resumeDraft(draft){window.MobileChronicle.switchPane('diary');const existing=window.MobileDiary.getDoc().diary?.entries?.[draft.originalId];window.MobileDiary.openEditor(existing&&!existing.deleted?draft.originalId:null,draft.date);window.MobileJournalFeatures.restoreDraft(draft.id);}
    function getExplorer() {
        if(explorer)return explorer;
        if(!window.ChronicleDiaryExplorer)return null;
        // contextMenu：列表里带操作按钮的行（回收站、模板、草稿等）长按弹出同样的操作。
        explorer=window.ChronicleDiaryExplorer.create({contextMenu:true,getDoc:()=>window.MobileDiary.getDoc(),getMedia:()=>window.MobileDiary.getMedia(),
            onSave:()=>window.MobileDiary.persist(),openEntry:id=>{if(id.startsWith('chronicle.draft.')){const draft=drafts().find(d=>d.id===id);if(draft)resumeDraft(draft);return;}window.MobileChronicle.switchPane('diary');window.MobileDiary.openEntry(id);},
            openAttachment,composeFromTemplate:entry=>{window.MobileChronicle.switchPane('diary');window.MobileDiary.composeFromTemplate(entry);},
            getSetting:key=>key==='journalMapMode'?(localStorage.getItem('chronicle.journalMapMode')||'simple'):localStorage.getItem('chronicle.'+key),setSetting:(key,value)=>localStorage.setItem('chronicle.'+key,value),
            getDrafts:drafts,resumeDraft,removeDraft:key=>localStorage.removeItem(key)});
        return explorer;
    }
    async function download(name,mime,text) {
        const plugin=window.Capacitor?.Plugins?.JournalContext;
        if(plugin){const bytes=new TextEncoder().encode(text);let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));const result=await plugin.saveDocument({name,mime,base64:btoa(binary)});if(result.status==='error')throw new Error(T('保存失败'));return;}
        const url=URL.createObjectURL(new Blob([text],{type:mime}));const link=node('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    async function exportData(kind,status) {
        status.textContent=T('正在准备，请稍候…');
        try {
            const api=window.ChronicleDiaryBackup,doc=await window.MobileChronicle.flushLocal(),media=window.MobileDiary.getMedia();
            const stamp=new Date().toISOString().slice(0,10);
            if(kind==='backup'){const bundle=await api.createBundle({doc,storageData:draftStorage(),mediaStore:media});await download(T('岁时')+'-'+stamp+'.json','application/json',JSON.stringify(bundle));}
            if(kind==='text')await download(T('岁时')+'-'+stamp+'.txt','text/plain',api.exportText(doc));
            if(kind==='html'||kind==='pdf'){
                let html=await api.exportHTML(doc,{mediaStore:media});
                const parsed=new DOMParser().parseFromString(html,'text/html');await window.ChronicleDiaryMarkdown.renderExportDocument(parsed);html='<!doctype html>'+parsed.documentElement.outerHTML;
                if(kind==='pdf'&&window.Capacitor?.Plugins?.JournalContext)await window.Capacitor.Plugins.JournalContext.printDocument({html,name:T('岁时日记')});
                else await download(T('岁时')+'-'+stamp+'.html','text/html',html);
            }
            status.textContent=kind==='pdf'?T('请在系统打印界面选择保存为 PDF。'):T('文件已交给保存界面。');
        }catch(error){status.textContent=error.message||T('导出失败，未生成不完整备份');}
    }
    function exportControls(host) {
        const controls=node('section','settings-data-tools');controls.id='journalDataTools';controls.append(node('h3','',T('备份与导出')));
        const row=node('div','journal-editor-tools'),status=node('p','journal-context-status');
        [['backup',T('完整备份（含原件）')],['text',T('导出 TXT')],['html',T('导出 HTML')],['pdf',T('导出 PDF')]].forEach(([kind,label])=>row.append(button(label,()=>exportData(kind,status))));
        const input=node('input');input.type='file';input.accept='.json,application/json';input.hidden=true;
        input.onchange=async()=>{const file=input.files[0];input.value='';if(!file)return;
            try{const pack=await window.ChronicleDiaryBackup.validateBundle(await file.text());if(!confirm(T('合并备份中的 {entries}和 {files}？当前数据会保留。',{entries:T('{n} 条记录',{n:pack.entryCount}),files:T('{n} 个文件',{n:pack.fileCount})})))return;
                await window.ChronicleDiaryBackup.restoreBundle(pack.bundle,{getCurrentDoc:()=>window.MobileChronicle.flushLocal(),mediaStore:window.MobileDiary.getMedia(),writeDoc:restoreDoc});status.textContent=T('备份已校验并合并');getExplorer()?.refresh();
            }catch(error){status.textContent=error.message||T('备份无效，未写入数据');}};
        row.append(button(T('恢复完整备份'),()=>input.click()),input);controls.append(row,status);host.append(controls);
        if(window.ChronicleDiaryImporters){
            const foreign=node('input');foreign.type='file';foreign.accept='.zip,.json,application/zip,application/json';foreign.hidden=true;
            foreign.onchange=async()=>{const file=foreign.files[0];foreign.value='';if(!file)return;status.textContent=T('正在检查导入文件…');
                try{const plan=await window.ChronicleDiaryImporters.parse(file,{filename:file.name});if(!confirm(T('将此备份的日记和附件合并到现有记录中？'))){status.textContent=T('已取消导入');return;}
                    if(plan.format==='chronicle-backup'){await window.ChronicleDiaryBackup.restoreBundle(plan.bundle,{getCurrentDoc:()=>window.MobileChronicle.flushLocal(),mediaStore:window.MobileDiary.getMedia(),writeDoc:restoreDoc});status.textContent=T('岁时备份已合并');}
                    else{const baseline=await window.MobileChronicle.flushLocal(),seen={};for(const key of ['entries','categories','tags'])seen[key]=new Set(Object.keys(baseline.diary?.[key]||{}));
                        const result=await window.ChronicleDiaryImporters.apply(plan,{doc:baseline,mediaStore:window.MobileDiary.getMedia()});const fresh=await window.MobileChronicle.flushLocal();
                        for(const key of ['entries','categories','tags'])for(const [id,value]of Object.entries(fresh.diary?.[key]||{}))if(!seen[key].has(id)&&result.doc.diary?.[key]?.[id]){result.doc.diary[key][id]=value;if(key==='entries'){result.imported=Math.max(0,result.imported-1);result.skipped++;}}
                        await window.MobileChronicle.restoreDoc(CalendarSyncModel.mergeDocs([fresh,result.doc]));status.textContent=T('已导入 {imported}，跳过 {skipped}',{imported:T('{n} 条记录',{n:result.imported}),skipped:T('{n} 条重复记录',{n:result.skipped})});}getExplorer()?.refresh();
                }catch(error){status.textContent=error.message||T('导入失败，当前数据未被覆盖');}};
            row.append(button(T('导入一本日记 / 时间戳 / Day One / 岁时'),()=>foreign.click()),foreign);
        }
    }
    function renderRecent(body){
        const Review=window.ChronicleReviewTimeline,now=new Date(),todayKey=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate(),doc=window.MobileDiary.getDoc();
        // 日记锁定时不列出日记内容，只保留日历记录与待办数量。
        const locked=document.documentElement.classList.contains('journal-locked');
        const data=Review.collect({entries:locked?[]:CalendarSyncModel.listDiaryEntries(doc),tables:window.MobileChronicle.getTables(),range:reviewRange,todayKey,describe(entry){
            const isEvent=Boolean(window.ChronicleDiaryEvents?.isEvent(entry));
            return{isEvent,summary:isEvent?window.ChronicleDiaryEvents.summarizeEvent(entry,doc):window.ChronicleDiaryMarkdown.summary(window.ChronicleDiaryNative.visibleBody(entry.content),window.ChronicleDiaryNative.detailsForEntry(entry).format,220)};
        }});
        Review.render(body,{data,range:reviewRange,todayKey,
            onRange(value){reviewRange=value;renderRecent(body);},
            onWrite(){window.MobileChronicle.switchPane('diary');window.MobileDiary.openEditor(null,todayKey);},
            open(entry){if(entry.kind==='diary'){window.MobileChronicle.switchPane('diary');window.MobileDiary.openEntry(entry.id);}else window.MobileChronicle.showDate(entry.tableId,entry.dateKey);}});
    }
    function render() {
        const host=$('mobileReviewContent');if(!host)return;pendingRefresh=false;eventExplorer?.dispose?.();eventExplorer=null;host.replaceChildren();
        const tools=node('div','journal-review-tabs');
        const viewSelect=node('select','mobile-review-view-select');viewSelect.setAttribute('aria-label',T('回顾视图'));
        for(const [value,label]of [['recent',T('近期回顾')],['statistics',T('年度统计')],['gallery',T('图库')],['photo-calendar',T('照片日历')],['map',T('足迹')],['templates',T('模板')],['trash',T('回收站')],['hidden',T('隐藏日记')],['drafts',T('草稿箱')],['events',T('事件记录')],['event-types',T('事件类型')],['event-stats',T('事件统计')]]){const option=node('option','',label);option.value=value;viewSelect.append(option);}
        viewSelect.value=mode;viewSelect.onchange=()=>{mode=viewSelect.value;render();};
        tools.append(viewSelect,button(T('随机翻一篇'),()=>getExplorer()?.random()));host.append(tools);
        const body=node('div');body.id='mobileExplorerHost';
        // 近期回顾与电脑端“回顾”是同一套界面（shared/review-timeline.js）；待办数量在统计卡里，不再单独写一行。
        if(mode==='recent'&&window.ChronicleReviewTimeline){host.append(body);renderRecent(body);return;}
        const todos=window.MobileChronicle?.collectTodos()||[];
        host.append(node('p','journal-context-status',T('未完成待办 {open} · 已完成 {done}',{open:todos.filter(t=>!t.done).length,done:todos.filter(t=>t.done).length})));
        host.append(body);
        if(mode.startsWith('event')&&window.ChronicleDiaryEventUI)eventExplorer=window.ChronicleDiaryEventUI.render(body,mode,{getDoc:()=>MobileDiary.getDoc(),onSave:()=>{MobileDiary.persist();render();},openEntry:id=>{MobileChronicle.switchPane('diary');MobileDiary.openEntry(id);},onCreateEvent:typeId=>window.MobileJournalEvents.start(typeof typeId==='object'?typeId.id:typeId)});
        else getExplorer()?.render(body,mode);
        if(mode==='statistics'){
            const timeline=node('details','journal-calendar-recap');timeline.append(node('summary','',T('日历中的近期记录')));
            const records=[];Object.entries(window.MobileChronicle.getTables()).forEach(([id,table])=>{if(table.archived)return;Object.entries(table.data||{}).forEach(([date,item])=>{if(item.text?.trim())records.push({id,date,text:item.text});});});
            records.sort((a,b)=>new Date(b.date.replace(/-/g,'/'))-new Date(a.date.replace(/-/g,'/')));records.slice(0,50).forEach(record=>timeline.append(button(record.date+' · '+record.text.slice(0,70),()=>window.MobileChronicle.openDate(record.id,record.date))));host.append(timeline);
        }
    }
    function refresh(){if(document.body.dataset.activePane!=='review')return;if(document.querySelector('.eui-modal')){pendingRefresh=true;return;}render();}
    new MutationObserver(()=>{if(pendingRefresh&&!document.querySelector('.eui-modal'))refresh();}).observe(document.body,{childList:true});
    window.MobileJournalReview={initializeSettings:()=>{const host=$('settingsDataHost');if(host&&!$('journalDataTools'))exportControls(host);},render,show:key=>{mode=key;render();},refresh,openAttachment};
})();
