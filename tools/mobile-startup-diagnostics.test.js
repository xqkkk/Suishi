'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('./playwright-i18n.cjs');
const M=require('../shared/sync-model'),ROOT=path.resolve(__dirname,'..');let browser;
before(async()=>{browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});});after(async()=>{await browser?.close();});
async function fixture(t,options={}){
 const context=await browser.newContext({viewport:{width:390,height:1000},timezoneId:'Asia/Shanghai',serviceWorkers:'block'}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const tables={a:{name:'Synthetic old calendar',data:{'2026-10-8':{text:'Original cell',color:'blue'}},todoData:{},todos:[]}},doc=M.docFromLegacy(tables,[]);M.saveDiaryEntry(doc,{id:'original',date:'2026-10-8',content:'Original journal'});
 const html=fs.readFileSync(path.join(ROOT,'mobile/www/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('</body>','<script src="/bootstrap.js"></script>'+['diary-native','diary-context','calendar-native','calendar-journal','calendar-metadata-ui','sync-model','record-store','sync-policy','calendar-books','context-menu'].map(x=>'<script src="/shared/'+x+'.js"></script>').join('')+'<script src="/menu.js"></script><script src="/app.js"></script></body>');
 const bootstrap=`window.__prefs=${JSON.stringify({legacyData:JSON.stringify({tables,customTags:[]}),syncDoc:JSON.stringify(doc),currentTableId:'a',deviceId:'synthetic-upgrade',syncConfig:JSON.stringify({enabled:true,username:'synthetic',password:'synthetic',folder:'fixture'})})};window.__options=${JSON.stringify(options)};
 window.__writes=[];window.__starts=0;window.__exitReads=0;window.__state={state:'idle'};
 if(__options.corrupt)__prefs[__options.corrupt]='synthetic corrupt JSON';
 if(__options.canonicalOnly)delete __prefs.legacyData;
 if(__options.fresh){delete __prefs.legacyData;delete __prefs.syncDoc;delete __prefs.currentTableId;__prefs.syncConfig=JSON.stringify({enabled:false,username:'',password:''});}
 window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android',Plugins:{Preferences:{get:async({key})=>{if(__options.readFail&&key==='syncDoc'){__options.readFail=false;throw Error('Synthetic native read failure');}return{value:__prefs[key]??null};},set:async({key,value})=>{__prefs[key]=value;__writes.push(key);}},CalendarWidget:{readSyncState:async()=>Object.fromEntries(['syncConfig','deviceId','currentTableId','currentPage','todoFilter','todoSort','upcomingFeatureEnabled','overdueFeatureEnabled','widgetData','pendingSyncTimestamp','pendingLegacyChanges'].map(k=>[k,__prefs[k]??null])),writeSyncState:async({key,value})=>{__prefs[key]=value;__writes.push(key);},writeSyncStateBatch:async({values})=>Object.assign(__prefs,values),writeSyncDocument:async({value})=>{__prefs.syncDoc=value;__writes.push('syncDoc');},refresh:async()=>{},readStartupDiagnostics:async()=>{__exitReads++;if(__options.exitFail){__options.exitFail=false;throw Error('Synthetic diagnostics failure');}return __options.exitResponse||{supported:true,available:true,exits:[{reason:10,timestamp:1791518400000,pssKiB:0,rssKiB:0,description:'DO_NOT_RENDER',trace:'DO_NOT_RENDER_TRACE'},{reason:16,timestamp:1791518300000,pssKiB:102400,rssKiB:204800}]};}}}};
 if(__options.documents){
  // 新版安卓：大文档在独立文件里，偏好设置里没有它们。界面先问位置、直接读文件；读不到再让插件传内容。
  window.__docs={};for(const key of ['syncDoc','legacyData'])if(__prefs[key]!=null){__docs[key]=__prefs[key];delete __prefs[key];}
  window.__docReads=[];Capacitor.convertFileSrc=file=>'https://startup.test/_file/'+file.split('/').pop();
  Object.assign(Capacitor.Plugins.CalendarWidget,{
   readDocument:async({key,pathOnly})=>{__docReads.push(key+(pathOnly?':path':':value'));
    if(key==='syncDoc'&&__options.holdDoc){__options.holdDoc=false;await new Promise(resolve=>window.__releaseDoc=resolve);}
    if(__docs[key]==null)return{exists:false};const file='/data/user/0/synthetic/files/chronicle-documents/'+key+'.json';
    if(pathOnly)return{exists:true,path:file};
    if(__options.readFail&&key==='syncDoc'){__options.readFail=false;throw Error('Synthetic native read failure');}
    return{exists:true,path:file,value:__docs[key]};},
   writeDocument:async({key,value})=>{if(__options.writeFail)throw Error('Synthetic disk full');__docs[key]=value;__writes.push(key);}
  });
 }
 if(__options.records){
  // 2.42.0 起的安卓原生层：大文档在 SQLite 里，一行根 + 每条记录一行；界面按记录读写。这里用内存模拟同样的接口与规则。
  // 旧数据由原生层搬进数据库时整份放在根里（layout 0），界面第一次写入时按规则拆开。
  window.__db={};for(const key of ['syncDoc','legacyData'])if(__prefs[key]!=null){__db[key]={generation:1,layout:0,root:__prefs[key],rows:new Map()};delete __prefs[key];}
  window.__docReads=[];window.__recordWrites=[];Capacitor.convertFileSrc=file=>'https://startup.test/_file/'+file.split('/').pop();
  window.__dumpText=key=>{const doc=__db[key];return '{"generation":'+doc.generation+',"layout":'+doc.layout+',"root":'+doc.root+',"records":['+[...doc.rows].map(([path,value])=>'['+path+','+value+']').join(',')+']}';};
  window.__wholeDoc=key=>{const dump=JSON.parse(__dumpText(key));return ChronicleRecordStore.fromDump(dump).value;};
  Object.assign(Capacitor.Plugins.CalendarWidget,{
   readRecords:async({key,pathOnly})=>{__docReads.push(key+(pathOnly?':path':':value'));
    if(key==='syncDoc'&&__options.holdDoc){__options.holdDoc=false;await new Promise(resolve=>window.__releaseDoc=resolve);}
    const doc=__db[key];if(!doc)return{exists:false,generation:0};
    if(pathOnly)return{exists:true,generation:doc.generation,path:'/data/user/0/synthetic/cache/chronicle-documents/'+key+'-'+doc.generation+'.json'};
    if(__options.readFail&&key==='syncDoc'){__options.readFail=false;throw Error('Synthetic native read failure');}
    return{exists:true,generation:doc.generation,value:__dumpText(key)};},
   writeRecords:async({key,baseGeneration,layout,root,upserts,deletes})=>{
    if(__options.writeFail)throw Error('Synthetic disk full');
    const doc=__db[key],current=doc?doc.generation:0;
    if(current!==baseGeneration){const error=Error('Document changed since it was read');error.code='STALE';__recordWrites.push({key,stale:true});throw error;}
    if(!doc&&root==null)throw Error('A new document needs its root');
    const next=doc||{rows:new Map()};if(root!=null)next.root=root;next.layout=layout;next.generation=current+1;
    for(const path of deletes)next.rows.delete(path);for(const[path,value]of upserts)next.rows.set(path,value);__db[key]=next;
    __recordWrites.push({key,root:root!=null,upserts:upserts.map(item=>item[0]),deletes:[...deletes],bytes:(root||'').length+upserts.reduce((sum,item)=>sum+item[1].length,0)});__writes.push(key);
    return{generation:next.generation};}
  });
 }
 window.MobileDiary={init(){},setDoc(doc){window.__appliedDoc=doc;},dateCounts:()=>({}),render(){}};
 window.CalendarWebDAV={createNativeTransport(){return()=>Promise.reject(Error('No real network'));},create(){return{};}};
 window.CalendarSyncEngine={create(options){window.__engineOptions=options;return{deviceFileName:'synthetic.json',start:async()=>{__starts++;},stop(){},setMode(){},status:()=>__state,notifyLocalChange(){}};}};`;
 const resources=new Map([['/',{body:html,contentType:'text/html'}],['/bootstrap.js',{body:bootstrap,contentType:'text/javascript'}],['/app.js',{body:fs.readFileSync(path.join(ROOT,'mobile/www/js/app.js'),'utf8'),contentType:'text/javascript'}],['/menu.js',{body:fs.readFileSync(path.join(ROOT,'mobile/www/js/settings-menu.js'),'utf8'),contentType:'text/javascript'}]]);
 await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin==='https://startup.test'){if(resources.has(url.pathname))return route.fulfill(resources.get(url.pathname));if(/^\/shared\/[\w-]+\.js$/.test(url.pathname))return route.fulfill({body:fs.readFileSync(path.join(ROOT,url.pathname),'utf8'),contentType:'text/javascript'});
  const file=/^\/_file\/(syncDoc|legacyData)(-\d+)?\.json$/.exec(url.pathname);if(file){if(options.fileFail)return route.fulfill({status:500,body:''});return page.evaluate(key=>window.__db?__dumpText(key):__docs[key],file[1]).then(body=>route.fulfill({status:200,body,contentType:'application/json'}));}}return route.abort();});
 t.after(async()=>{await context.close();assert.deepEqual(errors,[]);});await page.goto('https://startup.test/');return{page,doc,tables};
}
async function ready(page){await page.waitForFunction(()=>__starts===1);}
async function openDiagnostics(page){await page.locator('#settingsBtn').click();await page.locator('[data-settings-section=sync]').click();assert.equal(await page.locator('#startupExitDiagnostics').evaluate(n=>n.parentElement.closest('details')),null,'“上次应用退出”与“连接状态与诊断”并列，不在其中');await page.locator('#startupExitDiagnostics').evaluate(n=>n.open=true);}
test('upgrade startup read failure preserves data and retries once without duplicate sync',async t=>{const{page,doc}=await fixture(t,{readFail:true});await page.waitForFunction(()=>document.getElementById('syncChip').textContent.includes('本机数据未加载'));assert.equal(await page.evaluate(()=>__starts),0);assert.equal(await page.evaluate(()=>__prefs.syncDoc),JSON.stringify(doc));assert.equal(await page.evaluate(()=>__writes.includes('legacyData')||__writes.includes('syncDoc')),false);await page.locator('#syncChip').click();await ready(page);await page.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));assert.equal(await page.evaluate(()=>__starts),1);assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);});
for(const corrupt of ['legacyData','syncDoc'])test('corrupt '+corrupt+' is preserved rather than replaced with an empty install',async t=>{const{page}=await fixture(t,{corrupt});await page.waitForFunction(()=>document.getElementById('syncChip').textContent.includes('本机数据未加载'));assert.equal(await page.evaluate(k=>__prefs[k],corrupt),'synthetic corrupt JSON');assert.equal(await page.evaluate(k=>__writes.includes(k),corrupt),false);assert.equal(await page.evaluate(()=>__starts),0);});
test('canonical-only upgrade recovers its existing calendars before creating any default table',async t=>{const{page}=await fixture(t,{canonicalOnly:true});await ready(page);assert.deepEqual(await page.evaluate(()=>Object.keys(MobileChronicle.getTables())),['a']);assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-8'].text),'Original cell');assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);});
test('exit diagnostics are lazy, neutral about user/update exits and never show trace/content',async t=>{const{page}=await fixture(t);await ready(page);assert.equal(await page.evaluate(()=>__exitReads),0);await openDiagnostics(page);await page.waitForFunction(()=>document.getElementById('startupExitDiagnosticsBody').textContent.includes('用户手动结束'));const text=await page.locator('#startupExitDiagnosticsBody').textContent();assert.match(text,/更新安装后重启/);assert.match(text,/没有发现崩溃或无响应/);assert.match(text,/实际占用（PSS）100.0 MB/);assert.match(text,/未采样/);assert.doesNotMatch(text,/DO_NOT_RENDER|Trace|描述/);});
test('unsupported exit API and a failed diagnostics call remain nonblocking and retryable',async t=>{const{page}=await fixture(t,{exitFail:true});await ready(page);await openDiagnostics(page);await page.waitForFunction(()=>document.getElementById('startupExitDiagnosticsBody').textContent.includes('暂未取得'));await page.locator('#startupExitDiagnostics').evaluate(n=>n.open=false);await page.evaluate(()=>__options.exitResponse={supported:false,available:false,exits:[]});await page.locator('#startupExitDiagnostics').evaluate(n=>n.open=true);await page.waitForFunction(()=>document.getElementById('startupExitDiagnosticsBody').textContent.includes('暂不提供'));assert.equal(await page.evaluate(()=>__starts),1);});
test('previous sync failure remains readable while checking and clears after success',async t=>{const{page}=await fixture(t);await ready(page);await page.evaluate(()=>{__state={state:'checking',lastError:'',lastFailure:{at:Date.now(),phase:'uploading',message:'Synthetic limit diagnostic',provider:{code:'LIMIT',requestId:'synthetic-request'}}};__engineOptions.onStatus(__state);});assert.match(await page.locator('#syncChip').getAttribute('title'),/上次同步未完成.*Synthetic limit/);await page.locator('#settingsBtn').click();await page.locator('[data-settings-section=sync]').click();assert.match(await page.locator('#settingsInfo').textContent(),/同步状态：正在检查.*上次失败.*上传时出错/s);assert.match(await page.locator('#settingsInfo').textContent(),/服务代码：LIMIT/);await page.evaluate(()=>{__state={state:'ok',lastError:'',lastFailure:null};__engineOptions.onStatus(__state);});assert.equal(await page.locator('#syncChip').getAttribute('title'),'检查同步');});
test('exit records explain known system descriptions in Chinese and flag crashes',async t=>{const{page}=await fixture(t,{exitResponse:{supported:true,available:true,exits:[{reason:13,timestamp:1791518400000,importance:400,rssKiB:204800,description:'remove task'},{reason:3,timestamp:1791518300000,importance:400,description:'lmk: too many cached'},{reason:4,timestamp:1791518200000,importance:100,description:'java.lang.IllegalStateException: private user text'}]}});await ready(page);await openDiagnostics(page);
 await page.waitForFunction(()=>document.getElementById('startupExitDiagnosticsBody').textContent.includes('从最近任务中划掉'));const text=await page.locator('#startupExitDiagnosticsBody').textContent();
 assert.match(text,/发现 1 次异常退出/);assert.match(text,/⚠ 程序崩溃/);assert.match(text,/当时：后台缓存/);assert.match(text,/当时：前台使用中/);assert.match(text,/后台进程过多，系统回收/);assert.doesNotMatch(text,/IllegalStateException|private user text|remove task/,'未知或原始英文说明不显示');});

test('大文档直接从文件读取，不再经过偏好设置；保存走文档接口',async t=>{const{page,doc}=await fixture(t,{documents:true});await ready(page);
 const reads=await page.evaluate(()=>__docReads);assert.ok(reads.includes('legacyData:path')&&reads.includes('syncDoc:path'));assert.equal(reads.some(item=>item.endsWith(':value')),false,'文件读得到时不再让插件把十几 MB 内容传一遍');
 assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-8'].text),'Original cell');
 assert.equal(await page.evaluate(()=>document.body.classList.contains('doc-loading')),false);
 await page.evaluate(async()=>{MobileChronicle.getTables().a.data['2026-10-9']={text:'Synthetic new cell',color:''};MobileChronicle.saveTables();CalendarSyncModel.saveDiaryEntry(MobileChronicle.getDoc(),{id:'added',date:'2026-10-9',content:'Synthetic new journal'});MobileChronicle.saveDoc();await MobileChronicle.flushLocal();});
 assert.equal(await page.evaluate(()=>JSON.parse(__docs.legacyData).tables.a.data['2026-10-9'].text),'Synthetic new cell');assert.equal(await page.evaluate(()=>JSON.parse(__docs.syncDoc).diary.entries.added.content.includes('Synthetic new journal')),true);
 assert.equal(await page.evaluate(()=>'syncDoc' in __prefs||'legacyData' in __prefs),false,'大文档不写回偏好设置');assert.equal(JSON.parse(await page.evaluate(()=>__docs.syncDoc)).diary.entries.original.id,doc.diary.entries.original.id);});
test('界面读不到文件时改由插件传回内容，数据照常加载',async t=>{const{page}=await fixture(t,{documents:true,fileFail:true});await ready(page);
 const reads=await page.evaluate(()=>__docReads);assert.ok(reads.includes('syncDoc:value')&&reads.includes('legacyData:value'));assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);});
test('启动先显示日历，同步文档到位前带只读标记且不写数据，之后解除',async t=>{const{page}=await fixture(t,{documents:true,holdDoc:true});
 await page.waitForFunction(()=>typeof window.__releaseDoc==='function');
 const early=await page.evaluate(()=>({loading:document.body.classList.contains('doc-loading'),tabs:document.getElementById('tableTabs').textContent,days:document.querySelectorAll('#daysGrid > *').length,starts:__starts,writes:__writes.filter(key=>key==='syncDoc'||key==='legacyData').length,api:typeof window.MobileChronicle?.getDoc}));
 assert.equal(early.loading,true);assert.match(early.tabs,/Synthetic old calendar/,'文档还没读完，日历页签已经显示');assert.ok(early.days>=28,'日历格已经画出');
 assert.equal(early.starts,0,'同步尚未开始');assert.equal(early.writes,0,'文档到位前不写任何数据');
 await page.evaluate(()=>__releaseDoc());await ready(page);
 assert.equal(await page.evaluate(()=>document.body.classList.contains('doc-loading')),false);
 assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);});
