const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native'),Source=require('../shared/diary-import-source');
const root=path.resolve(__dirname,'..');let server,browser,origin;
const zlib=require('node:zlib');
/** 合成的纯色 PNG（测试用）。 */
function png(width,height,[r,g,b]=[68,124,108]){
 const row=Buffer.alloc(1+width*3);for(let x=0;x<width;x++){row[1+x*3]=r;row[2+x*3]=g;row[3+x*3]=b;}
 const chunk=(type,data)=>{const length=Buffer.alloc(4);length.writeUInt32BE(data.length);const body=Buffer.concat([Buffer.from(type),data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(zlib.crc32(body)>>>0);return Buffer.concat([length,body,crc]);};
 const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(Buffer.concat(Array.from({length:height},()=>row)))),chunk('IEND',Buffer.alloc(0))]);
}
function makeSeed(){
 const task=text=>({id:'same-id',text,done:false,createdAt:1});
 const tables={a:{name:'甲表',data:{},todos:[task('甲任务')],todoData:{}},b:{name:'乙表',data:{},todos:[task('乙任务')],todoData:{}},archive:{name:'归档表',archived:true,data:{},todos:[task('不可显示任务')],todoData:{}}};
 const doc=Model.docFromLegacy(tables,[]);
 const original={version:1,sourceApp:'一本日记',batchId:'synthetic',recordId:'entry',record:{createTime:Date.parse('2025-10-01T04:34:56.789Z'),recordTime:Date.parse('2025-10-01T04:34:56.789Z'),updateTime:Date.parse('2025-10-01T04:34:56.789Z'),device:'旧设备',weather:'晴',temperature:'20℃',address:'旧地点',latitude:31.2,longitude:121.4,unknown:{preserve:true}},presentation:[],assets:[]};
 const content=Source.pack('原生日记正文',original);
 Model.saveDiaryEntry(doc,{id:'old',date:'2025-10-1',title:'已有日记',content,mood:'平静',tags:[],images:[]});
 return {tables,doc,content};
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
async function fixture(t,{preferences=false,diary=null}={}){
 const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai',locale:'zh-CN'});
 const weather=[],external=[];await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin)return route.continue();if(url.hostname==='api.open-meteo.com'){weather.push(url.toString());return route.fulfill({contentType:'application/json',body:JSON.stringify({current:{temperature_2m:22,weather_code:1,time:1790913600}})});}external.push(url.toString());return route.abort();});
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.clock.install({time:new Date('2026-10-02T04:00:00Z')});
 const seed={...makeSeed(),preferences};if(diary)diary(seed.doc);await page.addInitScript(seed=>{
  if(!localStorage.getItem('legacyData')){localStorage.setItem('legacyData',JSON.stringify({tables:seed.tables,customTags:[]}));localStorage.setItem('currentTableId','a');localStorage.setItem('syncDoc',JSON.stringify(seed.doc));localStorage.setItem('syncConfig',JSON.stringify({enabled:false,username:'fixture',password:'fixture'}));}
  if(!localStorage.getItem('chronicle.autoContext'))localStorage.setItem('chronicle.autoContext','prompt');
  window.mockNative={locationCalls:0,deviceCalls:0,locationResult:{status:'denied'},authResult:'ok',reminders:[],savedDocuments:[]};
  window.Capacitor={isNativePlatform:()=>false,Plugins:{JournalContext:{
   async getDevice(){window.mockNative.deviceCalls++;return {name:'测试手机',platform:'Android',osVersion:'14',appVersion:'2.0.0'};},
   async locate(){window.mockNative.locationCalls++;return window.mockNative.locationResult;},
   async getPreferences(){return {privacyLock:localStorage.getItem('testNativeLock')==='true',reminderEnabled:false,reminderHour:21,reminderMinute:0,...JSON.parse(localStorage.getItem('testReminder')||'{}')};},
   async authenticate(){return {status:window.mockNative.authResult};},async setPrivacyLock({enabled}){localStorage.setItem('testNativeLock',String(enabled));return {status:'ok'};},
   async setReminder(value){window.mockNative.reminders.push(value);localStorage.setItem('testReminder',JSON.stringify({reminderEnabled:value.enabled,reminderHour:value.hour,reminderMinute:value.minute,reminderCustom:value.custom,reminderMessage:value.message}));return {status:'ok'};},async saveDocument(value){window.mockNative.savedDocuments.push(value);return {status:'ok'};},
   async requestMicrophone(){return {status:'denied'};},async openMap(){return {status:'ok'};}
  },App:{addListener(name,cb){if(name==='appStateChange'){window.mockNative.appCallbacks=window.mockNative.appCallbacks||[];window.mockNative.appCallbacks.push(cb);window.mockNative.appState=value=>window.mockNative.appCallbacks.forEach(fn=>fn(value));}return Promise.resolve({remove(){}});}}}};
  if(seed.preferences)Capacitor.Plugins.Preferences={get:async({key})=>({value:localStorage.getItem(key)}),set:async({key,value})=>{localStorage.setItem(key,value);if(window.__pauseDateCommit&&key==='syncDoc'&&value.includes('已提交的第一版')){window.__pauseDateCommit=false;window.__dateRestoreCommitted=true;await new Promise(resolve=>window.__releaseDateCommit=resolve);}}};
 },seed);
 await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.MobileChronicle&&window.MobileDiary.getDoc()?.diary);
 t.after(async()=>{await context.close();assert.deepEqual(errors,[]);});return {page,seed,weather,external};
}
async function openJournalFold(page,id){const foldId=await page.locator('#'+id).evaluate(node=>(node.tagName==='DETAILS'?node:node.closest('details')).id);const fold=page.locator('#'+foldId);if(!await fold.evaluate(node=>node.open))await fold.locator(':scope > summary').click();}
// 弹层是否开着：看状态（show 类），不看画面——关闭时状态立即生效，没开“减少动态效果”时画面还带着 is-leaving 多留一小会儿播退场动画。
const layerShown=(page,selector)=>page.locator(selector).evaluate(node=>node.classList.contains('show'));
// 弹层已关闭：状态立即生效；退场动画播完后画面上也确实不再显示（没有卡在退场状态）。
async function assertLayerClosed(page,selector,message){assert.equal(await layerShown(page,selector),false,message);await page.locator(selector).waitFor({state:'hidden',timeout:5000});assert.equal(await page.locator(selector).evaluate(node=>node.classList.contains('is-leaving')||node.hasAttribute('aria-hidden')),false,'退场结束后不留退场标记');}
async function openSettingsPanel(page,key){if(!await layerShown(page,'#settingsMask'))await page.locator('#settingsBtn').click();await page.locator('[data-settings-section='+key+']').click();if(key==='sync'&&!await page.locator('#syncConnectionFold').evaluate(node=>node.open))await page.locator('#syncConnectionFold>summary').click();}
test('Android六工作区、跨表待办同ID定位与归档排除',async t=>{
 const {page}=await fixture(t);assert.equal(await page.locator('.nav-item').count(),6);
 await page.locator('[data-pane=todo]').click();assert.equal(await page.locator('#todoList .todo-item').count(),1);await page.locator('#todoTableFilter').selectOption('');assert.equal(await page.locator('#todoList .todo-item').count(),2);
 await page.locator('#todoList .todo-item').filter({hasText:'乙任务'}).locator('.todo-check').click();
 const state=await page.evaluate(()=>window.MobileChronicle.getTables());assert.equal(state.b.todos[0].done,true);assert.equal(state.a.todos[0].done,false);assert.equal(state.archive.todos[0].done,false);
 await page.locator('[data-pane=review]').click();assert.equal(await page.locator('#paneReview').isVisible(),true);assert.deepEqual(await page.locator('#mobileReviewContent .review-card-label').allTextContents(),['记录了的日子','日记','已完成待办','未完成待办']);await page.locator('.mobile-review-view-select').selectOption('statistics');assert.match(await page.locator('#mobileReviewContent').textContent(),/未完成待办 \d+ · 已完成 \d+/);
});
test('旧日记展示原生详情，不请求设备定位；保存保留原毫秒与Source封存',async t=>{
 const {page,seed}=await fixture(t);await page.evaluate(()=>MobileDiary.openEditor('old'));
 assert.equal(await page.locator('#diarySourceDetails').count(),0);assert.equal(await page.locator('#diaryContent').inputValue(),'原生日记正文');assert.equal(await page.locator('#journalDevice').inputValue(),'旧设备');assert.equal(await page.locator('#journalTime').inputValue(),'12:34');
 assert.equal(await page.evaluate(()=>mockNative.deviceCalls),0);assert.equal(await page.evaluate(()=>mockNative.locationCalls),0);
 await page.locator('#diaryTitle').fill('更改标题');await page.locator('#diarySaveBtn').click();const saved=await page.evaluate(()=>MobileDiary.getDoc().diary.entries.old);
 assert.equal(saved.details.occurredAt,Date.parse('2025-10-01T04:34:56.789Z'));assert.equal(saved.mood,'平静');assert.equal(Source.unpack(saved.content).capsule,Source.unpack(seed.content).capsule);
 assert.equal(Model.listDiaryRevisions(await page.evaluate(()=>MobileDiary.getDoc()),'old').length,1);
});
test('首次当日日记先询问，定位拒绝不阻止保存；同意后天气仅发近似坐标',async t=>{
 const {page,weather}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();assert.equal(await page.locator('.journal-consent').count(),1);assert.equal(await page.evaluate(()=>mockNative.locationCalls),0);
 await page.locator('.journal-consent').getByRole('button',{name:'开启',exact:true}).click();await page.waitForFunction(()=>mockNative.locationCalls===1);await page.locator('#diaryContent').fill('拒绝定位仍可保存');await page.locator('#diarySaveBtn').click();await assertLayerClosed(page,'#diaryEditor','定位被拒绝也能保存并关闭编辑页');
 await page.evaluate(()=>{mockNative.locationResult={status:'ok',latitude:31.23456,longitude:121.45679,accuracy:15,capturedAt:Date.now(),address:'测试地点'};});
 await page.locator('#diaryNewBtn').click();assert.equal(await page.locator('.journal-consent').count(),0);
 await openJournalFold(page,'journalMoreInfo');await page.getByRole('button',{name:'获取当前位置与天气',exact:true}).click();
 await page.waitForFunction(()=>document.getElementById('journalTemperature').value==='22℃');assert.equal(weather.length,1);const url=new URL(weather[0]);assert.equal(url.searchParams.get('latitude'),'31.23');assert.equal(url.searchParams.get('longitude'),'121.46');
});
test('本机自动草稿经重载恢复，明确取消后丢弃，不写同步日记',async t=>{
 const {page}=await fixture(t);const before=await page.evaluate(()=>localStorage.getItem('syncDoc'));
 await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();await page.locator('#diaryContent').fill('未提交的本机草稿');await page.locator('#journalFormat').selectOption('markdown');
 await page.waitForFunction(()=>Boolean(localStorage.getItem('chronicle.draft.new')));assert.equal(await page.evaluate(()=>localStorage.getItem('syncDoc')),before);
 await page.reload();await page.waitForFunction(()=>window.MobileDiary?.getDoc());await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();await page.locator('.journal-draft-banner').getByRole('button',{name:'恢复草稿'}).click();assert.equal(await page.locator('#diaryContent').inputValue(),'未提交的本机草稿');assert.equal(await page.locator('#journalFormat').inputValue(),'markdown');assert.equal(await page.locator('.cmd-toolbar').isVisible(),true);
 await page.locator('#diaryCancelBtn').click();assert.equal(await page.evaluate(()=>localStorage.getItem('chronicle.draft.new')),null);assert.equal(await page.evaluate(()=>localStorage.getItem('syncDoc')),before);
});
test('移动PIN锁验证失败仍遮挡，成功才解锁；提醒需显式启用',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await openSettingsPanel(page,'privacy');await page.getByRole('button',{name:'设置 PIN',exact:true}).click();
 await page.getByLabel('新 PIN（4–12 位数字）',{exact:true}).fill('2468');await page.getByLabel('再次确认',{exact:true}).fill('2468');await page.getByRole('button',{name:'保存隐私锁'}).click();
 await page.waitForFunction(()=>document.getElementById('journalLockState').textContent.includes('已启用'));await page.evaluate(()=>{mockNative.appState({isActive:false});});
 await page.waitForFunction(()=>document.documentElement.classList.contains('journal-locked'));assert.equal(await page.locator('#journalLockScreen').isVisible(),true);
 await page.getByLabel('解锁 PIN',{exact:true}).fill('0000');await page.locator('#journalLockScreen').getByRole('button',{name:'解锁',exact:true}).click();await page.waitForFunction(()=>document.getElementById('journalLockScreen').textContent.includes('验证失败'));assert.equal(await page.locator('#journalLockScreen').isVisible(),true);
 await page.getByLabel('解锁 PIN',{exact:true}).fill('2468');await page.locator('#journalLockScreen').getByRole('button',{name:'解锁',exact:true}).click();await page.waitForFunction(()=>!document.documentElement.classList.contains('journal-locked'));assert.equal(await page.locator('#journalLockScreen').isVisible(),false);
 assert.equal(await page.evaluate(()=>mockNative.reminders.length),0);await page.locator('#journalReminder').check();await page.waitForFunction(()=>mockNative.reminders.length===1);assert.equal(await page.evaluate(()=>mockNative.reminders[0].enabled),true);
});
test('图片和音频原字节保留，完整备份包含附件与尚未提交草稿的附件',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();
 const result=await page.evaluate(async()=>{
  const canvas=document.createElement('canvas');canvas.width=2;canvas.height=2;canvas.getContext('2d').fillRect(0,0,2,2);const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  const wav=new Uint8Array(48),view=new DataView(wav.buffer);const text=(at,s)=>[...s].forEach((c,i)=>wav[at+i]=c.charCodeAt(0));text(0,'RIFF');view.setUint32(4,40,true);text(8,'WAVE');text(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,8000,true);view.setUint32(28,16000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,4,true);
  const image=new File([png],'原图.png',{type:'image/png'}),audio=new File([wav],'原音频.wav',{type:'audio/wav'});
  window.expectedMedia=[await CalendarMediaStore.hashBytes(new Uint8Array(await image.arrayBuffer())),await CalendarMediaStore.hashBytes(wav)];
  // 先写正文，再加附件：图片插在正文光标处（图文编辑），音频是附件。
  const area=document.getElementById('diaryContent');area.value='含原附件的日记';area.dispatchEvent(new Event('input',{bubbles:true}));area.focus();area.setSelectionRange(area.value.length,area.value.length);
  await MobileJournalFeatures.addFiles([image,audio]);return window.expectedMedia;
 });
 await page.waitForFunction(()=>Boolean(localStorage.getItem('chronicle.draft.new')));
 assert.match(await page.locator('#diaryContent').inputValue(),/^含原附件的日记\n!\[\]\(chronicle-asset:img_[a-f0-9]+\)$/);
 const draftBackup=await page.evaluate(async()=>{
  const draft=JSON.parse(localStorage.getItem('chronicle.draft.new'));const bundle=await ChronicleDiaryBackup.createBundle({doc:MobileDiary.getDoc(),storageData:{chronicleMobileDiaryDrafts:{'chronicle.draft.new':draft}},mediaStore:MobileDiary.getMedia()});return{files:bundle.files.map(f=>f.sha256),draft:Boolean(bundle.storageData.chronicleMobileDiaryDrafts['chronicle.draft.new'])};
 });assert.equal(draftBackup.draft,true);for(const hash of result)assert.ok(draftBackup.files.includes(hash));assert.equal(await page.locator('#journalAttachmentCount').textContent(),'1','图片在正文里，“附件与工具”里只有音频');
 await page.locator('#diarySaveBtn').click();const media=await page.evaluate(async()=>{
  const entry=CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).find(e=>e.id!=='old');const values=[];
  for(const asset of entry.attachments){const bytes=await MobileDiary.getMedia().readFile(asset.original.path);const url=await MobileDiary.getMedia().urlForAttachment(asset);values.push({kind:asset.kind,sha:await CalendarMediaStore.hashBytes(bytes),type:(await fetch(url)).headers.get('content-type')});}return values;
 });assert.deepEqual(media.map(x=>x.sha),result);assert.deepEqual(media.map(x=>x.kind),['image','audio']);assert.deepEqual(media.map(x=>x.type),['image/png','audio/wav']);
});
test('手机原生编辑与平板回顾布局无横向溢出，正文位于首屏',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>MobileDiary.openEditor('old'));
 assert.equal(await page.locator('#diaryEditor').evaluate(el=>el.scrollWidth<=el.clientWidth),true);const body=await page.locator('#diaryContent').boundingBox();assert.ok(body.y<650);
 const directory=path.join(root,'.mac-build/android-native-preview');fs.mkdirSync(directory,{recursive:true});await page.screenshot({path:path.join(directory,'phone-editor.png'),animations:'disabled'});
 await page.locator('#diaryCancelBtn').click();await page.setViewportSize({width:830,height:760});await page.locator('[data-pane=review]').click();assert.equal(await page.locator('#paneReview').evaluate(el=>el.scrollWidth<=el.clientWidth),true);await page.screenshot({path:path.join(directory,'tablet-review.png'),animations:'disabled'});
});
test('Markdown预览不执行脚本，也不自动加载外链媒体',async t=>{
 const {page,external}=await fixture(t);await page.evaluate(()=>MobileDiary.openEditor('old'));
 await page.locator('#diaryContent').fill('# 标题\n<img src="https://tracker.invalid/pixel" onerror="window.previewExecuted=true">\n![a](https://tracker.invalid/markdown)\n<video poster="https://tracker.invalid/poster"><source src="https://tracker.invalid/video"></video>\n<script>window.previewExecuted=true</script>\n[允许用户点击](https://example.invalid/)');
 await page.locator('#journalFormat').selectOption('markdown');
 await page.locator('.cmd-button[data-mode=preview]').click();assert.equal(await page.locator('.cmd-preview h1').textContent(),'标题');
 assert.equal(await page.locator('.cmd-preview img, .cmd-preview video, .cmd-preview script').count(),0);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));assert.deepEqual(external,[]);assert.equal(await page.evaluate(()=>Boolean(window.previewExecuted)),false);
});
test('取消编辑后迟到的麦克风流立即停止，不开始录音',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();
 await page.evaluate(()=>{mockNative.microphoneRequested=false;mockNative.trackStops=0;mockNative.recorderStarts=0;Capacitor.Plugins.JournalContext.requestMicrophone=async()=>({status:'ok'});Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:()=>{mockNative.microphoneRequested=true;return new Promise(resolve=>{window.resolveMicrophone=()=>resolve({getTracks:()=>[{stop(){mockNative.trackStops++;}}]});});}}});window.MediaRecorder=class {static isTypeSupported(){return true;}start(){mockNative.recorderStarts++;}stop(){}};});
 await openJournalFold(page,'diaryAttachmentsDetails');await page.getByRole('button',{name:'录音',exact:true}).click();await page.waitForFunction(()=>mockNative.microphoneRequested);await page.locator('#diaryCancelBtn').click();await page.evaluate(()=>resolveMicrophone());await page.waitForFunction(()=>mockNative.trackStops===1);assert.equal(await page.evaluate(()=>mockNative.recorderStarts),0);
});
test('新日记改为过去日期保存后，迟到的自动地点天气不会写入',async t=>{
 const {page,weather}=await fixture(t);await page.evaluate(()=>{localStorage.setItem('chronicle.autoContext','true');Capacitor.Plugins.JournalContext.locate=()=>{mockNative.locationCalls++;return new Promise(resolve=>{window.resolveLocation=()=>resolve({status:'ok',latitude:31.234,longitude:121.456,address:'今日地点',capturedAt:Date.now()});});};});
 await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();await page.waitForFunction(()=>mockNative.locationCalls===1);await page.locator('#diaryDate').fill('2024-05-06');await page.locator('#diaryContent').fill('补记过去');await page.locator('#diarySaveBtn').click();await page.evaluate(async()=>{resolveLocation();await new Promise(resolve=>setTimeout(resolve,50));});
 const saved=await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).find(e=>e.id!=='old'));assert.equal(saved.date,'2024-5-6');assert.ok(!saved.details.location?.address);assert.ok(!saved.details.weather?.condition);assert.equal(weather.length,0);
});
test('普通文件附件保存原件，不当图片显示；PDF打印安全排版Markdown',async t=>{
 const {page,external}=await fixture(t);await page.evaluate(async()=>{const bytes=new TextEncoder().encode('%PDF-1.4\nsynthetic-original');window.testFile=await MobileDiary.getMedia().addAttachment(new File([bytes],'文档.pdf',{type:'application/pdf'}));await MobileJournalReview.openAttachment(testFile);});
 assert.equal(await page.locator('#journalAttachmentViewer img').count(),0);await page.locator('#journalAttachmentViewer').getByRole('button',{name:'保存原件'}).click();await page.waitForFunction(()=>mockNative.savedDocuments.length===1);
 assert.equal(Buffer.from(await page.evaluate(()=>mockNative.savedDocuments[0].base64),'base64').toString(),'%PDF-1.4\nsynthetic-original');await page.locator('#journalAttachmentViewer').getByRole('button',{name:'关闭'}).click();
 await page.evaluate(()=>{Capacitor.Plugins.JournalContext.printDocument=async value=>{mockNative.printedHTML=value.html;return{status:'ok'};};CalendarSyncModel.saveDiaryEntry(MobileDiary.getDoc(),{id:'md',date:'2026-10-2',title:'Markdown',content:'# 一级标题\n**粗体**\n![blocked](https://tracker.invalid/print)\n[Facepalm] [捂脸]',details:{format:'markdown'}});MobileDiary.persist();});
 await page.locator('[data-pane=review]').click();await openSettingsPanel(page,'data');await page.getByRole('button',{name:'导出 PDF',exact:true}).click();await page.waitForFunction(()=>mockNative.printedHTML);
 const html=await page.evaluate(()=>mockNative.printedHTML);assert.match(html,/<h1>一级标题<\/h1>/);assert.match(html,/<strong>粗体<\/strong>/);assert.ok(!html.includes('tracker.invalid'));assert.deepEqual(external,[]);
 const printImages=await page.evaluate(()=>new DOMParser().parseFromString(mockNative.printedHTML,'text/html').querySelectorAll('img[src^="data:image/png"]').length);assert.equal(printImages,0);assert.match(html,/\[Facepalm\] \[捂脸\]/);
 await page.getByRole('button',{name:'导出 HTML',exact:true}).click();await page.waitForFunction(()=>mockNative.savedDocuments.some(item=>item.mime==='text/html'));const exportedHTML=Buffer.from(await page.evaluate(()=>mockNative.savedDocuments.find(item=>item.mime==='text/html').base64),'base64').toString();assert.match(exportedHTML,/<h1>一级标题<\/h1>/);assert.equal(await page.evaluate(value=>new DOMParser().parseFromString(value,'text/html').querySelectorAll('img[src^="data:image/png"]').length,exportedHTML),0);assert.match(exportedHTML,/\[Facepalm\] \[捂脸\]/);assert.deepEqual(external,[]);

});
test('异步外部导入与最新本机记录合并，桌面草稿可恢复且保存未知原字段',async t=>{
 const {page}=await fixture(t);page.on('dialog',dialog=>dialog.accept());await page.locator('[data-pane=review]').click();await openSettingsPanel(page,'data');
 await page.evaluate(()=>{ChronicleDiaryImporters.parse=async()=>({format:'dayone'});ChronicleDiaryImporters.apply=async(plan,{doc})=>{window.importBaseline=structuredClone(doc);return new Promise(resolve=>{window.finishImport=()=>{CalendarSyncModel.saveDiaryEntry(importBaseline,{id:'imported',date:'2026-1-1',title:'导入条目',content:'导入正文'});resolve({doc:importBaseline,imported:1,skipped:0});};});};});
 await page.locator('input[type=file][accept=".zip,.json,application/zip,application/json"]').setInputFiles({name:'sample.json',mimeType:'application/json',buffer:Buffer.from('{}')});await page.waitForFunction(()=>window.finishImport);
 await page.evaluate(()=>{CalendarSyncModel.saveDiaryEntry(MobileDiary.getDoc(),{id:'raced',date:'2026-1-2',title:'期间新增',content:'并发正文'});MobileDiary.persist();finishImport();});await page.waitForFunction(()=>MobileDiary.getDoc().diary.entries.imported);assert.ok(await page.evaluate(()=>MobileDiary.getDoc().diary.entries.raced));
 const bundle=await page.evaluate(async()=>{const draft={entryId:null,date:'2026-10-02',title:'桌面草稿',body:'跨端草稿正文',tags:['草稿标签'],images:[],originalContent:'',fields:{details:ChronicleDiaryNative.createDetails({now:Date.now(),timeZone:'Asia/Shanghai'}),mood:'安静',attachments:[]},unknown:{keep:'exact'}};return ChronicleDiaryBackup.createBundle({doc:MobileDiary.getDoc(),storageData:{chronicleDiaryDrafts:{desktop:draft}},mediaStore:MobileDiary.getMedia()});});
 await openSettingsPanel(page,'data');await page.locator('input[type=file][accept=".json,application/json"]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))});
 await page.waitForFunction(()=>localStorage.getItem('chronicle.draft.desktop.desktop'));const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('chronicle.draft.desktop.desktop')));assert.equal(stored.editing.mood,'安静');assert.equal(stored.foreignDraft.record.unknown.keep,'exact');
 await page.evaluate(()=>{MobileChronicle.switchPane('diary');MobileDiary.openEditor(null);MobileJournalFeatures.restoreDraft('chronicle.draft.desktop.desktop');});assert.equal(await page.locator('#diaryContent').inputValue(),'跨端草稿正文');assert.equal(await page.locator('#journalMood').inputValue(),'安静');
});
test('默认模板保留Markdown、心情和外观，并沿用新记录时间',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{const saved=CalendarSyncModel.saveTemplate(MobileDiary.getDoc(),{date:'2020-1-1',title:'模板',content:'## 每日记录',mood:'专注',details:{format:'markdown',appearance:{color:'#123456'}}});localStorage.setItem('chronicle.defaultTemplate',saved.id);MobileDiary.persist();});
 await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();assert.equal(await page.locator('#diaryContent').inputValue(),'## 每日记录');assert.equal(await page.locator('#diaryDate').inputValue(),'2026-10-02');assert.equal(await page.locator('#journalMood').inputValue(),'专注');assert.equal(await page.locator('#journalFormat').inputValue(),'markdown');await page.locator('#diarySaveBtn').click();
 const saved=await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).find(e=>e.id!=='old'));assert.equal(saved.details.appearance.color,'#123456');assert.equal(saved.details.format,'markdown');assert.equal(saved.mood,'专注');
});
test('完整移动备份仅携带草稿allowlist，不导出同步凭据或本机隐私锁',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{localStorage.setItem('journalPrivacyLock','synthetic-lock-secret');localStorage.setItem('unrelatedPreference','private-preference');localStorage.setItem('chronicle.draft.new',JSON.stringify({date:'2026-10-02',title:'草稿',body:'草稿正文',editing:{id:null,images:[],attachments:[]}}));});
 await page.locator('[data-pane=review]').click();await openSettingsPanel(page,'data');await page.getByRole('button',{name:'完整备份（含原件）',exact:true}).click();await page.waitForFunction(()=>mockNative.savedDocuments.length===1);
 const text=Buffer.from(await page.evaluate(()=>mockNative.savedDocuments[0].base64),'base64').toString(),bundle=JSON.parse(text);assert.deepEqual(Object.keys(bundle.storageData),['chronicleMobileDiaryDrafts']);assert.ok(bundle.storageData.chronicleMobileDiaryDrafts['chronicle.draft.new']);assert.ok(!text.includes('synthetic-lock-secret'));assert.ok(!text.includes('private-preference'));assert.ok(!Object.hasOwn(bundle.storageData,'syncConfig'));
});

