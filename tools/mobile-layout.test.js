const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native'),Source=require('../shared/diary-import-source');
const root=path.resolve(__dirname,'..');let server,browser,origin;
function makeSeed(){
 const task=text=>({id:'same-id',text,done:false,createdAt:1});
 const tables={a:{name:'甲表',data:{'2026-10-6':{text:'合成月历正文完整汉字',color:'green',tags:['计划']}},todos:[task('甲任务')],todoData:{}},b:{name:'乙表',data:{},todos:[task('乙任务')],todoData:{}},archive:{name:'归档表',archived:true,data:{},todos:[task('不可显示任务')],todoData:{}}};
 const doc=Model.docFromLegacy(tables,[]);
 doc.diary.categories={work:{name:'工作',order:0,updatedAt:1},study:{name:'学习与生活',order:1,updatedAt:1}};
 const tags=['游戏','电影','acgn随想','句子','阅读','其它','电视剧','galgame/日系文字冒险游戏','动画观后感','比较重要吧','笔记','超长标签用于检查小屏幕自动换行而不是横向裁切'];
 Model.saveDiaryEntry(doc,{id:'memory',date:'2025-10-2',title:'那年今日的合成日记',content:'合成回忆的第一段正文。\n这里保留原来可读的摘要，筛选不会遮挡它。',category:'work',tags,images:[]});
 const original={version:1,sourceApp:'一本日记',batchId:'synthetic',recordId:'entry',record:{createTime:Date.parse('2025-10-01T04:34:56.789Z'),recordTime:Date.parse('2025-10-01T04:34:56.789Z'),updateTime:Date.parse('2025-10-01T04:34:56.789Z'),device:'旧设备',weather:'晴',temperature:'20℃',address:'旧地点',latitude:31.2,longitude:121.4,unknown:{preserve:true}},presentation:[],assets:[]};
 const content=Source.pack('原生日记正文',original);
 Model.saveDiaryEntry(doc,{id:'old',date:'2025-10-1',title:'已有日记',content,mood:'平静',tags:[],images:[]});
 for(let i=0;i<70;i++){tables.a.todos.push({id:'layout-'+i,text:'合成待办 '+i+' 长正文用于检验大字体换行',done:false,createdAt:i+2});Model.saveDiaryEntry(doc,{id:'layout-'+i,date:'2026-10-2',title:'合成日记 '+i,content:'这是隔离浏览器里的合成正文，用来检查列表空间。',tags:[],images:[]});}Model.applyLegacyChanges(doc,tables,[]);return {tables,doc,content};
}
before(async()=>{
 server=http.createServer((req,res)=>{const url=new URL(req.url,'http://localhost');let file;
  if(url.pathname==='/index.html')file=path.join(root,'mobile/www/index.html');
  else if(/^\/(js|css|vendor)\/[a-zA-Z0-9_./-]+$/.test(url.pathname)&&!url.pathname.includes('..'))file=url.pathname.startsWith('/js/shared/')?path.join(root,'shared',path.basename(url.pathname)):path.join(root,'mobile/www',url.pathname);
  if(!file){res.writeHead(404);res.end();return;}
  try{res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream');res.end(fs.readFileSync(file));}catch(_){res.writeHead(404);res.end();}
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});
async function fixture(t){
 const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai',locale:'zh-CN'});
 const weather=[],external=[];await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin)return route.continue();if(url.hostname==='api.open-meteo.com'){weather.push(url.toString());return route.fulfill({contentType:'application/json',body:JSON.stringify({current:{temperature_2m:22,weather_code:1,time:1790913600}})});}external.push(url.toString());return route.abort();});
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.clock.install({time:new Date('2026-10-02T04:00:00Z')});
 const seed=makeSeed();await page.addInitScript(seed=>{
  if(!localStorage.getItem('legacyData')){localStorage.setItem('legacyData',JSON.stringify({tables:seed.tables,customTags:[]}));localStorage.setItem('currentTableId','a');localStorage.setItem('syncDoc',JSON.stringify(seed.doc));localStorage.setItem('syncConfig',JSON.stringify({enabled:false,username:'fixture',password:'fixture'}));}
  window.mockNative={locationCalls:0,deviceCalls:0,locationResult:{status:'denied'},authResult:'ok',reminders:[],savedDocuments:[]};
  window.Capacitor={isNativePlatform:()=>false,Plugins:{JournalContext:{
   async getDevice(){window.mockNative.deviceCalls++;return {name:'测试手机',platform:'Android',osVersion:'14',appVersion:'2.0.0'};},
   async locate(){window.mockNative.locationCalls++;return window.mockNative.locationResult;},
   async getPreferences(){return {privacyLock:localStorage.getItem('testNativeLock')==='true',reminderEnabled:false,reminderHour:21,reminderMinute:0,...JSON.parse(localStorage.getItem('testReminder')||'{}')};},
   async authenticate(){return {status:window.mockNative.authResult};},async setPrivacyLock({enabled}){localStorage.setItem('testNativeLock',String(enabled));return {status:'ok'};},
   async setReminder(value){window.mockNative.reminders.push(value);localStorage.setItem('testReminder',JSON.stringify({reminderEnabled:value.enabled,reminderHour:value.hour,reminderMinute:value.minute,reminderCustom:value.custom,reminderMessage:value.message}));return {status:'ok'};},async saveDocument(value){window.mockNative.savedDocuments.push(value);return {status:'ok'};},
   async requestMicrophone(){return {status:'denied'};},async openMap(){return {status:'ok'};}
  },App:{addListener(name,cb){if(name==='appStateChange'){window.mockNative.appCallbacks=window.mockNative.appCallbacks||[];window.mockNative.appCallbacks.push(cb);window.mockNative.appState=value=>window.mockNative.appCallbacks.forEach(fn=>fn(value));}return Promise.resolve({remove(){}});}}}};
 },seed);
 await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.MobileChronicle&&window.MobileDiary.getDoc()?.diary);
 t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.deepEqual(external,[],'No external requests');});return {page,seed,weather,external};
}
async function openJournalFold(page,id){const foldId=await page.locator('#'+id).evaluate(node=>(node.tagName==='DETAILS'?node:node.closest('details')).id);const fold=page.locator('#'+foldId);if(!await fold.evaluate(node=>node.open))await fold.locator(':scope > summary').click();}
async function openSettingsPanel(page,key){if(!await page.locator('#settingsMask').isVisible())await page.locator('#settingsBtn').click();await page.locator('[data-settings-section='+key+']').click();}

