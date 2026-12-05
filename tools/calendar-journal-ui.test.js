'use strict';
// Desktop source UI with synthetic browser storage; no real files, cloud or OS prompts.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model'), Native = require('../shared/diary-native'), Links = require('../shared/calendar-journal');
const root = path.resolve(__dirname, '..'), date = '2026-10-3';
let server, browser, origin;
function seed(linked = false) {
    const tables = { main: { name: '合成日历', data: { [date]: { text: '日期格原文', color: 'blue', tags: ['格标签'], fontSize: 21 } }, todoData: {}, todos: [] },
        other: { name: '另一合成表', data: {}, todoData: {}, todos: [] } };
    const doc = Model.docFromLegacy(tables, ['格标签'], 100), now = Date.parse('2026-10-03T09:00:01.234+08:00');
    doc.diary.categories.personal = { name: '个人分类', order: 0, updatedAt: 100 };
    for (const [id, entryDate, title, extra] of [['ordinary',date,'当天普通日记',{}],['other-day','2026-10-2','别天日记',{}],['hidden',date,'隐藏秘密',{hidden:true}],['trash',date,'垃圾秘密',{trashedAt:now}],['event',date,'事件不是日记',{recordKind:'event',event:{kind:'text',text:'合成事件'}}]]) {
        const occurredAt = Native.timestampForDateTime(entryDate, '09:00', 'Asia/Shanghai', now);
        Model.saveDiaryEntry(doc, { id, date: entryDate, title, content: id === 'ordinary' ? '前中文后' : '合成正文',
            category: '', tags: [], images: [], details: { ...Native.createDetails({ now: occurredAt, timeZone:'Asia/Shanghai',device:{name:'合成首记设备'} }), ...extra } });
    }
    let linkId = null;
    if (linked) {
        linkId = Links.setLinked(doc, { tableId: 'main', dateKey: date, enabled: true }).id;
        const entry = doc.diary.entries[linkId];
        Model.saveDiaryEntry(doc, { ...entry, id: linkId, category:'personal', tags:['日记标签'], details:{device:{name:'原设备'},weather:{condition:'晴'}} });
    }
    return { tables, doc, linkId };
}
before(async () => {
    server = http.createServer((req,res) => { const pathname = new URL(req.url,'http://localhost').pathname;
        if (pathname !== '/index.html' && !/^\/(scripts|shared|styles|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(js|css)$/.test(pathname)) { res.writeHead(404).end(); return; }
        try { res.setHeader('Content-Type',pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(path.join(root,pathname))); } catch (_) { res.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});
async function fixture(t, linked = false) {
    const context=await browser.newContext({viewport:{width:1300,height:1100},timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce'}),initial=seed(linked),errors=[];
    await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
    const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>dialog.accept());await page.clock.install({time:new Date('2026-10-03T04:05:06.789Z')});
    await page.addInitScript(initial=>{for(const[key,value]of Object.entries({calendarTables:JSON.stringify(initial.tables),currentTableId:'main',customTags:'["格标签"]',syncDoc:JSON.stringify(initial.doc),activeWorkspace:'calendar',journalAutoContext:'off',journalView:'list',globalFontSize:'15'}))localStorage.setItem(key,value);},initial);
    await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.ChronicleCalendarDay&&window.ChronicleJournalDesktop&&window.activeWorkspace==='calendar');
    await page.evaluate(()=>{window.getDiaryMedia=()=>null;window.__notifies=0;window.calendarSyncEngine={notifyLocalChange(){window.__notifies++;},flushLocal:async()=>{}};});
    t.after(async()=>{await context.close();assert.deepEqual(errors,[],'界面没有未处理异常');});return {page,initial};
}
async function openDate(page){await page.evaluate(()=>openEditor(2026,9,3));await page.locator('#editOverlay').waitFor({state:'visible'});}
async function confirmDate(page){await page.locator('#editOverlay .confirm').click();await page.locator('#editOverlay').waitFor({state:'hidden'});}
async function openDiary(page,id='ordinary'){await page.evaluate(id=>openDiaryEditor(id),id);await page.locator('#diaryEditorOverlay').waitFor({state:'visible'});}
async function saveDiary(page){await page.locator('#diaryEditorOverlay .primary-btn').click();await page.locator('#diaryEditorOverlay').waitFor({state:'hidden'});}
async function state(page){return page.evaluate(()=>({doc:JSON.parse(JSON.stringify(loadDiaryDoc())),tables:JSON.parse(JSON.stringify(tables)),stored:appStorage.getItem('syncDoc'),savedTables:appStorage.getItem('calendarTables')}));}
async function installGate(page, type){await page.evaluate(type=>{
    window.__gateReached=0;const promise=new Promise(resolve=>window.__releaseGate=resolve);
    if(type==='flush')window.calendarSyncEngine.flushLocal=()=>{window.__gateReached++;return promise;};
    else window.require=name=>{if(name!=='electron')throw Error('Synthetic require refuses '+name);return{ipcRenderer:{invoke:async channel=>{if(channel==='journal-device-info'){window.__gateReached++;await promise;return{name:'等待后设备',platform:'darwin'};}return{};}}};};
},type);}

test('日期面板只列当天可见普通日记，打开日记保留且不提交日期格草稿',async t=>{
 const {page}=await fixture(t);await openDate(page);const before=await state(page);
 assert.equal(await page.locator('#calendarDayJournals .calendar-journal-card').count(),1);assert.match(await page.locator('#calendarDayJournals').innerText(),/当天普通日记/);assert.doesNotMatch(await page.locator('#calendarDayJournals').innerText(),/别天日记|隐藏秘密|垃圾秘密|事件不是日记/);
 await page.locator('#textInput').fill('尚未保存的日期格草稿');await page.locator('#calendarDayJournals').getByRole('button',{name:'打开日记',exact:true}).click();
 // 点开先进阅读页（盖在日期面板上面），点“编辑”才进编辑器；两步都不提交、不丢失日期格里没保存的草稿。
 await page.locator('.diary-reader.show').waitFor({state:'visible'});assert.equal(await page.locator('#diaryEditorOverlay').isVisible(),false);
 assert.equal(await page.locator('.diary-reader.show .diary-reader-text').textContent(),'前中文后');assert.equal(await page.locator('#textInput').inputValue(),'尚未保存的日期格草稿');assert.deepEqual(await state(page),before);
 await page.locator('.diary-reader.show .diary-reader-edit').click();await page.locator('#diaryEditorOverlay').waitFor({state:'visible'});
 assert.equal(await page.locator('#diaryContent').inputValue(),'前中文后');assert.equal(await page.locator('#textInput').inputValue(),'尚未保存的日期格草稿');assert.deepEqual(await state(page),before);
 await page.locator('#diaryEditorOverlay .diary-header-actions').getByRole('button',{name:'取消',exact:true}).click();await page.locator('.diary-reader.show .diary-reader-close').click();
 assert.equal(await page.locator('.diary-reader.show').count(),0);assert.equal(await page.locator('#textInput').inputValue(),'尚未保存的日期格草稿');assert.equal(await page.locator('#editOverlay').isVisible(),true);
});

test('普通保存默认不生成日记；勾选生成唯一篇，重复保存不重复',async t=>{
 const {page}=await fixture(t);await openDate(page);assert.equal(await page.locator('#calendarDiaryLink').isChecked(),false);await page.locator('#textInput').fill('普通格保存');await confirmDate(page);
 assert.equal(await page.evaluate(()=>ChronicleCalendarJournal.getLink(loadDiaryDoc(),'main','2026-10-3')),null);
 await openDate(page);await page.locator('#calendarDiaryLink').check();await confirmDate(page);const first=await page.evaluate(()=>ChronicleCalendarJournal.getLink(loadDiaryDoc(),'main','2026-10-3'));
 assert.ok(first.id);assert.equal(Native.visibleBody(first.content),'普通格保存');await openDate(page);assert.equal(await page.locator('#calendarDiaryLink').isChecked(),true);await confirmDate(page);
 const ids=await page.evaluate(()=>CalendarSyncModel.listDiaryEntries(loadDiaryDoc()).filter(e=>e.details.calendarLink?.active).map(e=>e.id));assert.deepEqual(ids,[first.id]);
});

test('日记编辑回投正文但保留格颜色标签字号和5秒内其他待办',async t=>{
 const {page,initial}=await fixture(t,true);await page.evaluate(()=>{tables.other.todos.push({id:'pending-todo',text:'未物化待办',done:false,createdAt:123});tables.main.data['2026-10-4']={text:'另一格待存',color:'yellow',tags:['另外']};saveTables();});
 await openDiary(page,initial.linkId);await page.locator('#diaryContent').fill('日记入口更新正文');await saveDiary(page);const current=await state(page),cell=current.tables.main.data[date];
 assert.equal(cell.text,'日记入口更新正文');assert.equal(cell.color,'blue');assert.deepEqual(cell.tags,['格标签']);assert.equal(cell.fontSize,21);assert.equal(current.tables.other.todos[0].text,'未物化待办');assert.equal(current.tables.main.data['2026-10-4'].text,'另一格待存');assert.equal(Native.visibleBody(current.doc.diary.entries[initial.linkId].content),'日记入口更新正文');
});

test('日期入口改正文不抹日记元字段；取消勾选移日记到回收站，普通恢复保持独立',async t=>{
 const {page,initial}=await fixture(t,true);await openDate(page);await page.locator('#textInput').fill('日历入口的新正文');await confirmDate(page);let current=await state(page),entry=current.doc.diary.entries[initial.linkId];
 assert.equal(Native.visibleBody(entry.content),'日历入口的新正文');assert.equal(entry.category,'personal');assert.deepEqual(entry.tags,['日记标签']);assert.equal(entry.details.device.name,'原设备');assert.equal(entry.details.weather.condition,'晴');
 await openDiary(page,initial.linkId);assert.equal(await page.locator('#diaryCategory').inputValue(),'personal');assert.equal(await page.locator('#journalNativeEditor').evaluate(node=>node.open),false);await page.locator('#journalNativeEditor > summary').click();assert.equal(await page.locator('#journalWeather').inputValue(),'晴');assert.match(await page.locator('#journalDeviceInfo').innerText(),/原设备/);await page.locator('#diaryEditorOverlay .diary-header-actions').getByRole('button',{name:'取消',exact:true}).click();
 await openDate(page);await page.locator('#calendarDiaryLink').uncheck();await confirmDate(page);current=await state(page);assert.equal(current.doc.diary.entries[initial.linkId].details.calendarLink.active,false);assert.equal(current.tables.main.data[date].text,'日历入口的新正文');assert.equal(Native.visibleBody(current.doc.diary.entries[initial.linkId].content),'日历入口的新正文');
 assert(current.doc.diary.entries[initial.linkId].details.trashedAt>0);assert.equal(await page.evaluate(id=>diaryEntries().some(entry=>entry.id===id),initial.linkId),false);
 await page.evaluate(id=>{CalendarSyncModel.restoreDiaryEntry(loadDiaryDoc(),id);saveDiaryDoc();renderDiaryList();},initial.linkId);
 await openDiary(page,initial.linkId);await page.locator('#diaryContent').fill('断链后的独立日记');await saveDiary(page);assert.equal((await state(page)).tables.main.data[date].text,'日历入口的新正文');
});

for(const gate of ['flush','device'])test('等待'+gate+'期间到达的新远端日记和格元字段保存后仍保留',async t=>{
 const {page}=await fixture(t);await openDate(page);await page.locator('#textInput').fill('本地待关联正文');await page.locator('#calendarDiaryLink').check();await installGate(page,gate);await page.evaluate(()=>{window.__pendingSave=saveEdit();});await page.waitForFunction(()=>window.__gateReached===1);
 await page.evaluate(()=>{const remote=JSON.parse(JSON.stringify(loadDiaryDoc()));CalendarSyncModel.saveDiaryEntry(remote,{id:'arrived-remotely',date:'2026-10-3',title:'等待中远端新增',content:'远端合成正文'});tables.main.data['2026-10-3']={...tables.main.data['2026-10-3'],color:'red',tags:['远端标签'],fontSize:24};remote.tables.main.days['2026-10-3']={...remote.tables.main.days['2026-10-3'],color:'red',tags:['远端标签'],updatedAt:CalendarSyncModel.nextTimestamp()};setDiaryDoc(remote,{render:false,prefetch:false});window.__releaseGate();});
 assert.equal(await page.evaluate(()=>window.__pendingSave),true);await page.locator('#editOverlay').waitFor({state:'hidden'});const current=await state(page);assert.ok(current.doc.diary.entries['arrived-remotely']);assert.equal(current.tables.main.data[date].color,'red');assert.deepEqual(current.tables.main.data[date].tags,['远端标签']);assert.equal(current.tables.main.data[date].fontSize,24);assert.equal(current.tables.main.data[date].text,'本地待关联正文');
});

test('异步等待期间用户继续改表单，不提交旧快照且保留最新草稿供再次保存',async t=>{
 const {page}=await fixture(t);await openDate(page);await page.locator('#textInput').fill('第一版');await page.locator('#calendarDiaryLink').check();await installGate(page,'device');const before=await state(page);await page.evaluate(()=>{window.__pendingSave=saveEdit();});await page.waitForFunction(()=>window.__gateReached===1);await page.locator('#textInput').fill('等待中的最新草稿');await page.evaluate(()=>window.__releaseGate());
 assert.equal(await page.evaluate(()=>window.__pendingSave),false);assert.equal(await page.locator('#editOverlay').isVisible(),true);assert.equal(await page.locator('#textInput').inputValue(),'等待中的最新草稿');assert.match(await page.locator('#calendarJournalStatus').innerText(),/再次保存/);assert.deepEqual(await state(page),before);
 await confirmDate(page);const link=await page.evaluate(()=>ChronicleCalendarJournal.getLink(loadDiaryDoc(),'main','2026-10-3'));assert.equal(Native.visibleBody(link.content),'等待中的最新草稿');
});

test('隐私锁清空当天日记面板并阻止保存，解锁后保留用户已勾回的关联选择',async t=>{
 const {page,initial}=await fixture(t,true);await openDate(page);await page.locator('#calendarDiaryLink').uncheck();await page.locator('#calendarDiaryLink').check();await page.locator('#textInput').fill('锁定前草稿');const before=await state(page);
 await page.evaluate(()=>{window.__locked=true;ChronicleJournalSettings.isLocked=()=>window.__locked;ChronicleJournalSettings.requestUnlock=async()=>false;document.dispatchEvent(new CustomEvent('chronicle-journal-lock-changed'));});
 assert.equal(await page.locator('#calendarDayJournals .calendar-journal-card').count(),0);assert.match(await page.locator('#calendarDayJournals').innerText(),/解锁/);assert.equal(await page.locator('#calendarDiaryLink').isDisabled(),true);assert.equal(await page.evaluate(()=>saveEdit()),false);assert.deepEqual(await state(page),before);
 await page.evaluate(()=>{window.__locked=false;document.dispatchEvent(new CustomEvent('chronicle-journal-lock-changed'));});assert.equal(await page.locator('#calendarDiaryLink').isChecked(),true);assert.equal(await page.locator('#textInput').inputValue(),'锁定前草稿');await confirmDate(page);assert.equal((await state(page)).doc.diary.entries[initial.linkId].details.calendarLink.active,true);
});

test('表情替换光标选区并可一次Undo，中文及光标位置正确',async t=>{
 const {page}=await fixture(t);await openDiary(page);await page.locator('#diaryContent').focus();await page.evaluate(()=>document.getElementById('diaryContent').setSelectionRange(1,3));await page.locator('#diaryEmojiButton').click();await page.getByRole('button',{name:'捂脸 🤦',exact:true}).click();
 assert.equal(await page.locator('#diaryContent').inputValue(),'前🤦后');assert.deepEqual(await page.locator('#diaryContent').evaluate(e=>[e.selectionStart,e.selectionEnd]),[3,3]);assert.equal(await page.locator('.chronicle-emoji-picker').count(),0);await page.locator('#diaryContent').press('ControlOrMeta+z');assert.equal(await page.locator('#diaryContent').inputValue(),'前中文后');assert.equal(await page.locator('#diaryEditorOverlay').isVisible(),true);
});

test('中文组合输入期间不插入表情，结束后可插入；Escape仅关闭表情不关闭编辑器',async t=>{
 const {page}=await fixture(t);await openDiary(page);await page.locator('#diaryContent').dispatchEvent('compositionstart',{data:'zhong'});await page.locator('#diaryEmojiButton').click();assert.equal(await page.locator('.chronicle-emoji-picker').count(),0);assert.equal(await page.locator('#diaryContent').inputValue(),'前中文后');
 await page.locator('#diaryContent').dispatchEvent('compositionend',{data:'中'});await page.locator('#diaryContent').focus();await page.evaluate(()=>document.getElementById('diaryContent').setSelectionRange(4,4));await page.locator('#diaryEmojiButton').click();assert.equal(await page.locator('.chronicle-emoji-picker').count(),1);await page.keyboard.press('Escape');assert.equal(await page.locator('.chronicle-emoji-picker').count(),0);assert.equal(await page.locator('#diaryEditorOverlay').isVisible(),true);assert.equal(await page.locator('#diaryContent').inputValue(),'前中文后');
 await page.locator('#diaryEmojiButton').click();await page.getByRole('button',{name:'捂眼偷看 🫣',exact:true}).click();assert.equal(await page.locator('#diaryContent').inputValue(),'前中文后🫣');
});

test('桌面真实sync-desktop适配器与Worker/Engine：日记派生正文不覆盖较新远端格颜色',async t=>{
 const {page,initial}=await fixture(t,true);
 await page.evaluate(()=>{
  const clone=value=>JSON.parse(JSON.stringify(value));window.process={platform:'darwin'};appStorage.setItem('macSyncDeviceId','synthetic-local');
  let seq=0;const files=new Map([['device-synthetic-local.json',{etag:'own-initial',content:JSON.stringify({doc:clone(loadDiaryDoc())})}]]);window.__memorySyncFiles=files;
  window.__memoryClient={ensureFolder:async()=>{},list:async()=>[...files].map(([name,f])=>({name,etag:f.etag,size:f.content.length})),get:async(name,etag)=>{const f=files.get(name);return !f?{status:404}:f.etag===etag?{status:304,etag}:{status:200,...f};},put:async(name,content)=>{const etag='uploaded-'+(++seq);files.set(name,{etag,content});return{etag};}};
  const settings={enabled:true,baseUrl:'https://synthetic.invalid/dav',username:'synthetic',password:'synthetic',folder:'synthetic',activeInterval:60000,idleInterval:180000,pushDebounceMs:5000};
  const syntheticFs={existsSync:name=>name==='/synthetic/sync-config.json',readFileSync:()=>JSON.stringify(settings),writeFileSync(){},renameSync(){},unlinkSync(){}};
  const ipc={sendSync:name=>name==='get-cloud-sync-enabled'?true:name==='get-data-dir'||name==='get-app-path'?'/synthetic':'',on(){},send(){},invoke:async()=>({name:'合成设备',platform:'darwin'})};
  window.require=name=>{if(name==='electron')return{ipcRenderer:ipc};if(name==='fs')return syntheticFs;if(name==='path')return{join:(...parts)=>parts.join('/')};throw Error('Synthetic host refuses '+name);};
  CalendarWebDAV.create=()=>window.__memoryClient;CalendarWebDAV.createNodeTransport=()=>({});
 });
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'scripts/sync-desktop.js'),'utf8')});
 await page.waitForFunction(()=>window.calendarSyncEngine?.status?.().state==='ok');
 await page.evaluate(()=>{const remote=JSON.parse(JSON.stringify(loadDiaryDoc()));remote.tables.main.days['2026-10-3']={...remote.tables.main.days['2026-10-3'],color:'red',tags:['较新远端标签'],updatedAt:CalendarSyncModel.nextTimestamp()};window.__memorySyncFiles.set('device-remote.json',{etag:'remote-red',content:JSON.stringify({doc:remote})});});
 await openDiary(page,initial.linkId);await page.locator('#diaryContent').fill('日记派生的B正文');await saveDiary(page);
 const pending=await page.evaluate(()=>JSON.parse(appStorage.getItem('pendingLegacyChanges')||'[]'));
 assert.equal(pending.filter(item=>item.path.join('/')==='tables/main/days/2026-10-3').length,0,'production wrapper必须在saveTables通知前ack派生正文');
 await page.evaluate(()=>calendarSyncEngine.syncNow());
 const current=await state(page);assert.equal(current.doc.tables.main.days[date].color,'red');assert.equal(current.tables.main.data[date].color,'red');assert.deepEqual(current.doc.tables.main.days[date].tags,['较新远端标签']);assert.equal(current.tables.main.data[date].text,'日记派生的B正文');assert.equal(Native.visibleBody(current.doc.diary.entries[initial.linkId].content),'日记派生的B正文');
 await page.evaluate(()=>calendarSyncEngine.stop());
});
test('本地冷启动从完整旧镜像恢复，失败不发布半份canonical，后续快路径和新建表均可保存',async t=>{
 const {page}=await fixture(t);await page.evaluate(()=>{
  window.calendarSyncEngine=null;const metadataDoc=CalendarSyncModel.createEmptyDoc();CalendarSyncModel.addCellMetadataSource(metadataDoc,'main','2026-10-3',{id:'legacy-source',origin:'diary',snapshot:{content:'合成旧镜像原文',images:['legacy-image']}});tables.main.calendarMetadata=metadataDoc.calendarMetadata.main;tables.other.todos.push({id:'legacy-todo',text:'合成旧镜像待办',done:false,createdAt:100});saveTables();setDiaryDoc(CalendarSyncModel.createEmptyDoc(),{render:false,prefetch:false});appStorage.setItem('syncDoc',JSON.stringify(loadDiaryDoc()));
  window.__recoveries=0;const apply=CalendarSyncModel.applyLegacyChanges;CalendarSyncModel.applyLegacyChanges=(...args)=>{__recoveries++;return apply(...args);};
  const writer=appStorage.setItem;appStorage.setItem=(key,value)=>{if(key==='syncDoc')throw Error('synthetic recovery storage failure');return writer(key,value);};window.__restoreLocalWriter=()=>appStorage.setItem=writer;
 });await openDate(page);await page.locator('#textInput').fill('首次合成编辑');assert.equal(await page.evaluate(()=>saveEdit()),false);assert.equal(await page.locator('#editOverlay').isVisible(),true);assert.deepEqual((await state(page)).doc.tables,{});
 await page.evaluate(()=>__restoreLocalWriter());await confirmDate(page);let current=await state(page);assert.equal(current.doc.tables.main.days[date].text,'首次合成编辑');assert.equal(current.doc.tables.other.todos['legacy-todo'].text,'合成旧镜像待办');assert.equal(current.doc.calendarMetadata.main[date].sources[0].snapshot.content,'合成旧镜像原文');assert.equal(await page.evaluate(()=>__recoveries),2);
 await openDate(page);await page.locator('#textInput').fill('再次合成编辑');await confirmDate(page);assert.equal(await page.evaluate(()=>__recoveries),2,'稳态单格保存不再扫描完整旧镜像');
 await page.evaluate(()=>{tables.newLocal=createEmptyTable('合成本地新表');currentTableId='newLocal';dayData=tables.newLocal.data;saveTables();renderCalendar();});await openDate(page);await page.locator('#textInput').fill('新表首条合成记录');await confirmDate(page);current=await state(page);assert.equal(current.doc.tables.newLocal.days[date].text,'新表首条合成记录');assert.equal(current.doc.tables.main.days[date].text,'再次合成编辑');assert.equal(current.doc.tables.other.todos['legacy-todo'].text,'合成旧镜像待办');assert.equal(current.doc.calendarMetadata.main[date].sources[0].snapshot.content,'合成旧镜像原文');
});

