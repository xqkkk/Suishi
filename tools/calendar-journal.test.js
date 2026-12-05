'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../shared/sync-model'), N = require('../shared/diary-native'), J = require('../shared/calendar-journal'), S = require('../shared/diary-import-source');
const clone = value => JSON.parse(JSON.stringify(value));
const date = '2026-10-3', tableId = 'table / 中文';
function base(text = '日期格原文\n第二行') { return M.docFromLegacy({ [tableId]: { name: '合成日历', data: { [date]: { text, color: 'blue', tags: ['格标签'] } }, todoData: {}, todos: [] } }, [], 100); }
function linked(text) { const doc = base(text), result = J.setLinked(doc, { tableId, dateKey: date, enabled: true }); return { doc, id: result.id }; }
const body = (doc, id) => N.visibleBody(doc.diary.entries[id].content);
const day = doc => doc.tables[tableId].days[date];
function writeDiary(doc, id, text, extra = {}) { const entry = doc.diary.entries[id]; return M.saveDiaryEntryWithHistory(doc, { ...entry, id, content: N.replaceBody(entry.content, text), ...extra }); }
function writeCell(doc, text, extra = {}, time = M.nextTimestamp()) { const legacy = M.docToLegacy(doc); legacy.tables[tableId].data[date] = { ...legacy.tables[tableId].data[date], text, ...extra }; M.applyLegacyChanges(doc, legacy.tables, legacy.customTags, time); }

test('仅显式勾选建立稳定关联，相同表格日期幂等；普通同日日记各自保留', () => {
 const doc = base(); M.saveDiaryEntry(doc, { id: 'ordinary', date, title: '独立日记', content: '独立正文' });
 assert.equal(J.getLink(doc, tableId, date), null); const original = clone(doc.diary.entries.ordinary);
 const a = J.setLinked(doc, { tableId, dateKey: '2026-10-03', enabled: true });
 assert.equal(a.id, J.stableId(tableId, date)); assert.equal(a.changed, true);
 const snapshot = M.stableStringify(doc), b = J.setLinked(doc, { tableId, dateKey: date, enabled: true });
 assert.equal(b.changed, false); assert.equal(M.stableStringify(doc), snapshot); assert.deepEqual(doc.diary.entries.ordinary, original);
 assert.equal(J.listForDate(doc, '2026-10-03').length, 2); assert.equal(J.getLink(doc, tableId, date).id, a.id);
});

test('新空白勾选不制造记录；关联后可保留空正文，标题也清空时normalize不丢', () => {
 const blank = base('  \n'); assert.throws(() => J.setLinked(blank, { tableId, dateKey: date, enabled: true }), /先填写/); assert.equal(Object.keys(blank.diary.entries).length, 0);
 const {doc,id}=linked('写过的内容'); writeDiary(doc,id,'',{title:''}); assert.equal(day(doc).text,'');
 const normalized=M.normalizeDoc(doc); assert.ok(normalized.diary.entries[id]); assert.equal(body(normalized,id),''); assert.ok(J.getLink(normalized,tableId,date));
});

test('日期格改正文保留日记分类标签图片原始capsule和其他原生字段，不抬整条日记时钟', () => {
 const {doc,id}=linked(); const entry=doc.diary.entries[id];
 writeDiary(doc,id,body(doc,id),{category:'个人分类',tags:['日记标签'],images:['img_0123456789abcdef'],details:{device:{name:'首记设备'},weather:{condition:'晴'},appearance:{color:'#abcdef'}}});
 const payload={version:1,sourceApp:'一本日记',batchId:'synthetic',recordId:'s',record:{title:'封存标题',content:'封存正文',unknown:{keep:42}},presentation:[],assets:[]};
 doc.diary.entries[id].content=S.pack(doc.diary.entries[id].content,payload);doc.diary.entries[id]=N.normalizeEntry(doc.diary.entries[id]);
 const before=clone(doc.diary.entries[id]),capsule=S.unpack(before.content).capsule;
 writeCell(doc,'从日历编辑\r\n保留空白  ');
 const saved=doc.diary.entries[id];assert.equal(body(doc,id),'从日历编辑\r\n保留空白  ');assert.equal(saved.category,before.category);assert.deepEqual(saved.tags,before.tags);assert.deepEqual(saved.images,before.images);assert.equal(saved.details.device.name,'首记设备');assert.equal(saved.details.weather.condition,'晴');assert.equal(saved.updatedAt,before.updatedAt);assert.equal(S.unpack(saved.content).capsule,capsule);
});