test('自定义提醒文案保存到本机并恢复，关闭提醒时修改不会开启通知',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await openSettingsPanel(page,'privacy');
 await page.locator('#journalReminderCustom').check();await page.locator('#journalReminderMessage').fill('记录今天的三件事');await page.locator('#journalReminderTime').click();await page.waitForFunction(()=>mockNative.reminders.some(value=>value.message==='记录今天的三件事'));
 assert.equal(await page.locator('#journalReminder').isChecked(),false);assert.ok(await page.evaluate(()=>mockNative.reminders.every(value=>value.enabled===false)));
 await page.reload();await page.waitForFunction(()=>document.getElementById('journalReminderMessage')?.value==='记录今天的三件事');assert.equal(await page.locator('#journalReminderCustom').isChecked(),true);assert.equal(await page.locator('#journalReminder').isChecked(),false);assert.equal(await page.evaluate(()=>mockNative.reminders.length),0);
 await page.locator('[data-pane=diary]').click();await openSettingsPanel(page,'privacy');await page.locator('#journalReminderCustom').uncheck();await page.waitForFunction(()=>mockNative.reminders.length===1);assert.equal(await page.evaluate(()=>mockNative.reminders[0].custom),false);assert.equal(await page.evaluate(()=>mockNative.reminders[0].message),'记录今天的三件事');
});
async function seedMobileEvents(page){await page.evaluate(()=>{
 const doc=MobileDiary.getDoc(),E=ChronicleDiaryEvents;
 E.saveEventType(doc,{id:'type-sleep',eventType:{name:'睡眠',kind:'number',unit:'小时'}});
 E.saveEventType(doc,{id:'type-study',eventType:{name:'学习',kind:'choice',options:[{id:'9223372036854775807',label:'很专注'},{id:'9223372036854775806',label:'一般'}]}});
 E.saveEventType(doc,{id:'type-archived',eventType:{name:'已归档类型',kind:'counter',archived:true}});
 E.saveEvent(doc,{id:'event-sleep',typeId:'type-sleep',date:'2026-10-2',event:{kind:'number',value:7.25,valueText:'7.25',unit:'小时'}});
 E.saveEvent(doc,{id:'event-study',typeId:'type-study',date:'2026-10-2',event:{kind:'choice',optionIds:['9223372036854775807'],optionLabels:['很专注']}});
 MobileDiary.persist();MobileChronicle.switchPane('diary');
});}
test('事件列表独立计数与类型筛选，类型库不冒充日记，数值睡眠不伪造区间',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);
 assert.equal(await page.locator('#diaryList .diary-card').count(),1,'missing preference defaults to diaries');assert.match(await page.locator('#mobileRecordCounts').textContent(),/1 篇日记 · 2 条事件/);
 assert.equal(await page.locator('#mobileRecordToolbar').isVisible(),false,'次级记录模式默认收纳');await openJournalFold(page,'diaryFilters');const order=await page.evaluate(()=>({search:document.querySelector('.diary-top').getBoundingClientRect().bottom,categories:document.getElementById('diaryCategoryChips').getBoundingClientRect().top,tags:document.getElementById('diaryTagChips').getBoundingClientRect().bottom,tools:document.getElementById('mobileRecordToolbar').getBoundingClientRect().top}));assert.ok(order.search<=order.categories&&order.tags<=order.tools);
 await openJournalFold(page,'diaryFilters');await page.locator('#mobileRecordToolbar [data-record-kind=all]').click();assert.equal(await page.locator('#diaryList .diary-card').count(),3);
 await openJournalFold(page,'diaryFilters');await page.locator('#mobileRecordToolbar [data-record-kind=event]').click();assert.equal(await page.locator('#diaryList .diary-card').count(),2);assert.match(await page.locator('#diaryList').textContent(),/睡眠 · 7.25小时/);assert.match(await page.locator('#diaryList').textContent(),/学习 · 很专注/);assert.doesNotMatch(await page.locator('#diaryList').textContent(),/开始|结束|分钟|已归档类型/);
 await openJournalFold(page,'diaryFilters');await page.locator('#mobileRecordToolbar [data-record-kind=diary]').click();assert.equal(await page.locator('#diaryList .diary-card').count(),1);assert.match(await page.locator('#diaryList').textContent(),/已有日记/);
 const counts=await page.evaluate(()=>({diary:MobileDiary.dateCounts(),event:MobileDiary.eventDateCounts()}));assert.equal(counts.event['2026-10-2'],2);assert.equal(counts.diary['2026-10-2'],undefined);
 await openJournalFold(page,'diaryFilters');await page.locator('#mobileRecordToolbar [data-record-kind=event]').click();assert.equal(await page.evaluate(()=>localStorage.getItem('chronicle.journalRecordKind')),'events');await page.reload();await page.waitForFunction(()=>window.MobileDiary?.getDoc());await page.locator('[data-pane=diary]').click();await openJournalFold(page,'diaryFilters');assert.equal(await page.locator('#mobileRecordToolbar [data-record-kind=event]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('#diaryList .diary-card').count(),2);
});
test('事件选择器隐藏归档类型，零值事件没有标题正文也能保存重开',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);await openJournalFold(page,'diaryFilters');await page.locator('#diaryNewEventBtn').click();assert.equal(await page.locator('#mobileEventPicker').getByRole('button',{name:'已归档类型',exact:true}).count(),0);
 await page.locator('#mobileEventPicker').getByRole('button',{name:'睡眠',exact:true}).click();assert.equal(await page.locator('#mobileEventFields').isVisible(),true);await page.locator('#mobileEventFields [data-event-field=value]').fill('0');await page.locator('#diarySaveBtn').click();await assertLayerClosed(page,'#diaryEditor','零值事件保存后编辑页关闭');
 const saved=await page.evaluate(()=>ChronicleDiaryEvents.listEvents(MobileDiary.getDoc()).find(e=>!['event-sleep','event-study'].includes(e.id)));assert.equal(saved.details.event.value,0);assert.equal(saved.details.recordKind,'event');assert.equal(saved.details.event.unit,'小时');assert.equal(Native.visibleBody(saved.content),'');
 await page.evaluate(id=>MobileDiary.openEditor(id),saved.id);assert.equal(await page.locator('#mobileEventFields [data-event-field=value]').inputValue(),'0');
});
test('事件半填草稿保留原输入，取消不写同步文档',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);const before=await page.evaluate(()=>localStorage.getItem('syncDoc'));await page.evaluate(()=>MobileJournalEvents.start('type-sleep'));
 await page.locator('#mobileEventFields [data-event-field=value]').fill('-');await page.waitForFunction(()=>Boolean(localStorage.getItem('chronicle.draft.event.type-sleep')));assert.equal(await page.evaluate(()=>localStorage.getItem('syncDoc')),before);
 await page.reload();await page.waitForFunction(()=>window.MobileDiary?.getDoc());await page.evaluate(()=>MobileJournalEvents.start('type-sleep'));await page.locator('.journal-draft-banner').getByRole('button',{name:'恢复草稿'}).click();assert.equal(await page.locator('#mobileEventFields [data-event-field=value]').inputValue(),'-');
 await page.locator('#diaryCancelBtn').click();assert.equal(await page.evaluate(()=>localStorage.getItem('chronicle.draft.event.type-sleep')),null);assert.equal(await page.evaluate(()=>localStorage.getItem('syncDoc')),before);
});
test('事件长选项ID精确保留，原生编辑保留其他同步字段与来源封存',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);const capsule=await page.evaluate(()=>{
 const doc=MobileDiary.getDoc(),e=doc.diary.entries['event-study'];CalendarSyncModel.saveDiaryEntry(doc,{...e,id:'event-study',content:ChronicleDiarySource.pack('',{version:1,sourceApp:'一本日记',batchId:'synthetic-events',recordId:'source-choice',record:{enumId:'9223372036854775807',unknown:{keep:true}},presentation:[],assets:[]})});MobileDiary.persist();return ChronicleDiarySource.unpack(doc.diary.entries['event-study'].content).capsule;
 });await page.evaluate(()=>MobileDiary.openEditor('event-study'));
 await page.locator('#mobileEventFields input[value="9223372036854775806"]').check();
 const remote=await page.evaluate(()=>{const doc=MobileDiary.getDoc(),e=doc.diary.entries['event-study'];CalendarSyncModel.saveDiaryEntry(doc,{...e,id:'event-study',details:{...e.details,device:{name:'同步来的设备',platform:'Android'}}});MobileDiary.persist();return ChronicleDiaryNative.detailsForEntry(doc.diary.entries['event-study']).device.name;});assert.equal(remote,'同步来的设备','remote write should be visible before local editor save');await page.locator('#diarySaveBtn').click();
 const saved=await page.evaluate(()=>MobileDiary.getDoc().diary.entries['event-study']);assert.ok(saved.details.event.optionIds.includes('9223372036854775806'));assert.ok(saved.details.event.optionIds.every(id=>typeof id==='string'));assert.equal(saved.details.device.name,'同步来的设备');assert.equal(Source.unpack(saved.content).capsule,capsule);
});
test('事件类型可新建归档，回顾统计按小时数值展示',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);await page.locator('[data-pane=review]').click();await page.getByLabel('回顾视图',{exact:true}).selectOption('event-types');await page.getByRole('button',{name:'新建类型',exact:true}).click();
 await page.locator('.eui-dialog [data-event-field=typeName]').fill('喝水');await page.locator('.eui-dialog [data-event-field=kind]').selectOption('counter');await page.locator('.eui-dialog [data-event-field=unit]').fill('杯');await page.locator('.eui-dialog').getByRole('button',{name:'保存类型',exact:true}).click();await page.waitForFunction(()=>ChronicleDiaryEvents.listEventTypes(MobileDiary.getDoc()).some(e=>e.details.eventType.name==='喝水'));
 const row=page.locator('.eui-type-card').filter({hasText:'喝水'});await row.getByRole('button',{name:'归档',exact:true}).click();await page.waitForFunction(()=>!ChronicleDiaryEvents.listEventTypes(MobileDiary.getDoc()).some(e=>e.details.eventType.name==='喝水'));assert.equal(await page.locator('#diaryList .diary-card').count(),1);
 await page.getByLabel('回顾视图',{exact:true}).selectOption('event-stats');const text=await page.locator('#mobileExplorerHost').textContent();assert.match(text,/7.25/);assert.match(text,/小时/);assert.doesNotMatch(text,/435 分钟/);
});
test('手机图片直接插在正文光标处：纯文本也能图文交错，自动加入附件；列表小图每张一次，点开看原图',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>MobileDiary.openEditor('old'));
 await page.locator('#diaryContent').fill('图片前\n图片后');await page.locator('#diaryContent').evaluate(area=>{area.focus();area.setSelectionRange(3,3);});
 // 写正文时下方那一行有“图片”“拍照”；“附件与工具”里不再单独加图片，也没有朗读。
 await page.waitForFunction(()=>document.getElementById('diaryIndentTools')?.classList.contains('is-active'));
 assert.deepEqual(await page.locator('#diaryIndentTools button').allTextContents(),['缩进','减少缩进','表情','图片','拍照']);
 await openJournalFold(page,'diaryAttachmentsDetails');
 assert.deepEqual(await page.locator('#journalMediaActions button').allTextContents(),['添加文件','录音','拍视频']);
 assert.equal(await page.locator('#journalMediaActions input[type=file]').first().getAttribute('accept'),'audio/*,video/*');
 assert.doesNotMatch(await page.locator('#journalEditorTools').textContent(),/朗读/);
 await page.locator('#diaryContent').evaluate(area=>{area.focus();area.setSelectionRange(3,3);});
 await page.locator('#diaryIndentTools input[type=file]:not([capture])').setInputFiles({name:'插图.png',mimeType:'image/png',buffer:png(2,2)});
 await page.waitForFunction(()=>document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth===2);
 assert.equal(await page.locator('#journalFormat').inputValue(),'plain','纯文本日记不必改成 Markdown');
 assert.equal(await page.locator('#diaryContent').isVisible(),false);assert.equal(await page.locator('#diaryFlow').isVisible(),true);
 const body=await page.locator('#diaryContent').inputValue(),id=/chronicle-asset:(img_[a-f0-9]+)/.exec(body)[1];
 assert.equal(body,'图片前\n![](chronicle-asset:'+id+')\n图片后');
 assert.equal(await page.locator('#journalAttachmentCount').textContent(),'0','正文里的图片不在“附件与工具”里重复列出');assert.equal(await page.locator('#diaryImages .diary-image-box').count(),0);
 // 很小的图片：图片上那排按钮仍在图片块和屏幕之内。
 const figure=await page.locator('#diaryFlow .memo-flow-image').first().boundingBox(),toolbar=await page.locator('#diaryFlow .memo-flow-tools').first().boundingBox();
 assert.ok(toolbar.x>=figure.x-0.5&&toolbar.x+toolbar.width<=figure.x+figure.width+0.5&&toolbar.x>=0,'图片按钮伸出了图片：'+JSON.stringify({figure,toolbar}));
 // 在图片后面那段继续写字时，缩进、表情、图片这一行仍在。
 await page.locator('#diaryFlow textarea.memo-flow-text').nth(1).click();await page.waitForFunction(()=>document.getElementById('diaryIndentTools').classList.contains('is-active'));
 await page.locator('#diaryFlow textarea.memo-flow-text').nth(1).press('End');await page.keyboard.type('，接着写');
 assert.equal(await page.locator('#diaryContent').inputValue(),'图片前\n![](chronicle-asset:'+id+')\n图片后，接着写');
 await page.locator('#diarySaveBtn').click();
 const saved=await page.evaluate(()=>{const entry=MobileDiary.getDoc().diary.entries.old;return{images:entry.images,attachments:entry.attachments||ChronicleDiaryNative.normalizeEntry(entry).attachments||[],format:ChronicleDiaryNative.detailsForEntry(entry).format,body:ChronicleDiaryNative.visibleBody(entry.content)};});
 assert.deepEqual(saved.images,[id]);assert.deepEqual(saved.attachments.map(item=>[item.id,item.kind,item.mime]),[[id,'image','image/png']],'在正文里插入的图片自动加入附件');
 assert.equal(saved.format,'plain');assert.match(saved.body,/图片后，接着写$/);
 // 列表：卡片文字里没有图片，下方小图只有一张；点小图看原图，不打开编辑。
 await page.locator('[data-pane=diary]').click();const card=page.locator('#diaryList .diary-card').filter({hasText:'已有日记'});
 await page.waitForFunction(()=>[...document.querySelectorAll('#diaryList .diary-card-images img')].some(img=>img.naturalWidth===2));
 assert.equal(await card.locator('.chronicle-inline-asset').count(),0);assert.equal(await card.locator('.diary-card-images img').count(),1);
 assert.doesNotMatch(await card.locator('.diary-card-preview').textContent(),/chronicle-asset/);
 await card.locator('.diary-card-images img').click();assert.equal(await page.locator('#journalAttachmentViewer').isVisible(),true);assert.equal(await layerShown(page,'#diaryEditor'),false,'点小图不打开编辑页（刚保存关掉的编辑页可能还在播退场，看状态）');
});
test('快速保存后迟到设备信息只补原记录，不创建副本',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{Capacitor.Plugins.JournalContext.getDevice=()=>new Promise(resolve=>{window.finishDevice=()=>resolve({name:'迟到的设备信息',platform:'Android',osVersion:'14',appVersion:'2.1.0'});});});
 await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();await page.waitForFunction(()=>window.finishDevice);await page.locator('#diaryContent').fill('立即保存的正文');await page.locator('#diarySaveBtn').click();
 const id=await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).find(e=>e.id!=='old').id);await page.evaluate(()=>finishDevice());await page.waitForFunction(id=>MobileDiary.getDoc().diary.entries[id].details.device.name==='迟到的设备信息',id);
 const all=await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()));assert.equal(all.length,2);assert.equal(all.find(e=>e.id===id).details.device.name,'迟到的设备信息');
});
test('事件类型弹窗在同步到达后保留未保存输入，提交合并最新文档',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);await page.locator('[data-pane=review]').click();await page.getByLabel('回顾视图',{exact:true}).selectOption('event-types');await page.getByRole('button',{name:'新建类型',exact:true}).click();await page.locator('.eui-dialog [data-event-field=typeName]').fill('未提交的类型名称');
 await page.evaluate(()=>{const doc=structuredClone(MobileChronicle.snapshotDoc());CalendarSyncModel.saveDiaryEntry(doc,{id:'remote-during-form',date:'2026-10-2',title:'期间同步',content:'同步正文'});MobileChronicle.restoreDoc(doc);});assert.equal(await page.locator('.eui-dialog [data-event-field=typeName]').inputValue(),'未提交的类型名称');
 await page.locator('.eui-dialog').getByRole('button',{name:'保存类型',exact:true}).click();await page.waitForFunction(()=>ChronicleDiaryEvents.listEventTypes(MobileDiary.getDoc()).some(e=>e.details.eventType.name==='未提交的类型名称'));assert.ok(await page.evaluate(()=>MobileDiary.getDoc().diary.entries['remote-during-form']));
});
test('事件模板不提前自动定位，也不覆盖尚待选择恢复的事件草稿',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);await page.evaluate(()=>{CalendarSyncModel.saveTemplate(MobileDiary.getDoc(),{id:'event-template',date:'2026-10-2',title:'合成事件模板',content:'',details:{recordKind:'event',event:{typeId:'type-sleep',kind:'number',value:2,valueText:'2',unit:'小时'}}});MobileDiary.persist();MobileJournalEvents.start('type-sleep');});
 await page.locator('#mobileEventFields [data-event-field=value]').fill('3.5');await page.waitForFunction(()=>JSON.parse(localStorage.getItem('chronicle.draft.event.type-sleep')||'null')?.editing.details.event.rawDraft?.value==='3.5');await page.reload();await page.waitForFunction(()=>MobileDiary.getDoc());
 await page.evaluate(()=>{localStorage.setItem('chronicle.autoContext','true');MobileDiary.composeFromTemplate(CalendarSyncModel.listTemplates(MobileDiary.getDoc()).find(e=>e.id==='event-template'));});await page.clock.runFor(400);assert.equal(await page.evaluate(()=>mockNative.locationCalls),0);assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('chronicle.draft.event.type-sleep')).editing.details.event.rawDraft.value),'3.5');
 await page.locator('.journal-draft-banner').getByRole('button',{name:'恢复草稿'}).click();assert.equal(await page.locator('#mobileEventFields [data-event-field=value]').inputValue(),'3.5');
});
test('关联事件在日记卡片可直接打开，编辑日记显示友好摘要且不泄露隐藏事件',async t=>{
 const {page}=await fixture(t);await seedMobileEvents(page);await page.evaluate(()=>{const doc=MobileDiary.getDoc();ChronicleDiaryEvents.saveEvent(doc,{id:'event-sleep',event:{linkedDiaryId:'old'}});ChronicleDiaryEvents.saveEvent(doc,{id:'event-study',event:{linkedDiaryId:'old'},details:{hidden:true}});MobileDiary.persist();});
 const card=page.locator('#diaryList .diary-card').filter({hasText:'已有日记'});assert.equal(await card.locator('.diary-linked-events button').count(),1);assert.match(await card.locator('.diary-linked-events').textContent(),/睡眠 · 7.25小时/);await card.locator('.diary-linked-events button').click();
 // 点开先进阅读页（事件也一样），点“编辑”才进入编辑事件。
 assert.equal(await page.locator('.diary-reader.show .diary-reader-heading').textContent(),'事件');assert.match(await page.locator('.diary-reader.show .diary-reader-event').textContent(),/睡眠 · 7.25小时/);assert.equal(await page.locator('#diaryEditor').isVisible(),false);
 await page.locator('.diary-reader.show .diary-reader-edit').click();assert.equal(await page.locator('#diaryEditorTitle').textContent(),'编辑事件');await page.locator('#diaryCancelBtn').click();await page.locator('.diary-reader.show .diary-reader-close').click();
 await page.evaluate(()=>MobileDiary.openEditor('old'));assert.match(await page.locator('#mobileLinkedEvents').textContent(),/睡眠 · 7.25小时/);assert.doesNotMatch(await page.locator('#mobileLinkedEvents').textContent(),/学习|enumId|rawDraft/);
});
test('旧写法日记启动后换成正文插图（没开同步时启动即做）：已保存、旧版本进编辑历史、打开后图片在正文里；正在编辑的那篇这次跳过',async t=>{
 const A='img_'+'a'.repeat(16),B='img_'+'b'.repeat(16),token=id=>'![](chronicle-asset:'+id+')',image=id=>({id,kind:'image',mime:'image/png',name:id+'.png',size:3});
 const {page}=await fixture(t,{diary:doc=>{
  Model.saveDiaryEntry(doc,{id:'old-md',date:'2025-10-1',title:'旧Markdown插图',content:'托福首战\n\n'+token(A)+'\n\n',images:[A],attachments:[image(A)],tags:[],details:{...Native.createDetails({now:Date.parse('2025-10-01T09:00:00+08:00')}),format:'markdown'}});
  Model.saveDiaryEntry(doc,{id:'old-loose',date:'2025-10-1',title:'旧附件图片',content:'导入的正文',images:[B],attachments:[image(B)],tags:[],details:Native.createDetails({now:Date.parse('2025-10-01T10:00:00+08:00')})});
 }});
 await page.waitForFunction(()=>{const doc=JSON.parse(localStorage.getItem('syncDoc')||'{}');return doc.diary&&ChronicleDiaryNative.detailsForEntry(doc.diary.entries['old-md']).format==='plain'&&ChronicleDiaryNative.visibleBody(doc.diary.entries['old-loose'].content).includes('chronicle-asset:');});
 const stored=await page.evaluate(()=>{const doc=JSON.parse(localStorage.getItem('syncDoc'));return ['old-md','old-loose','old'].map(id=>[ChronicleDiaryNative.visibleBody(doc.diary.entries[id].content),CalendarSyncModel.listDiaryRevisions(doc,id).length]);});
 assert.deepEqual(stored,[['托福首战\n'+token(A),1],['导入的正文\n'+token(B),1],['原生日记正文',0]],'换好已保存，旧版本进编辑历史；没有图片的日记不动');
 // 正在编辑的那篇这次跳过，关掉编辑器后照常处理。
 const id=await page.evaluate(async()=>{const canvas=document.createElement('canvas');canvas.width=3;canvas.height=2;canvas.getContext('2d').fillRect(0,0,3,2);const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const asset=await MobileDiary.getMedia().addImage(new File([blob],'旧图.png',{type:'image/png'}));const doc=MobileDiary.getDoc();doc.diary.entries['old-editing']={date:'2026-10-2',title:'正在编辑的旧日记',content:'旧正文',category:'',images:[asset.id],tags:[],mood:'',createdAt:1,updatedAt:1};MobileDiary.persist();MobileDiary.openEditor('old-editing');return asset.id;});
 assert.equal(await page.evaluate(()=>MobileDiary.convertOldImages()),0);
 await page.locator('#diaryCancelBtn').click();await page.waitForFunction(()=>!MobileDiary.isEditing());
 assert.equal(await page.evaluate(()=>MobileDiary.convertOldImages()),1);assert.equal(await page.evaluate(()=>MobileDiary.convertOldImages()),0);
 await page.evaluate(()=>MobileDiary.openEditor('old-editing'));
 await page.waitForFunction(()=>document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth===3);
 assert.equal(await page.locator('#journalFormat').inputValue(),'plain');assert.equal(await page.locator('#diaryContent').inputValue(),'旧正文\n'+token(id));
 assert.equal(await page.locator('#diaryImages .diary-image-box').count(),0);assert.equal(await page.locator('#journalAttachmentCount').textContent(),'0');
});

