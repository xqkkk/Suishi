// 手机端内置坚果云账号：只在原生层确认真机时给从未填写账号的配置补齐。
// 全部使用模拟原生桥；外部网络一律拦截，WebDAV 请求只进入页面内的模拟插件。
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('./playwright-i18n.cjs');
const Account=require('../shared/sync-account').ACCOUNT;
const root=path.resolve(__dirname,'..');let server,browser,origin;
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
async function boot(t,{policy,savedConfig=null}){
 const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai',locale:'zh-CN'});t.after(()=>context.close());
 const external=[];await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin)return route.continue();external.push(url.hostname);return route.abort();});
 const page=await context.newPage();
 await page.addInitScript(({policy,savedConfig})=>{
  const runtime={syncConfig:savedConfig},writes=[];window.__runtimeWrites=writes;
  const widget={async readSyncState(){return {...runtime};},async writeSyncState({key,value}){runtime[key]=value;writes.push(key);},
   async writeSyncStateBatch({values}){Object.assign(runtime,values);},async writeSyncDocument(){},async refresh(){},async syncNow(){},
   async readTrafficReport(){return {report:null};},async readStartupDiagnostics(){return {supported:false,exits:[]};}};
  if(policy!=='missing')widget.builtinAccountPolicy=async()=>({allowed:policy==='allowed'});
  window.__readStoredConfig=()=>runtime.syncConfig;
  window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android',Plugins:{CalendarWidget:widget,
   Preferences:{get:async({key})=>({value:localStorage.getItem(key)}),set:async({key,value})=>localStorage.setItem(key,value),remove:async({key})=>localStorage.removeItem(key)},
   ChronicleWebDav:{async request(){return {status:503,headers:{},data:''};}},
   App:{addListener(){return Promise.resolve({remove(){}});}}}};
 },{policy,savedConfig});
 await page.goto(origin+'/index.html');
 await page.waitForFunction(()=>window.__runtimeWrites.includes('syncConfig'),null,{timeout:15000});
 const stored=JSON.parse(await page.evaluate(()=>window.__readStoredConfig()));
 return {stored,external};
}
// 断言只比较布尔值，失败时也不会把账号或应用密码打印到测试输出。
const hasBuiltin=config=>config.username===Account.username&&config.password===Account.password;
test('Android 真机首次运行自动写入内置账号并启用同步',async t=>{
 const {stored,external}=await boot(t,{policy:'allowed'});
 assert.equal(hasBuiltin(stored),true);assert.equal(stored.enabled,true);assert.equal(stored.folder,Account.folder);assert.equal(stored.syncPreset,'balanced');
 assert.equal(external.filter(host=>host.includes('jianguoyun')).length,0);
});
test('从未填写账号的旧配置在真机上补齐账号并保留原频率',async t=>{
 const saved=JSON.stringify({enabled:false,baseUrl:'https://dav.jianguoyun.com/dav',folder:'CalendarSync',username:'',password:'',syncPreset:'quiet',syncPolicyVersion:1});
 const {stored}=await boot(t,{policy:'allowed',savedConfig:saved});
 assert.equal(hasBuiltin(stored),true);assert.equal(stored.enabled,true);assert.equal(stored.syncPreset,'quiet');
});
test('模拟器、旧原生桥与浏览器预览不使用内置账号',async t=>{
 for(const policy of ['denied','missing']){const {stored}=await boot(t,{policy});assert.equal(hasBuiltin(stored),false);assert.equal(stored.username,'');assert.equal(stored.enabled,false);}
});
test('已保存的账号与其他服务器原样保留',async t=>{
 const own=JSON.stringify({enabled:true,baseUrl:'https://dav.jianguoyun.com/dav',folder:'Mine',username:'kept@example.invalid',password:'kept-secret'});
 const other=JSON.stringify({enabled:false,baseUrl:'https://dav.example.invalid/dav',folder:'CalendarSync',username:'',password:''});
 const first=(await boot(t,{policy:'allowed',savedConfig:own})).stored;assert.equal(first.username,'kept@example.invalid');assert.equal(first.folder,'Mine');assert.equal(hasBuiltin(first),false);
 const second=(await boot(t,{policy:'allowed',savedConfig:other})).stored;assert.equal(second.username,'');assert.equal(second.baseUrl,'https://dav.example.invalid/dav');
});
