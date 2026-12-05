'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const Editor=require('../shared/task-editor'),M=require('../shared/sync-model'),Delta=require('../shared/sync-delta'),E=require('../shared/sync-engine');
const clone=v=>JSON.parse(JSON.stringify(v));
function fixture(){const tables={a:{name:'生活',data:{untouched:{text:'Keep calendar'}},todos:[{id:'same',text:'普通事项',notes:'原有说明',notesUpdatedAt:5,done:false,urgent:true,important:false,createdAt:1}],todoData:{'2026-11-14':[{id:'same',text:'托福考试',notes:'08:30\n完整考场地址',notesUpdatedAt:6,done:false,createdAt:2}]}},b:{name:'工作',data:{},todos:[{id:'same',text:'另一个日历',createdAt:3}],todoData:{}}};let count=0,fail=false,clock=20;const controller=Editor.createController({getTables:()=>tables,createId:()=> 'new-id',timestamp:()=>++clock,persist:async()=>{count++;if(fail)throw Error('synthetic disk full');}});return{tables,controller,count:()=>count,fail:value=>{fail=value;}};}
test('title and long supplementary text round-trip through legacy, model and sparse synchronization',()=>{
 const f=fixture(),body='  08:30\n上海市黄浦区广东路500号\n'+('详细安排\n'.repeat(200));f.tables.a.todoData['2026-11-14'][0].notes=body;
 const doc=M.docFromLegacy(f.tables,[],100),legacy=M.docToLegacy(M.normalizeDoc(doc));assert.equal(legacy.tables.a.todoData['2026-11-14'][0].notes,body);assert.equal(legacy.tables.a.todoData['2026-11-14'][0].createdAt,2);
 const before=M.normalizeDoc(doc);legacy.tables.a.todoData['2026-11-14'][0].notes+='新行';legacy.tables.a.todoData['2026-11-14'][0].notesUpdatedAt=200;M.applyLegacyChanges(doc,legacy.tables,[],210);const patch=Delta.createDelta(before,doc,{deviceId:'test'});assert.equal(patch.mode,'delta');assert.equal(patch.stats.dayTodos,1);assert.equal(patch.stats.changedRecords,1);assert.equal(M.mergeDocs([before,patch.patch]).tables.a.dayTodos['2026-11-14'].same.notes,body+'新行');
});
test('old tasks without notes stay structurally unchanged and viewing creates no changes',()=>{const tables={a:{name:'old',data:{},todos:[{id:'x',text:'旧事项',createdAt:1}],todoData:{}}};const doc=M.docFromLegacy(tables,[],100),wire=M.stableStringify(doc);assert(!Object.hasOwn(doc.tables.a.todos.x,'notes'));M.applyLegacyChanges(doc,M.docToLegacy(doc).tables,[],200);assert.equal(M.stableStringify(doc),wire);});
test('completion from an older client cannot erase supplementary text, clearing remains explicit',()=>{const a=M.docFromLegacy(fixture().tables,[],10),old=clone(a);delete old.tables.a.todos.same.notes;delete old.tables.a.todos.same.notesUpdatedAt;old.tables.a.todos.same.done=true;old.tables.a.todos.same.updatedAt=40;const result=M.mergeDocs([a,old]);assert.equal(result.tables.a.todos.same.notes,'原有说明');assert.equal(result.tables.a.todos.same.done,true);const cleared=clone(result);cleared.tables.a.todos.same.notes='';cleared.tables.a.todos.same.notesUpdatedAt=50;cleared.tables.a.todos.same.updatedAt=51;old.tables.a.todos.same.updatedAt=60;assert.equal(M.mergeDocs([old,cleared]).tables.a.todos.same.notes,'');});
test('independent notes clocks preserve edits when another device toggles flags',()=>{const a=M.docFromLegacy(fixture().tables,[],10),notes=clone(a),done=clone(a);notes.tables.a.todos.same.notes='新说明';notes.tables.a.todos.same.notesUpdatedAt=30;notes.tables.a.todos.same.updatedAt=31;done.tables.a.todos.same.updatedAt=40;done.tables.a.todos.same.done=true;for(const docs of [[notes,done],[done,notes]]){const v=M.mergeDocs(docs).tables.a.todos.same;assert.equal(v.notes,'新说明');assert(v.done);}const removed=clone(done);removed.tables.a.todos.same={deleted:true,updatedAt:50};assert.equal(M.mergeDocs([removed,notes]).tables.a.todos.same.deleted,true);});
test('equal record clocks remain associative when notes merge independently',()=>{const doc=M.docFromLegacy(fixture().tables,[],10),variants=[['A','one',20],['B','two',21],['A','three',22]].map(([text,notes,time])=>{const d=clone(doc);Object.assign(d.tables.a.todos.same,{text,notes,notesUpdatedAt:time,updatedAt:15});return d;});const expected=M.stableStringify(M.mergeDocs(variants));for(const order of [[0,2,1],[1,0,2],[2,1,0]]){assert.equal(M.stableStringify(M.mergeDocs(order.map(i=>variants[i]))),expected);assert.equal(M.stableStringify(M.mergeDocs([M.mergeDocs(order.slice(0,2).map(i=>variants[i])),variants[order[2]]])),expected);}});
test('editing targets the exact calendar and day even when IDs repeat',async()=>{const f=fixture(),before=clone(f.tables),s=f.controller.begin({tableId:'a',dateKey:'2026-11-14',id:'same'});await f.controller.save(s,{...s.base,text:'托福考试报名',notes:'详细地点\n08:30'});assert.deepEqual(f.tables.a.todos,before.a.todos);assert.deepEqual(f.tables.b,before.b);assert.deepEqual(f.tables.a.data,before.a.data);assert.equal(f.tables.a.todoData['2026-11-14'][0].createdAt,2);assert.equal(f.count(),1);});
test('unchanged save does no write; date moves preserve identity, notes and flags',async()=>{const f=fixture(),s=f.controller.begin({tableId:'a',dateKey:null,id:'same'});await f.controller.save(s,s.base);assert.equal(f.count(),0);await f.controller.save(s,{...s.base,date:'2026-11-15'});assert.equal(f.tables.a.todos.length,0);const moved=f.tables.a.todoData['2026-11-15'][0];assert.equal(moved.id,'same');assert.equal(moved.notes,'原有说明');assert.equal(moved.createdAt,1);assert(moved.urgent);});
test('title-only edits retain newer remote notes; conflicting notes require explicit resolution',async()=>{const f=fixture(),s=f.controller.begin({tableId:'a',dateKey:null,id:'same'}),base={...s.base};f.tables.a.todos[0].notes='远端的新信息';await f.controller.save(s,{...base,text:'标题更正'});assert.equal(f.tables.a.todos[0].notes,'远端的新信息');const edit=f.controller.begin({tableId:'a',dateKey:null,id:'same'});f.tables.a.todos[0].notes='远端又更新';await assert.rejects(f.controller.save(edit,{...edit.base,notes:'我的修改'}),error=>!!error.conflict);assert.equal(f.tables.a.todos[0].notes,'远端又更新');await f.controller.save(edit,{...edit.base,notes:'我的修改'},true);assert.equal(f.tables.a.todos[0].notes,'我的修改');});
test('failed persistence keeps a stable retry, no duplicate task is created',async()=>{const f=fixture(),s=f.controller.begin({tableId:'a',dateKey:null},{text:'新事项'});f.fail(true);await assert.rejects(f.controller.save(s,{...s.base,notes:'必须保留'}));assert(s.pending);assert.equal(f.tables.a.todos.filter(v=>v.id==='new-id').length,1);f.fail(false);await f.controller.save(s,s.base);assert.equal(f.count(),2);assert.equal(f.tables.a.todos.filter(v=>v.id==='new-id').length,1);assert(!s.pending);});
test('deleted/archived calendars and invalid dates cannot redirect or recreate stale edits',async()=>{const f=fixture(),s=f.controller.begin({tableId:'a',dateKey:null,id:'same'});f.tables.a.todos=[];await assert.rejects(f.controller.save(s,{...s.base,text:'keep draft'}),/删除或移动/);assert.deepEqual(f.tables.b.todos.map(v=>v.text),['另一个日历']);f.tables.a.archived=true;assert.throws(()=>f.controller.begin({tableId:'a',dateKey:null}),/归档/);for(const date of ['2026-02-30','2026-00-01','oops'])assert.throws(()=>Editor.dateKey(date));});