test('旧images-only图片列为“还没放进正文”，可插到光标处（仍是纯文本），不要求先重建附件资料',async t=>{
 const {page}=await fixture(t);await page.evaluate(async()=>{const canvas=document.createElement('canvas');canvas.width=3;canvas.height=2;canvas.getContext('2d').fillRect(0,0,3,2);const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const media=MobileDiary.getMedia(),asset=await media.addImage(new File([blob],'旧图.png',{type:'image/png'}));const doc=MobileDiary.getDoc();doc.diary.entries['legacy-image']={date:'2026-10-2',title:'旧格式图片',content:'旧正文',category:'',images:[asset.id],tags:[],mood:'',createdAt:1,updatedAt:1};MobileDiary.persist();MobileDiary.openEditor('legacy-image');});
 assert.equal(await page.locator('#journalAttachmentCount').textContent(),'1');
 await openJournalFold(page,'diaryAttachmentsDetails');assert.match(await page.locator('#diaryImages').textContent(),/还没放进正文/);
 await page.locator('#diaryContent').evaluate(area=>{area.focus();area.setSelectionRange(1,1);});await page.locator('#diaryImages .diary-image-insert').click();
 await page.waitForFunction(()=>document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth===3);
 assert.equal(await page.locator('#journalFormat').inputValue(),'plain');assert.match(await page.locator('#diaryContent').inputValue(),/^旧\n!\[\]\(chronicle-asset:img_[a-f0-9]+\)\n正文$/);
 assert.equal(await page.locator('#diaryImages .diary-image-box').count(),0);assert.equal(await page.locator('#journalAttachmentCount').textContent(),'0');
 await page.locator('#diarySaveBtn').click();await page.locator('[data-pane=diary]').click();
 await page.waitForFunction(()=>[...document.querySelectorAll('#diaryList .diary-card-images img')].some(img=>img.naturalWidth===3));
 assert.equal(await page.locator('#diaryList .diary-card').filter({hasText:'旧格式图片'}).locator('.diary-card-images img').count(),1);
});
test('待办默认当前日历，单一范围同时控制列表与新增且切换不丢草稿',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=todo]').click();assert.equal(await page.locator('#todoTableFilter').inputValue(),'a');assert.equal(await page.locator('#todoTargetLabel').isVisible(),false);assert.equal(await page.locator('#todoList .todo-source').count(),0);assert.match(await page.locator('#todoList').textContent(),/甲任务/);assert.doesNotMatch(await page.locator('#todoList').textContent(),/乙任务/);
 await page.locator('#todoInput').fill('切换范围的草稿');await openJournalFold(page,'todoDetails');await page.locator('#todoDueDate').fill('2026-10-07');await page.locator('#todoTableFilter').selectOption('b');assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'b');assert.match(await page.locator('#todoList').textContent(),/乙任务/);assert.equal(await page.locator('#todoInput').inputValue(),'切换范围的草稿');assert.equal(await page.locator('#todoDueDate').inputValue(),'2026-10-07');
 await page.locator('#todoTableFilter').selectOption('');assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'b');await openJournalFold(page,'todoDetails');assert.equal(await page.locator('#todoTargetLabel').isVisible(),true);assert.equal(await page.locator('#todoTargetTable').inputValue(),'b');assert.equal(await page.locator('#todoList .todo-source').count(),2);
 await page.locator('#todoTableFilter').selectOption('a');await page.locator('#todoAddBtn').click();const tables=await page.evaluate(()=>MobileChronicle.getTables());assert.equal(tables.a.todoData['2026-10-7'][0].text,'切换范围的草稿');assert.equal(tables.b.todoData['2026-10-7'],undefined);assert.equal(await page.locator('#todoTargetLabel').isVisible(),false);
});
test('全部日历的新增目标独立于全局当前，计数及已完成按范围显示',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=todo]').click();await page.locator('#todoTableFilter').selectOption('');await openJournalFold(page,'todoDetails');await page.locator('#todoTargetTable').selectOption('b');assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'a');await page.locator('#todoInput').fill('明确添加到乙表');await page.locator('#todoAddBtn').click();assert.ok(await page.evaluate(()=>MobileChronicle.getTables().b.todos.some(t=>t.text==='明确添加到乙表')));
 await page.locator('#todoTableFilter').selectOption('a');assert.equal(await page.locator('#todoList .todo-item').count(),1);assert.match(await page.locator('[data-filter=all]').textContent(),/1/);await page.locator('#todoTableFilter').selectOption('b');assert.equal(await page.locator('#todoList .todo-item').count(),2);assert.match(await page.locator('[data-filter=all]').textContent(),/2/);
 await page.locator('#todoList .todo-item').filter({hasText:'乙任务'}).locator('.todo-check').click();await page.locator('.todo-tab[data-tab=done]').click();assert.equal(await page.locator('#todoList .todo-item').count(),1);await page.locator('#todoTableFilter').selectOption('a');assert.equal(await page.locator('#todoList .todo-item').count(),0);assert.equal(await page.locator('#todoList .todo-source').count(),0);
});
test('单日历草稿遇当前归档时保留并阻止自动搬迁，明确选择后可添加',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=todo]').click();await page.locator('#todoInput').fill('当前日历失效草稿');await openJournalFold(page,'todoDetails');await page.locator('#todoDueDate').fill('2026-10-08');await page.evaluate(()=>{MobileChronicle.getTables().a.archived=true;MobileChronicle.saveTables();});assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'b');assert.equal(await page.locator('#todoTableFilter').inputValue(),'b');assert.equal(await page.locator('#todoAddBtn').isDisabled(),true);assert.equal(await page.locator('#todoInput').inputValue(),'当前日历失效草稿');
 await page.locator('#todoInput').press('Enter');assert.equal(await page.evaluate(()=>MobileChronicle.getTables().b.todoData['2026-10-8']),undefined);await page.evaluate(()=>{MobileChronicle.getTables().a.archived=false;MobileChronicle.saveTables();});assert.equal(await page.locator('#todoAddBtn').isDisabled(),true,'恢复原日历也不能静默把草稿挪到fallback日历');if(await page.locator('#todoDetails').evaluate(el=>el.open))await page.locator('#todoDetails > summary').click();await page.locator('#todoScopeStatus').getByRole('button',{name:'使用当前表格'}).click();await page.locator('#todoAddBtn').click();assert.equal(await page.evaluate(()=>MobileChronicle.getTables().b.todoData['2026-10-8'][0].text),'当前日历失效草稿');
});
test('全部日历的显式新增目标删除后不静默回落，所有日历归档仍保留草稿',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=todo]').click();await page.locator('#todoTableFilter').selectOption('');await openJournalFold(page,'todoDetails');await page.locator('#todoTargetTable').selectOption('b');await page.locator('#todoInput').fill('目标已删除的草稿');await page.evaluate(()=>{delete MobileChronicle.getTables().b;MobileChronicle.saveTables();});assert.equal(await page.locator('#todoTargetTable').inputValue(),'b');assert.equal(await page.locator('#todoAddBtn').isDisabled(),true);await page.locator('#todoInput').press('Enter');assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.todos.length),1);
 await openJournalFold(page,'todoDetails');await page.locator('#todoTargetTable').selectOption('a');assert.equal(await page.locator('#todoAddBtn').isDisabled(),false);await page.evaluate(()=>{MobileChronicle.getTables().a.archived=true;MobileChronicle.saveTables();});assert.equal(await page.locator('#todoTableFilter').isDisabled(),true);assert.equal(await page.locator('#todoAddBtn').isDisabled(),true);assert.equal(await page.locator('#todoInput').inputValue(),'目标已删除的草稿');assert.equal(await page.evaluate(()=>Object.keys(MobileChronicle.getTables()).length),2);
});
test('失效单日历恢复后切全部仍保留原草稿目标，不暗中改到fallback日历',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=todo]').click();await page.locator('#todoInput').fill('恢复后仍属甲表');await page.evaluate(()=>{MobileChronicle.getTables().a.archived=true;MobileChronicle.saveTables();MobileChronicle.getTables().a.archived=false;MobileChronicle.saveTables();});assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'b');assert.equal(await page.locator('#todoAddBtn').isDisabled(),true);
 await page.locator('#todoTableFilter').selectOption('');assert.equal(await page.locator('#todoTargetTable').inputValue(),'a');assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'b');await page.locator('#todoAddBtn').click();const tables=await page.evaluate(()=>MobileChronicle.getTables());assert.ok(tables.a.todos.some(item=>item.text==='恢复后仍属甲表'));assert.equal(tables.b.todos.length,1);
});
test('单表格多页：＋新建页并改名，编辑面板直接加当天待办，待办栏汇总整个表格并可选页面',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=calendar]').click();
 const tabs=()=>page.locator('#tableTabs button.table-tab:not(.table-tab-tool)').allTextContents();
 assert.deepEqual(await tabs(),['甲表'],'日历上方只显示当前表格的页面');assert.equal(await page.locator('#pageToggleBtn').count(),0,'不再有待办页切换按钮');
 await page.locator('#addPageBtn').click();await page.locator('#tableTabs .table-tab-input').fill('甲表待办');await page.locator('#tableTabs .table-tab-input').press('Enter');
 assert.deepEqual(await tabs(),['甲表','甲表待办']);const ids=await page.evaluate(()=>{const t=MobileChronicle.getTables();return Object.keys(t).filter(id=>t[id].book&&t[id].book.id==='a');});assert.equal(ids.length,2,'两页写入同一个 book');
 const pageId=ids.find(id=>id!=='a');assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),pageId);
 await page.locator('#daysGrid .day:not(.empty)').filter({has:page.locator('.day-num',{hasText:/^9$/})}).click();assert.equal(await page.locator('#editorTodoSection').isVisible(),true);
 await page.locator('#editorTodoInput').fill('面板里加的待办');await page.locator('#editorTodoAddBtn').click();assert.match(await page.locator('#editorTodoList').textContent(),/面板里加的待办/);
 await page.locator('#editorCancelBtn').click();assert.match(await page.locator('#daysGrid').textContent(),/面板里加的待办/,'格子同时显示当天待办');
 await page.locator('[data-pane=todo]').click();assert.equal(await page.locator('#todoTableFilter').inputValue(),'a','待办栏按表格选择');
 const list=await page.locator('#todoList').textContent();assert.match(list,/甲任务/);assert.match(list,/面板里加的待办/);assert.doesNotMatch(list,/乙任务/);
 assert.equal(await page.locator('#todoList .todo-source').count(),2,'来自不止一页时注明页面');
 await openJournalFold(page,'todoDetails');assert.equal(await page.locator('#todoTargetLabel').isVisible(),true);await page.locator('#todoTargetTable').selectOption('a');await page.locator('#todoInput').fill('放进第一页');await page.locator('#todoAddBtn').click();
 assert.ok(await page.evaluate(()=>MobileChronicle.getTables().a.todos.some(t=>t.text==='放进第一页')));
 await page.locator('[data-pane=calendar]').click();await page.locator('#pageMenuBtn').click();await page.getByRole('menuitem',{name:'向左移'}).click();assert.deepEqual(await tabs(),['甲表待办','甲表']);
});
test('全部模式已有草稿保持独立目标，无草稿默认目标才随全局日历切换',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=todo]').click();await page.locator('#todoTableFilter').selectOption('');await page.locator('#todoInput').fill('全部模式保留独立目标');await page.locator('[data-pane=calendar]').click();await page.evaluate(()=>MobileChronicle.switchBook('b'));await page.locator('[data-pane=todo]').click();assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'b');assert.equal(await page.locator('#todoTableFilter').inputValue(),'');assert.equal(await page.locator('#todoTargetTable').inputValue(),'a');
 await page.locator('#todoInput').fill('');assert.equal(await page.locator('#todoTargetTable').inputValue(),'b');await openJournalFold(page,'todoDetails');await page.locator('#todoTargetTable').selectOption('a');await page.evaluate(()=>MobileChronicle.switchTable('b'));assert.equal(await page.locator('#todoTargetTable').inputValue(),'a','手动选过目标后保持独立');
});
test('手机只有右上统一菜单，六分区保留设置与未保存同步表单',async t=>{
 const {page,external}=await fixture(t);await page.locator('[data-pane=diary]').click();assert.equal(await page.locator('#paneDiary .journal-local-settings').count(),0);await page.locator('[data-pane=review]').click();assert.equal(await page.locator('#mobileReviewContent #journalDataTools').count(),0);
 await openSettingsPanel(page,'sync');assert.equal(await page.locator('#settingsMenuTabs [role=tab]').count(),6);assert.equal(await page.locator('#cfgSyncPreset').inputValue(),'balanced');assert.match(await page.locator('#cfgSyncDescription').textContent(),/30 秒.*180 秒.*5 秒/);await page.locator('#cfgFolder').fill('未保存目录');await page.locator('#cfgSyncPreset').selectOption('custom');await page.locator('#cfgInterval').fill('45');
 await openSettingsPanel(page,'appearance');await page.locator('[data-font-setting=diary]').fill('20');assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('chronicleFontSettings')).diary),20);await openSettingsPanel(page,'record');assert.equal(await page.locator('#journalAutoContext').isVisible(),true);assert.equal(await page.evaluate(()=>mockNative.locationCalls),0);
 await page.locator('#settingsCloseBtn').click();await openSettingsPanel(page,'sync');assert.equal(await page.locator('#cfgFolder').inputValue(),'未保存目录');assert.equal(await page.locator('#cfgInterval').inputValue(),'45');await page.evaluate(()=>{const doc=structuredClone(MobileChronicle.snapshotDoc());CalendarSyncModel.saveDiaryEntry(doc,{id:'while-menu',date:'2026-10-2',content:'合成同步记录'});MobileChronicle.restoreDoc(doc);});assert.equal(await page.locator('#cfgFolder').inputValue(),'未保存目录');await page.locator('#settingsSaveBtn').click();
 const config=await page.evaluate(()=>JSON.parse(localStorage.getItem('syncConfig')));assert.equal(config.folder,'未保存目录');assert.equal(config.activeInterval,45000);assert.equal(config.syncPolicyVersion,1);assert.equal(config.enabled,false);assert.deepEqual(external,[]);
 await openSettingsPanel(page,'data');assert.equal(await page.locator('#journalDataTools').count(),1);await page.locator('#settingsCloseBtn').click();await page.locator('[data-pane=diary]').click();await page.locator('[data-pane=review]').click();await openSettingsPanel(page,'data');assert.equal(await page.locator('#journalDataTools').count(),1);
});
test('阅读和导航不重复写syncDoc/legacyData/widgetData，真实待办变更仍保存',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{window.perfWrites=[];const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(['syncDoc','legacyData','widgetData'].includes(key))perfWrites.push(key);return original.call(this,key,value);};for(let i=0;i<4;i++){MobileChronicle.render();MobileChronicle.switchTable(MobileChronicle.getCurrentTableId());MobileChronicle.snapshotDoc();}});assert.deepEqual(await page.evaluate(()=>perfWrites),[]);
 await page.locator('[data-pane=todo]').click();await page.locator('#todoInput').fill('确实需要保存的待办');await page.locator('#todoAddBtn').click();await page.waitForFunction(()=>perfWrites.includes('legacyData')&&perfWrites.includes('widgetData'));assert.ok(await page.evaluate(()=>MobileChronicle.getTables().a.todos.some(t=>t.text==='确实需要保存的待办')));
});
test('手机日记渐进显示40条，全量搜索计数，同步保留加载数与滚动位置',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{const doc=MobileDiary.getDoc();for(let i=0;i<130;i++)CalendarSyncModel.saveDiaryEntry(doc,{id:'page-'+i,date:'2026-10-2',title:'分页-'+String(i).padStart(3,'0'),content:'分页合成正文 '+i});MobileDiary.persist();MobileChronicle.switchPane('diary');});assert.equal(await page.locator('#diaryList .diary-card').count(),40);assert.match(await page.locator('#mobileRecordCounts').textContent(),/131 篇日记/);await page.locator('#diaryLoadMoreBtn').click();assert.equal(await page.locator('#diaryList .diary-card').count(),80);
 const before=await page.locator('#diaryList').evaluate(host=>{host.scrollTop=120;const top=host.getBoundingClientRect().top,card=[...host.querySelectorAll('.diary-card')].find(el=>el.getBoundingClientRect().bottom>top);return{id:card.dataset.entryId,offset:card.getBoundingClientRect().top-top};});await page.evaluate(()=>{const doc=structuredClone(MobileChronicle.snapshotDoc());CalendarSyncModel.saveDiaryEntry(doc,{id:'page-new',date:'2026-10-2',title:'刚同步的分页记录',content:'合成'});MobileChronicle.restoreDoc(doc);});assert.equal(await page.locator('#diaryList .diary-card').count(),80);const after=await page.locator('#diaryList').evaluate((host,id)=>host.querySelector('[data-entry-id="'+id+'"]').getBoundingClientRect().top-host.getBoundingClientRect().top,before.id);assert.ok(Math.abs(after-before.offset)<=1,'同步插入记录后保留原先正在阅读的位置');
 await page.locator('#diarySearch').fill('分页-001');await page.waitForFunction(()=>document.querySelectorAll('#diaryList .diary-card').length===1);assert.match(await page.locator('#diaryList').textContent(),/分页-001/);await page.locator('#diarySearch').fill('');await page.waitForFunction(()=>document.querySelectorAll('#diaryList .diary-card').length===40);assert.equal(await page.locator('#diaryList').evaluate(host=>host.scrollTop),0);
});


