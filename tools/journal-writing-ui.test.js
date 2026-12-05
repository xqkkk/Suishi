'use strict';
// Actual desktop HTML/CSS/JS with synthetic localStorage and an inert IPC/fs adapter.
// The server serves source assets only; private files and all external URLs are blocked.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('./playwright-i18n.cjs');
const Model=require('../shared/sync-model'),Source=require('../shared/diary-import-source'),Native=require('../shared/diary-native');
const root=path.resolve(__dirname,'..');let server,browser,origin;
const originalTime=Date.parse('2025-04-02T03:04:05.987+08:00'),recordedTime=originalTime+86400123,modifiedTime=originalTime+172800456;
function data(){const tables={synthetic:{name:'Synthetic',data:{},todoData:{},todos:[]}},doc=Model.docFromLegacy(tables,[]);
const record={uuid:'synthetic-original',title:'旧导入日记',content:'第一行\n\n原始正文末尾\n',createTime:originalTime,recordTime:recordedTime,updateTime:modifiedTime,year:2025,monthOfYear:4,dayOfMonth:2,weather:'小雨',temperature:'18',address:'合成地点',latitude:31.123456789,longitude:121.987654321,device:'原设备',contentType:1,color:'#f8f8f8',unknown:{nested:[1,false,null]}};
const source={version:1,sourceApp:'一本日记',batchId:'synthetic',recordId:record.uuid,record,catalogs:{categories:[],tags:[],models:[],backupVersion:3},presentation:[],assets:[]};
doc.diary.entries.imported={date:'2025-4-2',title:record.title,content:Source.pack(record.content,source),images:[],tags:[],category:'',mood:'',createdAt:originalTime,updatedAt:modifiedTime};
Model.saveDiaryEntry(doc,{id:'ordinary',date:'2026-10-2',title:'普通日记',content:'普通内容',tags:['工作'],images:[],details:Native.createDetails({now:Date.parse('2026-10-02T09:00:00+08:00'),device:{name:'测试设备'}})});
return{tables,doc,source};}
before(async()=>{server=http.createServer((request,response)=>{let pathname;try{pathname=decodeURIComponent(new URL(request.url,'http://localhost').pathname);}catch{response.writeHead(400).end();return;}const allowed=pathname==='/index.html'||/^\/(scripts|shared|styles|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(js|css)$/.test(pathname);if(!allowed||pathname.includes('..')){response.writeHead(404).end();return;}try{const file=path.join(root,pathname);response.setHeader('Content-Type',pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html');response.end(fs.readFileSync(file));}catch{response.writeHead(404).end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});
async function fixture(t,width=1300){const initial=data(),context=await browser.newContext({viewport:{width,height:1000},timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce'}),external=[];await context.route('**/*',route=>{const url=route.request().url();if(url.startsWith(origin+'/'))return route.continue();external.push(url);return route.abort();});const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.type()==='prompt'?d.accept('合成模板'):d.accept());await page.clock.install({time:new Date('2026-10-02T04:05:06.123Z')});
await page.addInitScript(initial=>{localStorage.setItem('calendarTables',JSON.stringify(initial.tables));localStorage.setItem('currentTableId','synthetic');localStorage.setItem('customTags','[]');localStorage.setItem('syncDoc',localStorage.getItem('__preserveSyncedDoc')||JSON.stringify(initial.doc));localStorage.setItem('activeWorkspace','journal');localStorage.setItem('journalAutoContext','off');window.__ipcCalls=[];
const ipc={sendSync(channel){if(channel==='get-cloud-sync-enabled')return false;if(channel==='get-window-opacity')return 1;if(channel==='get-window-size')return{height:1000,min:500,max:1200,mode:'manual'};return '';},send(){},on(){},removeListener(){},invoke:async(channel,args)=>{window.__ipcCalls.push({channel,args});if(channel==='desktop-sync-get-settings')return{enabled:false,baseUrl:'https://synthetic.invalid/dav/',folder:'Synthetic',username:'',hasPassword:false};if(channel==='journal-capabilities')return{location:false,weather:true,recording:true,reminders:true,systemAuthentication:false};if(channel==='journal-device-info')return{name:'MacBook Air (15-inch, M4, 2025)',platform:'darwin',osVersion:'test',appVersion:'test'};if(channel==='journal-get-reminder'||channel==='journal-set-reminder')return args||{enabled:false,time:'21:00',message:'Synthetic'};if(channel==='journal-authenticate')return{available:false,success:false};return{status:'canceled'};}};
const nofs={existsSync:()=>false,mkdirSync(){},readFileSync(){throw Error('Synthetic fs refuses all reads');},writeFileSync(){throw Error('Synthetic fs refuses all writes');},readdirSync:()=>[],unlinkSync(){throw Error('Synthetic fs refuses all removals');}};
window.require=name=>{if(name==='electron')return{ipcRenderer:ipc};if(name==='fs')return nofs;if(name==='path')return{join:(...v)=>v.join('/')};throw Error('Synthetic require rejected '+name);};},initial);
await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.ChronicleJournalDesktop&&window.ChronicleJournalSettings&&window.activeWorkspace==='journal');await page.evaluate(()=>{diaryMedia=null;const files=new Map(),urls=new Map();window.createDesktopMediaStore=()=>CalendarMediaStore.create({autoFlush:false,storage:{has:async n=>files.has(n),write:async(n,b)=>files.set(n,new Uint8Array(b)),readBase64:async n=>files.has(n)?CalendarMediaStore.bytesToBase64(files.get(n)):null,url:async(n,mime)=>{if(!urls.has(n))urls.set(n,URL.createObjectURL(new Blob([files.get(n)],{type:mime||'image/png'})));return urls.get(n);},list:async()=>[...files.keys()],remove:async n=>files.delete(n)}});});
t.after(async()=>{await context.close();assert.deepEqual(errors,[],'页面不可出现未捕获异常');assert.deepEqual(external,[],'合成编辑测试不得请求外网');});return{page,external,initial};}
async function open(page,id=null){await page.evaluate(id=>openDiaryEditor(id),id);await page.locator('#diaryEditorOverlay').waitFor({state:'visible'});await page.waitForFunction(()=>document.activeElement===document.getElementById('diaryTitle'));}
async function save(page){await page.locator('#diaryEditorOverlay .primary-btn').click();await page.locator('#diaryEditorOverlay').waitFor({state:'hidden'});}
async function outside(page){await page.locator('#diaryEditorOverlay').click({position:{x:4,y:4}});await page.locator('#diaryEditorOverlay').waitFor({state:'hidden'});}
async function snapshot(page,id){return page.evaluate(id=>{const e=loadDiaryDoc().diary.entries[id];return{entry:e,body:ChronicleDiaryNative.visibleBody(e.content),details:ChronicleDiaryNative.detailsForEntry(e),source:ChronicleDiarySource.unpack(e.content).source,capsule:ChronicleDiarySource.unpack(e.content).capsule};},id);}

async function bodySelection(page, text, start, end = start, direction = 'none') {
    await page.evaluate(({ text, start, end, direction }) => {
        const input = document.getElementById('diaryContent');
        if (text !== null) input.value = text;
        input.focus(); input.setSelectionRange(start, end, direction);
    }, { text, start, end, direction });
}
async function bodyState(page) {
    return page.locator('#diaryContent').evaluate(input => ({ value: input.value, start: input.selectionStart,
        end: input.selectionEnd, direction: input.selectionDirection, focused: document.activeElement === input }));
}

async function markdownMode(page) {
    await page.locator('#journalFormat').selectOption('markdown');
    await page.locator('#diaryContent').scrollIntoViewIfNeeded();
}

test('Markdown 工具栏只在启用时出现，格式切换与打开不改变原文', async t => {
    const {page}=await fixture(t);await open(page,'ordinary');
    const raw=await page.locator('#diaryContent').inputValue();
    assert.equal(await page.locator('.cmd-toolbar').isVisible(),false);
    await page.locator('#journalAttachmentSection > summary').click();assert.equal(await page.locator('#journalPlainPreviewButton').count(),0,'纯文本预览已去掉');
    assert.deepEqual(await page.locator('#journalEditorTools > button').allTextContents(),['复制正文','保存为模板','编辑历史'],'工具全部平铺，朗读、插入时间已去掉');
    await page.locator('#journalAttachmentSection > summary').click();
    await markdownMode(page);assert.equal(await page.locator('.cmd-toolbar').isVisible(),true);
    assert.equal(await page.locator('#diaryContent').inputValue(),raw);
    const rects=await page.evaluate(()=>({toolbar:document.querySelector('.cmd-toolbar').getBoundingClientRect().toJSON(),body:document.getElementById('diaryContent').getBoundingClientRect().toJSON()}));
    assert(rects.toolbar.bottom<=rects.body.y+1 && rects.body.y-rects.toolbar.bottom<=12, 'Markdown 工具栏紧贴正文上方');
    assert.equal(await page.locator('.cmd-toolbar').count(),1, '只保留正文上方的一套格式工具');
    assert.equal(await page.locator('#journalEditorTools select').count(),0,'没有“更多工具”二级菜单');
    assert.equal(await page.locator('#journalEditorTools').getByRole('button',{name:/粗体|列表|标题/}).count(),0,'附件工具不能重复出现 Markdown 格式入口');
    await page.locator('#journalFormat').selectOption('plain');assert.equal(await page.locator('.cmd-toolbar').isVisible(),false);
    await outside(page);const saved=await snapshot(page,'ordinary');assert.equal(saved.body,raw);assert.equal(saved.details.format,'plain');
});

test('Markdown 点选格式保留选区，支持撤销重做和再次取消格式',async t=>{
    const{page}=await fixture(t);await open(page,'ordinary');await markdownMode(page);
    await bodySelection(page,'这是重点文字',2,4);
    await page.locator('.cmd-button[data-command=bold]').click();
    assert.equal((await bodyState(page)).value,'这是**重点**文字');
    assert.equal((await bodyState(page)).start,4);assert.equal((await bodyState(page)).end,6);
    await page.keyboard.press('Meta+z');assert.equal((await bodyState(page)).value,'这是重点文字');
    await page.keyboard.press('Meta+Shift+z');assert.equal((await bodyState(page)).value,'这是**重点**文字');
    await bodySelection(page,null,4,6);await page.locator('.cmd-button[data-command=bold]').click();assert.equal((await bodyState(page)).value,'这是重点文字');
    await bodySelection(page,null,2,4);await page.keyboard.press('Meta+i');assert.equal((await bodyState(page)).value,'这是*重点*文字');
    await save(page);assert.equal((await snapshot(page,'ordinary')).body,'这是*重点*文字');
});

test('Markdown 自动延续编号和复选列表，空项退出；输入法组合不拦截回车',async t=>{
    const{page}=await fixture(t);await open(page,'ordinary');await markdownMode(page);
    await bodySelection(page,'3. 第一项',6);await page.keyboard.press('Enter');assert.equal((await bodyState(page)).value,'3. 第一项\n4. ');
    await page.keyboard.press('Enter');assert.equal((await bodyState(page)).value,'3. 第一项\n');
    await bodySelection(page,'- [x] 已完成',9);await page.keyboard.press('Enter');assert.equal((await bodyState(page)).value,'- [x] 已完成\n- [ ] ');
    const result=await page.evaluate(()=>{const area=document.getElementById('diaryContent');area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));const enter=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});area.dispatchEvent(enter);area.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));return{prevented:enter.defaultPrevented,value:area.value};});
    assert.equal(result.prevented,false);assert.equal(result.value,'- [x] 已完成\n- [ ] ');
});

test('Markdown 链接面板保持选区，拒绝脚本地址并一次撤销',async t=>{
    const{page}=await fixture(t);await open(page,'ordinary');await markdownMode(page);await bodySelection(page,'读一篇文章。',1,5);
    await page.locator('.cmd-button[data-command=link]').click();
    await page.getByLabel('链接地址',{exact:true}).fill('javascript:alert(1)');await page.locator('.cmd-link-form').getByRole('button',{name:'插入链接',exact:true}).click();assert.equal((await bodyState(page)).value,'读一篇文章。');
    await page.getByLabel('链接地址',{exact:true}).fill('https://example.com/read');await page.locator('.cmd-link-form').getByRole('button',{name:'插入链接',exact:true}).click();assert.equal((await bodyState(page)).value,'读[一篇文章](https://example.com/read)。');
    await page.keyboard.press('Meta+z');assert.equal((await bodyState(page)).value,'读一篇文章。');
});

for(const width of [480,600,1300])test('Markdown 编辑与实时对照可用且不挤出窗口 '+width,async t=>{
    const{page}=await fixture(t,width);await open(page,'ordinary');await markdownMode(page);
    const controls=await page.evaluate(()=>{const rect=id=>document.getElementById(id).getBoundingClientRect().toJSON();return{mood:rect('journalMood'),format:rect('journalFormat'),category:rect('diaryCategory'),tags:document.querySelector('.journal-primary-tags').getBoundingClientRect().toJSON(),toolbar:document.querySelector('.cmd-toolbar').getBoundingClientRect().toJSON(),body:rect('diaryContent')};});
    assert(Math.abs(controls.category.y-controls.format.y)<=1 && controls.category.right<controls.format.x,'窄屏和宽屏类别与正文格式都相邻同排');
    assert.equal(await page.locator('#journalMood').evaluate(node=>node.closest('details')?.id),'journalNativeEditor','心情收在折叠菜单里');
    assert(controls.tags.y>controls.format.bottom);assert(controls.body.y-controls.toolbar.bottom>=-1 && controls.body.y-controls.toolbar.bottom<=12,'工具栏紧贴正文');
    const body='# 秋日的一页\n\n今天读了几页书，给生活留一点空白。\n\n- [x] 完成今天的计划\n- [ ] 记录新的想法\n\n> 慢一点，也会走到。';
    await page.locator('#diaryContent').fill(body);await page.locator('.cmd-modes [data-mode=split]').click();assert.equal(await page.locator('.cmd-preview h1').textContent(),'秋日的一页');
    await page.locator('#diaryContent').fill(body+'\n\n**新的进展**');await page.clock.runFor(200);assert.equal(await page.locator('.cmd-preview strong').textContent(),'新的进展');
    const shape=await page.evaluate(()=>{const a=document.getElementById('diaryContent').getBoundingClientRect(),b=document.querySelector('.cmd-preview').getBoundingClientRect(),panel=document.querySelector('#diaryEditorOverlay .diary-editor-body');return{source:a.toJSON(),preview:b.toJSON(),overflow:panel.scrollWidth-panel.clientWidth};});assert(shape.overflow<=1);if(width>720)assert(shape.source.right<=shape.preview.x+1);else assert(shape.source.bottom<=shape.preview.y+1);
    const dir=path.join(root,'.mac-build/editor-2.6.1-preview');fs.mkdirSync(dir,{recursive:true});await page.locator('.cmd-toolbar').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(dir,'markdown-'+width+'.png')});
    await page.locator('.cmd-modes [data-mode=preview]').click();assert.equal(await page.locator('#diaryContent').isVisible(),false);assert.equal(await page.locator('.cmd-preview').isVisible(),true);await page.locator('.cmd-modes [data-mode=edit]').click();assert.equal(await page.locator('#diaryContent').inputValue(),body+'\n\n**新的进展**');
});

test('打开后立即编辑正文不会被延迟自动聚焦夺走或写进标题', async t => {
    const { page } = await fixture(t);
    await page.evaluate(() => {
        openDiaryEditor(null);
        const title = document.getElementById('diaryTitle'), body = document.getElementById('diaryContent');
        title.value = '合成新日记'; body.focus(); body.setSelectionRange(0, 0);
    });
    await page.clock.runFor(70);
    await page.keyboard.insertText('立即输入正文');
    const result = await page.evaluate(() => ({ title: document.getElementById('diaryTitle').value,
        body: document.getElementById('diaryContent').value, active: document.activeElement.id }));
    assert.deepEqual(result, { title: '合成新日记', body: '立即输入正文', active: 'diaryContent' });
});

test('正文普通Tab插入四空格，bind去重且原生撤销重做可用', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    await page.evaluate(() => {
        const input = document.getElementById('diaryContent');
        ChronicleTextIndent.bind(input); ChronicleTextIndent.bind(input);
        window.__bodyInputEvents = 0; input.addEventListener('input', () => __bodyInputEvents++);
    });
    await bodySelection(page, 'alpha beta', 5);
    await page.keyboard.press('Tab');
    const changed = await bodyState(page); assert.equal(changed.value, 'alpha     beta'); assert.equal(changed.start, 9); assert.equal(changed.end, 9); assert.equal(changed.focused, true);
    assert.equal(await page.evaluate(() => __bodyInputEvents), 1);
    await page.keyboard.press('Meta+z');
    assert.equal((await bodyState(page)).value, 'alpha beta');
    assert.equal((await bodyState(page)).focused, true);
    await page.keyboard.press('Meta+Shift+z');
    assert.equal((await bodyState(page)).value, 'alpha     beta');
});

test('反向多行选择缩进后ShiftTab精确恢复，不修改终点下一行', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    const original = 'alpha\nbeta\ngamma';
    await bodySelection(page, original, 0, 11, 'backward');
    await page.keyboard.press('Tab');
    let state = await bodyState(page);
    assert.equal(state.value, '    alpha\n    beta\ngamma');
    assert.equal(state.direction, 'backward'); assert.equal(state.focused, true);
    await page.keyboard.press('Shift+Tab');
    state = await bodyState(page);
    assert.equal(state.value, original); assert.equal(state.direction, 'backward'); assert.equal(state.focused, true);
    assert.equal(state.start, 0); assert.equal(state.end, 11);
});

test('ShiftTab逐行移除一个Tab或最多四空格，保留其余缩进与空行', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    const original = '  first\n\tsecond\n      third\n\nlast';
    await bodySelection(page, original, 0, original.length);
    await page.keyboard.press('Shift+Tab');
    assert.equal((await bodyState(page)).value, 'first\nsecond\n  third\n\nlast');
    assert.equal((await bodyState(page)).focused, true);
    await page.keyboard.press('Meta+z');
    assert.equal((await bodyState(page)).value, original);
});

test('单行非空选择缩进保留选中文字，光标反缩进不删除正文', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    await bodySelection(page, 'hello world', 2, 7);
    await page.keyboard.press('Tab');
    assert.equal((await bodyState(page)).value, '    hello world');
    await bodySelection(page, null, 8);
    await page.keyboard.press('Shift+Tab');
    assert.equal((await bodyState(page)).value, 'hello world');
    assert.equal((await bodyState(page)).start, 4);
});

test('IME composing、229、修饰键和只读不被接管，标题Tab仍正常切换焦点', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    const result = await page.evaluate(() => {
        const input = document.getElementById('diaryContent'); input.value = '中文正文';
        input.focus(); input.setSelectionRange(0, 0);
        const cases = [];
        for (const init of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
            const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...init });
            input.dispatchEvent(event); cases.push({ prevented: event.defaultPrevented, value: input.value });
        }
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhong' }));
        const composing = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        input.dispatchEvent(composing); cases.push({ prevented: composing.defaultPrevented, value: input.value });
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }));
        input.readOnly = true; const readonly = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        input.dispatchEvent(readonly); cases.push({ prevented: readonly.defaultPrevented, value: input.value }); input.readOnly = false;
        return cases;
    });
    for (const entry of result) assert.deepEqual(entry, { prevented: false, value: '中文正文' });
    await page.locator('#diaryTitle').focus(); await page.keyboard.press('Tab');
    assert.equal(await page.locator('#diaryTitle').evaluate(node => document.activeElement === node), false);
    assert.equal(await page.locator('#diaryContent').inputValue(), '中文正文');
});

test('正文Tab和Unicode表情可撤销保存，Source封存和原有元数据保持不变', async t => {
    const { page } = await fixture(t); const before = await snapshot(page, 'imported'); await open(page, 'imported');
    await bodySelection(page, null, 0); await page.keyboard.press('Tab');
    const indented = '    ' + before.body;
    await bodySelection(page, null, indented.length); await page.keyboard.insertText('🤦‍♂️ ');
    assert.equal((await bodyState(page)).value, indented + '🤦‍♂️ ');
    await page.keyboard.press('Meta+z'); assert.equal((await bodyState(page)).value, indented);
    await page.keyboard.press('Meta+Shift+z'); assert.equal((await bodyState(page)).value, indented + '🤦‍♂️ ');
    await page.locator('#diaryEmojiButton').click();
    assert.equal(await page.locator('.chronicle-emoji-picker img').count(), 0);
    assert.equal(await page.locator('.chronicle-emoji-picker button[title="男士捂脸"]').textContent(), '🤦‍♂️');
    await page.locator('.chronicle-emoji-picker button[title="捂眼偷看"]').click();
    assert.equal((await bodyState(page)).value, indented + '🤦‍♂️ 🫣');
    await page.keyboard.press('Meta+z'); assert.equal((await bodyState(page)).value, indented + '🤦‍♂️ ');
    await page.keyboard.press('Meta+Shift+z'); assert.equal((await bodyState(page)).value, indented + '🤦‍♂️ 🫣');
    await save(page);
    const saved = await snapshot(page, 'imported');
    assert.equal(saved.body, indented + '🤦‍♂️ 🫣');
    assert.equal(saved.capsule, before.capsule); assert.deepEqual(saved.source, before.source);
    assert.equal(saved.details.occurredAt, before.details.occurredAt);
    assert.equal(saved.details.recordedAt, before.details.recordedAt);
    assert.deepEqual(saved.details.location, before.details.location);
    assert.equal(saved.details.device.name, before.details.device.name);
    await open(page, 'imported'); assert.equal(await page.locator('#diaryContent').inputValue(), saved.body);
});

test('Esc后Tab交还焦点导航，不关闭编辑器或丢正文，重新聚焦后继续缩进', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    await bodySelection(page, '保留的正文', 0); await page.keyboard.press('Escape');
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    await page.keyboard.press('Tab');
    assert.equal((await bodyState(page)).value, '保留的正文'); assert.equal((await bodyState(page)).focused, false);
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    await page.locator('#diaryContent').focus(); await page.keyboard.press('Tab');
    assert.equal((await bodyState(page)).value, '    保留的正文');
});

test('标题栏按 Esc 关闭编辑器但未保存输入留在草稿箱；“取消”仍明确丢弃', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    await page.locator('#diaryTitle').fill('Esc 前输入的标题'); await page.locator('#diaryContent').fill('Esc 前输入的正文');
    await page.locator('#diaryTitle').focus(); await page.keyboard.press('Escape');
    await page.locator('#diaryEditorOverlay').waitFor({ state: 'hidden' });
    const kept = await page.evaluate(() => Object.values(JSON.parse(appStorage.getItem('chronicleDiaryDrafts') || '{}')));
    assert.equal(kept.length, 1); assert.equal(kept[0].entryId, 'ordinary'); assert.equal(kept[0].title, 'Esc 前输入的标题'); assert.equal(kept[0].body, 'Esc 前输入的正文');
    assert.equal(await page.evaluate(() => ChronicleDiaryNative.visibleBody(loadDiaryDoc().diary.entries.ordinary.content)), '普通内容');
    await open(page, 'ordinary'); await page.locator('#diaryTitle').fill('取消前的标题');
    await page.evaluate(() => window.ChronicleJournalDesktop && document.querySelector('#diaryEditorOverlay .ghost-btn[onclick="closeDiaryEditor()"]').click());
    await page.locator('#diaryEditorOverlay').waitFor({ state: 'hidden' });
    const afterCancel = await page.evaluate(() => Object.values(JSON.parse(appStorage.getItem('chronicleDiaryDrafts') || '{}')).map(draft => draft.title));
    assert.deepEqual(afterCancel, ['Esc 前输入的标题']);
});

test('输入法组字中的 Esc 只取消组字，不关闭编辑器', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    await page.locator('#diaryTitle').fill('组字中');
    await page.evaluate(() => document.getElementById('diaryTitle').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })));
    await page.evaluate(() => document.getElementById('diaryTitle').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true })));
    assert.equal(await page.locator('#diaryEditorOverlay').isVisible(), true);
    assert.equal(await page.locator('#diaryTitle').inputValue(), '组字中');
});

test('正文缩进不改变已选择的滚动位置', async t => {
    const { page } = await fixture(t); await open(page, 'ordinary');
    const text = Array.from({ length: 120 }, (_, index) => 'Synthetic line ' + index).join('\n');
    await bodySelection(page, text, text.length);
    const before = await page.locator('#diaryContent').evaluate(input => { input.scrollTop = 180; return input.scrollTop; });
    assert(before > 0); await page.keyboard.press('Tab');
    const after = await page.locator('#diaryContent').evaluate(input => input.scrollTop);
    assert(Math.abs(after - before) <= 1); assert.equal((await bodyState(page)).focused, true);
});

for (const width of [600, 1300]) {
    test('标题独占大粗体、正文在元信息前，卡片完整边界与间距：' + width + 'px', async t => {
        const { page } = await fixture(t, width);
        await page.evaluate(() => {
            CalendarSyncModel.saveDiaryEntry(loadDiaryDoc(), { id: 'long-card', date: '2026-10-3', title: 'A'.repeat(110),
                content: '这是用于验证卡片换行与边界的合成记录。\n'.repeat(5), tags: ['生活', '写作'] });
            saveDiaryDoc(); renderDiaryList();
        });
        const cards = await page.locator('#diaryList .diary-card').evaluateAll(nodes => nodes.slice(0, 3).map(node => {
            const style = getComputedStyle(node), rect = node.getBoundingClientRect(), list = node.parentElement.getBoundingClientRect();
            return { x: rect.x, right: rect.right, y: rect.y, bottom: rect.bottom, listX: list.x, listRight: list.right,
                borders: ['Top','Right','Bottom','Left'].map(side => parseFloat(style['border' + side + 'Width'])),
                radius: parseFloat(style.borderRadius), background: style.backgroundColor, overflow: node.scrollWidth > node.clientWidth + 1 };
        }));
        assert.equal(cards.length, 3);
        for (const card of cards) { assert(card.borders.every(value => value >= 1)); assert(card.radius >= 10);
            assert.notEqual(card.background, 'rgba(0, 0, 0, 0)'); assert(card.x >= card.listX - 1 && card.right <= card.listRight + 1); assert.equal(card.overflow, false); }
        /* 卡片之间留 8px（2026-11 收紧间距，原为 12px），仍然四边分离。 */
        for (let i = 1; i < cards.length; i++) assert(cards[i].y - cards[i - 1].bottom >= 6);
        const screenshotDir = path.join(root, '.mac-build/journal-writing-verification'); fs.mkdirSync(screenshotDir, { recursive: true });
        await page.screenshot({ path: path.join(screenshotDir, 'cards-' + width + '.png') });
        await open(page, 'ordinary');
        await page.locator('#diaryTitle').fill('秋日里的片刻安静');
        await page.locator('#diaryContent').fill('今天放慢脚步，读了几页书。\n\n把工作完成，也给生活留一点空白。');
        const layout = await page.evaluate(() => {
            const title = document.getElementById('diaryTitle'), body = document.getElementById('diaryContent'), style = getComputedStyle(title);
            const rect = node => node.getBoundingClientRect().toJSON();
            return { title: rect(title), body: rect(body), fontSize: parseFloat(style.fontSize), weight: Number(style.fontWeight),
                afterBody: ['diaryDate','diaryCategory','journalNativeEditor'].every(id => Boolean(body.compareDocumentPosition(document.getElementById(id)) & Node.DOCUMENT_POSITION_FOLLOWING)),
                previewAfterBody: Boolean(body.compareDocumentPosition(document.getElementById('journalReadPreview')) & Node.DOCUMENT_POSITION_FOLLOWING) };
        });
        assert(layout.afterBody && layout.previewAfterBody); assert(layout.weight >= 700);
        assert(layout.fontSize >= (width < 800 ? 22 : 26));
        assert(layout.title.width >= layout.body.width * .9); assert(layout.title.bottom <= layout.body.y + 1);
        await page.screenshot({ path: path.join(screenshotDir, 'editor-' + width + '.png') });
        const metadata = await page.evaluate(() => {
            const rect = id => document.getElementById(id).getBoundingClientRect().toJSON();
            const tags = document.querySelector('.journal-primary-tags').getBoundingClientRect();
            const pane = document.querySelector('#diaryEditorOverlay .diary-editor-body');
            return { date: rect('diaryDate'), time: rect('journalTime'), category: rect('diaryCategory'), mood: rect('journalMood'), format: rect('journalFormat'), tagsTop: tags.top, tagsBottom: tags.bottom,
                folds: [...pane.querySelectorAll('details.journal-secondary')].map(node => ({ id: node.id, open: node.open, label: node.querySelector('summary').textContent.trim() })),
                overflow: pane.scrollWidth - pane.clientWidth };
        });
        assert(Math.abs(metadata.date.y - metadata.time.y) <= 1 && metadata.date.right < metadata.time.x, '日期与时间同排');
        assert(Math.abs(metadata.time.y-metadata.category.y)<=1 && metadata.time.right<metadata.category.x, '日期、时间、类别在第一排');
        assert(Math.abs(metadata.category.y-metadata.format.y)<=1 && metadata.category.right<metadata.format.x, '正文格式与日期、时间、类别同排');
        assert.equal(await page.locator('#journalMood').evaluate(node=>node.closest('details')?.id),'journalNativeEditor','心情收在“心情、地点、天气与记录信息”里');
        const bottom=Math.max(metadata.date.bottom,metadata.time.bottom,metadata.category.bottom,metadata.format.bottom);
        assert(metadata.tagsTop >= bottom && metadata.tagsTop-bottom<=20, '标签紧随常用信息区域');
        assert.deepEqual(metadata.folds.map(node => node.id), ['journalDisplaySection', 'journalAttachmentSection', 'journalNativeEditor']);
        assert.deepEqual(metadata.folds.map(node=>node.label), ['显示选项','附件与工具','心情、地点、天气与记录信息']);
        assert(metadata.folds.every(node => !node.open)); assert(metadata.overflow <= 1);
        assert.equal(await page.locator('#journalMood').isVisible(),false,'折叠时不显示心情');
        assert.equal(await page.locator('#journalFormat').isVisible(),true);
        assert.equal(await page.locator('#journalFormat').evaluate(node=>node.closest('details')),null);
        await page.locator('#journalNativeEditor > summary').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(screenshotDir, 'editor-details-' + width + '.png') });
        const previewDir=path.join(root,'.mac-build/editor-2.6.1-preview');fs.mkdirSync(previewDir,{recursive:true});
        await page.screenshot({path:path.join(previewDir,'desktop-'+width+'-collapsed.png')});
        await page.locator('#journalNativeEditor > summary').click();
        assert.equal(await page.locator('#journalMood').isVisible(), true);
        assert.equal(await page.locator('#journalAddress').isVisible(), true);
        await page.locator('#journalNativeEditor > summary').click();
        await page.locator('#journalDisplaySection > summary').click();
        for(const id of ['journalFormat','journalBackground','journalPinned','journalHidden'])assert.equal(await page.locator('#'+id).isVisible(),true);
        await page.locator('#journalDisplaySection > summary').click();
        await page.locator('#journalAttachmentSection > summary').click();
        // 图片直接插在正文里（正文下方的“＋ 图片”），附件里不再单独加图片。
        assert.equal(await page.locator('#journalAttachmentSection').getByRole('button', { name: '添加图片', exact: true }).count(), 0);
        assert.equal(await page.locator('.diary-writing-tools #diaryImageButton').isVisible(), true);
        assert.equal(await page.locator('#journalEditorTools').evaluate(node=>node.closest('details').id),'journalAttachmentSection');
        const mediaButtons=await page.locator('#journalMediaTools > button').evaluateAll(nodes=>nodes.map(node=>{const rect=node.getBoundingClientRect();return{text:node.textContent.trim(),x:rect.x,y:rect.y,height:rect.height,width:rect.width,right:rect.right};}));
        assert.deepEqual(mediaButtons.map(button=>button.text),['添加文件','录音 / 停止']);
        assert(mediaButtons.every(button=>Math.abs(button.y-mediaButtons[0].y)<=1&&Math.abs(button.height-mediaButtons[0].height)<=1&&button.height>=36),'媒体按钮应同排同高');
        assert(mediaButtons[0].right<mediaButtons[1].x);
        fs.writeFileSync(path.join(previewDir,'geometry-'+width+'.json'),JSON.stringify({viewport:{width,height:1000},metadata,mediaButtons},null,2)+'\n');
        assert.equal(await page.locator('#journalEditorTools').getByRole('button', { name: '预览', exact: true }).count(), 0);
        await page.locator('#journalDisplaySection > summary').click();await page.locator('#journalNativeEditor > summary').click();
        assert.equal(await page.locator('#diaryEditorOverlay details.journal-secondary[open]').count(),3);
        await page.locator('#journalDisplaySection > summary').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(previewDir,'desktop-'+width+'-expanded-top.png')});
        await page.locator('#journalNativeEditor .journal-record-info').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(previewDir,'desktop-'+width+'-expanded-bottom.png')});
        await page.evaluate(() => closeDiaryEditor());
        await page.evaluate(() => {
            const type = ChronicleDiaryEvents.saveEventType(loadDiaryDoc(), { eventType: { name: '合成学习时长', kind: 'number', unit: '小时' } });
            ChronicleJournalDesktop.newEvent(type.id);
        });
        const value = page.locator('#journalEventFields [data-event-field="value"]');
        assert.equal(await value.isVisible(), true, '事件必填字段不能被折叠');
        assert.equal(await value.evaluate(node => Boolean(node.closest('details'))), false);
        await value.fill('2.5');
        assert.equal(await page.locator('#journalNativeEditor').evaluate(node => node.open), false);
        await page.locator('#journalEventFields').evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: path.join(screenshotDir, 'editor-event-' + width + '.png') });
    });
}

