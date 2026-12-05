'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const sqlite=require('node:sqlite');
const Storage=require('../shared/desktop-storage'),Records=require('../shared/record-store'),Model=require('../shared/sync-model');

function sampleDoc(entries=6){
    const doc=Model.docFromLegacy({a:{name:'合成表',data:{'2026-1-1':{text:'合成格子',color:'blue'}},todos:[],todoData:{}}},['生活']);
    for(let index=0;index<entries;index++)Model.saveDiaryEntry(doc,{id:'e'+index,date:'2026-1-'+(index+1),title:'合成 '+index,content:'合成正文 '+index,tags:[],images:[]});
    doc.calendarMetadata={a:{'2026-1-1':{version:1,values:{},details:{},clocks:{},sources:[{id:'s',snapshot:{content:'合成来源'},importedAt:1}],updatedAt:1}}};
    return JSON.parse(JSON.stringify(Model.normalizeDoc(doc)));
}
// 可以让“提交事务”按需失败的 SQLite 包装，用来验证写失败时的回滚与重试。
function failingSqlite(){
    const control={reject:false,commits:0,statements:[]};
    class Database extends sqlite.DatabaseSync{
        exec(sql){if(sql==='COMMIT'){if(control.reject)throw new Error('simulated disk failure');control.commits++;}return super.exec(sql);}
        prepare(sql){if(/^(INSERT|DELETE|UPDATE)/.test(sql))control.statements.push(sql);return super.prepare(sql);}
    }
    return{control,module:{DatabaseSync:Database}};
}
function fixture(t,initial,options={}){
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-storage-')),file=path.join(directory,'calendar_storage.json'),database=path.join(directory,'chronicle.db');
    if(initial!==null)fs.writeFileSync(file,typeof initial==='string'?initial:JSON.stringify(initial===undefined?{syncDoc:JSON.stringify(sampleDoc()),activeWorkspace:'calendar'}:initial));
    const failing=failingSqlite(),stores=[];
    const make=()=>{const store=Storage.create({fs:options.fs||fs,dataFile:file,sqlite:failing.module});stores.push(store);return store;};
    t.after(()=>{for(const store of stores)try{store.close();}catch(_){/* 已关闭 */}fs.rmSync(directory,{recursive:true,force:true});});
    const rows=()=>{const db=new sqlite.DatabaseSync(database,{readOnly:true});try{return{records:db.prepare('SELECT doc,path,value FROM doc_records ORDER BY id').all(),roots:db.prepare('SELECT doc,value,layout FROM doc_roots').all(),kv:db.prepare('SELECT key,value FROM kv').all()};}finally{db.close();}};
    return{file,directory,database,make,control:failing.control,rows,read:()=>Storage.readFile(fs,file),names:()=>fs.readdirSync(directory).sort()};
}

test('旧 JSON 数据文件导入数据库：逐项一致，旧文件改名留存，界面偏好转到偏好文件',t=>{
    const doc=sampleDoc(),tables={a:{name:'合成表',data:{'2026-1-1':{text:'合成格子'}},todos:[],todoData:{},calendarMetadata:{'2026-1-1':{version:1,sources:[]}}}};
    const original={syncDoc:JSON.stringify(doc),calendarTables:JSON.stringify(tables),customTags:'["生活"]',macSyncDeviceId:'mac-synthetic',currentTableId:'a',chronicleTheme:'paper',odd:'含\u0000控制符与😀表情'};
    const f=fixture(t,original),source=fs.readFileSync(f.file);
    const store=f.make();
    assert.deepEqual(JSON.parse(store.getItem('syncDoc')),doc);assert.deepEqual(JSON.parse(store.getItem('calendarTables')),tables);
    assert.equal(store.getItem('customTags'),'["生活"]');assert.equal(store.getItem('odd'),original.odd);assert.equal(store.getItem('currentTableId'),'a');
    assert.deepEqual(f.names(),['calendar_storage.before-sqlite.json','chronicle.db','ui-preferences.json']);
    assert.deepEqual(fs.readFileSync(path.join(f.directory,'calendar_storage.before-sqlite.json')),source,'旧文件原样留存');
    assert.deepEqual(JSON.parse(fs.readFileSync(store.preferencePath,'utf8')),{currentTableId:'a',chronicleTheme:'paper'},'旧文件里夹带的界面偏好转存到偏好文件');
    const rows=f.rows();
    assert.equal(rows.records.filter(row=>row.doc==='syncDoc'&&row.path.startsWith('["diary","entries"')).length,Object.keys(doc.diary.entries).length,'每篇日记一行');
    assert.equal(rows.records.filter(row=>row.doc==='syncDoc'&&row.path.startsWith('["calendarMetadata"')).length,1);
    assert.equal(rows.records.filter(row=>row.doc==='calendarTables').length,1);
    assert.deepEqual(rows.kv.map(row=>row.key).sort(),['customTags','macSyncDeviceId','odd'],'界面偏好不进数据库');
    assert.ok(rows.roots.every(row=>row.layout===Records.LAYOUT_VERSION));
    // 重启后读到同样的内容，主进程的只读读取也一致。
    store.close();const reopened=f.make();
    assert.deepEqual(JSON.parse(reopened.getItem('syncDoc')),doc);assert.equal(reopened.getItem('currentTableId'),'a');assert.equal(reopened.getItem('odd'),original.odd);
    const snapshot=f.read();assert.deepEqual(JSON.parse(snapshot.syncDoc),doc);assert.equal(snapshot.customTags,'["生活"]');assert.equal(Object.hasOwn(snapshot,'currentTableId'),false);
});