test('文件存储下同步文档读取失败：保留原数据、解除只读锁、可点击重试',async t=>{const{page,doc}=await fixture(t,{documents:true,fileFail:true,readFail:true});
 await page.waitForFunction(()=>document.getElementById('syncChip').textContent.includes('本机数据未加载'));
 assert.equal(await page.evaluate(()=>__starts),0);assert.equal(await page.evaluate(()=>__docs.syncDoc),JSON.stringify(doc));assert.equal(await page.evaluate(()=>__writes.includes('legacyData')||__writes.includes('syncDoc')),false,'读失败时不得写入');
 assert.equal(await page.evaluate(()=>document.body.classList.contains('doc-loading')),false);
 await page.locator('#syncChip').click();await ready(page);assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);});
for(const corrupt of ['legacyData','syncDoc'])test('文件存储下损坏的 '+corrupt+' 原样保留，不当作全新安装',async t=>{const{page}=await fixture(t,{documents:true,corrupt});await page.waitForFunction(()=>document.getElementById('syncChip').textContent.includes('本机数据未加载'));
 assert.equal(await page.evaluate(k=>__docs[k],corrupt),'synthetic corrupt JSON');assert.equal(await page.evaluate(k=>__writes.includes(k),corrupt),false);assert.equal(await page.evaluate(()=>__starts),0);assert.equal(await page.evaluate(()=>document.body.classList.contains('doc-loading')),false);});
