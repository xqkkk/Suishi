'use strict';
// Full source shells and real editors; only synthetic records and isolated browser storage.
// The local server permits source assets only. All external/network sync is blocked.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native');
const ROOT=path.resolve(__dirname,'..'),OUT=path.join(ROOT,'.mac-build/themes');
const IDS=['paper','sage','porcelain','rose','sand','ink','mist','dusk'];
let server,browser,origin;
const tables={fixture:{name:'合成日历',data:{'2026-10-5':{text:'读几页书',color:'green'},'2026-10-6':{text:'写下一点想法',color:'yellow'}},todoData:{},todos:[]}};
const doc=Model.docFromLegacy(tables,[]);
// 分类要先建好再引用（日记里存的是分类编号），卡片上才会显示分类小块。
Model.saveDiaryCategory(doc,{id:'cat_life',name:'生活'});
Model.saveDiaryEntry(doc,{id:'theme-entry',date:'2026-10-5',title:'秋日的一页',content:'今天读了几页书，给生活留一点空白。\n\n慢一点，也会走到。',tags:['阅读'],category:'cat_life',images:[]});
for(const [id,color] of [['cream','#ffeec0'],['dark','#222222']])Model.saveDiaryEntry(doc,{id:'theme-custom-'+id,date:'2026-10-4',title:'保留自选卡片颜色',content:'独立颜色的卡片也应保持清晰阅读。',tags:['阅读'],category:'cat_life',images:[],details:{...Native.createDetails(),appearance:{color}}});

