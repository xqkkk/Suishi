'use strict';
// 手机端信息密度（2026-11）：顶栏与工具行的高度、日记卡片与待办的排布、月历格子按高度显示整行。
// 全部使用隔离浏览器里的合成数据，不读本机数据、不联网。
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model');
const root=path.resolve(__dirname,'..');let server,browser,origin;
function makeSeed(){
 const long='四点二十到五点半躺一小时十分钟 五点半到七点睡了一个半小时 八点起床 上午写论文 下午开组会 晚上跑步五公里 十一点半睡';
 const tables={a:{name:'主页',data:{'2026-10-6':{text:long,color:'green'},'2026-10-7':{text:'短'},'2026-10-8':{text:long}},todos:[],todoData:{'2026-10-8':[{id:'cell-todo',text:'格子里的待办',done:false,createdAt:1}]}}};
 for(let i=0;i<12;i++)tables.a.todos.push({id:'todo-'+i,text:'合成待办 '+i,done:false,createdAt:i+2,urgent:i===1,important:i===2});
 const doc=Model.docFromLegacy(tables,[]);
 doc.diary.categories={work:{name:'工作',order:0,updatedAt:1}};
 Model.saveDiaryEntry(doc,{id:'memory',date:'2025-10-2',title:'那年今日的合成日记',content:'合成回忆正文。',tags:[],images:[]});
 for(let i=0;i<12;i++)Model.saveDiaryEntry(doc,{id:'entry-'+i,date:'2026-10-'+(1+i%2),title:'合成日记 '+i,content:'这是隔离浏览器里的合成正文，用来检查一屏能显示几张卡片，第二行也要有字才能量出两行的高度。',category:i%3?'':'work',tags:i%2?['合成标签']:[],images:[]});
 Model.applyLegacyChanges(doc,tables,[]);return {tables,doc};
}
before(async()=>{
 server=http.createServer((req,res)=>{const url=new URL(req.url,'http://localhost');let file;
  if(url.pathname==='/index.html')file=path.join(root,'mobile/www/index.html');
  else if(/^\/(js|css|vendor|styles)\/[a-zA-Z0-9_./-]+$/.test(url.pathname)&&!url.pathname.includes('..'))file=url.pathname.startsWith('/js/shared/')?path.join(root,'shared',path.basename(url.pathname)):url.pathname.startsWith('/css/')&&fs.existsSync(path.join(root,'shared',path.basename(url.pathname)))?path.join(root,'shared',path.basename(url.pathname)):path.join(root,'mobile/www',url.pathname);
  if(!file){res.writeHead(404);res.end();return;}
  try{res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream');res.end(fs.readFileSync(file));}catch(_){res.writeHead(404);res.end();}
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});
async function fixture(t,viewport={width:390,height:900},language=''){
 const context=await browser.newContext({viewport,timezoneId:'Asia/Shanghai',locale:'zh-CN',hasTouch:true});
 const external=[];await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin)return route.continue();external.push(url.toString());return route.abort();});
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.clock.install({time:new Date('2026-10-02T04:00:00Z')});
 await page.addInitScript(({seed,language})=>{
  if(!localStorage.getItem('legacyData')){localStorage.setItem('legacyData',JSON.stringify({tables:seed.tables,customTags:[]}));localStorage.setItem('currentTableId','a');localStorage.setItem('syncDoc',JSON.stringify(seed.doc));localStorage.setItem('syncConfig',JSON.stringify({enabled:false,username:'fixture',password:'fixture'}));if(language)localStorage.setItem('chronicleLanguage',language);}
  window.Capacitor={isNativePlatform:()=>false,Plugins:{JournalContext:{async getDevice(){return {name:'测试手机',platform:'Android',osVersion:'14',appVersion:'0.0.0'};},async locate(){return {status:'denied'};},async getPreferences(){return {privacyLock:false,reminderEnabled:false,reminderHour:21,reminderMinute:0};},async authenticate(){return {status:'ok'};},async setPrivacyLock(){return {status:'ok'};},async setReminder(){return {status:'ok'};},async saveDocument(){return {status:'ok'};},async requestMicrophone(){return {status:'denied'};},async openMap(){return {status:'ok'};}},App:{addListener(){return Promise.resolve({remove(){}});}}}};
 },{seed:makeSeed(),language});
 await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.MobileChronicle&&window.MobileDiary.getDoc()?.diary&&window.MobileLayoutFit);
 t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.deepEqual(external,[],'No external requests');});return page;
}
const settle=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const box=(page,selector)=>page.locator(selector).first().evaluate(node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height,width:r.width};});
const noOverflow=page=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
// 说明：浏览器量出的高度偶尔是 39.99999 这样的浮点值，所以“不低于 40px”一类的下限都留半像素容差。