test('日记标题独占醒目行、正文优先，附加信息在正文之后且卡片四边分离',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.evaluate(()=>{const doc=MobileDiary.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{id:'card-second',date:'2026-10-2',title:'卡片二',content:'两张独立卡片'});MobileDiary.persist();});
 const cards=await page.locator('#diaryList .diary-card').evaluateAll(items=>items.map(el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return{top:r.top,bottom:r.bottom,borders:[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].map(parseFloat),radius:parseFloat(s.borderRadius)};}));assert.equal(cards.length,2);assert.ok(cards.every(c=>c.borders.every(w=>w>=1)&&c.radius>=10));/* 卡片之间留 8px（2026-11 收紧间距，原为 14px），仍然四边分离。 */assert.ok(cards[1].top-cards[0].bottom>=6);
 await page.locator('#diaryNewBtn').click();const layout=await page.evaluate(()=>{const title=document.getElementById('diaryTitle'),body=document.getElementById('diaryContent'),meta=document.getElementById('diaryMetaRow'),fields=document.getElementById('journalNativeFields');return{title:title.getBoundingClientRect().toJSON(),body:body.getBoundingClientRect().toJSON(),meta:meta.getBoundingClientRect().toJSON(),fields:fields.getBoundingClientRect().toJSON(),font:parseFloat(getComputedStyle(title).fontSize),weight:Number(getComputedStyle(title).fontWeight),bodyFont:parseFloat(getComputedStyle(body).fontSize)};});assert.ok(layout.font>=26&&layout.weight>=700&&layout.font>layout.bodyFont);assert.ok(layout.title.bottom<=layout.body.top&&layout.body.bottom<=layout.meta.top&&layout.meta.bottom<=layout.fields.top);assert.ok(layout.body.height>=300);
 const groups=await page.evaluate(()=>{const rect=id=>document.getElementById(id).getBoundingClientRect().toJSON();return{date:rect('diaryDate'),time:rect('journalTime'),mood:rect('journalMood'),format:rect('journalFormat'),tags:rect('diaryEditorTags'),category:rect('diaryCategory'),common:rect('diaryCommonFields'),display:rect('journalDisplayFields'),attachments:rect('diaryAttachmentsDetails'),more:rect('journalMoreInfo'),closed:['journalDisplayFields','diaryAttachmentsDetails','journalMoreInfo'].every(id=>!document.getElementById(id).open)};});assert.ok(Math.abs(groups.date.top-groups.time.top)<2);assert.ok(Math.abs(groups.category.top-groups.format.top)<2,'类别与正文格式同排');assert.ok(groups.tags.top>=Math.max(groups.category.bottom,groups.format.bottom),'标签在类别和格式之后');assert.equal(await page.locator('#journalMood').evaluate(node=>node.closest('details')?.id),'journalMoreInfo','心情收在折叠菜单里');assert.ok(groups.common.bottom<=groups.display.top&&groups.display.bottom<=groups.attachments.top&&groups.attachments.bottom<=groups.more.top);assert.equal(groups.closed,true);
});