test.before(async()=>{fs.mkdirSync(OUT,{recursive:true});server=http.createServer((req,res)=>{let p;try{p=decodeURIComponent(new URL(req.url,'http://fixture').pathname);}catch{res.writeHead(400).end();return;}
 const allowed=p==='/index.html'||p==='/mobile/www/index.html'||/^\/(scripts|shared|styles|vendor|mobile\/www\/(js|css|vendor|styles))\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:js|css|png|jpg|svg|woff2?)$/.test(p);
 if(!allowed||p.includes('..')){res.writeHead(404).end();return;}let file=path.join(ROOT,p);
 if(p.startsWith('/mobile/www/js/shared/'))file=path.join(ROOT,'shared',path.basename(p));
 if(p.startsWith('/mobile/www/css/')&&fs.existsSync(path.join(ROOT,'shared',path.basename(p))))file=path.join(ROOT,'shared',path.basename(p));
 if(p.startsWith('/mobile/www/styles/themes/'))file=path.join(ROOT,'styles/themes',path.basename(p));
 try{res.setHeader('Content-Type',p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':p.endsWith('.png')?'image/png':p.endsWith('.svg')?'image/svg+xml':'text/html');res.end(fs.readFileSync(file));}catch{res.writeHead(404).end();}
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--disable-background-networking']});});
test.after(async()=>{if(browser){const images=IDS.map(id=>({id,file:path.join(OUT,'gallery-desktop-'+id+'.png')})).filter(item=>fs.existsSync(item.file));if(images.length===8){const page=await browser.newPage({viewport:{width:1600,height:710}});await page.route('**/*',r=>r.abort());await page.setContent('<html><body style="margin:0;padding:20px;box-sizing:border-box;background:#ecece8;font-family:system-ui;color:#293831"><h1 style="font-size:22px;margin:0 0 16px">Chronicle · 八种整体配色</h1><main style="display:grid;grid-template-columns:repeat(4,1fr);gap:15px">'+images.map(({id,file})=>'<figure style="margin:0"><img style="display:block;width:100%;border-radius:10px" src="data:image/png;base64,'+fs.readFileSync(file).toString('base64')+'"><figcaption style="font-size:14px;font-weight:600;padding:9px 2px">'+({paper:'暖纸',sage:'青苔',porcelain:'月白',rose:'蔷薇',sand:'麦田',ink:'夜墨',mist:'远山',dusk:'暮色'})[id]+'</figcaption></figure>').join('')+'</main></body></html>');await page.screenshot({path:path.join(OUT,'themes-overview.png'),fullPage:true});await page.close();}await browser.close();}if(server)await new Promise(r=>server.close(r));});

async function fixture(t,platform,width){const context=await browser.newContext({viewport:{width,height:920},timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'}),page=await context.newPage(),errors=[],external=[],badAssets=[];
 await context.route('**/*',route=>{if(route.request().url().startsWith(origin+'/'))return route.continue();external.push(route.request().url());return route.abort();});
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.dismiss());page.on('response',r=>{if(r.status()>=400&&r.url().includes('/themes/'))badAssets.push(r.url());});
 await page.addInitScript(({platform,tables,doc})=>{
  if(!localStorage.getItem('__themeFixtureSeeded')){localStorage.setItem('__themeFixtureSeeded','true');localStorage.setItem('calendarTables',JSON.stringify(tables));localStorage.setItem('currentTableId','fixture');localStorage.setItem('customTags','[]');localStorage.setItem('syncDoc',JSON.stringify(doc));localStorage.setItem('activeWorkspace','journal');localStorage.setItem('journalAutoContext','off');localStorage.setItem('widgetOpacity','0.85');localStorage.setItem('prefs:legacyData',JSON.stringify({tables,customTags:[]}));localStorage.setItem('prefs:syncDoc',JSON.stringify(doc));localStorage.setItem('prefs:currentTableId','fixture');localStorage.setItem('prefs:syncConfig',JSON.stringify({enabled:false,username:'',password:'',folder:'Synthetic'}));}
  if(platform==='mobile'){window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android',Plugins:{Preferences:{get:async({key})=>({value:localStorage.getItem('prefs:'+key)}),set:async({key,value})=>localStorage.setItem('prefs:'+key,value)}}};return;}
  window.__themeIpcCalls=[];
  const ipc={sendSync(channel){if(channel==='get-cloud-sync-enabled')return false;if(channel==='get-window-opacity')return .85;if(channel==='get-window-size')return{width:1280,height:920,min:500,max:1200,mode:'manual'};return '';},send(){},on(){},removeListener(){},invoke:async(channel,args)=>{__themeIpcCalls.push(channel);
   if(channel==='desktop-sync-get-settings')return{enabled:false,baseUrl:'https://synthetic.invalid/dav/',folder:'Synthetic',username:'',hasPassword:false};
   if(channel==='journal-capabilities')return{location:false,weather:false,recording:false,reminders:false,systemAuthentication:false};if(channel==='journal-device-info')return{name:'Synthetic Mac',platform:'darwin',appVersion:'test'};if(channel==='journal-get-reminder')return{enabled:false,time:'21:00',message:''};if(channel==='usage-get-settings')return{enabled:false,recordApplications:true,recordTitles:false,syncEnabled:false,captureSupported:true};
   if(channel.startsWith('memo-')){const M=window.ChronicleMemoModel;if(!M)return channel==='memo-list'||channel==='memo-listDrafts'?[]:null;const memo=JSON.parse(localStorage.getItem('__themeMemos')||'null')||M.createDocument();if(channel==='memo-list')return M.list(memo,args);if(channel==='memo-get')return M.get(memo,args);if(channel==='memo-save'){const result=M.save(memo,args,{deviceId:'synthetic-desktop',now:Date.now()});localStorage.setItem('__themeMemos',JSON.stringify(result.doc||result));return M.get(result.doc||result,args.id);}if(channel==='memo-listDrafts')return[];if(channel==='memo-status')return{status:'disabled'};return null;}return{status:'canceled'};}};
  const nofs={existsSync:()=>false,mkdirSync(){},readFileSync(){throw Error('Synthetic fs refuses reads');},writeFileSync(){throw Error('Synthetic fs refuses writes');},readdirSync:()=>[],unlinkSync(){throw Error('Synthetic fs refuses removals');}};
  window.require=name=>{if(name==='electron')return{ipcRenderer:ipc};if(name==='fs')return nofs;if(name==='path')return{join:(...v)=>v.join('/')};throw Error('Synthetic require rejected '+name);};
 },{platform,tables,doc});
 await page.goto(origin+(platform==='mobile'?'/mobile/www/index.html':'/index.html'));
 await page.waitForFunction(p=>p==='mobile'?Boolean(window.MobileChronicle&&window.MobileDiary):Boolean(window.ChronicleJournalDesktop&&window.ChronicleJournalSettings),platform);
 await page.waitForFunction(()=>Boolean(document.documentElement.dataset.appTheme));
 if(platform==='desktop')await page.addScriptTag({path:path.join(ROOT,'shared/memo-model.js')});
 t.after(async()=>{await context.close();assert.deepEqual(errors,[],'No uncaught errors');assert.deepEqual(external,[],'No external resources or user cloud');assert.deepEqual(badAssets,[],'Bundled backgrounds must load without 404');});
 return page;
}
async function openAppearance(p,platform){if(platform==='mobile'){await p.locator('#settingsBtn').click();await p.locator('[data-settings-section="appearance"]').click();}else{await p.locator('#menuToggleBtn').click();await p.locator('[data-menu-tab="appearance"]').click();}await p.locator('.chronicle-theme-picker').waitFor({state:'visible'});}
async function closeSettings(p,platform){await p.locator(platform==='mobile'?'#settingsCloseBtn':'.menu-close').click();}
async function pick(p,id){await p.locator('[data-theme-choice="'+id+'"]').click();await p.waitForFunction(id=>document.documentElement.dataset.appTheme===id,id);await p.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(r));await Promise.allSettled(document.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished));});assert.equal(await p.locator('[data-theme-choice="'+id+'"]').getAttribute('aria-checked'),'true');}
async function assertContrast(p,selectors,context){const records=await p.evaluate(selectors=>{
 const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});
 function parse(s){ctx.clearRect(0,0,1,1);ctx.fillStyle=s;ctx.fillRect(0,0,1,1);const v=ctx.getImageData(0,0,1,1).data;return[v[0],v[1],v[2],v[3]/255];}
 function over(a,b){return[a[0]*a[3]+b[0]*(1-a[3]),a[1]*a[3]+b[1]*(1-a[3]),a[2]*a[3]+b[2]*(1-a[3]),1];}
 function lum(c){const x=c.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*x[0]+.7152*x[1]+.0722*x[2];}
 return selectors.flatMap(selector=>[...document.querySelectorAll(selector.replace('::placeholder',''))].filter(el=>!el.disabled&&el.getAttribute('aria-disabled')!=='true'&&el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0).slice(0,6).map(el=>{const parents=[];for(let n=el;n;n=n.parentElement)parents.unshift(n);let bg=[255,255,255,1];for(const n of parents)bg=over(parse(getComputedStyle(n).backgroundColor),bg);const style=getComputedStyle(el,selector.endsWith('::placeholder')?'::placeholder':null),color=parse(style.color);color[3]*=Number(style.opacity);const fg=over(color,bg),a=lum(fg),b=lum(bg);return{selector,text:(el.innerText||el.getAttribute('aria-label')||el.tagName).slice(0,24),fg:style.color,opacity:style.opacity,bg:bg.slice(0,3).map(Math.round),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),ancestry:parents.map(n=>({node:n.id||n.tagName,ink:getComputedStyle(n).getPropertyValue('--ink'),themeInk:getComputedStyle(n).getPropertyValue('--theme-ink'),style:n.getAttribute('style')}))};}));
 },selectors);assert.ok(records.length>0,context+' contrast fixture visible');for(const record of records)assert.ok(record.ratio>=4.5,context+' '+JSON.stringify(record));return records;}