test('顶栏压到一行 46px 左右；日历页的月份切换并进顶栏，放不下时退回上下两行',async t=>{
 const page=await fixture(t);await page.locator('[data-pane=calendar]').click();await settle(page);
 const bar=await box(page,'.app-bar'),title=await box(page,'#monthTitle'),brand=await box(page,'.app-brand'),settings=await box(page,'#settingsBtn');
 assert.ok(bar.height<=50,'顶栏高度 '+bar.height);
 assert.equal(await page.evaluate(()=>document.body.classList.contains('bar-stacked')),false);
 assert.ok(title.top>=bar.top&&title.bottom<=bar.bottom&&title.left>brand.right-2&&title.right<settings.left,'月份在品牌和设置之间的同一行');
 assert.equal(await page.locator('#monthTitle').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,'月份文字没有被截断');
 for(const id of ['prevMonthBtn','nextMonthBtn','settingsBtn'])assert.ok((await box(page,'#'+id)).height>=39.5,id+' 点按高度');
 assert.ok(await noOverflow(page));
 // 窗口很窄：月份放不下，退回两行；再变宽又并回一行。
 await page.setViewportSize({width:300,height:900});await settle(page);
 assert.equal(await page.evaluate(()=>document.body.classList.contains('bar-stacked')),true,'300px 宽时两行');
 const stacked=await box(page,'.app-bar'),stackedTitle=await box(page,'#monthTitle'),stackedBrand=await box(page,'.app-brand');
 assert.ok(stacked.height>70&&stackedTitle.top>=stackedBrand.bottom-2,'月份在品牌下面一行');assert.ok(await noOverflow(page));
 await page.setViewportSize({width:390,height:900});await settle(page);
 assert.equal(await page.evaluate(()=>document.body.classList.contains('bar-stacked')),false,'变宽后并回一行');
 // 其他页面只有品牌、同步状态和设置，一行。
 await page.locator('[data-pane=diary]').click();await settle(page);assert.ok((await box(page,'.app-bar')).height<=50);
});

test('英文界面月份较长：日历页顶栏自动用两行，不溢出',async t=>{
 const page=await fixture(t,{width:390,height:900},'en');await page.locator('[data-pane=calendar]').click();await settle(page);
 assert.match(await page.locator('#monthTitle').textContent(),/October 2026/);
 assert.equal(await page.evaluate(()=>document.body.classList.contains('bar-stacked')),true);
 assert.equal(await page.locator('#monthTitle').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);assert.ok(await noOverflow(page));
});