test('文件存储下只有同步文档、没有界面数据：先恢复原有日历，不新建默认表',async t=>{const{page}=await fixture(t,{documents:true,canonicalOnly:true});await ready(page);
 assert.deepEqual(await page.evaluate(()=>Object.keys(MobileChronicle.getTables())),['a']);assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-8'].text),'Original cell');});

const settle=page=>page.evaluate(async()=>{await MobileChronicle.flushLocal();await new Promise(resolve=>setTimeout(resolve,50));});
test('按记录存储：旧数据（整份在根里）照常加载，并在后台按规则拆成一条记录一行，内容不变',async t=>{const{page,doc,tables}=await fixture(t,{records:true});await ready(page);await settle(page);
 await page.waitForFunction(()=>__db.syncDoc.layout===ChronicleRecordStore.LAYOUT_VERSION&&__db.legacyData.layout===ChronicleRecordStore.LAYOUT_VERSION);
 const reads=await page.evaluate(()=>__docReads);assert.ok(reads.includes('syncDoc:path')&&reads.includes('legacyData:path'));assert.equal(reads.some(item=>item.endsWith(':value')),false,'文件读得到时不让插件再传一遍内容');
 const rows=await page.evaluate(()=>[...__db.syncDoc.rows.keys()]);assert.ok(rows.includes('["diary","entries","original"]')&&rows.includes('["tables","a"]'));
 assert.equal(M.stableStringify(M.normalizeDoc(await page.evaluate(()=>__wholeDoc('syncDoc')))),M.stableStringify(M.normalizeDoc(JSON.parse(JSON.stringify(doc)))),'拆开重存后内容与原文档一致');
 assert.deepEqual((await page.evaluate(()=>__wholeDoc('legacyData'))).tables.a.data,tables.a.data);
 assert.equal(await page.evaluate(()=>'syncDoc' in __prefs||'legacyData' in __prefs),false);assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);});
test('按记录存储：保存一篇日记只把那一行交给原生层，不再传整份文档',async t=>{const{page}=await fixture(t,{records:true});await ready(page);await settle(page);
 await page.waitForFunction(()=>__db.syncDoc.layout===ChronicleRecordStore.LAYOUT_VERSION);
 await page.evaluate(()=>{const doc=MobileChronicle.getDoc();for(let index=0;index<60;index++)CalendarSyncModel.saveDiaryEntry(doc,{id:'bulk-'+index,date:'2026-9-'+(1+index%28),content:'Synthetic bulk entry '.repeat(40)+index});MobileChronicle.saveDoc();});await settle(page);
 const total=await page.evaluate(()=>[...__db.syncDoc.rows.values()].reduce((sum,value)=>sum+value.length,0)),mark=await page.evaluate(()=>__recordWrites.length);
 await page.evaluate(()=>{const doc=MobileChronicle.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{...doc.diary.entries['bulk-7'],id:'bulk-7',content:'Edited synthetic entry'});MobileChronicle.saveDoc();});await settle(page);
 const writes=(await page.evaluate(()=>__recordWrites)).slice(mark).filter(item=>item.key==='syncDoc');
 assert.equal(writes.length,1);assert.deepEqual(writes[0].upserts,['["diary","entries","bulk-7"]']);assert.deepEqual(writes[0].deletes,[]);assert.equal(writes[0].root,false,'根没变不传根');
 assert.ok(writes[0].bytes<total/20,'这次只传了 '+writes[0].bytes+' 个字符，整份文档约 '+total);
 assert.equal(await page.evaluate(()=>__wholeDoc('syncDoc').diary.entries['bulk-7'].content),'Edited synthetic entry');
 // 再保存同样的内容：不产生任何写入。
 const quiet=await page.evaluate(()=>__recordWrites.length);await page.evaluate(()=>MobileChronicle.saveDoc());await settle(page);assert.equal(await page.evaluate(()=>__recordWrites.length),quiet);});
