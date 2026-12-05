'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const Model=require('../shared/sync-model'),Plan=require('./prepare-sleep-calendar'),Apply=require('./apply-sleep-calendar');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-sleep-copy-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const tables={t:{name:'Daily Routine',data:{'2026-8-28':{color:'red',tags:['old'],fontSize:19,extra:{keep:true},text:'原有备注\n01:00睡到08:00'},'2026-8-30':{color:'blue',tags:[],fontSize:17,text:'范围内无睡眠来源的原文'},'2026-10-1':{color:'green',tags:[],text:'范围外原文'}},todoData:{},todos:[]},other:{name:'Other',data:{'2026-8-28':{color:'yellow',text:'其他表格原文',tags:[]}},todoData:{},todos:[]}};
 const doc=Model.docFromLegacy(tables,[],1);Model.saveDiaryCategory(doc,{id:'c',name:'daily routine'});
 Model.saveDiaryEntry(doc,{id:'one',date:'2026-8-28',category:'c',content:'红\n01:00睡到08:00\n08:00躺到08:30'});
 Model.saveDiaryEntry(doc,{id:'two',date:'2026-8-29',category:'c',content:'蓝\n00:30睡到07:00'});
 doc.diary.entries.one.unrecognizedOriginal={retain:[false,0,'raw']};doc.tables.t.days['2026-8-28'].fontSize=21;doc.tables.t.days['2026-8-28'].extra={syncKeep:true};
 const storage={syncDoc:JSON.stringify(doc),calendarTables:JSON.stringify(tables),customTags:'[]',currentTableId:'t',unrelatedPreference:'preserve'},preferences={currentTableId:'t',activeWorkspace:'journal'};
 const file=path.join(dir,'calendar_storage.json'),prefs=path.join(dir,'ui-preferences.json'),planFile=path.join(dir,'plan.json');fs.writeFileSync(file,JSON.stringify(storage));fs.writeFileSync(prefs,JSON.stringify(preferences));
 function regenerate(){const bytes=fs.readFileSync(file),current=JSON.parse(bytes),p=Plan.buildPlan(current,preferences,{from:'2026-08-28',to:'2026-08-30'});p.snapshot={storageSha256:sha(bytes),uiPreferencesSha256:sha(fs.readFileSync(prefs))};fs.writeFileSync(planFile,JSON.stringify(p));return p;}
 regenerate();const options=Apply.optionsFor(['--storage',file,'--plan',planFile,'--audit-dir',path.join(dir,'audit')]);
 return{dir,file,prefs,planFile,options,regenerate,doc,tables,read:()=>JSON.parse(fs.readFileSync(file))};
}
test('默认dry-run零业务写，完整备份后仅改目标text/clock且日记JSON完全相同',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file),dry=Apply.run(f.options);assert.equal(dry.applied,false);assert.equal(dry.changedDays,2);assert.equal(dry.addedLines,2);assert.deepEqual(fs.readFileSync(f.file),before);
 const applied=Apply.run({...f.options,apply:true,expectedSha:dry.storageSha256},{getCommands:()=>[]});assert.equal(applied.applied,true);assert.deepEqual(fs.readFileSync(path.join(applied.backupDir,'calendar_storage.before.json')),before);
 const result=f.read(),doc=JSON.parse(result.syncDoc),tables=JSON.parse(result.calendarTables);
 assert.equal(JSON.stringify(doc.diary),JSON.stringify(f.doc.diary));assert.deepEqual(doc.tags,f.doc.tags);assert.deepEqual(doc.tables.other,f.doc.tables.other);
 assert.equal(tables.t.data['2026-8-28'].text,'原有备注\n01:00睡到08:00\n08:00躺到08:30');assert.equal(tables.t.data['2026-8-28'].fontSize,19);assert.deepEqual(tables.t.data['2026-8-28'].extra,{keep:true});assert.equal(doc.tables.t.days['2026-8-28'].fontSize,21);assert.deepEqual(doc.tables.t.days['2026-8-28'].extra,{syncKeep:true});
 assert.deepEqual(tables.t.data['2026-8-30'],f.tables.t.data['2026-8-30']);assert.deepEqual(tables.t.data['2026-10-1'],f.tables.t.data['2026-10-1']);assert.equal(result.unrelatedPreference,'preserve');
});
test('旧计划在首次apply后失效，重新生成计划再跑为零追加/零业务写',t=>{
 const f=fixture(t),dry=Apply.prepare(f.options);Apply.apply({...f.options,apply:true,expectedSha:dry.report.storageSha256},dry,{getCommands:()=>[]});
 assert.throws(()=>Apply.prepare(f.options),e=>e.code==='PLAN_STORAGE_CHANGED_REGENERATE');f.regenerate();const before=fs.readFileSync(f.file),next=Apply.run(f.options);assert.equal(next.changed,false);assert.equal(next.addedLines,0);
 const repeated=Apply.run({...f.options,apply:true,expectedSha:next.storageSha256},{getCommands:()=>[]});assert.equal(repeated.status,'unchanged');assert.equal(repeated.applied,false);assert.deepEqual(fs.readFileSync(f.file),before);
});
test('源睡眠文本或计划文本改动即使重写snapshot哈希也拒绝，不照旧覆盖',t=>{
 const f=fixture(t),storage=f.read(),doc=JSON.parse(storage.syncDoc);doc.diary.entries.one.content='02:00睡到09:00';storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.file,JSON.stringify(storage));const p=JSON.parse(fs.readFileSync(f.planFile));p.snapshot.storageSha256=sha(fs.readFileSync(f.file));fs.writeFileSync(f.planFile,JSON.stringify(p));const before=fs.readFileSync(f.file);
 assert.throws(()=>Apply.prepare(f.options),e=>e.code==='PLAN_SOURCE_OR_TARGET_MISMATCH');assert.deepEqual(fs.readFileSync(f.file),before);
});
test('无--apply或缺错误expected SHA均拒绝写；运行中的Chronicle同样拒绝',t=>{
 const f=fixture(t),prepared=Apply.prepare(f.options),before=fs.readFileSync(f.file);
 assert.throws(()=>Apply.apply(f.options,prepared,{getCommands:()=>[]}),e=>e.code==='EXPLICIT_APPLY_REQUIRED');
 assert.throws(()=>Apply.apply({...f.options,apply:true,expectedSha:'0'.repeat(64)},prepared,{getCommands:()=>[]}),e=>e.code==='EXPECTED_SHA_REQUIRED_OR_CHANGED');
 assert.throws(()=>Apply.apply({...f.options,apply:true,expectedSha:prepared.report.storageSha256},prepared,{getCommands:()=>['/synthetic/Chronicle.app/Contents/MacOS/Chronicle']}),/quit Chronicle/);
 assert.deepEqual(fs.readFileSync(f.file),before);
});
test('提交前二次CAS保住期间新内容，清理自身temp/lock且旧备份可恢复',t=>{
 const f=fixture(t),prepared=Apply.prepare(f.options);let intervening;
 assert.throws(()=>Apply.apply({...f.options,apply:true,expectedSha:prepared.report.storageSha256},prepared,{getCommands:()=>[],beforeCommit:()=>{const storage=f.read();storage.unrelatedPreference='external update';intervening=Buffer.from(JSON.stringify(storage));fs.writeFileSync(f.file,intervening);}}),e=>e.code==='STORAGE_CHANGED_REGENERATE_PLAN');
 assert.deepEqual(fs.readFileSync(f.file),intervening);assert(!fs.existsSync(f.file+'.native-migration.lock'));assert(!fs.readdirSync(f.dir).some(name=>name.includes('.sleep-copy-')));
});
test('准备后应用重新启动则中止，审计输出符号链接不能覆盖业务文件',t=>{
 const f=fixture(t),prepared=Apply.prepare(f.options),before=fs.readFileSync(f.file);let calls=0;
 assert.throws(()=>Apply.apply({...f.options,apply:true,expectedSha:prepared.report.storageSha256},prepared,{getCommands:()=>++calls===1?[]:['/synthetic/Chronicle.app/Contents/MacOS/Chronicle']}),/quit Chronicle/);assert.deepEqual(fs.readFileSync(f.file),before);
 fs.mkdirSync(f.options.auditDir,{recursive:true});fs.symlinkSync(f.file,path.join(f.options.auditDir,'sleep-apply-report.json'));
 assert.throws(()=>Apply.run(f.options),e=>e.code==='AUDIT_OVERWRITES_INPUT');assert.deepEqual(fs.readFileSync(f.file),before);
});
test('目标已有active关联时计划标记且执行拒绝，避免重启后间接改写日记',t=>{
 const f=fixture(t),storage=f.read(),doc=JSON.parse(storage.syncDoc),Links=require('../shared/calendar-journal');
 Links.setLinked(doc,{tableId:'t',dateKey:'2026-8-28',enabled:true});storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.file,JSON.stringify(storage));
 const plan=f.regenerate(),before=fs.readFileSync(f.file);assert.equal(plan.summary.linkedTargetDays,1);assert.equal(plan.review.unlinkedTargetsOnly,false);
 assert.throws(()=>Apply.prepare(f.options),e=>e.code==='TARGET_HAS_ACTIVE_JOURNAL_LINK');assert.deepEqual(fs.readFileSync(f.file),before);
});