test('月历格子按高度显示完整的若干行，省略号落在最后一行，不露出半行；格子里有待办时先给待办留位置',async t=>{
 const page=await fixture(t);await page.locator('[data-pane=calendar]').click();await settle(page);
 const measure=key=>page.locator(`#daysGrid .day:has(.day-num:text-is("${key}")) .day-text`).evaluate(text=>{
  const cell=text.parentElement,style=getComputedStyle(cell),range=document.createRange();range.selectNodeContents(text);
  const tops=[...new Set([...range.getClientRects()].filter(r=>r.height).map(r=>Math.round(r.top)))];
  // 被省略掉的行在排版里仍然存在，所以“看得见几行”按文字块的高度除以行距算。
  const pitch=tops.length>1?tops[1]-tops[0]:0;
  return {clamp:text.style.webkitLineClamp,lines:pitch?Math.round(text.getBoundingClientRect().height/pitch):1,bottom:text.getBoundingClientRect().bottom,inner:cell.getBoundingClientRect().bottom-parseFloat(style.paddingBottom),clipped:text.scrollHeight>text.clientHeight+1,pitch,height:text.getBoundingClientRect().height};});
 const long=await measure(6);
 assert.ok(Number(long.clamp)>=5,'长文字能显示 5 行以上：'+JSON.stringify(long));
 assert.equal(long.lines,Number(long.clamp),'显示的行数就是算出的行数');assert.equal(long.clipped,true,'后面还有字时省略');
 assert.ok(long.bottom<=long.inner+1,'最后一行完整地在格子里：'+JSON.stringify(long));
 assert.ok(long.inner-long.bottom<long.pitch,'再多一行就放不下：'+JSON.stringify(long));
 const short=await measure(7);assert.equal(short.clamp,'','一行的短文字不用省略');
 const mixed=await measure(8),todo=await page.locator('#daysGrid .day:has(.day-num:text-is("8")) .cell-todo').evaluate(node=>node.getBoundingClientRect().toJSON());
 assert.ok(Number(mixed.clamp)>=1&&Number(mixed.clamp)<Number(long.clamp)&&mixed.lines===Number(mixed.clamp),'有待办时正文少显示几行：'+JSON.stringify(mixed));
 assert.ok(todo.top>=mixed.bottom-1&&todo.bottom<=mixed.inner+1,'待办完整地排在正文下面：'+JSON.stringify(todo));
 // 窗口变矮后重新算：行数变少，仍然是整行。
 await page.setViewportSize({width:390,height:640});await settle(page);await settle(page);
 const shorter=await measure(6);assert.ok(Number(shorter.clamp)<Number(long.clamp)&&Number(shorter.clamp)>=1,JSON.stringify(shorter));assert.ok(shorter.bottom<=shorter.inner+1);
});

test('日记页：工具行 40px，“按日期浏览”和“那年今日”并排一行，第一张卡片在 150px 上下，一屏至少四张半',async t=>{
 const page=await fixture(t);await page.locator('[data-pane=diary]').click();await settle(page);
 for(const selector of ['#diarySearch','#diaryNewBtn','#diaryFilterSummary'])assert.ok(Math.abs((await box(page,selector)).height-40)<=1,selector+' 高 40px');
 const nav=await box(page,'#diaryDateNavigation'),memory=await box(page,'#diaryOnThisDay');
 assert.ok(Math.abs((nav.top+nav.height/2)-(memory.top+memory.height/2))<=4&&memory.left>=nav.right,'两者在同一行');assert.ok(memory.height<=44,'横幅高度 '+memory.height);
 for(const selector of ['#diaryDateNavigation summary','#diaryOnThisDay .diary-memory-toggle','#diaryOnThisDay .diary-memory-close']){const height=(await box(page,selector)).height;assert.ok(height>=39.5,selector+' 点按高度不低于 40px，实际 '+height);}
 const cards=await page.locator('#diaryList .diary-card').evaluateAll(nodes=>nodes.slice(0,8).map(node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom};}));
 const navTop=(await box(page,'#bottomNav')).top;
 assert.ok(cards[0].top<=160,'第一张卡片顶部（改前约 226px） '+cards[0].top);
 assert.ok(Math.abs(cards[1].top-cards[0].bottom-8)<=1,'卡片间距 8px');
 assert.ok(cards.filter(card=>card.bottom<=navTop).length+((cards.find(card=>card.bottom>navTop&&card.top<navTop)&&1)||0)*.5>=4.5,'一屏卡片数 '+JSON.stringify(cards));
 // 标签跟在日期那一行右侧，不再单独占一行。
 const tagged=page.locator('#diaryList .diary-card:has(.diary-card-tags)').first(),head=await tagged.locator('.diary-card-head').evaluate(node=>node.getBoundingClientRect().toJSON()),tags=await tagged.locator('.diary-card-tags').evaluate(node=>node.getBoundingClientRect().toJSON());
 assert.ok(tags.left>=head.right-1&&tags.top<head.bottom&&tags.bottom>head.top,'标签与日期同一行');
 // 展开“那年今日”或小日历时各占整行。
 await page.locator('#diaryOnThisDay .diary-memory-toggle').click();await settle(page);
 assert.ok((await box(page,'#diaryOnThisDay')).top>=(await box(page,'#diaryDateNavigation')).bottom-1,'展开后的回忆在日期一行下面');
 await page.locator('#diaryOnThisDay .diary-memory-toggle').click();await page.locator('#diaryDateNavigation summary').click();await settle(page);
 assert.ok((await box(page,'#diaryDateNavigation')).width>300,'小日历展开时占整行');assert.ok((await box(page,'#diaryOnThisDay')).top>=(await box(page,'#diaryDateNavigation')).bottom-1);
 assert.ok(await noOverflow(page));
});