test('vivo比例外屏、内屏及横屏运行时切换保留同一编辑DOM、选区、全部草稿且不自动保存',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();await page.locator('#diaryTitle').fill('折叠草稿标题');await page.locator('#diaryContent').fill('折叠前正文\n第二段尚未保存');await openJournalFold(page,'journalMoreInfo');await page.evaluate(()=>ChronicleMoodPicker.set(document.getElementById('journalMood'),'平静'));await openJournalFold(page,'journalDisplayFields');await page.locator('#journalAddress').fill('合成地点');await page.locator('#journalFormat').selectOption('markdown');
 await page.evaluate(()=>{window.__foldArea=document.getElementById('diaryContent');__foldArea.focus();__foldArea.setSelectionRange(2,8);window.__foldDoc=CalendarSyncModel.stableStringify(MobileDiary.getDoc());});
 for(const viewport of [{width:390,height:916},{width:800,height:902},{width:902,height:800},{width:916,height:390},{width:390,height:916}]){await page.setViewportSize(viewport);await page.waitForFunction(()=>parseInt(getComputedStyle(document.documentElement).getPropertyValue('--journal-visible-height'))===innerHeight);const state=await page.evaluate(()=>({same:document.getElementById('diaryContent')===__foldArea,title:document.getElementById('diaryTitle').value,body:__foldArea.value,start:__foldArea.selectionStart,end:__foldArea.selectionEnd,mood:document.getElementById('journalMood').value,address:document.getElementById('journalAddress').value,markdown:document.getElementById('journalFormat').value==='markdown',editing:MobileDiary.isEditing(),unchanged:CalendarSyncModel.stableStringify(MobileDiary.getDoc())===__foldDoc,overflow:document.documentElement.scrollWidth>innerWidth,save:document.getElementById('diarySaveBtn').getBoundingClientRect().toJSON(),full:document.getElementById('diaryEditor').getBoundingClientRect().toJSON()}));assert.equal(state.same,true);assert.equal(state.editing,true);assert.equal(state.unchanged,true);assert.equal(state.title,'折叠草稿标题');assert.equal(state.body,'折叠前正文\n第二段尚未保存');assert.equal(state.start,2);assert.equal(state.end,8);assert.equal(state.mood,'平静');assert.equal(state.address,'合成地点');assert.equal(state.markdown,true);assert.equal(state.overflow,false);assert.ok(state.save.top>=0&&state.save.bottom<=viewport.height&&state.full.height<=viewport.height);}
});

test('可视区域因软键盘收缩时编辑头与正文可达，不提交、不重建编辑态',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();await page.locator('#diaryContent').fill('键盘期间保留的正文');await page.evaluate(()=>{window.__imeArea=document.getElementById('diaryContent');__imeArea.setSelectionRange(3,5);window.__imeDoc=CalendarSyncModel.stableStringify(MobileDiary.getDoc());});
 await page.setViewportSize({width:390,height:330});await page.waitForFunction(()=>parseInt(getComputedStyle(document.documentElement).getPropertyValue('--journal-visible-height'))===330);const result=await page.evaluate(()=>({same:document.getElementById('diaryContent')===__imeArea,selection:[__imeArea.selectionStart,__imeArea.selectionEnd],saved:CalendarSyncModel.stableStringify(MobileDiary.getDoc())!==__imeDoc,header:document.querySelector('#diaryEditor .full-sheet-header').getBoundingClientRect().toJSON(),body:document.querySelector('#diaryEditor .full-sheet-body').getBoundingClientRect().toJSON(),text:__imeArea.getBoundingClientRect().toJSON()}));assert.equal(result.same,true);assert.equal(result.saved,false);assert.deepEqual(result.selection,[3,5]);assert.ok(result.header.bottom<=330&&result.body.height>160&&result.text.height>=120);
});


test('手机正文接入共享Tab缩进，多行反缩进、选区与原生撤销保持可用',async t=>{
 const {page}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();const area=page.locator('#diaryContent');await area.fill('第一段\n第二段');await area.evaluate(el=>{el.focus();el.setSelectionRange(0,el.value.length);});await page.keyboard.press('Tab');assert.equal(await area.inputValue(),'    第一段\n    第二段');await page.keyboard.press('Shift+Tab');assert.equal(await area.inputValue(),'第一段\n第二段');await area.evaluate(el=>{el.focus();el.setSelectionRange(2,2);});await page.keyboard.press('Tab');assert.equal(await area.inputValue(),'第一    段\n第二段');assert.equal(await area.evaluate(el=>el.selectionStart),6);await page.evaluate(()=>document.execCommand('undo'));assert.equal(await area.inputValue(),'第一段\n第二段');assert.equal(await page.evaluate(()=>MobileDiary.isEditing()),true);await page.keyboard.press('Escape');await page.keyboard.press('Tab');assert.notEqual(await page.evaluate(()=>document.activeElement.id),'diaryContent');
});


test('只有entry.tags的来源标签显示在侧栏与新建候选中，筛选与显式保存可用且不改原记录',async t=>{
 const {page}=await fixture(t);await page.evaluate(async()=>{const doc=structuredClone(MobileChronicle.snapshotDoc());const content='合成来源标签正文',details={compat:{timestamp:{sourceApp:'时间戳日记',table:'Note',record:{title:'仅条目携带标签',tags:['时间戳合成标签','跨端合成标签'],unknown:{keep:true}}}}};CalendarSyncModel.saveDiaryEntry(doc,{id:'entry-only-tags',date:'2026-10-2',title:'只有条目标签的来源篇',content,details,tags:['时间戳合成标签','跨端合成标签']});CalendarSyncModel.saveDiaryEntry(doc,{id:'plain-tag-control',date:'2026-10-2',title:'不含目标标签',content:'合成对照正文',tags:[]});delete doc.diary.tags['时间戳合成标签'];delete doc.diary.tags['跨端合成标签'];await MobileChronicle.restoreDoc(doc);window.__orphanBefore=CalendarSyncModel.stableStringify(MobileDiary.getDoc());window.__orphanSource=MobileDiary.getDoc().diary.entries['entry-only-tags'].content;});
 await page.locator('[data-pane=diary]').click();await openJournalFold(page,'diaryFilters');const filter=page.locator('#diaryTagChips').getByRole('button',{name:'#时间戳合成标签',exact:true});assert.equal(await filter.count(),1);assert.equal(await page.locator('#diaryTagChips').getByRole('button',{name:'#跨端合成标签',exact:true}).count(),1);await filter.click();assert.equal(await page.locator('#diaryList .diary-card').count(),1);assert.match(await page.locator('#diaryList .diary-card').innerText(),/只有条目标签的来源篇/);await filter.click();assert.equal(await page.locator('#diaryList .diary-card').count(),3);
 await page.locator('#diaryNewBtn').click();const candidate=page.locator('#diaryEditorTags').getByRole('button',{name:'#时间戳合成标签',exact:true});assert.equal(await candidate.count(),1);assert.equal(await candidate.evaluate(el=>el.classList.contains('active')),false);await candidate.click();assert.equal(await candidate.evaluate(el=>el.classList.contains('active')),true);await page.locator('#diaryCancelBtn').click();assert.equal(await page.evaluate(()=>CalendarSyncModel.stableStringify(MobileDiary.getDoc())===__orphanBefore),true);
 await page.evaluate(()=>MobileDiary.openEditor('entry-only-tags'));assert.equal(await page.locator('#diaryEditorTags .active').count(),2);await page.locator('#diaryCancelBtn').click();assert.equal(await page.evaluate(()=>CalendarSyncModel.stableStringify(MobileDiary.getDoc())===__orphanBefore),true);
 await page.locator('#diaryNewBtn').click();await page.locator('#diaryTitle').fill('使用来源标签的新篇');await page.locator('#diaryContent').fill('明确保存合成记录');await page.locator('#diaryEditorTags').getByRole('button',{name:'#时间戳合成标签',exact:true}).click();await page.locator('#diarySaveBtn').click();assert.equal(await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).find(entry=>entry.title==='使用来源标签的新篇').tags.includes('时间戳合成标签')),true);assert.equal(await page.evaluate(()=>MobileDiary.getDoc().diary.entries['entry-only-tags'].content===__orphanSource),true);
});


test('长按确认删除entry-only标签生效，日记除标签与更新时间外保持原样',async t=>{
 const {page}=await fixture(t);await page.evaluate(async()=>{const doc=structuredClone(MobileChronicle.snapshotDoc());CalendarSyncModel.saveDiaryEntry(doc,{id:'implicit-delete',date:'2025-10-1',title:'标签删除合成来源篇',content:'不得改变的正文',tags:['仅条目删除标签','保留合成标签'],mood:'平静',details:{compat:{timestamp:{sourceApp:'时间戳日记',table:'Note',record:{original:'必须保留',tags:['仅条目删除标签','保留合成标签']}}}}});delete doc.diary.tags['仅条目删除标签'];await MobileChronicle.restoreDoc(doc);const entry=structuredClone(MobileDiary.getDoc().diary.entries['implicit-delete']);delete entry.tags;delete entry.updatedAt;window.__deleteTagBefore=CalendarSyncModel.stableStringify(entry);});await page.locator('[data-pane=diary]').click();await openJournalFold(page,'diaryFilters');const tag=page.locator('#diaryTagChips').getByRole('button',{name:'#仅条目删除标签',exact:true});assert.equal(await tag.count(),1);let confirmations=0;page.once('dialog',async dialog=>{assert.equal(dialog.type(),'confirm');assert.match(dialog.message(),/仅条目删除标签/);confirmations++;await dialog.accept();});await tag.dispatchEvent('pointerdown');await page.clock.runFor(700);await page.waitForFunction(()=>MobileDiary.getDoc().diary.tags['仅条目删除标签']?.deleted===true);assert.equal(confirmations,1);assert.equal(await tag.count(),0);assert.deepEqual(await page.evaluate(()=>MobileDiary.getDoc().diary.entries['implicit-delete'].tags),['保留合成标签']);assert.equal(await page.evaluate(()=>{const entry=structuredClone(MobileDiary.getDoc().diary.entries['implicit-delete']);delete entry.tags;delete entry.updatedAt;return CalendarSyncModel.stableStringify(entry)===__deleteTagBefore;}),true);await page.locator('#diaryNewBtn').click();assert.equal(await page.locator('#diaryEditorTags').getByRole('button',{name:'#仅条目删除标签',exact:true}).count(),0);assert.equal(await page.locator('#diaryEditorTags').getByRole('button',{name:'#保留合成标签',exact:true}).count(),1);await page.locator('#diaryCancelBtn').click();
});


test('日期编辑列出当天普通日记，排除隐藏回收站事件历史并保护未保存格草稿与锁',async t=>{
 const {page}=await fixture(t);await page.evaluate(async()=>{const doc=structuredClone(await MobileChronicle.flushLocal());for(const [id,details]of [['day-visible-a',{}],['day-visible-b',{}],['day-hidden',{hidden:true}],['day-trash',{trashedAt:1}],['day-draft',{draft:true}],['day-template',{template:true}],['day-revision',{revisionOf:'day-visible-a'}],['day-event',{recordKind:'event',event:{version:1,typeId:'fixture',kind:'text',valueText:'事件'}}]])CalendarSyncModel.saveDiaryEntry(doc,{id,date:'2026-10-2',title:id,content:'合成当天正文',details});await MobileChronicle.restoreDoc(doc);MobileChronicle.openJournalDay('2026-10-2');});
 assert.equal(await page.locator('#editorJournalEntries .calendar-journal-entry').count(),2);await page.locator('#editorText').fill('未保存的日期格草稿');await page.locator('#editorJournalEntries [data-entry-id=day-visible-a]').click();assert.equal(await page.locator('.diary-reader.show .diary-reader-title').textContent(),'day-visible-a','先进阅读页');assert.equal(await page.locator('#diaryEditor').isVisible(),false);await page.locator('.diary-reader.show .diary-reader-edit').click();assert.equal(await page.locator('#diaryEditor').isVisible(),true);assert.equal(await page.locator('#diaryTitle').inputValue(),'day-visible-a');await page.locator('#diaryCancelBtn').click();await page.locator('.diary-reader.show .diary-reader-close').click();assert.equal(await page.locator('#editorText').inputValue(),'未保存的日期格草稿');assert.equal(await page.evaluate(()=>Boolean(MobileChronicle.getTables().a.data['2026-10-2'])),false);
 await page.evaluate(()=>{document.documentElement.classList.add('journal-locked');document.dispatchEvent(new CustomEvent('chronicle-journal-lock-change'));MobileDiary.openEditor('day-visible-a');});assert.equal(await page.locator('#editorJournalEntries .calendar-journal-entry').count(),0);assert.equal(await page.evaluate(()=>MobileDiary.isEditing()),false);assert.equal(await page.locator('#editorLinkJournal').isDisabled(),true);
 await page.evaluate(()=>{document.documentElement.classList.remove('journal-locked');document.dispatchEvent(new CustomEvent('chronicle-journal-lock-change'));});assert.equal(await page.locator('#editorJournalEntries .calendar-journal-entry').count(),2);assert.equal(await page.locator('#editorText').inputValue(),'未保存的日期格草稿');
});

