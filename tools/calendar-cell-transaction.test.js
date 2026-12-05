'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../shared/sync-model'), J = require('../shared/calendar-journal'), N = require('../shared/diary-native');
const date = '2026-10-3', tableId = 'main';
function seed() {
    return M.docFromLegacy({main:{name:'Synthetic',data:{[date]:{text:'original',color:'blue',tags:['old']}},todoData:{},todos:[]},other:{name:'Other',data:{},todoData:{},todos:[]}},['old'],100);
}
function edit(doc, extra = {}) { return J.prepareCellEdit(doc,{tableId,dateKey:date,cell:{text:'changed',color:'blue',tags:['old']},enabled:false,...extra}); }
function frozen(value) { if(value&&typeof value==='object'){Object.freeze(value);Object.values(value).forEach(frozen);}return value; }
test('单格事务只复制编辑分支，完整来源、附件、其他日记和待办原样保留',()=>{
    const doc=seed();M.saveDiaryEntry(doc,{id:'untouched',date:'2026-9-1',title:'Synthetic import',content:'source capsule body',images:['image-original'],details:{location:{name:'Synthetic location'}}});
    M.addCellMetadataSource(doc,'other','2026-9-1',{id:'source',entry:doc.diary.entries.untouched,unknown:{payload:'immutable'}});
    const before=M.stableStringify(doc);frozen(doc);const result=edit(doc);
    assert.equal(result.changed,true);assert.equal(result.doc.tables.main.days[date].text,'changed');assert.equal(result.doc.diary,doc.diary);assert.equal(result.doc.calendarMetadata,doc.calendarMetadata);assert.equal(result.doc.tables.other,doc.tables.other);assert.equal(result.doc.tables.main.todos,doc.tables.main.todos);assert.equal(M.stableStringify(doc),before);
});
test('无变化与同值metadata保存返回原文档，不改时钟、不复制历史源',()=>{
    const doc=seed();M.saveCellMetadata(doc,tableId,date,{location:{name:'Synthetic'}});M.addCellMetadataSource(doc,tableId,date,{id:'history',unknown:{body:'source bytes'}});const before=M.stableStringify(doc);frozen(doc);
    const result=edit(doc,{cell:{text:'original',color:'blue',tags:['old']},metadata:{location:{name:'Synthetic'}}});assert.equal(result.doc,doc);assert.equal(result.changed,false);assert.equal(M.stableStringify(doc),before);
});
test('单格事务不会读取无关日记正文或历史快照的载体',()=>{
    const doc=seed(),unrelated={date:'2020-1-1',details:{},title:'Synthetic'},record={version:1,details:{},clocks:{},updatedAt:1};
    Object.defineProperty(unrelated,'content',{enumerable:true,get(){throw new Error('unrelated diary carrier accessed');}});
    Object.defineProperty(record,'sources',{enumerable:true,get(){throw new Error('unrelated source archive accessed');}});
    doc.diary.entries.unrelated=unrelated;doc.calendarMetadata={other:{'2020-1-1':record}};
    const result=edit(doc);assert.equal(result.doc.diary.entries.unrelated,unrelated);assert.equal(result.doc.calendarMetadata.other['2020-1-1'],record);
});
test('关联事务保留原文载体和附件；颜色不提升正文clock，断链独立编辑保持合并语义',()=>{
    let doc=seed();const id=J.setLinked(doc,{tableId,dateKey:date,enabled:true}).id;
    M.saveDiaryEntry(doc,{...doc.diary.entries[id],id,images:['image-original'],details:{location:{name:'Synthetic location'}}});
    const before=JSON.stringify(doc);frozen(doc);let result=edit(doc,{enabled:true});assert.equal(JSON.stringify(doc),before);assert.equal(N.visibleBody(result.doc.diary.entries[id].content),'changed');assert.deepEqual(result.doc.diary.entries[id].images,['image-original']);assert.equal(result.doc.diary.entries[id].details.location.name,'Synthetic location');
    const bodyClock=result.doc.diary.entries[id].detailsClocks['details.calendarText'];doc=result.doc;result=edit(doc,{enabled:true,cell:{text:'changed',color:'red',tags:['old']}});assert.equal(result.doc.diary.entries[id].detailsClocks['details.calendarText'],bodyClock);
    const offline=JSON.parse(JSON.stringify(result.doc));result=edit(result.doc,{enabled:false,cell:{text:'independent calendar',color:'red',tags:['old']}});M.saveDiaryEntry(offline,{...offline.diary.entries[id],id,content:N.replaceBody(offline.diary.entries[id].content,'independent diary')});
    const merged=M.mergeDocs([result.doc,offline]);assert.equal(merged.tables.main.days[date].text,'independent calendar');assert.equal(N.visibleBody(merged.diary.entries[id].content),'independent diary');assert.equal(J.getLink(merged,tableId,date),null);
});
test('准备期间错误不污染原文档；并发远端传入作为最新基线保留所有新分支',()=>{
    const doc=seed(),before=JSON.stringify(doc);assert.throws(()=>edit(doc,{enabled:true,cell:{text:'x'.repeat(4*1024*1024),color:'',tags:[]}}));assert.equal(JSON.stringify(doc),before);
    const remote=JSON.parse(before);M.saveDiaryEntry(remote,{id:'remote',date,title:'Remote synthetic',content:'arrived during preparation'});M.saveCellMetadata(remote,tableId,date,{weather:{condition:'Synthetic weather'}});remote.tables.main.days[date].color='red';
    const result=edit(remote,{cell:{text:'local edit',color:'red',tags:['old']}});assert.equal(result.doc.diary.entries.remote,remote.diary.entries.remote);assert.equal(result.doc.tables.main.days[date].color,'red');assert.equal(result.doc.calendarMetadata,remote.calendarMetadata);
});
test('21 MB合成归档单格更新不访问无关原文与来源，归档字节全量往返不丢',()=>{
    const doc=seed(),payload='Synthetic source only. '.repeat(500);doc.calendarMetadata={other:{}};
    for(let i=0;i<1000;i++){const day=new Date(Date.UTC(2020,0,i+1)),key=day.getUTCFullYear()+'-'+(day.getUTCMonth()+1)+'-'+day.getUTCDate(),id='synthetic-'+i;doc.diary.entries[id]={date:key,title:'Synthetic '+i,content:payload,category:'',tags:[],images:['synthetic-image-'+i],createdAt:1,updatedAt:1};doc.calendarMetadata.other[key]={version:1,details:{},clocks:{},sources:[{id:'source-'+i,origin:'diary',entryId:id,importedAt:1,snapshot:doc.diary.entries[id]}],updatedAt:1};}
    const before=JSON.stringify(doc);assert.ok(Buffer.byteLength(before)>20*1024*1024);frozen(doc);const result=edit(doc);
    assert.equal(result.doc.diary,doc.diary);assert.equal(result.doc.calendarMetadata,doc.calendarMetadata);assert.equal(JSON.stringify(doc),before);
    const restored=JSON.parse(JSON.stringify(result.doc));assert.deepEqual(restored.diary,doc.diary);assert.deepEqual(restored.calendarMetadata,doc.calendarMetadata);
});
