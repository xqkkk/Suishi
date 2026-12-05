'use strict';
// Synthetic provider responses and in-memory sync only; no files/cloud/auth read.
const {test}=require('node:test'),assert=require('node:assert/strict');
const W=require('../shared/webdav-client'),E=require('../shared/sync-engine'),M=require('../shared/sync-model');
const user='synthetic@example.invalid',pass='synthetic-token',auth='Basic '+Buffer.from(user+':'+pass).toString('base64');
function client(body,status=403,headers={}){return W.create({username:user,password:pass,transport:async()=>({status,headers,body})});}
async function failure(c){try{await c.put('device-synthetic.json','{"doc":{"syntheticOnly":true}}');assert.fail('Synthetic rejection expected');}catch(error){return error;}}
test('403 preserves structured JSON/XML reasons separately, without guessing permission or quota',async()=>{
 for(const[body,code,reason]of [[JSON.stringify({error:{code:'UPLOAD_QUOTA',message:'Upload traffic exhausted'}}),'UPLOAD_QUOTA','Upload traffic exhausted'],['<d:error xmlns:d="DAV:"><d:code>NO_WRITE</d:code><d:message><![CDATA[No write permission]]></d:message></d:error>','NO_WRITE','No write permission']]){const error=await failure(client(body,403,{'x-request-id':'synthetic-request'}));assert.equal(error.httpStatus,403);assert.equal(error.method,'PUT');assert.equal(error.provider.code,code);assert.equal(error.provider.message,reason);assert.equal(error.provider.requestId,'synthetic-request');assert.equal(error.quota,undefined);assert.equal(error.permission,undefined);assert.match(error.message,/HTTP 403/);assert(error.message.includes(reason));}
 const unknown=await failure(client('Forbidden'));assert.equal(unknown.httpStatus,403);assert.equal(unknown.provider.message,'Forbidden');assert(!/quota|流量|权限/.test(unknown.message));
});
test('diagnostics redact credentials, Basic tokens, URL/user info and reflected archive content',async()=>{
 const body=JSON.stringify({code:'FAILURE',message:[user,pass,auth,encodeURIComponent(pass),'https://dav.example.invalid/private/account', 'second@example.invalid'].join(' ')}),error=await failure(client(body));const visible=JSON.stringify({message:error.message,provider:error.provider});
 for(const secret of [user,pass,auth,encodeURIComponent(pass),'https://dav.example.invalid/private/account','second@example.invalid'])assert(!visible.includes(secret),secret);
 const archive=JSON.stringify({doc:{diary:{entry:{content:'SYNTHETIC_BODY_MUST_NOT_BECOME_DIAGNOSTIC'}}}});for(const reflected of [archive,JSON.stringify(archive),encodeURIComponent(archive)]){const echo=await failure(client(JSON.stringify({message:'Provider reflected '+reflected})));assert.equal(echo.provider.message,'');assert(!echo.message.includes('SYNTHETIC_BODY'));}
});
test('malformed, oversized and header-shaped responses cannot dump body/headers into diagnostics',async()=>{
 for(const body of ['{"message":','<html><title>403 Forbidden</title><script>SYNTHETIC_NOT_DIAGNOSTIC</script></html>',JSON.stringify({doc:{diary:{content:'SYNTHETIC_NOT_DIAGNOSTIC'}}}),'["SYNTHETIC_NOT_DIAGNOSTIC"]']){const error=await failure(client(body));assert(!error.message.includes('SYNTHETIC_NOT_DIAGNOSTIC'));assert.equal(error.body,undefined);assert.equal(error.headers,undefined);}
 const error=await failure(client(JSON.stringify({code:'x'.repeat(500),message:'bounded '.repeat(1000)}),403,{'x-request-id':auth,Authorization:auth}));assert(error.provider.message.length<=480);assert(error.provider.code.length<=80);assert.equal(error.provider.requestId,'');
});
test('HTTP401/507 explanations and successful PUT semantics remain compatible',async()=>{
 for(const[status,match]of [[401,/认证失败/],[507,/配额已用尽/]]){const error=await failure(client('',status));assert.match(error.message,match);assert.equal(error.httpStatus,status);}
 const result=await client('',201,{ETag:'"synthetic-success"'}).put('device-synthetic.json','{}');assert.deepEqual(result,{etag:'synthetic-success'});
});
test('lastFailure survives active retry, is isolated from consumers, and clears only on success',async t=>{
 const doc=M.docFromLegacy({a:{name:'Synthetic',data:{},todos:[],todoData:{}}},[],100),state={doc,legacy:M.docToLegacy(doc)};M.saveDiaryEntry(doc,{id:'note',date:'2026-10-9',content:'Synthetic'});
 const error=await failure(client(JSON.stringify({code:'UPLOAD_QUOTA',message:'Upload traffic exhausted'})));let mode='failed',release,entered;
 const start=new Promise(r=>entered=r),gate=new Promise(r=>release=r),snapshots=[];
 const webdav={list:async()=>[],ensureFolder:async()=>{},put:async()=>{if(mode==='failed')throw error;entered();await gate;return{etag:'ok'};}};
 const engine=E.create({deviceId:'synthetic',webdav,getLocalRevision:()=>0,loadLocalDoc:()=>state.doc,readLegacy:()=>state.legacy,saveLocalDoc:doc=>state.doc=doc,writeLegacy:legacy=>state.legacy=legacy,activeInterval:60000,idleInterval:60000,onStatus:status=>snapshots.push(status)});t.after(()=>engine.stop());
 await engine.start();const before=engine.status();assert.equal(before.state,'error');assert.equal(before.lastFailure.phase,'uploading');assert.equal(before.lastFailure.httpStatus,403);assert.equal(before.lastFailure.provider.code,'UPLOAD_QUOTA');before.lastFailure.provider.code='mutated';snapshots.at(-1).lastFailure.message='mutated';assert.equal(engine.status().lastFailure.provider.code,'UPLOAD_QUOTA');assert.notEqual(engine.status().lastFailure.message,'mutated');
 mode='successful';const retry=engine.syncNow();await start;const pending=engine.status();assert.equal(pending.state,'uploading');assert.equal(pending.lastError,'');assert.equal(pending.lastFailure.httpStatus,403);assert.equal(pending.lastSyncAt,0);release();await retry;assert.equal(engine.status().state,'ok');assert.equal(engine.status().lastFailure,null);
});
test('desktop retry progress keeps previous failure visible in menu and tooltip until success',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),nodes=new Map(['syncStatus','syncOperationStatus'].map(key=>[key,{textContent:'',title:'',className:''}])),callbacks=[];
 const prefs=new Map([['macSyncDeviceId','synthetic-device']]);
 const fakeFs={existsSync:file=>file.endsWith('sync-config.json'),readFileSync:()=>JSON.stringify({enabled:true,username:'synthetic',password:'synthetic-only'}),writeFileSync(){throw Error('Synthetic test does not write files');},renameSync(){throw Error('Synthetic test does not write files');}};
 const context={document:{getElementById:id=>nodes.get(id)||null,addEventListener(){},hasFocus:()=>true},appStorage:{getItem:key=>prefs.get(key)??null,setItem:(key,value)=>prefs.set(key,value),getRevision:()=>0},process:{platform:'darwin'},Date,console,CalendarSyncModel:{},CalendarWebDAV:{createNodeTransport:()=>()=>{throw Error('Synthetic test cannot send requests');},create:()=>({})},CalendarSyncEngine:{create:options=>{callbacks.push(options.onStatus);return{start:async()=>{},stop(){},flushLocal:async()=>{},setMode(){}};}},require:name=>name==='fs'?fakeFs:name==='path'?path:name==='electron'?{ipcRenderer:{sendSync:name=>name==='get-data-dir'?'/synthetic-only':name==='get-cloud-sync-enabled'?true:'',on(){}}}:undefined,addEventListener(){}};
 context.window=context;vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../scripts/sync-desktop.js'),'utf8'),context);await context.ChronicleDesktopSync.reload();
 const failure={at:1000,phase:'uploading',message:'Synthetic upload rejected HTTP 403',httpStatus:403,provider:null},status=callbacks[0];status({state:'error',lastError:failure.message,lastFailure:failure});status({state:'uploading',lastError:'',lastFailure:failure});assert.match(nodes.get('syncOperationStatus').textContent,/正在上传.*上次失败.*HTTP 403/);assert.match(nodes.get('syncStatus').title,/上次失败.*HTTP 403/);
 status({state:'ok',lastError:'',lastFailure:null});assert.equal(nodes.get('syncOperationStatus').textContent,'已是最新');assert(!nodes.get('syncStatus').title.includes('上次失败'));
});
test('confirmed Nutstore traffic-exhausted format gets concise Chinese sizes while provider evidence stays intact',async()=>{
 const reason='The upstream traffic rate is exhausted. The free rate is 110468 while you want to consume 16912724',error=await failure(client(reason));assert.match(error.message,/HTTP 403.*上传流量不足.*108 KB.*16\.1 MB/);assert.match(error.message,/恢复额度后可重试/);assert(!error.message.includes('The upstream'));assert.equal(error.provider.message,reason);assert.equal(error.httpStatus,403);
});
test('other/inconsistent/non403/unsafe traffic messages do not get inferred quota labels',async()=>{
 for(const[body,status]of [['Forbidden',403],['No write permission',403],['The upstream traffic rate is exhausted.',403],['The upstream traffic rate is exhausted. The free rate is 20 while you want to consume 10',403],['The upstream traffic rate is exhausted. The free rate is 0 while you want to consume 999999999999999999999999',403],['The upstream traffic rate is exhausted. The free rate is 110468 while you want to consume 16912724',401]]){const error=await failure(client(body,status));assert(!error.message.includes('上传流量不足'),body);assert.equal(error.httpStatus,status);}
 const zero=await failure(client('The upstream traffic rate is exhausted. The free rate is 0 while you want to consume 1048576.'));assert.match(zero.message,/剩余约 0 KB.*本次约 1\.0 MB/);
});