test('保存只写变了的记录：改一篇日记只动那一行，其他行原封不动',t=>{
    const f=fixture(t),store=f.make(),doc=JSON.parse(store.getItem('syncDoc')),before=f.rows();
    f.control.statements.length=0;
    doc.diary.entries.e2.content='改过的正文';
    assert.equal(store.setItem('syncDoc',JSON.stringify(doc)),true);
    const after=f.rows(),changed=after.records.filter((row,index)=>row.value!==before.records[index].value);
    assert.equal(after.records.length,before.records.length);assert.deepEqual(changed.map(row=>row.path),['["diary","entries","e2"]']);
    assert.deepEqual(after.roots,before.roots,'根没变就不写根');
    assert.deepEqual(f.control.statements,['INSERT INTO doc_records(doc,path,value) VALUES(?,?,?) ON CONFLICT(doc,path) DO UPDATE SET value=excluded.value']);
    // 新增、删除各只动一行。
    doc.diary.entries.added={id:'added',date:'2026-2-1',content:'新日记'};delete doc.diary.entries.e0;
    store.setItem('syncDoc',JSON.stringify(doc));const final=f.rows().records.filter(row=>row.doc==='syncDoc').map(row=>row.path);
    assert.ok(final.includes('["diary","entries","added"]')&&!final.includes('["diary","entries","e0"]'));
    assert.deepEqual(JSON.parse(f.make().getItem('syncDoc')),doc);
});

test('直接存取文档对象与存取文本等价；传入的对象不被保留或改动',t=>{
    const f=fixture(t),store=f.make(),doc=store.getDocument('syncDoc');
    assert.deepEqual(doc,JSON.parse(store.getItem('syncDoc')));assert.notEqual(store.getDocument('syncDoc'),doc,'每次都是新对象');
    doc.diary.entries.e1.title='对象方式保存';const text=JSON.stringify(doc);
    assert.equal(store.setDocument('syncDoc',doc),true);assert.equal(store.setDocument('syncDoc',doc),false,'内容没变不算修改');
    assert.equal(JSON.stringify(doc),text);doc.diary.entries.e1.title='保存之后再改内存对象';
    assert.equal(store.getDocument('syncDoc').diary.entries.e1.title,'对象方式保存','库里的内容不受之后内存修改影响');
    assert.equal(store.getRevision('syncDoc'),1);
    assert.equal(store.getDocument('missing'),null);assert.equal(store.getDocument('customTags'),null);
    store.setItem('customTags','[]');assert.equal(store.getDocument('customTags'),undefined,'不是拆分保存的键');
    assert.throws(()=>store.setDocument('customTags',[]),/不是按记录保存/);assert.throws(()=>store.setDocument('activeWorkspace',{}),/不是按记录保存/);
});

test('界面偏好不写数据库；重启后保留，删除后不复活',t=>{
    const f=fixture(t),store=f.make(),commits=f.control.commits;
    store.setItem('activeWorkspace','journal');store.setItem('widgetOpacity','0.4');
    assert.equal(f.control.commits,commits,'改界面偏好不产生数据库事务');
    assert.equal(f.make().getItem('activeWorkspace'),'journal');
    store.removeItem('activeWorkspace');assert.equal(f.make().getItem('activeWorkspace'),null);
    assert.deepEqual(JSON.parse(fs.readFileSync(store.preferencePath,'utf8')),{activeWorkspace:null,widgetOpacity:'0.4'});
});

