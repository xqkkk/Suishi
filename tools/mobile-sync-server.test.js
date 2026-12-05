// 手机设置里填写坚果云以外的 WebDAV 服务器：表单文字、地址与密码检查、测试连接、保存失败与恢复、坚果云额度的显示。
// 合成账号与模拟原生桥；页面外的网络一律拦截，WebDAV 请求只进入页面内的模拟插件。不使用内置账号（模拟“非真机”）。
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('./playwright-i18n.cjs');
const root=path.resolve(__dirname,'..');let server,browser,origin;
const NUTSTORE='https://dav.jianguoyun.com/dav',NAS='https://nas.example.invalid/remote.php/dav';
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
async function boot(t,savedConfig){
 const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai',locale:'zh-CN'});t.after(()=>context.close());
 const external=[];await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin)return route.continue();external.push(url.hostname);return route.abort();});
 const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
 await page.addInitScript(savedConfig=>{
  const runtime={syncConfig:savedConfig},writes=[];window.__runtimeWrites=writes;window.__dav=[];
  const widget={async readSyncState(){return {...runtime};},
   async writeSyncState({key,value}){if(key==='syncConfig'&&window.__failConfigWrite)throw new Error('synthetic storage failure');runtime[key]=value;writes.push(key);},
   async writeSyncStateBatch({values}){Object.assign(runtime,values);},async writeSyncDocument(){},async refresh(){},async syncNow(){},
   async readTrafficReport(){return {report:null};},async readStartupDiagnostics(){return {supported:false,exits:[]};},
   async builtinAccountPolicy(){return {allowed:false};}};
  window.__readStoredConfig=()=>JSON.parse(runtime.syncConfig);
  window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android',Plugins:{CalendarWidget:widget,
   Preferences:{get:async({key})=>({value:localStorage.getItem(key)}),set:async({key,value})=>localStorage.setItem(key,value),remove:async({key})=>localStorage.removeItem(key)},
   // 模拟的 WebDAV：记下请求的方法和地址（不含认证），按 WebDAV 回应；不会发到网络。
   ChronicleWebDav:{async request({method,url}){window.__dav.push(method+' '+url);return method==='PROPFIND'?{status:207,headers:{},body:'<d:multistatus xmlns:d="DAV:"></d:multistatus>'}:{status:201,headers:{},body:''};}},
   App:{addListener(){return Promise.resolve({remove(){}});}}}};
 },JSON.stringify(savedConfig));
 await page.goto(origin+'/index.html');
 await page.waitForFunction(()=>window.__runtimeWrites.includes('syncConfig'),null,{timeout:15000});
 return {page,external};
}
async function openSync(page){
 if(!(await page.evaluate(()=>document.getElementById('settingsMask').classList.contains('show'))))await page.locator('#settingsBtn').click();
 await page.locator('#settingsTab-sync').click();
 await page.evaluate(()=>{document.getElementById('syncConnectionFold').open=true;});
}
const toast=page=>page.locator('#toast').textContent();
const labels=page=>page.evaluate(()=>({enable:document.getElementById('cfgEnabledLabel').textContent,user:document.getElementById('cfgUserLabel').textContent,pass:document.getElementById('cfgPassLabel').textContent,passHint:document.getElementById('cfgPass').placeholder,userHint:document.getElementById('cfgUser').placeholder}));
const stored=page=>page.evaluate(()=>window.__readStoredConfig());

