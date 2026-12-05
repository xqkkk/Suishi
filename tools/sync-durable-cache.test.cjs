'use strict';
// Actual Chromium IndexedDB, isolated browser profile and loopback resources only.
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('./playwright-i18n.cjs');
const root=path.resolve(__dirname,'..');
(async()=>{
 const server=http.createServer((req,res)=>{if(['/sync-blob-cache.js','/sync-durable-cache.js'].includes(req.url)){res.setHeader('content-type','application/javascript');res.end(fs.readFileSync(path.join(root,'shared',req.url.slice(1))));}else{res.setHeader('content-type','text/html');res.end('<script src="/sync-blob-cache.js"></script><script src="/sync-durable-cache.js"></script>');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);const options={baseUrl:'https://synthetic.invalid/dav',folder:'Synthetic',username:'fixture',deviceId:'a'};
 const first=await page.evaluate(async options=>{const c=ChronicleSyncCache.create(options);await c.put('device-a.json','v1','{"synthetic":true}');return[await c.get('device-a.json','v1'),await c.get('device-a.json','v2')];},options);assert.deepEqual(first,['{"synthetic":true}',null]);
 await page.reload();assert.equal(await page.evaluate(options=>ChronicleSyncCache.create(options).get('device-a.json','v1'),options),'{"synthetic":true}');
 assert.equal(await page.evaluate(options=>ChronicleSyncCache.create({...options,username:'other'}).get('device-a.json','v1'),options),null);
 await page.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('chronicle-verified-sync-cache',1);r.onsuccess=()=>{const tx=r.result.transaction('body','readwrite'),s=tx.objectStore('body'),c=s.openCursor();c.onsuccess=()=>{const row=c.result;if(row){row.update({...row.value,text:'corrupt'});row.continue();}};tx.oncomplete=resolve;tx.onerror=reject;};}));
 assert.equal(await page.evaluate(options=>ChronicleSyncCache.create(options).get('device-a.json','v1'),options),null);
 const bounded=await page.evaluate(async options=>{const c=ChronicleSyncCache.create(options);for(let i=0;i<515;i++)await c.put('file'+i,'v1','small');return new Promise(resolve=>{const r=indexedDB.open('chronicle-verified-sync-cache',1);r.onsuccess=()=>{const tx=r.result.transaction('meta'),q=tx.objectStore('meta').count();q.onsuccess=()=>resolve(q.result);};});},options);assert(bounded<=512);console.log('5/5 durable browser cache scenarios passed');
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