test('相同内容不重复写；修订号只随真实变化增加；一批修改只提交一次',t=>{
    const f=fixture(t),store=f.make(),text=store.getItem('syncDoc'),commits=f.control.commits;
    assert.equal(store.setItem('syncDoc',text),false);assert.equal(f.control.commits,commits);assert.equal(store.getRevision('syncDoc'),0);
    const doc=JSON.parse(text);doc.diary.entries.e1.content='新内容';
    store.batch(()=>{store.setItem('syncDoc',JSON.stringify(doc));store.setItem('calendarTables','{}');store.batch(()=>store.setItem('customTags','[]'));});
    assert.equal(f.control.commits,commits+1);assert.equal(store.getRevision('syncDoc'),1);assert.equal(JSON.parse(f.read().syncDoc).diary.entries.e1.content,'新内容');
    assert.equal(store.removeItem('missing'),false);assert.equal(f.control.commits,commits+1);
    assert.equal(store.removeItem('customTags'),true);assert.equal(f.make().getItem('customTags'),null);
});

test('写入失败时数据库保持原样，同样的保存再试一次即可成功',t=>{
    const f=fixture(t),store=f.make(),original=f.rows(),doc=JSON.parse(store.getItem('syncDoc'));
    doc.diary.entries.e1.content='新内容';doc.diary.entries.added={id:'added',content:'新增'};delete doc.diary.entries.e3;
    f.control.reject=true;
    assert.throws(()=>store.setItem('syncDoc',JSON.stringify(doc)),/disk failure/);
    assert.deepEqual(f.rows(),original,'失败的事务整体回滚，库里一行都没变');
    assert.deepEqual(f.names().filter(name=>name.startsWith('chronicle.db')),['chronicle.db'],'不留日志或临时文件');
    f.control.reject=false;
    assert.equal(store.setItem('syncDoc',JSON.stringify(doc)),false,'内存里已经是这份内容');
    assert.deepEqual(JSON.parse(f.read().syncDoc),doc,'重试时把上次没写成的补上');assert.equal(store.getRevision('syncDoc'),1);
});

test('日历事务：几项一起成功才对外可见；失败时内存与修订号不变，重启后可重试',t=>{
    const doc=sampleDoc(),f=fixture(t,{syncDoc:JSON.stringify(doc),calendarTables:'{"a":{"name":"旧"}}',privateArchive:'untouched'}),store=f.make();
    const nextDoc=JSON.parse(JSON.stringify(doc));nextDoc.tables.a.days['2026-3-1']={text:'事务里的格子',updatedAt:5};const values={syncDoc:JSON.stringify(nextDoc),calendarTables:'{"a":{"name":"新"}}'};
    f.control.reject=true;
    assert.throws(()=>store.setItemsAtomic(values),/disk failure/);
    assert.deepEqual(JSON.parse(store.getItem('syncDoc')),doc);assert.equal(store.getItem('calendarTables'),'{"a":{"name":"旧"}}');assert.equal(store.getRevision('syncDoc'),0);
    assert.deepEqual(JSON.parse(f.read().syncDoc),doc);assert.equal(f.make().getItem('calendarTables'),'{"a":{"name":"旧"}}');
    f.control.reject=false;
    assert.equal(store.setItemsAtomic(values),true);assert.equal(store.setItemsAtomic(values),false);
    const reopened=f.make();assert.deepEqual(JSON.parse(reopened.getItem('syncDoc')),nextDoc);assert.equal(reopened.getItem('calendarTables'),'{"a":{"name":"新"}}');
    assert.equal(store.getRevision('syncDoc'),1);assert.equal(store.getRevision('calendarTables'),1);assert.equal(f.read().privateArchive,'untouched');
    assert.throws(()=>store.setItemsAtomic({activeWorkspace:'journal'}),/只接受业务数据/);
    assert.throws(()=>store.batch(()=>store.setItemsAtomic(values)),/不能在其他本机保存事务中/);
});

test('日历事务会带上之前没写成的其他项；界面偏好的待写内容不受影响',t=>{
    const f=fixture(t),store=f.make();f.control.reject=true;
    assert.throws(()=>store.setItem('chronicleDiaryDrafts','pending-draft'),/disk failure/);
    f.control.reject=false;store.setItem('activeWorkspace','journal');
    store.setItemsAtomic({calendarTables:'{"t":{"name":"x"}}'});
    assert.equal(f.read().chronicleDiaryDrafts,'pending-draft');assert.equal(f.make().getItem('activeWorkspace'),'journal');
});