const sizes=[{width:320,height:740},{width:390,height:844},{width:600,height:740},{width:840,height:740},{width:1000,height:800}];
const panes=['calendar','diary','memos','todo','usage','review'];
const settle=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
test('五种窗口、六模块与32px正文：只显示当前模块，列表占据主体且没有横溢',async t=>{
 const {page}=await fixture(t);const original=await page.evaluate(()=>CalendarSyncModel.stableStringify(MobileDiary.getDoc()));
 for(const large of [false,true]){
  if(large)await page.evaluate(()=>{for(const key of ['calendar','diary','memos','tasks','usage','review','editor'])ChronicleFonts.set(key,32);});
  for(const size of sizes){await page.setViewportSize(size);await settle(page);
   for(const pane of panes){await page.locator('[data-pane='+pane+']').click();await settle(page);
    const metrics=await page.evaluate(()=>{const active=document.querySelector('.app-body > .pane.visible'),body=document.getElementById('appBody').getBoundingClientRect(),list=document.querySelector('#paneDiary.visible #diaryList, #paneTodo.visible #todoList'),r=list?.getBoundingClientRect();return{panes:[...document.querySelectorAll('.app-body > .pane')].filter(el=>getComputedStyle(el).display!=='none').map(el=>el.id),width:active.getBoundingClientRect().width,bodyWidth:body.width,list:r&&{top:r.top,height:r.height,bodyHeight:body.height},overflow:document.documentElement.scrollWidth>innerWidth,innerOverflow:active.scrollWidth>active.clientWidth+1,nav:[...document.querySelectorAll('.nav-item')].map(el=>({w:el.getBoundingClientRect().width,h:el.getBoundingClientRect().height}))};});
    assert.deepEqual(metrics.panes,['pane'+pane[0].toUpperCase()+pane.slice(1)],JSON.stringify({size,pane,large,metrics}));assert.ok(metrics.width>=metrics.bodyWidth*.95);assert.equal(metrics.overflow,false);assert.equal(metrics.innerOverflow,false,JSON.stringify({size,pane,large,metrics}));
    assert.equal(await page.locator('.month-navigation').isVisible(),pane==='calendar');assert.equal(await page.locator('#tableTabs').isVisible(),pane==='calendar');
    if(pane==='calendar'){const cell=await page.locator('.day-text').first().evaluate(el=>({height:el.getBoundingClientRect().height,line:parseFloat(getComputedStyle(el).lineHeight),cell:el.parentElement.getBoundingClientRect().toJSON(),text:el.getBoundingClientRect().toJSON()}));assert.ok(cell.height>=cell.line-.5,'月历至少完整一行正文（允许亚像素取整） '+JSON.stringify(cell));assert.ok(cell.text.bottom<=cell.cell.bottom+1,'正文没有被日期格裁半 '+JSON.stringify(cell));}
    for(const n of metrics.nav)assert.ok(n.w>=44&&n.h>=44);
    if(metrics.list){assert.ok(metrics.list.top<=300,JSON.stringify({size,pane,large,metrics}));assert.ok(metrics.list.height/metrics.list.bodyHeight>=.65,JSON.stringify({size,pane,large,metrics}));}
   }
   await page.locator('#settingsBtn').click();for(const section of ['general','appearance','record','privacy','data','sync']){await page.locator('[data-settings-section='+section+']').click();assert.equal(await page.locator('#settingsSheet').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);}await page.locator('#settingsCloseBtn').click();
  }
 }
 assert.equal(await page.evaluate(()=>CalendarSyncModel.stableStringify(MobileDiary.getDoc())),original,'浏览、字号与折叠不写入日记同步内容');
});
test('日记筛选保持选择且能清除；那年今日与记录模式从筛选可达',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();assert.equal(await page.locator('#diaryCategoryChips').isVisible(),false);
 await openJournalFold(page,'diaryFilters');await page.locator('#diaryCategoryChips').getByRole('button',{name:'未分类',exact:true}).click();await page.locator('#diaryFilters > summary').click();assert.equal(await page.locator('#diaryFilterSummary').getAttribute('data-active'),'true');
 await openJournalFold(page,'diaryFilters');assert.equal(await page.locator('#diaryCategoryChips').getByRole('button',{name:'未分类',exact:true}).getAttribute('aria-pressed'),'true');assert.equal(await page.locator('#mobileRecordToolbar').isVisible(),true);await page.locator('#diaryClearFilters').click();assert.equal(await page.locator('#diaryFilterSummary').textContent(),'筛选');await page.locator('#diaryFilters > summary').press('Escape');assert.equal(await page.locator('#diaryFilters').evaluate(el=>el.open),false);
});
test('筛选分组在窄屏、横屏及展开屏均可滚动操作，回忆正文独立于筛选',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();
 const before=await page.evaluate(()=>CalendarSyncModel.stableStringify(MobileDiary.getDoc()));
 const out=path.join(root,'.mac-build/mobile-filter-typography-20261107');fs.mkdirSync(out,{recursive:true});
 for(const size of [{width:320,height:740},{width:390,height:844},{width:740,height:390},{width:840,height:740}]){
  await page.setViewportSize(size);await settle(page);await openJournalFold(page,'diaryFilters');
  const panel=page.locator('.diary-filter-panel');
  // “筛选”面板弹出时有一小段进场（从上方 4px 处淡入到位）：等它播完再量位置，免得把进场途中的位移算进去。
  await panel.evaluate(el=>Promise.allSettled(el.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished)));
  const metrics=await panel.evaluate(el=>{const r=el.getBoundingClientRect(),body=el.querySelector('.diary-filter-body'),h=el.querySelector('.diary-filter-header');return{x:r.x,right:r.right,bottom:r.bottom,width:r.width,scroll:el.scrollWidth,header:h.getBoundingClientRect().top,bodyHeight:body.clientHeight,bodyScroll:body.scrollHeight};});
  assert(metrics.x>=0&&metrics.right<=size.width+1&&metrics.bottom<=size.height,'筛选不超出屏幕 '+JSON.stringify({size,metrics}));assert(metrics.scroll<=metrics.width+1);
  assert.equal(await page.locator('#diaryFilters #diaryOnThisDay').count(),0,'回忆正文不在筛选里');
  await page.locator('#diaryOnThisDayShowBtn').scrollIntoViewIfNeeded();const toggle=await page.locator('#diaryOnThisDayShowBtn').boundingBox();assert.equal(toggle.width,36);assert.equal(toggle.height,22);
  assert.equal(await panel.locator('.diary-filter-header').evaluate(el=>el.getBoundingClientRect().top),metrics.header,'完成与清除保持可达');
  await page.locator('#diaryFiltersDone').click();assert.equal(await page.locator('#diaryFilters').evaluate(el=>el.open),false);assert.equal(await page.locator('#diaryFilterSummary').evaluate(el=>el===document.activeElement),true);
  await openJournalFold(page,'diaryFilters');await panel.locator('.diary-filter-body').evaluate(el=>el.scrollTop=0);await page.screenshot({path:path.join(out,'filters-'+size.width+'x'+size.height+'.png')});
  await page.locator('#diaryFiltersDone').click();
 }
 await page.setViewportSize({width:390,height:844});await page.locator('#diaryOnThisDay .diary-memory-toggle').click();assert.equal(await page.locator('.diary-memory-preview').isVisible(),true);await page.screenshot({path:path.join(out,'diary-memory.png')});
 await openJournalFold(page,'diaryFilters');await page.locator('#diaryOnThisDayShowBtn').uncheck();assert.equal(await page.locator('#diaryOnThisDay').isVisible(),false);await page.locator('#diaryOnThisDayShowBtn').check();await page.locator('#diaryFiltersDone').click();assert.equal(await page.locator('.diary-memory-preview').isVisible(),true);
 assert.equal(await page.evaluate(()=>CalendarSyncModel.stableStringify(MobileDiary.getDoc())),before,'筛选和回忆不修改记录');
});
test('反复展开折叠保留列表滚动、待办草稿、日记编辑节点和选择区',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=todo]').click();await page.locator('#todoInput').fill('没有提交的草稿');await openJournalFold(page,'todoDetails');await page.locator('#todoDueDate').fill('2026-10-12');await page.locator('#todoDetails > summary').click();await page.locator('#todoList').evaluate(el=>el.scrollTop=400);
 for(const size of [sizes[3],sizes[0],sizes[2],sizes[1]]){await page.setViewportSize(size);await settle(page);assert.equal(await page.locator('#todoInput').inputValue(),'没有提交的草稿');assert.equal(await page.locator('#todoDueDate').inputValue(),'2026-10-12');assert.equal(await page.locator('#todoList').evaluate(el=>el.scrollTop),400);}
 await page.locator('[data-pane=diary]').click();await page.locator('#diaryList').evaluate(el=>el.scrollTop=400);for(const size of [sizes[3],sizes[0],sizes[1]]){await page.setViewportSize(size);await settle(page);assert.equal(await page.locator('#diaryList').evaluate(el=>el.scrollTop),400);}
 await page.locator('#diaryNewBtn').click();await page.locator('#diaryContent').fill('尚未保存的正文和选区');await page.evaluate(()=>{window.layoutArea=document.getElementById('diaryContent');layoutArea.focus();layoutArea.setSelectionRange(2,6);window.layoutDoc=CalendarSyncModel.stableStringify(MobileDiary.getDoc());});
 for(const size of [sizes[3],sizes[0],sizes[1]]){await page.setViewportSize(size);await settle(page);assert.deepEqual(await page.evaluate(()=>({same:layoutArea===document.getElementById('diaryContent'),body:layoutArea.value,start:layoutArea.selectionStart,end:layoutArea.selectionEnd,unchanged:layoutDoc===CalendarSyncModel.stableStringify(MobileDiary.getDoc())})),{same:true,body:'尚未保存的正文和选区',start:2,end:6,unchanged:true});}
});
