'use strict';
// Only synthetic documents. Calendar badge caches must not change persisted data.
const {test}=require('node:test'),assert=require('node:assert/strict');
const M=require('../shared/sync-model'),N=require('../shared/diary-native'),J=require('../shared/calendar-journal');
function expected(doc,kind='all'){const counts={};for(const e of M.listDiaryEntries(doc)){if(kind==='diary'&&e.details?.recordKind==='event'||kind==='event'&&e.details?.recordKind!=='event')continue;const key=J.dateKey(e.date);if(key)counts[key]=(counts[key]||0)+1;}return counts;}
function verify(doc){const before=JSON.stringify(doc);for(const kind of ['all','diary','event'])assert.deepEqual(M.diaryDateCounts(doc,kind),expected(doc,kind));for(const date of ['2026-10-3','2026-10-4','2026-10-5'])assert.deepEqual(M.listDiaryEntriesForDate(doc,date),M.listDiaryEntries(doc,{includeEvents:false}).filter(e=>J.dateKey(e.date)===date));assert.equal(JSON.stringify(doc),before);}
function fixture(){const doc=M.docFromLegacy({a:{name:'Synthetic',data:{'2026-10-3':{text:'Synthetic linked cell',color:'blue'}},todos:[],todoData:{}}},[],100);M.saveDiaryEntry(doc,{id:'plain',date:'2026-10-03',title:'Synthetic',content:'Original body',details:{format:'plain'}});M.saveDiaryEntry(doc,{id:'event',date:'2026-10-4',content:'Synthetic event',details:{recordKind:'event',event:{kind:'text',text:'Synthetic'}}});return doc;}
test('warm badge/date reads invalidate in-place date, body, details and lifecycle changes',()=>{
 const doc=fixture();verify(doc);const e=doc.diary.entries.plain;
 e.date='2026-10-4';e.updatedAt=M.nextTimestamp();verify(doc);
 for(const[field,value]of [['hidden',true],['hidden',false],['trashedAt',500],['trashedAt',0],['template',true],['template',false],['draft',true],['draft',false],['revisionOf','parent'],['revisionOf',null],['recordKind','event-type'],['recordKind','diary']]){e.details[field]=value;e.detailsClocks['details.'+field]=M.nextTimestamp();verify(doc);}
 e.content='New body';verify(doc);e.deleted=true;verify(doc);e.deleted=false;verify(doc);delete doc.diary.entries.plain;verify(doc);
});
test('linked trash, ordinary restore, explicit relink, tombstone and remote replacement keep badges current',()=>{
 let doc=fixture();const link=J.setLinked(doc,{tableId:'a',dateKey:'2026-10-3',enabled:true});verify(doc);
 J.setLinked(doc,{tableId:'a',dateKey:'2026-10-3',enabled:false});assert(doc.diary.entries[link.id].details.trashedAt);verify(doc);
 M.restoreDiaryEntry(doc,link.id);verify(doc);J.setLinked(doc,{tableId:'a',dateKey:'2026-10-3',enabled:true});verify(doc);
 const remote=JSON.parse(JSON.stringify(doc));M.saveDiaryEntry(remote,{...M.listDiaryEntries(remote).find(e=>e.id==='plain'),id:'plain',date:'2026-10-5'});doc=M.mergeDocs([doc,remote]);verify(doc);
 M.trashDiaryEntry(doc,link.id);M.permanentlyDeleteDiaryEntry(doc,link.id);verify(doc);delete doc.diary.entries[link.id];verify(doc);
});
test('capsule-only old records, date conflicts, unknown fields and tag projections retain canonical list semantics',()=>{
 const doc=fixture(),e=doc.diary.entries.plain;e.details.hidden=true;e.detailsClocks['details.hidden']=M.nextTimestamp();e.content=N.normalizeEntry(e).content;delete e.details;delete e.detailsClocks;verify(doc);
 doc.diary.entries.plain=N.normalizeEntry({...e,details:{hidden:false,occurredAt:Date.parse('2026-10-03T08:00:00+08:00'),timeZone:'Asia/Shanghai'},detailsClocks:{'details.hidden':M.nextTimestamp(),'details.occurredAt':M.nextTimestamp(),'details.timeZone':M.nextTimestamp()}});verify(doc);
 doc.diary.entries.plain.date='2026-10-4';doc.diary.entries.plain.updatedAt=M.nextTimestamp();verify(doc);doc.diary.entries.plain.unknown={future:'retained'};verify(doc);doc.diary.entries.plain.unknown.future='in-place';verify(doc);
 M.mergeDiaryTags(doc,['old'],'new');verify(doc);
});
test('warm projections avoid full body normalization after its separate read cache churns',()=>{
 const doc=M.createEmptyDoc();for(let i=0;i<1422;i++)doc.diary.entries['perf-'+i]={date:'2026-10-3',title:'Synthetic '+i,content:'Synthetic only '.repeat(500),updatedAt:1,createdAt:1};
 M.diaryDateCounts(doc);const other=M.createEmptyDoc();for(let i=0;i<2200;i++)other.diary.entries['tiny-'+i]={date:'2026-10-4',title:'Synthetic '+i,content:'x',updatedAt:1,createdAt:1};M.listDiaryEntries(other);
 const before=M.readCacheStats().misses;assert.deepEqual(M.diaryDateCounts(doc),{'2026-10-3':1422});assert.equal(M.readCacheStats().misses,before);
 const stats=M.badgeCacheStats();assert(stats.entries<=stats.maxEntries);assert(stats.estimatedBytes<=stats.maxBytes);
});
test('badge cache byte/count budget includes retained large bodies and Lamport clocks replay on hits',()=>{
 const doc=M.createEmptyDoc();for(let i=0;i<20;i++)doc.diary.entries['large-'+i]={date:'2026-10-3',title:'Synthetic large',content:String(i)+'x'.repeat(2*1024*1024),updatedAt:1,createdAt:1};M.diaryDateCounts(doc);let stats=M.badgeCacheStats();assert(stats.estimatedBytes<=stats.maxBytes&&stats.entries<=stats.maxEntries);assert(stats.entries<20,'Large bodies count against the projection budget');
 const small=fixture(),future=Date.now()+1000000;small.diary.entries.plain.detailsClocks['details.hidden']=future;M.diaryDateCounts(small);M.resetClock();M.diaryDateCounts(small);assert(M.nextTimestamp()>future);
 const categories=M.createEmptyDoc();categories.diary.categories.c={name:'Synthetic',updatedAt:future+1000};M.resetClock();M.diaryDateCounts(categories);assert(M.nextTimestamp()>future+1000);
});