test('日记改正文只投影对应格text，保颜色标签待办与原日格时钟并返回精准delta', () => {
 const {doc,id}=linked();doc.tables[tableId].todos.keep={text:'保留待办',done:false,order:0,updatedAt:100};const stamp=day(doc).updatedAt;
 const result=writeDiary(doc,id,'从日记编辑');assert.deepEqual(result.calendarChanges,[{tableId,dateKey:date,text:'从日记编辑'}]);
 assert.equal(day(doc).color,'blue');assert.deepEqual(day(doc).tags,['格标签']);assert.equal(day(doc).updatedAt,stamp);assert.equal(doc.tables[tableId].todos.keep.text,'保留待办');assert.equal(J.listForDate(doc,date).length,1,'修订不能作为第二篇关联日记');
});

test('仅改颜色或日记标签不更新关联正文clock，不把更晚远端正文盖回', () => {
 const {doc,id}=linked(),left=clone(doc),right=clone(doc),textClock=doc.diary.entries[id].detailsClocks['details.calendarText'];
 writeDiary(left,id,'远端新正文');writeCell(right,body(right,id),{color:'red',tags:['新格标签']});
 assert.equal(right.diary.entries[id].detailsClocks['details.calendarText'],textClock);
 const merged=M.mergeDocs([left,right]);assert.equal(day(merged).text,'远端新正文');assert.equal(day(merged).color,'red');assert.equal(body(merged,id),'远端新正文');
 const a=clone(doc),b=clone(doc);writeCell(a,'日历新正文');writeDiary(b,id,body(b,id),{category:'新分类',tags:['更新标签'],images:['img_abcdef0123456789']});
 const result=M.mergeDocs([a,b]);assert.equal(body(result,id),'日历新正文');assert.equal(result.diary.entries[id].category,'新分类');assert.deepEqual(result.diary.entries[id].tags,['更新标签']);assert.deepEqual(result.diary.entries[id].images,['img_abcdef0123456789']);
});

test('解除同步移日记到回收站保留日历，离线正文不能复活；再明确勾选恢复原ID', () => {
 const {doc,id}=linked(),other=clone(doc); const retained=body(doc,id);
 const unlinked=J.setLinked(doc,{tableId,dateKey:date,enabled:false});assert.equal(unlinked.changed,true);assert.equal(body(doc,id),retained);assert.equal(day(doc).text,retained);assert(doc.diary.entries[id].details.trashedAt>0);assert.equal(J.listForDate(doc,date).some(entry=>entry.id===id),false);
 writeDiary(other,id,'离线改动');const merged=M.mergeDocs([doc,other]);assert.equal(J.getLink(merged,tableId,date),null);
 const before=day(merged).text;writeDiary(merged,id,'已断链后再编辑');assert.equal(day(merged).text,before);
 const relink=J.setLinked(merged,{tableId,dateKey:date,enabled:true,text:'重新关联'});assert.equal(relink.id,id);assert.equal(body(merged,id),'重新关联');assert.equal(day(merged).text,'重新关联');assert.equal(merged.diary.entries[id].details.trashedAt,0);
});