test('日记草稿是数据库里的一小行：自动保存不动大文档；2.41.0 的草稿小文件在导入时并入',t=>{
    const f=fixture(t,{syncDoc:JSON.stringify(sampleDoc()),chronicleDiaryDrafts:'{"old":1}'});
    fs.writeFileSync(path.join(f.directory,'local-drafts.json'),JSON.stringify({chronicleDiaryDrafts:'{"d1":{"body":"小文件里更新的草稿"}}'}));
    const store=f.make();
    assert.equal(store.getItem('chronicleDiaryDrafts'),'{"d1":{"body":"小文件里更新的草稿"}}','小文件里的草稿更新，以它为准');
    assert.ok(f.names().includes('local-drafts.before-sqlite.json')&&!f.names().includes('local-drafts.json'));
    const before=f.rows();f.control.statements.length=0;
    store.setItem('chronicleDiaryDrafts','{"d1":{"body":"继续输入"}}');
    assert.deepEqual(f.control.statements,['INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value']);
    assert.deepEqual(f.rows().records,before.records);assert.equal(f.make().getItem('chronicleDiaryDrafts'),'{"d1":{"body":"继续输入"}}');
    store.removeItem('chronicleDiaryDrafts');assert.equal(Object.hasOwn(f.read(),'chronicleDiaryDrafts'),false);
});

test('损坏的旧文件：不导入、不覆盖、不生成数据库',t=>{
    const f=fixture(t,'broken{');assert.throws(f.make,SyntaxError);
    assert.equal(fs.readFileSync(f.file,'utf8'),'broken{');assert.deepEqual(f.names(),['calendar_storage.json']);
    const list=fixture(t,'[1,2]');assert.throws(list.make,/格式无效/);assert.deepEqual(list.names(),['calendar_storage.json']);
});

test('导入中途失败：旧文件原封不动、不留半成品，下次启动重试成功',t=>{
    const f=fixture(t),source=fs.readFileSync(f.file);
    f.control.reject=true;assert.throws(f.make,/disk failure/);
    assert.deepEqual(f.names(),['calendar_storage.json']);assert.deepEqual(fs.readFileSync(f.file),source);
    f.control.reject=false;const store=f.make();
    assert.deepEqual(JSON.parse(store.getItem('syncDoc')),JSON.parse(JSON.parse(source).syncDoc));assert.deepEqual(f.names(),['calendar_storage.before-sqlite.json','chronicle.db','ui-preferences.json']);
});

test('导入完成但旧文件改名没成（中断或被占用）：照常可用，下次启动认出它并改名留存，数据以数据库为准',t=>{
    const f=fixture(t),source=fs.readFileSync(f.file);let block=true;
    const guarded={...fs,renameSync(from,to){if(block&&String(to).includes('before-sqlite')){const error=new Error('simulated lock');error.code='ENOSPC';throw error;}return fs.renameSync(from,to);}};
    const first=Storage.create({fs:guarded,dataFile:f.file,sqlite});
    assert.deepEqual(JSON.parse(first.getItem('syncDoc')),JSON.parse(JSON.parse(source).syncDoc),'改名失败不影响这次启动');
    first.setItem('customTags','["改名失败后保存的"]');first.close();
    assert.deepEqual(f.names().filter(name=>name.startsWith('calendar_storage')),['calendar_storage.json']);
    block=false;const store=f.make();
    assert.deepEqual(f.names().filter(name=>name.startsWith('calendar_storage')),['calendar_storage.before-sqlite.json'],'认出是已导入的那份旧文件');
    assert.equal(store.getItem('customTags'),'["改名失败后保存的"]','不会把旧文件再导入一遍盖掉新数据');
    assert.deepEqual(fs.readFileSync(path.join(f.directory,'calendar_storage.before-sqlite.json')),source);
});
test('文件被短暂占用时改名会重试（Windows 上杀毒、索引程序常见）',t=>{
    const f=fixture(t);let failures=3;
    const flaky={...fs,renameSync(from,to){if(String(to).endsWith('chronicle.db')&&failures-->0){const error=new Error('simulated sharing violation');error.code='EBUSY';throw error;}return fs.renameSync(from,to);}};
    const store=Storage.create({fs:flaky,dataFile:f.file,sqlite});
    assert.equal(failures,-1);assert.ok(store.getItem('syncDoc'));store.close();assert.ok(f.names().includes('chronicle.db'));
});
test('数据库已在使用时放进来的 JSON 文件不合并、不删除，改名为“未导入”',t=>{
    const f=fixture(t),store=f.make();store.setItem('customTags','["数据库里的"]');store.close();
    fs.writeFileSync(f.file,JSON.stringify({syncDoc:'{}',customTags:'["后来放进来的"]'}));
    const reopened=f.make();
    assert.equal(reopened.getItem('customTags'),'["数据库里的"]');
    assert.ok(f.names().includes('calendar_storage.not-imported.json'));assert.equal(fs.existsSync(f.file),false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory,'calendar_storage.not-imported.json'),'utf8')).customTags,'["后来放进来的"]');
});