test('日期格勾选建立双向日记、修改投影正文、解除后日记进回收站且日历保留并可重连',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{const table=MobileChronicle.getTables().a;table.data['2026-10-2']={text:'原格文字',color:'red',tags:['格标签']};MobileChronicle.saveTables();MobileChronicle.openJournalDay('2026-10-2');});await page.locator('#editorText').fill('  转为日记的正文\n保留换行  ');await page.locator('#editorLinkJournal').check();await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>!document.getElementById('editorMask').classList.contains('show'));
 const linked=await page.evaluate(()=>ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2'));assert.ok(linked?.id);assert.equal(Native.visibleBody(linked.content),'  转为日记的正文\n保留换行  ');assert.equal(linked.details.device.name,'测试手机');
 await page.evaluate(id=>MobileDiary.openEditor(id),linked.id);assert.match(await page.locator('#journalCalendarLinkNotice').textContent(),/正文已关联「甲表」.*解除关联并移入回收站/);await page.locator('#diaryContent').fill('来自日记的新正文');await page.locator('#diarySaveBtn').click();await page.waitForFunction(()=>!MobileDiary.isEditing());const cell=await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2']);assert.deepEqual(cell,{text:'来自日记的新正文',color:'red',tags:['格标签']});
 await page.evaluate(()=>MobileChronicle.openJournalDay('2026-10-2'));assert.equal(await page.locator('#editorLinkJournal').isChecked(),true);await page.locator('#editorLinkJournal').uncheck();await page.locator('#editorText').fill('断开后只改日期格');await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>!document.getElementById('editorMask').classList.contains('show'));assert.equal(await page.evaluate(()=>ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2')),null);assert.equal(await page.evaluate(id=>ChronicleDiaryNative.visibleBody(MobileDiary.getDoc().diary.entries[id].content),linked.id),'来自日记的新正文');assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2'].text),'断开后只改日期格');
 await page.evaluate(()=>MobileChronicle.openJournalDay('2026-10-2'));await page.locator('#editorLinkJournal').check();await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>!document.getElementById('editorMask').classList.contains('show'));assert.equal(await page.evaluate(()=>ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2').id),linked.id);
});

test('日期关联固定打开时日历，同日不同表互不误写；空勾选失败保留草稿',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{MobileChronicle.getTables().b.data['2026-10-2']={text:'乙表原文',color:'blue'};MobileChronicle.saveTables();MobileChronicle.openJournalDay('2026-10-2');});await page.locator('#editorLinkJournal').check();await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>document.getElementById('editorJournalStatus').textContent.includes('先填写'));assert.equal(await page.locator('#editorMask').isVisible(),true);assert.equal(await page.evaluate(()=>Boolean(ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2'))),false);
 await page.locator('#editorText').fill('只属于甲表的正文');await page.evaluate(()=>MobileChronicle.switchTable('b'));await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>!document.getElementById('editorMask').classList.contains('show'));assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2'].text),'只属于甲表的正文');assert.equal(await page.evaluate(()=>MobileChronicle.getTables().b.data['2026-10-2'].text),'乙表原文');assert.equal(await page.evaluate(()=>Boolean(ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'b','2026-10-2'))),false);
});

test('关联保存等待设备信息时取消并打开另一日期，迟到结果不能写入新格或创建旧日记',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{Capacitor.Plugins.JournalContext.getDevice=()=>new Promise(resolve=>window.__releaseDateDevice=resolve);MobileChronicle.openJournalDay('2026-10-2');});await page.locator('#editorText').fill('将取消的旧格草稿');await page.locator('#editorLinkJournal').check();await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>Boolean(window.__releaseDateDevice));await page.locator('#editorCancelBtn').click();await page.evaluate(()=>MobileChronicle.openJournalDay('2026-10-3'));await page.locator('#editorText').fill('新的日期草稿');await page.evaluate(()=>__releaseDateDevice({name:'迟到测试设备',platform:'Android'}));await page.waitForTimeout(30);assert.equal(await page.locator('#editorText').inputValue(),'新的日期草稿');assert.equal(await page.locator('#editorMask').isVisible(),true);assert.equal(await page.evaluate(()=>Boolean(MobileChronicle.getTables().a.data['2026-10-2'])),false);assert.equal(await page.evaluate(()=>Boolean(ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2'))),false);await page.locator('#editorSaveBtn').click();assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-3'].text),'新的日期草稿');
});

test('表情在光标插入Unicode捂脸，保留字面文字与撤销草稿，取消关闭浮层',async t=>{
 const {page,external}=await fixture(t);await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();const area=page.locator('#diaryContent');await area.fill('前后 [捂脸]');await area.evaluate(el=>{el.focus();el.setSelectionRange(1,1);});await openJournalFold(page,'journalEditorTools');await page.locator('#journalEmojiButton').click();await page.getByRole('button',{name:'捂脸 🤦',exact:true}).click();assert.equal(await area.inputValue(),'前🤦后 [捂脸]');assert.equal(await area.evaluate(el=>el.selectionStart),3);await page.evaluate(()=>document.execCommand('undo'));assert.equal(await area.inputValue(),'前后 [捂脸]');await openJournalFold(page,'journalEditorTools');await page.locator('#journalEmojiButton').click();await page.getByRole('button',{name:'捂脸 🤦',exact:true}).click();await page.clock.runFor(300);assert.match(await page.evaluate(()=>localStorage.getItem('chronicle.draft.new')),/🤦/);await openJournalFold(page,'journalEditorTools');await page.locator('#journalEmojiButton').click();await page.locator('#diaryCancelBtn').click();/* 面板随编辑页一起关：状态立即生效，节点播完退场动画（is-leaving）后才移除。 */assert.equal(await page.locator('.chronicle-emoji-picker:not(.is-leaving)').count(),0,'取消后表情面板已关闭');await page.waitForFunction(()=>!document.querySelector('.chronicle-emoji-picker'),null,{timeout:5000});assert.deepEqual(external,[]);
});


test('表情入口不打断IME合成，隐私锁关闭浮层并保留未保存正文',async t=>{
 const {page}=await fixture(t);await openSettingsPanel(page,'privacy');await page.getByRole('button',{name:'设置 PIN',exact:true}).click();await page.getByLabel('新 PIN（4–12 位数字）',{exact:true}).fill('2468');await page.getByLabel('再次确认',{exact:true}).fill('2468');await page.getByRole('button',{name:'保存隐私锁'}).click();await page.waitForFunction(()=>document.getElementById('journalLockState').textContent.includes('已启用'));await page.locator('#settingsCloseBtn').click();await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();const area=page.locator('#diaryContent');await area.fill('未提交输入');await area.dispatchEvent('compositionstart');await openJournalFold(page,'journalEditorTools');await page.locator('#journalEmojiButton').click();assert.equal(await page.locator('.chronicle-emoji-picker').count(),0);assert.equal(await area.inputValue(),'未提交输入');await area.dispatchEvent('compositionend');await openJournalFold(page,'journalEditorTools');await page.locator('#journalEmojiButton').click();await page.getByRole('button',{name:'捂脸 🤦',exact:true}).click();const body=await area.inputValue();assert.match(body,/🤦/);await openJournalFold(page,'journalEditorTools');await page.locator('#journalEmojiButton').click();/* 上一个面板选完表情刚关，可能还在播退场（is-leaving），不算开着的面板。 */assert.equal(await page.locator('.chronicle-emoji-picker:not(.is-leaving)').count(),1);await page.evaluate(()=>MobileJournalLock.lock());assert.equal(await page.locator('.chronicle-emoji-picker:not(.is-leaving)').count(),0,'上锁时表情面板立即关闭');await page.waitForFunction(()=>!document.querySelector('.chronicle-emoji-picker'),null,{timeout:5000});assert.equal(await page.evaluate(()=>document.getElementById('diaryContent').value),body);assert.equal(await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).length),1);
});

test('无result的历史恢复仍只投影关联格正文，保持尚未保存的格草稿与待办',async t=>{
 const {page}=await fixture(t);await page.evaluate(async()=>{const doc=structuredClone(await MobileChronicle.flushLocal());const legacy=CalendarSyncModel.docToLegacy(doc);legacy.tables.a.data['2026-10-2']={text:'历史原正文',color:'purple',tags:['原标签']};CalendarSyncModel.applyLegacyChanges(doc,legacy.tables,legacy.customTags);const link=ChronicleCalendarJournal.setLinked(doc,{tableId:'a',dateKey:'2026-10-2',enabled:true});await MobileChronicle.restoreDoc(doc);window.__historyLinkId=link.id;});
 await page.evaluate(()=>MobileDiary.openEditor(__historyLinkId));await page.locator('#diaryContent').fill('后来正文');await page.locator('#diarySaveBtn').click();await page.evaluate(()=>{MobileChronicle.openJournalDay('2026-10-2');document.getElementById('editorText').value='未保存日期草稿';MobileChronicle.getTables().a.todos.push({id:'unflushed-history-todo',text:'未flush待办',createdAt:1,done:false});const revision=CalendarSyncModel.listDiaryRevisions(MobileDiary.getDoc(),__historyLinkId)[0];CalendarSyncModel.restoreDiaryRevision(MobileDiary.getDoc(),revision.id);MobileDiary.persist();});assert.equal(await page.locator('#editorText').inputValue(),'未保存日期草稿');const table=await page.evaluate(()=>MobileChronicle.getTables().a);assert.equal(table.data['2026-10-2'].text,'历史原正文');assert.equal(table.data['2026-10-2'].color,'purple');assert.deepEqual(table.data['2026-10-2'].tags,['原标签']);assert.ok(table.todos.some(t=>t.id==='unflushed-history-todo'));
});


test('同一日期关联保存等待期间继续改文字或取消勾选，不提交旧快照或丢草稿',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{Capacitor.Plugins.JournalContext.getDevice=()=>new Promise(resolve=>window.__releaseSameSession=resolve);MobileChronicle.openJournalDay('2026-10-2');});await page.locator('#editorText').fill('第一次点击时的文字');await page.locator('#editorLinkJournal').check();await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>Boolean(window.__releaseSameSession));await page.locator('#editorText').fill('等待期间继续写的新草稿');await page.locator('#editorLinkJournal').uncheck();await page.evaluate(()=>__releaseSameSession({name:'本机'}));await page.waitForFunction(()=>document.getElementById('editorJournalStatus').textContent.includes('草稿已保留'));assert.equal(await page.locator('#editorText').inputValue(),'等待期间继续写的新草稿');assert.equal(await page.locator('#editorLinkJournal').isChecked(),false);assert.equal(await page.locator('#editorMask').isVisible(),true);assert.equal(await page.evaluate(()=>Boolean(ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2'))),false);assert.equal(await page.evaluate(()=>Boolean(MobileChronicle.getTables().a.data['2026-10-2'])),false);
});

test('关联已写入但落盘确认未返回时继续编辑，保留新草稿且不关闭弹窗',async t=>{
 const {page}=await fixture(t,{preferences:true});await page.evaluate(()=>{window.__pauseDateCommit=true;MobileChronicle.openJournalDay('2026-10-2');});await page.locator('#editorText').fill('已提交的第一版');await page.locator('#editorLinkJournal').check();await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>window.__dateRestoreCommitted&&window.__releaseDateCommit);await page.locator('#editorText').fill('落盘等待时继续输入的第二版');await page.evaluate(()=>__releaseDateCommit());await page.waitForFunction(()=>document.getElementById('editorJournalStatus').textContent.includes('新修改仍保留'));assert.equal(await page.locator('#editorMask').isVisible(),true);assert.equal(await page.locator('#editorText').inputValue(),'落盘等待时继续输入的第二版');assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2'].text),'已提交的第一版');await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>!document.getElementById('editorMask').classList.contains('show'));assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2'].text),'落盘等待时继续输入的第二版');
});


test('关联保存等待时原日历归档，保留文字草稿且禁保存，不误写fallback日历',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{Capacitor.Plugins.JournalContext.getDevice=()=>new Promise(resolve=>window.__releaseArchiveDevice=resolve);MobileChronicle.openJournalDay('2026-10-2');});await page.locator('#editorText').fill('归档期间需要保留的日期草稿');await page.locator('#editorLinkJournal').check();await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>Boolean(window.__releaseArchiveDevice));await page.evaluate(async()=>{const doc=structuredClone(await MobileChronicle.flushLocal()),legacy=CalendarSyncModel.docToLegacy(doc);legacy.tables.a.archived=true;CalendarSyncModel.applyLegacyChanges(doc,legacy.tables,legacy.customTags);await MobileChronicle.restoreDoc(doc);__releaseArchiveDevice({name:'本机'});});await page.waitForFunction(()=>document.getElementById('editorJournalStatus').textContent.includes('已归档'));assert.equal(await page.locator('#editorMask').isVisible(),true);assert.equal(await page.locator('#editorText').inputValue(),'归档期间需要保留的日期草稿');assert.equal(await page.locator('#editorSaveBtn').isDisabled(),true);assert.equal(await page.evaluate(()=>MobileChronicle.getCurrentTableId()),'b');assert.equal(await page.evaluate(()=>Boolean(MobileChronicle.getTables().b.data['2026-10-2'])),false);assert.equal(await page.evaluate(()=>Boolean(ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2'))),false);
});


test('远端断开关联后未编辑的勾选框跟随更新，改颜色保存不意外重连',async t=>{
 const {page}=await fixture(t);await page.evaluate(async()=>{const doc=structuredClone(await MobileChronicle.flushLocal()),legacy=CalendarSyncModel.docToLegacy(doc);legacy.tables.a.data['2026-10-2']={text:'原关联文字',color:'red'};CalendarSyncModel.applyLegacyChanges(doc,legacy.tables,legacy.customTags);ChronicleCalendarJournal.setLinked(doc,{tableId:'a',dateKey:'2026-10-2',enabled:true});await MobileChronicle.restoreDoc(doc);MobileChronicle.openJournalDay('2026-10-2');});assert.equal(await page.locator('#editorLinkJournal').isChecked(),true);await page.evaluate(async()=>{const remote=structuredClone(MobileChronicle.getDoc());ChronicleCalendarJournal.setLinked(remote,{tableId:'a',dateKey:'2026-10-2',enabled:false});await MobileChronicle.restoreDoc(remote);});assert.equal(await page.locator('#editorLinkJournal').isChecked(),false);await page.locator('#colorRow [data-color=blue]').click();await page.locator('#editorSaveBtn').click();assert.equal(await page.evaluate(()=>ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2')),null);assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2'].color),'blue');
});


test('Markdown工具栏直接编辑、预览与撤销；格式切换保留正文并正常保存',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>MobileDiary.openEditor('old'));
 const area=page.locator('#diaryContent');assert.equal(await page.locator('.cmd-toolbar').isVisible(),false);
 await area.fill('记录生活');await page.locator('#journalFormat').selectOption('markdown');
 assert.equal(await page.locator('.cmd-toolbar').isVisible(),true);
 const placement=await page.evaluate(()=>{const rect=id=>document.getElementById(id).getBoundingClientRect().toJSON();const toolbar=document.querySelector('.cmd-toolbar').getBoundingClientRect().toJSON();return{toolbar,body:rect('diaryContent'),mood:rect('journalMood'),format:rect('journalFormat'),category:rect('diaryCategory'),formatFold:document.getElementById('journalFormat').closest('details'),formatRadius:parseFloat(getComputedStyle(document.getElementById('journalFormat')).borderRadius),duplicates:document.querySelectorAll('#journalEditorTools [data-command]').length,displayTitle:document.querySelector('#journalDisplayFields>summary').textContent};});assert.ok(placement.toolbar.bottom<=placement.body.top+1&&placement.body.top-placement.toolbar.bottom<12);assert.ok(Math.abs(placement.category.top-placement.format.top)<2,'类别与正文格式同排');assert.equal(placement.formatFold,null);assert.ok(placement.formatRadius>=6);assert.equal(placement.duplicates,0);assert.equal(placement.displayTitle,'显示选项');assert.equal(await page.locator('#journalPlainPreview').isVisible(),false);
 await area.evaluate(node=>{node.focus();node.setSelectionRange(0,4);});
 await page.locator('.cmd-button[data-command=bold]').click();assert.equal(await area.inputValue(),'**记录生活**');
 await area.press('Meta+z');assert.equal(await area.inputValue(),'记录生活');await area.press('Meta+Shift+z');assert.equal(await area.inputValue(),'**记录生活**');
 await page.locator('.cmd-button[data-mode=preview]').click();assert.equal(await page.locator('.cmd-preview strong').textContent(),'记录生活');
 await page.locator('.cmd-button[data-mode=edit]').click();assert.equal(await area.inputValue(),'**记录生活**');
 await page.locator('#journalFormat').selectOption('plain');assert.equal(await page.locator('.cmd-toolbar').isVisible(),false);assert.equal(await area.inputValue(),'**记录生活**');
 await page.locator('#journalFormat').selectOption('markdown');await page.locator('#diarySaveBtn').click();
 const saved=await page.evaluate(()=>MobileDiary.getDoc().diary.entries.old);assert.equal(Native.visibleBody(saved.content),'**记录生活**');assert.equal(saved.details.format,'markdown');
 await page.evaluate(()=>MobileDiary.openEditor('old'));assert.equal(await page.locator('.chronicle-md-editor').count(),1);assert.equal(await page.locator('.cmd-toolbar').isVisible(),true);
});

