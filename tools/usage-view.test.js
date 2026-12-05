'use strict';
// 时间轴页（2.31）：概览、全天时间条、每小时柱状图、应用排行，以及“时间轴 / 明细”两种看法。全部使用合成数据。
// minutes：08:00–12:00 每分钟切换；slots：00:00–12:00 每 5 分钟切换，04:10 空闲 10 分、05:00 锁屏 10 分。
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const view=require('../shared/usage-view');
const {chromium}=require('./playwright-i18n.cjs');
const root=path.resolve(__dirname,'..');
let browser;
before(async()=>{browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});});
after(async()=>{await browser?.close();});
const start=new Date(2026,9,4).getTime();
const ready=p=>p.waitForFunction(()=>!document.querySelector('[aria-busy=true]'));
// viewOptions：传给 ChronicleUsageView.create 的选项；电脑不传。手机实际用的是 PHONE（每小时、应用、全天时间轴默认收起，使用热力图默认展开）；
// 只写 {foldCards:true} 的用例测的是“每小时、应用收起”这一项本身。
const PHONE={foldCards:true,openDots:true,foldDetail:true};
// now：页面里的“现在”，默认 2026-10-04（周日）中午 12 点；要看“周中、后面几天还没到”时传别的时刻。
async function fixture(t,width=1250,options={},dataset='minutes',viewOptions={},now='2026-10-04T04:00:00Z'){
 const context=await browser.newContext({viewport:{width,height:950},timezoneId:'Asia/Shanghai',...options});t.after(()=>context.close());
 const page=await context.newPage();await context.route('**/*',r=>r.abort());
 await page.clock.install({time:new Date(now)});
 await page.route('https://chronicle-test.invalid/usage-fixture',route=>route.fulfill({contentType:'text/html',body:'<body style="margin:0;background:#f3f6f2;padding:24px;font-family:system-ui"><main id="usageWorkspace" style="height:860px"></main></body>'}));
 await page.goto('https://chronicle-test.invalid/usage-fixture');
 await page.addStyleTag({path:path.join(root,'shared/usage-view.css')});
 await page.addScriptTag({path:path.join(root,'shared/usage-buckets.js')});
 await page.addScriptTag({path:path.join(root,'shared/return-jump.js')});
 await page.addScriptTag({path:path.join(root,'shared/usage-view.js')});
 await page.evaluate(({dataset,viewOptions})=>{const begin=new Date(2026,9,4).getTime();window.calls=[];const minutes=()=>Array.from({length:240},(_,i)=>({id:String(i),start:begin+8*3600000+i*60000,end:begin+8*3600000+(i+1)*60000,state:i%9===0?'idle':'active',appName:i%2===0?'浏览器':'代码编辑器',bundleId:i%2===0?'browser':'editor',title:i===1?'<img src=x onerror=alert(1)>':i%2===0?'参考资料':'Chronicle 开发'}));const slots=()=>Array.from({length:144},(_,i)=>{const start=begin+i*300000,end=start+300000;if(i===50||i===51)return {id:String(i),start,end,state:'idle',appName:'浏览器',bundleId:'browser',title:'长文章'};if(i===60||i===61)return {id:String(i),start,end,state:'locked',locked:true};const browser=i%2===0;return {id:String(i),start,end,state:'active',appName:browser?'浏览器':'代码编辑器',bundleId:browser?'browser':'editor',title:i===1?'<img src=x onerror=alert(1)>':browser?'参考资料':'Chronicle 开发'};});window.controller=ChronicleUsageView.create(document.getElementById('usageWorkspace'),{devices:()=>[{id:'mac',name:'MacBook Pro'},{id:'desktop',name:'工作 Mac'}],status:()=>({enabled:true}),query:async args=>{window.calls.push(args);if(args.date!=='2026-10-04')return {segments:[]};return {segments:dataset==='slots'?slots():minutes()};}},viewOptions);window.controller.setVisible(true);},{dataset,viewOptions});
 await ready(page);return page;
}
// 换一份数据重新打开：source 是在页面里生成 adapter 的函数，arg 传给它；viewOptions 和 fixture 的一样（不传就是电脑的默认状态）。
async function replace(p,source,arg,viewOptions={}){await p.evaluate(({source,arg,viewOptions})=>{controller.destroy();document.getElementById('usageWorkspace').replaceChildren();window.controller=ChronicleUsageView.create(document.getElementById('usageWorkspace'),(0,eval)('('+source+')')(arg),viewOptions);controller.setVisible(true);},{source:String(source),arg,viewOptions});await ready(p);}
const mode=(p,name)=>p.locator('.ut-mode-button',{hasText:name}).click();
// 五张卡片（summary 概览、dots 使用热力图、hours 每小时、apps 应用、detail 时段明细）都能收起：需要时点标题展开。
async function openFold(p,name){const toggle=p.locator('.ut-'+name+' .ut-fold-toggle');if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();}
// 各卡片是否展开：按页面里的顺序 [概览, 使用热力图, 每小时, 应用, 时段明细]；只看其中几张时传名字。
const folds=(p,names=['summary','dots','hours','apps','detail'])=>p.evaluate(names=>names.map(name=>document.querySelector('.ut-'+name+' .ut-fold-toggle').getAttribute('aria-expanded')),names);
const noOverflow=p=>p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('#usageWorkspace *')].every(node=>{const r=node.getBoundingClientRect();return !r.width||r.right<=innerWidth+1;}));

test('usage intervals clip day bounds and fill missing time without calling it sleep',()=>{
 const result=view.prepare([{start:start-60000,end:start+60000,state:'active',appName:'编辑器'},{start:start+120000,end:start+180000,state:'locked'}],'2026-10-04',start+240000);
 assert.deepEqual(result.rows.map(r=>[r.start-start,r.end-start,r.state]),[[0,60000,'active'],[60000,120000,'unknown'],[120000,180000,'locked'],[180000,240000,'unknown']]);
 assert.equal(result.byState.sleep,0);assert.equal(result.byState.unknown,120000);assert.equal(result.apps[0].ms,60000);
 assert.equal(view.prepare([],'2026-10-05',start+240000).rows.length,0);
});

test('navigation includes fifth module before review on desktop and mobile',()=>{const desktop=fs.readFileSync(path.join(root,'index.html'),'utf8'),mobile=fs.readFileSync(path.join(root,'mobile/www/index.html'),'utf8');assert.ok(desktop.indexOf('id="workspaceUsageTab"')<desktop.indexOf('id="workspaceReviewTab"'));assert.ok(mobile.indexOf('data-pane="usage"')<mobile.indexOf('data-pane="review"'));assert.match(mobile,/css\/usage-view\.css/);});
test('source timezone preserves another device day, paused state, source metadata and DST boundaries',()=>{
 const zone='America/Los_Angeles',begin=Date.parse('2026-10-03T07:00:00Z'),end=Date.parse('2026-10-04T07:00:00Z');
 const data=view.prepare([{id:'source',start:begin,end:begin+3600000,state:'active',appName:'应用',timeZone:zone,title:'保留标题'},{start:begin+3600000,end:begin+7200000,state:'paused',timeZone:zone}],'2026-10-03',end,zone);
 assert.deepEqual(data.span,{start:begin,end});assert.equal(data.rows[0].title,'保留标题');assert.equal(data.rows[0].id,'source');assert.equal(data.byState.paused,3600000);assert.equal(data.byState.unknown,22*3600000);assert.equal(view.clock(begin,end,zone),'00:00:00');
 for(const [date,hours]of [['2026-03-08',23],['2026-11-01',25]]){const span=view.bounds(date,zone);assert.equal(span.end-span.start,hours*3600000);assert.equal(view.clock(span.start,span.end,zone),'00:00:00');assert.equal(view.clock(span.end,span.end,zone),'24:00:00');}
});

test('Android record settings save partial scopes and only open permission settings on explicit click', async t => {
 const p=await fixture(t,390);
 await p.evaluate(()=>{controller.destroy();document.body.innerHTML='<button id="settingsBtn">菜单</button><div id="settingsMask" class="sheet-mask"><div id="settingsSheet" class="sheet settings-menu-sheet"><header class="settings-menu-header"><h2 class="sheet-title">设置</h2></header><nav id="settingsMenuTabs" class="settings-menu-tabs"><button type="button" data-settings-section="general">通用</button><button type="button" id="settingsTab-record" data-settings-section="record">记录</button></nav><div id="settingsHost" class="settings-menu-content"><section id="settingsPanel-general" data-settings-panel="general"></section><section id="settingsPanel-record" data-settings-panel="record" hidden><div id="settingsRecordHost" class="settings-fields"></div></section></div></div></div><main id="mobileUsageContent"></main>';window.nativeCalls=[];window.nativeState={platform:'android',captureSupported:true,enabled:true,recordApplications:true,recordScreenState:true,syncEnabled:true,permission:'denied'};window.ChronicleUsageMobile={native:true,status:async()=>structuredClone(nativeState),setSettings:async patch=>{nativeCalls.push(['set',patch]);Object.assign(nativeState,patch);return structuredClone(nativeState);},openUsageAccessSettings:async()=>{nativeCalls.push(['permission']);},devices:async()=>[],query:async()=>({segments:[]})};});
 await p.evaluate(()=>{document.getElementById('settingsBtn').onclick=()=>document.getElementById('settingsMask').classList.add('show');});
 await p.addScriptTag({path:path.join(root,'mobile/www/js/settings-menu.js')});
 for(const name of ['mobile.css','refined.css','settings-menu.css']) await p.addStyleTag({path:path.join(root,'mobile/www/css',name)});
 await p.addScriptTag({path:path.join(root,'mobile/www/js/usage-workspace.js')});
 await p.waitForFunction(()=>!document.getElementById('mobileUsage-enabled').disabled);
 assert.equal(await p.locator('#mobileUsageSettings').isVisible(),false);
 await p.getByRole('button',{name:'菜单',exact:true}).click();
 await p.locator('#settingsTab-record').click();
 assert.equal(await p.locator('#mobileUsageSettings').isVisible(),true);
 assert.deepEqual(await p.evaluate(()=>nativeCalls),[],'no implicit permission prompt or write');
 assert.match(await p.locator('#mobileUsageCaptureStatus').textContent(),/尚未授权/);
 await p.locator('#mobileUsagePermission').click();
 assert.deepEqual(await p.evaluate(()=>nativeCalls),[['permission']]);
 await p.locator('#mobileUsage-recordApplications').uncheck();
 await p.waitForFunction(()=>!document.getElementById('mobileUsage-recordApplications').disabled);
 assert.deepEqual(await p.evaluate(()=>nativeCalls.at(-1)),['set',{recordApplications:false}]);
 await p.evaluate(async()=>{nativeState.permission='granted';await MobileUsageWorkspace.refreshSettings();});
 assert.match(await p.locator('#mobileUsageCaptureStatus').textContent(),/记录亮屏、熄屏和锁屏时间/);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.screenshot({path:path.join(root,'.mac-build/android-usage-settings-phone.png'),fullPage:true});
 await p.setViewportSize({width:840,height:950});await p.evaluate(()=>document.body.classList.add('expanded')); 
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.screenshot({path:path.join(root,'.mac-build/android-usage-settings-expanded.png'),fullPage:true});
});

test('Windows recording preferences never request macOS permission and keep optional scopes', async t => {
 const p=await fixture(t,760);
 await p.evaluate(()=>{controller.destroy();document.body.innerHTML='<div id="usageSettingsSlot"></div>';window.windowsSettingsCalls=[];window.windowsConfig={platform:'win32',captureSupported:true,enabled:true,recordApplications:true,recordTitles:true,syncEnabled:true,idleThresholdSeconds:180,titlePermission:'granted'};window.require=name=>{if(name!=='electron')throw Error('No modules');return {ipcRenderer:{on(){},async invoke(channel,args){windowsSettingsCalls.push([channel,args]);if(channel==='usage-set-settings')Object.assign(windowsConfig,args);return structuredClone(windowsConfig);}}};};});
 await p.addScriptTag({path:path.join(root,'scripts/usage-settings.js')});await p.evaluate(()=>ChronicleUsageSettings.mount());
 assert.equal(await p.getByRole('button',{name:'授权读取窗口标题'}).isVisible(),false);
 assert.equal(await p.getByLabel('自动记录本机使用时间').isChecked(),true);
 assert.match(await p.locator('#usageSettingsSlot').textContent(),/记录前台应用和使用状态/);
 assert.doesNotMatch(await p.locator('#usageSettingsSlot').textContent(),/macOS「辅助功能」/);
 assert.match(await p.locator('#usageSettingsSlot').textContent(),/约 5 秒检查/);
 await p.getByLabel('记录前台应用名称',{exact:true}).uncheck();assert.equal(await p.getByLabel('记录窗口标题（文档名、网页标题等）',{exact:true}).isDisabled(),true);
 await p.evaluate(async()=>{const mounted=await ChronicleUsageSettings.mount();await mounted.save();});
 assert.deepEqual(await p.evaluate(()=>windowsSettingsCalls.filter(x=>x[0]==='usage-set-settings')[0][1]),{enabled:true,recordApplications:false,recordTitles:true,syncEnabled:true,idleThresholdSeconds:180});
 assert.equal(await p.evaluate(()=>windowsSettingsCalls.some(x=>x[0]==='usage-request-title-permission')),false);
});

test('overview shows the active total, a Sunday-to-Saturday week strip, 24 hourly columns and ranked apps without overflow',async t=>{
 for(const width of [1250,840,390]){
  const p=await fixture(t,width);
  assert.equal(await p.locator('.ut-hero-label').textContent(),'活跃使用');
  assert.match(await p.locator('.ut-hero-value').textContent(),/^3 小时 \d+ 分$/);
  assert.equal(await p.locator('.ut-hour').count(),24);
  assert.deepEqual(await folds(p),['true','false','true','true','true'],'电脑上只有使用热力图默认收起，其余四张默认展开');
  assert.equal(await p.locator('.ut-hour-chart').isVisible(),true);assert.equal(await p.locator('.ut-app-list').isVisible(),true);
  // 每小时、应用两张卡片的标题旁不再写说明（原来的“最多在几点”“某应用等 N 个应用”都删掉了）。
  for(const card of ['hours','apps']){const note=p.locator('.ut-'+card+' .ut-fold-summary');assert.equal(await note.isVisible(),false,card+'：标题旁不显示说明');assert.equal(await note.textContent(),'',card+'：标题旁不写说明');}
  assert.doesNotMatch(await p.locator('.ut-apps').textContent(),/活跃时长|亮屏前台时长/,'应用卡片不再写时长说明');
  // 大数字下面那一行统计（几点开始 · 最后几点 · 空闲 / 离开 / 睡眠 / 未记录多久）已删掉；只留“本周日均……”那一句。只有今天一天有记录时，日均就是今天。
  assert.equal(await p.locator('.ut-hero-meta').count(),0,'大数字下面不再有那一行统计');
  assert.doesNotMatch(await p.locator('.ut-summary-main').textContent(),/开始|最后|空闲|离开|睡眠|未记录/);
  assert.equal(await p.locator('.ut-hero-delta').textContent(),'本周日均 '+await p.locator('.ut-hero-value').textContent());
  assert.equal(await p.locator('.ut-week-bar').count(),7);assert.equal(await p.locator('.ut-week-step').count(),2,'柱子两端各一个翻周箭头');
  assert.equal(await p.locator('.ut-week-days > .ut-week-average').count(),1,'柱子上有一条日均线');
  assert.deepEqual(await p.locator('.ut-app .ut-app-label').allTextContents(),['代码编辑器','浏览器'],'按活跃时长排序');
  assert.ok(await p.locator('.ut-ribbon-run').count()>0,'概览里有全天时间条');
  assert.equal(await p.locator('.ut-mode-button[data-mode=timeline]').getAttribute('aria-pressed'),'true','默认看时间轴');
  assert.equal(await p.locator('.ut-hour.is-future').count(),11,'12 点之后的小时尚未到来');
  assert.ok(await noOverflow(p),'宽度 '+width+' 不出现横向溢出');
 }
});

test('week strip reads the week before once (for the comparison) and reuses it after a refresh',async t=>{
 const p=await fixture(t);
 // 今天是周日（10 月 4 日）：这一周只有今天到了；另外读前一周的 7 天（9 月 27 日–10 月 3 日），“比上周……”那句要用。
 await p.waitForFunction(()=>new Set(calls.map(c=>c.date)).size===8);
 assert.deepEqual(await p.evaluate(()=>calls.map(c=>c.date)),['2026-10-04','2026-09-27','2026-09-28','2026-09-29','2026-09-30','2026-10-01','2026-10-02','2026-10-03'],'先读选中的那天，再读前一周的 7 天，每天一次');
 const first=await p.evaluate(()=>calls.length);
 await p.evaluate(()=>controller.refresh());await ready(p);
 assert.deepEqual(await p.evaluate(n=>calls.slice(n).map(c=>c.date),first),['2026-10-04'],'刷新只重新读取当天');
});