test('按记录存储：后台同步在这期间写过库时，界面重新读取后再写，结果以界面这份为准，不会混成两份',async t=>{const{page}=await fixture(t,{records:true});await ready(page);await settle(page);
 await page.waitForFunction(()=>__db.syncDoc.layout===ChronicleRecordStore.LAYOUT_VERSION);
 // 模拟原生后台在界面不知情时改了库：序号变了，还多了一条界面没有的记录。
 await page.evaluate(()=>{__db.syncDoc.generation+=5;__db.syncDoc.rows.set('["diary","entries","background-only"]',JSON.stringify({content:'written behind the page'}));});
 await page.evaluate(()=>{const doc=MobileChronicle.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{id:'after-stale',date:'2026-10-9',content:'Saved after background write'});MobileChronicle.saveDoc();});await settle(page);
 const writes=await page.evaluate(()=>__recordWrites.filter(item=>item.key==='syncDoc').slice(-2));
 assert.equal(writes[0].stale,true,'第一次写入被拒绝');assert.ok(writes[1].upserts.includes('["diary","entries","after-stale"]'));assert.deepEqual(writes[1].deletes,['["diary","entries","background-only"]']);
 const stored=await page.evaluate(()=>__wholeDoc('syncDoc'));assert.equal(stored.diary.entries['after-stale'].content,'Saved after background write');assert.equal('background-only' in stored.diary.entries,false);
 assert.equal(M.stableStringify(M.normalizeDoc(stored)),M.stableStringify(M.normalizeDoc(await page.evaluate(()=>MobileChronicle.getDoc()))),'库里的内容与界面的文档完全一致');});
