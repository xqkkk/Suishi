'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const Model=require('../shared/sync-model');
const source=fs.readFileSync(path.join(__dirname,'../shared/sync-engine.js'),'utf8');
const clone=value=>JSON.parse(JSON.stringify(value)),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};}
function baseDoc(){return Model.docFromLegacy({table:{name:'Synthetic',data:{},todoData:{},todos:[]}},[],100);}
function harness(t,options={}){
 const ops={merge:0,normalize:0,stringify:0,purge:0,legacy:0,json:0,parse:0,load:0,read:0,save:0,write:0,apply:0,worker:0,list:0,get:0,put:0,ensure:0},statuses=[],network=[];
 const wrapped={...Model};for(const[name,key]of[['mergeDocs','merge'],['normalizeDoc','normalize'],['stableStringify','stringify'],['purgeTombstones','purge'],['docToLegacy','legacy']])wrapped[name]=(...args)=>{ops[key]++;return Model[name](...args);};
 const context=vm.createContext({CalendarSyncModel:wrapped,crypto:crypto.webcrypto,TextEncoder,TextDecoder,Uint8Array,Date,setTimeout,clearTimeout,module:{exports:{}},
  JSON:{parse(...args){ops.parse++;return JSON.parse(...args);},stringify(...args){ops.json++;return JSON.stringify(...args);}}});vm.runInContext(source,context);const Engine=context.module.exports;
 const state={doc:clone(options.doc||baseDoc()),revision:0,files:new Map(),counter:0,beforeList:null,beforeGet:null,beforePut:null,beforeWorker:null,afterWorker:null};
 state.legacy=Model.docToLegacy(state.doc);
 function remote(name,doc){const etag='v'+(++state.counter);state.files.set(name,{etag,content:JSON.stringify({doc})});return etag;}
 if(options.own!==false)remote('device-local.json',state.doc);
 const client={ensureFolder:async()=>{ops.ensure++;network.push(['ensure']);},list:async()=>{ops.list++;network.push(['list']);if(state.beforeList)await state.beforeList();return[...state.files].map(([name,file])=>({name,etag:file.etag,size:file.content.length}));},
  get:async(name,etag)=>{ops.get++;network.push(['get',name,etag]);if(state.beforeGet){const custom=await state.beforeGet(name,etag);if(custom)return custom;}const file=state.files.get(name);if(!file)return{status:404};if(etag===file.etag)return{status:304,etag};return{status:200,...file};},
  put:async(name,content)=>{ops.put++;network.push(['put',name]);if(state.beforePut)await state.beforePut(name,content);const etag='v'+(++state.counter);state.files.set(name,{etag,content});return{etag};}};
 let engine;
 const config={deviceId:'local',webdav:client,activeInterval:60000,idleInterval:120000,pushDebounceMs:20,resumeThrottleMs:30000,
  getLocalRevision:()=>state.revision,loadLocalDoc:()=>{ops.load++;return clone(state.doc);},readLegacy:()=>{ops.read++;return clone(state.legacy);},
  saveLocalDoc:doc=>{ops.save++;state.doc=clone(doc);},writeLegacy:legacy=>{ops.write++;state.legacy=clone(legacy);},
  reconcileAsync:async request=>{ops.worker++;if(state.beforeWorker)await state.beforeWorker(request);const result=await Engine.reconcileDocs(request);if(state.afterWorker)await state.afterWorker(result);return result;},
  onStatus:status=>statuses.push(clone(status))};
 if(options.atomic)config.applyLocalState=meta=>{ops.apply++;assert.equal(meta.source,'sync');assert.deepEqual(JSON.parse(meta.serializedDoc),JSON.parse(JSON.stringify(meta.doc)));state.doc=clone(meta.doc);state.legacy=clone(meta.legacy);state.revision++;engine.notifyLocalChange();};
 if(options.legacy)delete config.getLocalRevision;
 Object.assign(config,options.config||{});engine=Engine.create(config);t.after(()=>engine.stop());
 function edit(id,text){Model.saveDiaryEntry(state.doc,{id,date:'2026-10-2',title:id,content:text});state.revision++;}
 function reset(){for(const key of Object.keys(ops))ops[key]=0;statuses.length=network.length=0;}
 return{engine,Engine,state,ops,statuses,network,remote,edit,reset,config};
}
test('冷启动先PROPFIND且检查own file，相同文档不PUT不回写',async t=>{
 const h=harness(t);await h.engine.start();assert.equal(h.network[0][0],'list');assert.equal(h.ops.ensure,0);assert.equal(h.ops.get,1);assert.equal(h.ops.put,0);assert.equal(h.ops.save,0);assert.equal(h.ops.write,0);assert.equal(h.engine.status().state,'ok');
});
test('无dirty且ETag不变：manual/resume均零merge序列化保存重绘，恢复事件节流',async t=>{
 const h=harness(t);await h.engine.start();h.reset();await h.engine.syncNow();
 assert.equal(h.ops.list,1);for(const key of Object.keys(h.ops).filter(k=>k!=='list'))assert.equal(h.ops[key],0,key);
 assert.deepEqual(h.statuses.map(s=>s.state),['checking','ok']);
 h.reset();await Promise.all([h.engine.requestProbe('resume'),h.engine.requestProbe('resume')]);assert.equal(h.ops.list,0);assert.equal(h.ops.worker,0);
});
test('own云端文件比本机新时恢复且不覆盖云文件；任一副本已包含合并态不重复PUT',async t=>{
 const h=harness(t,{atomic:true}),newer=clone(h.state.doc);Model.saveDiaryEntry(newer,{id:'remote',date:'2026-10-2',title:'Remote',content:'Recovered'});h.remote('device-local.json',newer);
 await h.engine.start();assert.equal(h.state.doc.diary.entries.remote.content,'Recovered');assert.equal(h.ops.put,0);assert.equal(h.ops.apply,1);assert.equal(h.ops.save+h.ops.write,0);
 h.reset();await h.engine.syncNow();assert.equal(h.ops.worker+h.ops.put+h.ops.apply,0,'自身原子回写不应再次置dirty');
});
test('新设备只建own文件；删掉own后重建但不重合并大文档',async t=>{
 const h=harness(t,{own:false});await h.engine.start();assert.equal(h.network[0][0],'list');assert.equal(h.ops.ensure,1);assert.equal(h.ops.put,1);
 h.state.files.delete('device-local.json');h.reset();await h.engine.syncNow();assert.equal(h.ops.put,1);assert.equal(h.ops.worker+h.ops.merge+h.ops.stringify,0);assert.ok(h.state.files.has('device-local.json'));
});
test('远端ETag只变化的文件conditional GET，内容相同仍不保存不上传',async t=>{
 const h=harness(t);h.remote('device-other.json',h.state.doc);await h.engine.start();const prior=h.state.files.get('device-other.json').etag;h.remote('device-other.json',h.state.doc);h.reset();await h.engine.syncNow();
 assert.equal(h.ops.get,1);assert.deepEqual(h.network.find(x=>x[0]==='get'),['get','device-other.json',prior]);assert.equal(h.ops.put+h.ops.save+h.ops.write,0);assert.equal(h.ops.worker,1);
});
test('本地通知只是标记dirty并去抖，真实改动一次合并一次PUT',async t=>{
 const h=harness(t);await h.engine.start();h.reset();h.edit('local-note','First');h.engine.notifyLocalChange();h.edit('local-note','Second');h.engine.notifyLocalChange();
 assert.equal(h.ops.worker+h.ops.merge+h.ops.stringify+h.ops.save,0);await wait(80);assert.equal(h.ops.put,1);assert.equal(JSON.parse(h.state.files.get('device-local.json').content).doc.diary.entries['local-note'].content,'Second');
 h.reset();await h.engine.syncNow();assert.equal(h.ops.worker+h.ops.put+h.ops.save,0);
});
test('Worker合并期间新本地修改使旧结果失效，重试同时保留远端新增',async t=>{
 const h=harness(t,{atomic:true});await h.engine.start();const remote=clone(h.state.doc);Model.saveDiaryEntry(remote,{id:'remote',date:'2026-10-2',title:'Remote',content:'Remote body'});h.remote('device-other.json',remote);
 const started=deferred(),release=deferred();let once=true;h.state.afterWorker=async()=>{if(once){once=false;started.resolve();await release.promise;}};
 const promise=h.engine.syncNow();await started.promise;h.edit('local','During worker');h.engine.notifyLocalChange();release.resolve();await promise;
 assert.equal(h.state.doc.diary.entries.remote.content,'Remote body');assert.equal(h.state.doc.diary.entries.local.content,'During worker');assert.equal(h.ops.apply,1);assert.ok(h.ops.worker>=3);
});
test('PUT在途编辑只排队下一版，没有并行同设备PUT',async t=>{
 const h=harness(t);await h.engine.start();const started=deferred(),release=deferred();let first=true,active=0,max=0;
 h.state.beforePut=async()=>{active++;max=Math.max(max,active);if(first){first=false;started.resolve();await release.promise;}active--;};
 h.edit('local','Version 1');const sync=h.engine.syncNow();await started.promise;h.edit('local','Version 2');h.engine.notifyLocalChange();await wait(40);assert.equal(max,1);release.resolve();await sync;
 assert.equal(JSON.parse(h.state.files.get('device-local.json').content).doc.diary.entries.local.content,'Version 2');assert.equal(max,1);
});
test('部分GET失败后已获取的快照保留，下一轮可完成且不丢远端条目',async t=>{
 const h=harness(t);await h.engine.start();const a=clone(h.state.doc),b=clone(h.state.doc);Model.saveDiaryEntry(a,{id:'a',date:'2026-10-2',title:'A',content:'A'});Model.saveDiaryEntry(b,{id:'b',date:'2026-10-2',title:'B',content:'B'});h.remote('device-a.json',a);h.remote('device-b.json',b);
 h.state.beforeGet=async name=>{if(name==='device-b.json')throw new Error('Synthetic failed GET');};await h.engine.syncNow();assert.equal(h.engine.status().state,'error');h.state.beforeGet=null;h.reset();await h.engine.syncNow();
 assert.ok(h.state.doc.diary.entries.a&&h.state.doc.diary.entries.b);assert.equal(h.ops.get,1,'已有pending snapshot无需重新下载');
});
test('stop使在途Worker结果不可落盘，重启后再接收',async t=>{
 const h=harness(t);await h.engine.start();const remote=clone(h.state.doc);Model.saveDiaryEntry(remote,{id:'remote',date:'2026-10-2',title:'R',content:'Pending'});h.remote('device-other.json',remote);
 const started=deferred(),release=deferred();let once=true;h.state.afterWorker=async()=>{if(once){once=false;started.resolve();await release.promise;}};
 const sync=h.engine.syncNow();await started.promise;h.engine.stop();release.resolve();await sync;assert.equal(h.state.doc.diary.entries.remote,undefined);assert.equal(h.engine.status().state,'idle');await h.engine.start();assert.equal(h.state.doc.diary.entries.remote.content,'Pending');
});
test('未提供revision的旧adapter仍识别不通知的持久化改动及同步离线capture',async t=>{
 const h=harness(t,{legacy:true});await h.engine.start();Model.saveDiaryEntry(h.state.doc,{id:'no-notify',date:'2026-10-2',title:'N',content:'Persisted directly'});await h.engine.syncNow();assert.equal(JSON.parse(h.state.files.get('device-local.json').content).doc.diary.entries['no-notify'].content,'Persisted directly');
 h.state.legacy.tables.table.data['2026-10-2']={text:'Offline legacy',tags:[],color:''};h.engine.notifyLocalChange();assert.equal(h.state.doc.tables.table.days['2026-10-2'].text,'Offline legacy');
});
test('默认worker接口输出SHA256、可直接持久化字符串和统一上传payload',async t=>{
 const h=harness(t);const result=await h.Engine.reconcileDocs({localDocs:[h.state.doc],legacy:h.state.legacy,remoteDocs:[],deviceId:'test',now:123,purgeTombstones:false});
 assert.match(result.fingerprint,/^[a-f0-9]{64}$/);assert.equal(crypto.createHash('sha256').update(result.serializedDoc).digest('hex'),result.fingerprint);assert.deepEqual(JSON.parse(result.payload).doc,JSON.parse(result.serializedDoc));assert.equal(JSON.parse(result.payload).writtenAt,123);assert.equal(result.changed,false);
});
test('legacy使用通知时捕获的时间，不因等待worker而压过较晚远端编辑',async t=>{
 const h=harness(t),doc=baseDoc();doc.tables.table.days['2026-10-2']={text:'Old',color:'',tags:[],updatedAt:100};
 const legacy=Model.docToLegacy(doc);legacy.tables.table.data['2026-10-2'].text='Local at 200';
 const remote=clone(doc);remote.tables.table.days['2026-10-2']={text:'Remote at 300',color:'',tags:[],updatedAt:300};
 const result=await h.Engine.reconcileDocs({localDocs:[doc],legacy,remoteDocs:[remote],remoteNames:['device-other.json'],localChangeTimestamp:200,now:999999,purgeTombstones:false,deviceId:'local'});
 assert.equal(result.doc.tables.table.days['2026-10-2'].text,'Remote at 300');assert.equal(result.doc.tables.table.days['2026-10-2'].updatedAt,300);
});
test('延迟worker重试：本地改X、远端改Y，旧UI的Y不能覆盖已获取的新Y',async t=>{
 const initial=baseDoc();initial.tables.table.days.X={text:'Old X',color:'',tags:[],updatedAt:100};initial.tables.table.days.Y={text:'Old Y',color:'',tags:[],updatedAt:100};
 const h=harness(t,{doc:initial,atomic:true});await h.engine.start();
 const remote=clone(h.state.doc);remote.tables.table.days.Y={text:'Remote new Y',color:'',tags:[],updatedAt:Model.nextTimestamp()};h.remote('device-other.json',remote);
 h.state.legacy.tables.table.data.X={text:'Local first X',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();
 const started=deferred(),release=deferred();let once=true;const requests=[];
 h.state.afterWorker=async()=>{if(once){once=false;started.resolve();await release.promise;}};h.state.beforeWorker=async request=>{requests.push({time:request.localChangeTimestamp,baseY:request.localDocs[0].tables.table.days.Y.text});};
 const sync=h.engine.syncNow();await started.promise;h.state.legacy.tables.table.data.X.text='Local latest X';h.state.revision++;h.engine.notifyLocalChange();release.resolve();await sync;
 assert.equal(h.state.doc.tables.table.days.X.text,'Local latest X');assert.equal(h.state.doc.tables.table.days.Y.text,'Remote new Y');
 assert.equal(h.state.legacy.tables.table.data.Y.text,'Remote new Y');assert.ok(requests.length>=2);assert.equal(requests[1].baseY,'Old Y');assert.ok(requests[1].time>=requests[0].time);
});
test('GET正文保持原string直到worker，损坏JSON不空化或上传且本地dirty仍落盘',async t=>{
 const h=harness(t);h.state.beforeWorker=async request=>{assert.equal(h.ops.parse,0,'RPC前不得在UI解析GET大JSON');assert.equal(typeof request.remoteDocs[0],'string');};await h.engine.start();
 h.state.beforeWorker=null;h.reset();h.state.files.set('device-broken.json',{etag:'broken',content:'PRIVATE_SYNTHETIC_BODY not JSON'});
 h.state.legacy.tables.table.data.X={text:'Keep local edit',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();await h.engine.syncNow();
 assert.equal(h.engine.status().state,'error');assert.ok(!h.engine.status().lastError.includes('PRIVATE_SYNTHETIC_BODY'));assert.equal(h.ops.put,0);assert.equal(h.state.doc.tables.table.days.X.text,'Keep local edit');
});
test('离线probe失败也后台保存本地canonical并清持久化pending时间，不PUT',async t=>{
 const timestamps=[],h=harness(t,{atomic:true,config:{onLocalChangeTimestamp:value=>timestamps.push(value)}});await h.engine.start();h.reset();
 h.state.beforeList=async()=>{throw new Error('Synthetic offline');};h.state.legacy.tables.table.data.X={text:'Offline saved',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();const captured=timestamps.at(-1);
 assert.ok(captured>0);assert.equal(h.ops.worker+h.ops.apply,0);await h.engine.syncNow();assert.equal(h.state.doc.tables.table.days.X.text,'Offline saved');assert.equal(h.state.doc.tables.table.days.X.updatedAt,captured);
 assert.equal(h.ops.put,0);assert.equal(h.ops.apply,1);assert.equal(h.engine.status().state,'error');assert.equal(timestamps.at(-1),0);
});
test('重启恢复pending时刻，不把较早本地改动重新标为当前时间',async t=>{
 const doc=baseDoc();doc.tables.table.days.X={text:'Original',color:'',tags:[],updatedAt:100};const stamps=[];
 const h=harness(t,{doc,config:{initialLocalChangeTimestamp:200,onLocalChangeTimestamp:value=>stamps.push(value)}});
 h.state.legacy.tables.table.data.X.text='Pending local at 200';const remote=clone(doc);remote.tables.table.days.X={text:'Remote later at 300',color:'',tags:[],updatedAt:300};h.remote('device-other.json',remote);
 await h.engine.start();assert.equal(h.state.doc.tables.table.days.X.text,'Remote later at 300');assert.equal(h.state.doc.tables.table.days.X.updatedAt,300);assert.equal(stamps.at(-1),0);
});
test('异步落盘期间的新dirty不能被旧ack清掉，最后写入最新版本',async t=>{
 const stamps=[],h=harness(t,{atomic:true,config:{onLocalChangeTimestamp:value=>stamps.push(value)}});await h.engine.start();
 const started=deferred(),release=deferred();let first=true;
 h.config.applyLocalState=async meta=>{h.ops.apply++;h.state.doc=clone(meta.doc);h.state.legacy=clone(meta.legacy);h.state.revision++;h.engine.notifyLocalChange();if(first){first=false;started.resolve();await release.promise;}};
 h.state.legacy.tables.table.data.X={text:'First',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();const sync=h.engine.syncNow();await started.promise;
 h.state.legacy.tables.table.data.X.text='During disk write';h.state.revision++;h.engine.notifyLocalChange();const latest=stamps.at(-1);assert.ok(latest>0);assert.ok(!stamps.includes(0));release.resolve();await sync;
 assert.equal(h.state.doc.tables.table.days.X.text,'During disk write');assert.equal(stamps.filter(value=>value===0).length,1);assert.equal(stamps.at(-1),0);
});
test('setPolicy即时改节奏保留ETag缓存与pending编辑，不重启或下载own file',async t=>{
 const h=harness(t);await h.engine.start();h.reset();
 const policy=h.engine.setPolicy({activeInterval:90000,idleInterval:240000,pushDebounceMs:5});assert.deepEqual(clone(policy),{activeInterval:90000,idleInterval:240000,pushDebounceMs:5});assert.equal(h.ops.list+h.ops.worker,0);await h.engine.syncNow();assert.equal(h.ops.get+h.ops.worker,0);
 h.edit('queued','Queued change');h.engine.notifyLocalChange();h.engine.setPolicy({pushDebounceMs:1});await wait(60);assert.equal(h.ops.put,1);assert.equal(JSON.parse(h.state.files.get('device-local.json').content).doc.diary.entries.queued.content,'Queued change');
});
test('section指纹区分日记与待办，local/remote/own均支持原JSON字符串',async t=>{
 const h=harness(t);const a=await h.Engine.reconcileDocs({localDocs:[JSON.stringify(h.state.doc)],deviceId:'local'});
 const changed=clone(h.state.doc);Model.saveDiaryEntry(changed,{id:'note',date:'2026-10-2',title:'N',content:'Body'});
 const b=await h.Engine.reconcileDocs({localDocs:[JSON.stringify(h.state.doc)],remoteDocs:[JSON.stringify({doc:changed})],remoteNames:['device-local.json'],ownRemoteDoc:JSON.stringify({doc:changed}),deviceId:'local',baseFingerprint:a.fingerprint});
 assert.notEqual(a.sectionFingerprints.diary,b.sectionFingerprints.diary);assert.equal(a.sectionFingerprints.tables,b.sectionFingerprints.tables);assert.equal(a.sectionFingerprints.tags,b.sectionFingerprints.tags);assert.equal(b.ownFingerprint,b.fingerprint);
});
test('逐项ledger保留早改X和晚改Z各自时间，较晚远端X仍胜出',async t=>{
 const initial=baseDoc();initial.tables.table.days.X={text:'Old X',color:'',tags:[],updatedAt:100};
 const pending=[],h=harness(t,{doc:initial,config:{pushDebounceMs:60000,onLocalChangeTimestamp:(ts,meta)=>pending.push({ts,...clone(meta)})}});await h.engine.start();
 h.state.legacy.tables.table.data.X.text='Earlier local X';h.state.revision++;h.engine.notifyLocalChange();const early=pending.at(-1).ts;
 const remote=clone(initial),remoteTime=Model.nextTimestamp();remote.tables.table.days.X.text='Later remote X';remote.tables.table.days.X.updatedAt=remoteTime;h.remote('device-other.json',remote);
 h.state.legacy.tables.table.data.Z={text:'Latest local Z',tags:[],color:''};h.state.revision++;h.engine.notifyLocalChange();const late=pending.at(-1).ts;
 assert.ok(early<remoteTime&&remoteTime<late);assert.equal(pending.at(-1).legacyChanges.find(v=>v.path.at(-1)==='X').timestamp,early);
 await h.engine.syncNow();assert.equal(h.state.doc.tables.table.days.X.text,'Later remote X');assert.equal(h.state.doc.tables.table.days.Z.text,'Latest local Z');assert.equal(h.state.doc.tables.table.days.Z.updatedAt,late);
 assert.deepEqual(pending.at(-1),{ts:0,legacyChanges:[]});
});
test('显式undo回原值仍是新操作，跨重启ledger保留undo和逐项时间',async t=>{
 const initial=baseDoc();initial.tables.table.days.X={text:'Original',color:'',tags:[],updatedAt:100};
 let saved;const h=harness(t,{doc:initial,config:{pushDebounceMs:60000,onLocalChangeTimestamp:(ts,meta)=>{saved={ts,...clone(meta)};}}});await h.engine.start();
 h.state.legacy.tables.table.data.X.text='Temporary';h.state.revision++;h.engine.notifyLocalChange();const remote=clone(initial);remote.tables.table.days.X={text:'Concurrent',color:'',tags:[],updatedAt:Model.nextTimestamp()};
 h.state.legacy.tables.table.data.X.text='Original';h.state.revision++;h.engine.notifyLocalChange();const undoTime=saved.ts,snapshot=clone(saved),legacy=clone(h.state.legacy);h.engine.stop();
 const restarted=harness(t,{doc:initial,config:{initialLocalChangeTimestamp:snapshot.ts,initialLegacyChanges:snapshot.legacyChanges}});restarted.state.legacy=legacy;restarted.remote('device-other.json',remote);await restarted.engine.start();
 assert.equal(restarted.state.doc.tables.table.days.X.text,'Original');assert.equal(restarted.state.doc.tables.table.days.X.updatedAt,undoTime);assert.equal(JSON.parse(restarted.state.files.get('device-local.json').content).doc.tables.table.days.X.text,'Original');
});
test('ledger删除/归档/带日待办与标签独立持久且不包含日记正文',async t=>{
 const initial=baseDoc();initial.tables.table.todos.a={text:'Remove',done:false,urgent:false,important:false,createdAt:2,order:0,updatedAt:100};Model.saveDiaryEntry(initial,{id:'secret',date:'2026-10-2',content:'DO_NOT_PERSIST_IN_SMALL_PREFS'});
 let saved;const h=harness(t,{doc:initial,config:{onLocalChangeTimestamp:(ts,meta)=>{saved={ts,...clone(meta)};},pushDebounceMs:60000}});await h.engine.start();
 h.state.legacy.tables.table.todos=[];h.state.legacy.tables.table.archived=true;h.state.legacy.tables.table.todoData.D=[{id:'daily',text:'Day task',done:false,createdAt:3}];h.state.legacy.customTags=['New tag'];h.state.revision++;h.engine.notifyLocalChange();
 assert.equal(saved.legacyChanges.find(v=>v.path.join('/')==='tables/table/todos/a').value,null);assert.ok(!JSON.stringify(saved).includes('DO_NOT_PERSIST'));await h.engine.flushLocal();
 assert.equal(h.state.doc.tables.table.todos.a.deleted,true);assert.equal(h.state.doc.tables.table.archive.archived,true);assert.equal(h.state.doc.tables.table.dayTodos.D.daily.text,'Day task');assert.ok(h.state.doc.tags['New tag']);
});
test('异步保存拒绝不ack不PUT，下一次即使指纹相同也重新写盘',async t=>{
 let stamp;const h=harness(t,{config:{pushDebounceMs:60000,onLocalChangeTimestamp:(ts,meta)=>{stamp={ts,...clone(meta)};}}});await h.engine.start();h.reset();
 let reject=true;h.config.applyLocalState=async meta=>{h.ops.apply++;h.state.doc=clone(meta.doc);h.state.legacy=clone(meta.legacy);if(reject)throw new Error('Synthetic disk rejected');};
 h.state.legacy.tables.table.data.X={text:'Must persist',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();await h.engine.syncNow();
 assert.equal(h.engine.status().state,'error');assert.equal(h.ops.apply,1);assert.equal(h.ops.put,0);assert.ok(stamp.ts>0);assert.ok(stamp.legacyChanges.length>0);
 reject=false;await h.engine.syncNow();assert.equal(h.ops.apply,2);assert.equal(h.ops.put,1);assert.equal(h.engine.status().state,'ok');assert.deepEqual(stamp,{ts:0,legacyChanges:[]});assert.equal(h.state.doc.tables.table.days.X.text,'Must persist');
});
test('保存拒绝期间新编辑保持dirty，下次同时保存remoteY及最新localX',async t=>{
 const initial=baseDoc();initial.tables.table.days.Y={text:'Old Y',color:'',tags:[],updatedAt:100};
 const h=harness(t,{doc:initial,config:{pushDebounceMs:60000}});await h.engine.start();const remote=clone(initial);remote.tables.table.days.Y={text:'Remote Y',color:'',tags:[],updatedAt:Model.nextTimestamp()};h.remote('device-other.json',remote);
 const started=deferred(),release=deferred();let reject=true;h.config.applyLocalState=async meta=>{h.ops.apply++;h.state.doc=clone(meta.doc);h.state.legacy=clone(meta.legacy);if(reject){started.resolve();await release.promise;throw new Error('Synthetic disk rejected');}};
 h.state.legacy.tables.table.data.X={text:'First X',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();const sync=h.engine.syncNow();await started.promise;h.state.legacy.tables.table.data.X.text='Latest X';h.state.revision++;h.engine.notifyLocalChange();release.resolve();await sync;
 assert.equal(h.ops.put,0);reject=false;await h.engine.syncNow();assert.equal(h.state.doc.tables.table.days.X.text,'Latest X');assert.equal(h.state.doc.tables.table.days.Y.text,'Remote Y');assert.equal(h.state.legacy.tables.table.data.Y.text,'Remote Y');
});
test('flushLocal离线不联网，导出前包含最新legacy且并发调用不丢改动',async t=>{
 const h=harness(t,{config:{pushDebounceMs:60000}});await h.engine.start();h.reset();h.state.beforeList=async()=>{throw new Error('Should not access network');};
 const started=deferred(),release=deferred();let once=true;h.config.applyLocalState=async meta=>{h.ops.apply++;h.state.doc=clone(meta.doc);h.state.legacy=clone(meta.legacy);if(once){once=false;started.resolve();await release.promise;}};
 h.state.legacy.tables.table.data.X={text:'Initial',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();const first=h.engine.flushLocal();await started.promise;const second=h.engine.flushLocal();h.state.legacy.tables.table.data.X.text='For export';h.state.revision++;h.engine.notifyLocalChange();release.resolve();const [a,b]=await Promise.all([first,second]);
 assert.equal(a.tables.table.days.X.text,'For export');assert.equal(b.tables.table.days.X.text,'For export');assert.equal(h.ops.list+h.ops.get+h.ops.put,0);assert.equal(h.ops.apply,2);
});
test('冷启动分步保存同步抛错后，不把尚未刷新的旧UI远端字段当新修改',async t=>{
 const initial=baseDoc();initial.tables.table.days.Y={text:'Old Y',color:'',tags:[],updatedAt:100};
 const h=harness(t,{doc:initial,config:{initialLocalChangeTimestamp:400,pushDebounceMs:60000}});h.state.legacy.tables.table.data.X={text:'Local X',color:'',tags:[]};
 const remote=clone(initial);remote.tables.table.days.Y={text:'Remote Y',color:'',tags:[],updatedAt:300};h.remote('device-other.json',remote);
 const normalWrite=h.config.writeLegacy;h.config.writeLegacy=()=>{throw new Error('Synthetic synchronous persistence failure');};await h.engine.start();assert.equal(h.ops.put,0);assert.equal(h.engine.status().state,'error');
 h.config.writeLegacy=normalWrite;await h.engine.syncNow();assert.equal(h.state.doc.tables.table.days.X.text,'Local X');assert.equal(h.state.doc.tables.table.days.Y.text,'Remote Y');assert.equal(h.state.legacy.tables.table.data.Y.text,'Remote Y');
});
test('合法constructor/prototype标签逐项同步保留；危险或损坏ledger明确拒绝',async t=>{
 const h=harness(t,{config:{pushDebounceMs:60000}});await h.engine.start();h.state.legacy.customTags=['constructor','prototype','ordinary'];h.state.revision++;h.engine.notifyLocalChange();await h.engine.flushLocal();
 assert.deepEqual(h.state.legacy.customTags,['constructor','prototype','ordinary']);assert.ok(Object.hasOwn(h.state.doc.tags,'constructor'));assert.ok(Object.hasOwn(h.state.doc.tags,'prototype'));
 await assert.rejects(h.Engine.reconcileDocs({localDocs:[baseDoc()],legacy:{tables:{},customTags:[]},legacyChangesComplete:true,legacyChanges:[{path:['tags','__proto__'],value:{order:0},timestamp:200}]}),/格式不正确/);
});
test('fallback异步save拒绝加write同步抛错全部托管，等待两者完成并保留重试',async t=>{
 const h=harness(t,{config:{pushDebounceMs:60000}});await h.engine.start();h.reset();const normalSave=h.config.saveLocalDoc,normalWrite=h.config.writeLegacy;
 h.config.saveLocalDoc=()=>Promise.reject(new Error('Synthetic async save failure'));h.config.writeLegacy=()=>{throw new Error('Synthetic synchronous legacy failure');};
 h.state.legacy.tables.table.data.X={text:'Retry me',color:'',tags:[]};h.state.revision++;h.engine.notifyLocalChange();await assert.rejects(h.engine.flushLocal(),/Synthetic async save failure/);await wait(0);assert.equal(h.ops.put,0);
 h.config.saveLocalDoc=normalSave;h.config.writeLegacy=normalWrite;await h.engine.flushLocal();assert.equal(h.state.doc.tables.table.days.X.text,'Retry me');
});

function linkedFixture(){const J=require('../shared/calendar-journal'),doc=baseDoc();doc.tables.table.days['2026-10-2']={text:'Linked A',color:'blue',tags:[],updatedAt:100};const result=J.setLinked(doc,{tableId:'table',dateKey:'2026-10-2',enabled:true});return{doc,id:result.id};}
function journalProjection(h,id,text){const N=require('../shared/diary-native'),entry=h.state.doc.diary.entries[id];const result=Model.saveDiaryEntry(h.state.doc,{...entry,id,content:N.replaceBody(entry.content,text)});for(const change of result.calendarChanges||[]){const old=h.state.legacy.tables[change.tableId].data[change.dateKey]||{color:'',tags:[]};h.state.legacy.tables[change.tableId].data[change.dateKey]={...old,text:change.text};}h.state.revision++;return result.calendarChanges;}
test('日记派生正文ack只更新小基线，不能把旧颜色升时钟压过较新远端颜色',async t=>{
 const {doc,id}=linkedFixture();let pending;const h=harness(t,{doc,config:{pushDebounceMs:60000,onLocalChangeTimestamp:(ts,meta)=>{pending={ts,...clone(meta)};}}});await h.engine.start();
 const remote=clone(doc);remote.tables.table.days['2026-10-2']={text:'Linked A',color:'red',tags:['远端格标签'],updatedAt:Model.nextTimestamp()};h.remote('device-other.json',remote);
 const changes=journalProjection(h,id,'Linked B');h.reset();assert.equal(h.engine.ackCalendarProjections(changes),1);assert.equal(h.ops.load+h.ops.read+h.ops.worker+h.ops.merge+h.ops.normalize+h.ops.save,0);h.engine.notifyLocalChange();assert.deepEqual(pending.legacyChanges,[]);
 await h.engine.syncNow();assert.equal(h.state.doc.tables.table.days['2026-10-2'].text,'Linked B');assert.equal(h.state.doc.tables.table.days['2026-10-2'].color,'red');assert.deepEqual(h.state.doc.tables.table.days['2026-10-2'].tags,['远端格标签']);
});
test('派生正文ack不抹已有真实pending颜色/标签/正文值及原时间，真实后续undo仍捕获',async t=>{
 const {doc,id}=linkedFixture();let pending;const h=harness(t,{doc,config:{pushDebounceMs:60000,onLocalChangeTimestamp:(ts,meta)=>{pending={ts,...clone(meta)};}}});await h.engine.start();
 h.state.legacy.tables.table.data['2026-10-2']={text:'真实待同步文字',color:'green',tags:['本地真实标签']};h.state.revision++;h.engine.notifyLocalChange();const original=clone(pending.legacyChanges);
 const remote=clone(doc);remote.tables.table.days['2026-10-2']={text:'Linked A',color:'red',tags:['远端较晚标签'],updatedAt:Model.nextTimestamp()};h.remote('device-other.json',remote);
 const changes=journalProjection(h,id,'日记更新B');h.engine.ackCalendarProjections(changes);h.engine.notifyLocalChange();assert.deepEqual(pending.legacyChanges,original);
 await h.engine.syncNow();assert.equal(h.state.doc.tables.table.days['2026-10-2'].color,'red');assert.equal(h.state.doc.tables.table.days['2026-10-2'].text,'日记更新B');
 h.state.legacy.tables.table.data['2026-10-2'].text='Linked A';h.state.revision++;h.engine.notifyLocalChange();assert.equal(pending.legacyChanges.length,1);assert.equal(pending.legacyChanges[0].value.text,'Linked A');assert.ok(pending.legacyChanges[0].timestamp>original[0].timestamp);await h.engine.syncNow();assert.equal(h.state.doc.tables.table.days['2026-10-2'].text,'Linked A');
});
test('冷启动前派生ack不读取大doc或吞dirty，已有持久化pending仍按原时钟恢复',async t=>{
 const {doc,id}=linkedFixture(),remote=clone(doc),first=Model.nextTimestamp(),local=clone(doc);const pending=[{path:['tables','table','days','2026-10-2'],value:{text:'先前真实文本',color:'green',tags:['本地标签']},timestamp:first}];
 remote.tables.table.days['2026-10-2']={text:'Linked A',color:'red',tags:[],updatedAt:Model.nextTimestamp()};
 const h=harness(t,{doc:local,config:{initialLocalChangeTimestamp:first,initialLegacyChanges:pending,pushDebounceMs:60000}});const changes=journalProjection(h,id,'冷启动前日记B');assert.equal(h.engine.ackCalendarProjections(changes),0);assert.equal(h.ops.load+h.ops.read,0);h.remote('device-other.json',remote);h.engine.notifyLocalChange();await h.engine.start();assert.equal(h.state.doc.tables.table.days['2026-10-2'].text,'冷启动前日记B');assert.equal(h.state.doc.tables.table.days['2026-10-2'].color,'red');
});
test('新派生日期格只ack默认text，不吞同时出现的真实颜色和其它待办',async t=>{
 const h=harness(t,{config:{pushDebounceMs:60000}});await h.engine.start();h.state.legacy.tables.table.data.NEW={text:'Derived',color:'green',tags:['Actual tag']};h.state.legacy.tables.table.todos.push({id:'actual-todo',text:'Actual todo',createdAt:1});h.state.revision++;
 assert.equal(h.engine.ackCalendarProjections([{tableId:'table',dateKey:'NEW',text:'Derived'}]),1);h.engine.notifyLocalChange();await h.engine.flushLocal();assert.equal(h.state.doc.tables.table.days.NEW.color,'green');assert.deepEqual(h.state.doc.tables.table.days.NEW.tags,['Actual tag']);assert.equal(h.state.doc.tables.table.todos['actual-todo'].text,'Actual todo');
});