test('垃圾/隐藏/改日记日期断链不删格，恢复不自动重新关联；硬删除不复活', () => {
 for(const operation of ['trash','hidden','date']){
  const {doc,id}=linked(),text=day(doc).text;
  if(operation==='trash')M.trashDiaryEntry(doc,id);
  if(operation==='hidden')writeDiary(doc,id,body(doc,id),{details:{hidden:true}});
  if(operation==='date')writeDiary(doc,id,body(doc,id),{date:'2026-10-4',details:{occurredAt:N.timestampForDateTime('2026-10-4','12:00','Asia/Shanghai')}});
  assert.equal(J.getLink(doc,tableId,date),null,operation);assert.equal(day(doc).text,text);
  assert.equal(doc.diary.entries[id].details.calendarLink.active,false,operation);
  if(operation==='trash'){M.restoreDiaryEntry(doc,id);assert.equal(J.getLink(doc,tableId,date),null);}
 }
 const {doc,id}=linked(),old=clone(doc);M.permanentlyDeleteDiaryEntry(doc,id);const merged=M.mergeDocs([old,doc]);assert.equal(merged.diary.entries[id].deleted,true);assert.equal(J.getLink(merged,tableId,date),null);assert.equal(day(merged).text,day(old).text);
});

test('原生字段被旧端剥离仍从carrier恢复关联，并捕捉旧端改日记或日期格正文', () => {
 const {doc,id}=linked();const old=clone(doc),entry=old.diary.entries[id];delete entry.details;delete entry.detailsClocks;delete entry.attachments;
 entry.content=N.replaceBody(entry.content,'旧端日记编辑');entry.updatedAt=M.nextTimestamp();
 const merged=M.mergeDocs([doc,old]);assert.equal(body(merged,id),'旧端日记编辑');assert.equal(day(merged).text,'旧端日记编辑');assert.ok(J.getLink(merged,tableId,date));
 const calendarOld=clone(merged),oldEntry=calendarOld.diary.entries[id];delete oldEntry.details;delete oldEntry.detailsClocks;calendarOld.tables[tableId].days[date].text='旧端格编辑';calendarOld.tables[tableId].days[date].updatedAt=M.nextTimestamp();
 const again=M.mergeDocs([merged,calendarOld]);assert.equal(body(again,id),'旧端格编辑');assert.equal(day(again).text,'旧端格编辑');
});

test('同格两端首次勾选不会重复，合并顺序和重复合并均收敛', () => {
 const a=base('A离线正文'),b=base('B离线正文');const first=J.setLinked(a,{tableId,dateKey:date,enabled:true}),second=J.setLinked(b,{tableId,dateKey:date,enabled:true});assert.equal(first.id,second.id);
 const x=M.mergeDocs([a,b]),y=M.mergeDocs([b,a]);assert.equal(M.stableStringify(x),M.stableStringify(y));assert.equal(Object.keys(x.diary.entries).length,1);assert.equal(body(x,first.id),day(x).text);assert.equal(M.stableStringify(M.mergeDocs([x,a,b])),M.stableStringify(x));
});

test('同timestamp并发正文tie稳定，不创造新clock，normalize和merge幂等', () => {
 const {doc,id}=linked(),a=clone(doc),b=clone(doc),time=M.nextTimestamp();
 for(const [d,text] of [[a,'A'],[b,'Z']]){d.diary.entries[id].details.calendarText={version:1,text};d.diary.entries[id].detailsClocks['details.calendarText']=time;J.reconcileDoc(d,{observeEdits:false});}
 const merged=M.mergeDocs([a,b]),reverse=M.mergeDocs([b,a]);assert.equal(body(merged,id),'Z');assert.equal(M.stableStringify(merged),M.stableStringify(reverse));assert.equal(M.stableStringify(M.normalizeDoc(merged)),M.stableStringify(merged));assert.equal(merged.diary.entries[id].detailsClocks['details.calendarText'],time);
});

test('删除日历不会因链接重建表，未关联历史日记与原文保持不变', () => {
 const {doc,id}=linked();M.saveDiaryEntry(doc,{id:'independent',date,title:'无关联',content:'历史正文'});const retained=clone(doc.diary.entries.independent);doc.tables[tableId]={deleted:true,updatedAt:M.nextTimestamp()};const merged=M.normalizeDoc(doc);
 assert.equal(merged.tables[tableId].deleted,true);assert.equal(merged.diary.entries[id].deleted,undefined);assert.equal(merged.diary.entries[id].details.calendarLink.active,false);assert.deepEqual(merged.diary.entries.independent,retained);
});