test('按记录存储：写入失败时库保持原样，恢复后下一次保存把没写成的补上',async t=>{const{page}=await fixture(t,{records:true});await ready(page);await settle(page);
 await page.waitForFunction(()=>__db.syncDoc.layout===ChronicleRecordStore.LAYOUT_VERSION);const before=await page.evaluate(()=>__dumpText('syncDoc'));
 await page.evaluate(()=>{__options.writeFail=true;const doc=MobileChronicle.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{id:'unsaved',date:'2026-10-9',content:'Not on disk yet'});MobileChronicle.saveDoc();});
 await assert.rejects(settle(page),/尚未保存/,'写不进去要如实报告，不能当作已保存');
 assert.equal(await page.evaluate(()=>__dumpText('syncDoc')),before);assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.unsaved.content),'Not on disk yet','内存里的修改还在');
 await page.evaluate(()=>{__options.writeFail=false;const doc=MobileChronicle.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{id:'second',date:'2026-10-9',content:'Second entry'});MobileChronicle.saveDoc();});await settle(page);
 const stored=await page.evaluate(()=>__wholeDoc('syncDoc'));assert.equal(stored.diary.entries.unsaved.content,'Not on disk yet');assert.equal(stored.diary.entries.second.content,'Second entry');});
test('按记录存储：界面读不到导出文件时改由插件传回内容；读取失败保留数据并可重试',async t=>{
 const first=await fixture(t,{records:true,fileFail:true});await ready(first.page);assert.ok((await first.page.evaluate(()=>__docReads)).includes('syncDoc:value'));assert.equal(await first.page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);
 const{page,doc}=await fixture(t,{records:true,fileFail:true,readFail:true});await page.waitForFunction(()=>document.getElementById('syncChip').textContent.includes('本机数据未加载'));
 assert.equal(await page.evaluate(()=>__starts),0);assert.equal(await page.evaluate(()=>__db.syncDoc.root),JSON.stringify(doc));assert.equal(await page.evaluate(()=>__recordWrites.filter(item=>item.key==='syncDoc').length),0,'读失败时不得写入');
 assert.equal(await page.evaluate(()=>document.body.classList.contains('doc-loading')),false);await page.locator('#syncChip').click();await ready(page);assert.equal(await page.evaluate(()=>MobileChronicle.getDoc().diary.entries.original.content.includes('Original journal')),true);});
