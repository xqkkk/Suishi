'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native'),root=path.resolve(__dirname,'..');
let browser,server,origin;
before(async()=>{
    server=http.createServer((request,response)=>{const pathname=new URL(request.url,'http://localhost').pathname;
        if(pathname!='/index.html'&&!/^\/(scripts|styles|shared|vendor)\/[\w./-]+\.(js|css|wasm|png)$/.test(pathname)){response.writeHead(404);return response.end();}
        try{response.setHeader('Content-Type',pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':pathname.endsWith('.wasm')?'application/wasm':'text/html');response.end(fs.readFileSync(path.join(root,pathname)));}catch(_){response.writeHead(404);response.end();}});
    await new Promise(done=>server.listen(0,'127.0.0.1',done));origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
});
after(async()=>{await browser?.close();await new Promise(done=>server.close(done));});
async function fixture(t){
    const context=await browser.newContext({viewport:{width:1250,height:850}});await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
    const tables={synthetic:{name:'合成日历',data:{},todoData:{},todos:[]}},doc=Model.docFromLegacy(tables,[]);
    for(let i=0;i<75;i++)Model.saveDiaryEntry(doc,{id:'entry-'+i,title:'Synthetic '+String(i).padStart(3,'0'),date:'2026-10-2',content:'Synthetic body '+i,details:Native.createDetails({now:1790913600000+i,timeZone:'Asia/Shanghai'})});
    const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(seed=>{for(const [key,value]of Object.entries(seed))localStorage.setItem(key,value);},{calendarTables:JSON.stringify(tables),currentTableId:'synthetic',customTags:'[]',syncDoc:JSON.stringify(doc),activeWorkspace:'journal',journalAutoContext:'off'});
    await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.activeWorkspace==='journal');
    t.after(async()=>{await context.close();assert.deepEqual(errors,[]);});return page;
}
test('渐进加载完整保留日记，搜索覆盖未加载记录，刷新保留页数与滚动',async t=>{
    const page=await fixture(t);assert.equal(await page.locator('#diaryList .diary-card').count(),60);assert.match(await page.locator('#diaryCount').textContent(),/75/);
    await page.locator('#diaryLoadMore').click();assert.equal(await page.locator('#diaryList .diary-card').count(),75);
    const scroll=await page.locator('#diaryList').evaluate(node=>(node.scrollTop=500,node.scrollTop));assert.ok(scroll>0);
    await page.evaluate(()=>renderDiaryList());assert.equal(await page.locator('#diaryList .diary-card').count(),75);assert.equal(await page.locator('#diaryList').evaluate(node=>node.scrollTop),scroll);
    await page.locator('#diarySearch').fill('Synthetic 000');await page.waitForFunction(()=>document.querySelectorAll('#diaryList .diary-card').length===1);
    assert.match(await page.locator('#diaryList').textContent(),/Synthetic 000/);
    // 点开先进阅读页，点“编辑”再进编辑器。
    await page.locator('#diaryList .diary-card').click();assert.equal(await page.locator('.diary-reader.show .diary-reader-title').textContent(),'Synthetic 000');
    await page.locator('.diary-reader.show .diary-reader-edit').click();assert.equal(await page.locator('#diaryTitle').inputValue(),'Synthetic 000');await page.evaluate(()=>{closeDiaryEditor();closeDiaryReader();});
    await page.locator('#diarySearch').fill('');await page.waitForFunction(()=>document.querySelectorAll('#diaryList .diary-card').length===60);
    assert.equal(await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(loadDiaryDoc()).length),75);
});
test('真实Worker往返、错误隔离、空闲回收与重新启动',async t=>{
    const page=await fixture(t);
    const result=await page.evaluate(async()=>{
        const worker=CalendarSyncWorker.create({idleMs:25}),local=loadDiaryDoc(),remote=JSON.parse(JSON.stringify(local));
        CalendarSyncModel.saveDiaryEntry(remote,{id:'remote-only',date:'2026-10-2',title:'Remote synthetic',content:'Worker merge'});
        const merged=await worker.reconcile({localDocs:[local],remoteDocs:[JSON.stringify({doc:remote})],deviceId:'synthetic',purgeTombstones:false});
        const running=worker.isRunning();let error='';try{await worker.reconcile({localDocs:[local],remoteDocs:['SYNTHETIC_PRIVATE not JSON']});}catch(e){error=e.message;}
        await new Promise(done=>setTimeout(done,70));const released=!worker.isRunning();
        const again=await worker.reconcile({localDocs:[merged.doc],remoteDocs:[],deviceId:'synthetic',purgeTombstones:false});worker.dispose();
        let disposed=false;try{await worker.reconcile({localDocs:[local]});}catch(_){disposed=true;}
        return{running,released,disposed,error,added:merged.doc.diary.entries['remote-only'].content,hash:merged.fingerprint,again:again.fingerprint,count:CalendarSyncModel.listDiaryEntries(loadDiaryDoc()).length};
    });
    assert.equal(result.added,'Worker merge');assert.equal(result.running,true);assert.equal(result.released,true);assert.equal(result.disposed,true);assert.equal(result.hash,result.again);assert.equal(result.count,75);assert.ok(result.error&&!result.error.includes('SYNTHETIC_PRIVATE'));
});
