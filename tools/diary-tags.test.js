'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native'),Importers=require('../shared/diary-importers');
function entry(tags,details={}){return Native.normalizeEntry({date:'2026-10-2',title:'Synthetic',content:'Synthetic body',tags,images:[],createdAt:100,updatedAt:200,details:{...Native.createDetails({now:100}),...details}});}
test('entry-only标签只读补齐，目录排序保留，原地修改不会命中旧缓存',()=>{
 const doc=Model.createEmptyDoc();doc.diary.tags={B:{order:2,updatedAt:1},A:{order:1,updatedAt:1}};doc.diary.entries.a=entry(['笔记','动画观后感']);
 const before=JSON.stringify(doc);assert.deepEqual(Model.listDiaryTags(doc),['A','B','动画观后感','笔记']);assert.equal(JSON.stringify(doc),before);
 doc.diary.entries.a.tags.push('读书');assert.ok(Model.listDiaryTags(doc).includes('读书'));doc.diary.entries.a.tags=['读书'];assert.deepEqual(Model.listDiaryTags(doc),['A','B','读书']);
});
test('删除派生标签建立墓碑且移除引用，陈旧副本不能复活',()=>{
 const doc=Model.createEmptyDoc();doc.diary.entries.a=entry(['笔记','保留']);const stale=JSON.parse(JSON.stringify(doc));
 assert.equal(Model.deleteDiaryTag(doc,'笔记'),true);assert.equal(doc.diary.tags['笔记'].deleted,true);assert.deepEqual(doc.diary.entries.a.tags,['保留']);
 const merged=Model.mergeDocs([doc,stale]);assert.ok(!Model.listDiaryTags(merged).includes('笔记'));assert.deepEqual(merged.diary.entries.a.tags,['保留']);
 const once=JSON.stringify(doc);assert.equal(Model.deleteDiaryTag(doc,'笔记'),false);assert.equal(Model.deleteDiaryTag(doc,'不存在'),false);assert.equal(JSON.stringify(doc),once);
});
test('墓碑与隐藏/回收站/历史/模板/草稿独占标签不被派生显示',()=>{
 const doc=Model.createEmptyDoc();doc.diary.entries.visible=entry(['普通','已删']);doc.diary.tags['已删']={deleted:true,updatedAt:500};
 for(const [key,value]of Object.entries({hidden:true,trashedAt:100,revisionOf:'parent',template:true,draft:true,recordKind:'event-type'}))doc.diary.entries[key]=entry([key],{[key]:value});
 const before=JSON.stringify(doc);assert.deepEqual(Model.listDiaryTags(doc),['普通']);assert.equal(JSON.stringify(doc),before);
});
test('Timestamp/Day One没有plan.tags时也登记新导入标签，不改源条目且重复导入不重写',async()=>{
 for(const format of ['timestamp-v20','dayone']){
  const prepared={id:'imported',...entry(['动画观后感','读书','笔记']),media:[]},plan={format,entries:[prepared],tags:[],categories:[],fileCount:0,extraFiles:[]};
  const source=JSON.stringify(prepared),base=Model.createEmptyDoc();base.diary.tags['旧标签']={order:8,updatedAt:1};
  const result=await Importers.apply(plan,{doc:base,mediaStore:{}}),stored=result.doc.diary.entries.imported;
  assert.deepEqual(Model.listDiaryTags(result.doc),['旧标签','动画观后感','读书','笔记']);
  assert.equal(stored.createdAt,prepared.createdAt);assert.equal(stored.updatedAt,prepared.updatedAt);assert.equal(stored.content,prepared.content);assert.deepEqual(stored.details,prepared.details);
  assert.equal(JSON.stringify(prepared),source);assert.deepEqual(Object.keys(base.diary.tags),['旧标签']);
  const again=await Importers.apply(plan,{doc:result.doc,mediaStore:{}});assert.equal(again.skipped,1);assert.deepEqual(again.doc,result.doc);
 }
});