for(const corrupt of ['legacyData','syncDoc'])test('按记录存储：库里损坏的 '+corrupt+' 原样保留，不当作全新安装、不覆盖',async t=>{const{page}=await fixture(t,{records:true,corrupt});await page.waitForFunction(()=>document.getElementById('syncChip').textContent.includes('本机数据未加载'));
 assert.equal(await page.evaluate(k=>__db[k].root,corrupt),'synthetic corrupt JSON');assert.equal(await page.evaluate(k=>__recordWrites.some(item=>item.key===k),corrupt),false);assert.equal(await page.evaluate(()=>__starts),0);});
test('按记录存储：启动先画日历的顺序不变，文档到位前不写库',async t=>{
 const{page}=await fixture(t,{records:true,holdDoc:true});await page.waitForFunction(()=>typeof window.__releaseDoc==='function');
 const early=await page.evaluate(()=>({loading:document.body.classList.contains('doc-loading'),tabs:document.getElementById('tableTabs').textContent,starts:__starts,writes:__recordWrites.length}));
 assert.equal(early.loading,true);assert.match(early.tabs,/Synthetic old calendar/);assert.equal(early.starts,0);assert.equal(early.writes,0,'文档到位前不写任何数据');
 await page.evaluate(()=>__releaseDoc());await ready(page);assert.equal(await page.evaluate(()=>document.body.classList.contains('doc-loading')),false);});

test('按记录存储：全新安装（库里什么都没有）第一次保存就按记录建立文档，重新读取得到同样内容',async t=>{const{page}=await fixture(t,{records:true,fresh:true});
 await page.waitForFunction(()=>window.MobileChronicle&&Object.keys(MobileChronicle.getTables()).length===1&&!document.body.classList.contains('doc-loading'));await settle(page);
 await page.evaluate(()=>{const doc=MobileChronicle.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{id:'first',date:'2026-10-9',content:'First entry on a new install'});MobileChronicle.saveDoc();});await settle(page);
 const state=await page.evaluate(()=>({sync:__db.syncDoc&&{generation:__db.syncDoc.generation,layout:__db.syncDoc.layout,rows:[...__db.syncDoc.rows.keys()]},legacy:Boolean(__db.legacyData),prefs:'syncDoc' in __prefs||'legacyData' in __prefs}));
 assert.ok(state.sync&&state.sync.generation>=1);assert.equal(state.sync.layout,1);assert.ok(state.sync.rows.includes('["diary","entries","first"]'));assert.equal(state.legacy,true);assert.equal(state.prefs,false);
 assert.equal(await page.evaluate(()=>__wholeDoc('syncDoc').diary.entries.first.content),'First entry on a new install');});