test('背景颜色可以恢复默认：保存后去掉自定义底色，其余信息不变', async t => {
    const {page}=await fixture(t);await open(page,'ordinary');
    await page.locator('#journalDisplaySection > summary').click();
    assert.equal(await page.locator('#journalBackgroundReset').isDisabled(),true,'没有自定义颜色时不可点');
    await page.locator('#journalBackground').evaluate(node=>{node.value='#c08080';node.dispatchEvent(new Event('input',{bubbles:true}));});
    assert.equal(await page.locator('#journalBackgroundReset').isDisabled(),false);
    await outside(page);let saved=await snapshot(page,'ordinary');assert.equal(saved.details.appearance.color,'#c08080');
    const before=saved.details;
    await open(page,'ordinary');await page.locator('#journalDisplaySection > summary').click();
    assert.equal(await page.locator('#journalBackground').inputValue(),'#c08080');
    await page.locator('#journalBackgroundReset').click();assert.equal(await page.locator('#journalBackgroundReset').isDisabled(),true);
    await outside(page);saved=await snapshot(page,'ordinary');
    assert.equal(saved.details.appearance.color,'','恢复为主题默认颜色');
    assert.deepEqual({...saved.details,appearance:null,modifiedAt:0},{...before,appearance:null,modifiedAt:0});
    await open(page,'ordinary');await page.locator('#journalDisplaySection > summary').click();
    assert.equal(await page.locator('#journalBackgroundReset').isDisabled(),true);
    await page.locator('#journalBackground').evaluate(node=>{node.value='#8090c0';node.dispatchEvent(new Event('input',{bubbles:true}));});
    await outside(page);saved=await snapshot(page,'ordinary');assert.equal(saved.details.appearance.color,'#8090c0','恢复默认后仍可重新选色');
});
