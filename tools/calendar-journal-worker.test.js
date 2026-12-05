'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('./playwright-i18n.cjs');
const M=require('../shared/sync-model'),N=require('../shared/diary-native'),J=require('../shared/calendar-journal');
const root=path.resolve(__dirname,'..');
test('真实classic WebWorker加载calendar-journal后把legacy delta更新为同一篇关联日记',async t=>{
 const allowed=new Set(['sync-worker.js','sync-engine.js','sync-model.js','sync-delta.js','diary-native.js','diary-import-source.js','calendar-journal.js','calendar-native.js','sync-plan.js']);
 const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://localhost');if(url.pathname==='/'){res.setHeader('Content-Type','text/html');res.end('<title>Synthetic Worker Test</title>');return;}const name=url.pathname.slice(1);if(!allowed.has(name)){res.writeHead(404).end();return;}res.setHeader('Content-Type','text/javascript');res.end(fs.readFileSync(path.join(root,'shared',name)));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});t.after(async()=>{await browser.close();await new Promise(r=>server.close(r));});const page=await browser.newPage(),origin='http://127.0.0.1:'+server.address().port;await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());await page.goto(origin);
 const doc=M.docFromLegacy({a:{name:'A',data:{'2026-10-3':{text:'初始',color:'red',tags:[]}},todos:[],todoData:{}}},[],100),linked=J.setLinked(doc,{tableId:'a',dateKey:'2026-10-3',enabled:true});
 const legacy=M.docToLegacy(doc);legacy.tables.a.data['2026-10-3'].text='真实worker的新正文';const stamp=M.nextTimestamp();
 const request={deviceId:'synthetic',localDocs:[JSON.stringify(doc)],legacy,legacyChangesComplete:true,legacyChanges:[{path:['tables','a','days','2026-10-3'],value:{text:'真实worker的新正文',color:'red',tags:[]},timestamp:stamp}],remoteDocs:[],purgeTombstones:false};
 const output=await page.evaluate(request=>new Promise((resolve,reject)=>{const worker=new Worker('/sync-worker.js');const timeout=setTimeout(()=>{worker.terminate();reject(Error('worker timeout'));},10000);worker.onerror=e=>{clearTimeout(timeout);worker.terminate();reject(Error(e.message));};worker.onmessage=e=>{clearTimeout(timeout);worker.terminate();e.data.error?reject(Error(e.data.error)):resolve(e.data.result);};worker.postMessage({id:'calendar',request});}),request);
 assert.equal(N.visibleBody(output.doc.diary.entries[linked.id].content),'真实worker的新正文');assert.equal(output.doc.tables.a.days['2026-10-3'].text,'真实worker的新正文');assert.equal(Object.keys(output.doc.diary.entries).length,1);assert.equal(output.doc.diary.entries[linked.id].detailsClocks['details.calendarText'],stamp);
});
