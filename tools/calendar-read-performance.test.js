'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native'),Engine=require('../shared/sync-engine');
test('date badges match visible entries without exposing bodies or keeping stale visibility',()=>{
 const doc=Model.createEmptyDoc();
 const cases=[['diary',{}],['event',{recordKind:'event'}],['hidden',{hidden:true}],['trash',{trashedAt:500}],['draft',{draft:true}],['template',{template:true}],['revision',{revisionOf:'diary'}],['type',{recordKind:'event-type'}]];
 for(const[id,details]of cases)Model.saveDiaryEntry(doc,{id,date:'2026-10-06',title:id,content:'合成内容 '+id,details});
 const before=Model.stableStringify(doc);
 assert.deepEqual(Model.diaryDateCounts(doc),{'2026-10-6':2});assert.deepEqual(Model.diaryDateCounts(doc,'diary'),{'2026-10-6':1});assert.deepEqual(Model.diaryDateCounts(doc,'event'),{'2026-10-6':1});
 assert.equal(Model.stableStringify(doc),before);
 Model.saveDiaryEntry(doc,{...Model.listDiaryEntries(doc).find(x=>x.id==='diary'),id:'diary',date:'2026-10-7'});
 assert.deepEqual(Model.diaryDateCounts(doc),{'2026-10-7':1,'2026-10-6':1});
 Model.trashDiaryEntry(doc,'diary');assert.deepEqual(Model.diaryDateCounts(doc,'diary'),{});
 Model.saveDiaryEntry(doc,{id:'capsule',date:'2026-10-8',content:'旧格式原文',details:{recordKind:'event'}});
 delete doc.diary.entries.capsule.details;delete doc.diary.entries.capsule.detailsClocks;
 assert.equal(Model.diaryDateCounts(doc,'event')['2026-10-8'],1);
 const counts=Model.diaryDateCounts(doc);counts['2026-10-6']=500;assert.equal(Model.diaryDateCounts(doc)['2026-10-6'],1);
});
test('legacy change notification never traverses historical metadata and preserves it for worker reconciliation',()=>{
 const ledger={};Object.defineProperty(ledger,'history',{enumerable:true,get(){throw Error('Historical archive traversed on UI notification');}});
 const legacy={tables:{a:{name:'Synthetic',data:{'2026-10-6':{text:'before',color:'blue'}},todos:[],todoData:{},calendarMetadata:ledger}},customTags:['tag']};
 const first=Engine.snapshotLegacy(legacy);assert.equal(first.tables.a.calendarMetadata,ledger);
 legacy.tables.a.data['2026-10-6'].text='after';assert.equal(first.tables.a.data['2026-10-6'].text,'before');
 let pending;const engine=Engine.create({webdav:{},deviceId:'fixture',getLocalRevision:()=>1,readLegacy:()=>Engine.snapshotLegacy(legacy),onLocalChangeTimestamp:(_,value)=>pending=value,loadLocalDoc:()=>Model.createEmptyDoc()});
 engine.notifyLocalChange();legacy.tables.a.data['2026-10-6'].text='edited';engine.notifyLocalChange();
 assert.ok(pending.legacyChanges.some(change=>change.path.join('/')==='tables/a/days/2026-10-6'&&change.value.text==='edited'));engine.stop();
});
