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
async function setup(page,mobile){return page.evaluate(mobile=>{
 const doc=mobile?MobileDiary.getDoc():loadDiaryDoc(),date='2026-10-8';doc.tables.synthetic.days[date]={text:'Calendar untouched',color:'#aabbcc',tags:['Keep'],updatedAt:CalendarSyncModel.nextTimestamp()};
 const id=ChronicleCalendarJournal.setLinked(doc,{tableId:'synthetic',dateKey:date,enabled:true}).id;
 if(mobile)MobileDiary.render();else renderDiaryList();return{id,before:JSON.stringify(doc.tables)};
},mobile);}
for(const mobile of [false,true]){
 const label=mobile?'手机':'桌面';
 test(label+' 编辑页解除关联会保存新正文到回收站，日历全部字段不变',async t=>{
  const page=await fixture(t,mobile,'off'),target=await setup(page,mobile);await open(page,mobile,target.id);await page.locator('#diaryContent').fill('Unsubmitted new journal text');
  await page.locator('#journalUnlinkCalendar').click();await settle(page);const value=await read(page,mobile,target.id);
  assert(value.details.trashedAt>0);assert.equal(value.details.calendarLink.active,false);assert.equal(await page.evaluate(({mobile,before})=>JSON.stringify((mobile?MobileDiary.getDoc():loadDiaryDoc()).tables)===before,{mobile,before:target.before}),true);
  assert.equal(await page.evaluate(({mobile,id})=>ChronicleDiaryNative.visibleBody((mobile?MobileDiary.getDoc():loadDiaryDoc()).diary.entries[id].content),{mobile,id:target.id}),'Unsubmitted new journal text');
  assert.equal(await page.evaluate(mobile=>ChronicleCalendarJournal.getLink(mobile?MobileDiary.getDoc():loadDiaryDoc(),'synthetic','2026-10-8'),mobile),null);
 });
 test(label+' 关闭关联编辑页不执行解除，明确按钮才移回收站',async t=>{
  const page=await fixture(t,mobile,'off'),target=await setup(page,mobile),before=await read(page,mobile,target.id);await open(page,mobile,target.id);
  if(mobile)await page.evaluate(()=>MobileJournalFeatures.end());else await page.evaluate(()=>closeDiaryEditor());
  assert.deepEqual(await read(page,mobile,target.id),before);assert.equal(await page.evaluate(({mobile,before})=>JSON.stringify((mobile?MobileDiary.getDoc():loadDiaryDoc()).tables)===before,{mobile,before:target.before}),true);
 });
 test(label+' 解除保存失败回退原关联与日历，未提交正文可重试',async t=>{
  const page=await fixture(t,mobile,'off'),target=await setup(page,mobile),before=await read(page,mobile,target.id);await open(page,mobile,target.id);await page.locator('#diaryContent').fill('Draft survives failed unlink');
  await page.evaluate(mobile=>{if(mobile)__failFlush=true;else{const save=window.saveDiaryDoc;window.saveDiaryDoc=()=>{window.saveDiaryDoc=save;throw Error('Synthetic disk failure');};}},mobile);
  await page.locator('#journalUnlinkCalendar').click();await settle(page);
  assert.deepEqual(await read(page,mobile,target.id),before);assert.equal(await page.evaluate(({mobile,before})=>JSON.stringify((mobile?MobileDiary.getDoc():loadDiaryDoc()).tables)===before,{mobile,before:target.before}),true);
  if(mobile){const draft=await page.evaluate(id=>JSON.parse(localStorage.getItem('chronicle.draft.'+id)),target.id);assert.equal(draft.body,'Draft survives failed unlink');}
  else {assert.equal(await page.locator('#diaryContent').inputValue(),'Draft survives failed unlink');assert.match(await page.locator('#journalEditorStatus').textContent(),/未能保存/);}
 });
 test(label+' 解除按钮大字窄屏不溢出且触摸高度至少44px',async t=>{
  const page=await fixture(t,mobile,'off'),target=await setup(page,mobile);await page.setViewportSize({width:320,height:900});await open(page,mobile,target.id);
  // 手机的编辑页是从右侧推进来的整屏页，电脑的编辑窗也有一小段进场：等进场动画播完再量位置（播的过程中带着位移）。
  await page.evaluate(()=>Promise.allSettled(document.getAnimations().filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation=>animation.finished)));
  await page.locator('#journalUnlinkCalendar').evaluate(button=>button.style.fontSize='32px');
  const rect=await page.locator('#journalUnlinkCalendar').evaluate(button=>button.getBoundingClientRect().toJSON());assert(rect.left>=0&&rect.right<=320&&rect.height>=44);
  await page.locator('#journalUnlinkCalendar').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(root,'.mac-build/calendar-unlink-20261008/impl/'+(mobile?'mobile':'desktop')+'-320-32.png')});
 });
}