// ---------- 待办图片（2.32） ----------
const image=(n,extra={})=>({id:'img_'+String(n).padStart(4,'0'),kind:'image',mime:'image/png',name:n+'.png',size:100+n,width:4,height:3,sha256:'s'+n,original:{path:'img_'+String(n).padStart(4,'0')+'.bin',sha256:'s'+n,bytes:100+n,mime:'image/png'},preview:{id:'img_'+String(n).padStart(4,'0')+'_t',path:'img_'+String(n).padStart(4,'0')+'_t.jpg',mime:'image/jpeg',sha256:'p'+n,bytes:20,width:2,height:1},...extra});
test('todo images survive legacy, model and doc round-trips; invalid refs are dropped and at most nine are kept',()=>{
 const f=fixture(),many=Array.from({length:12},(_,i)=>image(i+1));
 f.tables.a.todos[0].images=[image(1,{secret:'不应保存'}),{id:'../bad',kind:'image'},'img_0001',...many];
 f.tables.a.todoData['2026-11-14'][0].images=[image(20)];
 const doc=M.docFromLegacy(f.tables,[],100),legacy=M.docToLegacy(M.normalizeDoc(doc));
 const kept=legacy.tables.a.todos[0].images;
 assert.equal(kept.length,9);assert.deepEqual(kept.map(v=>v.id),many.slice(0,9).map(v=>v.id));assert.equal(kept[0].secret,undefined);
 assert.deepEqual(legacy.tables.a.todoData['2026-11-14'][0].images.map(v=>v.id),['img_0020']);
 assert.equal(legacy.tables.b.todos[0].images,undefined,'没有图片的待办不多出空字段');
 assert.deepEqual(M.collectTodoImages(M.normalizeDoc(doc)).map(v=>v.id).sort(),[...many.slice(0,9).map(v=>v.id),'img_0020'].sort());
});
test('changing only the images of a todo is an update that wins the merge by time',()=>{
 const f=fixture(),doc=M.docFromLegacy(f.tables,[],100),before=clone(doc);
 const legacy=M.docToLegacy(M.normalizeDoc(doc));legacy.tables.a.todos[0].images=[image(7)];
 assert.equal(M.applyLegacyChanges(doc,legacy.tables,[],200),true,'只改图片也算修改');
 const unchanged=M.applyLegacyChanges(doc,M.docToLegacy(M.normalizeDoc(doc)).tables,[],300);assert.equal(unchanged,false,'图片相同不算修改');
 const merged=M.mergeDocs([before,doc]);
 assert.deepEqual(M.docToLegacy(M.normalizeDoc(merged)).tables.a.todos[0].images.map(v=>v.id),['img_0007']);
});
test('the editor saves, removes and conflict-checks images as one field without touching other todos',async()=>{
 const f=fixture(),ref={tableId:'a',id:'same',dateKey:null};
 let session=f.controller.begin(ref);
 await f.controller.save(session,{text:'普通事项',notes:'原有说明',done:false,urgent:true,important:false,images:[image(1),image(2)],date:''});
 assert.deepEqual(f.tables.a.todos[0].images.map(v=>v.id),['img_0001','img_0002']);assert.equal(f.tables.b.todos[0].images,undefined);
 session=f.controller.begin(ref);
 f.tables.a.todos[0].images=[image(3)];
 await assert.rejects(f.controller.save(session,{text:'普通事项',notes:'原有说明',done:false,urgent:true,important:false,images:[image(1)],date:''}),error=>Boolean(error.conflict),'别处改了图片时不静默覆盖');
 await f.controller.save(session,{text:'普通事项',notes:'原有说明',done:false,urgent:true,important:false,images:[],date:''},true);
 assert.equal(Object.hasOwn(f.tables.a.todos[0],'images'),false,'移除全部图片后不留空数组');
 const count=f.count();session=f.controller.begin(ref);await f.controller.save(session,{text:'普通事项',notes:'原有说明',done:false,urgent:true,important:false,images:[],date:''});assert.equal(f.count(),count,'没有变化不写盘');
});