test('可以改用其他 WebDAV 服务器：文字改成通用说法，测试连接用正在填写的地址，保存后坚果云额度隐藏',async t=>{
 const {page,external}=await boot(t,{enabled:false,baseUrl:NUTSTORE,folder:'CalendarSync',username:'',password:''});
 await openSync(page);
 assert.equal(await page.locator('#cfgServer').inputValue(),NUTSTORE);
 assert.deepEqual(await labels(page),{enable:'启用坚果云同步',user:'坚果云账号',pass:'应用密码',passHint:'坚果云「应用密码」',userHint:'邮箱账号'});
 assert.equal(await page.locator('#syncTrafficFold').isVisible(),true,'坚果云时显示流量与额度');
 await page.locator('#cfgServer').fill(NAS+'/');
 assert.deepEqual(await labels(page),{enable:'启用同步',user:'账号',pass:'密码',passHint:'密码或应用专用密码',userHint:'用户名'});
 await page.locator('#cfgUser').fill('synthetic-user');await page.locator('#cfgPass').fill('SYNTHETIC_ONLY');await page.locator('#cfgFolder').fill('Chronicle');
 await page.locator('#settingsTestBtn').click();
 await page.waitForFunction(()=>/连接成功|连接失败/.test(document.getElementById('toast').textContent));
 assert.match(await toast(page),/连接成功/);
 const requests=await page.evaluate(()=>window.__dav);
 assert(requests.length>=2&&requests.every(item=>item.split(' ')[1].startsWith(NAS+'/Chronicle')),requests.join('\n'));
 assert.deepEqual(requests.map(item=>item.split(' ')[0]).filter((v,i,a)=>a.indexOf(v)===i).sort(),['MKCOL','PROPFIND']);
 assert.equal((await stored(page)).baseUrl,NUTSTORE,'测试连接不保存设置');
 await page.locator('#cfgEnabled').check();await page.locator('#settingsSaveBtn').click();
 await page.waitForFunction(()=>/同步设置已保存/.test(document.getElementById('toast').textContent));
 const saved=await stored(page);
 assert.equal(saved.baseUrl,NAS,'末尾斜杠去掉，与原生同步的写法一致');assert.equal(saved.username,'synthetic-user');assert.equal(saved.password,'SYNTHETIC_ONLY');assert.equal(saved.folder,'Chronicle');assert.equal(saved.enabled,true);
 await openSync(page);
 assert.equal(await page.locator('#cfgServer').inputValue(),NAS);assert.equal((await labels(page)).user,'账号');
 assert.equal(await page.locator('#syncTrafficFold').isVisible(),false,'其他服务器不显示坚果云的流量与额度');
 assert.equal(await page.locator('#syncOverview [data-sync-quota]').isVisible(),false);
 assert.equal(await page.locator('#syncOverview .sync-overview-label').first().textContent(),'累计上传（本机）');
 assert.deepEqual(external,[],'没有请求离开页面');
});