test('worker逐项delta携带本地关联基线，文字变更/undo有效而颜色变更不覆盖远端', async () => {
 const E=require('../shared/sync-engine'),{doc,id}=linked(),remote=clone(doc),baseText=body(doc,id);
 writeDiary(remote,id,'远端正文');const timestamp=M.nextTimestamp(),legacy=M.docToLegacy(doc);legacy.tables[tableId].data[date].color='red';
 const delta={path:['tables',tableId,'days',date],value:{color:'red',text:baseText,tags:['格标签']},timestamp};
 const result=await E.reconcileDocs({localDocs:[doc],legacy,legacyChanges:[delta],legacyChangesComplete:true,remoteDocs:[remote],deviceId:'synthetic',purgeTombstones:false});
 assert.equal(body(result.doc,id),'远端正文');assert.equal(day(result.doc).color,'red');
 const changed=clone(delta);changed.value.text='本地最新正文';changed.timestamp=M.nextTimestamp();legacy.tables[tableId].data[date].text=changed.value.text;
 const edited=await E.reconcileDocs({localDocs:[doc],legacy,legacyChanges:[changed],legacyChangesComplete:true,remoteDocs:[remote],deviceId:'synthetic',purgeTombstones:false});assert.equal(body(edited.doc,id),'本地最新正文');assert.equal(day(edited.doc).text,'本地最新正文');
});

test('旧端只改日记日期会断链并保时分秒，不更新原格正文；再次勾选才返回原日期', () => {
 const {doc,id}=linked(),old=clone(doc),entry=old.diary.entries[id];delete entry.details;delete entry.detailsClocks;entry.date='2026-10-4';entry.updatedAt=M.nextTimestamp();
 const merged=M.mergeDocs([doc,old]);assert.equal(merged.diary.entries[id].date,'2026-10-4');assert.equal(J.getLink(merged,tableId,date),null);assert.equal(day(merged).text,day(doc).text);
 const result=J.setLinked(merged,{tableId,dateKey:date,enabled:true});assert.equal(result.id,id);assert.equal(merged.diary.entries[id].date,date);assert.ok(J.getLink(merged,tableId,date));
});

test('三路正文/颜色/分类并发合并满足结合律，反复归一化不改变Clock或数据', () => {
 const {doc,id}=linked(),a=clone(doc),b=clone(doc),c=clone(doc);writeDiary(a,id,'并发新正文');writeCell(b,body(b,id),{color:'red'});writeDiary(c,id,body(c,id),{category:'最新分类',tags:['类别独立标签']});
 const direct=M.mergeDocs([a,b,c]),left=M.mergeDocs([M.mergeDocs([a,b]),c]),right=M.mergeDocs([a,M.mergeDocs([b,c])]);
 assert.equal(M.stableStringify(left),M.stableStringify(direct));assert.equal(M.stableStringify(right),M.stableStringify(direct));assert.equal(body(direct,id),'并发新正文');assert.equal(day(direct).color,'red');assert.equal(direct.diary.entries[id].category,'最新分类');
 assert.equal(M.stableStringify(M.normalizeDoc(M.normalizeDoc(direct))),M.stableStringify(direct));
});

test('worker里的显式撤销回旧正文仍获新正文时钟，不被旧快照误认无变化', async () => {
 const E=require('../shared/sync-engine'),{doc,id}=linked('原文');writeDiary(doc,id,'中间版本');
 const legacy=M.docToLegacy(doc);legacy.tables[tableId].data[date].text='原文';const timestamp=M.nextTimestamp();
 const result=await E.reconcileDocs({localDocs:[doc],legacy,legacyChanges:[{path:['tables',tableId,'days',date],value:{color:'blue',tags:['格标签'],text:'原文'},timestamp}],legacyChangesComplete:true,remoteDocs:[],deviceId:'synthetic',purgeTombstones:false});
 assert.equal(body(result.doc,id),'原文');assert.equal(day(result.doc).text,'原文');assert.equal(result.doc.diary.entries[id].detailsClocks['details.calendarText'],timestamp);
});

