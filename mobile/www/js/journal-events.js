/* Mobile journal integration for native event records; forms are shared with desktop. */
(function(){
    'use strict';
    const $=id=>document.getElementById(id),api=()=>window.ChronicleDiaryEvents;
    let linkedIndex=new Map(),eventIndex=new Map();
    const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
    const button=(text,action)=>{const el=node('button','journal-tool',text);el.type='button';el.onclick=action;return el;};
    const details=entry=>entry?.details||window.ChronicleDiaryNative.detailsForEntry(entry);
    const isEvent=entry=>Boolean(entry&&!entry.deleted&&details(entry).recordKind==='event');
    const isEventType=entry=>Boolean(entry&&!entry.deleted&&details(entry).recordKind==='event-type');
    function summary(entry,doc){if(!api())return T('事件记录',null,'summary');const event=api().readEvent(entry),type=api().getEventType(doc,event.typeId);const name=type?api().readEventType(type).name:T('事件');const value=api().summarizeEvent(entry,doc);return value===name?name:name+' · '+value;}
    function install(onFilter){
        if($('mobileRecordToolbar'))return;
        const toolbar=node('div','mobile-record-toolbar');toolbar.id='mobileRecordToolbar';
        const filters=node('div','mobile-record-filters');filters.setAttribute('aria-label',T('记录类型'));
        for(const [kind,label] of [['all',T('全部记录')],['diary',T('日记')],['event',T('事件',null,'filter')]]){const control=button(label,()=>onFilter(kind));control.dataset.recordKind=kind;control.setAttribute('aria-pressed',String(kind==='diary'));filters.append(control);}
        const add=button(T('记录事件'),()=>openPicker());add.id='diaryNewEventBtn';
        const count=node('span','mobile-record-counts');count.id='mobileRecordCounts';
        toolbar.append(filters,add,count);
        if($('diaryRecordFilterHost'))$('diaryRecordFilterHost').append(toolbar);
        else{const anchor=$('diaryTagChips')||$('diaryCategoryChips')||$('diarySearch')?.closest('.diary-top');anchor?.after(toolbar);}
    }
    function linked(entry){const values=(linkedIndex.get(entry?.id)||[]).slice();for(const id of details(entry).eventIds||[]){const item=eventIndex.get(id);if(item&&!values.some(other=>other.id===id)&&(!item.details?.event?.linkedDiaryId||item.details.event.linkedDiaryId===entry.id))values.push(item);}return values;}
    function update(records,kind){
        linkedIndex=new Map();eventIndex=new Map();for(const entry of records){if(!isEvent(entry))continue;eventIndex.set(entry.id,entry);const id=details(entry).event?.linkedDiaryId;if(id){if(!linkedIndex.has(id))linkedIndex.set(id,[]);linkedIndex.get(id).push(entry);}}
        document.querySelectorAll('#mobileRecordToolbar [data-record-kind]').forEach(control=>{const selected=control.dataset.recordKind===kind;control.classList.toggle('active',selected);control.setAttribute('aria-pressed',String(selected));});
        if($('mobileRecordCounts'))$('mobileRecordCounts').textContent=T('{n} 篇日记',{n:records.filter(entry=>!isEvent(entry)).length})+' · '+T('{n} 条事件',{n:records.filter(isEvent).length});
    }
    function openPicker(date){
        if(!api())return;
        $('mobileEventPicker')?.remove();const dialog=node('dialog','mobile-event-picker');dialog.id='mobileEventPicker';
        dialog.append(node('h3','',T('记录什么？')),node('p','journal-context-status',T('选择事件类型后填写数值、选项或地点。')));
        const types=api().listEventTypes(window.MobileDiary.getDoc());
        if(!types.length)dialog.append(node('p','',T('还没有事件类型，可先在回顾中创建。')));
        for(const type of types){const info=api().readEventType(type);dialog.append(button(info.name||type.title||T('事件'),()=>{dialog.close();dialog.remove();start(type.id,date);}));}
        dialog.append(button(T('管理事件类型'),()=>{dialog.close();dialog.remove();window.MobileChronicle.switchPane('review');window.MobileJournalReview.show('event-types');}),button(T('取消'),()=>{dialog.close();dialog.remove();}));
        dialog.oncancel=()=>dialog.remove();dialog.onclick=event=>{if(event.target===dialog){dialog.close();dialog.remove();}};document.body.append(dialog);dialog.showModal();
    }
    function start(typeId,date){
        const doc=window.MobileDiary.getDoc(),type=api()?.getEventType(doc,typeId);if(!type)return;
        const info=api().readEventType(type);
        window.MobileChronicle.switchPane('diary');window.MobileDiary.openEditor(null,date||window.MobileDiary.todayKey(),true,{recordKind:'event',event:{version:1,typeId:String(typeId),kind:info.kind}});
    }
    function mount(editing,entry){
        $('mobileEventFields')?.remove();$('mobileLinkedEvents')?.remove();document.getElementById('diaryEditor').classList.toggle('editing-event',editing.details?.recordKind==='event');
        if(editing.details?.recordKind!=='event'){const records=entry?linked(entry):[];if(records.length){const related=node('section','mobile-linked-events');related.id='mobileLinkedEvents';related.append(node('strong','',T('关联事件')));for(const item of records)related.append(node('p','',summary(item,window.MobileDiary.getDoc())));($('journalMoreInfo')||$('journalMoreInfoSlot')).append(related);}return null;}
        if(!window.ChronicleDiaryEventUI)return null;
        const host=node('section','mobile-event-fields');host.id='mobileEventFields';$('diaryContent').before(host);
        const controller=window.ChronicleDiaryEventUI.mountEditor(host,{doc:window.MobileDiary.getDoc(),entry:{...(entry||{}),details:editing.details},state:editing.eventDraft||{recordKind:'event',event:editing.details.event},onChange:()=>window.MobileJournalFeatures?.scheduleDraft()});
        if(editing.readOnly)host.querySelectorAll('input,select,textarea,button').forEach(field=>field.disabled=true);
        return controller;
    }
    window.MobileJournalEvents={install,update,isEvent,isEventType,summary,linked,openPicker,start,mount};
})();