test('日期面板列出当天创建的备忘录，打开时先保存日期格再跳到那条备忘录',async t=>{
 const {page}=await fixture(t);
 await page.evaluate(()=>{const at=(d,h)=>new Date(2026,9,d,h).getTime();window.__opened=[];window.ChronicleMemoAdapter={list:async()=>[{id:'memo_same',createdAt:at(3,9),title:'当天的备忘',body:'买牛奶\n取快递'},{id:'memo_other',createdAt:at(4,9),title:'第二天的'},{id:'memo_gone',createdAt:at(3,10),deletedAt:at(3,11),title:'已删除'}]};window.ChronicleMemoWorkspace={...(window.ChronicleMemoWorkspace||{}),beforeLeave:async()=>true,setVisible(){},open:async id=>{window.__opened.push(id);}};});
 await openDate(page);await page.locator('#calendarDayMemos').waitFor({state:'visible'});
 assert.match(await page.locator('#calendarDayMemos').innerText(),/当天备忘录 · 1 条[\s\S]*当天的备忘[\s\S]*买牛奶/);assert.doesNotMatch(await page.locator('#calendarDayMemos').innerText(),/第二天的|已删除/);
 await page.locator('#textInput').fill('打开备忘录前写下的内容');
 await page.locator('#calendarDayMemos').getByRole('button',{name:'打开备忘录',exact:true}).click();
 await page.waitForFunction(()=>window.__opened.length===1);
 assert.deepEqual(await page.evaluate(()=>window.__opened),['memo_same']);
 assert.equal(await page.locator('#editOverlay').isVisible(),false,'日期格已保存并关闭');
 assert.equal(await page.evaluate(()=>tables[currentTableId].data['2026-10-3']?.text),'打开备忘录前写下的内容');
 assert.equal(await page.evaluate(()=>window.activeWorkspace),'memos');
});
test('当天没有备忘录或读不到备忘录时不显示这一栏',async t=>{
 const {page}=await fixture(t);
 await page.evaluate(()=>{window.ChronicleMemoAdapter={list:async()=>{throw new Error('服务未就绪');}};});
 await openDate(page);await page.waitForTimeout(50);
 assert.equal(await page.locator('#calendarDayMemos').isVisible(),false);
});