test('getLink稳定ID直接命中，未关联日记无需逐篇normalize；旧carrier仍可查', () => {
 const {doc,id}=linked();for(let i=0;i<1300;i++)doc.diary.entries['unrelated-'+i]={date,title:'合成',content:'正文',details:{},tags:[],images:[],updatedAt:1};
 const original=N.normalizeEntry;let calls=0;N.normalizeEntry=function(entry){calls++;return original(entry);};
 try { assert.equal(J.getLink(doc,tableId,date).id,id);assert.equal(calls,1);calls=0;assert.equal(J.getLink(doc,tableId,'2026-10-4'),null);assert.equal(calls,0);delete doc.diary.entries[id].details;delete doc.diary.entries[id].detailsClocks;assert.equal(J.getLink(doc,tableId,date).id,id);assert.equal(calls,1); }
 finally { N.normalizeEntry=original; }
});

test('关联正文超载体上限明确失败，不留下半条已保存日记或污染标签库', () => {
 const {doc,id}=linked(),before=M.stableStringify(doc);
 assert.throws(()=>writeDiary(doc,id,'长'.repeat(200000),{tags:['不能半保存']}),/exceed|载体|大/i);
 assert.equal(M.stableStringify(doc),before);
});

test('unlink快照保留日历A，旧active离线端日记Z的同clock派生格不能渗回', () => {
 const {doc,id}=linked('A'),offline=clone(doc);const cellClock=day(doc).updatedAt;J.setLinked(doc,{tableId,dateKey:date,enabled:false});writeDiary(offline,id,'Z');
 assert.equal(day(offline).updatedAt,cellClock);const merged=M.mergeDocs([doc,offline]),reverse=M.mergeDocs([offline,doc]);
 assert.equal(J.getLink(merged,tableId,date),null);assert.equal(day(merged).text,'A');assert.equal(body(merged,id),'Z');assert.equal(day(merged).updatedAt,cellClock);assert.equal(M.stableStringify(merged),M.stableStringify(reverse));
 assert.equal(M.stableStringify(M.normalizeDoc(merged)),M.stableStringify(merged));
});

test('unlink后旧active端只改颜色不能把派生Z当真改格正文，红色保留但格仍A', () => {
 const {doc,id}=linked('A'),offline=clone(doc);J.setLinked(doc,{tableId,dateKey:date,enabled:false});writeDiary(offline,id,'Z');writeCell(offline,'Z',{color:'red',tags:['真实新格标签']});const colorClock=day(offline).updatedAt;
 const merged=M.mergeDocs([doc,offline]);assert.equal(day(merged).text,'A');assert.equal(day(merged).color,'red');assert.deepEqual(day(merged).tags,['真实新格标签']);assert.equal(day(merged).updatedAt,colorClock);assert.equal(body(merged,id),'Z');
});

test('更晚真改日历C与更晚真改日记Z在断链后各自保留，正文历史不被另一边替代', () => {
 const {doc,id}=linked('A'),offline=clone(doc);J.setLinked(doc,{tableId,dateKey:date,enabled:false});writeCell(offline,'C',{color:'red'});const calendarClock=day(offline).updatedAt;writeDiary(offline,id,'Z');assert.equal(day(offline).text,'Z');
 const merged=M.mergeDocs([doc,offline]);assert.equal(day(merged).text,'C');assert.equal(body(merged,id),'Z');assert.equal(day(merged).color,'red');assert.equal(day(merged).updatedAt,calendarClock);assert.equal(merged.diary.entries[id].detailsClocks['details.calendarCellText'],calendarClock);
 const reverse=M.mergeDocs([offline,doc]);assert.equal(M.stableStringify(reverse),M.stableStringify(merged));
});