// ---------- 一周的柱子：按周一页（周日到周六，和月历一样周日开头），两端的小箭头翻周 ----------
const weekState=p=>p.locator('.ut-week-day').evaluateAll(nodes=>nodes.map(node=>({date:node.dataset.date,name:node.querySelector('.ut-week-name').textContent,number:node.querySelector('.ut-week-date').textContent,pressed:node.getAttribute('aria-pressed')==='true',disabled:node.disabled,today:node.classList.contains('is-today'),future:node.classList.contains('is-future'),height:node.querySelector('.ut-week-fill').style.height,label:node.getAttribute('aria-label'),title:node.title})));
const pick=(list,key)=>list.map(item=>item[key]);
// 等过渡（柱高、底色）走完再量样式。
const settled=p=>p.evaluate(()=>Promise.all(document.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
// 合成的一周：今天是 2026-10-07（周三），每天 09:00 起连续使用若干分钟；weekCalls 记下读取过哪些日子。
function weekAdapter(){
 window.weekCalls=[];const minutes={'2026-09-30':120,'2026-10-01':45,'2026-10-05':90,'2026-10-06':30,'2026-10-07':60};
 return {devices:()=>[{id:'mac',name:'Mac',timeZone:'Asia/Shanghai'}],status:()=>({enabled:true}),query:async args=>{weekCalls.push(args.date);const start=new Date(args.date+'T09:00:00+08:00').getTime(),used=minutes[args.date];return {timeZone:'Asia/Shanghai',segments:used?[{start,end:start+used*60000,state:'active',appName:'编辑器',bundleId:'editor'}]:[]};}};
}
const WEDNESDAY='2026-10-07T04:00:00Z';
// 大数字旁那一句固定和前一周比：“本周日均 X · 比上周多 / 少 Y”（看别的周时是“这一周日均 X · 比前一周……”）。
// deltaIs 等到这一句变成给定的文字（前一周的记录要读完才写得出比较）；deltaState 读出文字、是否隐藏、方向（up / down / flat，没有比较时为空）和鼠标停留时的说明。
const deltaIs=(p,text)=>p.waitForFunction(text=>{const node=document.querySelector('.ut-hero-delta');return !node.hidden&&node.textContent===text;},text);
const deltaState=p=>p.locator('.ut-hero-delta').evaluate(node=>({text:node.textContent,hidden:node.hidden,direction:node.dataset.direction||'',title:node.getAttribute('title')||''}));
// weekAdapter 的那一周（今天周三）：这一周有记录的是周一 90 分、周二 30 分、今天 60 分，日均 1 小时；
// 上周同一个星期几有记录的只有周三（120 分，都在中午以前），今天比它少 1 小时。
const WEEK_DELTA='本周日均 1 小时 · 比上周少 1 小时';
// 这一周的 7 格都读完了（没有哪一格还写着“读取中”）。前一周的记录在这之后才读，要等那句比较就用 deltaIs。
const weekLoaded=p=>p.waitForFunction(()=>![...document.querySelectorAll('.ut-week-day')].some(node=>/读取中|Loading/.test(node.getAttribute('aria-label'))));
// 合成的几周，数据由用例给：{日期:[[从几点开始, 用多少分钟], …]}；没写的日子没有记录，应用都是“编辑器”。weekCalls 记下读取过哪些日子。
function usageWeeks(days){
 window.weekCalls=[];
 return {devices:()=>[{id:'mac',name:'Mac',timeZone:'Asia/Shanghai'}],status:()=>({enabled:true}),query:async args=>{weekCalls.push(args.date);const midnight=new Date(args.date+'T00:00:00+08:00').getTime();return {timeZone:'Asia/Shanghai',segments:(days[args.date]||[]).map(([hour,minutes])=>({start:midnight+hour*3600000,end:midnight+(hour*60+minutes)*60000,state:'active',appName:'编辑器',bundleId:'editor'}))};}};
}
// 三周的记录（今天是周三 10 月 7 日中午 12 点）：
//   本周：周日 120 分、周一 90 分、周二 60 分、今天 150 分（09:00–11:30）——4 天，日均 105 分。
//   上周：周日 60 分、周一 60 分、周二没有记录、周三全天 420 分（11:00–13:00 和 15:00–20:00，到中午 12 点为止只有 60 分）、周四 40 分。
//   再前一周：周一 30 分、周三 300 分。
const THREE_WEEKS={'2026-10-04':[[9,120]],'2026-10-05':[[9,90]],'2026-10-06':[[9,60]],'2026-10-07':[[9,150]],
 '2026-09-27':[[9,60]],'2026-09-28':[[9,60]],'2026-09-30':[[11,120],[15,300]],'2026-10-01':[[9,40]],
 '2026-09-21':[[9,30]],'2026-09-23':[[9,300]]};
// 本周和上周能对上的是周日（120 比 60）、周一（90 比 60）和今天（150 比上周三到中午为止的 60）：平均每天多 60 分。
const THREE_WEEKS_DELTA='本周日均 1 小时 45 分 · 比上周多 1 小时';
// 日均线的状态：有几条、是否隐藏、--ut-week-avg（0–1）、量出来的高度（0 在柱槽底、1 在柱槽顶）、线的中心和柱槽上下沿的位置，
// 以及各根柱子的顶端在这条线上面（负数）还是下面（正数）多少像素（没有柱子的那天是 null）。
const averageLine=p=>p.evaluate(()=>{
 const lines=document.querySelectorAll('.ut-week-average'),line=lines[0],days=document.querySelector('.ut-week-days'),frame=days.getBoundingClientRect(),bars=[...document.querySelectorAll('.ut-week-bar')].map(node=>node.getBoundingClientRect()),fills=[...document.querySelectorAll('.ut-week-fill')].map(node=>node.getBoundingClientRect());
 const base={count:lines.length,inDays:line.parentElement===days,ariaHidden:line.getAttribute('aria-hidden'),hidden:line.hidden||!line.getClientRects().length};
 if(base.hidden)return base;
 const rect=line.getBoundingClientRect(),middle=(rect.top+rect.bottom)/2,style=getComputedStyle(line);
 return {...base,value:Number(line.style.getPropertyValue('--ut-week-avg')),level:(bars[0].bottom-middle)/bars[0].height,middle,slot:[bars[0].top,bars[0].bottom],acrossBars:rect.left<=bars[0].left&&rect.right>=bars[6].right,insideDays:rect.left>=frame.left&&rect.right<=frame.right&&rect.top>=frame.top&&rect.bottom<=frame.bottom,dashed:style.borderTopStyle,pointer:style.pointerEvents,tops:fills.map(fill=>fill.height?fill.top-middle:null)};
});

test('一周的柱子按周一页：固定画周日到周六（和月历一样周日开头），点同一周里前面的日子之后还能点回后面的；每格两行标注写法一致，每月 1 号写成“月/日”',async t=>{
 for(const width of [1250,390]){
  const p=await fixture(t,width),days=p.locator('.ut-week-day'),loaded=()=>p.waitForFunction(()=>![...document.querySelectorAll('.ut-week-day')].some(node=>/读取中/.test(node.getAttribute('aria-label'))));
  const only=index=>Array.from({length:7},(_,i)=>i===index);
  // 今天（10 月 4 日）加上前一周的 7 天，一共读 8 天。
  await p.waitForFunction(()=>new Set(calls.map(c=>c.date)).size===8);await ready(p);
  // 今天是周日（10 月 4 日）：这一周从今天排起，后面六天还没到。
  let state=await weekState(p);
  assert.deepEqual(pick(state,'date'),['2026-10-04','2026-10-05','2026-10-06','2026-10-07','2026-10-08','2026-10-09','2026-10-10'],'今天是周日：这一周从今天排到周六');
  assert.deepEqual(pick(state,'name'),['今天','周一','周二','周三','周四','周五','周六']);assert.deepEqual(pick(state,'number'),['4','5','6','7','8','9','10']);
  assert.deepEqual(pick(state,'pressed'),only(0));assert.deepEqual(pick(state,'today'),only(0));assert.deepEqual(pick(state,'future'),only(0).map(value=>!value),'今天之后的六天还没到');
  assert.equal(await p.locator('.ut-week').getAttribute('aria-label'),'本周');
  assert.match(state[0].label,/^3 小时 \d+ 分，10月4日 周日$/);assert.ok(state.every(day=>day.title===day.label));
  assert.equal(state[0].height,'100%','柱高按这一周里最多的那天为满');
  // 上一周（9 月 27 日–10 月 3 日）整周都过完了：周日排在最前面，周六在最后；不是本周时没有“今天”。
  const week=['2026-09-27','2026-09-28','2026-09-29','2026-09-30','2026-10-01','2026-10-02','2026-10-03'],names=['周日','周一','周二','周三','周四','周五','周六'];
  await p.getByRole('button',{name:'上一周',exact:true}).click();await ready(p);await loaded();state=await weekState(p);
  assert.equal(await p.locator('.ut-date-main').textContent(),'9月27日 周日','上一周的同一个星期几');
  assert.deepEqual(pick(state,'date'),week,'一周从周日排到周六');assert.deepEqual(pick(state,'name'),names);
  assert.deepEqual(pick(state,'number'),['27','28','29','30','10/1','2','3'],'下面一行只写几号，1 号写成月/日');
  assert.deepEqual(pick(state,'pressed'),only(0));assert.ok(state.every(day=>!day.disabled&&!day.future&&!day.today));
  assert.equal(state[1].label,'0 分，9月28日 周一','读屏文字是完整的日期');assert.ok(state.every(day=>day.title===day.label));
  // 点周三：只换选中，窗口不动，标注写法不变；再点周五（后面的日子）照样点得到。
  await days.nth(3).click();await ready(p);state=await weekState(p);
  assert.equal(await p.locator('.ut-date-main').textContent(),'9月30日 周三');
  assert.deepEqual(pick(state,'date'),week,'点前面的日子，窗口不动');assert.deepEqual(pick(state,'name'),names,'选中的那天和其余几天写法一样');
  assert.deepEqual(pick(state,'pressed'),only(3));
  assert.equal(await p.evaluate(()=>document.activeElement?.dataset.date),'2026-09-30','点过的那一格还在原处，焦点没有丢');
  await days.nth(5).click();await ready(p);state=await weekState(p);
  assert.equal(await p.locator('.ut-date-main').textContent(),'10月2日 周五','点得回后面的日子');
  assert.deepEqual(pick(state,'date'),week);assert.deepEqual(pick(state,'pressed'),only(5));
  await days.nth(0).click();await ready(p);assert.equal(await p.locator('.ut-date-main').textContent(),'9月27日 周日','最前面的周日也点得到');
  await days.nth(6).click();await ready(p);assert.equal(await p.locator('.ut-date-main').textContent(),'10月3日 周六');assert.deepEqual(pick(await weekState(p),'date'),week);
  // 外观：两行标注上下排开、不换行不截断；选中的那格有浅底、柱子用强调色、标注加粗；今天那格上面一行用强调色。
  const appearance=()=>p.evaluate(()=>{
   const rgb=value=>value.replace(/\s/g,''),probe=document.createElement('span');probe.style.color='var(--ut-accent)';document.querySelector('.chronicle-usage').append(probe);const accent=rgb(getComputedStyle(probe).color);probe.remove();
   return {accent,cells:[...document.querySelectorAll('.ut-week-day')].map(cell=>{const name=cell.querySelector('.ut-week-name'),number=cell.querySelector('.ut-week-date'),a=name.getBoundingClientRect(),b=number.getBoundingClientRect(),box=cell.getBoundingClientRect(),size=parseFloat(getComputedStyle(name).fontSize);
    return {stacked:a.bottom<=b.top+1,oneLine:a.height<size*2&&b.height<size*2,inside:a.left>=box.left-.5&&a.right<=box.right+.5&&b.left>=box.left-.5&&b.right<=box.right+.5,background:rgb(getComputedStyle(cell).backgroundColor),fill:rgb(getComputedStyle(cell.querySelector('.ut-week-fill')).backgroundColor),nameColor:rgb(getComputedStyle(name).color),weight:Number(getComputedStyle(number).fontWeight)};})};
  });
  await settled(p);let look=await appearance();
  assert.ok(look.cells.every(cell=>cell.stacked&&cell.oneLine&&cell.inside),'两行标注排得下（宽度 '+width+'）：'+JSON.stringify(look.cells));
  assert.notEqual(look.cells[6].background,'rgba(0,0,0,0)','选中的那格有浅底');assert.equal(look.cells[0].background,'rgba(0,0,0,0)');
  assert.equal(look.cells[6].fill,look.accent,'选中的柱子用强调色');assert.notEqual(look.cells[4].fill,look.accent);
  assert.ok(look.cells[6].weight>look.cells[0].weight,'选中的标注加粗');assert.notEqual(look.cells[0].nameColor,look.accent,'不是今天的格子不用强调色');
  // 下一周：周六的下一周（10 月 10 日）还没到，选今天；今天那格（最前面的周日）上面一行用强调色。
  await p.getByRole('button',{name:'下一周',exact:true}).click();await ready(p);await settled(p);state=await weekState(p);look=await appearance();
  assert.equal(await p.locator('.ut-date-main').textContent(),'10月4日 周日');assert.deepEqual(pick(state,'pressed'),only(0));assert.equal(state[0].name,'今天');
  assert.equal(look.cells[0].nameColor,look.accent,'“今天”用强调色');assert.notEqual(look.cells[0].background,'rgba(0,0,0,0)');
  assert.ok(look.cells.every(cell=>cell.stacked&&cell.oneLine&&cell.inside),'本周的两行标注同样排得下（宽度 '+width+'）');
  assert.ok(await noOverflow(p),'宽度 '+width+' 不出现横向溢出');
 }
});

test('一周的柱子：还没到的日子只留空柱槽、不能点，也不去读取；柱高按这一周里最多的那天为满',async t=>{
 const p=await fixture(t,1250,{},'minutes',{},WEDNESDAY);await replace(p,weekAdapter);
 await deltaIs(p,WEEK_DELTA);
 const state=await weekState(p),days=p.locator('.ut-week-day');
 assert.deepEqual(pick(state,'date'),['2026-10-04','2026-10-05','2026-10-06','2026-10-07','2026-10-08','2026-10-09','2026-10-10'],'今天是周三：这一周从上个周日排到这个周六');
 assert.deepEqual(pick(state,'name'),['周日','周一','周二','今天','周四','周五','周六']);assert.deepEqual(pick(state,'number'),['4','5','6','7','8','9','10']);
 assert.deepEqual(pick(state,'disabled'),[false,false,false,false,true,true,true],'今天之后的日子不能选');assert.deepEqual(pick(state,'future'),[false,false,false,false,true,true,true]);
 assert.deepEqual(pick(state,'height').map(value=>Math.round(parseFloat(value))),[0,100,33,67,0,0,0],'90 分最多，为满；30 分、60 分按比例；周日没有记录');
 assert.equal(state[4].label,'尚未到来，10月8日 周四');assert.equal(state[1].label,'1 小时 30 分，10月5日 周一');assert.equal(state[0].label,'0 分，10月4日 周日');
 assert.deepEqual(await p.evaluate(()=>weekCalls.filter(date=>date>'2026-10-07')),[],'还没到的日子不读取');
 // 点还没到的那一格：什么都不发生。
 await days.nth(4).evaluate(node=>node.click());await days.nth(4).dispatchEvent('click');await ready(p);
 assert.equal(await p.locator('.ut-date-main').textContent(),'10月7日 周三');assert.equal((await weekState(p))[3].pressed,true);
 await settled(p);
 const look=await p.evaluate(()=>[...document.querySelectorAll('.ut-week-day')].map(cell=>({track:getComputedStyle(cell.querySelector('.ut-week-bar')).backgroundColor.replace(/\s/g,''),label:Number(getComputedStyle(cell.querySelector('.ut-week-label')).opacity),cursor:getComputedStyle(cell).cursor,opacity:Number(getComputedStyle(cell).opacity)})));
 assert.equal(look[4].track,'rgba(0,0,0,0)','还没到的日子是空心的柱槽');assert.notEqual(look[1].track,'rgba(0,0,0,0)');
 assert.ok(look[4].label<.7&&look[1].label===1,'标注变淡');assert.equal(look[4].cursor,'default');assert.equal(look[4].opacity,1);
});

test('翻周箭头：到上一周 / 下一周时选中同一个星期几，下一周的那天还没到就选今天；已经是本周时“下一周”禁用；日期栏翻到别的周，柱子跟着换',async t=>{
 const p=await fixture(t,1250,{},'minutes',{},WEDNESDAY);await replace(p,weekAdapter);
 const prev=p.getByRole('button',{name:'上一周',exact:true}),next=p.getByRole('button',{name:'下一周',exact:true}),date=()=>p.locator('.ut-date-main').textContent(),label=()=>p.locator('.ut-week').getAttribute('aria-label');
 assert.equal(await label(),'本周');assert.equal(await next.isDisabled(),true,'已经是本周');assert.equal(await prev.isDisabled(),false);
 assert.deepEqual([await prev.getAttribute('title'),await next.getAttribute('title')],['上一周','下一周']);
 await prev.click();await ready(p);
 assert.equal(await date(),'9月30日 周三','上一周的同一个星期几');assert.equal(await label(),'上周');assert.equal(await next.isDisabled(),false);
 let state=await weekState(p);
 assert.deepEqual(pick(state,'date'),['2026-09-27','2026-09-28','2026-09-29','2026-09-30','2026-10-01','2026-10-02','2026-10-03']);
 assert.deepEqual(pick(state,'name'),['周日','周一','周二','周三','周四','周五','周六'],'不是本周时没有“今天”');
 assert.deepEqual(pick(state,'number'),['27','28','29','30','10/1','2','3']);assert.ok(state.every(day=>!day.disabled&&!day.future));assert.equal(state[3].pressed,true);
 await prev.click();await ready(p);assert.equal(await date(),'9月23日 周三');assert.equal(await label(),'9月20日–26日这一周');
 await next.click();await ready(p);assert.equal(await date(),'9月30日 周三');
 // 上周五 → 下一周：本周五还没到，选今天；“下一周”随即禁用，焦点落到选中的那一天。
 await p.locator('.ut-week-day').nth(5).click();await ready(p);assert.equal(await date(),'10月2日 周五');
 await next.click();await ready(p);
 assert.equal(await date(),'10月7日 周三','那天还没到就选今天');assert.equal(await label(),'本周');assert.equal(await next.isDisabled(),true);
 assert.equal(await p.evaluate(()=>document.activeElement?.dataset.date),'2026-10-07','“下一周”禁用后焦点落在选中的那一天');
 // 日期栏的“前一天”从周日翻到上周六：柱子换到上一周（一周在周六和周日之间分界）。
 await p.locator('.ut-week-day').nth(0).click();await ready(p);assert.equal(await date(),'10月4日 周日');assert.equal(await label(),'本周');
 await p.getByRole('button',{name:'前一天'}).click();await ready(p);assert.equal(await date(),'10月3日 周六');
 state=await weekState(p);assert.equal(state[6].date,'2026-10-03');assert.equal(state[6].pressed,true);assert.equal(state[0].date,'2026-09-27');assert.equal(await label(),'上周');
 // 选日期跳到很早的一周：跨月时读屏文字写出起止日期；“回到今天”回到本周。
 await p.evaluate(()=>{const input=document.querySelector('.ut-date-input');input.value='2026-09-02';input.dispatchEvent(new Event('change'));});await ready(p);
 assert.equal(await label(),'8月30日–9月5日这一周');state=await weekState(p);assert.deepEqual(pick(state,'number'),['30','31','9/1','2','3','4','5']);assert.equal(state[3].pressed,true);
 await p.locator('.ut-today:not(.ut-return)').click();await ready(p);assert.equal(await label(),'本周');assert.equal(await date(),'10月7日 周三');
});

test('读取范围：这一周已经到了的日子，加上前一周的整 7 天（“比上周……”那句要用，不再只读选中日之前的 6 天）；过完的日子只读一次，今天不是选中的那天时重新读取',async t=>{
 const p=await fixture(t,1250,{},'minutes',{},WEDNESDAY);await replace(p,weekAdapter);
 await deltaIs(p,WEEK_DELTA);
 const count=date=>p.evaluate(date=>weekCalls.filter(item=>item===date).length,date),read=()=>p.evaluate(()=>[...new Set(weekCalls)].sort()),reads=n=>p.waitForFunction(n=>weekCalls.length===n,n);
 const lastWeek=['2026-09-27','2026-09-28','2026-09-29','2026-09-30','2026-10-01','2026-10-02','2026-10-03'],thisWeek=['2026-10-04','2026-10-05','2026-10-06','2026-10-07'];
 // 今天是周三：这一周读到今天为止的 4 天（周四到周六还没到，不读），前一周 7 天全读（原来只读选中日之前的 6 天，上周日到上周三读不到）；先读选中的那天，再读这一周的，最后是前一周。
 assert.deepEqual(await p.evaluate(()=>weekCalls),['2026-10-07','2026-10-04','2026-10-05','2026-10-06',...lastWeek],'每天只读一次，顺序是选中的那天、这一周、前一周');
 assert.deepEqual(await read(),[...lastWeek,...thisWeek]);
 // 选周一（第二格）：还是这一周，读取范围不变。过完的日子用上次读到的；只重新读选中的那天，和今天（今天不是选中的那天，还没过完）。那句对比按周算，不跟着选中的日子变。
 await p.locator('.ut-week-day').nth(1).click();await ready(p);assert.equal(await p.locator('.ut-date-main').textContent(),'10月5日 周一');
 await reads(13);
 assert.deepEqual(await p.evaluate(()=>weekCalls.slice(11)),['2026-10-05','2026-10-07'],'只重新读选中的那天和今天');
 assert.deepEqual(await read(),[...lastWeek,...thisWeek],'读过的还是这 11 天');
 assert.equal(await count('2026-10-06'),1,'过完的日子只读一次');assert.equal(await count('2026-10-04'),1);assert.equal(await count('2026-10-01'),1);assert.equal(await count('2026-09-30'),1);
 assert.equal(await count('2026-10-07'),2,'今天不是选中的那天时重新读取，柱子不停在旧数上');
 assert.equal((await weekState(p))[3].label,'1 小时，10月7日 周三');
 assert.equal((await deltaState(p)).text,WEEK_DELTA,'同一周里换一天，这一句不变');
 // 再点回今天：今天是选中的那天，只读它一次（不会再另读一遍）。
 await p.locator('.ut-week-day').nth(3).click();await ready(p);await reads(14);
 assert.deepEqual(await p.evaluate(()=>weekCalls.slice(13)),['2026-10-07']);
 // 翻到上一周（选中上周三 9 月 30 日）：那一周的 7 天上次都读过了，只读选中的那天；再往前一周的 7 天是新读的。本周的日子（包括今天）这时用不着，不读。
 await p.getByRole('button',{name:'上一周',exact:true}).click();await ready(p);assert.equal(await p.locator('.ut-date-main').textContent(),'9月30日 周三');
 await reads(22);
 const before=['2026-09-20','2026-09-21','2026-09-22','2026-09-23','2026-09-24','2026-09-25','2026-09-26'];
 assert.deepEqual(await p.evaluate(()=>weekCalls.slice(14)),['2026-09-30',...before],'选中的那天，加上再前一周的 7 天');
 assert.equal(await count('2026-10-01'),1,'上一周的其余几天不重读');assert.equal(await count('2026-10-07'),3,'看别的周时不读今天');
 // 那一周有记录的是周三 120 分、周四 45 分，日均 82.5 分；再前一周没有记录，不写比较。
 await deltaIs(p,'这一周日均 1 小时 23 分');
 // 30 秒自动刷新：都是过完的日子，只重新读选中的那天。
 await p.clock.runFor(31000);await ready(p);await reads(23);
 assert.deepEqual(await p.evaluate(()=>weekCalls.slice(22)),['2026-09-30']);
});

test('日均线：横穿七根柱子的一条虚线，高度是“日均 ÷ 柱子的满刻度”；高出日均的柱子穿过它，不够的够不着；这一周没有记录时隐藏，翻周跟着换；读屏忽略它，也不挡点柱子',async t=>{
 for(const width of [1250,390]){
  const p=await fixture(t,width,{},'minutes',{},WEDNESDAY),where='（宽度 '+width+'）',date=()=>p.locator('.ut-date-main').textContent();
  const shown=async(expected,text)=>{
   await settled(p);const line=await averageLine(p);
   assert.deepEqual([line.count,line.inDays,line.ariaHidden,line.hidden],[1,true,'true',false],text+where+'：只有一条，在 7 格的容器里，读屏忽略，显示着');
   assert.ok(Math.abs(line.value-expected)<1e-9,text+where+'：--ut-week-avg 是 '+line.value+'，应为 '+expected);
   assert.ok(Math.abs(line.level-expected)<.02,text+where+'：量出来的高度 '+line.level+' 和数值 '+expected+' 相符');
   assert.ok(line.middle>=line.slot[0]-1&&line.middle<=line.slot[1]+1,text+where+'：线落在柱槽的上下沿之间');
   assert.equal(line.acrossBars,true,text+where+'：从第一根柱子横到最后一根');assert.equal(line.insideDays,true,text+where+'：不伸出 7 格的范围');
   assert.equal(line.dashed,'dashed');assert.equal(line.pointer,'none');
   return line;
  };
  const gone=async text=>{const line=await averageLine(p);assert.deepEqual(line,{count:1,inDays:true,ariaHidden:'true',hidden:true},text+where+'：没有日均线');assert.equal(await p.locator('.ut-week-average').isVisible(),false);};
  // 本周：周一 90 分、周二 30 分、今天 60 分，日均 60 分；最高的 90 分为满，线在 60 ÷ 90 = 2/3 处。
  await replace(p,weekAdapter);await deltaIs(p,WEEK_DELTA);
  let line=await shown(2/3,'本周');
  assert.equal(line.tops[0],null,'周日没有记录，没有柱子');assert.deepEqual(line.tops.slice(4),[null,null,null],'还没到的三天没有柱子');
  assert.ok(line.tops[1]<-10,'周一（90 分）高出日均线：'+line.tops[1]);assert.ok(line.tops[2]>10,'周二（30 分）够不着日均线：'+line.tops[2]);assert.ok(Math.abs(line.tops[3])<1.5,'今天（60 分）正好和日均线齐平：'+line.tops[3]);
  // 线不挡点击：正对着线点周一那根柱子，照样选中周一；同一周里换一天，线不动。
  const monday=await p.locator('.ut-week-bar').nth(1).boundingBox();await p.mouse.click(monday.x+monday.width/2,line.middle);await ready(p);
  assert.equal(await date(),'10月5日 周一','点在线上也选得中那一天'+where);await weekLoaded(p);
  const moved=await shown(2/3,'同一周换一天');assert.ok(Math.abs((moved.middle-moved.slot[0])-(line.middle-line.slot[0]))<.5,'同一周里换一天，线在柱槽里的位置不变'+where);
  // 上一周：周三 120 分、周四 45 分，日均 82.5 分；120 分为满，线在 82.5 ÷ 120 处。
  await p.getByRole('button',{name:'上一周',exact:true}).click();await ready(p);await deltaIs(p,'这一周日均 1 小时 23 分');
  line=await shown(82.5/120,'上一周');assert.ok(line.tops[3]<-10&&line.tops[4]>10,'周三高出、周四够不着：'+line.tops);
  // 再上一周：一天记录都没有，线和那一句都不显示。
  await p.getByRole('button',{name:'上一周',exact:true}).click();await ready(p);await weekLoaded(p);assert.equal(await date(),'9月21日 周一');
  await gone('没有记录的一周');assert.equal((await deltaState(p)).hidden,true);
  // 翻回本周：线回到原处。
  await p.getByRole('button',{name:'下一周',exact:true}).click();await ready(p);await p.getByRole('button',{name:'下一周',exact:true}).click();await ready(p);
  assert.equal(await date(),'10月5日 周一');await deltaIs(p,WEEK_DELTA);await shown(2/3,'翻回本周');
  // 每天都不到 1 小时：柱子按 1 小时为满，线也按 1 小时算（周一 30 分、今天 15 分，日均 22.5 分，线在 0.375 处，夹在两根柱子的顶端之间）。
  await replace(p,usageWeeks,{'2026-10-05':[[9,30]],'2026-10-07':[[9,15]]});await deltaIs(p,'本周日均 23 分');
  line=await shown(22.5/60,'都不到 1 小时');assert.ok(line.tops[1]<-4&&line.tops[3]>4,'周一高出、今天够不着：'+line.tops);
  assert.deepEqual(pick(await weekState(p),'height').map(value=>Math.round(parseFloat(value))),[0,50,0,25,0,0,0]);
  // 这一周只有今天有记录（150 分）：日均就是今天，和最高的柱子一样高——线在柱槽顶上（数值是 1，不会更高），和今天那根柱子的顶端齐平。
  await replace(p,usageWeeks,{'2026-10-07':[[9,150]]});await deltaIs(p,'本周日均 2 小时 30 分');
  line=await shown(1,'只有今天');assert.ok(Math.abs(line.tops[3])<1.5,'和今天的柱子齐平：'+line.tops[3]);
  // 只有上周有记录、这一周没有：不画线，也不写那一句；翻到上周就有了。
  await replace(p,usageWeeks,{'2026-09-30':[[9,60]]});await weekLoaded(p);await p.waitForFunction(()=>weekCalls.length===11);
  await gone('这一周没有记录');assert.equal((await deltaState(p)).hidden,true);
  await p.getByRole('button',{name:'上一周',exact:true}).click();await ready(p);await deltaIs(p,'这一周日均 1 小时');await shown(1,'翻到有记录的上周');
  assert.ok(await noOverflow(p),'不出现横向溢出'+where);
 }
});

test('和前一周比较：“本周日均 X · 比上周多 / 少 Y”，逐天和上周同一个星期几比；今天只算到现在这个时刻，上周那天也只算到同一时刻；差不到 5 分钟写“差不多”；上周对不上就只写日均；看别的周写“这一周日均 / 比前一周”；按应用筛选时隐藏',async t=>{
 const p=await fixture(t,1250,{},'minutes',{},WEDNESDAY),prevWeek=p.getByRole('button',{name:'上一周',exact:true});
 // 把“现在”定在周三中午 12:00 整，下面“到现在为止”的数字才是整数。
 await p.clock.setFixedTime(new Date(WEDNESDAY));
 // 提示文字：比较里有“今天”这一天时（它只算到现在）多说一句；看过去的周、或今天没参加比较时不说。
 const whole=(n,m)=>'这一周有记录的 '+n+' 天的平均；和前一周相同的 '+m+' 天相比',both=(n,m)=>whole(n,m)+'，今天只算到现在这个时刻',alone=n=>'这一周有记录的 '+n+' 天的平均';
 const is=async(text,direction,title,message)=>{await deltaIs(p,text);assert.deepEqual(await deltaState(p),{text,hidden:false,direction,title},message);};
 // 日均：本周有记录的 4 天（120 + 90 + 60 + 150）÷ 4 = 105 分，周二上周没有记录也算在日均里。
 // 比较：能对上的 3 天——周日 +60、周一 +30、今天 150 分比上周三“到中午 12 点为止”的 60 分 +90，平均每天多 60 分。
 //   上周三全天其实用了 420 分：整天比的话是“少 1 小时”；11:00–13:00 那一段只算 12 点以前的一半（整段都算是“多 40 分”，整段不算是“多 1 小时 20 分”）。
 await replace(p,usageWeeks,THREE_WEEKS);
 await is(THREE_WEEKS_DELTA,'up',both(4,3),'今天只和上周三到同一时刻为止的时长比');
 assert.equal(await p.locator('.ut-hero-value').textContent(),'2 小时 30 分');
 assert.equal((await weekState(p))[3].label,'2 小时 30 分，10月7日 周三');
 // 同一周里换一天（点周日）：这一句按周算，不变。
 await p.locator('.ut-week-day').nth(0).click();await ready(p);assert.equal(await p.locator('.ut-date-main').textContent(),'10月4日 周日');
 await p.waitForFunction(()=>weekCalls.filter(date=>date==='2026-10-07').length===2);
 assert.deepEqual(await deltaState(p),{text:THREE_WEEKS_DELTA,hidden:false,direction:'up',title:both(4,3)},'选中的不是今天，今天照样只算到现在');
 // 按应用筛选：这一句隐藏（大数字只算那个应用，和整周的日均不是一回事）；取消筛选后回来。
 await p.locator('.ut-app[data-app-key=editor]').click();
 let state=await deltaState(p);assert.deepEqual([state.hidden,state.text,state.title],[true,'',''],'按应用筛选时隐藏');assert.equal(await p.locator('.ut-hero-delta').isVisible(),false);
 assert.equal(await p.locator('.ut-filter-note').textContent(),'只看 编辑器显示全部');
 await p.getByRole('button',{name:'显示全部',exact:true}).click();
 assert.deepEqual(await deltaState(p),{text:THREE_WEEKS_DELTA,hidden:false,direction:'up',title:both(4,3)});
 // 翻到上一周：说法换成“这一周日均 / 比前一周”。那一周 4 天有记录（60 + 60 + 420 + 40）÷ 4 = 145 分；
 // 和再前一周能对上的是周一（60 比 30）和周三（420 比 300，都过完了，整天比），平均每天多 75 分。
 await prevWeek.click();await ready(p);assert.equal(await p.locator('.ut-date-main').textContent(),'9月27日 周日');
 await is('这一周日均 2 小时 25 分 · 比前一周多 1 小时 15 分','up',whole(4,2),'看上一周：整天比，说法换成“这一周 / 前一周”，提示里不提“今天”');
 assert.equal(await p.locator('.ut-week').getAttribute('aria-label'),'上周');
 // 再往前一周：周一 30 分、周三 300 分，日均 165 分；更早的一周没有记录，只写日均，不写比较，也没有方向。
 await prevWeek.click();await ready(p);
 await is('这一周日均 2 小时 45 分','',alone(2),'前一周没有记录：只写日均');
 // 更早的一周：一天记录都没有，这一句隐藏。
 await prevWeek.click();await ready(p);await weekLoaded(p);assert.equal(await p.locator('.ut-date-main').textContent(),'9月13日 周日');
 state=await deltaState(p);assert.deepEqual([state.hidden,state.text,state.title],[true,'',''],'这一周没有记录时隐藏');
 // “回到今天”：又是本周的说法。
 await p.locator('.ut-today:not(.ut-return)').click();await ready(p);await is(THREE_WEEKS_DELTA,'up',both(4,3));
 // 比上周少：周一 30 比 90、今天 60 比 90（都在中午以前），平均每天少 45 分；日均（30 + 60）÷ 2 = 45 分。
 await replace(p,usageWeeks,{'2026-10-05':[[9,30]],'2026-10-07':[[9,60]],'2026-09-28':[[9,90]],'2026-09-30':[[9,90]]});
 await is('本周日均 45 分 · 比上周少 45 分','down',both(2,2));
 // 上周那天的记录全在“现在”之后（下午）：到现在为止算 0 分，今天的 60 分全算多出来的。
 await replace(p,usageWeeks,{'2026-10-07':[[9,60]],'2026-09-30':[[14,240]]});
 await is('本周日均 1 小时 · 比上周多 1 小时','up',both(1,1),'上周那天下午才用的，不拿来和今天上午比');
 // 差不到 5 分钟（多 4 分、少 4 分）写“和上周差不多”，方向是 flat；正好 5 分钟就照写多少。
 await replace(p,usageWeeks,{'2026-10-05':[[9,64]],'2026-09-28':[[9,60]]});await is('本周日均 1 小时 4 分 · 和上周差不多','flat',whole(1,1));
 await replace(p,usageWeeks,{'2026-10-05':[[9,56]],'2026-09-28':[[9,60]]});await is('本周日均 56 分 · 和上周差不多','flat',whole(1,1));
 await replace(p,usageWeeks,{'2026-10-05':[[9,65]],'2026-09-28':[[9,60]]});await is('本周日均 1 小时 5 分 · 比上周多 5 分','up',whole(1,1));
 await replace(p,usageWeeks,{'2026-10-05':[[9,55]],'2026-09-28':[[9,60]]});await is('本周日均 55 分 · 比上周少 5 分','down',whole(1,1));
 // 看别的周时“差不多”的说法：上周一 60 分比再前一周的周一 58 分。
 await replace(p,usageWeeks,{'2026-09-28':[[9,60]],'2026-09-21':[[9,58]]});await prevWeek.click();await ready(p);
 await is('这一周日均 1 小时 · 和前一周差不多','flat',whole(1,1));
 // 上周没有记录：只写日均（周一 90 分、今天 30 分，日均 60 分），不写比较，也没有方向。
 await replace(p,usageWeeks,{'2026-10-05':[[9,90]],'2026-10-07':[[9,30]]});
 await p.waitForFunction(()=>weekCalls.length===11);await is('本周日均 1 小时','',alone(2),'上周没有记录：不写比较');
 // 上周有记录，但都不在同一个星期几（上周二、上周五）：一天也对不上，同样只写日均。
 await replace(p,usageWeeks,{'2026-10-05':[[9,90]],'2026-10-07':[[9,30]],'2026-09-29':[[9,200]],'2026-10-02':[[9,200]]});
 await p.waitForFunction(()=>weekCalls.length===11);await is('本周日均 1 小时','',alone(2),'上周的记录对不上星期几：不写比较');
 // 今天还没有记录：不当成 0 分去比（上周三上午用了 3 小时也不算“少”），日均也只算有记录的周一。
 await replace(p,usageWeeks,{'2026-10-05':[[9,60]],'2026-09-28':[[9,60]],'2026-09-30':[[9,300]]});
 await p.waitForFunction(()=>weekCalls.length===11);await is('本周日均 1 小时 · 和上周差不多','flat',whole(1,1),'今天没有记录时不参加比较，也不算进日均，提示里也不提“今天”');
});

test('这一周的柱子更宽、间距更小：宽屏每格 32px、间距 3px、柱宽 24px、翻周箭头 20px；窄布局（容器不超过 720px）每格均分、间距 2px、柱宽是格子的 72%（最多 32px），整条最多 380px 宽',async t=>{
 const measure=p=>p.evaluate(()=>{
  const box=node=>node.getBoundingClientRect(),cells=[...document.querySelectorAll('.ut-week-day')].map(box),bars=[...document.querySelectorAll('.ut-week-bar')].map(box),steps=[...document.querySelectorAll('.ut-week-step')].map(box),days=box(document.querySelector('.ut-week-days')),week=box(document.querySelector('.ut-week'));
  const card=document.querySelector('.ut-summary'),padding=getComputedStyle(card);
  return {cells:cells.map(cell=>cell.width),gaps:cells.slice(1).map((cell,index)=>cell.left-cells[index].right),bars:bars.map(bar=>bar.width),barHeights:bars.map(bar=>bar.height),centered:bars.every((bar,index)=>Math.abs((bar.left+bar.right)/2-(cells[index].left+cells[index].right)/2)<.3),
   steps:steps.map(step=>step.width),stepHeights:steps.map(step=>step.height),stepTops:steps.map(step=>step.top-bars[0].top),stepGaps:[days.left-steps[0].right,steps[1].left-days.right],days:days.width,week:week.width,content:card.clientWidth-parseFloat(padding.paddingLeft)-parseFloat(padding.paddingRight),fill:(cells[0].left-days.left)+(days.right-cells[6].right)};
 });
 const near=(list,expected,message,tolerance=.05)=>assert.ok(list.every(value=>Math.abs(value-expected)<tolerance),message+'：'+list.map(value=>+value.toFixed(2))+'，应为 '+(+expected.toFixed(2)));
 // 宽屏（电脑、手机内屏）：尺寸固定。
 for(const width of [1250,840]){
  const p=await fixture(t,width,{},'minutes',{},WEDNESDAY);await replace(p,weekAdapter);await weekLoaded(p);const size=await measure(p),where='宽度 '+width;
  near(size.cells,32,where+' 每格的宽度');near(size.gaps,3,where+' 格子的间距');near(size.bars,24,where+' 柱宽');near(size.barHeights,60,where+' 柱高');
  near(size.steps,20,where+' 翻周箭头的宽度');near(size.stepHeights,60,where+' 箭头和柱子一样高');near(size.stepTops,0,where+' 箭头和柱子顶端对齐');near(size.stepGaps,1,where+' 箭头和格子之间');
  near([size.days],7*32+6*3,where+' 7 格的总宽');near([size.week],7*32+6*3+2*20+2*1,where+' 连箭头的总宽');assert.equal(size.centered,true,where+'：柱子在格子正中');
 }
 // 窄布局（容器不超过 720px：手机外屏、电脑窗口拉窄）：7 格平分两个箭头之间的宽度，柱宽跟着格子走（72%，最多 32px）；
 // 整条最多 380px——手机外屏本来就不到这么宽，仍然铺满卡片；窗口宽一些（这里 700）时停在 380px，不把 7 根柱子拉满整行。
 for(const [width,limited] of [[390,false],[360,false],[700,true]]){
  const p=await fixture(t,width,{},'minutes',{},WEDNESDAY);await replace(p,weekAdapter);await weekLoaded(p);const size=await measure(p),where='宽度 '+width,share=(size.days-6*2)/7;
  near([size.week],limited?380:size.content,where+(limited?' 整条停在 380px（卡片里有 '+Math.round(size.content)+'px）':' 整条铺满卡片'),.1);assert.ok(limited?size.content>380:size.content<380,where+'：卡片内容区 '+size.content);
  near([size.days],size.week-2*20-2*1,where+' 7 格占满两个箭头之间',.1);near(size.cells,share,where+' 7 格均分',.1);near(size.gaps,2,where+' 格子的间距',.1);
  near(size.bars,Math.min(32,share*.72),where+' 柱宽是格子的 72%，最多 32px',.1);assert.ok(limited?share*.72>32:share*.72<32,where+'：每格 '+share);assert.ok(size.bars[0]>16,where+'：比原来的 16px 宽（'+size.bars[0]+'）');near(size.barHeights,56,where+' 柱高');
  near(size.steps,20,where+' 翻周箭头的宽度');near(size.stepHeights,56,where+' 箭头和柱子一样高');near(size.stepTops,0,where+' 箭头和柱子顶端对齐');near(size.stepGaps,1,where+' 箭头和格子之间');
  near([size.fill],0,where+' 格子铺满两个箭头之间',.1);assert.equal(size.centered,true,where+'：柱子在格子正中');assert.ok(await noOverflow(p),where+'：不出现横向溢出');
 }
});

test('手机外屏（390 宽）、内屏（840 宽），字体放大 113%：7 格加两个箭头排得下，标注不换行不截断；箭头的点按范围不小于 40px、不压到旁边的格子；英文界面同样排得下（宽屏的固定格子英文是 36px）',async t=>{
 // 外屏走窄屏的排法（每格均分），内屏走宽屏的排法（每格固定宽度）。
 for(const [width,wide] of [[390,false],[840,true]]){
  const p=await fixture(t,width,{hasTouch:true,isMobile:true},'minutes',{foldCards:true},WEDNESDAY);
  // 测试页本身没有 viewport 声明，手机模拟会按 980 宽排版再缩小——量到的是宽屏的排法，不是手机的。补上和 mobile/www/index.html 一样的声明，按真实宽度排。
  await p.evaluate(()=>{const meta=document.createElement('meta');meta.name='viewport';meta.content='width=device-width, initial-scale=1.0';document.head.append(meta);});
  await p.waitForFunction(width=>innerWidth===width&&document.documentElement.clientWidth===width,width);
  await p.addStyleTag({content:'html{-webkit-text-size-adjust:113%;text-size-adjust:113%}'});
  for(const language of ['zh','en']){
   const where='宽度 '+width+' '+language;
   if(language==='en')await p.evaluate(()=>ChronicleI18n.setLanguage('en'));
   await replace(p,weekAdapter);await p.waitForFunction(()=>![...document.querySelectorAll('.ut-week-day')].some(node=>/读取中|Loading/.test(node.getAttribute('aria-label'))));
   const state=await weekState(p);
   if(language==='en'){
    assert.deepEqual(pick(state,'name'),['Sun','Mon','Tue','Today','Thu','Fri','Sat']);assert.equal(await p.locator('.ut-week').getAttribute('aria-label'),'This week');
    assert.equal(state[1].label,'Mon, Oct 5: 1 hr 30 min');assert.deepEqual(await p.locator('.ut-week-step').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label'))),['Previous week','Next week']);
   }else assert.deepEqual(pick(state,'name'),['周日','周一','周二','今天','周四','周五','周六']);
   const layout=await p.evaluate(()=>{
    const box=node=>node.getBoundingClientRect(),cells=[...document.querySelectorAll('.ut-week-day')],steps=[...document.querySelectorAll('.ut-week-step')],card=box(document.querySelector('.ut-summary')),days=box(document.querySelector('.ut-week-days'));
    const hot=step=>{const style=getComputedStyle(step,'::after'),rect=box(step),width=parseFloat(style.width),height=parseFloat(style.height),left=step.classList.contains('ut-week-prev')?rect.right-width:rect.left;return {left,right:left+width,width,height};};
    return {cells:cells.map(cell=>{const b=box(cell),texts=[...cell.querySelectorAll('.ut-week-name,.ut-week-date')].map(node=>({b:box(node),size:parseFloat(getComputedStyle(node).fontSize)}));return {left:b.left,right:b.right,width:b.width,over:Math.max(...texts.map(text=>Math.max(b.left-text.b.left,text.b.right-b.right))),fits:texts.every(text=>text.b.left>=b.left-.5&&text.b.right<=b.right+.5&&text.b.height<text.size*2.2)};}),
     steps:steps.map(step=>({left:box(step).left,right:box(step).right,width:box(step).width,hot:hot(step)})),card:{left:card.left,right:card.right},days:days.width,inner:innerWidth,font:parseFloat(getComputedStyle(cells[0].querySelector('.ut-week-name')).fontSize),sameRow:new Set(cells.map(cell=>Math.round(box(cell).top))).size===1};
   });
   assert.equal(layout.inner,width,where+'：按真实宽度排版');assert.ok(Math.abs(layout.font-10.64*1.13)<.05,where+'：标注的字号确实放大了 113%（'+layout.font+'）');
   assert.equal(layout.sameRow,true,where+'：7 格在同一行');
   assert.ok(layout.cells.every(cell=>cell.fits),where+'：两行标注都在各自的格子里，没有换行；最多伸出 '+Math.max(...layout.cells.map(cell=>cell.over)).toFixed(2)+'px');
   // 格子的宽度：窄屏 7 格均分（间距 2px）；宽屏每格固定 32px，英文的 “Today” 加粗后比 32px 宽，英文放到 36px（间距都是 3px）。
   const widths=layout.cells.map(cell=>cell.width),pitch=layout.cells[1].left-layout.cells[0].right;
   if(wide){assert.ok(widths.every(value=>Math.abs(value-(language==='en'?36:32))<.05),where+'：每格的宽度 '+widths);assert.ok(Math.abs(pitch-3)<.05,where+'：间距 '+pitch);}
   else{assert.ok(Math.max(...widths)-Math.min(...widths)<.1&&Math.abs(widths[0]-(layout.days-12)/7)<.1,where+'：7 格均分 '+widths);assert.ok(Math.abs(pitch-2)<.05,where+'：间距 '+pitch);}
   assert.ok(layout.steps[0].right<=layout.cells[0].left+.5&&layout.steps[1].left>=layout.cells[6].right-.5&&layout.steps[0].left>=layout.card.left&&layout.steps[1].right<=layout.card.right,where+'：箭头在 7 格的两端、卡片之内');
   for(const step of layout.steps){assert.ok(Math.abs(step.width-20)<.05,'箭头看起来小：'+step.width);assert.ok(step.hot.width>=40&&step.hot.height>=40,'点按范围 '+step.hot.width+'×'+step.hot.height);}
   assert.ok(layout.steps[0].hot.right<=layout.cells[0].left+.5&&layout.steps[1].hot.left>=layout.cells[6].right-.5,where+'：扩大的点按范围不压到格子');
   assert.ok(await noOverflow(p),where+'：不出现横向溢出');
  }
  // 手指点“上一周”（点在扩大出来的那一圈里也算）。
  const prev=await p.locator('.ut-week-prev').boundingBox();await p.touchscreen.tap(prev.x-8,prev.y+prev.height/2);await ready(p);
  assert.equal(await p.locator('.ut-date-input').inputValue(),'2026-09-30');
 }
});

test('明细 view paginates, escapes window titles, filters by app, search and state, and stops while hidden',async t=>{
 const p=await fixture(t);await mode(p,'明细');
 assert.equal(await p.locator('.ut-detail-title').textContent(),'全天明细');
 assert.equal(await p.locator('.ut-session').count(),80);
 assert.equal(await p.locator('.ut-session img').count(),0);
 assert.match(await p.locator('.ut-sessions').textContent(),/<img src=x onerror=alert\(1\)>/);
 const more=p.locator('.ut-more:visible');assert.match(await more.textContent(),/^再显示 \d+ 段$/);
 await more.click();assert.ok(await p.locator('.ut-session').count()>80);
 await openFold(p,'apps');await p.locator('.ut-app[data-app-key=editor]').click();
 assert.equal(await p.locator('.ut-app[data-app-key=editor]').getAttribute('aria-pressed'),'true');
 assert.equal(await p.locator('.ut-filter-note').isVisible(),true);
 const names=await p.locator('.ut-session-title strong').allTextContents();assert.ok(names.length>0);assert.deepEqual(new Set(names),new Set(['代码编辑器']));
 await p.getByRole('button',{name:'显示全部',exact:true}).click();
 assert.equal(await p.locator('.ut-app[data-app-key=editor]').getAttribute('aria-pressed'),'false');
 await p.getByLabel('搜索应用或窗口标题').fill('参考资料');await p.clock.runFor(200);
 const found=new Set(await p.locator('.ut-session-title strong').allTextContents());assert.ok(found.has('浏览器'));assert.ok([...found].every(name=>name==='浏览器'||name==='空闲'),[...found].join(','));
 await p.getByLabel('搜索应用或窗口标题').fill('');await p.clock.runFor(200);
 await p.getByLabel('筛选状态').selectOption('idle');
 assert.deepEqual(new Set(await p.locator('.ut-session').evaluateAll(nodes=>nodes.map(n=>n.dataset.state))),new Set(['idle']));
 await p.getByLabel('筛选状态').selectOption('away');
 assert.equal(await p.locator('.ut-sessions .ut-empty').textContent(),'没有符合条件的记录。');
 await p.evaluate(()=>controller.setVisible(false));const count=await p.evaluate(()=>calls.length);
 await p.clock.runFor(60000);assert.equal(await p.evaluate(()=>calls.length),count);
});

test('choosing an hour scopes both views, steps between hours and returns to the whole day',async t=>{
 const p=await fixture(t);await mode(p,'明细');await openFold(p,'hours');
 await p.locator('.ut-hour').nth(8).click();
 assert.equal(await p.locator('.ut-hour').nth(8).getAttribute('aria-pressed'),'true');
 assert.equal(await p.locator('.ut-detail-title').textContent(),'08:00–09:00 明细');
 assert.equal(await p.locator('.ut-session').count()>0,true);
 await p.getByRole('button',{name:'下一小时'}).click();
 assert.equal(await p.locator('.ut-detail-title').textContent(),'09:00–10:00 明细');
 await p.getByRole('button',{name:'全天',exact:true}).click();
 assert.equal(await p.locator('.ut-detail-title').textContent(),'全天明细');
 await p.locator('.ut-hour').nth(20).click();
 assert.equal(await p.locator('.ut-sessions .ut-empty').textContent(),'这个时段还没有到来。');
 await p.locator('.ut-hour').nth(9).click();await mode(p,'时间轴');
 assert.equal(await p.locator('.ut-detail-title').textContent(),'09:00–10:00 时间轴');
 assert.equal(await p.locator('.ut-detail .ut-strip').isVisible(),true,'选中小时后显示那一小时的细时间条');
 assert.equal(await p.locator('.ut-ribbon-scope').isVisible(),true,'全天时间条框出选中的小时');
 const times=await p.locator('.ut-entry .ut-entry-time strong').allTextContents();assert.ok(times.length>0);
 await p.getByRole('button',{name:'全天',exact:true}).click();
 assert.equal(await p.locator('.ut-detail-title').textContent(),'全天时间轴');assert.equal(await p.locator('.ut-detail .ut-strip').isVisible(),false,'全天时间轴不重复显示细时间条');
});

test('device buttons query the chosen device and phone width keeps every control inside the screen',async t=>{
 const p=await fixture(t,390);
 await p.locator('.ut-devices .ut-device',{hasText:'工作 Mac'}).click();
 await p.waitForFunction(()=>calls.at(-1).deviceId==='desktop');
 assert.equal(await p.locator('.ut-devices .ut-device',{hasText:'工作 Mac'}).getAttribute('aria-pressed'),'true');
 assert.ok(await noOverflow(p));
});

test('today follows the recording device timezone rather than the phone timezone',async t=>{
 const p=await fixture(t,390);
 await replace(p,()=>{const begin=Date.parse('2026-10-03T07:00:00Z');window.crossCalls=[];return {devices:()=>[{id:'west',name:'另一台 Mac',timeZone:'America/Los_Angeles'}],status:()=>({captureSupported:false}),query:async args=>{crossCalls.push(args);return {timeZone:'America/Los_Angeles',segments:[{start:begin,end:begin+3600000,state:'paused',timeZone:'America/Los_Angeles'}]};}};});
 assert.equal(await p.evaluate(()=>crossCalls[0].date),'2026-10-03');
 assert.match(await p.locator('.ut-footnote').textContent(),/America\/Los_Angeles/);
 assert.match(await p.locator('.ut-status').textContent(),/这台设备不记录/);
 assert.equal(await p.locator('.ut-gap[data-kind=paused]').count(),1);
 await mode(p,'明细');assert.equal(await p.locator('.ut-session[data-state=paused]').count(),1);
});

test('DST days show 23 or 25 hourly columns and never invent future usage',async t=>{
 const p=await fixture(t);
 await replace(p,()=>({devices:()=>[{id:'west',name:'西海岸',timeZone:'America/Los_Angeles'}],query:async()=>({timeZone:'America/Los_Angeles',segments:[]})}));
 for(const [date,hours] of [['2026-03-08',23],['2025-11-02',25]]){
  await p.evaluate(date=>{const input=document.querySelector('.ut-date-input');input.value=date;input.dispatchEvent(new Event('change'));},date);await ready(p);
  assert.equal(await p.locator('.ut-hour').count(),hours,date);
  const noon=await p.locator('.ut-ribbon-tick',{hasText:/^12$/}).evaluate(node=>parseFloat(node.style.left));
  assert.ok(Math.abs(noon-(hours===23?11:13)/hours*100)<.01,date+' 全天时间条的 12 点刻度 '+noon);
  assert.equal(await p.locator('.ut-hour.is-future').count(),0);
 }
 await p.evaluate(()=>{const input=document.querySelector('.ut-date-input');input.value='2027-01-01';input.dispatchEvent(new Event('change'));});
 assert.equal(await p.locator('.ut-date-input').inputValue(),'2025-11-02','未来日期不可选');
});

test('status explains title permission without opening settings itself',async t=>{
 const p=await fixture(t);
 await replace(p,()=>{window.permissionStatus={enabled:true,recordApplications:true,recordTitles:true,captureSupported:true,captureState:'running',titlePermission:'denied'};return {devices:()=>[{id:'mac',name:'合成 Mac',timeZone:'Asia/Shanghai'}],status:()=>permissionStatus,query:async()=>({segments:[]}),openSettings:()=>window.settingsOpened=true};});
 assert.match(await p.locator('.ut-status').textContent(),/正在记录/);
 assert.match(await p.locator('.ut-notice').textContent(),/辅助功能.*菜单 → 记录/);
 assert.equal(await p.locator('.ut-status button, .ut-notice button').count(),0);
 assert.equal(await p.evaluate(()=>window.settingsOpened),undefined);
 await p.evaluate(async()=>{permissionStatus.titlePermission='granted';await controller.refresh();});
 assert.equal(await p.locator('.ut-notice').isVisible(),false);
 await p.evaluate(async()=>{permissionStatus.recordApplications=false;await controller.refresh();});
 assert.match(await p.locator('.ut-status').textContent(),/不记应用名称/);
});

test('Android shows screen-on wording, asks for usage access in the menu and switches back for a Mac',async t=>{
 const p=await fixture(t,390);
 await replace(p,()=>{const start=new Date(2026,9,4,8).getTime();window.androidStatus={platform:'android',captureSupported:true,enabled:true,permission:'denied'};return {devices:()=>[{id:'android-phone',name:'合成 X Fold5',platform:'android',timeZone:'Asia/Shanghai'},{id:'mac',name:'Mac',platform:'darwin'}],status:()=>androidStatus,query:async args=>({platform:args.deviceId==='android-phone'?'android':'darwin',segments:[{start,end:start+60000,state:'active',appName:'阅读软件'},{start:start+60000,end:start+120000,state:'locked',locked:true,displayState:'off'}]}),openSettings:()=>{window.settingsOpened=true;}};});
 assert.match(await p.locator('.ut-status').textContent(),/使用情况访问/);
 assert.match(await p.locator('.ut-notice').textContent(),/菜单 → 记录/);
 assert.equal(await p.locator('.ut-hero-label').textContent(),'亮屏使用');
 assert.equal(await p.locator('.ut-entry[data-kind=activity] .ut-entry-title').first().textContent(),'阅读软件','手机的时间轴用应用名');
 assert.equal(await p.getByLabel('搜索应用').count(),1);
 assert.equal(await p.evaluate(()=>window.settingsOpened),undefined);
 await p.evaluate(async()=>{androidStatus.permission='granted';await controller.refresh();});
 assert.match(await p.locator('.ut-status').textContent(),/正在记录/);
 assert.doesNotMatch(await p.locator('.ut-status').textContent()+await p.locator('.ut-notice').textContent(),/窗口标题/);
 await p.locator('.ut-devices .ut-device',{hasText:'Mac'}).click();await ready(p);
 assert.equal(await p.locator('.ut-hero-label').textContent(),'活跃使用');
});

test('locked, display-off and sleep keep their own labels without double counting',async t=>{
 const p=await fixture(t);
 await replace(p,()=>{const start=new Date(2026,9,4,8).getTime();return {devices:()=>[{id:'mac',name:'合成 Mac',timeZone:'Asia/Shanghai'}],status:()=>({enabled:true}),query:async()=>({timeZone:'Asia/Shanghai',segments:[{start,end:start+60000,state:'locked',locked:true,displayState:'on',systemState:'awake'},{start:start+60000,end:start+120000,state:'locked',locked:true,displayState:'off',systemState:'awake'},{start:start+120000,end:start+180000,state:'sleep',locked:true,displayState:'off',systemState:'sleeping'},{start:start+180000,end:start+240000,state:'display-off'}]})};});
 // 大数字下面原来有一行“离开 3 分 · 睡眠 1 分”，已经删掉；“各算各的、不重复计”改看时间轴、每小时的说明和明细。
 assert.equal(await p.locator('.ut-hero-meta').count(),0);assert.doesNotMatch(await p.locator('.ut-summary-main').textContent(),/离开|睡眠/);
 // 时间轴：4 分钟的记录分成三行，时长加起来正好 4 分——锁屏 2 分（其中 1 分同时熄屏，不另算一次熄屏）、睡眠 1 分（它同时锁屏、熄屏，只算睡眠）、熄屏 1 分。
 const gaps=await p.locator('.ut-gap').evaluateAll(nodes=>nodes.map(n=>[n.dataset.kind,n.querySelector('.ut-gap-label').textContent,n.querySelector('.ut-entry-duration').textContent]));
 assert.deepEqual(gaps.filter(gap=>gap[0]!=='unknown'),[['away','离开已锁屏','2 分'],['sleep','睡眠','1 分'],['away','离开屏幕熄灭','1 分']],'时间轴分行显示离开与睡眠，各算各的');
 assert.deepEqual(await p.locator('.ut-ribbon-legend .ut-legend-item').allTextContents(),['离开','没有记录'],'时间条的图例里睡眠和锁屏、熄屏合成“离开”一项');
 // 每小时那根柱子的说明：离开一共 4 分（2 + 1 + 1），没有哪一分钟算了两次。
 await openFold(p,'hours');await p.locator('.ut-hour').nth(8).hover();
 assert.deepEqual(await p.locator('.ut-tooltip').evaluate(node=>[...node.children].map(child=>child.textContent)),['08:00–09:00','活跃 0 分','离开 4 分']);
 // 明细：每条记录各占一行，状态写它自己的（锁屏 / 睡眠 / 熄屏），同时成立的另一种情况只作小标签。
 await mode(p,'明细');await p.locator('.ut-hour').nth(8).click();
 const sessions=()=>p.locator('.ut-session').evaluateAll(nodes=>nodes.map(n=>[n.dataset.state,n.querySelector('.ut-session-title strong').textContent,[...n.querySelectorAll('.ut-flag')].map(flag=>flag.textContent).join('+'),n.querySelector('.ut-session-duration').textContent]));
 assert.deepEqual(await sessions(),[['locked','锁屏','','1 分'],['locked','锁屏','屏幕熄灭','1 分'],['sleep','睡眠','已锁屏+屏幕熄灭','1 分'],['display_off','熄屏','','1 分'],['unknown','未记录','','56 分']]);
 // 只看“锁屏 / 熄屏 / 睡眠”：4 段一共 4 分。
 await p.getByLabel('筛选状态').selectOption('away');
 assert.equal(await p.locator('.ut-count').textContent(),'4 段 · 4 分','四条记录一共 4 分，没有重复计');
 assert.deepEqual((await sessions()).map(row=>row[0]),['locked','locked','sleep','display_off']);
});

test('real app aliases share one fixed colour and glyph while identity keys stay separate',async t=>{
 const p=await fixture(t,1500),profiles=[
  {color:'#3579b8',glyph:'G',variants:[['com.google.Chrome','Google Chrome'],['chrome.exe','Chrome'],['com.android.chrome','Chrome']]},
  {color:'#b36726',glyph:'Cl',variants:[['com.anthropic.claudefordesktop','Claude'],['Claude.exe','Claude'],['com.anthropic.claude','Claude']]},
  {color:'#258477',glyph:'岁',variants:[['com.calendar.desktop.mac','岁时'],['Suishi.exe','Suishi'],['com.mycalendar.sync','岁时'],['Chronicle.exe','Chronicle']]},
  {color:'#8250a8',glyph:'AI',variants:[['com.openai.chat','ChatGPT'],['ChatGPT.exe','ChatGPT']]},
  {color:'#357e40',glyph:'微',variants:[['com.tencent.xinWeChat','WeChat'],['Weixin.exe','微信'],['com.tencent.mm','微信']]}];
 const variants=profiles.flatMap(profile=>profile.variants.map(([key,name])=>({key,name,color:profile.color,glyph:profile.glyph})));
 await replace(p,variants=>{const start=new Date(2026,9,4,8).getTime();window.aliasRows=variants.map((app,index)=>({start:start+index*300000,end:start+(index+1)*300000,state:'active',bundleId:app.key,appName:app.name,title:'窗口 '+index}));window.aliasOriginal=JSON.stringify(aliasRows);return {devices:()=>[{id:'aliases'}],query:()=>({segments:aliasRows})};},variants);
 await openFold(p,'apps');if(await p.locator('.ut-apps-more').isVisible())await p.locator('.ut-apps-more').click();
 const read=()=>p.evaluate(()=>Object.fromEntries(Array.from(document.querySelectorAll('.ut-app'),node=>[node.dataset.appKey,{color:node.querySelector('.ut-badge').style.getPropertyValue('--ut-app'),glyph:node.querySelector('.ut-badge-glyph').textContent}])));
 const colors=await read();
 for(const app of variants)assert.deepEqual(colors[app.key],{color:app.color,glyph:app.glyph},app.key);
 assert.equal(Object.keys(colors).length,variants.length,'原始平台标识保持独立');
 await p.evaluate(()=>controller.refresh());await ready(p);
 if(await p.locator('.ut-apps-more').isVisible()&&(await p.locator('.ut-apps-more').textContent()).startsWith('显示'))await p.locator('.ut-apps-more').click();
 assert.deepEqual(await read(),colors);assert.equal(await p.evaluate(()=>JSON.stringify(aliasRows)===aliasOriginal),true);
});

test('real icons patch badges asynchronously once per key, and a destroyed controller is never patched',async t=>{
 const p=await fixture(t);
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
 await replace(p,png=>{const start=new Date(2026,9,4,8).getTime();window.iconCalls=[];window.iconRelease=null;return {devices:()=>[{id:'mac',name:'Mac',platform:'darwin'}],query:()=>({platform:'darwin',segments:[{start,end:start+600000,state:'active',appName:'Safari',bundleId:'com.apple.Safari'},{start:start+600000,end:start+900000,state:'active',appName:'Notes',bundleId:'com.apple.Notes'}]}),icons:request=>{iconCalls.push(request);return new Promise(resolve=>{window.iconRelease=()=>resolve({icons:Object.fromEntries(request.apps.map(app=>[app.key,png]))});});}};},png);
 await p.waitForFunction(()=>window.iconRelease);
 assert.equal(await p.locator('.ut-badge img').count(),0,'图标未返回前显示字形');
 const keys=await p.evaluate(()=>iconCalls.flatMap(call=>call.apps.map(app=>app.key)));
 assert.deepEqual([...new Set(keys)].sort(),['com.apple.Notes','com.apple.Safari']);assert.equal(keys.length,new Set(keys).size);
 await p.evaluate(()=>iconRelease());await p.waitForFunction(()=>document.querySelectorAll('.ut-app .ut-badge img').length===2);
 await p.evaluate(()=>{window.iconRelease=null;controller.refresh();});await ready(p);
 assert.equal(await p.evaluate(()=>iconCalls.length),1,'已缓存的图标不再请求');
 await replace(p,()=>{const start=new Date(2026,9,4,8).getTime();window.lateRelease=null;return {devices:()=>[{id:'mac2',name:'Mac 2',platform:'darwin'}],query:()=>({platform:'darwin',segments:[{start,end:start+600000,state:'active',appName:'Xcode',bundleId:'com.apple.dt.Xcode'}]}),icons:request=>new Promise(resolve=>{window.lateRelease=()=>resolve({icons:{[request.apps[0].key]:'data:image/png;base64,AAAA'}});})};});
 await p.waitForFunction(()=>window.lateRelease);
 await p.evaluate(()=>{const host=document.getElementById('usageWorkspace');window.keep=host.innerHTML;controller.destroy();lateRelease();});
 await p.clock.runFor(50);
 assert.equal(await p.locator('#usageWorkspace .ut-badge img').count(),0);
});

test('ribbon and timeline list the day in readable blocks without overflow on desktop, inner and outer widths',async t=>{
 for(const width of [1250,840,390]){
  const p=await fixture(t,width,{},'slots');
  assert.match(await p.locator('.ut-hero-value').textContent(),/^11 小时 40 分$/);
  const runs=await p.locator('.ut-ribbon-run').count();assert.ok(runs>=3&&runs<=24,'时间条按段画高低，不再每条记录一块：'+runs);
  assert.equal(await p.locator('.ut-ribbon-run[data-kind=away]').count(),0,'锁屏、熄屏只留底色');
  // 宽屏上一格约 4 分钟，04:10 那 10 分钟空闲有一整格画成浅色；窄屏一格十几分钟，和两边的使用在同一格里。
  if(width===1250)assert.equal(await p.locator('.ut-ribbon-run[data-kind=idle]').count(),1,'04:10 那 10 分钟空闲画成浅色');
  assert.equal(await p.locator('.ut-entry').count(),120,'先显示 120 段');
  assert.deepEqual(await p.locator('.ut-period').allTextContents(),['凌晨','上午']);
  assert.deepEqual(new Set(await p.locator('.ut-app .ut-app-label').allTextContents()),new Set(['浏览器','代码编辑器']));
  assert.ok(await noOverflow(p),'宽度 '+width+' 不出现横向溢出');
 }
});

test('timeline paginates, escapes window titles, filters by app and search, and stops while hidden',async t=>{
 const p=await fixture(t,1250,{},'slots');
 const first=p.locator('.ut-entry').first();
 assert.equal(await first.locator('.ut-entry-title').textContent(),'参考资料');
 assert.deepEqual(await first.locator('.ut-entry-time').allTextContents(),['00:0000:05']);
 assert.equal(await p.locator('.ut-entries img').count(),0);
 assert.equal(await p.locator('.ut-entry').nth(1).locator('.ut-entry-title').textContent(),'<img src=x onerror=alert(1)>');
 assert.equal(await p.locator('.ut-gap[data-kind=idle] .ut-gap-label').textContent(),'空闲前台 浏览器 · 长文章');
 assert.equal(await p.locator('.ut-gap[data-kind=away] .ut-gap-label').textContent(),'离开已锁屏');
 const more=p.locator('.ut-more:visible');assert.equal(await more.textContent(),'再显示 22 段');
 await more.click();assert.equal(await p.locator('.ut-entry').count(),142);
 assert.match(await p.locator('.ut-entry').last().locator('.ut-entry-duration').textContent(),/^进行中 · 5 分$/);
 await openFold(p,'apps');await p.locator('.ut-app[data-app-key=editor]').click();
 assert.equal(await p.locator('.ut-app[data-app-key=editor]').getAttribute('aria-pressed'),'true');
 assert.equal(await p.locator('.ut-filter-note').isVisible(),true);
 assert.equal(await p.locator('.ut-gap').count(),0,'筛选时不显示空白');
 const titles=await p.locator('.ut-entry-title').allTextContents();assert.equal(titles.length,70);assert.ok(titles.every(text=>text==='Chronicle 开发'||text.startsWith('<img')));
 const dimmed=await p.locator('.ut-ribbon-run.is-dim').count(),colored=await p.locator('.ut-ribbon-run:not(.is-dim):not([data-kind])').count();assert.ok(dimmed>0&&colored>0,'全天时间条只突出这个应用，其余变灰：'+dimmed+'/'+colored);
 await p.getByRole('button',{name:'显示全部',exact:true}).click();
 assert.equal(await p.locator('.ut-app[data-app-key=editor]').getAttribute('aria-pressed'),'false');
 await p.getByLabel('搜索应用或窗口标题').fill('参考资料');await p.clock.runFor(200);
 assert.equal(await p.locator('.ut-count').textContent(),'找到 70 段');
 assert.deepEqual(new Set(await p.locator('.ut-entry-title').allTextContents()),new Set(['参考资料']));
 await p.getByLabel('搜索应用或窗口标题').fill('找不到的内容');await p.clock.runFor(200);
 assert.equal(await p.locator('.ut-entries .ut-empty').textContent(),'没有符合条件的记录。');
 await p.getByLabel('搜索应用或窗口标题').fill('');await p.clock.runFor(200);
 await p.getByLabel('筛选状态').selectOption('idle');
 assert.deepEqual(await p.locator('.ut-entries .ut-entry').evaluateAll(nodes=>nodes.map(n=>n.dataset.kind)),['idle'],'状态筛选在时间轴里同样生效');
 await p.getByLabel('筛选状态').selectOption('');
 await p.evaluate(()=>controller.setVisible(false));const count=await p.evaluate(()=>calls.length);
 await p.clock.runFor(60000);assert.equal(await p.evaluate(()=>calls.length),count);
});

// 一天的记录按“从几点几分到几点几分、哪个应用”写：[开始分钟, 结束分钟, 应用]，应用为空是锁屏。
function ribbonDay(spec){
 return {devices:()=>[{id:'mac',name:'Mac',timeZone:'Asia/Shanghai'}],status:()=>({enabled:true}),query:async args=>{const midnight=new Date(args.date+'T00:00:00+08:00').getTime();return {timeZone:'Asia/Shanghai',segments:(spec[args.date]||[]).map(([from,to,app],index)=>app?{id:String(index),start:midnight+from*60000,end:midnight+to*60000,state:'active',appName:app,bundleId:app,title:app+' 的窗口'}:{id:String(index),start:midnight+from*60000,end:midnight+to*60000,state:'locked',locked:true})};}};
}
// 时间条上选中的那一段：框外那层浅色盖到哪里（百分比），以及每一根使用的柱子在哪里、是不是被盖住了一部分。
const ribbonPick=p=>p.evaluate(()=>{
 const pick=document.querySelector('.ut-ribbon-pick'),before=pick.querySelector('.ut-ribbon-shade:first-child'),after=pick.querySelector('.ut-ribbon-shade:last-child');
 const left=parseFloat(before.style.width),right=parseFloat(after.style.left);
 const runs=[...document.querySelectorAll('.ut-ribbon-run:not([data-kind])')].map(node=>{const from=parseFloat(node.style.left),to=from+parseFloat(node.style.width);return {from,to};});
 // 被框的边切开的柱子：一部分在框里、一部分在框外。
 // 位置是从样式里的百分比读回来的，末几位小数有舍入：差千分之一个百分点以内（远不到一个像素）算对齐。
 const eps=1e-3,cut=runs.filter(run=>(run.from<left-eps&&run.to>left+eps)||(run.from<right-eps&&run.to>right+eps));
 return {hidden:pick.hidden,left,right,inside:runs.filter(run=>run.from>=left-eps&&run.to<=right+eps),cut,count:document.querySelectorAll('.ut-ribbon-run').length};
});

test('时间条上选中一段使用：框的两边对齐到时间条的格子，选中的那几根柱子整根都是深色，不会左边或右边一截被盖住；选中锁屏的空档时，两边有使用的柱子整根仍盖着；说明里的时刻照旧是实际的几点几分',async t=>{
 // 今天 14:53（“现在”）。14:17 开始连续用了一阵（中间换了几个应用），上午零星用过几次；其余是锁屏。
 const NOW='2026-10-04T06:53:00Z',DAY={'2026-10-04':[[34,70,'阅读'],[70,600,''],[600,618,'阅读'],[618,857,''],[857,875,'知乎'],[875,881,'X'],[881,886,'微信'],[886,893,'岁时']]};
 for(const [width,viewOptions] of [[390,PHONE],[1250,{}]]){
  const p=await fixture(t,width,{},'minutes',viewOptions,NOW);
  await replace(p,ribbonDay,DAY,viewOptions);
  if(width<720)await openFold(p,'summary');
  const strip=p.locator('.ut-ribbon');await strip.scrollIntoViewIfNeeded();const box=await strip.boundingBox(),at=minutes=>({x:box.x+box.width*minutes/1440,y:box.y+box.height/2});
  // 点在 14:17 那一段的中间。
  const busy=at(875);await p.mouse.click(busy.x,busy.y);
  assert.equal(await p.locator('.ut-inspect-time').textContent(),'14:17–现在',width+'：说明里写实际的开始时刻');
  let pick=await ribbonPick(p);
  assert.equal(pick.hidden,false);
  assert.deepEqual(pick.cut,[],width+'：没有哪根柱子被框的边切开（一截深、一截浅）：'+JSON.stringify(pick));
  assert.ok(pick.inside.length>=1,width+'：选中的柱子在框里');
  // 框里的柱子正好是 14:17 这一段：左边最早的那根从框的左边开始，框里没有上午那几次使用。
  const first=Math.min(...pick.inside.map(run=>run.from));assert.ok(Math.abs(first-pick.left)<1e-3,width+'：框从这一段最左边那根柱子开始：'+first+' / '+pick.left);
  assert.ok(pick.left<=857/1440*100+1e-3&&pick.left>=857/1440*100-100/pick.count-1e-3,width+'：框的左边是 14:17 所在那一格的左边：'+pick.left);
  // 点上午 10:00 那一段（10:00–10:18）：同样整根是深色。
  const morning=at(609);await p.mouse.click(morning.x,morning.y);
  assert.equal(await p.locator('.ut-inspect-time').textContent(),'10:00–10:18');
  pick=await ribbonPick(p);assert.deepEqual(pick.cut,[],width+'：上午那一段同样不被切开');
  // 点锁屏的空档（12:00，离两边的使用都远）：框往里收，两边有使用的柱子整根都在框外。
  const gap=at(720);await p.mouse.click(gap.x,gap.y);
  assert.match(await p.locator('.ut-inspect-time').textContent(),/^10:18–14:17$/,width+'：选中的是两段使用之间的空档');
  pick=await ribbonPick(p);
  assert.deepEqual(pick.cut,[],width+'：空档两边的柱子不被切开');assert.deepEqual(pick.inside,[],width+'：框里没有使用的柱子');
  assert.ok(pick.right>pick.left,width+'：空档本身是框住的');
 }
});

test('pointing at the day ribbon explains a segment; a click explains it below without jumping, and the link or Enter jumps to it in the timeline',async t=>{
 const p=await fixture(t,1250,{},'slots');
 const strip=p.locator('.ut-ribbon');await strip.scrollIntoViewIfNeeded();const box=await strip.boundingBox(),at=minutes=>({x:box.x+box.width*minutes/1440,y:box.y+box.height/2});
 const idle=at(4*60+15);await p.mouse.move(idle.x,idle.y);
 assert.equal(await p.locator('.ut-tooltip').isVisible(),true);assert.match(await p.locator('.ut-tooltip').textContent(),/04:10–04:20 · 10 分空闲/);
 await p.mouse.click(idle.x,idle.y);
 assert.equal(await p.locator('.ut-inspect').isVisible(),true,'点一下在时间条下面说明那一段');
 assert.equal(await p.locator('.ut-inspect-time').textContent(),'04:10–04:20');assert.equal(await p.locator('.ut-inspect-total').textContent(),'空闲 10 分');
 assert.equal(await p.locator('.ut-entry.is-flash').count(),0,'点时间条不再跳走');
 assert.equal(await p.locator('.ut-ribbon-pick').isVisible(),true,'时间条上突出这一段');
 await p.locator('.ut-inspect-go').click();
 assert.equal(await p.locator('.ut-entry.is-flash').getAttribute('data-kind'),'idle','“在时间轴中查看”才跳到那一段');
 await strip.scrollIntoViewIfNeeded();const busy=(await strip.boundingBox());await p.mouse.click(busy.x+busy.width*(9*60+2)/1440,busy.y+busy.height/2);
 assert.match(await p.locator('.ut-inspect-time').textContent(),/^05:10–现在$/,'点在使用上：说明整段使用');assert.match(await p.locator('.ut-inspect-total').textContent(),/^活跃 \d+ 小时/);
 assert.deepEqual(new Set(await p.locator('.ut-inspect-name').allTextContents()),new Set(['浏览器','代码编辑器']));
 await p.locator('.ut-inspect-close').click();assert.equal(await p.locator('.ut-inspect').isVisible(),false);
 await strip.focus();await p.keyboard.press('End');
 assert.match(await p.locator('.ut-tooltip').textContent(),/11:55–现在/);
 await p.keyboard.press('Enter');
 assert.equal(await p.locator('.ut-entry').count(),142,'跳到第 120 段之后时自动展开');
 assert.equal(await p.locator('.ut-entry.is-flash').getAttribute('data-start'),await p.locator('.ut-entry').last().getAttribute('data-start'));
});

test('an expanded switching record stays open through the 30-second refresh',async t=>{
 const p=await fixture(t,1250,{},'slots');
 await replace(p,()=>{const start=new Date(2026,9,4,9).getTime(),rows=[];for(let i=0;i<20;i++)rows.push({start:start+i*60000,end:start+(i+1)*60000,state:'active',appName:i%4?'编辑器':'浏览器',bundleId:i%4?'editor':'browser',title:'窗口 '+i});window.refreshRows=rows;return {devices:()=>[{id:'mac',name:'Mac'}],query:()=>({segments:refreshRows})};});
 const disclosure=p.locator('.ut-entry-parts').first();
 await disclosure.locator('summary').click();await p.waitForFunction(()=>document.querySelector('.ut-entry-parts li'));
 assert.equal(await disclosure.locator('li').count(),20);
 await p.clock.runFor(31000);await p.waitForFunction(()=>!document.querySelector('[aria-busy=true]'));
 assert.equal(await p.locator('.ut-entry-parts').first().evaluate(node=>node.open),true);
});

test('the chosen view is remembered on this device and the hour hint points at the timeline',async t=>{
 const p=await fixture(t);
 assert.match(await p.locator('.ut-hours .ut-hint').textContent(),/那一小时的时间轴/);
 await mode(p,'明细');assert.equal(await p.locator('.ut-detail-title').textContent(),'全天明细');
 await replace(p,()=>({devices:()=>[{id:'mac',name:'Mac'}],query:()=>({segments:[]})}));
 assert.equal(await p.locator('.ut-mode-button[data-mode=sessions]').getAttribute('aria-pressed'),'true','重新打开后仍是明细');
 await mode(p,'时间轴');assert.equal(await p.locator('.ut-detail-title').textContent(),'全天时间轴');
});

// ---------- 每 5 分钟点阵（2.46） ----------
// 合成手机记录：锁屏期间零星拿起来看几眼（20 秒、90 秒），再有 3 分钟、5 分钟的使用。
function sporadicPhone(){
 const day=new Date(2026,9,4).getTime(),at=(h,m,s=0)=>day+((h*60+m)*60+s)*1000,rows=[];let cursor=day;
 const use=(from,to,appName,bundleId)=>{if(from>cursor)rows.push({start:cursor,end:from,state:'locked',locked:true});rows.push({start:from,end:to,state:'active',appName,bundleId});cursor=to;};
 use(at(7,2),at(7,2,20),'微信','com.tencent.mm');use(at(7,31),at(7,32,30),'浏览器','com.vivo.browser');use(at(9,0),at(9,3),'微信','com.tencent.mm');use(at(10,0),at(10,4),'哔哩哔哩','tv.danmaku.bili');use(at(10,4),at(10,5),'微信','com.tencent.mm');
 rows.push({start:cursor,end:at(12,0),state:'locked',locked:true});
 return {devices:()=>[{id:'android-phone',name:'合成 X Fold5',platform:'android',timeZone:'Asia/Shanghai'}],status:()=>({platform:'android',captureSupported:true,enabled:true,permission:'granted'}),query:async()=>({platform:'android',timeZone:'Asia/Shanghai',segments:rows})};
}
const dotState=p=>p.evaluate(()=>[...document.querySelectorAll('.ut-dot-grid > .ut-dot')].map(node=>({level:node.dataset.level,kind:node.dataset.kind||'',band:node.dataset.band,selected:node.classList.contains('is-selected'),now:node.classList.contains('is-now')})));
async function dotCenter(p,index){const box=await p.locator('.ut-dot-grid > .ut-dot').nth(index).boundingBox();return {x:box.x+box.width/2,y:box.y+box.height/2};}
// 点阵默认收起：需要时点标题展开。
async function openDots(p){const toggle=p.locator('.ut-dots-toggle');if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();}

test('使用热力图默认收起：标题旁不再写占比（收起时只有标题），整个卡片都能点开，展开后点标题这一行收起；30 秒自动刷新仍保持展开',async t=>{
 const p=await fixture(t,390);await replace(p,sporadicPhone);
 const toggle=p.locator('.ut-dots-toggle'),note=p.locator('.ut-dots-summary');
 // 标题旁的说明（原来写“亮屏占比 1%”）已删掉：元素还在，但始终隐藏、没有文字。
 const noNote=async when=>{assert.equal(await note.count(),1);assert.equal(await note.isVisible(),false,when+'：标题旁不显示说明');assert.equal(await note.textContent(),'',when+'：标题旁不写说明');};
 assert.equal(await toggle.getAttribute('aria-expanded'),'false');assert.equal(await p.locator('.ut-dot-grid').isVisible(),false);assert.equal(await p.locator('.ut-dot-grid > .ut-dot').count(),0,'收起时不画点');
 assert.equal(await p.locator('.ut-dots-name').textContent(),'使用热力图');
 await noNote('收起时');assert.equal((await toggle.innerText()).replace(/\s+/g,''),'›使用热力图','收起时标题行只有小箭头和标题');
 assert.equal(await p.locator('.ut-dots-hint').count(),0,'不再有说明行');
 const collapsed=await p.locator('.ut-dots').boundingBox();assert.ok(collapsed.height<90,'收起时只占一行：'+collapsed.height);
 // 点卡片右下角（离文字很远）也能展开。
 await p.mouse.click(collapsed.x+collapsed.width-12,collapsed.y+collapsed.height-8);
 assert.equal(await toggle.getAttribute('aria-expanded'),'true');assert.equal(await p.locator('.ut-dot-grid > .ut-dot').count(),288);await noNote('展开后');
 // 占比仍在展开后的卡片里（圆点下面）。
 assert.equal(await p.locator('.ut-dots-share-value').textContent(),'1%');assert.equal(await p.locator('.ut-dots-share-label').textContent(),'亮屏占比');
 // 圆点挤得更紧、四周留白更少：外屏间隔 1px，圆点区向卡片两边各伸出一些（离卡片边 10px 以内），每个点比原来大一圈（真机外屏约 13.7px，宽屏最大 16px）；点阵不铺出卡片，标题和圆点之间也收紧。
 const geometry=await p.evaluate(()=>{const grid=document.querySelector('.ut-dot-grid'),dots=[...grid.querySelectorAll('.ut-dot')],[a,b]=dots.map(node=>node.getBoundingClientRect()),next=dots[12].getBoundingClientRect(),card=document.querySelector('.ut-dots').getBoundingClientRect(),box=grid.getBoundingClientRect(),head=document.querySelector('.ut-dots-head').getBoundingClientRect(),axis=document.querySelector('.ut-dot-axis').getBoundingClientRect(),title=document.querySelector('.ut-dots .ut-fold-toggle').getBoundingClientRect(),other=document.querySelector('.ut-summary .ut-fold-toggle').getBoundingClientRect();
  return {size:a.width,gap:b.top-a.bottom,across:next.left-a.right,left:box.left-card.left,right:card.right-box.right,top:box.top-head.bottom,axis:[axis.left-box.left,axis.right-box.right],title:title.left-other.left};});
 assert.ok(geometry.size>=12&&geometry.size<=16,'点的大小 '+geometry.size+'（这个测试页比真机窄一些，原来是 11.6）');assert.ok(Math.abs(geometry.gap-1)<.3,'上下间隔 '+geometry.gap);assert.ok(Math.abs(geometry.across-1)<.3,'左右间隔 '+geometry.across);
 assert.ok(geometry.left>=4&&geometry.left<=10&&geometry.right>=4&&geometry.right<=10,'两边留白 '+geometry.left+' / '+geometry.right);assert.ok(geometry.top>=4&&geometry.top<=10,'标题和圆点之间 '+geometry.top);
 assert.ok(Math.abs(geometry.axis[0])<.6&&Math.abs(geometry.axis[1])<.6,'下面的钟点和圆点对齐');assert.ok(Math.abs(geometry.title)<.6,'标题仍和别的卡片对齐');
 await p.clock.runFor(31000);await ready(p);assert.equal(await toggle.getAttribute('aria-expanded'),'true','自动刷新后仍展开');
 // 展开后点圆点不收起；点标题这一行右侧（比例图例那里）收起。
 const dot=await dotCenter(p,7*12);await p.mouse.click(dot.x,dot.y);assert.equal(await toggle.getAttribute('aria-expanded'),'true');
 const head=await p.locator('.ut-dots-head').boundingBox();await p.mouse.click(head.x+head.width-6,head.y+head.height/2);
 assert.equal(await p.locator('.ut-dot-grid').isVisible(),false);await noNote('再收起后');
 assert.ok((await p.locator('.ut-dots').boundingBox()).height<90,'再收起后又只占一行');
 assert.equal(await noOverflow(p),true);
});

test('手机的默认状态：使用热力图一打开就展开并画好圆点；全天时间轴收起（标题旁不再写“N 段使用”），点它、或从时间条的说明里点“在时间轴中查看”才展开',async t=>{
 const p=await fixture(t,390,{hasTouch:true,isMobile:true},'minutes',PHONE);
 assert.deepEqual(await folds(p),['true','true','false','false','false']);
 assert.equal(await p.locator('.ut-dot-grid').isVisible(),true);assert.equal(await p.locator('.ut-dot-grid > .ut-dot').count(),288,'不用点开就画好');
 assert.equal(await p.locator('.ut-dots-summary').isVisible(),false);assert.equal(await p.locator('.ut-dots-share-value').isVisible(),true);
 // 收起的三张（每小时、应用、全天时间轴）标题旁都不写说明；“N 段使用”仍写在全天时间轴里面的筛选行，展开才看得到。
 for(const card of ['hours','apps','detail']){const note=p.locator('.ut-'+card+' .ut-fold-summary');assert.equal(await note.isVisible(),false,card);assert.equal(await note.textContent(),'',card+'：收起时标题旁不写说明');}
 assert.equal(await p.locator('.ut-entries').isVisible(),false);assert.equal(await p.locator('.ut-count').isVisible(),false);assert.match(await p.locator('.ut-count').textContent(),/^\d+ 段使用$/);
 assert.ok((await p.locator('.ut-detail').boundingBox()).height<90,'全天时间轴只占一行');
 await p.clock.runFor(31000);await ready(p);assert.deepEqual(await folds(p),['true','true','false','false','false'],'自动刷新后保持');
 // 点一个圆点：下面写出那 5 分钟；全天时间轴不自己弹开（页面不跳）。
 await p.locator('.ut-dot-grid > .ut-dot').nth(8*12).click();
 assert.equal(await p.locator('.ut-dots-info-time').textContent(),'08:00–08:05');assert.deepEqual(await folds(p,['dots','detail']),['true','false']);
 // 点“全天时间轴”这张卡片：展开，看到的就是刚才选中的那一小时。
 const card=await p.locator('.ut-detail').boundingBox();await p.mouse.click(card.x+card.width-12,card.y+card.height/2);
 assert.deepEqual(await folds(p,['detail']),['true']);assert.equal(await p.locator('.ut-detail-title').textContent(),'08:00–09:00 时间轴');assert.equal(await p.locator('.ut-entries').isVisible(),true);
 assert.equal(await p.locator('.ut-count').isVisible(),true,'展开后筛选行里照旧写条数');assert.match(await p.locator('.ut-count').textContent(),/^\d+ 段使用$/);
 // 再收起：从时间条的说明里点“在时间轴中查看”也会展开。
 await p.locator('.ut-detail .ut-fold-toggle').click();assert.deepEqual(await folds(p,['detail']),['false']);
 const ribbon=await p.locator('.ut-ribbon').boundingBox();await p.mouse.click(ribbon.x+ribbon.width*(9/24),ribbon.y+ribbon.height/2);
 await p.locator('.ut-inspect-go').click();
 assert.deepEqual(await folds(p,['detail']),['true']);assert.equal(await p.locator('.ut-detail-title').textContent(),'全天时间轴');
 assert.ok(await noOverflow(p));
 // 手机端页面确实用的是这一组默认值。
 assert.match(fs.readFileSync(path.join(root,'mobile/www/js/usage-workspace.js'),'utf8'),/\{ foldCards: true, openDots: true, foldDetail: true \}/);
 assert.match(fs.readFileSync(path.join(root,'scripts/usage-workspace.js'),'utf8'),/\{ foldCards: false \}/);
});

test('使用热力图：一天 288 个点，几秒钟的使用也看得见；颜色按用量分档、每 6 小时换色；没有记录、尚未到来分开画',async t=>{
 const p=await fixture(t,1250);await replace(p,sporadicPhone);await openDots(p);
 const dots=await dotState(p),index=(h,m)=>h*12+m/5;
 assert.equal(dots.length,288);assert.equal(await p.locator('.ut-dot-grid').evaluate(node=>node.style.getPropertyValue('--ut-columns')),'24');
 assert.deepEqual([index(7,0),index(7,30),index(9,0),index(10,0),index(8,0)].map(i=>dots[i].level),['1','2','3','4','0'],'20 秒、90 秒、3 分、5 分、锁屏');
 assert.equal(dots[index(8,0)].kind,'','锁屏是“没在用”，不是没有记录');
 assert.ok(dots.slice(index(12,5)).every(dot=>dot.kind==='future'&&dot.level==='0'),'12 点以后尚未到来');
 assert.equal(dots[index(12,0)].now,true,'标出现在');
 assert.deepEqual([index(0,0),index(7,0),index(13,0),index(19,0)].map(i=>dots[i].band),['a','b','a','b']);
 // 用量四档对应四种深浅，没用的点最淡（只看颜色是否不同，不依赖具体色值）。
 const colors=await p.evaluate(()=>{const pick=level=>getComputedStyle(document.querySelector('.ut-dot-grid > .ut-dot[data-band="b"][data-level="'+level+'"]')).backgroundColor;return ['0','1','2','4'].map(pick);});
 assert.equal(new Set(colors).size,4,colors.join(' | '));
 assert.equal(await p.locator('.ut-dots-share-value').textContent(),'1%');assert.equal(await p.locator('.ut-dots-share-label').textContent(),'亮屏占比');
 assert.equal(await p.locator('.ut-dots-info').isVisible(),false,'没选圆点时只留占比');
 assert.equal(await noOverflow(p),true);
 // 内屏、外屏宽度：点阵不出界；外屏时占比与明细在点阵下方，点不同圆点时点阵不上下移动。
 for(const width of [840,390]){await p.setViewportSize({width,height:950});assert.equal(await noOverflow(p),true,width+' 宽');}
 const [side,grid]=await Promise.all([p.locator('.ut-dots-side').boundingBox(),p.locator('.ut-dot-grid').boundingBox()]);assert.ok(side.y>=grid.y+grid.height,'外屏：明细在点阵下方');
 assert.ok(grid.width/24>=12,'外屏每列至少 12px，手指点得中');
 const tops=[];for(const index of [7*12,10*12,8*12]){const at=await dotCenter(p,index);await p.mouse.click(at.x,at.y);tops.push((await p.locator('.ut-dot-grid').boundingBox()).y);}
 assert.equal(new Set(tops.map(Math.round)).size,1,'点不同圆点（明细一行、两行、没有应用）点阵位置不变：'+tops);
});

test('点阵：指向显示那 5 分钟，点一下选中并在下方看那一小时，再点取消；方向键逐个查看；按应用筛选只算那个应用',async t=>{
 const p=await fixture(t,1250);await replace(p,sporadicPhone);await openDots(p);
 const first=await dotCenter(p,7*12);await p.mouse.move(first.x,first.y);
 assert.equal(await p.locator('.ut-tooltip').isVisible(),true);assert.match(await p.locator('.ut-tooltip').textContent(),/07:00–07:05亮屏 20 秒微信 20 秒/);
 // 点与点之间的空隙也算：往旁边偏一点仍是同一个点。
 await p.mouse.click(first.x+4,first.y+3);
 assert.deepEqual([await p.locator('.ut-dots-info-time').textContent(),await p.locator('.ut-dots-info-text').textContent()],['07:00–07:05','亮屏 20 秒']);
 assert.equal(await p.locator('.ut-dots-app').count(),1);assert.match(await p.locator('.ut-dots-app').textContent(),/微信20 秒/);
 assert.equal((await dotState(p))[7*12].selected,true);
 assert.equal(await p.locator('.ut-detail-title').textContent(),'07:00–08:00 时间轴','下方切到那一小时');
 assert.equal(await p.locator('.ut-hour[aria-pressed="true"]').getAttribute('data-index'),'7');
 assert.equal(await p.locator('.ut-dot-column').count(),1);
 // 选中那一列的底色看得清：不透明度至少 0.1。
 const band=await p.locator('.ut-dot-column').evaluate(node=>{const c=getComputedStyle(node).backgroundColor,m=c.match(/[\d.]+/g).map(Number);return m.length>3?m[3]:1;});
 assert.ok(band>=.1,'选中列底色 '+band);
 await p.mouse.click(first.x,first.y);
 assert.equal(await p.locator('.ut-dots-info').isVisible(),false);assert.equal(await p.locator('.ut-detail-title').textContent(),'全天时间轴');assert.equal(await p.locator('.ut-dot-column').count(),0);
 // 选别的小时柱子：原来选中的点取消，点阵标出那一小时。
 await p.mouse.click(first.x,first.y);await openFold(p,'hours');await p.locator('.ut-hour').nth(9).click();
 assert.equal((await dotState(p)).some(dot=>dot.selected),false);assert.equal(await p.locator('.ut-dots-info').isVisible(),false);assert.equal(await p.locator('.ut-dot-column').count(),1);
 // 键盘：Home 到第一个点，方向键右移一小时、下移 5 分钟，回车选中。
 await p.locator('.ut-dot-grid').focus();await p.keyboard.press('Home');await p.keyboard.press('ArrowRight');await p.keyboard.press('ArrowDown');
 assert.match(await p.locator('.ut-tooltip').textContent(),/^01:05–01:10/);
 await p.keyboard.press('Enter');assert.equal(await p.locator('.ut-dots-info-time').textContent(),'01:05–01:10');assert.equal(await p.locator('.ut-detail-title').textContent(),'01:00–02:00 时间轴');
 await p.keyboard.press('Enter');assert.equal(await p.locator('.ut-dots-info').isVisible(),false);
 // 尚未到来的点：只显示说明，不切小时。
 const future=await dotCenter(p,15*12);await p.mouse.click(future.x,future.y);
 assert.equal(await p.locator('.ut-dots-info-text').textContent(),'尚未到来');assert.equal(await p.locator('.ut-detail-title').textContent(),'全天时间轴');
 await p.mouse.click(future.x,future.y);
 // 按应用筛选（点应用排行里的“哔哩哔哩”）：点阵与占比只算这个应用。
 await openFold(p,'apps');await p.locator('.ut-app',{hasText:'哔哩哔哩'}).click();
 const filtered=await dotState(p);assert.deepEqual([filtered[10*12].level,filtered[7*12].level,filtered[9*12].level],['4','0','0'],'10:00 那格哔哩哔哩用了 4 分');
 assert.equal(await p.locator('.ut-dots-share-label').textContent(),'这个应用的占比');assert.equal(await p.locator('.ut-dots-share-value').textContent(),'<1%');
});

test('点阵：电脑上写“活跃”，没有记录的时段画虚圈；整天没有记录时不显示点阵；夏令时那天 25 列',async t=>{
 const p=await fixture(t,1250);await openDots(p);
 const dots=await dotState(p);
 assert.ok(dots.slice(0,96).every(dot=>dot.kind==='unknown'),'08:00 以前没有记录');assert.ok(dots.slice(96,144).every(dot=>dot.level==='4'));
 assert.equal(await p.locator('.ut-dots-share-label').textContent(),'使用占比');
 const before=await dotCenter(p,3*12);await p.mouse.move(before.x,before.y);assert.match(await p.locator('.ut-tooltip').textContent(),/03:00–03:05没有记录/);
 await replace(p,()=>({devices:()=>[{id:'west',name:'西海岸',timeZone:'America/Los_Angeles'}],query:async args=>{const zone='America/Los_Angeles';if(args.date!=='2025-11-02')return {timeZone:zone,segments:[]};const begin=Date.parse('2025-11-02T07:00:00Z');return {timeZone:zone,segments:[{start:begin+90*60000,end:begin+92*60000,state:'active',appName:'第一次 1 点半'},{start:begin+150*60000,end:begin+150*60000+30000,state:'active',appName:'第二次 1 点半'}]};}}));
 assert.equal(await p.locator('.ut-dots').isVisible(),false,'这天没有任何记录');
 await p.evaluate(()=>{const input=document.querySelector('.ut-date-input');input.value='2025-11-02';input.dispatchEvent(new Event('change'));});await ready(p);
 assert.equal(await p.locator('.ut-dots').isVisible(),true);await openDots(p);
 assert.equal(await p.locator('.ut-dot-grid').evaluate(node=>node.style.getPropertyValue('--ut-columns')),'25');
 assert.ok((await p.locator('.ut-dot-tick').allTextContents()).includes('1·2'),'重复的 1 点单独一列');
 const levels=await dotState(p);assert.deepEqual(levels.filter(dot=>dot.level!=='0').map(dot=>dot.level),['2','1']);
});

// ---------- 时间条缩放与拖动（2.46） ----------
const zoomRange=async p=>{const text=await p.locator('.ut-summary .ut-zoom-note').textContent(),match=text.match(/(\d\d):(\d\d)–(\d\d):(\d\d)/);return match?[+match[1]*60+ +match[2],+match[3]*60+ +match[4]]:null;};
test('全天时间条：滚轮以指针处为中心放大缩小，放大后可拖动、点一下在下面说明那一段；没放大时往下滚照常滚动页面；还原、换日期回到全天',async t=>{
 const p=await fixture(t,1250,{},'slots');
 const ribbon=p.locator('.ut-ribbon');await ribbon.scrollIntoViewIfNeeded();const box=await ribbon.boundingBox(),x=minutes=>box.x+box.width*minutes/1440,y=box.y+box.height/2;
 assert.match(await p.locator('.ut-summary .ut-zoom-note').textContent(),/滚轮缩放/);
 const prevented=deltaY=>ribbon.evaluate((node,deltaY)=>{const rect=node.getBoundingClientRect(),event=new WheelEvent('wheel',{deltaY,bubbles:true,cancelable:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2});node.dispatchEvent(event);return event.defaultPrevented;},deltaY);
 assert.equal(await prevented(120),false,'没放大时往下滚交给页面');
 await p.mouse.move(x(360),y);await p.mouse.wheel(0,-600);
 let range=await zoomRange(p);assert.ok(range&&range[1]-range[0]<600,'放大了：'+range);
 assert.ok(Math.abs((360-range[0])/(range[1]-range[0])-0.25)<0.02,'06:00 仍在指针下：'+range);
 assert.equal(await ribbon.evaluate(node=>node.classList.contains('is-zoomed')),true);
 assert.ok((await p.locator('.ut-ribbon-tick').allTextContents()).every(text=>/^\d\d:\d\d$/.test(text)),'刻度改成钟点');
 assert.equal(await prevented(120),true,'放大后滚轮用于缩小');
 // 拖动：向左拖，看更晚的时间；松手不算点击。
 range=await zoomRange(p);const width=range[1]-range[0];
 await p.mouse.move(x(720),y);await p.mouse.down();await p.mouse.move(box.x+box.width/2-200,y,{steps:5});await p.mouse.up();
 const moved=await zoomRange(p);assert.ok(moved[0]>range[0]+width*0.1,'拖动后看更晚：'+range+' → '+moved);assert.ok(Math.abs((moved[1]-moved[0])-width)<=1,'拖动不改变缩放（显示到分钟，允许 1 分钟取整误差）');
 assert.equal(await p.locator('.ut-entry.is-flash').count(),0,'拖动后松手没有跳转');
 assert.equal(await p.locator('.ut-inspect').isVisible(),false,'拖动后松手不算点击');
 // 不拖动的点击：在时间条下面说明那一段，不跳走。
 await p.mouse.click(box.x+box.width/2,y);assert.equal(await p.locator('.ut-inspect').isVisible(),true);assert.equal(await p.locator('.ut-entry.is-flash').count(),0);
 // 键盘：0 还原，+ 放大，- 缩小。
 await ribbon.focus();await p.keyboard.press('0');assert.equal(await zoomRange(p),null);
 await p.keyboard.press('+');assert.equal((await zoomRange(p)).reduce((a,b)=>b-a),720,'放大一倍');await p.keyboard.press('-');assert.equal(await zoomRange(p),null,'再缩小一倍回到全天');
 await p.keyboard.press('+');await p.locator('.ut-summary .ut-zoom-reset').click();assert.equal(await zoomRange(p),null);
 await p.keyboard.press('+');await p.getByRole('button',{name:'前一天'}).click();await ready(p);await p.getByRole('button',{name:'后一天'}).click();await ready(p);
 assert.equal(await zoomRange(p),null,'换日期后回到全天');
});

test('手机：全天时间条点一下看说明，按住或左右拖动出现放大镜，竖着滑照常滚动；双指不再缩放；细时间条仍可缩放，换一小时回到完整范围',async t=>{
 const p=await fixture(t,390,{hasTouch:true,isMobile:true},'slots',{foldCards:true});
 const ribbon=p.locator('.ut-ribbon');await ribbon.scrollIntoViewIfNeeded();
 assert.match(await p.locator('.ut-summary .ut-zoom-note').textContent(),/点一下查看，按住左右拖动可放大/);
 const touch=(steps)=>ribbon.evaluate((node,steps)=>{const rect=node.getBoundingClientRect(),y=rect.top+rect.height/2;for(const [type,id,fraction,dy=0] of steps)node.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',isPrimary:id===1,bubbles:true,cancelable:true,clientX:rect.left+rect.width*fraction,clientY:y+dy,buttons:type==='pointerup'?0:1}));},steps);
 // 双指张开：手机上不再缩放（改用按住出现的放大镜）。
 await touch([['pointerdown',1,.4],['pointerdown',2,.6],['pointermove',1,.3],['pointermove',2,.7],['pointerup',1,.3],['pointerup',2,.7]]);
 assert.equal(await zoomRange(p),null,'双指不缩放');assert.equal(await p.locator('.ut-loupe').isVisible(),false);
 // 按住约 0.35 秒：出现放大镜并跟着手指；松手后收起，下面留着手指停下处那一段的说明。
 await touch([['pointerdown',1,.25]]);await p.clock.runFor(400);
 assert.equal(await p.locator('.ut-loupe').isVisible(),true,'按住出现放大镜');assert.match(await p.locator('.ut-loupe-label').textContent(),/^06:0\d · /);
 await touch([['pointermove',1,.375]]);assert.match(await p.locator('.ut-loupe-label').textContent(),/^09:0\d · /,'放大镜跟着手指');
 assert.match(await p.locator('.ut-loupe-edges').textContent(),/^08:3\d09:3\d$/,'放大镜里是前后一小时');
 await touch([['pointerup',1,.375]]);
 assert.equal(await p.locator('.ut-loupe').isVisible(),false,'松手收起放大镜');
 assert.equal(await p.locator('.ut-inspect').isVisible(),true);assert.match(await p.locator('.ut-inspect-time').textContent(),/^0[89]:\d\d–09:\d\d$/,'说明手指停下处那一段');
 assert.equal(await p.locator('.ut-entry.is-flash').count(),0,'不跳走');
 // 直接左右拖动也出现放大镜；竖着滑交给页面滚动，不出放大镜。
 await touch([['pointerdown',1,.5],['pointermove',1,.53]]);assert.equal(await p.locator('.ut-loupe').isVisible(),true,'左右拖动出现放大镜');await touch([['pointerup',1,.53]]);
 await touch([['pointerdown',1,.5],['pointermove',1,.505,30]]);await p.clock.runFor(400);assert.equal(await p.locator('.ut-loupe').isVisible(),false,'竖着滑不出放大镜');await touch([['pointercancel',1,.505,30]]);
 // 轻点：说明手指附近那一整段使用，不跳走。
 await p.locator('.ut-inspect-close').click();await p.clock.runFor(600);
 const box=await ribbon.boundingBox();await p.touchscreen.tap(box.x+box.width*9/24,box.y+box.height/2);
 assert.equal(await p.locator('.ut-inspect').isVisible(),true,'轻点出说明');assert.match(await p.locator('.ut-inspect-time').textContent(),/^05:10–现在$/);assert.equal(await p.locator('.ut-entry.is-flash').count(),0);
 assert.equal(await noOverflow(p),true,'说明面板不溢出');
 // 细时间条：选中一小时后缩放（滚轮），换一小时回到完整范围；手指两指张开不缩放。
 await openFold(p,'hours');await p.locator('.ut-hour').nth(9).click();const strip=p.locator('.ut-strip');await strip.scrollIntoViewIfNeeded();
 assert.equal(await p.locator('.ut-strip-zoom').isVisible(),false);
 await strip.evaluate(node=>{const rect=node.getBoundingClientRect();for(let i=0;i<3;i++)node.dispatchEvent(new WheelEvent('wheel',{deltaY:-200,bubbles:true,cancelable:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));});
 assert.match(await p.locator('.ut-strip-zoom').textContent(),/已放大 09:\d\d–09:\d\d还原/);
 assert.ok((await p.locator('.ut-strip-ticks span').allTextContents()).every(text=>/^09:\d\d$/.test(text)));
 await p.locator('.ut-detail-nav').getByRole('button',{name:'下一小时'}).click();
 assert.equal(await p.locator('.ut-strip-zoom').isVisible(),false,'换一小时回到完整范围');
 assert.deepEqual(await p.locator('.ut-strip-ticks span').allTextContents(),['10:00','10:15','10:30','10:45','11:00']);
 assert.equal(await noOverflow(p),true);
});

test('日期在按钮里上下居中；选中一小时后标题、“‹ ›”和“全天”一行放下，“时间轴 / 明细”在筛选行',async t=>{
 for(const width of [390,1250]){
  const p=await fixture(t,width);
  const middle=async locator=>{const b=await locator.boundingBox();return b.y+b.height/2;};
  assert.ok(Math.abs(await middle(p.locator('.ut-date-main'))-await middle(p.locator('.ut-datebar > .ut-step').first()))<=3,'日期与左右箭头对齐（宽度 '+width+'）');
  assert.equal(await p.locator('.ut-filters .ut-mode').count(),1,'看法切换在筛选行');
  await openFold(p,'hours');await p.locator('.ut-hour').nth(9).click();
  const title=await p.locator('.ut-detail-title').boundingBox(),chip=await p.locator('.ut-detail-head > .ut-chip').boundingBox(),later=await p.getByRole('button',{name:'下一小时'}).boundingBox();
  assert.ok(Math.abs((title.y+title.height/2)-(chip.y+chip.height/2))<=4&&Math.abs((later.y+later.height/2)-(chip.y+chip.height/2))<=4,'一行放下（宽度 '+width+'）');
  // 从左到右：收起的小箭头、标题、上一小时、下一小时、全天；标题没有被挤成省略号。
  const chevron=await p.locator('.ut-detail .ut-fold-chevron').boundingBox(),earlier=await p.getByRole('button',{name:'上一小时'}).boundingBox();
  assert.ok(chevron.x<title.x&&title.x+title.width<=earlier.x+1&&earlier.x<later.x&&later.x+later.width<=chip.x+1,'标题行的顺序（宽度 '+width+'）');
  assert.equal(await p.locator('.ut-detail-title').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,'标题完整显示（宽度 '+width+'）');
  assert.equal(await p.locator('.ut-detail-title').textContent(),'09:00–10:00 时间轴');
  assert.ok(await noOverflow(p));
 }
});

test('每小时、应用（手机默认收起）：收起时整张卡片都能点开，展开后点标题这一行收起；30 秒自动刷新后保持展开',async t=>{
 const p=await fixture(t,390,{},'minutes',{foldCards:true});
 assert.equal(await p.locator('.ut-hour-chart').isVisible(),false);assert.equal(await p.locator('.ut-app-list').isVisible(),false);
 // 收起时标题旁不再写说明（原来写“最多在几点”“某应用等 N 个应用”）：只有小箭头和标题，卡片只占一行。
 for(const [card,name] of [['hours','每小时'],['apps','应用']]){
  const note=p.locator('.ut-'+card+' .ut-fold-summary');assert.equal(await note.isVisible(),false,name+'：收起时标题旁不显示说明');assert.equal(await note.textContent(),'',name+'：收起时标题旁不写说明');
  assert.equal((await p.locator('.ut-'+card+' .ut-fold-toggle').innerText()).replace(/\s+/g,''),'›'+name);assert.ok((await p.locator('.ut-'+card).boundingBox()).height<90,name+'：收起时只占一行');
 }
 assert.deepEqual(await folds(p),['true','false','false','false','true'],'{foldCards:true}：概览和时段明细展开，其余三张收起');
 const state=()=>folds(p,['hours','apps']);
 const card=await p.locator('.ut-apps').boundingBox();await p.mouse.click(card.x+card.width-12,card.y+card.height-8);
 assert.deepEqual(await state(),['false','true'],'点收起的卡片任意处展开');assert.equal(await p.locator('.ut-app-list').isVisible(),true);
 assert.equal(await p.locator('.ut-apps .ut-fold-summary').isVisible(),false,'展开后不显示摘要');
 await p.locator('.ut-hours .ut-fold-toggle').click();assert.deepEqual(await state(),['true','true']);assert.equal(await p.locator('.ut-hour-chart').isVisible(),true);
 await p.locator('.ut-hours .ut-hour').nth(8).click();assert.deepEqual(await state(),['true','true'],'点柱子不会收起卡片');
 await p.clock.runFor(31000);await ready(p);assert.deepEqual(await state(),['true','true'],'自动刷新后保持展开');
 const head=await p.locator('.ut-apps .ut-card-head').boundingBox();await p.mouse.click(head.x+head.width-10,head.y+head.height/2);
 assert.deepEqual(await state(),['true','false'],'点标题这一行收起');assert.equal(await p.locator('.ut-app-list').isVisible(),false);
});

test('电脑：每小时、应用默认展开，点标题这一行可以收起；收起后标题旁不写说明（原来的“最多在几点”“某应用等 N 个应用”已删掉）',async t=>{
 const p=await fixture(t);
 const state=()=>folds(p,['hours','apps']);
 const noNote=async card=>{const note=p.locator('.ut-'+card+' .ut-fold-summary');assert.equal(await note.isVisible(),false,card+'：标题旁不显示说明');assert.equal(await note.textContent(),'',card+'：标题旁不写说明');};
 assert.deepEqual(await state(),['true','true']);
 await p.locator('.ut-apps .ut-fold-toggle').click();assert.deepEqual(await state(),['true','false']);
 assert.equal(await p.locator('.ut-app-list').isVisible(),false);await noNote('apps');
 assert.equal((await p.locator('.ut-apps .ut-fold-toggle').innerText()).replace(/\s+/g,''),'›应用','收起后标题行只有小箭头和标题');
 assert.doesNotMatch(await p.locator('.ut-apps .ut-card-head').innerText(),/代码编辑器|个应用/);
 await p.locator('.ut-hours .ut-fold-toggle').click();assert.deepEqual(await state(),['false','false']);
 assert.equal(await p.locator('.ut-hour-chart').isVisible(),false);await noNote('hours');
 assert.equal((await p.locator('.ut-hours .ut-fold-toggle').innerText()).replace(/\s+/g,''),'›每小时');
 assert.doesNotMatch(await p.locator('.ut-hours .ut-card-head').innerText(),/最多在|\d\d:00/);
 await p.locator('.ut-apps').click();assert.deepEqual(await state(),['false','true'],'收起后点卡片再展开');await noNote('apps');
 await p.locator('.ut-hours').click();assert.deepEqual(await state(),['true','true']);await noNote('hours');
});

// ---------- 五张卡片统一的收起 / 展开 ----------
test('五张卡片同一种写法：标题行是按钮（小箭头 + 标题），aria-expanded 与内容一致；只有概览收起时标题旁写摘要，另外四张不写；电脑默认只收起热力图，手机默认展开概览和热力图、其余收起',async t=>{
 for(const [width,viewOptions,expected] of [[1250,{},['true','false','true','true','true']],[390,{foldCards:true},['true','false','false','false','true']],[390,PHONE,['true','true','false','false','false']]]){
  const p=await fixture(t,width,{},'minutes',viewOptions);
  const shape=await p.locator('.ut-card').evaluateAll(cards=>cards.map(card=>{
   const head=card.querySelector(':scope > .ut-card-head'),toggle=head?.querySelector(':scope > h3.ut-fold-title > button.ut-fold-toggle'),first=node=>node.className.split(' ')[0],style=toggle&&getComputedStyle(toggle),chevron=toggle?.querySelector('.ut-fold-chevron');
   return {fold:card.classList.contains('ut-fold'),leading:head?.firstElementChild?.className,parts:toggle?[...toggle.children].map(first):[],label:toggle?[...toggle.querySelector('.ut-fold-label').children].map(first):[],name:toggle?.querySelector('.ut-fold-name').textContent,
    open:card.classList.contains('is-open'),expanded:toggle?.getAttribute('aria-expanded'),summaryShown:toggle?!toggle.querySelector('.ut-fold-summary').hidden:null,summaryText:toggle?.querySelector('.ut-fold-summary').textContent,chevronHidden:chevron?.getAttribute('aria-hidden'),turned:chevron?getComputedStyle(chevron).transform!=='none':null,
    box:style?[style.display,style.paddingTop,style.paddingLeft,style.columnGap,style.cursor,style.fontWeight,getComputedStyle(chevron).color].join(' '):'',bodyShown:[...card.children].filter(node=>node!==head).some(node=>node.getClientRects().length>0)};
  }));
  assert.deepEqual(shape.map(card=>card.name),['活跃使用','使用热力图','每小时','应用','全天时间轴'],'五张卡片的顺序和标题');
  for(const card of shape){
   assert.equal(card.fold,true,card.name);assert.equal(card.leading,'ut-fold-title',card.name+'：标题按钮排在标题行最前');
   assert.deepEqual(card.parts,['ut-fold-chevron','ut-fold-label'],card.name);assert.deepEqual(card.label,['ut-fold-name','ut-fold-summary'],card.name);
   assert.equal(String(card.open),card.expanded,card.name+'：aria-expanded 与卡片状态一致');assert.equal(card.bodyShown,card.open,card.name+'：内容只在展开时显示');
   // 标题旁的说明：结构五张一样（都有那个位置），但只有概览那一张用它，而且只在收起时显示；另外四张始终隐藏、没有文字。
   if(card===shape[0])assert.equal(card.summaryShown,!card.open,card.name+'：摘要只在收起时显示');
   else{assert.equal(card.summaryShown,false,card.name+'：标题旁不显示说明（不论收起还是展开）');assert.equal(card.summaryText,'',card.name+'：标题旁不写说明');}
   assert.equal(card.chevronHidden,'true');assert.equal(card.turned,card.open,card.name+'：展开时小箭头转向下');
   assert.equal(card.box,shape[0].box,card.name+'：标题按钮的样式与其余卡片相同');
  }
  assert.deepEqual(shape.map(card=>card.expanded),expected,'宽度 '+width+' 的默认状态');
  // 全部收起再看一遍：只有概览写摘要（当天时长 · 本周日均）；全部展开后五张都不显示。
  const notes=()=>p.locator('.ut-card .ut-fold-summary').evaluateAll(nodes=>nodes.map(node=>[!node.hidden&&node.getClientRects().length>0,node.textContent]));
  for(const name of ['summary','dots','hours','apps','detail']){const toggle=p.locator('.ut-'+name+' .ut-fold-toggle');if(await toggle.getAttribute('aria-expanded')==='true')await toggle.click();}
  assert.deepEqual(await folds(p),['false','false','false','false','false']);
  const total=await p.locator('.ut-hero-value').textContent();
  assert.deepEqual(await notes(),[[true,total+' · 本周日均 '+total],[false,''],[false,''],[false,''],[false,'']],'全部收起：只有概览写摘要');
  for(const name of ['summary','dots','hours','apps','detail'])await openFold(p,name);
  assert.deepEqual(await notes(),[[false,total+' · 本周日均 '+total],[false,''],[false,''],[false,''],[false,'']],'全部展开：都不显示');
  // 原有的类名仍在（概览的标题、明细的标题、热力图的按钮与摘要）。
  assert.equal(await p.locator('.ut-summary .ut-fold-name.ut-hero-label').count(),1);assert.equal(await p.locator('.ut-detail .ut-fold-name.ut-detail-title').count(),1);
  assert.equal(await p.locator('.ut-dots .ut-fold-toggle.ut-dots-toggle').count(),1);assert.equal(await p.locator('.ut-dots .ut-fold-summary.ut-dots-summary').count(),1);
  assert.ok(await noOverflow(p));
 }
});

test('概览和时段明细也能收起：点标题这一行收起，概览的标题旁写摘要（当天时长 · 本周日均），时段明细的标题旁不写；收起时整张卡片都能点开；自动刷新、换日期后保持；键盘可用',async t=>{
 for(const [width,viewOptions] of [[1250,{}],[390,{foldCards:true}]]){
  const p=await fixture(t,width,{},'slots',viewOptions),state=()=>folds(p,['summary','detail']);
  const line=p.locator('.ut-summary .ut-fold-summary'),note=p.locator('.ut-detail .ut-fold-summary'),noNote=async when=>{assert.equal(await note.isVisible(),false,when+'：时段明细的标题旁不显示说明');assert.equal(await note.textContent(),'',when+'：时段明细的标题旁不写说明');};
  assert.deepEqual(await state(),['true','true'],'两张都默认展开（宽度 '+width+'）');
  const countText=await p.locator('.ut-count').textContent();assert.match(countText,/^\d+ 段使用$/);await noNote('展开时');
  // 概览：点标题按钮收起，标题旁写“当天时长 · 那句对比”。这一周只有今天有记录，日均就是今天；上周没有记录，不写比较。
  await p.locator('.ut-summary .ut-fold-toggle').click();
  assert.deepEqual(await state(),['false','true']);
  for(const part of ['.ut-hero-value','.ut-week','.ut-ribbon'])assert.equal(await p.locator(part).isVisible(),false,part+' 收起后不显示');
  assert.equal(await line.isVisible(),true);assert.equal(await line.textContent(),'11 小时 40 分 · 本周日均 11 小时 40 分');
  assert.ok((await p.locator('.ut-summary').boundingBox()).height<90,'收起时只占一行');
  // 时段明细：点标题这一行右边的空白处收起；标题旁不再写“N 段使用”（条数还在里面的筛选行，展开才看得到）。
  const head=await p.locator('.ut-detail .ut-card-head').boundingBox();await p.mouse.click(head.x+head.width-10,head.y+head.height/2);
  assert.deepEqual(await state(),['false','false']);assert.equal(await p.locator('.ut-entries').isVisible(),false);assert.equal(await p.locator('.ut-filters').isVisible(),false);
  assert.equal(await p.locator('.ut-detail-title').textContent(),'全天时间轴');await noNote('收起时');
  assert.equal((await p.locator('.ut-detail .ut-fold-toggle').innerText()).replace(/\s+/g,''),'›全天时间轴','收起后标题行只有小箭头和标题');
  assert.equal(await p.locator('.ut-count').isVisible(),false);assert.equal(await p.locator('.ut-count').textContent(),countText,'条数照旧算出来，只是不写到标题旁');
  assert.ok((await p.locator('.ut-detail').boundingBox()).height<90);
  // 30 秒自动刷新、换日期后仍收起；概览的摘要跟着那一天变（前一天是上周六，那一周没有记录：只写时长，不写日均），时段明细照旧不写。
  await p.clock.runFor(31000);await ready(p);assert.deepEqual(await state(),['false','false'],'自动刷新后保持收起');
  assert.equal(await line.textContent(),'11 小时 40 分 · 本周日均 11 小时 40 分');await noNote('自动刷新后');
  await p.getByRole('button',{name:'前一天'}).click();await ready(p);assert.deepEqual(await state(),['false','false'],'换日期后保持收起');
  assert.equal(await line.textContent(),'0 分');await noNote('换到没有使用的一天');assert.equal(await p.locator('.ut-count').textContent(),'');
  await p.getByRole('button',{name:'后一天'}).click();await ready(p);assert.equal(await line.textContent(),'11 小时 40 分 · 本周日均 11 小时 40 分');await noNote('换回来');assert.equal(await p.locator('.ut-count').textContent(),countText);
  // 收起时整张卡片都能点开：点卡片右下角；展开后全天时间条照常画出，摘要收起。
  const card=await p.locator('.ut-summary').boundingBox();await p.mouse.click(card.x+card.width-12,card.y+card.height-6);
  assert.deepEqual(await state(),['true','false']);assert.equal(await p.locator('.ut-week').isVisible(),true);assert.ok(await p.locator('.ut-ribbon-run').count()>0);
  assert.equal(await p.locator('.ut-summary .ut-fold-summary').isVisible(),false,'展开后不显示摘要');
  // 键盘：焦点在标题按钮上，回车展开、空格收起。
  await p.locator('.ut-detail .ut-fold-toggle').focus();await p.keyboard.press('Enter');
  assert.deepEqual(await state(),['true','true']);assert.equal(await p.locator('.ut-entries').isVisible(),true);
  await p.keyboard.press('Space');assert.deepEqual(await state(),['true','false']);await p.keyboard.press('Space');assert.deepEqual(await state(),['true','true']);
  assert.ok(await noOverflow(p),'宽度 '+width+' 不出现横向溢出');
 }
});

test('时段明细收起时：点每小时的柱子、“在时间轴中查看”会自动展开，点热力图的圆点不展开；标题行里的“上一小时 / 下一小时 / 全天”照常工作，不会把卡片收起',async t=>{
 const p=await fixture(t,1250,{},'slots'),expanded=()=>p.locator('.ut-detail .ut-fold-toggle').getAttribute('aria-expanded'),title=()=>p.locator('.ut-detail-title').textContent();
 const note=p.locator('.ut-detail .ut-fold-summary'),count=()=>p.locator('.ut-count').textContent(),dayCount=await count();assert.equal(dayCount,'140 段使用');
 await p.locator('.ut-hour').nth(9).click();assert.equal(await title(),'09:00–10:00 时间轴');
 await p.getByRole('button',{name:'下一小时'}).click();assert.equal(await expanded(),'true','点“下一小时”不收起');assert.equal(await title(),'10:00–11:00 时间轴');
 await p.getByRole('button',{name:'上一小时'}).click();assert.equal(await expanded(),'true');assert.equal(await title(),'09:00–10:00 时间轴');
 // 第 0 小时：“上一小时”是禁用的，点它也不收起。
 await p.locator('.ut-hour').nth(0).click();const off=await p.getByRole('button',{name:'上一小时'}).boundingBox();await p.mouse.click(off.x+off.width/2,off.y+off.height/2);
 assert.equal(await expanded(),'true','点禁用的按钮不收起');assert.equal(await title(),'00:00–01:00 时间轴');
 await p.getByRole('button',{name:'全天',exact:true}).click();assert.equal(await expanded(),'true','点“全天”不收起');assert.equal(await title(),'全天时间轴');
 // 收起后点柱子：自动展开，并切到那一小时。
 await p.locator('.ut-detail .ut-fold-toggle').click();assert.equal(await expanded(),'false');
 await p.locator('.ut-hour').nth(8).click();assert.equal(await expanded(),'true','点柱子时自动展开');assert.equal(await title(),'08:00–09:00 时间轴');assert.ok(await p.locator('.ut-entry').count()>0);
 // 收起后点热力图的圆点：不展开，但标题跟着所选小时变。标题旁不再写“N 段使用”；条数在里面的筛选行（收起时看不到），照旧跟着所选小时算。
 await p.locator('.ut-detail .ut-fold-toggle').click();await openFold(p,'dots');const dot=await dotCenter(p,9*12);await p.mouse.click(dot.x,dot.y);
 assert.equal(await expanded(),'false','点圆点不展开');assert.equal(await title(),'09:00–10:00 时间轴');
 assert.equal(await note.isVisible(),false);assert.equal(await note.textContent(),'','收起时标题旁不写说明');
 assert.equal(await p.locator('.ut-count').isVisible(),false);assert.equal(await count(),'12 段使用','条数换成那一小时的（全天是 '+dayCount+'）');
 // “在时间轴中查看”：展开并跳到那一段。
 const strip=p.locator('.ut-ribbon');await strip.scrollIntoViewIfNeeded();const box=await strip.boundingBox();await p.mouse.click(box.x+box.width*(4*60+15)/1440,box.y+box.height/2);
 await p.locator('.ut-inspect-go').click();
 assert.equal(await expanded(),'true','“在时间轴中查看”时自动展开');assert.equal(await p.locator('.ut-entry.is-flash').getAttribute('data-kind'),'idle');
});

test('概览收起时的摘要：当天时长 · 本周日均和与上周的比较；按应用筛选时写“只看某应用”；没有记录时写“暂无记录”。展开时内容淡入，系统减弱动态效果时不播',async t=>{
 const p=await fixture(t,1250,{},'minutes',{},WEDNESDAY);await replace(p,weekAdapter);await deltaIs(p,WEEK_DELTA);
 const line=()=>p.locator('.ut-summary .ut-fold-summary').textContent();
 await p.locator('.ut-summary .ut-fold-toggle').click();
 assert.equal(await line(),'1 小时 · '+WEEK_DELTA,'当天时长，后面接大数字旁的那一句');
 await p.locator('.ut-app[data-app-key=editor]').click();assert.equal(await line(),'只看 编辑器 · 1 小时','筛选时不写对比，写明只看哪个应用');
 await p.locator('.ut-app[data-app-key=editor]').click();assert.equal(await line(),'1 小时 · '+WEEK_DELTA);
 // 展开：卡片带上淡入的类名，内容用 ut-fold-in 动画；动画结束后类名去掉。再收起、展开一次仍会播。
 const unfold=()=>p.evaluate(()=>{const card=document.querySelector('.ut-summary');card.querySelector('.ut-fold-toggle').click();return {open:card.classList.contains('is-open'),flag:card.classList.contains('is-unfolding'),animation:getComputedStyle(card.querySelector('.ut-summary-main')).animationName,head:getComputedStyle(card.querySelector('.ut-fold-title')).animationName};});
 assert.deepEqual(await unfold(),{open:true,flag:true,animation:'ut-fold-in',head:'none'});
 await p.waitForFunction(()=>!document.querySelector('.ut-summary').classList.contains('is-unfolding'));
 assert.deepEqual(await unfold(),{open:false,flag:false,animation:'none',head:'none'},'收起时不播');assert.equal((await unfold()).flag,true);
 // 新的一天刚开始、还没有任何记录：概览的摘要写“暂无记录”（不接日均那一句）；时段明细的标题旁照旧不写。
 await p.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));await p.evaluate(()=>controller.refresh());await ready(p);
 assert.equal(await p.locator('.ut-date-main').textContent(),'10月8日 周四');assert.equal(await p.locator('.ut-hero-value').textContent(),'暂无记录');
 assert.equal(await line(),'暂无记录');assert.equal(await p.locator('.ut-detail .ut-fold-summary').textContent(),'');
 // 展开着的卡片里，大数字旁那一句照写：这一周前几天有记录（周三已经过完，整天和上周三比，仍是少 1 小时）。
 // 今天（周四）还没有记录、没参加比较，提示里不说“今天只算到现在这个时刻”。
 assert.deepEqual(await deltaState(p),{text:WEEK_DELTA,hidden:false,direction:'down',title:'这一周有记录的 3 天的平均；和前一周相同的 1 天相比'});
 // 系统“减弱动态效果”：不淡入。
 const calm=await fixture(t,1250,{reducedMotion:'reduce'});
 assert.equal(await calm.evaluate(()=>{const card=document.querySelector('.ut-summary'),toggle=card.querySelector('.ut-fold-toggle');toggle.click();toggle.click();return card.classList.contains('is-open')&&getComputedStyle(card.querySelector('.ut-summary-main')).animationName;}),'none');
});

test('收起时标题旁的说明：使用热力图、每小时、应用、全天时间轴四张始终不写（隐藏、没有文字），换日期、选小时、换看法、筛选、刷新之后都一样；概览写“当天时长 · 大数字旁那一句”，跟着日期和筛选变，窄屏放不下时换行、不截断',async t=>{
 for(const [width,viewOptions,opened] of [[1250,{},['true','false','true','true','true']],[390,PHONE,['true','true','false','false','false']]]){
  const p=await fixture(t,width,{},'minutes',viewOptions,WEDNESDAY),where='（宽度 '+width+'）';
  await p.clock.setFixedTime(new Date(WEDNESDAY));await replace(p,usageWeeks,THREE_WEEKS,viewOptions);await deltaIs(p,THREE_WEEKS_DELTA);
  const names={summary:'活跃使用',dots:'使用热力图',hours:'每小时',apps:'应用',detail:'全天时间轴'},others=['dots','hours','apps','detail'],today='2 小时 30 分 · '+THREE_WEEKS_DELTA;
  const notes=()=>p.evaluate(names=>Object.keys(names).map(card=>{const node=document.querySelector('.ut-'+card+' .ut-fold-summary');return {card,shown:!node.hidden&&node.getClientRects().length>0,text:node.textContent};}),names);
  // 另外四张：不论收起还是展开，标题旁的说明都隐藏、没有文字；返回概览那一张的。
  const quiet=async when=>{const list=await notes();assert.deepEqual(list.slice(1),others.map(card=>({card,shown:false,text:''})),when+where+'：四张卡片的标题旁都不写说明');return list[0];};
  const lineIs=async(text,when)=>{await p.waitForFunction(text=>document.querySelector('.ut-summary .ut-fold-summary').textContent===text,text);assert.deepEqual(await quiet(when),{card:'summary',shown:true,text},when+where);};
  const collapse=async cards=>{for(const card of cards){const toggle=p.locator('.ut-'+card+' .ut-fold-toggle');if(await toggle.getAttribute('aria-expanded')==='true')await toggle.click();}};
  const goTo=async date=>{await p.evaluate(date=>{const input=document.querySelector('.ut-date-input');input.value=date;input.dispatchEvent(new Event('change'));},date);await ready(p);};
  // 默认状态：概览展开着，摘要已经备好但不显示。
  assert.deepEqual(await folds(p),opened);assert.deepEqual(await quiet('默认状态'),{card:'summary',shown:false,text:today});
  // 五张全部收起：只有概览写摘要；另外四张的标题行只有小箭头和标题，各占一行。
  await collapse(Object.keys(names));assert.deepEqual(await folds(p),['false','false','false','false','false']);
  await lineIs(today,'全部收起');
  for(const card of others){
   assert.equal((await p.locator('.ut-'+card+' .ut-fold-toggle').innerText()).replace(/\s+/g,''),'›'+names[card],names[card]+where+'：标题行只有小箭头和标题');
   assert.ok((await p.locator('.ut-'+card).boundingBox()).height<90,names[card]+where+'：收起时只占一行');
  }
  // 概览的摘要比原来长（多了日均和比较）：放不下时换行，不截断，不撑出卡片。
  const fit=await p.evaluate(()=>{const card=document.querySelector('.ut-summary').getBoundingClientRect(),node=document.querySelector('.ut-summary .ut-fold-summary'),rect=node.getBoundingClientRect(),style=getComputedStyle(node);return {inside:rect.left>=card.left&&rect.right<=card.right&&rect.top>=card.top&&rect.bottom<=card.bottom,whole:node.scrollWidth<=node.clientWidth+1&&style.textOverflow!=='ellipsis'&&style.overflow==='visible',height:card.height};});
  assert.deepEqual([fit.inside,fit.whole],[true,true],'概览的摘要完整显示在卡片里'+where);assert.ok(fit.height<(width<600?130:90),'概览收起后的高度 '+fit.height+where);assert.ok(await noOverflow(p),'不出现横向溢出'+where);
  // 换日期（卡片仍收起）：概览的摘要跟着变——当天时长在前，后面是那一周的日均和比较；另外四张照旧不写。
  await p.getByRole('button',{name:'前一天'}).click();await ready(p);await lineIs('1 小时 · '+THREE_WEEKS_DELTA,'同一周的前一天');
  await goTo('2026-09-30');await lineIs('7 小时 · 这一周日均 2 小时 25 分 · 比前一周多 1 小时 15 分','上一周');
  await p.getByRole('button',{name:'前一天'}).click();await ready(p);await lineIs('0 分 · 这一周日均 2 小时 25 分 · 比前一周多 1 小时 15 分','那一天没用、那一周有记录');
  await goTo('2026-09-15');await lineIs('0 分','那一周没有记录：只写当天时长');
  await p.locator('.ut-today:not(.ut-return)').click();await ready(p);await lineIs(today,'回到今天');
  await p.evaluate(()=>controller.refresh());await ready(p);await lineIs(today,'刷新之后');assert.deepEqual(await folds(p),['false','false','false','false','false'],'刷新之后保持收起'+where);
  // 展开每小时和全天时间轴，选一小时、换成“明细”：条数写在全天时间轴里面的筛选行，标题旁仍然不写；再收起也一样。
  await openFold(p,'hours');await openFold(p,'detail');await p.locator('.ut-hour').nth(9).click();
  assert.equal(await p.locator('.ut-detail-title').textContent(),'09:00–10:00 时间轴');assert.equal(await p.locator('.ut-count').textContent(),'1 段使用');await quiet('选中一小时');
  await mode(p,'明细');assert.equal(await p.locator('.ut-detail-title').textContent(),'09:00–10:00 明细');assert.equal(await p.locator('.ut-count').textContent(),'1 段 · 1 小时');await quiet('换成明细');
  await collapse(['hours','detail']);await quiet('再收起');
  assert.equal((await p.locator('.ut-detail .ut-fold-toggle').innerText()).replace(/\s+/g,''),'›09:00–10:00明细','全天时间轴收起后只写标题'+where);
  // 按应用筛选：概览的摘要写“只看某应用 · 那个应用的时长”，不接日均那一句；取消后恢复。
  await openFold(p,'apps');await p.locator('.ut-app[data-app-key=editor]').click();await lineIs('只看 编辑器 · 2 小时 30 分','按应用筛选');
  await p.locator('.ut-app[data-app-key=editor]').click();await lineIs(today,'取消筛选');
  // 全部展开：五张的说明都不显示。
  for(const card of Object.keys(names))await openFold(p,card);
  assert.deepEqual(await quiet('全部展开'),{card:'summary',shown:false,text:today});
 }
});

test('切换记录很多时先显示 200 条，可以“再显示”或“全部显示”，30 秒自动刷新后保持已展开的条数；点一行显示完整标题；明细的原始记录同样',async t=>{
 const p=await fixture(t,1250,{},'slots');
 await replace(p,()=>{const start=new Date(2026,9,4,9).getTime(),rows=[];for(let i=0;i<469;i++)rows.push({start:start+i*10000,end:start+(i+1)*10000,state:'active',appName:'浏览器',bundleId:'browser',title:'很长的窗口标题 '+i+' '+'字'.repeat(120)});window.manyRows=rows;return {devices:()=>[{id:'mac',name:'Mac'}],query:()=>({segments:manyRows})};});
 const disclosure=()=>p.locator('.ut-entry-parts').first(),rows=()=>disclosure().locator('ol > li:not(.ut-parts-more)');
 assert.equal(await disclosure().locator('summary').textContent(),'切换记录 469 条');
 await disclosure().locator('summary').click();await p.waitForFunction(()=>document.querySelector('.ut-entry-parts li'));
 assert.equal(await rows().count(),200);assert.match(await disclosure().locator('.ut-parts-more').textContent(),/^还有 269 条未显示/);
 assert.deepEqual(await disclosure().locator('.ut-parts-more button').allTextContents(),['再显示 200 条','全部显示']);
 await disclosure().getByRole('button',{name:'再显示 200 条'}).click();
 assert.equal(await rows().count(),400);assert.deepEqual(await disclosure().locator('.ut-parts-more button').allTextContents(),['再显示 69 条'],'剩下不到一页时只留一个按钮');
 await p.clock.runFor(31000);await ready(p);
 assert.equal(await disclosure().evaluate(node=>node.open),true);assert.equal(await rows().count(),400,'自动刷新后保持已展开的条数');
 await disclosure().getByRole('button',{name:'再显示 69 条'}).click();
 assert.equal(await rows().count(),469,'全部记录都能看到');assert.equal(await disclosure().locator('.ut-parts-more').count(),0);
 // 标题太长时截断；点这一行换行显示完整标题，鼠标停留的提示里也有完整标题。
 const first=rows().first(),text=first.locator('span').nth(1);
 assert.equal(await text.evaluate(node=>getComputedStyle(node).whiteSpace),'nowrap');assert.match(await first.getAttribute('title'),/字{120}$/);
 await first.click();assert.equal(await text.evaluate(node=>getComputedStyle(node).whiteSpace),'normal');
 assert.ok(await noOverflow(p),'展开完整标题后不横向溢出');
 // 明细里的“原始记录”：直接“全部显示”。
 await mode(p,'明细');const parts=p.locator('.ut-session-parts').first();
 assert.equal(await parts.locator('summary').textContent(),'原始记录 469 条');await parts.locator('summary').click();await p.waitForFunction(()=>document.querySelector('.ut-session-parts li'));
 assert.equal(await parts.locator('ol > li:not(.ut-parts-more)').count(),200);
 await parts.getByRole('button',{name:'全部显示'}).click();
 assert.equal(await parts.locator('ol > li:not(.ut-parts-more)').count(),469);assert.equal(await parts.locator('.ut-parts-more').count(),0);
});

test('“回到今天”之后同一位置出现“返回刚才的日期”，两边可以来回切换；窄屏用短写法，刷新按钮始终在第一行',async t=>{
 for(const width of [1250,390]){
  const p=await fixture(t,width,{},'minutes',width<600?{foldCards:true}:{}),date=()=>p.locator('.ut-date-main').textContent();
  const prev=p.locator('.ut-datebar > .ut-step').first(),today=p.locator('.ut-today:not(.ut-return)'),back=p.locator('.ut-return'),refresh=p.locator('.ut-refresh');
  const top=async locator=>Math.round(await locator.evaluate(node=>node.getBoundingClientRect().top+node.getBoundingClientRect().height/2));
  assert.equal(await date(),'10月4日 周日');assert.equal(await today.isHidden(),true);assert.equal(await back.isHidden(),true,'一开始没有返回');
  await prev.click();await ready(p);await prev.click();await ready(p);
  assert.equal(await date(),'10月2日 周五');assert.equal(await today.isVisible(),true);assert.equal(await back.isHidden(),true,'不在今天时只有“回到今天”');
  assert.ok(Math.abs(await top(refresh)-await top(today))<=3,'宽度 '+width+'：看过去某天时刷新按钮和“回到今天”在同一行');
  assert.equal(await p.locator('.ut-date-main').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,'日期文字没有被挤成省略号');
  await today.click();await ready(p);
  assert.equal(await date(),'10月4日 周日');assert.equal(await today.isHidden(),true);assert.equal(await back.isVisible(),true);
  assert.equal(await back.getAttribute('aria-label'),'回到刚才的 2026年10月2日');assert.equal(await back.locator('svg.return-jump-icon').count(),1);
  assert.equal((await back.innerText()).trim(),width<600?'10/2':'10月2日','宽度 '+width+' 的写法');
  assert.ok(Math.abs(await top(refresh)-await top(back))<=3,'刷新按钮和返回在同一行');assert.ok(await noOverflow(p));
  await back.click();await ready(p);
  assert.equal(await date(),'10月2日 周五');assert.equal(await back.isHidden(),true,'回去以后收起');assert.equal(await today.isVisible(),true);
  await today.click();await ready(p);assert.equal(await back.isVisible(),true,'再回到今天又出现，可以反复来回');
  // 从今天手动翻到别的日期：这个位置换成“回到今天”，返回暂时收起；回到今天后记住的是最近一次。
  await prev.click();await ready(p);assert.equal(await back.isHidden(),true);await today.click();await ready(p);
  assert.equal(await back.getAttribute('aria-label'),'回到刚才的 2026年10月3日');
 }
});
