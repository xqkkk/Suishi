// Real desktop/mobile journal shells with synthetic documents and inert native adapters.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native');
const root=path.resolve(__dirname,'..');let server,browser,origin;
before(async()=>{
 server=http.createServer((request,response)=>{
  const pathname=new URL(request.url,'http://localhost').pathname,mobile=pathname.startsWith('/mobile/www/'),resource=mobile?pathname.slice(11):pathname;
  if(resource!=='/index.html'&&!/^\/(styles|scripts|shared|vendor|css|js)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9._-]+\.(css|js)$/.test(resource)){response.writeHead(404).end();return;}
  try{let file=path.join(root,pathname);if(pathname.startsWith('/mobile/www/js/shared/'))file=path.join(root,'shared',path.basename(pathname));let bytes=fs.readFileSync(file);
   if(pathname==='/mobile/www/index.html')bytes=Buffer.from(bytes.toString().replace(/<script src="js\/app\.js"><\/script>/,''));
   response.setHeader('Content-Type',pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html');response.end(bytes);
  }catch(_){response.writeHead(404).end();}
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
});
after(async()=>{await browser?.close();await new Promise(resolve=>server.close(resolve));});
async function fixture(t,mobile,preference=null){
 const tables={synthetic:{name:'Synthetic',data:{},todoData:{},todos:[]}},doc=Model.docFromLegacy(tables,[]);
 Model.saveDiaryEntry(doc,{id:'existing',date:'2026-10-8',title:'Synthetic today',content:'Original body',details:Native.createDetails({now:Date.parse('2026-10-08T01:00:00Z'),device:{name:'Original device',appVersion:'old'}})});
 const context=await browser.newContext({viewport:{width:mobile?390:1300,height:900},timezoneId:'Asia/Shanghai',locale:'zh-CN'}),page=await context.newPage(),errors=[],external=[];
 await context.route('**/*',route=>{if(route.request().url().startsWith(origin+'/'))return route.continue();external.push(route.request().url());return route.abort();});
 page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
 await page.clock.install({time:new Date('2026-10-08T02:00:00Z')});
 await page.addInitScript(({tables,doc,preference,mobile})=>{
  localStorage.setItem('calendarTables',JSON.stringify(tables));localStorage.setItem('currentTableId','synthetic');localStorage.setItem('customTags','[]');localStorage.setItem('syncDoc',JSON.stringify(doc));localStorage.setItem('activeWorkspace','journal');
  if(preference!==null)localStorage.setItem(mobile?'chronicle.autoContext':'journalAutoContext',preference);
  window.__calls=[];window.__device={name:'Synthetic device',platform:mobile?'android':'darwin',osVersion:'test',appVersion:'2-test'};
  window.__gps=()=>{__calls.push('gps');return new Promise(resolve=>window.__resolveGPS=resolve);};
  window.__weather=async()=>{__calls.push('weather');return{current:{temperature_2m:21.5,weather_code:2,time:1791424800}};};
  window.Capacitor={Plugins:{JournalContext:{getDevice:async()=>__device,locate:()=>__gps()},CapacitorHttp:{get:async()=>({data:await __weather()})}}};
  const ipc={on(){},send(){},removeListener(){},sendSync(channel){return channel==='get-cloud-sync-enabled'?false:channel==='get-window-opacity'?1:channel==='get-window-size'?{height:900,min:500,max:1200,mode:'manual'}:'';},invoke:async(channel,args)=>{
   if(channel==='journal-capabilities')return{location:true,weather:true};if(channel==='journal-device-info')return __device;
   if(channel==='journal-current-location')return __gps();if(channel==='journal-weather')return __weather();
   if(channel==='journal-get-reminder')return{enabled:false,time:'21:00'};if(channel==='desktop-sync-get-settings')return{enabled:false};return{status:'canceled'};
  }};
  const inert={existsSync:()=>false,mkdirSync(){},readdirSync:()=>[],readFileSync(){throw Error('No private reads');},writeFileSync(){throw Error('No private writes');}};
  window.require=name=>{if(name==='electron')return{ipcRenderer:ipc};if(name==='fs')return inert;if(name==='path')return{join:(...parts)=>parts.join('/')};throw Error('No native module '+name);};
 },{tables,doc,preference,mobile});
 await page.goto(origin+(mobile?'/mobile/www/index.html':'/index.html'));
 if(mobile)await page.evaluate(doc=>{window.__testDoc=doc;window.__saves=0;window.__flushes=0;window.MobileChronicle={flushLocal:async()=>{__flushes++;if(window.__failFlush){__failFlush=false;throw Error('Synthetic disk failure');}},render(){}};MobileDiary.init({onSave(){__saves++;},onChange(){}});MobileDiary.setDoc(doc);},doc);
 else await page.waitForFunction(()=>window.ChronicleJournalDesktop&&window.ChronicleJournalSettings&&window.activeWorkspace==='journal');
 t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.deepEqual(external,[],'must never request actual network');});
 return page;
}
async function open(page,mobile,id=null,date=null){await page.evaluate(({mobile,id,date})=>mobile?MobileDiary.openEditor(id,date):openDiaryEditor(id,date),{mobile,id,date});}
async function save(page,mobile){await page.evaluate(mobile=>mobile?MobileDiary.saveEditor():saveCurrentDiary(),mobile);}
async function read(page,mobile,id='existing'){return page.evaluate(({mobile,id})=>{const doc=mobile?MobileDiary.getDoc():loadDiaryDoc(),entry=doc.diary.entries[id];return entry?{entry,details:ChronicleDiaryNative.detailsForEntry(entry)}:null;},{mobile,id});}
async function resolve(page){await page.evaluate(async()=>{__resolveGPS({status:'ok',address:'Synthetic GPS',latitude:31.1,longitude:121.2,accuracy:25});await new Promise(r=>setTimeout(r,0));});}
async function pending(page){await page.waitForFunction(()=>typeof __resolveGPS==='function');}
async function settle(page){await page.evaluate(async()=>{for(let i=0;i<5;i++)await Promise.resolve();});}
for(const changed of [false,true])test('桌面按坐标天气迟到依赖请求位置，位置'+(changed?'已更改不回填':'未改可填写'),async t=>{
 const page=await fixture(t,false,'off');await open(page,false,'existing');
 await page.evaluate(()=>{
  document.getElementById('journalNativeEditor').open=true;
  for(const[id,value]of [['journalLatitude','31'],['journalLongitude','121']]){const node=document.getElementById(id);node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}));}
  window.__weather=()=>new Promise(resolve=>window.__resolveWeather=resolve);
  [...document.querySelectorAll('#journalNativeEditor button')].find(node=>node.textContent==='按坐标获取当前天气').click();
 });await page.waitForFunction(()=>typeof __resolveWeather==='function');
 if(changed)await page.locator('#journalLongitude').fill('116');
 await page.evaluate(async()=>{__resolveWeather({current:{temperature_2m:19,weather_code:3,time:1791424800}});await Promise.resolve();});await settle(page);
 assert.equal(await page.locator('#journalTemperature').inputValue(),changed?'':'19℃');
});
for(const mobile of [false,true]){
 const label=mobile?'手机':'桌面';
 test(label+' unset 默认自动；今天已有普通记录补缺失环境但保留原设备',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile,'existing');await pending(page);await resolve(page);
  await page.waitForFunction(()=>document.getElementById('journalAddress').value==='Synthetic GPS');await save(page,mobile);
  const value=await read(page,mobile);assert.equal(value.details.location.address,'Synthetic GPS');assert.equal(value.details.weather.temperature,'21.5℃');assert.equal(value.details.device.name,'Original device');assert.equal(value.entry.content.includes('Original body'),true);
 });
 for(const pref of ['off','prompt'])test(label+' 已存 '+pref+' 不自动调用定位',async t=>{
  const page=await fixture(t,mobile,pref);await open(page,mobile,'existing');await settle(page);assert.equal(await page.evaluate(()=>__calls.includes('gps')),false);
 });
 test(label+' 慢定位不阻塞保存，成功保存后补精确目标缺失字段',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile);await pending(page);await page.locator('#diaryTitle').fill('Late target');await page.locator('#diaryContent').fill('Saved before GPS');await save(page,mobile);
  const id=await page.evaluate(mobile=>(mobile?CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()):diaryEntries()).find(e=>e.title==='Late target').id,mobile);
  assert.equal((await read(page,mobile,id)).details.location.address,'');await resolve(page);
  await page.waitForFunction(({mobile,id})=>ChronicleDiaryNative.detailsForEntry((mobile?MobileDiary.getDoc():loadDiaryDoc()).diary.entries[id]).location.address==='Synthetic GPS',{mobile,id});
  assert.equal((await read(page,mobile,id)).entry.title,'Late target');
 });
 test(label+' 自动结果保留请求期间手填的部分天气和地点',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile,'existing');await pending(page);
  await page.evaluate(()=>{for(const[id,value]of [['journalTemperature','手填21℃'],['journalLongitude','110']]){const node=document.getElementById(id);node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}));}});await resolve(page);await settle(page);await save(page,mobile);
  const value=await read(page,mobile);assert.equal(value.details.weather.temperature,'手填21℃');assert.equal(value.details.weather.condition,'');assert.equal(value.details.location.longitude,110);assert.equal(value.details.location.address,'');
 });
 test(label+' 请求后的远端清空 clock 阻止 late 自动回填',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile,'existing');await pending(page);await save(page,mobile);
  await page.evaluate(mobile=>{const doc=mobile?MobileDiary.getDoc():loadDiaryDoc(),entry=doc.diary.entries.existing;entry.detailsClocks['details.location']=Date.now()+5000;entry.detailsClocks['details.weather']=Date.now()+5000;},mobile);
  await resolve(page);await settle(page);const value=await read(page,mobile);assert.equal(value.details.location.address,'');assert.equal(value.details.weather.temperature,'');
 });
 test(label+' 当前编辑中远端隐藏原记录，迟到结果不污染编辑器',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile,'existing');await pending(page);
  await page.evaluate(mobile=>{const doc=mobile?MobileDiary.getDoc():loadDiaryDoc(),entry=doc.diary.entries.existing;CalendarSyncModel.saveDiaryEntry(doc,{...entry,id:'existing',details:{...ChronicleDiaryNative.detailsForEntry(entry),hidden:true}});},mobile);
  await resolve(page);await settle(page);assert.equal(await page.locator('#journalAddress').inputValue(),'');assert.equal((await read(page,mobile)).details.location.address,'');
 });
 for(const cancel of ['close','off','midnight','hidden','trash'])test(label+' '+cancel+' 后迟到 GPS 不写入',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile,'existing');await pending(page);
  if(cancel==='close')await page.evaluate(mobile=>mobile?MobileJournalFeatures.end():closeDiaryEditor(),mobile);
  else if(cancel==='off')await page.evaluate(mobile=>localStorage.setItem(mobile?'chronicle.autoContext':'journalAutoContext','off'),mobile);
  else if(cancel==='midnight')await page.clock.setSystemTime(new Date('2026-10-09T00:00:00+08:00'));
  else{await save(page,mobile);await page.evaluate(({mobile,cancel})=>{const doc=mobile?MobileDiary.getDoc():loadDiaryDoc(),entry=doc.diary.entries.existing;CalendarSyncModel.saveDiaryEntry(doc,{...entry,id:'existing',details:{...ChronicleDiaryNative.detailsForEntry(entry),[cancel==='hidden'?'hidden':'trashedAt']:cancel==='hidden'?true:Date.now()}});},{mobile,cancel});}
  await resolve(page);await settle(page);const value=await read(page,mobile);assert.equal(value.details.location.address,'');assert.equal(value.details.weather.temperature,'');
  if(cancel==='off'||cancel==='midnight')assert.doesNotMatch(await page.locator(mobile?'#journalContextStatus':'#journalContextHint').textContent(),/正在获取|已补取得/);
 });
 test(label+' 历史新建不获取当前环境，今日改历史不伪造发生时间',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile,null,'2025-4-2');await settle(page);assert.equal(await page.evaluate(()=>__calls.includes('gps')),false);
  await page.locator('#diaryTitle').fill('Historical creation');await save(page,mobile);const id=await page.evaluate(mobile=>(mobile?CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()):diaryEntries()).find(e=>e.title==='Historical creation').id,mobile);assert.equal((await read(page,mobile,id)).details.occurredAt,null);
  await open(page,mobile);await pending(page);await page.locator('#diaryDate').fill('2025-04-03');await page.locator('#diaryTitle').fill('Changed date');await save(page,mobile);const changedId=await page.evaluate(mobile=>(mobile?CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()):diaryEntries()).find(e=>e.title==='Changed date').id,mobile);await resolve(page);assert.equal((await read(page,mobile,changedId)).details.occurredAt,null);assert.equal((await read(page,mobile,changedId)).entry.date,'2025-4-3');
 });
 test(label+' late 磁盘失败恢复原记录，重新打开可重试',async t=>{
  const page=await fixture(t,mobile);await open(page,mobile,'existing');await pending(page);await save(page,mobile);await settle(page);
  await page.evaluate(mobile=>{if(mobile)__failFlush=true;else{const save=window.saveDiaryDoc;window.saveDiaryDoc=()=>{window.saveDiaryDoc=save;throw Error('Synthetic disk failure');};}},mobile);
  await resolve(page);await settle(page);assert.equal((await read(page,mobile)).details.location.address,'');await open(page,mobile,'existing');await pending(page);await resolve(page);await page.waitForFunction(()=>document.getElementById('journalAddress').value==='Synthetic GPS');await save(page,mobile);assert.equal((await read(page,mobile)).details.location.address,'Synthetic GPS');
 });
}
