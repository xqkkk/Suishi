'use strict';
// Complete real desktop/mobile shells, intercepted network and synthetic stores.
const fs=require('fs'),path=require('path'),Module=require('module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),filename=path.join(root,'tools/diary-markdown.test.js'),compiled=new Module(filename,module);let setup,cleanup;
compiled.filename=filename;compiled.paths=Module._nodeModulePaths(path.dirname(filename));const originalRequire=compiled.require.bind(compiled);
compiled.require=name=>name==='node:test'?{test(){},before(fn){setup=fn;},after(fn){cleanup=fn;}}:originalRequire(name);
compiled._compile(fs.readFileSync(filename,'utf8').split('for(const mobile of [false,true])')[0]+'\nmodule.exports={fixture};',filename);
const output=path.join(root,'.mac-build/sync-reliability-20261106/overview-ui');fs.mkdirSync(output,{recursive:true});const results=[];
async function scenario(name,fn){await fn();results.push({name,passed:true});}
(async()=>{await setup();try{
 for(const mobile of [false,true]){
  const ends=[],{page}=await compiled.exports.fixture({after:fn=>ends.push(fn)},mobile);
  try{
   await page.evaluate(async mobile=>{
    window.__overviewStates={calendar:{state:'ok',lastSyncAt:Date.now()},memo:{sync:{status:'ok',lastSyncedAt:Date.now()}},usage:{sync:{status:'ok',lastSyncedAt:Date.now()}}};window.__overviewCalls={read:0,calendar:0,memo:0,usage:0};
    const get=key=>{__overviewCalls.read++;return structuredClone(__overviewStates[key]);};const sync=async key=>{__overviewCalls[key]++;if(window.__overviewFail===key+'-deferred'){__overviewStates[key]={sync:{status:'deferred',pending:true,at:Date.now(),retryAt:Date.now()+120000,reason:'rate-limit',message:'合成：同步请求较多，2分钟后继续'}};throw Error('Synthetic transport failure');}if(window.__overviewFail===key)throw Error('Synthetic transport failure');const result={status:'ok',lastSyncedAt:Date.now(),pending:0};__overviewStates[key]=key==='calendar'?{state:'ok',lastSyncAt:Date.now()}: {sync:result};return result;};
    window.calendarSyncEngine={status:()=>get('calendar')};window.syncNow=()=>sync('calendar');window.ChronicleMemoAdapter={status:()=>get('memo'),syncNow:()=>sync('memo')};window.ChronicleUsageMobile={status:()=>get('usage'),syncNow:()=>sync('usage')};
    if(mobile){document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('sync');}else{document.getElementById('menuToggleBtn').click();document.getElementById('menuTabSync').click();}
    ChronicleTrafficSettings.configure({enabled:true,baseUrl:'https://dav.jianguoyun.com/dav',username:'overview-fixture'});
    const collector=CalendarSyncTraffic.getAdapter();await collector.record({endpoint:'https://dav.jianguoyun.com/dav',username:'overview-fixture',source:'usage',bytes:1024*1024});
    await collector.observeQuota({endpoint:'https://dav.jianguoyun.com/dav',username:'overview-fixture',account:{remainingBytes:121,requiredBytes:20000,capturedAt:Date.now()-40*86400000,observedAt:Date.now()-40*86400000,source:'server-403',serverTimeKnown:true}});
    await ChronicleSyncOverview.refresh();
    __overviewStates.calendar.lastSyncAt=Date.now();__overviewStates.memo.sync.lastSyncedAt=Date.now();__overviewStates.usage.sync.lastSyncedAt=Date.now();
    await ChronicleSyncOverview.refresh();
   },mobile);
   const label=mobile?'mobile':'desktop';
   await scenario(label+' compact overview hides stale balance/configuration and counts every enabled module',async()=>{
    assert.equal(await page.locator('[data-sync-title]').innerText(),'已同步');assert((await page.locator('[data-sync-uploaded]').innerText()).includes('1.0 MB'));
    assert(/^(\d+ 天后|今天 24:00 )清零$/.test(await page.locator('[data-sync-quota]').innerText()));assert((await page.locator('[data-sync-uploaded-since]').innerText()).replace(/\u00a0/g,' ').startsWith('占每月 1 GB 的'));
    for(const id of ['syncConnectionFold','syncTrafficFold','syncDiagnosticsFold'])assert.equal(await page.locator('#'+id).evaluate(n=>n.open),false);
    assert.equal(await page.locator('[data-traffic-account]').isVisible(),false);assert.equal(await page.locator(mobile?'#cfgUser':'#desktopSync-username').isVisible(),false);
    const text=await page.locator('#syncOverview').innerText();assert(!text.includes('121'));assert(!text.includes('800'));assert(!text.includes('四舍五入'));
   });
   await scenario(label+' state refresh is local only and live counters/status update while panel is open',async()=>{
    await page.evaluate(()=>{__overviewStates.usage={sync:{status:'error',message:'合成：坚果云上传流量不足',at:Date.now()}};});await page.clock.runFor(5500);
    assert((await page.locator('[data-sync-title]').innerText()).includes('流量不足'));assert.equal(await page.evaluate(()=>__overviewCalls.calendar+__overviewCalls.memo+__overviewCalls.usage),0);
    await page.evaluate(async()=>{__overviewStates.usage={sync:{status:'ok',lastSyncedAt:Date.now()}};await CalendarSyncTraffic.getAdapter().record({endpoint:'https://dav.jianguoyun.com/dav',username:'overview-fixture',source:'calendar',bytes:1024*1024});});await page.clock.runFor(5500);
    assert.equal(await page.locator('[data-sync-title]').innerText(),'已同步');assert((await page.locator('[data-sync-uploaded]').innerText()).includes('2.0 MB'));
   });
   await scenario(label+' explicit sync invokes all three once and RPC failure cannot be hidden by an older success',async()=>{
    await page.evaluate(()=>window.__overviewFail='usage');await page.locator('#syncAllNow').click();await page.waitForFunction(()=>!document.getElementById('syncAllNow').disabled);
    assert((await page.locator('[data-sync-title]').innerText()).includes('尚未同步'));assert.deepEqual(await page.evaluate(()=>[__overviewCalls.calendar,__overviewCalls.memo,__overviewCalls.usage]),[1,1,1]);
    await page.evaluate(()=>window.__overviewFail=null);await page.clock.runFor(1);await page.locator('#syncAllNow').click();await page.waitForFunction(()=>!document.getElementById('syncAllNow').disabled);assert.equal(await page.locator('[data-sync-title]').innerText(),'已同步');
   });
   await scenario(label+' native deferred reason survives an RPC rejection and remains pending rather than generic failure',async()=>{
    await page.evaluate(()=>{window.__overviewFail='usage-deferred';});await page.locator('#syncAllNow').click();await page.waitForFunction(()=>!document.getElementById('syncAllNow').disabled);assert.equal(await page.locator('[data-sync-title]').innerText(),'稍后自动同步');assert(!(await page.locator('#syncOverview').innerText()).includes('本次同步未完成'));await page.locator('#syncDiagnosticsFold>summary').click();assert((await page.locator('[data-sync-module=usage]').innerText()).includes('同步请求较多'));await page.locator('#syncDiagnosticsFold>summary').click();await page.evaluate(async()=>{window.__overviewFail=null;__overviewStates.usage={sync:{status:'ok',lastSyncedAt:Date.now()+1}};await ChronicleSyncOverview.refresh();});assert.equal(await page.locator('[data-sync-title]').innerText(),'已同步');
   });
   await scenario(label+' stale status reads cannot overwrite a later manual sync result',async()=>{
    await page.evaluate(()=>{window.__overviewFail='usage-deferred';window.__usageStatusSaved=ChronicleUsageMobile.status;window.__usageRead=0;ChronicleUsageMobile.status=async()=>{__usageRead++;if(__usageRead===1){const snapshot=structuredClone(__overviewStates.usage);await new Promise(resolve=>window.__releaseUsageStatus=resolve);return snapshot;}return structuredClone(__overviewStates.usage);};window.__oldRead=ChronicleSyncOverview.refresh();window.__newSync=ChronicleSyncOverview.syncAll();});
    await page.waitForFunction(()=>window.__usageRead>=2&&window.__releaseUsageStatus);await page.evaluate(()=>__releaseUsageStatus());await page.evaluate(()=>__newSync);assert.equal(await page.locator('[data-sync-title]').innerText(),'稍后自动同步');await page.evaluate(async()=>{ChronicleUsageMobile.status=__usageStatusSaved;window.__overviewFail=null;__overviewStates.usage={sync:{status:'ok',lastSyncedAt:Date.now()+1}};await ChronicleSyncOverview.refresh();});
   });
   await scenario(label+' cached disabled status cannot suppress explicit sync after the connection is enabled',async()=>{
    const before=await page.evaluate(()=>__overviewCalls.usage);await page.evaluate(async()=>{__overviewStates.usage={sync:{status:'disabled'}};await ChronicleSyncOverview.refresh();});await page.locator('#syncAllNow').click();await page.waitForFunction(()=>!document.getElementById('syncAllNow').disabled);assert.equal(await page.evaluate(()=>__overviewCalls.usage),before+1);assert.equal(await page.locator('[data-sync-title]').innerText(),'已同步');
   });
   await scenario(label+' secondary pages retain original controls and unsaved inputs',async()=>{
    await page.locator('#syncConnectionFold>summary').click();
    if(mobile){await page.locator('#cfgPass').fill('unsaved-fixture');await page.locator('#settingsTab-general').click();await page.locator('#settingsTab-sync').click();assert.equal(await page.locator('#cfgPass').inputValue(),'unsaved-fixture');assert(await page.locator('#settingsSaveBtn').isVisible());}
    else assert(await page.locator('#syncPreset').isVisible());
    await page.locator('#syncConnectionFold>summary').click();await page.locator('#syncTrafficFold>summary').click();assert(await page.locator('[data-traffic-plan]').isVisible());assert.equal(await page.locator('[data-traffic-plan]').innerText(),'免费版');assert.equal(await page.locator('[data-traffic-account]').isVisible(),false);assert(!(await page.locator('#syncTrafficPanel').innerText()).includes('121'),'上个周期的流量提示不再显示');await page.locator('#syncTrafficFold>summary').click();
    await page.locator('#syncDiagnosticsFold>summary').click();assert.equal(await page.locator('.sync-module-row').count(),3);await page.locator('#syncDiagnosticsFold>summary').click();
   });
   await scenario(label+' changing account cannot reuse the previous account successful status',async()=>{
    await page.clock.runFor(1000);await page.evaluate(async()=>{ChronicleTrafficSettings.configure({enabled:true,baseUrl:'https://dav.jianguoyun.com/dav',username:'overview-other'});await ChronicleSyncOverview.refresh();});assert.notEqual(await page.locator('[data-sync-title]').innerText(),'已同步');
    await page.locator('#syncAllNow').click();await page.waitForFunction(()=>!document.getElementById('syncAllNow').disabled);assert.equal(await page.locator('[data-sync-title]').innerText(),'已同步');
   });
   await scenario(label+' another WebDAV server hides the Nutstore quota and traffic page; switching back shows them again',async()=>{
    // 只换显示用的服务器地址；页面外的网络一律拦截。
    await page.evaluate(async()=>{ChronicleTrafficSettings.configure({enabled:true,baseUrl:'https://nas.example.invalid/remote.php/dav',username:'overview-other'});await ChronicleSyncOverview.refresh();});
    assert.equal(await page.locator('#syncTrafficFold').isVisible(),false);assert.equal(await page.locator('[data-sync-quota]').isVisible(),false);
    assert.equal(await page.locator('#syncOverview .sync-overview-label').first().innerText(),'累计上传（本机）');assert.equal(await page.locator('[data-sync-uploaded-since]').innerText(),'只计本机已确认上传');
    const text=await page.locator('#syncOverview').innerText();assert(!/坚果云|免费版|清零|每月/.test(text),text);
    await page.evaluate(async()=>{ChronicleTrafficSettings.configure({enabled:true,baseUrl:'https://dav.jianguoyun.com/dav',username:'overview-other'});await ChronicleSyncOverview.refresh();});
    assert.equal(await page.locator('#syncTrafficFold').isVisible(),true);assert(/清零$/.test(await page.locator('[data-sync-quota]').innerText()));assert.equal(await page.locator('#syncOverview .sync-overview-label').first().innerText(),'本周期已上传（本机）');
    // 换过服务器后旧的成功状态不算数；手动同步一次，后面的场景照常从“已同步”开始。
    await page.locator('#syncAllNow').click();await page.waitForFunction(()=>!document.getElementById('syncAllNow').disabled);assert.equal(await page.locator('[data-sync-title]').innerText(),'已同步');
   });
   await scenario(label+' going offline does not present cached successes as currently connected',async()=>{
    await page.context().setOffline(true);await page.waitForFunction(()=>document.querySelector('[data-sync-title]').textContent.includes('离线'));await page.context().setOffline(false);await page.waitForFunction(()=>document.querySelector('[data-sync-title]').textContent==='已同步');
   });
   for(const width of (mobile?[320,390,840]:[1500]))await scenario(label+' '+width+' fits the actual settings surface',async()=>{
    await page.setViewportSize({width,height:mobile?844:1000});await page.clock.runFor(400);const result=await page.evaluate(()=>{const s=document.getElementById('syncOverview').getBoundingClientRect();return{overflow:document.documentElement.scrollWidth>innerWidth+1,top:s.top,bottom:s.bottom,height:s.height};});assert(!result.overflow);assert(result.height<330,JSON.stringify(result));assert(await page.locator('#syncAllNow').isVisible());
    await page.screenshot({path:path.join(output,label+'-'+width+'.png')});
   });
   await scenario(label+' closed menu stops periodic status reads',async()=>{
    if(mobile)await page.locator('#settingsCloseBtn').click();else await page.locator('.menu-close').click();await page.clock.runFor(100);const before=await page.evaluate(()=>__overviewCalls.read);await page.clock.runFor(20000);assert.equal(await page.evaluate(()=>__overviewCalls.read),before);
   });
  }finally{for(const end of ends)await end();}
 }
 fs.writeFileSync(path.join(output,'ui-results.json'),JSON.stringify({results,syntheticDataOnly:true},null,2)+'\n');console.log(results.length+'/'+results.length+' full-shell scenarios passed');
 }finally{await cleanup();}})().catch(error=>{console.error(error.stack);process.exitCode=1;});
