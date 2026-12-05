'use strict';
// Unicode-only presentation regression. Source token text remains literal.
// Synthetic HTML and backup data; no production files or cloud access.
const {test,before,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native'),Source=require('../shared/diary-import-source'),Backup=require('../shared/diary-backup');
const ROOT=path.resolve(__dirname,'..');let browser,server,origin;
before(async()=>{const allowed=new Set(['/vendor/marked.min.js','/vendor/dompurify/purify.min.js','/shared/diary-markdown.js','/shared/diary-markdown.css']);
 server=http.createServer((request,response)=>{const name=new URL(request.url,'http://localhost').pathname;
  if(name==='/test'){response.setHeader('Content-Type','text/html');response.end('<!doctype html><html><head><meta charset="UTF-8"><style>body{font:18px/1.8 system-ui;background:#fafbf8;padding:24px}pre,code{background:#eee}#host{max-width:640px}</style></head><body><main id="host"></main></body></html>');return;}
  if(!allowed.has(name)){response.writeHead(404).end();return;}try{response.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':'text/css');response.end(fs.readFileSync(path.join(ROOT,name)));}catch(_){response.writeHead(404).end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});
async function fixture(t){const context=await browser.newContext({viewport:{width:860,height:780}}),page=await context.newPage(),external=[],errors=[];
 await context.route('**/*',route=>{if(route.request().url().startsWith(origin+'/'))return route.continue();external.push(true);return route.abort();});
 page.on('pageerror',error=>errors.push(error.message));await page.goto(origin+'/test');
 for(const name of ['vendor/marked.min.js','vendor/dompurify/purify.min.js','shared/diary-markdown.js'])await page.addScriptTag({url:origin+'/'+name});
 await page.addStyleTag({url:origin+'/shared/diary-markdown.css'});
 t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.deepEqual(external,[],'表情阅读不请求外部资源');});return page;}
function sourceFiles(dir){if(!fs.existsSync(dir))return[];return fs.readdirSync(dir,{withFileTypes:true}).flatMap(item=>{const file=path.join(dir,item.name);return item.isDirectory()?sourceFiles(file):/\.(?:js|html|css|json|py)$/.test(item.name)?[file]:[];});}
test('生产资源不再引用自定义表情模块或截图；打包输入没有旧PNG',()=>{
 const files=['index.html','package.json'].map(name=>path.join(ROOT,name));
 for(const dir of ['scripts','shared','styles'])files.push(...sourceFiles(path.join(ROOT,dir)));
 for(const file of files){const text=fs.readFileSync(file,'utf8');assert(!/ChronicleEmoticons|shared\/emoticons\.js|vendor\/emoticons/.test(text),path.relative(ROOT,file)+' 不能再引用截图表情');}
 assert.equal(fs.existsSync(path.join(ROOT,'shared/emoticons.js')),false);
 const assets=path.join(ROOT,'vendor/emoticons');assert(!fs.existsSync(assets)||fs.readdirSync(assets).every(name=>!name.endsWith('.png')));
});
test('plain与Markdown保留Unicode及原token，不替换图片、不修改code/pre/URL或摘要',async t=>{
 const page=await fixture(t),literal='🤦‍♂️ 🫣 [Facepalm] [捂脸]';
 for(const format of ['plain','markdown']){const input=format==='markdown'?'**'+literal+'**\n\n`[Facepalm]`\n\n```text\n[捂脸]\n```\n\n[链接](https://example.invalid/[Facepalm])':literal+' https://example.invalid/[Facepalm]';
  await page.evaluate(({input,format})=>ChronicleDiaryMarkdown.render(document.getElementById('host'),input,{format}),{input,format});
  const text=await page.locator('#host').textContent();assert(text.includes(literal));assert.equal(await page.locator('#host img,.chronicle-emoticon').count(),0);
  if(format==='plain')assert.equal(text,input);else{assert.equal(await page.locator('#host code').first().textContent(),'[Facepalm]');assert((await page.locator('#host pre').textContent()).includes('[捂脸]'));assert.equal(decodeURIComponent(await page.locator('#host a').getAttribute('href')),'https://example.invalid/[Facepalm]');}}
 assert.equal(await page.evaluate(()=>ChronicleDiaryMarkdown.summary('**🤦‍♂️ 🫣 [Facepalm] [捂脸]**','markdown',220)),literal);
 assert.equal(await page.evaluate(()=>typeof ChronicleEmoticons),'undefined');
});
test('Unicode混合恶意HTML仍不执行脚本、不引入图片或外部请求',async t=>{
 const page=await fixture(t),input='🤦‍♂️ 🫣 [Facepalm] <img src="https://tracker.invalid/[Facepalm]" onerror="window.injected=1"><script>window.injected=2</script><a href="javascript:window.injected=3">[捂脸]</a>';
 await page.evaluate(text=>ChronicleDiaryMarkdown.render(document.getElementById('host'),text,{format:'markdown'}),input);
 assert.equal(await page.locator('#host img,#host script,#host iframe,#host [onerror],#host a[href^="javascript:"]').count(),0);assert.equal(await page.evaluate(()=>window.injected||0),0);
 assert((await page.locator('#host').textContent()).includes('🤦‍♂️ 🫣 [Facepalm]'));
});
function syntheticDoc(){const doc=Model.createEmptyDoc(),time=Date.parse('2026-10-03T10:11:12.345+08:00');
 for(const [id,format]of [['plain','plain'],['markdown','markdown']]){const body=(format==='markdown'?'**原文** ':'原文 ')+'🤦‍♂️ 🫣 [Facepalm] [捂脸]\n末尾保留\n';const source={version:1,sourceApp:'一本日记',batchId:'synthetic',recordId:id,record:{title:id,content:body,createTime:time,recordTime:time,updateTime:time,device:'设备 [Facepalm]',contentType:format==='markdown'?1:0,unknown:{keep:true}},presentation:[],assets:[]};doc.diary.entries[id]=Native.normalizeEntry({date:'2026-10-3',title:id,content:Source.pack(body,source),images:[],tags:[],category:'',createdAt:time,updatedAt:time});}return doc;}
test('PDF阅读层使用Unicode文本，完整备份/TXT往返保留token与原Source字节',async t=>{
 const page=await fixture(t),doc=syntheticDoc(),before=JSON.stringify(doc),html=await Backup.exportHTML(doc);await page.setContent(html);await page.evaluate(()=>ChronicleDiaryMarkdown.renderExportDocument(document));
 assert.equal(await page.locator('article img,.chronicle-emoticon').count(),0);for(const body of await page.locator('article .body').allTextContents())assert(body.includes('🤦‍♂️ 🫣 [Facepalm] [捂脸]'));
 assert((await page.locator('.metadata').first().textContent()).includes('[Facepalm]'));assert.equal(JSON.stringify(doc),before);
 const txt=Backup.exportText(doc);assert(txt.includes('🤦‍♂️ 🫣 [Facepalm] [捂脸]'));assert(!txt.includes('data:image/'));
 const bundle=await Backup.create({doc,mediaStore:{ready:async()=>{},readFile:async()=>null},fetchMissing:false});await Backup.validate(bundle);
 let restored;await Backup.restore(bundle,{mediaStore:{importFile:async()=>{},registerAttachment:async()=>{}},writeDoc:async value=>{restored=value;}});
 assert.equal(JSON.stringify(restored),before);for(const id of Object.keys(doc.diary.entries)){assert.equal(Source.unpack(restored.diary.entries[id].content).capsule,Source.unpack(doc.diary.entries[id].content).capsule);assert.equal(Native.visibleBody(restored.diary.entries[id].content),Native.visibleBody(doc.diary.entries[id].content));}
 const folder=path.join(ROOT,'.mac-build/unicode-emoji-verification');fs.mkdirSync(folder,{recursive:true});await page.screenshot({path:path.join(folder,'synthetic-readable-export.png')});
});
