'use strict';
const {test,before}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const Tool=require('./import-timestamp-diary'),Guard=require('./migrate-native-diary'),Model=require('../shared/sync-model'),Native=require('../shared/diary-native'),SQLite=require('../shared/diary-sqlite'),Zip=require('../vendor/fflate');
let SQL;before(async()=>{SQL=await SQLite.load();});const at=Date.parse('2024-02-03T04:05:06.789+08:00');
function fixture(t,missing=false){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'timestamp-tool-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=path.join(dir,'source'),media=path.join(dir,'media');fs.mkdirSync(source);fs.mkdirSync(media);
 const db=new SQL.Database();db.run(`CREATE TABLE Note(id INTEGER,_id TEXT,createTime INTEGER,updateTime INTEGER,deleted INTEGER,noteItems TEXT,tags TEXT,weather TEXT,hidden INTEGER,mood_thing_id TEXT,mood_thingId INTEGER,location_thing_id TEXT,location_thingId INTEGER);
 CREATE TABLE Pattern(id INTEGER,_id TEXT,createTime INTEGER,updateTime INTEGER,deleted INTEGER,name TEXT,type INTEGER,unit TEXT,cumulative INTEGER,enumItems TEXT,startName TEXT,endName TEXT,period INTEGER,category TEXT,color INTEGER);
 CREATE TABLE Thing(id INTEGER,_id TEXT,createTime INTEGER,updateTime INTEGER,deleted INTEGER,pattern_id TEXT,patternId INTEGER,note_id TEXT,noteId INTEGER,remark TEXT,value REAL,startTime INTEGER,endTime INTEGER,enumIndex INTEGER,enumValues TEXT,location TEXT,things TEXT);
 CREATE TABLE Moment(id INTEGER);CREATE TABLE Message(id INTEGER);CREATE TABLE Letter(id INTEGER);CREATE TABLE Self(accessToken TEXT,email TEXT);`);
 const image=Buffer.from([137,80,78,71,13,10,26,10,5,9,16,32]),md5=crypto.createHash('md5').update(image).digest('base64');
 const items=[{type:0,content:'PRIVATE_SYNTHETIC_NOTE'},{type:1,md5,size:image.length,width:2,height:2,extension:'png',key:'synthetic/photo.png',caption:'synthetic'}];
 db.run('INSERT INTO Note VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?)',['note',at,at+1,0,JSON.stringify(items),'null','null',0,null,0,null,0]);
 db.run('INSERT INTO Pattern VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',['type',at,at+1,0,'Quantity',1,'小时',1,'null',null,null,0,'',123]);
 db.run('INSERT INTO Thing VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',['event',at,at+1,0,'type',1,null,0,'',Math.fround(3.3),0,0,0,'null','null','null']);
 db.run("INSERT INTO Self VALUES('NEVER_SYNC_SECRET','private@example.invalid')");
 const files={'backup/diary':db.export(),'backup/version_db':Buffer.from('20'),'backup/version_app':Buffer.from('25071100')};db.close();
 if(!missing)files['backup/cache/original.0']=image;
 fs.writeFileSync(path.join(source,'backup.zip'),Zip.zipSync(files));
 fs.writeFileSync(path.join(source,'Quantity.csv'),'Quantity,时间,备注\r\n3.3小时,2024-02-03 04:05,\r\n');
 for(const name of ['Empty1','Empty2','Empty3','Empty4'])fs.writeFileSync(path.join(source,name+'.csv'),name+',时间,备注\n');
 fs.writeFileSync(path.join(source,'extra.png'),missing?Buffer.from([137,80,78,71,13,10,26,10,99]):image);
 const doc=Model.createEmptyDoc(),old=Buffer.from('original-existing-file'),sha=Guard.sha256(old),id='att_'+sha;
 Model.saveDiaryEntry(doc,{id:'keep',date:'2024-1-1',title:'Existing',content:'EXISTING_PRIVATE_BODY',details:Native.createDetails({now:at-1000}),attachments:[{id,kind:'file',mime:'application/octet-stream',name:'existing.bin',size:old.length,sha256:sha,original:{path:id+'.bin',sha256:sha,bytes:old.length,mime:'application/octet-stream'}}]});
 doc.futureField={keep:[0,false]};fs.writeFileSync(path.join(media,id+'.bin'),old);fs.writeFileSync(path.join(media,'unreferenced.bin'),'keep cache bytes');
 const storage={syncDoc:JSON.stringify(doc),journalPrivacyLock:'DO_NOT_EXPORT_LOCAL_LOCK',custom:'keep raw',chronicleDiaryDrafts:'{}'};
 const storagePath=path.join(dir,'calendar_storage.json');fs.writeFileSync(storagePath,JSON.stringify(storage,null,2));
 const options=Tool.argumentsFor(['--source-dir',source,'--storage',storagePath,'--expected-counts','1,1,1']);
 return{dir,source,media,doc,storage,options,image,md5};
}
test('严格预演仅暂存，旧数据媒体不变，完整备份还原与二次导入零重复',async t=>{
 const f=fixture(t),before=fs.readFileSync(f.options.storagePath),media=Guard.hashMediaDirectory(f.media);const result=await Tool.run(f.options);
 assert.equal(result.status,'validated_dry_run');assert.equal(result.imported,3);assert.equal(result.repeatImported,0);assert.equal(result.repeatSkipped,3);assert.equal(result.csv.rows,1);assert.equal(result.csv.float32DisplayRoundings,1);
 assert.deepEqual(fs.readFileSync(f.options.storagePath),before);assert.deepEqual(Guard.hashMediaDirectory(f.media),media);
 for(const file of ['import-report.json','import-plan.private.json','staged-calendar-storage.json','complete-backup.private.json'])assert.equal(fs.statSync(path.join(f.options.auditDir,file)).mode&511,0o600);
 const plan=fs.readFileSync(path.join(f.options.auditDir,'import-plan.private.json'),'utf8'),bundle=fs.readFileSync(path.join(f.options.auditDir,'complete-backup.private.json'),'utf8');assert.ok(!plan.includes('NEVER_SYNC_SECRET'));assert.ok(!bundle.includes('NEVER_SYNC_SECRET'));assert.ok(!bundle.includes('DO_NOT_EXPORT_LOCAL_LOCK'));
 const after=JSON.parse(fs.readFileSync(path.join(f.options.auditDir,'staged-calendar-storage.json'),'utf8'));assert.deepEqual(JSON.parse(after.syncDoc).diary.entries.keep,f.doc.diary.entries.keep);assert.equal(after.custom,'keep raw');
 assert.ok(result.checks.completeBackupRestoreVerified);assert.equal(fs.existsSync(path.join(f.dir,'_merge_backup')),false);
});
test('缺原件默认只写阻塞审计，不生成可应用快照也不能apply',async t=>{
 const f=fixture(t,true),before=fs.readFileSync(f.options.storagePath),report=await Tool.run(f.options);
 assert.equal(report.status,'blocked_missing_media');assert.equal(report.readyToApply,false);assert.equal(report.missingOriginals,1);assert.equal(report.allOriginalBytesVerified,false);
 assert.equal(fs.existsSync(path.join(f.options.auditDir,'staged-calendar-storage.json')),false);
 const context=await Tool.prepare(f.options);assert.throws(()=>Tool.apply({...f.options,expectedSha:context.report.storageSha256},context,{getCommands:()=>[]}),/Incomplete/);
 assert.deepEqual(fs.readFileSync(f.options.storagePath),before);
});
test('新增QQ图片由原MD5严格匹配，而非同名缩略图或文件数量猜测',async t=>{
 const f=fixture(t,true);fs.mkdirSync(path.join(f.source,'QQ'));fs.writeFileSync(path.join(f.source,'QQ','new-original.png'),f.image);
 const context=await Tool.prepare(f.options);assert.equal(context.report.readyToApply,true);assert.equal(context.report.substitutions,0);assert.equal(context.report.allOriginalBytesVerified,true);
});
test('SHA错误、应用运行或已有ID来源冲突均拒绝且不触碰生产',async t=>{
 const f=fixture(t),context=await Tool.prepare(f.options),before=fs.readFileSync(f.options.storagePath);
 assert.throws(()=>Tool.apply({...f.options,expectedSha:'0'.repeat(64)},context,{getCommands:()=>[]}),/SHA256 changed/);
 assert.throws(()=>Tool.apply({...f.options,expectedSha:context.report.storageSha256},context,{getCommands:()=>['/Applications/Chronicle.app/Contents/MacOS/Chronicle']}),/quit Chronicle/);
 assert.deepEqual(fs.readFileSync(f.options.storagePath),before);
 const storage=JSON.parse(before),doc=JSON.parse(storage.syncDoc);doc.diary.entries[context.plan.entries[0].id]={title:'Other',content:'Unrelated',updatedAt:1};storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.options.storagePath,JSON.stringify(storage));
 await assert.rejects(()=>Tool.prepare(f.options),/different source/);
});
test('apply先归档全部来源与before，只增加新原件且原子发布；重复不写',async t=>{
 const f=fixture(t),context=await Tool.prepare(f.options),oldMedia=Guard.hashMediaDirectory(f.media),backup=path.join(f.dir,'backup');
 const result=Tool.apply({...f.options,expectedSha:context.report.storageSha256,backupDir:backup},context,{getCommands:()=>[]});assert.equal(result.status,'applied');
 assert.deepEqual(fs.readFileSync(path.join(backup,'calendar_storage.before.json')),context.before);
 for(const file of context.sources.files)assert.equal(Guard.sha256(fs.readFileSync(path.join(backup,'originals',file.filename))),file.sha256);
 for(const file of oldMedia)assert.equal(Guard.sha256(fs.readFileSync(path.join(f.media,file.filename))),file.sha256);
 assert.equal(Guard.sha256(fs.readFileSync(f.options.storagePath)),context.report.snapshotSha256);
 const again=await Tool.prepare(f.options),inode=fs.statSync(f.options.storagePath).ino;assert.equal(again.report.imported,0);assert.equal(again.report.changed,false);
 const unchanged=Tool.apply({...f.options,expectedSha:again.report.storageSha256},again,{getCommands:()=>[]});assert.equal(unchanged.status,'unchanged');assert.equal(fs.statSync(f.options.storagePath).ino,inode);
});
test('暂存后应用重启中止，撤销本轮新增媒体并保留旧doc及媒体',async t=>{
 const f=fixture(t),context=await Tool.prepare(f.options),oldMedia=Guard.hashMediaDirectory(f.media);let calls=0;
 assert.throws(()=>Tool.apply({...f.options,expectedSha:context.report.storageSha256},context,{getCommands:()=>++calls>=3?['/tmp/Chronicle.app/Contents/MacOS/Chronicle']:[]}),/quit Chronicle/);
 assert.deepEqual(fs.readFileSync(f.options.storagePath),context.before);assert.deepEqual(Guard.hashMediaDirectory(f.media),oldMedia);assert.equal(fs.existsSync(f.options.storagePath+'.native-migration.lock'),false);
});
test('修改过的同源记录不被再次导入覆盖，CSV遗漏或原始文件变化拒绝',async t=>{
 const f=fixture(t),context=await Tool.prepare(f.options),storage=JSON.parse(context.after),doc=JSON.parse(storage.syncDoc),id=context.plan.entries.find(e=>e.details.compat.timestamp.table==='Note').id;
 Tool.apply({...f.options,expectedSha:context.report.storageSha256},context,{getCommands:()=>[]});
 doc.diary.entries[id].content=Native.replaceBody(doc.diary.entries[id].content,'USER_EDITED_BODY');doc.diary.entries[id].updatedAt+=123;storage.syncDoc=JSON.stringify(doc);fs.writeFileSync(f.options.storagePath,JSON.stringify(storage));
 const again=await Tool.prepare(f.options);assert.equal(again.report.imported,0);assert.equal(again.report.changed,false);
 fs.writeFileSync(path.join(f.source,'Quantity.csv'),'Quantity,时间,备注\n');await assert.rejects(()=>Tool.prepare(f.options),/coverage/);
});
test('预演后来源文件改变时apply中止，原业务文件与媒体不变',async t=>{
 const f=fixture(t),context=await Tool.prepare(f.options),media=Guard.hashMediaDirectory(f.media);
 fs.appendFileSync(path.join(f.source,'extra.png'),'changed after audit');
 assert.throws(()=>Tool.apply({...f.options,expectedSha:context.report.storageSha256},context,{getCommands:()=>[]}),/Source files changed/);
 assert.deepEqual(fs.readFileSync(f.options.storagePath),context.before);assert.deepEqual(Guard.hashMediaDirectory(f.media),media);
});
test('替换必须flag和按expectedMD5显式确认映射，flag不能绕过尚缺图片',async t=>{
 const f=fixture(t,true),mapFile=path.join(f.dir,'substitution.json');fs.writeFileSync(mapFile,JSON.stringify({[f.md5]:{file:'extra.png',acknowledged:false,reason:'Synthetic explicit selection'}}));
 await assert.rejects(()=>Tool.prepare({...f.options,allowMediaSubstitution:true,substitutionMap:mapFile}),/acknowledged/);
 await assert.rejects(()=>Tool.prepare({...f.options,allowMediaSubstitution:true}),/explicit/);
 await assert.rejects(()=>Tool.prepare({...f.options,substitutionMap:mapFile}),/requires/);
 fs.writeFileSync(mapFile,JSON.stringify({[f.md5]:{file:'extra.png',acknowledged:true,reason:'Synthetic explicit selection'}}));
 await assert.rejects(()=>Tool.prepare({...f.options,allowMediaSubstitution:true,substitutionMap:mapFile}),/not implemented/);
});
test('输出不能进入生产media/来源目录，CLI失败只输出简短非私密诊断',async t=>{
 const f=fixture(t);await assert.rejects(()=>Tool.run({...f.options,auditDir:path.join(f.media,'audit')}),/outside/);
 fs.mkdirSync(f.options.auditDir,{recursive:true});fs.symlinkSync(f.media,path.join(f.options.auditDir,'staged-media'));await assert.rejects(()=>Tool.run(f.options),/outside/);
 const result=spawnSync(process.execPath,[__filename.replace('.test.js','.js'),'--apply'],{encoding:'utf8'});assert.notEqual(result.status,0);assert.ok(!result.stderr.includes('PRIVATE_SYNTHETIC_NOTE'));assert.ok(!result.stderr.includes('at argumentsFor'));
});