test('全新安装：没有旧文件也能用；不是 JSON 的内容原样保存',t=>{
    const f=fixture(t,null),store=f.make();
    assert.equal(store.getItem('syncDoc'),null);assert.equal(store.setItem('syncDoc','not json'),true);assert.equal(f.make().getItem('syncDoc'),'not json');
    const doc=sampleDoc(2);store.setItem('syncDoc',JSON.stringify(doc));
    const rows=f.rows();assert.equal(rows.kv.some(row=>row.key==='syncDoc'),false,'换成文档后不再留文本行');assert.ok(rows.records.length>0);
    store.setItem('syncDoc','again not json');assert.equal(f.rows().records.length,0);assert.equal(f.make().getItem('syncDoc'),'again not json');
    store.removeItem('syncDoc');assert.equal(f.make().getItem('syncDoc'),null);
    assert.throws(()=>Storage.readFile(fs,path.join(f.directory,'missing','calendar_storage.json')),/ENOENT/);
});

test('由更新版本创建的数据库拒绝打开，不改动它',t=>{
    const f=fixture(t),store=f.make();store.close();
    const db=new sqlite.DatabaseSync(f.database);db.prepare("UPDATE meta SET value='99' WHERE key='schema'").run();db.close();
    const bytes=fs.readFileSync(f.database);
    assert.throws(f.make,/更新版本/);assert.throws(()=>f.read(),/更新版本/);assert.deepEqual(fs.readFileSync(f.database),bytes);
});

test('拆分规则升级后：旧规则写的库照常读出，并在下一次保存时按新规则写回',t=>{
    const f=fixture(t),store=f.make(),doc=JSON.parse(store.getItem('syncDoc'));store.close();
    const db=new sqlite.DatabaseSync(f.database);
    // 模拟旧规则：整份文档都在根里，没有拆行。
    db.exec('DELETE FROM doc_records');db.prepare("UPDATE doc_roots SET value=?,layout=0 WHERE doc='syncDoc'").run(JSON.stringify(doc));db.close();
    const upgraded=f.make();
    assert.deepEqual(JSON.parse(upgraded.getItem('syncDoc')),doc);
    const rows=f.rows();assert.equal(rows.roots.find(row=>row.doc==='syncDoc').layout,Records.LAYOUT_VERSION);
    assert.equal(rows.records.filter(row=>row.path.startsWith('["diary","entries"')).length,Object.keys(doc.diary.entries).length);
    assert.deepEqual(JSON.parse(f.make().getItem('syncDoc')),doc);
});

test('导出工具：只读地导出成旧版 JSON 形状，不写进数据目录、不覆盖已有文件',t=>{
    const {exportStorage}=require('./export-storage'),f=fixture(t),store=f.make();store.setItem('customTags','["导出"]');
    const outside=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-export-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));
    const bytes=fs.readFileSync(f.database),target=path.join(outside,'snapshot.json'),result=exportStorage(f.directory,target);
    const snapshot=JSON.parse(fs.readFileSync(target,'utf8'));
    assert.equal(snapshot.customTags,'["导出"]');assert.deepEqual(JSON.parse(snapshot.syncDoc),JSON.parse(store.getItem('syncDoc')));assert.equal(result.keys,Object.keys(snapshot).length);
    assert.deepEqual(fs.readFileSync(f.database),bytes,'导出不改动数据库');
    assert.throws(()=>exportStorage(f.directory,target),/已存在/);assert.throws(()=>exportStorage(f.directory,path.join(f.directory,'inside.json')),/不能放在数据目录/);
    // 导出的文件可以作为旧版数据文件再导入，内容一致。
    const again=fixture(t,null);fs.copyFileSync(target,again.file);assert.deepEqual(JSON.parse(again.make().getItem('syncDoc')),JSON.parse(store.getItem('syncDoc')));
});