test('已知独立日历的后续真编辑不被旧断链快照盖住，同时不回写独立日记', () => {
 const {doc,id}=linked('A'),offline=clone(doc);J.setLinked(doc,{tableId,dateKey:date,enabled:false});writeCell(doc,'独立日历D',{color:'purple'});assert.equal(body(doc,id),'A');writeDiary(offline,id,'独立日记Z');
 const merged=M.mergeDocs([doc,offline]);assert.equal(day(merged).text,'独立日历D');assert.equal(body(merged,id),'独立日记Z');assert.equal(day(merged).color,'purple');
});

test('断链时已见过旧真格正文C，不能用它覆盖之后派生但已选择保留的B', () => {
 const {doc,id}=linked('A');writeCell(doc,'C');const genuine=doc.diary.entries[id].detailsClocks['details.calendarCellText'];writeDiary(doc,id,'B');J.setLinked(doc,{tableId,dateKey:date,enabled:false});
 assert.equal(doc.diary.entries[id].details.calendarLink.calendarSnapshot.calendarTextClock,genuine);assert.equal(day(doc).text,'B');assert.equal(body(doc,id),'B');assert.equal(day(M.normalizeDoc(doc)).text,'B');
});

test('旧客户端丢原生字段仍保留断链快照，后来真实格文字与日记分别可同步', () => {
 const {doc,id}=linked('A');J.setLinked(doc,{tableId,dateKey:date,enabled:false});const legacy=clone(doc),entry=legacy.diary.entries[id];delete entry.details;delete entry.detailsClocks;delete entry.attachments;entry.content=N.replaceBody(entry.content,'旧端独立日记');entry.updatedAt=M.nextTimestamp();day(legacy).text='旧端独立格文字';day(legacy).updatedAt=M.nextTimestamp();
 const merged=M.mergeDocs([doc,legacy]);assert.equal(day(merged).text,'旧端独立格文字');assert.equal(body(merged,id),'旧端独立日记');assert.equal(J.getLink(merged,tableId,date),null);
});