test('手机、折叠屏与键盘高度下Markdown不溢出，菜单分区统一留白并从顶部打开',async t=>{
 const {page}=await fixture(t);
 for(const viewport of [{width:320,height:740},{width:390,height:844},{width:830,height:900},{width:390,height:380}]){
  await page.setViewportSize(viewport);await page.evaluate(()=>MobileDiary.openEditor('old'));await page.locator('#journalFormat').selectOption('markdown');
  for(const mode of ['edit','preview','split']){await page.locator('.cmd-button[data-mode='+mode+']').click();assert.equal(await page.locator('#diaryEditor').evaluate(node=>node.scrollWidth<=node.clientWidth),true);}
  if(viewport.height>500){await page.locator('.cmd-button[data-mode=edit]').click();await page.locator('#diaryEditor .full-sheet-body').evaluate(node=>node.scrollTop=0);const destination=path.join(root,'.mac-build/markdown-2.6.1-mobile');fs.mkdirSync(destination,{recursive:true});await page.screenshot({path:path.join(destination,'editor-'+viewport.width+'.png'),animations:'disabled'});}
  await page.locator('#diaryCancelBtn').click();await openSettingsPanel(page,'sync');
  await page.locator('#settingsHost').evaluate(node=>node.scrollTop=node.scrollHeight);
  await page.locator('[data-settings-section=record]').click();assert.equal(await page.locator('#settingsHost').evaluate(node=>node.scrollTop),0);
  for(const key of ['record','privacy','data','sync']){
   await page.locator('[data-settings-section='+key+']').click();const bounds=await page.locator('#settingsPanel-'+key).evaluate(node=>({panel:node.getBoundingClientRect().toJSON(),sheet:document.getElementById('settingsSheet').getBoundingClientRect().toJSON(),scrollTop:document.getElementById('settingsHost').scrollTop,overflow:node.scrollWidth>node.clientWidth}));
   assert.ok(bounds.panel.left-bounds.sheet.left>=18);assert.ok(bounds.sheet.right-bounds.panel.right>=18);assert.equal(bounds.scrollTop,0);assert.equal(bounds.overflow,false);
  }
  assert.equal(await page.locator('#cfgUser').isVisible(),true);if(viewport.height>500){await page.screenshot({path:path.join(root,'.mac-build/markdown-2.6.1-mobile','settings-'+viewport.width+'.png'),animations:'disabled'});}await page.locator('#settingsCloseBtn').click();
 }
});

test('手机写日记可用按钮缩进和减少缩进，不收起键盘；背景颜色可恢复默认',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>MobileDiary.openEditor('old'));
 const area=page.locator('#diaryContent');await area.fill('第一行\n第二行');
 await area.evaluate(node=>{node.focus();node.setSelectionRange(0,node.value.length);});
 await page.locator('#diaryIndentTools').getByRole('button',{name:'增加缩进'}).click();
 assert.equal(await area.inputValue(),'    第一行\n    第二行');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'diaryContent','点按钮不抢走正文焦点');
 await page.locator('#diaryIndentTools').getByRole('button',{name:'减少缩进'}).click();
 assert.equal(await area.inputValue(),'第一行\n第二行');
 await area.evaluate(node=>{node.setSelectionRange(3,3);});await page.locator('#diaryIndentTools').getByRole('button',{name:'增加缩进'}).click();
 assert.equal(await area.inputValue(),'第一行    \n第二行','光标处插入四个空格');
 const position=await page.evaluate(()=>{const tools=document.getElementById('diaryIndentTools').getBoundingClientRect(),body=document.getElementById('diaryContent').getBoundingClientRect();return {below:tools.top>=body.bottom-1,gap:tools.top-body.bottom,sticky:getComputedStyle(document.getElementById('diaryIndentTools')).position};});
 assert.ok(position.below&&position.gap<40,JSON.stringify(position));assert.equal(position.sticky,'sticky');
 assert.equal(await page.locator('#journalColorReset').isDisabled(),true);
 await page.locator('#journalColor').evaluate(node=>{node.value='#c08080';node.dispatchEvent(new Event('input',{bubbles:true}));});
 await page.locator('#diarySaveBtn').click();assert.equal(await page.evaluate(()=>MobileDiary.getDoc().diary.entries.old.details.appearance.color),'#c08080');
 await page.evaluate(()=>MobileDiary.openEditor('old'));assert.equal(await page.locator('#journalColorReset').isDisabled(),false);
 await page.evaluate(()=>{const fold=document.getElementById('journalColorReset').closest('details');if(fold)fold.open=true;});
 await page.locator('#journalColorReset').click();await page.locator('#diarySaveBtn').click();
 assert.equal(await page.evaluate(()=>MobileDiary.getDoc().diary.entries.old.details.appearance.color),'');
 assert.equal(await page.locator('#diaryIndentTools').count(),0,'关闭编辑器后移除缩进按钮');
});

test('手机日历编辑页列出当天创建的备忘录，打开时先保存再跳到那条备忘录',async t=>{
 const {page}=await fixture(t);
 await page.evaluate(()=>{const at=(d,h)=>new Date(2026,9,d,h).getTime();window.__opened=[];window.ChronicleMemoAdapter={list:async()=>[{id:'memo_same',createdAt:at(2,9),title:'',body:'## 当天的备忘\n买牛奶'},{id:'memo_other',createdAt:at(3,9),title:'第二天的'},{id:'memo_gone',createdAt:at(2,10),deletedAt:at(2,11),title:'已删除'}]};window.MobileMemoWorkspace={...(window.MobileMemoWorkspace||{}),beforeLeave:async()=>true,setVisible(){},open:async id=>{window.__opened.push(id);}};});
 await page.evaluate(()=>MobileChronicle.openJournalDay('2026-10-2'));
 await page.locator('#editorMemoEntries').waitFor({state:'visible'});
 assert.match(await page.locator('#editorMemoEntries').innerText(),/当天备忘录 · 1[\s\S]*当天的备忘/);assert.doesNotMatch(await page.locator('#editorMemoEntries').innerText(),/第二天的|已删除/);
 await page.locator('#editorText').fill('打开备忘录前的文字');
 await page.locator('#editorMemoEntries .calendar-memo-entry').click();
 await page.waitForFunction(()=>window.__opened.length===1);
 assert.deepEqual(await page.evaluate(()=>window.__opened),['memo_same']);
 await assertLayerClosed(page,'#editorMask','日期格已保存并关闭');
 assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2']?.text),'打开备忘录前的文字');
});

test('手机日历编辑页：长备忘录不撑出屏幕，“打开”始终可见，标签行与添加行等宽',async t=>{
 const {page}=await fixture(t);
 // 模拟系统字体放大（安卓 WebView 只放大文字，不改变布局宽度）。
 await page.addStyleTag({content:'html{-webkit-text-size-adjust:115%;text-size-adjust:115%}'});
 await page.evaluate(()=>{const at=h=>new Date(2026,9,2,h).getTime();window.ChronicleMemoAdapter={list:async()=>[
  {id:'memo_long',createdAt:at(9),title:'',body:'这是一条没有标题而且第一行特别长的合成备忘录用来检查窄屏上会不会把卡片撑出屏幕之外后面还有很多字\n第二行也很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长'},
  {id:'memo_cmd',createdAt:at(10),title:'合成命令清单',body:'synthetic-command --with-a-very-long-unbreakable-argument-list-that-never-wraps --another-flag'}]};});
 for(const width of [320,390]){
  await page.setViewportSize({width,height:844});await page.evaluate(()=>MobileChronicle.openJournalDay('2026-10-2'));
  await page.locator('#editorMemoEntries .calendar-memo-entry').nth(1).waitFor({state:'visible'});
  const layout=await page.evaluate(()=>{const box=el=>el.getBoundingClientRect(),host=document.getElementById('editorMemoEntries'),section=box(host);
   return{width:innerWidth,scroll:document.documentElement.scrollWidth,section:[section.left,section.right],
    entries:[...host.querySelectorAll('.calendar-memo-entry')].map(entry=>{const r=box(entry),open=box(entry.lastElementChild),title=box(entry.firstElementChild);return{left:r.left,right:r.right,open:[open.left,open.right,open.width],titleBottom:title.bottom,previewTop:box(entry.querySelector('.calendar-memo-preview')).top,text:entry.lastElementChild.textContent};}),
    heading:[getComputedStyle(host.querySelector('h3')).fontSize,getComputedStyle(document.querySelector('#editorJournalEntries h3')).fontSize,parseFloat(getComputedStyle(host.querySelector('h3')).marginTop)],
    tagRow:[box(document.getElementById('tagRow')).left,box(document.getElementById('tagRow')).right,getComputedStyle(document.getElementById('tagRow')).backgroundColor],tagAdd:[box(document.querySelector('.tag-add')).left,box(document.querySelector('.tag-add')).right]};});
  assert.ok(layout.scroll<=layout.width,width+' 页面没有横向溢出');
  for(const entry of layout.entries){assert.ok(entry.left>=layout.section[0]&&entry.right<=layout.section[1]+.5,width+' 备忘录卡片留在分区内 '+JSON.stringify(entry));assert.equal(entry.text,'打开');assert.ok(entry.open[2]>10&&entry.open[1]<=entry.right,width+' “打开”完整可见');assert.ok(entry.titleBottom<=entry.previewTop+.5,width+' 标题与摘要分两行');}
  assert.equal(layout.heading[0],layout.heading[1],'“当天备忘录”与“当天日记”标题字号一致');assert.equal(layout.heading[2],0,'标题上方没有额外空隙');
  assert.deepEqual(layout.tagRow.slice(0,2),layout.tagAdd,'标签行与添加标签行左右对齐');assert.equal(layout.tagRow[2],'rgba(0, 0, 0, 0)','标签行没有底色条');
  await page.locator('#editorCancelBtn').click();
 }
});

test('手机回顾默认是与电脑端相同的近期回顾，原有视图保留；年度统计的月份标签不换行',async t=>{
 const {page}=await fixture(t);
 await page.addStyleTag({content:'html{-webkit-text-size-adjust:115%;text-size-adjust:115%}'});
 await page.evaluate(()=>{const doc=MobileDiary.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{id:'review_entry',date:'2026-10-2',title:'合成回顾日记',content:'合成正文'});MobileDiary.setDoc(doc);});
 await page.locator('[data-pane=review]').click();
 assert.deepEqual(await page.locator('.mobile-review-view-select option').allTextContents(),['近期回顾','年度统计','图库','照片日历','足迹','模板','回收站','隐藏日记','草稿箱','事件记录','事件类型','事件统计']);
 assert.equal(await page.locator('.mobile-review-view-select').inputValue(),'recent');
 assert.deepEqual(await page.locator('#reviewRange .review-range-option').allTextContents(),['近 7 天','近 30 天','近 90 天','全部']);
 assert.equal(await page.locator('#reviewRange [aria-pressed=true]').textContent(),'近 30 天');
 const row=page.locator('#paneReview .review-entry',{hasText:'合成回顾日记'});assert.equal(await row.locator('.review-entry-type').textContent(),'日记');
 const fit=await page.evaluate(()=>{const range=document.getElementById('reviewRange').getBoundingClientRect(),options=[...document.querySelectorAll('.review-range-option')].map(el=>el.getBoundingClientRect());return{scroll:document.documentElement.scrollWidth<=innerWidth,oneRow:new Set(options.map(r=>Math.round(r.top))).size===1,inside:options.every(r=>r.left>=range.left&&r.right<=range.right+.5),nested:getComputedStyle(document.querySelector('#paneReview .review-timeline')).overflowY};});
 assert.deepEqual(fit,{scroll:true,oneRow:true,inside:true,nested:'visible'});
 await page.locator('#reviewRange [data-range="7"]').click();assert.equal(await page.locator('#reviewRange [aria-pressed=true]').textContent(),'近 7 天');assert.equal(await page.locator('.review-card-note').first().textContent(),'近 7 天');
 await row.click();await page.locator('.diary-reader.show').waitFor();assert.equal(await page.locator('.diary-reader.show .diary-reader-title').textContent(),'合成回顾日记','回顾里点日记先进阅读页');assert.equal(await page.locator('#diaryEditor').isVisible(),false);
 await page.evaluate(()=>{MobileChronicle.switchPane('review');MobileJournalReview.show('statistics');});assert.equal(await page.evaluate(()=>MobileDiary.isReading()),false,'离开日记页时阅读页一起关掉');
 const labels=await page.evaluate(()=>[...document.querySelectorAll('.journal-month-label')].map(el=>{const r=el.getBoundingClientRect(),column=el.parentElement.getBoundingClientRect();return{text:el.innerText.trim(),height:r.height,line:parseFloat(getComputedStyle(el).lineHeight)||parseFloat(getComputedStyle(el).fontSize)*1.3,inside:r.left>=column.left-.5&&r.right<=column.right+.5,bottom:Math.round(r.bottom)};}));
 assert.deepEqual(labels.map(l=>l.text),['1','2','3','4','5','6','7','8','9','10','11','12'],'窄屏只留数字');
 assert.ok(labels.every(l=>l.height<=l.line*1.5&&l.inside),'月份标签单行且不超出自己的列 '+JSON.stringify(labels.slice(9)));assert.equal(new Set(labels.map(l=>l.bottom)).size,1,'十二个月份标签底边对齐');
 assert.match(await page.locator('#mobileReviewContent').textContent(),/日历中的近期记录/);
});


test('手机日记：心情为下拉选择并可自定义；缩进与表情栏只在编辑正文时出现；新标签与新类别两行对称',async t=>{
 const {page}=await fixture(t);await page.addStyleTag({content:'html{-webkit-text-size-adjust:115%;text-size-adjust:115%}'});
 await page.locator('[data-pane=diary]').click();await page.locator('#diaryNewBtn').click();
 await openJournalFold(page,'journalMoreInfo');const mood=page.locator('#journalMood');
 const options=await mood.locator('option').allTextContents();assert.equal(options[0],'未选择');assert.ok(options.includes('😌 平静'));assert.equal(options.at(-1),'自定义…');
 await mood.selectOption('😌 平静');assert.equal(await mood.inputValue(),'😌 平静');
 await mood.selectOption({label:'自定义…'});const custom=page.locator('.chronicle-mood-custom');await custom.waitFor({state:'visible'});
 assert.equal(await mood.inputValue(),'😌 平静','选“自定义…”时先保留原心情');
 await custom.fill('有点想家的周日下午');assert.equal(await mood.inputValue(),'有点想家的周日下','最多 8 个字');
 // 编辑工具栏：查看时隐藏，聚焦正文后出现，按钮不抢走焦点。
 const tools=page.locator('#diaryIndentTools');await page.locator('#diaryTitle').focus();assert.equal(await tools.isVisible(),false,'不编辑正文时不显示');
 await page.locator('#diaryContent').focus();await tools.waitFor({state:'visible'});
 assert.deepEqual(await tools.locator('button').allTextContents(),['缩进','减少缩进','表情','图片','拍照']);
 await page.locator('#diaryContent').fill('正文');await page.locator('#diaryInlineEmoji').click();
 await page.locator('.chronicle-emoji-picker').waitFor();assert.equal(await tools.isVisible(),true,'表情面板打开时工具栏保留');
 await page.locator('.chronicle-emoji-picker [data-emoji], .chronicle-emoji-picker .chronicle-emoji-grid button').first().click();
 assert.notEqual(await page.locator('#diaryContent').inputValue(),'正文','表情插进正文');
 await page.locator('#diaryTitle').focus();await page.waitForFunction(()=>!document.getElementById('diaryIndentTools').classList.contains('is-active'));
 // 新标签、新类别：同一种输入行，按钮等宽、左右对齐，且都不折叠。
 const rows=await page.locator('.diary-common-create .diary-add-row').evaluateAll(nodes=>nodes.map(row=>{const input=row.querySelector('input').getBoundingClientRect(),button=row.querySelector('button').getBoundingClientRect();return{left:Math.round(input.left),inputWidth:Math.round(input.width),buttonWidth:Math.round(button.width),right:Math.round(button.right),hidden:!row.getClientRects().length,text:row.querySelector('button').textContent};}));
 assert.equal(rows.length,2);assert.deepEqual(rows.map(r=>r.text),['添加标签','添加类别']);assert.ok(rows.every(r=>!r.hidden));
 assert.equal(rows[0].left,rows[1].left);assert.equal(rows[0].right,rows[1].right);assert.equal(rows[0].buttonWidth,rows[1].buttonWidth);
 await page.locator('#diaryNewCategory').fill('合成类别');await page.locator('#diaryAddCategoryBtn').click();
 assert.equal(await page.locator('#diaryCategory option:checked').textContent(),'合成类别');
});