test('不合格的地址、没重填密码就换服务器或账号：只提示，不保存、不发请求；存储失败后可重试',async t=>{
 const original={enabled:false,baseUrl:NUTSTORE,folder:'CalendarSync',username:'kept@example.invalid',password:'KEPT_SYNTHETIC'};
 const {page,external}=await boot(t,original);
 const unchanged=async()=>{const value=await stored(page);assert.equal(value.baseUrl,original.baseUrl);assert.equal(value.username,original.username);assert.equal(value.password,original.password);assert.equal(value.folder,original.folder);assert.equal(value.enabled,false);};
 await openSync(page);
 assert.equal(await page.locator('#cfgPass').inputValue(),'KEPT_SYNTHETIC','手机表单显示已保存的密码');
 // 换服务器但密码栏没动过：已保存的密码不能送到新服务器（停用同步时也一样）。
 await page.locator('#cfgServer').fill(NAS);
 await page.locator('#settingsSaveBtn').click();assert.equal(await toast(page),'更换服务器或账号时，请重新填写应用密码。');await unchanged();
 await page.locator('#settingsTestBtn').click();assert.equal(await toast(page),'更换服务器或账号时，请重新填写应用密码。');
 await page.locator('#cfgServer').fill(NUTSTORE);await page.locator('#cfgUser').fill('other@example.invalid');
 await page.locator('#settingsSaveBtn').click();assert.equal(await toast(page),'更换服务器或账号时，请重新填写应用密码。');await unchanged();
 // 重新填写密码（即使填回同一个）后，按启用同步检查地址与目录。
 await page.locator('#cfgPass').fill('KEPT_SYNTHETIC');await page.locator('#cfgEnabled').check();
 for(const [server,message] of [['http://nas.example.invalid/dav','请填写 HTTPS 服务器地址，将账号和应用密码填入对应栏目。'],['https://user:secret@nas.example.invalid/dav','请填写 HTTPS 服务器地址，将账号和应用密码填入对应栏目。'],['https://nas.example.invalid/dav?token=1','请填写 HTTPS 服务器地址，将账号和应用密码填入对应栏目。'],['nas.example.invalid/dav','请填写有效的 WebDAV 服务器地址。']]){
  await page.locator('#cfgServer').fill(server);await page.locator('#settingsSaveBtn').click();assert.equal(await toast(page),message,server);await unchanged();
  await page.locator('#settingsTestBtn').click();assert.equal(await toast(page),message,server);
 }
 await page.locator('#cfgServer').fill(NAS);await page.locator('#cfgFolder').fill('../escape');
 await page.locator('#settingsSaveBtn').click();assert.equal(await toast(page),'请填写有效的同步文件夹名称。');await unchanged();
 assert.deepEqual(await page.evaluate(()=>window.__dav),[],'不合格时不发任何 WebDAV 请求');
 // 本机存储写入失败：提示未保存，原配置不变；恢复后再保存成功。
 await page.locator('#cfgFolder').fill('CalendarSync');await page.locator('#cfgEnabled').uncheck();
 await page.evaluate(()=>{window.__failConfigWrite=true;});
 await page.locator('#settingsSaveBtn').click();await page.waitForFunction(()=>/未能保存/.test(document.getElementById('toast').textContent));
 assert.equal(await toast(page),'同步设置未能保存，请重试');await unchanged();
 await page.evaluate(()=>{window.__failConfigWrite=false;});
 await page.locator('#settingsSaveBtn').click();await page.waitForFunction(()=>/同步设置已保存/.test(document.getElementById('toast').textContent));
 const saved=await stored(page);assert.equal(saved.baseUrl,NAS);assert.equal(saved.username,'other@example.invalid');assert.equal(saved.password,'KEPT_SYNTHETIC');assert.equal(saved.enabled,false);
 assert.deepEqual(external,[],'没有请求离开页面');
});

test('改回坚果云：文字与流量额度恢复；没改服务器时原样保留已保存的地址写法',async t=>{
 const {page}=await boot(t,{enabled:false,baseUrl:NAS+'/',folder:'CalendarSync',username:'synthetic-user',password:'SYNTHETIC_ONLY'});
 await openSync(page);
 assert.equal(await page.locator('#syncTrafficFold').isVisible(),false);
 // 只改同步目录：地址原样保留（含末尾斜杠），不算换服务器。
 await page.locator('#cfgFolder').fill('Other');await page.locator('#settingsSaveBtn').click();
 await page.waitForFunction(()=>/同步设置已保存/.test(document.getElementById('toast').textContent));
 assert.equal((await stored(page)).baseUrl,NAS+'/');
 await openSync(page);
 await page.locator('#cfgServer').fill(NUTSTORE);await page.locator('#cfgPass').fill('NEW_SYNTHETIC');
 assert.equal((await labels(page)).user,'坚果云账号');
 await page.locator('#settingsSaveBtn').click();await page.waitForFunction(()=>/同步设置已保存/.test(document.getElementById('toast').textContent));
 assert.equal((await stored(page)).baseUrl,NUTSTORE);
 await openSync(page);
 assert.equal(await page.locator('#syncTrafficFold').isVisible(),true,'坚果云时恢复流量与额度');
 assert.match(await page.locator('#syncOverview [data-sync-quota]').textContent(),/清零$/);
});