test('unlink快照、离线日记及独立颜色三路结合律稳定且不抬整格clock', () => {
 const {doc,id}=linked('A'),a=clone(doc),b=clone(doc),c=clone(doc);J.setLinked(a,{tableId,dateKey:date,enabled:false});writeDiary(b,id,'Z');writeCell(c,'A',{color:'red'});const colorClock=day(c).updatedAt;
 const direct=M.mergeDocs([a,b,c]),left=M.mergeDocs([M.mergeDocs([a,b]),c]),right=M.mergeDocs([a,M.mergeDocs([b,c])]);assert.equal(day(direct).text,'A');assert.equal(day(direct).color,'red');assert.equal(body(direct,id),'Z');assert.equal(day(direct).updatedAt,colorClock);assert.equal(M.stableStringify(left),M.stableStringify(direct));assert.equal(M.stableStringify(right),M.stableStringify(direct));
});
test('日记入口解除关联与同时编辑正文时，日历全字段不动且修订与原信息保留',()=>{
 const {doc,id}=linked('日历原文'),entry=doc.diary.entries[id];
 writeDiary(doc,id,'日历原文',{details:{device:{name:'原设备'},weather:{temperature:'21℃'}},images:['image'],tags:['原标签']});
 const before=clone(doc.tables),patch=J.unlinkDetails(doc,doc.diary.entries[id]);
 M.saveDiaryEntryWithHistory(doc,{...doc.diary.entries[id],id,content:N.replaceBody(entry.content,'尚未保存的新日记正文'),details:{...doc.diary.entries[id].details,...patch}});
 assert.deepEqual(doc.tables,before);assert.equal(body(doc,id),'尚未保存的新日记正文');assert(doc.diary.entries[id].details.trashedAt>0);assert.equal(doc.diary.entries[id].details.device.name,'原设备');assert.equal(doc.diary.entries[id].details.weather.temperature,'21℃');assert.deepEqual(doc.diary.entries[id].images,['image']);assert(M.listDiaryRevisions(doc,id).length>0);
});
test('普通回收站恢复仅恢复独立日记，不自动重连或盖掉新日历正文',()=>{
 const {doc,id}=linked('A');J.setLinked(doc,{tableId,dateKey:date,enabled:false});writeCell(doc,'B');const before=clone(doc.tables);
 M.restoreDiaryEntry(doc,id);assert.equal(doc.diary.entries[id].details.trashedAt,0);assert.equal(J.getLink(doc,tableId,date),null);assert.deepEqual(doc.tables,before);assert.equal(body(doc,id),'A');
 const other=clone(doc);J.setLinked(doc,{tableId,dateKey:date,enabled:true});assert.equal(body(doc,id),'B');assert.equal(J.getLink(doc,tableId,date).id,id);assert.deepEqual(doc.tables,before);assert.equal(J.getLink(M.mergeDocs([other,doc]),tableId,date).id,id);
});
test('取消只处理现在active关联，不追溯删除已断开的独立日记',()=>{
 const {doc,id}=linked('A');const patch=J.unlinkDetails(doc,doc.diary.entries[id]);M.saveDiaryEntry(doc,{...doc.diary.entries[id],id,details:{calendarLink:patch.calendarLink}});const before=M.stableStringify(doc);
 assert.equal(J.setLinked(doc,{tableId,dateKey:date,enabled:false}).changed,false);assert.equal(doc.diary.entries[id].details.trashedAt,0);assert.equal(M.stableStringify(doc),before);
});
test('准备取消勾选事务不修改原doc，只移关联日记进回收站，格对象保持相同',()=>{
 const {doc,id}=linked('A'),before=M.stableStringify(doc),cell=day(doc);
 const transaction=J.prepareCellEdit(doc,{tableId,dateKey:date,enabled:false,cell:{color:cell.color,text:cell.text,tags:cell.tags}});
 assert.equal(M.stableStringify(doc),before);assert.equal(transaction.diaryChanged,true);assert.equal(transaction.cellChanged,false);assert.equal(transaction.doc.tables,doc.tables);assert(transaction.doc.diary.entries[id].details.trashedAt>0);
});
test('解除后旧active载体的更晚正文不能复活日记或回写日历，合并顺序收敛',()=>{
 const {doc,id}=linked('Calendar A'),old=clone(doc);J.setLinked(doc,{tableId,dateKey:date,enabled:false});
 const entry=old.diary.entries[id];delete entry.details;delete entry.detailsClocks;delete entry.attachments;entry.content=N.replaceBody(entry.content,'Offline later journal');entry.updatedAt=M.nextTimestamp();
 const merged=M.mergeDocs([doc,old]),reverse=M.mergeDocs([old,doc]);assert.equal(M.stableStringify(merged),M.stableStringify(reverse));assert(merged.diary.entries[id].details.trashedAt>0);assert.equal(merged.diary.entries[id].details.calendarLink.active,false);assert.equal(M.listDiaryEntries(merged).some(entry=>entry.id===id),false);assert.equal(day(merged).text,'Calendar A');assert.equal(body(merged,id),'Offline later journal');assert.equal(M.stableStringify(M.mergeDocs([merged,old,doc])),M.stableStringify(merged));
});
test('解绑阶段取得快照后远端更新日历，保存必须保留最终最新正文及原格clock',()=>{
 const {doc,id}=linked('A'),entry=doc.diary.entries[id],patch=J.unlinkDetails(doc,entry);writeCell(doc,'Remote calendar B',{color:'red'});const before=clone(doc.tables);
 M.saveDiaryEntryWithHistory(doc,{...entry,id,content:N.replaceBody(entry.content,'Unsaved C'),details:{...entry.details,...patch}});
 assert.deepEqual(doc.tables,before);assert.equal(doc.diary.entries[id].details.calendarLink.calendarSnapshot.text,'Remote calendar B');assert.equal(body(doc,id),'Unsaved C');
});