test('手机日期编辑：返回键与下划都能关闭；有未保存修改先确认；在输入框上滑动或被打断不关闭',async t=>{
 const {page}=await fixture(t);
 await page.evaluate(()=>{window.__back=[];Capacitor.Plugins.App.addListener=(name,cb)=>{if(name!=='backButton')return Promise.resolve({remove(){}});const item={cb};__back.push(item);return Promise.resolve({remove:async()=>{__back=__back.filter(x=>x!==item);}});};});
 const open=async()=>{await page.evaluate(()=>MobileChronicle.openJournalDay('2026-10-2'));await page.waitForFunction(()=>document.getElementById('editorMask').classList.contains('show')&&__back.length===1);};
 const shown=()=>page.evaluate(()=>document.getElementById('editorMask').classList.contains('show'));
 const back=()=>page.evaluate(()=>__back.forEach(item=>item.cb({canGoBack:false})));
 const swipe=(selector,distance,end='touchend')=>page.evaluate(({selector,distance,end})=>{
  const target=document.querySelector(selector),box=target.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+Math.min(10,box.height/2);
  const fire=(type,dy)=>{const touch=new Touch({identifier:1,target,clientX:x,clientY:y+dy});target.dispatchEvent(new TouchEvent(type,{touches:type==='touchmove'||type==='touchstart'?[touch]:[],changedTouches:[touch],bubbles:true,cancelable:true}));};
  fire('touchstart',0);for(let dy=20;dy<=distance;dy+=20)fire('touchmove',dy);
  const moved=document.getElementById('editorSheet').style.transform;fire(end,distance);return moved;
 },{selector,distance,end});
 // 返回键：没有修改时直接关闭，并撤掉监听（之后的返回键交还给系统和其他页面）。
 await open();await back();assert.equal(await shown(),false);await page.waitForFunction(()=>__back.length===0);
 // 有修改：先确认；选“取消”留在编辑页且草稿还在，选“确定”才放弃，且不写入数据。
 await open();await page.locator('#editorText').fill('还没保存的内容');
 let asked=0;page.once('dialog',dialog=>{asked++;assert.match(dialog.message(),/未保存的修改/);dialog.dismiss();});await back();
 assert.equal(asked,1);assert.equal(await shown(),true);assert.equal(await page.locator('#editorText').inputValue(),'还没保存的内容');
 page.once('dialog',dialog=>{asked++;dialog.accept();});await back();assert.equal(asked,2);assert.equal(await shown(),false);
 assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2']),undefined,'放弃后不保存');
 // 下划：从标题处拖得不够远会弹回；拖过阈值关闭。
 await open();assert.match(await swipe('#editorTitle',60),/translateY\(60px\)/);assert.equal(await shown(),true);
 assert.equal(await page.evaluate(()=>document.getElementById('editorSheet').style.transform),'');
 // 被系统打断（touchcancel）即使拖得很远也不关闭。
 await swipe('#editorTitle',200,'touchcancel');assert.equal(await shown(),true);
 // 在正文输入框上向下滑是滚动/选字，不触发拖动。
 assert.equal(await swipe('#editorText',200),'');assert.equal(await shown(),true);
 await swipe('.sheet-handle',200);assert.equal(await shown(),false);
 // 下划时有未保存修改同样先确认。
 await open();await page.locator('#editorText').fill('下划前的草稿');page.once('dialog',dialog=>dialog.dismiss());await swipe('#editorTitle',200);
 assert.equal(await shown(),true);assert.equal(await page.locator('#editorText').inputValue(),'下划前的草稿');
 // 保存按钮照常可用，保存后监听同样撤掉。
 await page.locator('#editorSaveBtn').click();await page.waitForFunction(()=>!document.getElementById('editorMask').classList.contains('show')&&__back.length===0);
 assert.equal(await page.evaluate(()=>MobileChronicle.getTables().a.data['2026-10-2'].text),'下划前的草稿');
});
test('手机日期编辑页：“内容”与表情按钮同一行，待办标题下不再有“立即保存”说明',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>MobileChronicle.openJournalDay('2026-10-2'));await page.waitForFunction(()=>document.getElementById('editorMask').classList.contains('show'));
 const layout=await page.evaluate(()=>{const field=document.getElementById('editorTextField'),label=field.querySelector('label').getBoundingClientRect(),emoji=field.querySelector('.calendar-emoji-toolbar').getBoundingClientRect(),area=document.getElementById('editorText').getBoundingClientRect();return{sameRow:Math.abs((label.top+label.bottom)/2-(emoji.top+emoji.bottom)/2)<8,gap:area.top-Math.max(label.bottom,emoji.bottom),fullWidth:area.width>field.getBoundingClientRect().width-2,emojiRight:emoji.left>label.right};});
 assert.equal(layout.sameRow,true,'表情按钮与“内容”标题在同一行');assert.equal(layout.emojiRight,true);assert.ok(layout.gap>=0&&layout.gap<=12,'标题行与输入框之间只留一小段间距：'+layout.gap);assert.equal(layout.fullWidth,true,'输入框仍占满整行');
 assert.doesNotMatch(await page.locator('#editorSheet').textContent(),/立即保存/);
 // 启动时同步文档还没读完的只读标记：日历、页签、底部导航都不接受点按，去掉标记后恢复。
 await page.locator('#editorCancelBtn').click();
 const pointers=()=>page.evaluate(()=>['appBody','tableTabs','bottomNav'].map(id=>getComputedStyle(document.getElementById(id)).pointerEvents));
 await page.evaluate(()=>document.body.classList.add('doc-loading'));assert.deepEqual(await pointers(),['none','none','none']);
 await page.evaluate(()=>document.body.classList.remove('doc-loading'));assert.deepEqual(await pointers(),['auto','auto','auto']);
});

// ---------- 长按菜单（2.47）：手机上长按各处弹出对应的常用操作 ----------
// 合成触控：在元素上按住约半秒（推进假时钟），再松手并补一次点击；长按后松手不能顺带点开。
async function longPress(page,locator){
 const box=await locator.boundingBox(),x=box.x+Math.min(24,box.width/2),y=box.y+Math.min(16,box.height/2);
 await page.evaluate(({x,y})=>{const target=document.elementFromPoint(x,y);window.__press=target;target.dispatchEvent(new PointerEvent('pointerdown',{pointerId:21,pointerType:'touch',isPrimary:true,bubbles:true,cancelable:true,clientX:x,clientY:y,buttons:1}));},{x,y});
 await page.clock.runFor(520);
 await page.evaluate(({x,y})=>{const target=window.__press;target.dispatchEvent(new PointerEvent('pointerup',{pointerId:21,pointerType:'touch',isPrimary:true,bubbles:true,cancelable:true,clientX:x,clientY:y}));target.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:x,clientY:y}));},{x,y});
}
// 刚关掉的菜单播退场动画时节点还在（is-leaving，点不到、读屏读不到）：只看开着的那一个。
const sheetItems=page=>page.locator('.chronicle-context-menu.is-sheet:not(.is-leaving) [role=menuitem]').allTextContents();
const pick=(page,name)=>page.locator('.chronicle-context-menu.is-sheet:not(.is-leaving)').getByRole('menuitem',{name,exact:true}).click();

test('长按日历格：编辑、当天待办与日记、复制、清空；松手不会顺带打开编辑框，清空前确认',async t=>{
 const {page}=await fixture(t,{preferences:true});
 await page.evaluate(()=>{const table=MobileChronicle.getTables().a;table.data['2026-10-3']={text:'合成格子',color:'red',tags:['合成']};MobileChronicle.saveTables();});
 const day=n=>page.locator('#daysGrid .day:not(.empty)').filter({has:page.locator('.day-num',{hasText:new RegExp('^'+n+'$')})});
 await longPress(page,day(2));
 assert.equal(await page.locator('.chronicle-context-title').textContent(),'10月2日 周五');
 assert.deepEqual(await sheetItems(page),['编辑这一天','添加当天待办','写当天日记','复制文字','清空这一天…','取消']);
 assert.equal(await page.locator('#editorMask').evaluate(node=>node.classList.contains('show')),false,'长按松手没有打开编辑框');
 assert.equal(await page.locator('.is-sheet').getByRole('menuitem',{name:'清空这一天…'}).isDisabled(),true,'空白日期不能清空');
 await pick(page,'添加当天待办');
 assert.equal(await page.locator('#dayTodoMask').evaluate(node=>node.classList.contains('show')),true);assert.match(await page.locator('#dayTodoTitle').textContent(),/2026年10月2日 · 待办/);
 await page.evaluate(()=>document.getElementById('dayTodoMask').classList.remove('show'));
 // 清空：取消不改，确认后与编辑面板“清空”同一路径保存。
 await longPress(page,day(3));
 const before=await page.evaluate(()=>JSON.stringify(MobileChronicle.getTables().a.data['2026-10-3']));
 page.once('dialog',dialog=>{assert.match(dialog.message(),/清空 10月3日 的文字、颜色和标签？日历格没有回收站/);dialog.dismiss();});
 await pick(page,'清空这一天…');assert.equal(await page.evaluate(()=>JSON.stringify(MobileChronicle.getTables().a.data['2026-10-3'])),before);
 await longPress(page,day(3));page.once('dialog',dialog=>dialog.accept());await pick(page,'清空这一天…');
 await page.waitForFunction(()=>!MobileChronicle.getTables().a.data['2026-10-3']?.text);
 assert.equal(await page.locator('#editorMask').evaluate(node=>node.classList.contains('show')),false,'清空后编辑面板已关闭');
});

test('长按待办、日记卡片、备忘录：各自的常用操作生效并已保存；锁定日记时不弹',async t=>{
 const {page}=await fixture(t,{preferences:true});
 await page.evaluate(()=>MobileChronicle.switchPane('todo'));
 const todo=page.locator('#todoList .todo-item').first();await longPress(page,todo);
 assert.equal(await page.locator('.chronicle-context-title').textContent(),'甲任务');
 assert.deepEqual(await sheetItems(page),['编辑','标记为已完成','标记为紧急','标记为重要','复制文字','删除','取消']);
 await pick(page,'标记为紧急');await page.waitForFunction(()=>MobileChronicle.getTables().a.todos[0].urgent===true);
 await longPress(page,page.locator('#todoList .todo-item').first());await pick(page,'标记为已完成');
 await page.waitForFunction(()=>MobileChronicle.getTables().a.todos[0].done===true);
 // 日记卡片：置顶并写进同步文档。
 await page.evaluate(()=>{MobileChronicle.switchPane('diary');document.querySelector('#mobileRecordToolbar [data-record-kind=all]')?.click();});
 const card=page.locator('#diaryList .diary-card',{hasText:'已有日记'});await card.waitFor();await longPress(page,card);
 assert.deepEqual(await sheetItems(page),['打开','编辑','置顶','隐藏只在“隐藏日记”里显示','复制正文','移入回收站','取消']);
 assert.equal(await page.locator('#diaryEditor').evaluate(node=>node.classList.contains('show')),false,'长按松手没有打开日记');
 assert.equal(await page.evaluate(()=>MobileDiary.isReading()),false,'长按松手也没有进阅读页');
 await pick(page,'置顶');await page.waitForFunction(()=>ChronicleDiaryNative.detailsForEntry(MobileDiary.getDoc().diary.entries.old).pinnedAt>0);
 await longPress(page,page.locator('#diaryList .diary-card',{hasText:'已有日记'}));assert.equal((await sheetItems(page))[2],'取消置顶');await pick(page,'取消');
 // 锁定日记时长按不弹菜单。
 await page.evaluate(()=>document.documentElement.classList.add('journal-locked'));await longPress(page,page.locator('#diaryList .diary-card').first());
 assert.equal(await page.locator('.chronicle-context-menu:not(.is-leaving)').count(),0);await page.evaluate(()=>document.documentElement.classList.remove('journal-locked'));
 // 备忘录：长按卡片。
 await page.evaluate(async()=>{await window.ChronicleMemoAdapter.save({title:'合成备忘录',body:'合成正文',format:'plain',category:'',tags:[]});MobileChronicle.switchPane('memos');await MobileMemoWorkspace.refresh();});
 const memo=page.locator('.memo-note-card',{hasText:'合成备忘录'});await memo.waitFor();await longPress(page,memo);
 assert.equal(await page.locator('.chronicle-context-title').textContent(),'合成备忘录');
 assert.deepEqual(await sheetItems(page),['打开','置顶','复制正文','导出','移入回收站','取消']);
 await pick(page,'置顶');await page.waitForFunction(async()=>(await window.ChronicleMemoAdapter.list({})).some(note=>note.title==='合成备忘录'&&note.pinned));
});

test('手机备忘录先看后改：点卡片进盖满屏幕的阅读页；“编辑”改正文、“完成”保存回阅读页；返回先回阅读页，再回列表',async t=>{
 const {page}=await fixture(t,{preferences:true});
 await page.evaluate(async()=>{await window.ChronicleMemoAdapter.save({title:'合成备忘录',body:'## 合成小标题\n\n合成正文',format:'markdown',category:'',tags:[]});MobileChronicle.switchPane('memos');await MobileMemoWorkspace.refresh();});
 const memo=page.locator('.memo-note-card',{hasText:'合成备忘录'});await memo.waitFor();
 assert.equal(await page.evaluate(()=>MobileMemoWorkspace.mode()),'list');assert.equal(await layerShown(page,'.memo-page'),false);
 await memo.click();await page.waitForFunction(()=>MobileMemoWorkspace.mode()==='reader');assert.equal(await layerShown(page,'.memo-page'),true);
 // 整屏页是从右侧推进来的：等进场动画播完再量位置。
 const settle=()=>page.evaluate(()=>Promise.allSettled(document.querySelector('.memo-page').getAnimations().map(animation=>animation.finished)));await settle();
 const layout=()=>page.evaluate(()=>{const sheet=document.querySelector('.memo-page'),box=sheet.getBoundingClientRect(),host=document.getElementById('mobileMemoContent'),covered=(x,y)=>sheet.contains(document.elementFromPoint(x,y));
  return{box:[box.left,box.top,box.width,box.height].map(Math.round),covers:[covered(195,24),covered(195,420),covered(195,820)],onBody:sheet.parentElement===document.body,inList:host.querySelectorAll('.memo-reading,.memo-body,.memo-title').length,cards:host.querySelectorAll('.memo-note-card').length};});
 assert.deepEqual(await layout(),{box:[0,0,390,844],covers:[true,true,true],onBody:true,inList:0,cards:1},'阅读页盖满屏幕（顶栏和底部导航都在它下面），列表留在原处');
 assert.equal(await page.locator('.memo-page .memo-reading .diary-reader-title').textContent(),'合成备忘录');
 assert.equal(await page.locator('.memo-page .memo-reading .diary-reader-text h2').textContent(),'合成小标题','Markdown 渲染出来');
 assert.equal(await page.locator('.memo-page .memo-body').isVisible(),false,'阅读时没有输入框');
 // “编辑”→改正文→“完成”：保存，回到阅读页。
 await page.locator('.memo-page-bar .memo-edit-button').click();await page.waitForFunction(()=>MobileMemoWorkspace.mode()==='editor');
 assert.equal(await page.locator('.memo-page .memo-heading').textContent(),'编辑备忘录');
 await page.locator('.memo-page .memo-body').fill('## 改过的小标题\n\n手机上改过的合成正文');
 await page.locator('.memo-page-bar .memo-done-button').click();await page.waitForFunction(()=>MobileMemoWorkspace.mode()==='reader');
 assert.equal(await page.locator('.memo-page .memo-reading .diary-reader-text h2').textContent(),'改过的小标题');
 assert.equal(await page.evaluate(async()=>(await window.ChronicleMemoAdapter.list({})).find(note=>note.title==='合成备忘录').body),'## 改过的小标题\n\n手机上改过的合成正文','“完成”时已经保存');
 // 返回（安卓返回键走的就是这个入口）：编辑中先结束编辑回阅读页，阅读页再回列表，列表上交还给应用。
 await page.evaluate(()=>MobileMemoWorkspace.edit());assert.equal(await page.evaluate(()=>MobileMemoWorkspace.mode()),'editor');
 assert.equal(await page.evaluate(()=>MobileMemoWorkspace.back()),true);assert.equal(await page.evaluate(()=>MobileMemoWorkspace.mode()),'reader');assert.equal(await layerShown(page,'.memo-page'),true);
 assert.equal(await page.evaluate(()=>MobileMemoWorkspace.back()),true);assert.equal(await page.evaluate(()=>MobileMemoWorkspace.mode()),'list');
 await assertLayerClosed(page,'.memo-page','回到列表：整屏页收起');
 assert.equal(await page.evaluate(()=>MobileMemoWorkspace.back()),false,'列表上的返回交还给应用');
 assert.equal(await memo.isVisible(),true);
});

test('手机日历从周日开始，周末格子带浅底；日记小日历同样周日开头',async t=>{
 const {page}=await fixture(t);
 assert.deepEqual(await page.locator('.weekdays span').allTextContents(),['日','一','二','三','四','五','六']);
 // 2026 年 10 月 1 日是周四：前面空 4 格。
 assert.equal(await page.locator('#daysGrid .day.empty').evaluateAll(cells=>{const first=cells[0]?.parentElement;return [...first.children].findIndex(cell=>!cell.classList.contains('empty'));}),4);
 const weekend=await page.evaluate(()=>{const cells=[...document.querySelectorAll('#daysGrid .day:not(.empty)')],day=n=>cells[n-1];return {sat:day(3).classList.contains('weekend'),sun:day(4).classList.contains('weekend'),mon:day(5).classList.contains('weekend'),bg:[getComputedStyle(day(10)).backgroundColor,getComputedStyle(day(6)).backgroundColor]};});
 assert.deepEqual([weekend.sat,weekend.sun,weekend.mon],[true,true,false]);assert.notEqual(weekend.bg[0],weekend.bg[1],'周末格子有浅底');
 await page.evaluate(()=>MobileChronicle.switchPane('diary'));
 const labels=await page.evaluate(()=>{const fold=document.querySelector('#paneDiary .diary-date-fold');if(fold)fold.open=true;return [...document.querySelectorAll('#paneDiary .diary-date-weekday')].map(node=>node.textContent);});
 assert.deepEqual(labels.slice(0,7),['日','一','二','三','四','五','六']);
});