test('待办页：三行工具各 40px 左右；没标记的待办一行（约 46px），已标记的“紧急 / 重要”是标题后面的小胶囊；长按标记、点胶囊取消',async t=>{
 const page=await fixture(t);await page.locator('[data-pane=todo]').click();await settle(page);
 for(const selector of ['#todoTableFilter','#todoSearch','#todoAddBtn','#todoFilterSummary'])assert.ok(Math.abs((await box(page,selector)).height-40)<=1,selector);
 assert.ok((await box(page,'#todoInput')).height<=46);
 const rows=()=>page.locator('#todoList .todo-item').evaluateAll(nodes=>nodes.slice(0,12).map(node=>{const r=node.getBoundingClientRect(),text=node.querySelector('.todo-text').getBoundingClientRect(),chips=[...node.querySelectorAll('.flag-btn')].filter(chip=>chip.getClientRects().length).map(chip=>({label:chip.textContent,top:chip.getBoundingClientRect().top,left:chip.getBoundingClientRect().left,height:chip.getBoundingClientRect().height}));return {id:node.dataset.todoId,top:r.top,bottom:r.bottom,height:r.height,textTop:text.top,textBottom:text.bottom,textRight:text.right,chips};}));
 let items=await rows();
 // 顶栏 46 + 三行工具（约 41、40、40）和它们之间的间距：第一条在 201px 左右（改版前是 226px 以上）。
 assert.ok(items[0].top<=204,'第一条顶部 '+items[0].top);
 // 合成数据里 todo-1 是紧急、todo-2 是重要，其余没有标记。
 const plain=items.filter(item=>!['todo-1','todo-2'].includes(item.id)),flagged=items.filter(item=>['todo-1','todo-2'].includes(item.id));
 assert.ok(plain.length>=8&&plain.every(item=>item.height<=48&&item.chips.length===0),'没标记的待办一行、没有灰色按钮：'+plain.map(item=>Math.round(item.height)));
 assert.deepEqual(flagged.map(item=>item.chips.map(chip=>chip.label)),[['紧急'],['重要']],'已标记的只显示自己的小胶囊');
 for(const item of flagged){const chip=item.chips[0];assert.ok(item.height<=48&&chip.left>=item.textRight-1&&chip.top<item.textBottom&&chip.top+chip.height>item.textTop,'小胶囊跟在标题后面、同一行');assert.ok(chip.height>=31.5,'小胶囊点按高度 '+chip.height);}
 const navTop=(await box(page,'#bottomNav')).top;assert.ok(items.filter(item=>item.bottom<=navTop).length>=11,'一屏至少 11 条（原来约 8 条）');
 // 标记：长按这一条，在菜单里选。
 const row=id=>page.locator(`#todoList .todo-item[data-todo-id="${id}"]`);
 const press=async locator=>{const b=await locator.boundingBox(),x=b.x+24,y=b.y+Math.min(16,b.height/2);
  await page.evaluate(({x,y})=>{const target=document.elementFromPoint(x,y);window.__press=target;target.dispatchEvent(new PointerEvent('pointerdown',{pointerId:21,pointerType:'touch',isPrimary:true,bubbles:true,cancelable:true,clientX:x,clientY:y,buttons:1}));},{x,y});
  await page.clock.runFor(520);
  await page.evaluate(({x,y})=>{const target=window.__press;target.dispatchEvent(new PointerEvent('pointerup',{pointerId:21,pointerType:'touch',isPrimary:true,bubbles:true,cancelable:true,clientX:x,clientY:y}));target.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:x,clientY:y}));},{x,y});};
 await press(row('todo-5'));
 await page.locator('.chronicle-context-menu.is-sheet').getByRole('menuitem',{name:'标记为重要',exact:true}).click();
 await page.waitForFunction(()=>MobileChronicle.getTables().a.todos.find(item=>item.id==='todo-5').important===true);await settle(page);
 assert.deepEqual(await row('todo-5').locator('.flag-btn.on').allTextContents(),['重要'],'长按菜单标记后出现小胶囊');
 // 取消：点小胶囊。
 await row('todo-5').locator('.flag-btn.important.on').click();
 await page.waitForFunction(()=>!MobileChronicle.getTables().a.todos.find(item=>item.id==='todo-5').important);await settle(page);
 assert.equal(await row('todo-5').locator('.flag-btn').evaluateAll(nodes=>nodes.filter(node=>node.getClientRects().length).length),0);
 // 标题只有文字那么宽了：点这一条里的空白处照样打开编辑。
 const target=await row('todo-6').locator('.todo-main').boundingBox();await page.mouse.click(target.x+target.width-12,target.y+target.height/2);
 await page.waitForFunction(()=>{const title=document.getElementById('taskEditorTitle');return Boolean(title&&title.value==='合成待办 6'&&title.getClientRects().length);});
 assert.ok((await box(page,'#todoList .todo-check')).height>=39.5&&(await box(page,'#todoList .todo-del')).height>=39.5,'勾选和删除的点按范围不低于 40px');assert.ok(await noOverflow(page));
});

