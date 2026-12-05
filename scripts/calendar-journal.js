/* Date-editor journal access and explicit, transactional text linking. */
(function(){
    'use strict';
    const Links=window.ChronicleCalendarJournal,Model=window.CalendarSyncModel,Native=window.ChronicleDiaryNative;
    if(!Links)return;
    const $=id=>document.getElementById(id),copy=value=>JSON.parse(JSON.stringify(value));
    let session=null,serial=0,saving=false,localLegacyBaseline=null;
    const legacyRevision=()=>appStorage.getRevision?appStorage.getRevision('calendarTables')+':'+appStorage.getRevision('customTags'):'unversioned';
    const invoke=(channel,data)=>{try{return window.require('electron').ipcRenderer.invoke(channel,data);}catch(_){return Promise.reject(Error(T('此设备暂不支持该功能')));}};
    const metadata=window.ChronicleCalendarMetadataUI.create({host:$('calendarMetadataHost'),isActive:()=>Boolean(session),
        getPreference:()=>appStorage.getItem('journalAutoContext'),setPreference:value=>appStorage.setItem('journalAutoContext',value),getLatestMetadata:target=>target?Model.readCellMetadata(loadDiaryDoc(),target.tableId,target.date):session?Model.readCellMetadata(loadDiaryDoc(),session.tableId,session.date):null,
        lateStatusHost:$('calendarWorkspace'),persistCaptured:persistCapturedContext,isSavedTargetValid:target=>{const fresh=contextTarget(target.tableId,target.date);return Boolean(fresh&&fresh.cellClock===target.cellClock&&fresh.createdAt===target.createdAt);},
        platform:{getDeviceInfo:()=>invoke('journal-device-info'),capabilities:()=>invoke('journal-capabilities'),getCurrentLocation:()=>invoke('journal-current-location'),request:url=>invoke('journal-weather',{url})}});
    function metadataExists(doc,tableId,date){return Object.keys(doc.calendarMetadata?.[tableId]||{}).some(key=>Links.dateKey(key)===Links.dateKey(date));}
    function cellExists(doc,tableId,date){return Object.entries(doc.tables?.[tableId]?.days||{}).some(([key,value])=>Links.dateKey(key)===Links.dateKey(date)&&value&&!value.deleted);}
    function contextTarget(tableId,date){const doc=loadDiaryDoc(),table=doc.tables?.[tableId],cell=Object.entries(table?.days||{}).find(([key])=>Links.dateKey(key)===Links.dateKey(date))?.[1],meta=Model.readCellMetadata(doc,tableId,date);if(!table||table.deleted||table.archive?.archived||!tables[tableId]||tables[tableId].archived||cell?.deleted||(!cell&&!metadataExists(doc,tableId,date)))return null;return{tableId,date,cellClock:cell?.updatedAt??null,createdAt:meta.details.createdAt??null};}
    async function persistCapturedContext(target,makePatch,allowed){
        if(!allowed())return;await window.calendarSyncEngine?.flushLocal?.();if(!allowed())return;
        const freshTarget=contextTarget(target.tableId,target.date);if(!freshTarget||freshTarget.cellClock!==target.cellClock||freshTarget.createdAt!==target.createdAt)return;
        const base=loadDiaryDoc(),patch=makePatch(Model.readCellMetadata(base,target.tableId,target.date));if(!Object.keys(patch).length||!allowed())return;
        const nextDoc={...base,calendarMetadata:{...(base.calendarMetadata||{}),[target.tableId]:{...(base.calendarMetadata?.[target.tableId]||{})}}},key=Links.dateKey(target.date),oldRecord=nextDoc.calendarMetadata?.[target.tableId]?.[key];
        if(!Model.saveCellMetadata(nextDoc,target.tableId,target.date,patch).changed)return;
        nextDoc.calendarMetadata[target.tableId][key]={...(oldRecord||{}),...nextDoc.calendarMetadata[target.tableId][key]};
        const table=tables[target.tableId],nextTables={...tables,[target.tableId]:{...table,calendarMetadata:nextDoc.calendarMetadata[target.tableId]}};
        persistCellValues({calendarTables:JSON.stringify(nextTables),syncDoc:JSON.stringify(nextDoc)});
        tables=nextTables;if(currentTableId===target.tableId)dayData=tables[target.tableId].data;
        setDiaryDoc(nextDoc,{render:false,prefetch:false,calendarTransaction:true});window.calendarSyncEngine?.notifyLocalChange();renderCalendar();
    }
    const locked=()=>Boolean(window.ChronicleJournalSettings?.isLocked());
    const element=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
    function linkedTexts(doc){const result=new Map();for(const raw of Object.values(doc?.diary?.entries||{})){
        const link=raw?.details?.calendarLink;if(!link?.active||raw.deleted||raw.details?.trashedAt||raw.details?.hidden||raw.details?.revisionOf)continue;
        const table=doc.tables?.[link.tableId],key=Object.keys(table?.days||{}).find(key=>Links.dateKey(key)===Links.dateKey(link.dateKey)),cell=table?.days?.[key];
        if(table&&!table.deleted&&cell&&!cell.deleted)result.set(JSON.stringify([link.tableId,key]),{tableId:link.tableId,dateKey:key,text:cell.text||''});
    }return result;}
    let observed=linkedTexts(loadDiaryDoc());
    function applyCalendarChanges(changes){let changed=false;const applied=[];for(const patch of changes||[]){
        const table=tables[patch.tableId];if(!table)continue;
        const key=Object.keys(table.data||{}).find(key=>Links.dateKey(key)===Links.dateKey(patch.dateKey))||patch.dateKey;
        const cell=table.data?.[key];if(String(cell?.text||'')===patch.text)continue;
        if(!table.data)table.data={};table.data[key]={...(cell||{color:'',tags:[]}),text:patch.text};changed=true;applied.push({...patch,dateKey:key});
        if(currentTableId===patch.tableId)dayData=table.data;
    }if(changed){window.calendarSyncEngine?.ackCalendarProjections?.(applied);saveTables();}return changed;}
    // 当天创建的备忘录：只读列出，点“打开备忘录”先保存（未改动时只关闭）再跳到备忘录。
    let memoTicket=0;
    async function renderMemos(target){
        const host=$('calendarDayMemos');if(!host)return;const ticket=++memoTicket;
        const memos=await window.ChronicleCalendarMemos?.load(window.ChronicleMemoAdapter,target.date)||[];
        if(ticket!==memoTicket||session!==target)return;host.replaceChildren();host.hidden=!memos.length;if(!memos.length)return;
        const header=element('div','calendar-journal-heading');header.append(element('strong','',T('当天备忘录 · {n} 条',{n:memos.length})));host.append(header);
        const list=element('div','calendar-journal-list');
        for(const memo of memos){const card=element('article','calendar-journal-card calendar-memo-card'),head=element('div','calendar-journal-heading');head.append(element('strong','',window.ChronicleCalendarMemos.titleOf(memo)));
            const open=element('button','calendar-journal-open',T('打开备忘录'));open.type='button';open.onclick=()=>openMemo(memo.id);head.append(open);card.append(head);
            const text=window.ChronicleCalendarMemos.preview(memo);if(text)card.append(element('p','calendar-memo-preview',text));list.append(card);}
        host.append(list);
    }
    async function openMemo(id){
        if(saving)return;const saved=await window.saveEdit();if(saved===false||$('editOverlay').style.display!=='none')return;
        await Promise.resolve(window.switchWorkspace?.('memos'));await window.ChronicleMemoWorkspace?.open?.(id);
    }
    function refresh(){
        if(!session||$('editOverlay').style.display==='none')return;
        renderMemos(session);
        const host=$('calendarDayJournals'),check=$('calendarDiaryLink');host.replaceChildren();
        if(locked()){
            check.disabled=true;check.checked=false;
            const unlock=element('button','calendar-journal-open',T('解锁后查看当天日记'));unlock.type='button';unlock.onclick=async()=>{if(await window.ChronicleJournalSettings.requestUnlock())refresh();};host.append(unlock);return;
        }
        const doc=loadDiaryDoc(),link=Links.getLink(doc,session.tableId,session.date);
        if(!session.linkEdited)session.linkValue=Boolean(link);
        check.checked=Boolean(session.linkValue);
        check.disabled=saving||(!link&&!$('textInput').value.trim());
        const available=tables[session.tableId]&&tables[session.tableId].archived!==true;
        if(!available){check.disabled=true;$('calendarJournalStatus').textContent=T('原日历已归档或删除，当前输入已保留，可复制后取消。');}
        const current=tables[session.tableId]?.data?.[session.date]?.text||'';
        if(available&&!saving&&$('textInput').value===session.initialText){$('textInput').value=current;session.initialText=current;}
        const entries=Links.listForDate(doc,session.date),header=element('div','calendar-journal-heading');
        header.append(element('strong','',T('当天日记 · {n} 篇',{n:entries.length})));const add=element('button','calendar-journal-open',T('写当天日记'));add.type='button';add.onclick=()=>openDiaryEditor(null,session.date);header.append(add);host.append(header);
        const list=element('div','calendar-journal-list');
        for(const entry of entries){const card=element('article','calendar-journal-card'),head=element('div','calendar-journal-heading');head.append(element('strong','',entry.title||T('未命名日记')));
            const open=element('button','calendar-journal-open',T('打开日记'));open.type='button';open.onclick=()=>openDiaryEntry(entry.id);head.append(open);card.append(head);
            const body=element('div','calendar-journal-body');window.ChronicleDiaryMarkdown.render(body,Native.visibleBody(entry.content),{format:entry.details?.format||'plain',attachments:window.ChronicleDiaryAttachments?.list(entry)||entry.attachments||[],compact:true,maxChars:900});card.append(body);list.append(card);
        }if(!entries.length)list.append(element('p','calendar-journal-empty',T('这一天还没有日记。')));host.append(list);
    }
    const oldOpen=window.openEditor,oldClose=window.closeEditor,oldSaveDiary=window.saveDiaryDoc,oldSetDiary=window.setDiaryDoc;
    window.openEditor=function(...args){oldOpen.apply(this,args);if(!currentEditDay)return;session={serial:++serial,tableId:currentTableId,date:currentEditDay,initialText:$('textInput').value,initialCell:copy(dayData[currentEditDay]||{}),initialSize:Number($('fontSizeSlider').value),linkEdited:false};const doc=loadDiaryDoc();metadata.begin({date:session.date,target:{tableId:session.tableId,date:session.date},metadata:Model.readCellMetadata(doc,session.tableId,session.date),isNew:!dayData[currentEditDay]&&!metadataExists(doc,session.tableId,session.date)});$('calendarJournalStatus').textContent='';refresh();};
    window.closeEditor=function(...args){session=null;serial++;metadata.end({saved:args[0]?.contextSaved===true});oldClose.apply(this,args);};
    window.setDiaryDoc=function(doc,...args){const result=oldSetDiary.call(this,doc,...args);if(!args[0]?.calendarTransaction){observed=linkedTexts(doc);refresh();}return result;};
    window.saveDiaryDoc=function(...args){
        const current=linkedTexts(loadDiaryDoc()),changes=[...current].filter(([key,value])=>!observed.has(key)||observed.get(key).text!==value.text).map(([,value])=>value);
        let result;const save=()=>{applyCalendarChanges(changes);result=oldSaveDiary.apply(this,args);};if(appStorage.batch)appStorage.batch(save);else save();observed=current;refresh();return result;
    };
    $('calendarDiaryLink').onchange=()=>{if(session){session.linkEdited=true;session.linkValue=$('calendarDiaryLink').checked;}};
    $('textInput').addEventListener('input',()=>{if(session&&!locked())$('calendarDiaryLink').disabled=saving||(!Links.getLink(loadDiaryDoc(),session.tableId,session.date)&&!$('textInput').value.trim());});
    function persistCellValues(values){
        if(appStorage.setItemsAtomic)return appStorage.setItemsAtomic(values);
        // Browser previews have no shared-file transaction. Restore completed
        // keys on a later quota/write failure, keeping their visible baseline.
        const before=Object.fromEntries(Object.keys(values).map(key=>[key,appStorage.getItem(key)])),write=()=>{for(const[key,value]of Object.entries(values))appStorage.setItem(key,value);};
        try{if(appStorage.batch)appStorage.batch(write);else write();}
        catch(error){const restore=()=>{for(const[key,value]of Object.entries(before))if(appStorage.getItem(key)!==value){if(value===null)appStorage.removeItem(key);else appStorage.setItem(key,value);}};try{if(appStorage.batch)appStorage.batch(restore);else restore();}catch(_){}throw error;}
    }
    function form({userOnly=false}={}){return{text:$('textInput').value,color:tempColor,tags:normalizeTagList(tempTags),size:Number($('fontSizeSlider').value),checked:$('calendarDiaryLink').checked,metadata:metadata.readPatch({userOnly})};}
    function cellForSave(target,edit){
        const latest=tables[target.tableId]?.data?.[target.date]||{},next={...latest};
        next.text=edit.text===target.initialText?String(latest.text||''):edit.text;
        if(edit.color!==(target.initialCell.color||''))next.color=edit.color;else if(!('color'in next))next.color=edit.color;
        if(JSON.stringify(edit.tags)!==JSON.stringify(normalizeTagList(target.initialCell.tags))){if(edit.tags.length)next.tags=edit.tags;else delete next.tags;}
        if(edit.size!==target.initialSize){if(edit.size===(window.ChronicleFonts?.get().calendar??Number(appStorage.getItem('globalFontSize')||15)))delete next.fontSize;else next.fontSize=edit.size;}
        return next;
    }
    window.saveEdit=async function(){
        if(!session||saving)return false;const target=session,initialLink=Links.getLink(loadDiaryDoc(),target.tableId,target.date);
        let enabled=target.linkEdited?Boolean(target.linkValue):Boolean(initialLink);
        if((initialLink||enabled)&&locked()){if(!await window.ChronicleJournalSettings.requestUnlock()||session!==target)return false;enabled=target.linkEdited?Boolean(target.linkValue):Boolean(initialLink);}
        let edit,signature;try{edit=form();signature=JSON.stringify(form({userOnly:true}));}catch(error){$('calendarJournalStatus').textContent=error.message;return false;}
        // Closing an untouched editor is not a calendar operation. Retry any
        // earlier atomic disk failure, but do not reconcile/serialize the archive.
        if(edit.text===target.initialText&&edit.color===(target.initialCell.color||'')&&JSON.stringify(edit.tags)===JSON.stringify(normalizeTagList(target.initialCell.tags))&&edit.size===target.initialSize&&enabled===Boolean(initialLink)&&!Object.keys(edit.metadata).length){
            try{appStorage.flush?.();if(session===target){metadata.markSaved(contextTarget(target.tableId,target.date));closeEditor({contextSaved:true});}return true;}catch(error){$('calendarJournalStatus').textContent=error.message||T('保存失败，请重试');return false;}
        }
        saving=true;$('calendarJournalStatus').textContent=T('保存中…');
        try{
                if(window.calendarSyncEngine?.flushLocal)await window.calendarSyncEngine.flushLocal({forSave:true});if(session!==target)return false;
                const latestDoc=loadDiaryDoc(),metaPatch=await metadata.prepareSave({meaningful:Boolean(edit.text.trim()||edit.color||edit.tags.length),allowCreate:!cellExists(latestDoc,target.tableId,target.date)&&!metadataExists(latestDoc,target.tableId,target.date)});if(session!==target)return false;
                let deviceDetails;
                if(enabled&&!Links.getLink(loadDiaryDoc(),target.tableId,target.date)){
                    let device=window.ChronicleDiaryContext.browserDevice();try{if(window.require)device=await window.require('electron').ipcRenderer.invoke('journal-device-info');}catch(_){}
                    if(session!==target)return false;deviceDetails={...Native.createDetails({device,timeZone:window.ChronicleDiaryContext.timeZone()}),format:'markdown'};
                }
                if((initialLink||enabled)&&locked())throw Error(T('日记已锁定，请解锁后保存'));
                if(signature!==JSON.stringify(form({userOnly:true})))throw Error(T('等待期间内容有修改，请再次保存'));
                const next=cellForSave(target,edit);
                if(!initialLink&&!enabled&&!next.text.trim()&&!next.color&&!next.tags?.length&&!Object.keys(metaPatch).length&&!tables[target.tableId]?.data?.[target.date]){if(session===target)closeEditor();return true;}
                const finalMetaPatch=Object.hasOwn(metaPatch,'createdAt')&&(cellExists(loadDiaryDoc(),target.tableId,target.date)||metadataExists(loadDiaryDoc(),target.tableId,target.date))?metadata.readPatch({userOnly:true}):metaPatch;
                // Local-only installations can still have a legacy snapshot
                // from before canonical documents existed, or a newly added
                // table. Recover all pending legacy records once per external
                // legacy revision, never by narrowing/replacing that snapshot.
                let base=loadDiaryDoc(),recovered=false,recoveryAttempted=false;
                if(!base.tables?.[target.tableId]||!window.calendarSyncEngine?.flushLocal&&(localLegacyBaseline===null||localLegacyBaseline!==legacyRevision())){
                    const candidate=copy(base);recovered=Model.applyLegacyChanges(candidate,tables,customTags,Number(appStorage.getItem('pendingSyncTimestamp'))||Model.nextTimestamp());if(recovered)base=candidate;recoveryAttempted=true;
                }
                const transaction=Links.prepareCellEdit(base,{tableId:target.tableId,dateKey:target.date,cell:next,enabled,metadata:finalMetaPatch,details:deviceDetails});
                const previousTable=tables[target.tableId];if(!previousTable||previousTable.archived)throw Error(T('原日历已归档或删除，当前输入已保留'));
                const cellChanged=JSON.stringify(previousTable.data?.[target.date]||{})!==JSON.stringify(next);
                if(transaction.changed||cellChanged||recovered){
                    const nextTable={...previousTable,data:{...previousTable.data,[target.date]:next}};
                    if(transaction.metadataChanged)nextTable.calendarMetadata=transaction.doc.calendarMetadata[target.tableId];
                    const nextTables={...tables,[target.tableId]:nextTable},tablesRaw=JSON.stringify(nextTables),docRaw=transaction.changed||recovered?JSON.stringify(transaction.doc):null;
                    persistCellValues({calendarTables:tablesRaw,...(docRaw!==null?{syncDoc:docRaw}:{})});
                    tables=nextTables;if(currentTableId===target.tableId)dayData=nextTable.data;
                    setDiaryDoc(transaction.doc,{render:false,prefetch:false,calendarTransaction:true});
                    const address=JSON.stringify([target.tableId,transaction.dateKey]);if(enabled)observed.set(address,{tableId:target.tableId,dateKey:transaction.dateKey,text:next.text});else observed.delete(address);
                    window.calendarSyncEngine?.notifyLocalChange();
                }else appStorage.flush?.();
                if(recoveryAttempted||!window.calendarSyncEngine?.flushLocal)localLegacyBaseline=legacyRevision()??'materialized';
            if(session===target){metadata.markSaved(contextTarget(target.tableId,target.date));closeEditor({contextSaved:true});}renderCalendar();return true;
        }catch(error){$('calendarJournalStatus').textContent=error.message||T('保存失败，请重试');return false;}
        finally{saving=false;if(session===target)refresh();}
    };
    document.addEventListener('chronicle-journal-lock-changed',refresh);
    window.ChronicleCalendarDay={refresh,applyCalendarChanges};
})();