async function assertNoOverflow(p,selectors,label){const values=await p.evaluate(selectors=>({viewport:innerWidth,page:document.documentElement.scrollWidth,items:selectors.flatMap(s=>[...document.querySelectorAll(s)].filter(el=>el.getBoundingClientRect().width>0).map(el=>({selector:s,client:el.clientWidth,scroll:el.scrollWidth,rect:el.getBoundingClientRect().toJSON()})))}),selectors);assert.ok(values.page<=values.viewport+1,label+' page overflow '+JSON.stringify(values));for(const el of values.items)assert.ok(el.scroll<=el.client+1,label+' horizontal overflow '+JSON.stringify(el));}

for(const platform of ['desktop','mobile'])test(platform+' eight global themes persist through real settings adapter and leave content/opacity unchanged',async t=>{
 const p=await fixture(t,platform,platform==='mobile'?390:1280);
 const original=await p.evaluate(()=>({doc:localStorage.getItem('syncDoc'),mobileDoc:localStorage.getItem('prefs:syncDoc'),opacity:localStorage.getItem('widgetOpacity')}));
 await openAppearance(p,platform);assert.equal(await p.locator('[data-theme-choice]').count(),IDS.length);
 const audit=[];for(const id of IDS){await pick(p,id);audit.push({id,colors:await assertContrast(p,['.chronicle-theme-picker h3','.chronicle-theme-picker p','.chronicle-theme-name','.chronicle-theme-note','.chronicle-theme-status','[data-theme-reset]'],platform+' '+id)});await assertNoOverflow(p,['.chronicle-theme-picker',platform==='mobile'?'#settingsSheet':'#menuDropdown'],platform+' '+id);await p.screenshot({path:path.join(OUT,platform+'-'+id+'-settings.png')});if(platform==='desktop'){const style=await p.addStyleTag({content:'.diary-card[data-custom-background=true]{display:none!important}'});await p.screenshot({path:path.join(OUT,'gallery-desktop-'+id+'.png')});await style.evaluate(el=>el.remove());}if(['mist','dusk'].includes(id)){const imageState=await p.evaluate(async()=>{const value=getComputedStyle(document.querySelector('.app-shell')||document.body).backgroundImage;const urls=[...value.matchAll(/url\("?([^"\)]+)"?\)/g)].map(m=>m[1]);return{value,images:await Promise.all(urls.map(url=>new Promise(resolve=>{const image=new Image();image.onload=()=>resolve({url,width:image.naturalWidth});image.onerror=()=>resolve({url,width:0});image.src=url;})))};});assert.ok(imageState.images.some(image=>image.width>=1024),platform+' image theme actually loads '+JSON.stringify(imageState));}}
 const latest=await p.evaluate(()=>({doc:localStorage.getItem('syncDoc'),mobileDoc:localStorage.getItem('prefs:syncDoc'),opacity:localStorage.getItem('widgetOpacity')}));assert.deepEqual(latest,original,'Theme writes only local appearance preference');
 await p.reload();await p.waitForFunction(()=>document.documentElement.dataset.appTheme==='dusk');await openAppearance(p,platform);assert.equal(await p.locator('[data-theme-choice=dusk]').getAttribute('aria-checked'),'true');
 fs.writeFileSync(path.join(OUT,platform+'-contrast.json'),JSON.stringify(audit,null,2));
});

for(const platform of ['desktop','mobile'])for(const width of [390,840,1280])test(platform+' '+width+'px diary, Markdown and memo stay readable without horizontal overflow',async t=>{
 const p=await fixture(t,platform,width);
 for(const id of IDS){
  await openAppearance(p,platform);await pick(p,id);await closeSettings(p,platform);
  if(platform==='mobile')await p.evaluate(()=>MobileChronicle.switchPane('diary'));else await p.evaluate(()=>switchWorkspace('journal'));
  const card=p.locator('.diary-card').first();await card.waitFor({state:'visible'});
  await assertContrast(p,['.diary-card-date','.diary-card-title','.diary-card-preview','.diary-card-category','.diary-tag-chip','#diaryCategoryChips button','#diaryTagChips button','#diarySearch::placeholder','#diaryNewCategory::placeholder'],platform+' '+width+' '+id+' diary');
  assert.equal(await p.locator('.diary-card[data-custom-background="true"]').count(),2,'User card colors remain explicit native colors');
  await assertNoOverflow(p,['.diary-card'],platform+' '+width+' '+id+' diary');
  // 共用小部件样式（shared/common-ui.css，每种主题下都一样）：分类是浅底小圆块，标签是不带底色、不带边框的“#标签”。
  const chips=await p.evaluate(()=>{const clear=value=>/rgba\(0, 0, 0, 0\)|transparent/.test(value),first=selector=>[...document.querySelectorAll(selector)].find(el=>el.getClientRects().length);
   const category=getComputedStyle(first('.diary-card .diary-card-category')),tag=getComputedStyle(first('.diary-card .diary-tag-chip'));
   return{category:[!clear(category.backgroundColor),parseFloat(category.borderTopLeftRadius)>=9],tag:[clear(tag.backgroundColor),tag.borderTopWidth,tag.paddingLeft]};});
  assert.deepEqual(chips,{category:[true,true],tag:[true,'0px','0px']},platform+' '+width+' '+id+' 分类与标签小块');
  // 点开日记先进阅读页（内容对比度也要够），点“编辑”再进编辑器。
  await card.click();await p.locator('.diary-reader.show .diary-reader-edit').waitFor({state:'visible'});
  await assertContrast(p,['.diary-reader.show .diary-reader-date','.diary-reader.show .diary-reader-text','.diary-reader.show .diary-reader-edit'],platform+' '+width+' '+id+' reader');
  await p.locator('.diary-reader.show .diary-reader-edit').click();await p.locator('#diaryContent').waitFor({state:'visible'});
  const format=p.locator('#journalFormat');await format.selectOption('markdown');await p.locator('#diaryContent').scrollIntoViewIfNeeded();
  await assertContrast(p,['#diaryTitle','#diaryContent','.cmd-button','.cmd-mode','.cmd-count'],platform+' '+width+' '+id+' editor');
  await assertNoOverflow(p,['.chronicle-md-editor'],platform+' '+width+' '+id+' editor');
  // 折叠区（编辑页里的“附件与工具”）：系统自带的三角不显示，记号是 summary::before 画的小箭头。
  const fold=await p.locator(platform==='mobile'?'#diaryAttachmentsDetails > summary':'#journalAttachmentSection > summary').evaluate(summary=>{const arrow=getComputedStyle(summary,'::before');return[getComputedStyle(summary).listStyleType,arrow.content!=='none'&&arrow.content!=='normal',arrow.borderRightWidth!=='0px'&&arrow.borderBottomWidth!=='0px'];});
  assert.deepEqual(fold,['none',true,true],platform+' '+width+' '+id+' 折叠区的箭头');
  await p.screenshot({path:path.join(OUT,platform+'-'+width+'-'+id+'-editor.png')});
  if(platform==='mobile')await p.locator('#diaryCancelBtn').click();else await p.getByRole('button',{name:'取消',exact:true}).click();
  await p.evaluate(async platform=>{if(platform==='mobile'){await MobileChronicle.switchPane('memos');await MobileMemoWorkspace.newNote();}else{await switchWorkspace('memos');await ChronicleMemoWorkspace.newNote();}},platform);
  await p.getByLabel('备忘录标题').fill('记录生活的碎片');await p.getByLabel('备忘录正文',{exact:true}).fill('写下一个小小的想法，让它可以慢慢生长。');await p.getByLabel('备忘录正文格式').selectOption('markdown');
  const before=await p.getByLabel('备忘录正文',{exact:true}).inputValue();
  await p.evaluate(async platform=>{const ok=await(platform==='mobile'?MobileMemoWorkspace:ChronicleMemoWorkspace).beforeLeave();if(!ok)throw Error('Synthetic memo save failed');},platform);
  await assertContrast(p,['.memo-title','.memo-body','.memo-save-state','.memo-field span','.memo-button.memo-primary','.memo-editor-footer','.cmd-button'],platform+' '+width+' '+id+' memo');
  await assertNoOverflow(p,['.chronicle-memos','.memo-writing'],platform+' '+width+' '+id+' memo');assert.equal(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),before);
  await p.screenshot({path:path.join(OUT,platform+'-'+width+'-'+id+'-memo.png')});
  // 先看后改：点“完成”保存并结束编辑。宽屏回到这一条的阅读页；窄屏回列表（手机上整屏页收起，不再盖住顶栏的设置按钮），再点开这一条看阅读页。
  const memoMode=mode=>p.waitForFunction(({platform,mode})=>(platform==='mobile'?MobileMemoWorkspace:ChronicleMemoWorkspace).mode()===mode,{platform,mode});
  await p.locator('.memo-done-button:visible').click();
  if(width<=720){await memoMode('list');await p.locator('.memo-note-card').first().click();}
  await memoMode('reader');await p.locator('.memo-reading .diary-reader-text').waitFor({state:'visible'});
  await assertContrast(p,['.memo-reading .diary-reader-title','.memo-reading .diary-reader-text','.memo-edit-button'],platform+' '+width+' '+id+' memo reader');
  await assertNoOverflow(p,['.memo-reading'],platform+' '+width+' '+id+' memo reader');
  if(width<=720){await p.locator('.memo-back:visible').click();await memoMode('list');}
 }
});

test('native Android test source uses theme picker with Activity recreation and fold preservation',()=>{const source=fs.readFileSync(path.join(ROOT,'mobile/android/app/src/androidTest/java/com/mycalendar/sync/ChronicleNativeInstrumentedTest.java'),'utf8');assert.match(source,/globalThemesPersistAcrossRecreationAndPreserveMemoFold/);});

for(const platform of ['desktop','mobile'])test(platform+' all settings sections and calendar semantic colors keep contrast in light and dark themes',async t=>{
 const p=await fixture(t,platform,platform==='mobile'?390:1280);
 for(const id of IDS){
  await openAppearance(p,platform);await pick(p,id);
  const names=platform==='mobile'?['general','appearance','record','privacy','data','sync']:['tools','appearance','record','privacy','data','sync'];
  for(const name of names){await p.locator(platform==='mobile'?'[data-settings-section="'+name+'"]':'[data-menu-tab="'+name+'"]').click();await p.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(r));await Promise.allSettled(document.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished));});
   await assertContrast(p,platform==='mobile'?['.settings-label','.settings-hint','.journal-field > span','.journal-settings-grid > label','.settings-section h3','.primary-btn']:['.menu-group-title','.menu-section-title','.control-row label','.jls-field-label','.jls-hint','.jls-check','.jls-button','.menu-save-btn'],platform+' '+id+' '+name);
  }
  await closeSettings(p,platform);await p.evaluate(async platform=>{if(platform==='mobile')await MobileChronicle.switchPane('calendar');else await switchWorkspace('calendar');},platform);
  await assertContrast(p,platform==='mobile'?['.day-number','.day-text','.day-tag','.weekdays span']:['.day-number','.day-text','.day-tag','.weekday'],platform+' '+id+' calendar');
  await p.screenshot({path:path.join(OUT,platform+'-'+id+'-calendar.png')});
 }
});