test('备忘录页：两行工具各 40px，条数、同步状态和“同步”并在一行；回收站里多出按钮时状态单独一行',async t=>{
 const page=await fixture(t);await page.locator('[data-pane=memos]').click();
 await page.evaluate(async()=>{for(let i=0;i<8;i++)await window.ChronicleMemoAdapter.save({title:'合成备忘 '+i,body:'合成正文第一行\n第二行',category:'合成',tags:[]});await window.MobileMemoWorkspace.refresh();});
 await page.locator('#mobileMemoContent .memo-note-card').first().waitFor();await settle(page);
 for(const selector of ['#mobileMemoContent .memo-search','#mobileMemoContent .memo-list-header .memo-primary','#mobileMemoContent .memo-view-button','#mobileMemoContent .memo-label-button'])assert.ok(Math.abs((await box(page,selector)).height-40)<=1,selector);
 const footer=await box(page,'#mobileMemoContent .memo-list-footer'),status=await box(page,'#mobileMemoContent .memo-sync-status');
 assert.ok(status.top>=footer.top-1&&status.bottom<=footer.bottom+1,'状态和页脚同一行');
 const cards=await page.locator('#mobileMemoContent .memo-note-card').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().toJSON()));
 assert.ok(cards[0].top<=156,'第一条顶部（改前约 184px） '+cards[0].top);assert.ok(cards.filter(card=>card.bottom<=footer.top+1).length>=6,'一屏至少 6 条');
 // 回收站：页脚多出“清空回收站”，状态挪到下面一行，互不遮挡。
 const first=(await page.evaluate(()=>window.ChronicleMemoAdapter.list({})))[0];await page.evaluate(item=>window.ChronicleMemoAdapter.trash({id:item.id,baseRevision:item.revision}),first);
 await page.locator('#mobileMemoContent .memo-view-button').click();await page.locator('.chronicle-context-menu [role=menuitemradio]').nth(3).click();await settle(page);
 assert.equal(await page.locator('#mobileMemoContent .memo-empty-trash').isVisible(),true);
 const trashFooter=await box(page,'#mobileMemoContent .memo-list-footer'),trashStatus=await box(page,'#mobileMemoContent .memo-sync-status');
 assert.ok(trashStatus.top>=trashFooter.bottom-1,'回收站里状态在页脚下面');assert.ok(await noOverflow(page));
});
