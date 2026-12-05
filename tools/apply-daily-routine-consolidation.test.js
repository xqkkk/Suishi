'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const M=require('../shared/sync-model'),N=require('../shared/diary-native'),S=require('../shared/diary-import-source');
const Run=require('./apply-daily-routine-consolidation'),Job=require('../shared/desktop-daily-routine-consolidation');
const clone=value=>JSON.parse(JSON.stringify(value));
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-daily-consolidation-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const tables={a:{name:'Daily Routine',data:{'2026-10-1':{text:'01:00睡到09:00',color:'red',tags:['cell'],fontSize:17,custom:{keep:1}},'2026-10-2':{text:'已有备注',color:'',tags:['preserve']}},todoData:{},todos:[]},other:{name:'Other',data:{'2026-10-1':{text:'原文',color:'green'}},todoData:{},todos:[]}};
 const doc=M.docFromLegacy(tables,['cell','preserve'],100);M.saveDiaryCategory(doc,{id:'cat',name:'daily routine'});
 const configs=[{id:'one',key:'2026-10-1',body:'红\n01:00睡到09:00',proposed:'',action:'migrate-and-trash',calendar:'01:00睡到09:00',color:'red'},
 {id:'two',key:'2026-10-2',body:'蓝\n睡了8小时\n保留想法',proposed:'保留想法',action:'migrate-and-strip',calendar:'已有备注\n睡了8小时',color:'blue'},
 {id:'three',key:'2026-10-3',body:'只记想法',proposed:'只记想法',action:'keep',calendar:'',color:''},
 {id:'four',key:'2026-10-4',body:'01:00睡到08:00',proposed:'',action:'hold',calendar:'02:00睡到08:00',color:''}];
 for(const [i,c]of configs.entries()){
  const payload={version:1,sourceApp:'一本日记',batchId:'synthetic',recordId:c.id,record:{content:c.body,createTime:1000+i,weather:'晴',temperature:'20°C',unknown:{original:true}},assets:[],presentation:[]};
  M.saveDiaryEntry(doc,{id:c.id,date:c.key,title:'',content:S.pack(c.body,payload),category:'cat',tags:['原标签'],images:[],details:{...N.createDetails({now:1000+i}),occurredAt:null,location:{address:'合成地点',latitude:1,longitude:2},weather:{temperature:'20°C'}}});
  doc.diary.entries[c.id].extraOriginal={keep:[1,null,true]};
 }
 doc.tables.a.days['2026-10-1'].extraCanonical={untouched:true};
 const plan={schemaVersion:1,kind:'daily-routine-consolidation-audit',table:{id:'a',name:'Daily Routine'},category:{id:'cat',name:'daily routine'},days:configs.map(c=>({date:c.key.split('-').map((x,i)=>i?x.padStart(2,'0'):x).join('-'),key:c.key,status:c.action==='hold'?'hold':'aligned',conflicts:c.action==='hold'?[{kind:'facts'}]:[],proposedText:c.calendar,proposedColor:c.color,calendar:{raw:clone(doc.tables.a.days[c.key]||null),legacy:clone(tables.a.data[c.key]||null)},sourceEntries:[{id:c.id,raw:clone(doc.diary.entries[c.id]),body:c.body,proposedBody:c.proposed,action:c.action,lines:[],sleepLines:[{text:'synthetic sleep',start:2,end:6}],colorLines:[],partialExtractions:[]}]}))};
 const storage={syncDoc:JSON.stringify(doc),calendarTables:JSON.stringify(tables),customTags:'["cell","preserve"]',otherPreference:'untouched'},prefs={activeWorkspace:'journal',opacity:0.5};
 const file=path.join(dir,'calendar_storage.json'),planFile=path.join(dir,'plan.private.json'),prefFile=path.join(dir,'ui-preferences.json');fs.writeFileSync(file,JSON.stringify(storage));fs.writeFileSync(planFile,JSON.stringify(plan));fs.writeFileSync(prefFile,JSON.stringify(prefs));
 const options=Run.optionsFor(['--storage',file,'--plan',planFile]);
 return{dir,file,planFile,prefFile,options,doc,tables,plan,storage,prefs,read:()=>JSON.parse(fs.readFileSync(file)),apply(deps={}){const prepared=Job.prepare(options);return Run.run({...options,apply:true,expectedStorageSHA:prepared.report.storageSha256},{getCommands:()=>[],...deps});}};
}
test('默认dry-run无业务写；迁入完整来源后仅trash/strip，hold与keep正文原样',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file),dry=Run.run(f.options);assert.equal(dry.status,'dry-run');assert.deepEqual(fs.readFileSync(f.file),before);assert.deepEqual(dry.counts,{applied:3,alreadyApplied:0,skipped:0,hold:1,trash:1,strip:1,keep:1,metadata:3,calendar:1});
 const result=f.apply(),storage=f.read(),doc=JSON.parse(storage.syncDoc),tables=JSON.parse(storage.calendarTables);
 assert.equal(result.status,'applied');assert.deepEqual(fs.readFileSync(path.join(result.backupDir,'calendar_storage.before.json')),before);
 assert.ok(N.detailsForEntry(doc.diary.entries.one).trashedAt);assert.equal(doc.diary.entries.one.deleted,undefined);assert.equal(N.visibleBody(doc.diary.entries.two.content),'保留想法');assert.equal(M.listDiaryRevisions(doc,'two').length,1);
 assert.deepEqual(doc.diary.entries.three,f.doc.diary.entries.three);assert.deepEqual(doc.diary.entries.four,f.doc.diary.entries.four);
 for(const id of ['one','two','three']){const source=M.readCellMetadata(doc,'a',f.plan.days.find(d=>d.sourceEntries[0].id===id).key).sources[0];assert.deepEqual(source.snapshot,f.doc.diary.entries[id]);assert.equal(source.bodyBefore,N.visibleBody(f.doc.diary.entries[id].content));assert.equal(N.unpackContent(doc.diary.entries[id].content).sourceCapsule,N.unpackContent(f.doc.diary.entries[id].content).sourceCapsule);assert.deepEqual(doc.diary.entries[id].extraOriginal,{keep:[1,null,true]});}
 assert.deepEqual(doc.tables.other,f.doc.tables.other);assert.deepEqual(tables.other,f.tables.other);assert.deepEqual(doc.diary.categories,f.doc.diary.categories);assert.deepEqual(doc.diary.tags,f.doc.diary.tags);
 assert.deepEqual(tables.a.data['2026-10-1'],f.tables.a.data['2026-10-1']);assert.equal(tables.a.data['2026-10-2'].text,'已有备注\n睡了8小时');assert.deepEqual(tables.a.data['2026-10-2'].tags,['preserve']);assert.deepEqual(doc.tables.a.days['2026-10-1'].extraCanonical,{untouched:true});assert.equal(storage.otherPreference,'untouched');assert.deepEqual(tables.a.calendarMetadata,doc.calendarMetadata.a);
 assert.ok(JSON.parse(fs.readFileSync(f.prefFile)).pendingSyncTimestamp);for(const name of ['calendar_storage.before.json','plan.private.json','ui-preferences.before.json'])assert.equal(fs.statSync(path.join(result.backupDir,name)).mode&0o777,0o600);
});
test('重复执行利用同一原子写入的成功receipt幂等，不覆盖随后用户修改',t=>{
 const f=fixture(t);f.apply();let storage=f.read(),doc=JSON.parse(storage.syncDoc);M.saveDiaryEntry(doc,{...doc.diary.entries.two,id:'two',content:N.replaceBody(doc.diary.entries.two.content,'用户后续想法')});storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.file,JSON.stringify(storage));
 const before=fs.readFileSync(f.file),report=f.apply();assert.equal(report.counts.alreadyApplied,3);assert.equal(report.changed,false);assert.deepEqual(fs.readFileSync(f.file),before);assert.equal(N.visibleBody(JSON.parse(f.read().syncDoc).diary.entries.two.content),'用户后续想法');
});
test('任一源日记改变或同日新增entry就跳过整天，其余日期仍正常执行',t=>{
 const f=fixture(t),storage=f.read(),doc=JSON.parse(storage.syncDoc);doc.diary.entries.one.content=N.replaceBody(doc.diary.entries.one.content,'后续文字');M.saveDiaryEntry(doc,{id:'extra',date:'2026-10-2',category:'cat',content:'追加想法'});storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.file,JSON.stringify(storage));
 const report=f.apply(),next=JSON.parse(f.read().syncDoc);assert.equal(report.counts.skipped,2);assert.equal(report.counts.applied,1);assert.deepEqual(next.diary.entries.one,doc.diary.entries.one);assert.deepEqual(next.diary.entries.two,doc.diary.entries.two);assert.deepEqual(next.tables,doc.tables);
});
test('canonical或legacy格变化、日期别名、联动日记会skip整天',t=>{
 const f=fixture(t),storage=f.read(),doc=JSON.parse(storage.syncDoc),tables=JSON.parse(storage.calendarTables);doc.tables.a.days['2026-10-1'].text='新日历文字';tables.a.data['2026-10-02']={text:'duplicate',color:''};storage.syncDoc=JSON.stringify(doc);storage.calendarTables=JSON.stringify(tables);fs.writeFileSync(f.file,JSON.stringify(storage));
 const report=f.apply();assert.equal(report.counts.skipped,2);assert.equal(report.counts.trash,0);assert.equal(report.counts.strip,0);
});
test('表格归档或类别重命名拒绝整个任务，不落业务或备份',t=>{
 const f=fixture(t),storage=f.read(),doc=JSON.parse(storage.syncDoc);doc.tables.a.archive={archived:true,updatedAt:999};storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.file,JSON.stringify(storage));const before=fs.readFileSync(f.file);
 assert.throws(()=>f.apply(),e=>e.code==='TARGET_TABLE_ARCHIVED');assert.deepEqual(fs.readFileSync(f.file),before);assert(!fs.existsSync(path.join(f.dir,'_merge_backup')));
});
test('CLI强制退出guard和expectedSHA，提交前CAS保护外部写入',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file);assert.throws(()=>Run.run({...f.options,apply:true},{getCommands:()=>[]}),e=>e.code==='EXPECTED_STORAGE_SHA_REQUIRED_OR_CHANGED');
 assert.throws(()=>f.apply({getCommands:()=>['/Synthetic/Chronicle.app/Contents/MacOS/Chronicle']}),/quit Chronicle/);assert.deepEqual(fs.readFileSync(f.file),before);
 let external;assert.throws(()=>f.apply({beforeCommit:()=>{const s=f.read();s.otherPreference='external';external=Buffer.from(JSON.stringify(s));fs.writeFileSync(f.file,external);}}),e=>e.code==='STORAGE_CHANGED_BEFORE_COMMIT');assert.deepEqual(fs.readFileSync(f.file),external);assert(!fs.existsSync(f.file+'.daily-routine-consolidation.lock'));
});
test('storage落盘后中断可重试，receipt避免再次剥离且最终恢复待同步标记',t=>{
 const f=fixture(t);assert.throws(()=>f.apply({afterStorageCommit:()=>{throw Error('synthetic interrupted after storage');}}),/synthetic interrupted/);const before=fs.readFileSync(f.file);assert(!JSON.parse(fs.readFileSync(f.prefFile)).pendingSyncTimestamp);
 const report=f.apply();assert.equal(report.counts.alreadyApplied,3);assert.deepEqual(fs.readFileSync(f.file),before);assert.ok(JSON.parse(fs.readFileSync(f.prefFile)).pendingSyncTimestamp);
});
test('启动pending仅接受dataDir内固定hash私有plan，成功后移除job',t=>{
 const f=fixture(t),pending=path.join(f.dir,Job.PENDING),job={version:1,id:'synthetic',planFile:path.basename(f.planFile),planSha256:Job.sha(fs.readFileSync(f.planFile))};fs.writeFileSync(pending,JSON.stringify(job));const report=Job.applyPending(f.dir);assert.equal(report.counts.applied,3);assert(!fs.existsSync(pending));assert.equal(Job.applyPending(f.dir).status,'none');assert(fs.existsSync(path.join(report.backupDir,'pending-job.json')));
 fs.writeFileSync(pending,JSON.stringify({...job,planSha256:'0'.repeat(64)}));assert.throws(()=>Job.applyPending(f.dir),e=>e.code==='PLAN_HASH_CHANGED');assert(fs.existsSync(pending));
});
test('source存档失败不半清理日期，非法JSON字段不会导致其它日记被覆盖',t=>{
 const f=fixture(t),plan=clone(f.plan);plan.days[0].sourceEntries[0].proposedBody='不得删除这个想法';fs.writeFileSync(f.planFile,JSON.stringify(plan));const before=fs.readFileSync(f.file);assert.throws(()=>f.apply(),e=>e.code==='TRASH_WOULD_REMOVE_REMAINING_THOUGHTS');assert.deepEqual(fs.readFileSync(f.file),before);
});
test('单日动作验证失败不泄漏已暂存metadata，不影响其它正常日期',t=>{
 const f=fixture(t),plan=clone(f.plan);plan.days[1].sourceEntries[0].proposedBody=plan.days[1].sourceEntries[0].body;fs.writeFileSync(f.planFile,JSON.stringify(plan));
 const report=f.apply(),doc=JSON.parse(f.read().syncDoc);assert.equal(report.counts.applied,2);assert.equal(report.counts.skipped,1);assert.equal(report.days.find(d=>d.date==='2026-10-02').reason,'EXPECTED_DIARY_CHANGE_MISSING');assert.deepEqual(doc.diary.entries.two,f.doc.diary.entries.two);assert.deepEqual(doc.tables.a.days['2026-10-2'],f.doc.tables.a.days['2026-10-2']);assert.equal(M.readCellMetadata(doc,'a','2026-10-2').sources.length,0);
});
test('来源类别更名拒绝；pending指向外部或符号链接私有文件也拒绝',t=>{
 const f=fixture(t),storage=f.read(),doc=JSON.parse(storage.syncDoc);doc.diary.categories.cat.name='Renamed';storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.file,JSON.stringify(storage));assert.throws(()=>f.apply(),e=>e.code==='SOURCE_OR_TARGET_RENAMED');
 const pending=path.join(f.dir,Job.PENDING),job={version:1,id:'synthetic',planFile:'linked.json',planSha256:Job.sha(fs.readFileSync(f.planFile))};fs.symlinkSync(f.planFile,path.join(f.dir,'linked.json'));fs.writeFileSync(pending,JSON.stringify(job));assert.throws(()=>Job.applyPending(f.dir),e=>e.code==='PLAN_MUST_BE_LOCAL_REGULAR_FILE');
});
