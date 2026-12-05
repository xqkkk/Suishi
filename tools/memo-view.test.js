'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {chromium}=require('./playwright-i18n.cjs');
const ROOT=path.resolve(__dirname,'..');let browser;
test.before(async()=>{browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});});test.after(()=>browser.close());
async function fixture(t,width=1280){const context=await browser.newContext({viewport:{width,height:900},timezoneId:'Asia/Shanghai'});t.after(()=>context.close());const page=await context.newPage();await context.route('**/*',r=>r.abort());await page.setContent('<body style="margin:0;padding:20px;background:#f1f5f2;font-family:system-ui;box-sizing:border-box"><main id="memos" style="height:840px"></main></body>');for(const file of ['shared/markdown-editor.css','shared/emoji-picker.css','shared/writing-tools.css','shared/diary-markdown.css','shared/diary-reader.css','shared/memo-view.css'])await page.addStyleTag({path:path.join(ROOT,file)});await page.addStyleTag({path:path.join(ROOT,'shared/context-menu.css')});for(const file of ['shared/context-menu.js','shared/memo-images.js','vendor/marked.min.js','vendor/dompurify/purify.min.js','shared/diary-markdown.js','shared/diary-reader.js','shared/text-indent.js','shared/emoji-picker.js','shared/writing-tools.js','shared/markdown-editor.js','shared/memo-model.js','shared/memo-view.js'])await page.addScriptTag({path:path.join(ROOT,file)});await page.evaluate(()=>{window.memoDoc=ChronicleMemoModel.createDocument();window.localDrafts=new Map();window.calls=[];window.failSave=false;window.sequence=0;window.saveResolvers=[];window.subscriber=null;const M=ChronicleMemoModel;window.adapter={list:async args=>M.list(memoDoc,args),get:async id=>M.get(memoDoc,id),save:async patch=>{calls.push(['save',structuredClone(patch)]);if(failSave)throw Error('synthetic disk error');if(window.holdSave)await new Promise(resolve=>saveResolvers.push(resolve));const result=M.save(memoDoc,patch,{deviceId:'fixture',now:Date.now()+(++sequence)});memoDoc=result.doc||result;return M.get(memoDoc,patch.id);},trash:async patch=>{const result=M.trash(memoDoc,patch.id,{deviceId:'fixture',baseRevision:patch.baseRevision,now:Date.now()+(++sequence)});memoDoc=result.doc||result;return M.get(memoDoc,patch.id);},restore:async patch=>{const result=M.restore(memoDoc,patch.id,{deviceId:'fixture',baseRevision:patch.baseRevision,now:Date.now()+(++sequence)});memoDoc=result.doc||result;return M.get(memoDoc,patch.id);},history:async id=>M.history(memoDoc,id),restoreRevision:async patch=>{const result=M.restoreRevision(memoDoc,patch.id,patch.revisionId,{deviceId:'fixture',baseRevision:patch.baseRevision,now:Date.now()+(++sequence)});memoDoc=result.doc||result;return M.get(memoDoc,patch.id);},saveDraft:async draft=>localDrafts.set(draft.id,structuredClone(draft)),getDraft:async id=>localDrafts.get(id),listDrafts:async()=>[...localDrafts.values()],clearDraft:async({id,savedAt})=>{if(localDrafts.get(id)?.savedAt<=savedAt)localDrafts.delete(id);},subscribe:fn=>{subscriber=fn;return()=>{subscriber=null;};},syncNow:async()=>{},exportDocument:async value=>calls.push(['export',value]),exportAll:async()=>{},importBackup:async()=>{},purge:async patch=>{calls.push(['purge',structuredClone(patch)]);memoDoc=M.purge(memoDoc,patch.ids,{now:Date.now()+(++sequence)});return{status:'purged',count:patch.ids.length};},emptyTrash:async()=>{const ids=M.list(memoDoc,{deleted:true}).map(n=>n.id);calls.push(['emptyTrash',ids]);if(ids.length)memoDoc=M.purge(memoDoc,ids,{now:Date.now()+(++sequence)});return{status:ids.length?'purged':'unchanged',count:ids.length};}};window.view=ChronicleMemoView.create(document.getElementById('memos'),adapter);view.setVisible(true);});return page;}
// 范围在“显示与排序”菜单里选（2.50.0 起不再是下拉框）。
async function chooseScope(p,label){await p.locator('.memo-view-button').click();await p.getByRole('menuitemradio',{name:label,exact:true}).click();}
const scopeOf=p=>p.locator('.memo-view-button').getAttribute('data-scope');
// 先看后改：点卡片先进阅读页，点顶栏“编辑”才进入编辑，“完成”保存并回到阅读页。
// “更多”是顶栏上的按钮，点开是共享菜单（原来是下拉框）；整屏页和双栏各有一条顶栏，只操作看得见的那条。
const modeOf=p=>p.evaluate(()=>view.mode());
const moreMenu=p=>p.getByRole('menu',{name:'备忘录操作'});
async function openMore(p){await p.locator('.memo-more-button:visible').click();await moreMenu(p).waitFor();return moreMenu(p);}
async function more(p,label){const menu=await openMore(p);await menu.getByRole('menuitem',{name:label,exact:true}).click();}
async function startEdit(p){await p.locator('.memo-edit-button:visible').click();await p.waitForFunction(()=>view.mode()==='editor');}
async function finishEdit(p){await p.locator('.memo-done-button:visible').click();}
async function fresh(p){await p.getByRole('button',{name:'＋ 新建',exact:true}).click();await p.getByLabel('备忘录标题').fill('合成写作笔记');await p.getByLabel('备忘录正文',{exact:true}).fill('第一段，记录一个想法。');assert.equal(await p.evaluate(()=>view.flush()),true);}
test('independent memos create, classify, tag, save and retain full body without touching diary state',async t=>{const p=await fixture(t);await fresh(p);await p.getByLabel('备忘录分类',{exact:true}).fill('思考');await p.getByLabel('备忘录标签',{exact:true}).fill('写作，想法');await p.evaluate(()=>view.flush());assert.equal(await p.locator('.memo-note-card').count(),1);assert.match(await p.locator('.memo-save-state').textContent(),/已保存/);assert.deepEqual(await p.evaluate(()=>ChronicleMemoModel.list(memoDoc)[0].tags),['写作','想法']);assert.equal(await p.evaluate(()=>localDrafts.size),0);await p.locator('.memo-label-button').click();await p.getByRole('menuitemradio',{name:/^思考/}).click();assert.equal(await p.locator('.memo-label-button').getAttribute('data-active'),'true');assert.equal(await p.locator('.memo-note-card').count(),1);await p.getByLabel('搜索备忘录').fill('不存在');await p.waitForTimeout(180);assert.equal(await p.locator('.memo-note-card').count(),0);assert.equal(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),'第一段，记录一个想法。');});
test('markdown tools sit directly over body, switch off in plain mode, and Unicode emoji/Tab work',async t=>{const p=await fixture(t);await fresh(p);assert.equal(await p.locator('.cmd-toolbar').isVisible(),false);await p.getByLabel('备忘录正文格式').selectOption('markdown');assert.equal(await p.locator('.cmd-toolbar').isVisible(),true);const toolbar=await p.locator('.cmd-toolbar').boundingBox(),body=await p.getByLabel('备忘录正文',{exact:true}).boundingBox();assert.ok(Math.abs(toolbar.y+toolbar.height-body.y)<=2);await p.getByLabel('备忘录正文',{exact:true}).fill('正文');await p.getByLabel('备忘录正文',{exact:true}).selectText();await p.getByRole('button',{name:'粗体（⌘/Ctrl+B）',exact:true}).click();assert.equal(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),'**正文**');await p.getByLabel('备忘录正文',{exact:true}).press('End');await p.getByLabel('备忘录正文',{exact:true}).press('Tab');assert.match(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),/    /);await p.getByRole('button',{name:'插入表情',exact:true}).click();await p.getByRole('button',{name:'捂眼偷看 🫣',exact:true}).click();assert.match(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),/🫣/);await p.evaluate(()=>view.flush());await p.getByLabel('备忘录正文格式').selectOption('plain');assert.equal(await p.locator('.cmd-toolbar').isVisible(),false);await p.evaluate(()=>view.flush());});
test('late save acknowledgement never resets newer typed text or selection',async t=>{const p=await fixture(t);await fresh(p);await p.evaluate(()=>{holdSave=true;});await p.getByLabel('备忘录正文',{exact:true}).fill('第一个待保存版本');await p.evaluate(()=>{window.flushing=view.flush();});await p.waitForFunction(()=>saveResolvers.length===1);await p.getByLabel('备忘录正文',{exact:true}).fill('保存期间继续写下的新内容');await p.getByLabel('备忘录正文',{exact:true}).evaluate(el=>el.setSelectionRange(2,4));await p.evaluate(()=>{holdSave=false;saveResolvers.shift()();});await p.evaluate(()=>flushing);assert.equal(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),'保存期间继续写下的新内容');assert.deepEqual(await p.getByLabel('备忘录正文',{exact:true}).evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,4]);assert.equal(await p.evaluate(()=>ChronicleMemoModel.list(memoDoc)[0].body),'保存期间继续写下的新内容');});
test('save failure keeps text and durable draft, blocks navigation and allows retry',async t=>{const p=await fixture(t);await fresh(p);await p.evaluate(()=>{failSave=true;});await p.getByLabel('备忘录正文',{exact:true}).fill('磁盘失败时也不能丢这段正文');assert.equal(await p.evaluate(()=>view.beforeLeave()),false);assert.equal(await p.evaluate(()=>view.newNote()),false);assert.equal(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),'磁盘失败时也不能丢这段正文');assert.equal(await p.evaluate(()=>[...localDrafts.values()][0].body),'磁盘失败时也不能丢这段正文');await p.evaluate(()=>{failSave=false;});await p.getByRole('button',{name:'重试保存',exact:true}).click();await p.waitForFunction(()=>!view.isDirty());assert.equal(await p.locator('.memo-error').isVisible(),false);});
test('remote updates preserve the open draft and history/recycle operations retain versions',async t=>{const p=await fixture(t);await fresh(p);await p.evaluate(()=>{window.savedId=ChronicleMemoModel.list(memoDoc)[0].id;window.savedBase=ChronicleMemoModel.get(memoDoc,savedId).revision;});await p.getByLabel('备忘录正文',{exact:true}).fill('本机还在写');await p.getByLabel('备忘录正文',{exact:true}).evaluate(el=>el.setSelectionRange(1,3));await p.evaluate(()=>{const M=ChronicleMemoModel,result=M.save(memoDoc,{id:savedId,baseRevision:savedBase,title:'另一端标题',body:'另一端完整内容',format:'plain',tags:[],category:''},{deviceId:'other-device',now:Date.now()+10});memoDoc=result.doc||result;subscriber({type:'remote'});});await p.waitForFunction(()=>!document.querySelector('.memo-banner').hidden);assert.equal(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),'本机还在写');assert.deepEqual(await p.getByLabel('备忘录正文',{exact:true}).evaluate(el=>[el.selectionStart,el.selectionEnd]),[1,3]);await p.evaluate(()=>view.flush());await more(p,'编辑历史');await p.getByRole('dialog',{name:'备忘录版本'}).waitFor();assert.ok(await p.getByLabel('选择备忘录版本').locator('option').count()>=2);await p.getByRole('button',{name:'关闭',exact:true}).click();await more(p,'移入回收站');await p.waitForFunction(id=>ChronicleMemoModel.get(memoDoc,id).deletedAt!==null,await p.evaluate(()=>savedId));assert.equal(await scopeOf(p),'active','移入回收站后留在原来的列表');await chooseScope(p,'回收站');await p.locator('.memo-note-card').first().click();await p.getByRole('button',{name:'恢复备忘录',exact:true}).waitFor();assert.equal(await modeOf(p),'reader','回收站里的备忘录也先进阅读页');await startEdit(p);assert.equal(await p.getByLabel('备忘录正文',{exact:true}).isEditable(),true,'回收站里的备忘录可以编辑');await p.getByRole('button',{name:'恢复备忘录',exact:true}).click();await p.waitForFunction(id=>ChronicleMemoModel.get(memoDoc,id).deletedAt===null,await p.evaluate(()=>savedId));assert.equal(await p.evaluate(()=>ChronicleMemoModel.get(memoDoc,savedId).deletedAt),null);});
for(const width of [390,840,1280])test('memo responsive layout '+width+'px has usable editor and no overflow',async t=>{const p=await fixture(t,width);await fresh(p);await p.getByLabel('备忘录正文格式').selectOption('markdown');await p.evaluate(()=>view.flush());assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.ok((await p.getByLabel('备忘录正文',{exact:true}).boundingBox()).width>=220);await p.screenshot({path:path.join(ROOT,'.mac-build/memo-ui-'+width+'.png'),fullPage:true});if(width===390){await p.setViewportSize({width,height:430});await p.addStyleTag({content:'#memos{height:390px!important}'});await p.getByLabel('备忘录正文',{exact:true}).focus();assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await p.getByRole('button',{name:'‹ 列表',exact:true}).click();assert.equal(await p.locator('.memo-sidebar').isVisible(),true);}});
test('six-module navigation puts memos right after todo on both platforms',()=>{const desktop=fs.readFileSync(path.join(ROOT,'index.html'),'utf8'),mobile=fs.readFileSync(path.join(ROOT,'mobile/www/index.html'),'utf8');assert.ok(desktop.indexOf('id="workspaceJournalTab"')<desktop.indexOf('id="workspaceTasksTab"'));assert.ok(desktop.indexOf('id="workspaceTasksTab"')<desktop.indexOf('id="workspaceMemosTab"'));assert.ok(desktop.indexOf('id="workspaceMemosTab"')<desktop.indexOf('id="workspaceUsageTab"'));assert.ok(mobile.indexOf('data-pane="diary"')<mobile.indexOf('data-pane="todo"'));assert.ok(mobile.indexOf('data-pane="todo"')<mobile.indexOf('data-pane="memos"'));assert.ok(mobile.indexOf('data-pane="memos"')<mobile.indexOf('data-pane="usage"'));});

for(const platform of ['desktop','mobile'])test(platform+' actual shell styles keep memo navigation and editor usable',async t=>{
 const p=await fixture(t,platform==='mobile'?390:1050);
 const source=fs.readFileSync(path.join(ROOT,platform==='mobile'?'mobile/www/index.html':'index.html'),'utf8');
 const html=source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,'');
 await p.evaluate(()=>view.destroy());await p.setContent(html);
 for(const match of source.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)){let file=path.join(ROOT,platform==='mobile'?'mobile/www':'',match[1]);if(!fs.existsSync(file)&&platform==='mobile')file=path.join(ROOT,'shared',path.basename(match[1]));await p.addStyleTag({path:file});}
 await p.evaluate(platform=>{
  if(platform==='mobile'){document.body.classList.add('compact');document.body.dataset.activePane='memos';document.querySelectorAll('.pane').forEach(el=>el.classList.toggle('visible',el.id==='paneMemos'));}
  else{document.body.dataset.workspace='memos';document.querySelectorAll('[data-workspace-panel]').forEach(el=>el.hidden=el.dataset.workspacePanel!=='memos');document.querySelector('.workspace-contextbar').hidden=true;}
  // 选项与两端各自的 memo-workspace.js 一致：手机窄屏上阅读 / 编辑是 body 下的整屏页（pageMount），电脑是双栏。
  window.view=ChronicleMemoView.create(document.getElementById(platform==='mobile'?'mobileMemoContent':'memoWorkspace'),adapter,platform==='mobile'?{focusMode:false,indentButtons:true,contextMenu:true,pageMount:document.body}:{contextMenu:true});view.setVisible(true);
 },platform);
 await fresh(p);await p.getByLabel('备忘录正文格式').selectOption('markdown');await p.evaluate(()=>view.flush());
 if(platform==='mobile')assert.equal(await p.locator('.memo-page.show .memo-body').count(),1,'手机上编辑区在整屏页里');
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),platform+' shell horizontal overflow');
 const body=await p.getByLabel('备忘录正文',{exact:true}).boundingBox();assert.ok(body.width>=220&&body.height>=180);
 const nav=platform==='mobile'?p.locator('.nav-item'):p.locator('.primary-navigation button');assert.equal(await nav.count(),6);
 for(const button of await nav.all()){const box=await button.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<= (platform==='mobile'?390:1050),platform+' six module nav fits');}
 await settled(p);await p.screenshot({path:path.join(ROOT,'.mac-build/memo-shell-'+platform+'.png'),fullPage:true});
 if(platform==='desktop'){await p.locator('#memoWorkspace').evaluate(el=>el.hidden=true);assert.equal(await p.locator('#memoWorkspace').isVisible(),false,'hidden memo workspace must not override navigation');}
});

test('sync status distinguishes local pending, disabled, cloud success and failure without replacing text',async t=>{const p=await fixture(t);await fresh(p);await p.getByLabel('备忘录正文',{exact:true}).focus();await p.getByLabel('备忘录正文',{exact:true}).evaluate(el=>el.setSelectionRange(1,4));for(const [value,expected]of [[{status:'disabled'},'未开启云同步'],[{status:'ok',pending:true,lastSyncedAt:Date.now()},'等待同步'],[{status:'syncing'},'正在同步'],[{status:'error',message:'synthetic password=DO_NOT_SHOW'},'同步出错'],[{status:'ok',pending:false,lastSyncedAt:Date.now()},'已同步']]){await p.evaluate(value=>subscriber({type:'sync',sync:value}),value);assert.match(await p.locator('.memo-sync-status').textContent(),new RegExp(expected));assert.doesNotMatch(await p.locator('.memo-sync-status').textContent(),/DO_NOT_SHOW/);assert.deepEqual(await p.getByLabel('备忘录正文',{exact:true}).evaluate(el=>[el.selectionStart,el.selectionEnd]),[1,4]);}});

test('remote deletion cannot trap or discard an unsaved memo; user can save a new copy',async t=>{const p=await fixture(t);await fresh(p);await p.evaluate(()=>{const M=ChronicleMemoModel,item=M.list(memoDoc)[0];window.deletedMemoId=item.id;const result=M.trash(memoDoc,item.id,{deviceId:'remote',baseRevision:item.revision,now:Date.now()+10});memoDoc=result.doc||result;});await p.getByLabel('备忘录正文',{exact:true}).fill('另一端删除期间写下的重要内容');assert.equal(await p.evaluate(()=>view.flush()),false);await p.getByRole('button',{name:'另存为新备忘录',exact:true}).click();await p.waitForFunction(()=>!view.isDirty());const notes=await p.evaluate(()=>ChronicleMemoModel.list(memoDoc,{includeDeleted:true}));assert.equal(notes.length,2);assert.ok(notes.some(note=>note.id===undefined)===false);assert.equal(notes.find(note=>!note.deletedAt).body,'另一端删除期间写下的重要内容');assert.ok(notes.some(note=>note.deletedAt));});

test('draft recovery remains available even when a remote revision is newer than the local draft clock',async t=>{const p=await fixture(t,390);await fresh(p);await p.evaluate(()=>{const item=ChronicleMemoModel.list(memoDoc)[0];localDrafts.set(item.id,{id:item.id,title:'可恢复草稿',body:'必须保留的旧设备草稿',format:'plain',category:'',tags:[],pinned:false,baseRevision:item.revision,savedAt:1});view.destroy();view=ChronicleMemoView.create(document.getElementById('memos'),adapter);view.setVisible(true);});await p.locator('.memo-note-card').click();await p.getByRole('button',{name:'恢复草稿',exact:true}).click();assert.equal(await p.getByLabel('备忘录正文',{exact:true}).inputValue(),'必须保留的旧设备草稿');await p.evaluate(()=>view.flush());});

test('phone options drop the no-op focus button and add indent buttons that edit and save the body',async t=>{const p=await fixture(t,390);
 const focus=()=>p.locator('.memo-editor-actions button',{hasText:'专注'}).count();assert.equal(await focus(),1,'desktop default keeps focus mode');assert.equal(await p.locator('.memo-indent-tools').isVisible(),false);
 await p.evaluate(()=>{view.destroy();window.view=ChronicleMemoView.create(document.getElementById('memos'),adapter,{focusMode:false,indentButtons:true});view.setVisible(true);});
 await fresh(p);assert.equal(await focus(),0);
 // 正文下方是和日记共用的触屏工具条；这里没有附件库，所以不放“图片”“拍照”。
 assert.deepEqual(await p.locator('.memo-indent-tools.writing-tools.is-touch .writing-tool').allTextContents(),['缩进','减少缩进','表情']);
 const body=p.getByLabel('备忘录正文',{exact:true});await body.fill('第一行\n第二行');await body.evaluate(el=>{el.focus();el.setSelectionRange(4,4);});
 await p.getByRole('button',{name:'增加缩进',exact:true}).click();assert.equal(await body.inputValue(),'第一行\n    第二行');
 assert.equal(await p.evaluate(()=>document.activeElement===document.querySelector('.memo-body')),true,'tapping keeps the caret in the body');
 await p.getByRole('button',{name:'减少缩进',exact:true}).click();assert.equal(await body.inputValue(),'第一行\n第二行');
 await p.getByRole('button',{name:'增加缩进',exact:true}).click();assert.equal(await p.evaluate(()=>view.flush()),true);
 assert.equal(await p.evaluate(()=>calls.filter(c=>c[0]==='save').at(-1)[1].body),'第一行\n    第二行');
 // 顶栏：左“‹ 列表”，右“更多 · 完成”（手机不提供“专注”）。“更多”是按钮不是下拉框；格式下拉框挪到了分类、标签那一排。
 const bar=await p.evaluate(()=>{const mid=el=>{const r=el.getBoundingClientRect();return r.top+r.height/2;},q=s=>document.querySelector(s);const backText=document.createRange();backText.selectNodeContents(q('.memo-back'));const controls=[q('.memo-more-button'),q('.memo-done-button'),q('.memo-back')];return{back:mid(backText),more:mid(controls[0]),done:mid(controls[1]),heights:controls.map(el=>el.getBoundingClientRect().height),actions:[...q('.memo-editor-actions').children].filter(el=>!el.hidden).map(el=>el.textContent),selects:document.querySelectorAll('.memo-editor-bar select, .memo-actions').length,fields:[...document.querySelectorAll('.memo-metadata .memo-field')].map(field=>field.querySelector('.memo-field-label').textContent),format:q('.memo-metadata .memo-field:nth-child(3) select.memo-format')?.getAttribute('aria-label')};});
 assert.ok(Math.abs(bar.back-bar.more)<=1.5&&Math.abs(bar.done-bar.more)<=1.5,'list link, more and done sit on one centre line: '+JSON.stringify(bar));assert.equal(new Set(bar.heights).size,1,'top bar controls share one height');
 assert.deepEqual(bar.actions,['更多','完成'],'编辑时顶栏右侧是“更多 · 完成”');assert.equal(bar.selects,0,'顶栏里不再有下拉框');
 assert.deepEqual(bar.fields,['分类','标签','格式']);assert.equal(bar.format,'备忘录正文格式','格式下拉框在分类、标签那一排');
});

async function seedNotes(p,count=3){await p.evaluate(count=>{for(let i=1;i<=count;i++){memoDoc=ChronicleMemoModel.save(memoDoc,{id:'memo_'+i,title:'合成备忘录 '+i,body:'合成正文 '+i},{deviceId:'fixture',now:Date.now()+i});}},count);await p.evaluate(()=>view.refresh(false));}
test('trashing stays in the current list and opens the neighbour; trashed memos stay editable and keep their edits in the trash',async t=>{const p=await fixture(t);await seedNotes(p);
 await p.locator('.memo-note-card',{hasText:'合成备忘录 2'}).click();await p.waitForFunction(()=>document.querySelector('.memo-reading .diary-reader-title')?.textContent==='合成备忘录 2');
 // “更多”是按钮加菜单（原来是下拉框）。
 assert.deepEqual(await (await openMore(p)).getByRole('menuitem').allTextContents(),['置顶','复制正文','编辑历史','导出当前备忘录','移入回收站']);
 await moreMenu(p).getByRole('menuitem',{name:'移入回收站',exact:true}).click();
 await p.waitForFunction(()=>ChronicleMemoModel.get(memoDoc,'memo_2').deletedAt!==null);
 assert.equal(await scopeOf(p),'active');assert.equal(await p.locator('.memo-note-card',{hasText:'合成备忘录 2'}).count(),0);
 await p.waitForFunction(()=>{const title=document.querySelector('.memo-reading .diary-reader-title')?.textContent||'';return title.startsWith('合成备忘录')&&title!=='合成备忘录 2';});
 assert.equal(await modeOf(p),'reader','右侧换成列表里相邻的一条，仍是阅读页');assert.notEqual(await p.getByLabel('备忘录标题').inputValue(),'合成备忘录 2');
 await chooseScope(p,'回收站');await p.locator('.memo-note-card',{hasText:'合成备忘录 2'}).click();await p.locator('.memo-trash-bar').waitFor({state:'visible'});
 assert.match(await p.locator('.memo-trash-bar').innerText(),/仍可直接编辑/);await startEdit(p);await p.getByLabel('备忘录正文',{exact:true}).fill('在回收站里改过的合成正文');assert.equal(await p.evaluate(()=>view.flush()),true);
 const saved=await p.evaluate(()=>ChronicleMemoModel.get(memoDoc,'memo_2'));assert.equal(saved.body,'在回收站里改过的合成正文');assert.notEqual(saved.deletedAt,null,'保存后仍在回收站');
 assert.deepEqual(await (await openMore(p)).getByRole('menuitem').allTextContents(),['恢复备忘录','编辑历史','导出当前备忘录','彻底删除…'],'回收站里的备忘录：“更多”是恢复和彻底删除');
 await p.keyboard.press('Escape');assert.equal(await moreMenu(p).count(),0);
 await p.getByRole('button',{name:'恢复备忘录',exact:true}).click();await p.waitForFunction(()=>ChronicleMemoModel.get(memoDoc,'memo_2').deletedAt===null);
 assert.equal(await scopeOf(p),'trash','恢复后也留在回收站列表');assert.equal(await p.locator('.memo-note-card',{hasText:'合成备忘录 2'}).count(),0);
});
test('permanent delete and empty trash ask first; cancelling keeps everything',async t=>{const p=await fixture(t);await seedNotes(p,3);
 await p.evaluate(()=>{for(const id of ['memo_1','memo_2','memo_3'])memoDoc=ChronicleMemoModel.trash(memoDoc,id,{deviceId:'fixture',now:Date.now()+9});});await p.evaluate(()=>view.refresh(false));
 await chooseScope(p,'回收站');const empty=p.getByRole('button',{name:'清空回收站',exact:true});assert.equal(await empty.isVisible(),true);
 const answers=[];let accept=false;p.on('dialog',dialog=>{answers.push(dialog.message());accept?dialog.accept():dialog.dismiss();});
 await p.locator('.memo-note-card',{hasText:'合成备忘录 1'}).click();await p.getByRole('button',{name:'彻底删除',exact:true}).click();
 assert.match(answers.at(-1),/彻底删除「合成备忘录 1」[\s\S]*无法恢复/);assert.ok(await p.evaluate(()=>ChronicleMemoModel.get(memoDoc,'memo_1')),'取消后不删除');
 accept=true;await p.getByRole('button',{name:'彻底删除',exact:true}).click();await p.waitForFunction(()=>ChronicleMemoModel.get(memoDoc,'memo_1')===null);
 assert.equal(await p.locator('.memo-note-card').count(),2);
 await empty.click();assert.match(answers.at(-1),/清空回收站？其中 2 条/);await p.waitForFunction(()=>ChronicleMemoModel.list(memoDoc,{includeDeleted:true}).length===0);
 assert.match(await p.locator('.memo-list').innerText(),/回收站是空的/);assert.equal(await empty.isVisible(),false);
 assert.deepEqual(await p.evaluate(()=>calls.filter(c=>c[0]==='purge'||c[0]==='emptyTrash').map(c=>c[0])),['purge','emptyTrash']);
});
test('desktop right-click on a memo card: pin, trash and, in the trash, restore or delete; menu stays inside the window and closes on Escape',async t=>{const p=await fixture(t);await seedNotes(p,2);
 await p.evaluate(()=>{view.destroy();window.view=ChronicleMemoView.create(document.getElementById('memos'),adapter,{contextMenu:true});view.setVisible(true);});await p.waitForSelector('.memo-note-card');
 const card=p.locator('.memo-note-card',{hasText:'合成备忘录 1'}),menu=p.getByRole('menu',{name:'备忘录操作'});
 await card.click({button:'right'});assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['打开','置顶','复制正文','导出','移入回收站']);
 await p.keyboard.press('Escape');assert.equal(await menu.count(),0);
 await p.mouse.click(1275,895,{button:'right'});assert.equal(await menu.count(),0,'空白处没有菜单');
 // 在窗口右下角弹出时收回到窗口内。
 const fit=await p.evaluate(()=>{const m=ChronicleContextMenu.open({x:innerWidth-2,y:innerHeight-2,items:[{label:'甲'},{label:'乙'}]}),r=m.getBoundingClientRect();ChronicleContextMenu.close();return r.right<=innerWidth&&r.bottom<=innerHeight&&r.left>=0&&r.top>=0;});assert.ok(fit);
 await card.click({button:'right'});await menu.getByRole('menuitem',{name:'置顶',exact:true}).click();await p.waitForFunction(()=>ChronicleMemoModel.get(memoDoc,'memo_1').pinned===true);
 await p.locator('.memo-note-card',{hasText:'合成备忘录 1'}).click({button:'right'});assert.equal(await menu.getByRole('menuitem').nth(1).textContent(),'取消置顶');
 await menu.getByRole('menuitem',{name:'移入回收站'}).click();await p.waitForFunction(()=>ChronicleMemoModel.get(memoDoc,'memo_1').deletedAt!==null);assert.equal(await scopeOf(p),'active');
 await chooseScope(p,'回收站');await p.locator('.memo-note-card',{hasText:'合成备忘录 1'}).click({button:'right'});
 assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['打开','恢复','彻底删除…']);
 p.once('dialog',dialog=>dialog.accept());await menu.getByRole('menuitem',{name:'彻底删除…'}).click();await p.waitForFunction(()=>ChronicleMemoModel.get(memoDoc,'memo_1')===null);
 // 右侧打开着的那条（宽屏自动打开的第一条）：阅读区和编辑时的正文都保留系统右键菜单。
 assert.equal(await modeOf(p),'reader');await p.locator('.memo-reading').click({button:'right'});assert.equal(await menu.count(),0,'阅读区保留系统右键菜单');
 await startEdit(p);await p.getByLabel('备忘录正文',{exact:true}).click({button:'right'});assert.equal(await menu.count(),0,'正文输入框保留系统右键菜单');
});

// 合成附件库：图片编号来自内容哈希；下载地址用 data URL，便于在页面里真正显示。
async function withImages(p,format='plain'){await p.evaluate(format=>{
 window.mediaFiles=new Map();window.mediaCalls=[];
 window.fakeMedia={async addImage(file){const bytes=new Uint8Array(await file.arrayBuffer()),hash=(mediaFiles.size+1).toString(16).padStart(64,'0'),id='img_'+hash;
   mediaFiles.set(id,'data:'+file.type+';base64,'+btoa(String.fromCharCode(...bytes)));mediaCalls.push(['add',id]);return{id,kind:'image',mime:file.type,name:file.name,size:bytes.length};},
  async metadataFor(id){return mediaFiles.has(id)?{id,kind:'image',mime:'image/png',name:id,size:1}:null;},
  async urlForAttachment(meta){mediaCalls.push(['url',meta.id,meta.mime]);return mediaFiles.get(meta.id)||'';}};
 view.destroy();window.view=ChronicleMemoView.create(document.getElementById('memos'),adapter,{getMedia:()=>fakeMedia});view.setVisible(true);
},format);}
// 1×1 像素 PNG（合成）。
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function pasteImage(p,target,name='合成截图.png'){await p.evaluate(({selector,png,name})=>{const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0)),data=new DataTransfer();data.items.add(new File([bytes],name,{type:'image/png'}));
 const el=typeof selector==='string'?document.querySelector(selector):selector;el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));},{selector:target,png:PNG,name});}
const imageCount=p=>p.evaluate(()=>ChronicleMemoImages.idsIn(document.querySelector('.memo-body').value).length);

test('pasting an image into a plain memo splits the text at the caret and shows the picture between the two parts',async t=>{const p=await fixture(t);await withImages(p);await fresh(p);
 const body=p.getByLabel('备忘录正文',{exact:true});await body.fill('第一段文字第二段文字');await body.evaluate(el=>{el.focus();el.setSelectionRange(5,5);});
 await pasteImage(p,'.memo-body');await p.waitForSelector('.memo-flow-image img[src^="data:image/png"]');
 const value=await p.evaluate(()=>document.querySelector('.memo-body').value);assert.match(value,/^第一段文字\n!\[图片\]\(chronicle-asset:img_[a-f0-9]{64}\)\n第二段文字$/);
 assert.equal(await p.locator('.memo-body').isVisible(),false,'图文编辑时隐藏原文本框');
 assert.deepEqual(await p.locator('.memo-flow > *').evaluateAll(nodes=>nodes.map(n=>n.tagName==='FIGURE'?'图':n.value)),['第一段文字','图','第二段文字']);
 assert.equal(await p.evaluate(()=>document.activeElement.value),'第二段文字','光标在图片后面，可以接着写');
 await p.keyboard.type('接着');assert.match(await p.evaluate(()=>document.querySelector('.memo-body').value),/\n接着第二段文字$/);
 assert.equal(await p.evaluate(()=>view.flush()),true);const saved=await p.evaluate(()=>calls.filter(c=>c[0]==='save').at(-1)[1].body);assert.match(saved,/chronicle-asset:img_/);
 assert.match(await p.locator('.memo-editor-footer').innerText(),/· 1 张图片/);assert.doesNotMatch(await p.locator('.memo-editor-footer').innerText(),/chronicle/);
 assert.match(await p.locator('.memo-note-card').first().innerText(),/\[图片\]/);assert.doesNotMatch(await p.locator('.memo-note-card').first().innerText(),/chronicle-asset/);
});

test('images can move by line, swap, be deleted with the keyboard; removing the last image returns to the plain editor',async t=>{const p=await fixture(t);await withImages(p);await fresh(p);
 const body=p.getByLabel('备忘录正文',{exact:true});await body.fill('甲\n乙');await body.evaluate(el=>{el.focus();el.setSelectionRange(1,1);});await pasteImage(p,'.memo-body');await p.waitForSelector('.memo-flow-image img');
 const value=()=>p.evaluate(()=>document.querySelector('.memo-body').value.replace(/!\[图片\]\(chronicle-asset:img_[a-f0-9]+\)/g,'[图]'));
 assert.equal(await value(),'甲\n[图]\n乙');
 await p.locator('.memo-flow-image').hover();await p.getByRole('button',{name:'图片下移'}).click();assert.equal(await value(),'甲\n乙\n[图]');
 assert.equal(await p.getByRole('button',{name:'图片下移'}).isDisabled(),true,'已经在最后');
 await p.getByRole('button',{name:'图片上移'}).click();await p.getByRole('button',{name:'图片上移'}).click();assert.equal(await value(),'[图]\n甲\n乙');
 // 第二张图片粘在最后，再把它移到第一张前面：两张图片交换。
 await p.evaluate(()=>{const el=[...document.querySelectorAll('.memo-flow-text')].at(-1);el.focus();el.setSelectionRange(el.value.length,el.value.length);el.dispatchEvent(new Event('select'));});
 await pasteImage(p,'.memo-flow .memo-flow-text:last-of-type');await p.waitForFunction(()=>document.querySelectorAll('.memo-flow-image').length===2);
 assert.equal(await value(),'[图]\n甲\n乙\n[图]');
 await p.locator('.memo-flow-image').nth(1).focus();await p.keyboard.press('Delete');await p.waitForFunction(()=>document.querySelectorAll('.memo-flow-image').length===1);assert.equal(await value(),'[图]\n甲\n乙');
 await p.locator('.memo-flow-text').nth(1).focus();await p.evaluate(()=>{const el=document.querySelectorAll('.memo-flow-text')[1];el.setSelectionRange(0,0);});await p.keyboard.press('Backspace');
 assert.equal(await p.evaluate(()=>document.activeElement.classList.contains('memo-flow-image')),true,'行首退格先选中前面的图片');await p.keyboard.press('Backspace');
 await p.waitForFunction(()=>!document.querySelector('.memo-body-area').classList.contains('is-flow'));assert.equal(await value(),'甲\n乙');assert.equal(await p.locator('.memo-body').isVisible(),true);
});

test('emoji and indent buttons act on the paragraph being edited; image-only data never reaches calendar text or exports',async t=>{const p=await fixture(t,390);await withImages(p);
 await p.evaluate(()=>{view.destroy();window.view=ChronicleMemoView.create(document.getElementById('memos'),adapter,{getMedia:()=>fakeMedia,indentButtons:true,focusMode:false});view.setVisible(true);});await fresh(p);
 const body=p.getByLabel('备忘录正文',{exact:true});await body.fill('前文\n后文');await body.evaluate(el=>{el.focus();el.setSelectionRange(2,2);});await pasteImage(p,'.memo-body');await p.waitForSelector('.memo-flow-image img');
 await p.locator('.memo-flow-text').nth(1).click();await p.evaluate(()=>{const el=document.querySelectorAll('.memo-flow-text')[1];el.focus();el.setSelectionRange(0,0);el.dispatchEvent(new Event('select'));});
 await p.getByRole('button',{name:'增加缩进',exact:true}).click();assert.match(await p.evaluate(()=>document.querySelector('.memo-body').value),/\n {4}后文$/);
 assert.equal(await p.evaluate(()=>document.querySelector('.memo-body').value.split('\n')[0]),'前文','缩进只作用于正在编辑的段落');
 assert.ok(await p.evaluate(()=>{const r=document.querySelector('.memo-flow-image').getBoundingClientRect();return r.right<=innerWidth&&r.width>0;}),'窄屏上图片不超出屏幕');
 assert.equal(await p.evaluate(()=>ChronicleMemoImages.strip('标题\n'+ChronicleMemoImages.token('img_'+'a'.repeat(64))+'\n正文')),'标题\n[图片]\n正文');
});

test('markdown memos insert an image line at the caret and show the picture in preview',async t=>{const p=await fixture(t);await withImages(p);await fresh(p);
 await p.getByLabel('备忘录正文格式').selectOption('markdown');const body=p.getByLabel('备忘录正文',{exact:true});await body.fill('# 标题\n正文');await body.evaluate(el=>{el.focus();el.setSelectionRange(4,4);});
 await pasteImage(p,'.memo-body');await p.waitForFunction(()=>/chronicle-asset/.test(document.querySelector('.memo-body').value));
 assert.match(await body.inputValue(),/^# 标题\n!\[图片\]\(chronicle-asset:img_[a-f0-9]{64}\)\n\n?正文$/);assert.equal(await body.isVisible(),true,'Markdown 仍是源码编辑');
 await p.getByRole('button',{name:'预览',exact:true}).click();await p.waitForSelector('.cmd-preview img[src^="data:image/png"]');
 assert.ok(await p.evaluate(()=>mediaCalls.some(c=>c[0]==='url'&&c[2]==='image/png')),'预览用附件库里的完整描述');
});

test('blank lines next to images can be deleted, empty slots stay hidden, Enter and the +↑/+↓ buttons add a line',async t=>{const p=await fixture(t);await withImages(p);await fresh(p);
 const body=p.getByLabel('备忘录正文',{exact:true});await body.fill('前\n后');await body.evaluate(el=>{el.focus();el.setSelectionRange(1,1);});await pasteImage(p,'.memo-body');await p.waitForSelector('.memo-flow-image img');
 const value=()=>p.evaluate(()=>document.querySelector('.memo-body').value.replace(/!\[图片\]\(chronicle-asset:img_[a-f0-9]+\)/g,'[图]'));
 const visibleLines=()=>p.locator('.memo-flow-text').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().height>0?(n.value||'∅'):null).filter(v=>v!==null));
 // 把“前”删掉：图片上方只剩一个空行，再按退格把空行也删掉。
 await p.evaluate(()=>{const el=document.querySelector('.memo-flow-text');el.focus();el.setSelectionRange(1,1);});await p.keyboard.press('Backspace');
 assert.equal(await value(),'\n[图]\n后','删掉文字后留下一个空行');
 await p.keyboard.press('Backspace');assert.equal(await value(),'[图]\n后','空行可以用退格删掉');
 assert.equal(await p.evaluate(()=>document.activeElement.classList.contains('memo-flow-image')),true,'焦点移到图片上');
 assert.deepEqual(await visibleLines(),['后'],'图片上方没有空出来的一行');
 // 选中图片按回车：下方新建一行并把光标放进去。
 await p.keyboard.press('Enter');assert.equal(await value(),'[图]\n\n后');await p.keyboard.type('新行');assert.equal(await value(),'[图]\n新行\n后');
 await p.locator('.memo-flow-image').hover();await p.getByRole('button',{name:'在图片上方加一行',exact:true}).click();
 assert.equal(await value(),'\n[图]\n新行\n后');await p.keyboard.type('上方');assert.equal(await value(),'上方\n[图]\n新行\n后');
 await p.locator('.memo-flow-image').hover();await p.getByRole('button',{name:'在图片下方加一行',exact:true}).click();
 assert.equal(await value(),'上方\n[图]\n\n新行\n后');assert.equal(await p.evaluate(()=>document.activeElement.selectionStart),0,'光标在新加的空行里');
 await p.keyboard.press('Backspace');
 // 图片下方新加的空行用退格删掉，光标留在原处，新行与后文仍连在一起。
 assert.equal(await p.evaluate(()=>document.activeElement.value),'新行\n后');await p.keyboard.press('Backspace');assert.equal(await p.evaluate(()=>document.activeElement.classList.contains('memo-flow-image')),true,'再按退格才选中图片');
 assert.equal(await value(),'上方\n[图]\n新行\n后');
 assert.equal(await p.evaluate(()=>view.flush()),true);assert.equal((await p.evaluate(()=>calls.filter(c=>c[0]==='save').at(-1)[1].body)).replace(/!\[图片\]\(chronicle-asset:img_[a-f0-9]+\)/g,'[图]'),'上方\n[图]\n新行\n后');
});

test('备忘录之间有一条浅分隔线；第一条上面没有，选中的那条和它下面一条不画',async t=>{
 const p=await fixture(t);
 for(const title of ['合成甲','合成乙','合成丙']){await p.getByRole('button',{name:'＋ 新建',exact:true}).click();await p.getByLabel('备忘录标题').fill(title);await p.getByLabel('备忘录正文',{exact:true}).fill(title+'的正文');assert.equal(await p.evaluate(()=>view.flush()),true);}
 const lines=()=>p.evaluate(()=>[...document.querySelectorAll('.memo-list > .memo-note-card')].map(card=>{const s=getComputedStyle(card,'::before');return{title:card.querySelector('strong').textContent,current:card.getAttribute('aria-current'),drawn:s.content!=='none',height:s.height,opacity:s.opacity,color:s.backgroundColor};}));
 const state=await lines();assert.equal(state.length,3);
 assert.equal(state[0].drawn,false,'第一条上面没有线');
 assert.ok(state.slice(1).every(item=>item.drawn&&item.height==='1px'&&!/rgba\(0, 0, 0, 0\)|transparent/.test(item.color)),'其余每条上面有 1 像素的线 '+JSON.stringify(state));
 const current=state.findIndex(item=>item.current==='true');assert.ok(current>=0);
 state.forEach((item,index)=>{if(index===0)return;const hidden=index===current||index===current+1;assert.equal(item.opacity,hidden?'0':'1',item.title+' 的分隔线');});
});

// ---------- 先看后改（0.1.0）：阅读页、“编辑 / 完成”、另一端更新、保存失败、放弃空白的新建、手机整屏页 ----------
// 右侧这一栏现在的样子：哪种状态、阅读区是否显示、编辑用的五块（标题、正文、工具条、分类标签那一排、底部字数）是否显示、顶栏右侧看得见的按钮。
const detailState=p=>p.evaluate(()=>{const q=s=>document.querySelector(s);return{mode:view.mode(),host:q('#memos').dataset.mode,reading:!q('.memo-reading').hidden,editing:['.memo-title','.memo-body-area','.memo-indent-tools','.memo-metadata','.memo-editor-footer'].map(s=>!q(s).hidden),buttons:[...q('.memo-editor-actions').children].filter(el=>!el.hidden).map(el=>el.textContent)};});
const saveCount=p=>p.evaluate(()=>calls.filter(c=>c[0]==='save').length);

test('点卡片先进阅读页：正文排版好（Markdown 渲染出来），编辑用的输入框都收起，只看不写；“编辑”改正文，“完成”保存并回到阅读页显示新内容',async t=>{const p=await fixture(t);
 await p.evaluate(()=>{const M=ChronicleMemoModel,now=Date.now();memoDoc=M.save(memoDoc,{id:'memo_other',title:'另一条合成备忘录',body:'合成正文'},{deviceId:'fixture',now:now+1});memoDoc=M.save(memoDoc,{id:'memo_read',title:'合成读书笔记',body:'## 小标题\n\n- 第一条\n- **重点**内容',format:'markdown',category:'阅读',tags:['合成','笔记'],pinned:true},{deviceId:'fixture',now:now+2});});
 await p.evaluate(()=>view.refresh(false));assert.equal(await modeOf(p),'list');
 await p.locator('.memo-note-card',{hasText:'合成读书笔记'}).click();await p.waitForFunction(()=>view.mode()==='reader');
 assert.deepEqual(await detailState(p),{mode:'reader',host:'reader',reading:true,editing:[false,false,false,false,false],buttons:['专注','更多','编辑']});
 assert.equal(await p.locator('.memo-reading').isVisible(),true);
 for(const label of ['备忘录标题','备忘录正文','备忘录分类','备忘录标签','备忘录正文格式'])assert.equal(await p.getByLabel(label,{exact:true}).isVisible(),false,'阅读时“'+label+'”收起');
 const article=p.locator('.memo-reading > article.diary-reader-article');
 assert.equal(await article.locator('.diary-reader-title').textContent(),'合成读书笔记');
 assert.equal(await article.locator('.diary-reader-text h2').textContent(),'小标题','Markdown 标题渲染出来');
 assert.deepEqual(await article.locator('.diary-reader-text li').allTextContents(),['第一条','重点内容']);assert.equal(await article.locator('.diary-reader-text li strong').textContent(),'重点');
 assert.doesNotMatch(await article.locator('.diary-reader-text').textContent(),/##|\*\*/,'不显示 Markdown 源码');
 assert.equal(await article.locator('.diary-reader-pin').count(),1,'置顶标记');assert.equal(await article.locator('.diary-reader-category').textContent(),'阅读');assert.deepEqual(await article.locator('.diary-reader-tag').allTextContents(),['#合成','#笔记']);
 assert.match(await article.locator('.diary-reader-meta').textContent(),/\d+ 字/);assert.match(await article.locator('.diary-reader-stamps').textContent(),/^创建 .+ · 修改 /);
 assert.deepEqual(await p.evaluate(()=>[calls.filter(c=>c[0]==='save').length,localDrafts.size,view.isDirty()]),[0,0,false],'只看不写：没有保存，也没有草稿');
 // “编辑”：输入框回来，里面是原文；电脑上光标直接在正文里。
 await startEdit(p);
 assert.deepEqual(await detailState(p),{mode:'editor',host:'editor',reading:false,editing:[true,true,true,true,true],buttons:['专注','更多','完成']});
 const body=p.getByLabel('备忘录正文',{exact:true});assert.equal(await body.inputValue(),'## 小标题\n\n- 第一条\n- **重点**内容','编辑的是原文');
 assert.equal(await p.evaluate(()=>document.activeElement===document.querySelector('.memo-body')),true,'点“编辑”后光标就在正文里');
 // “完成”：保存，回到阅读页，显示的是新内容。
 await body.fill('## 新标题\n\n改过的**正文**');await finishEdit(p);await p.waitForFunction(()=>view.mode()==='reader');
 assert.deepEqual(await detailState(p),{mode:'reader',host:'reader',reading:true,editing:[false,false,false,false,false],buttons:['专注','更多','编辑']});
 assert.equal(await article.locator('.diary-reader-text h2').textContent(),'新标题','阅读页显示保存后的内容');assert.equal(await article.locator('.diary-reader-text strong').textContent(),'正文');
 assert.equal(await p.evaluate(()=>ChronicleMemoModel.get(memoDoc,'memo_read').body),'## 新标题\n\n改过的**正文**','存储里确实保存了');
 assert.deepEqual(await p.evaluate(()=>[calls.filter(c=>c[0]==='save').length,localDrafts.size,view.isDirty()]),[1,0,false],'保存一次，不留草稿');
 assert.match(await p.locator('.memo-note-card',{hasText:'合成读书笔记'}).locator('.memo-snippet').textContent(),/改过的/,'列表里的摘要也是新的');
 // 正在编辑时再点列表里同一条：留在编辑页，输入不动；点另一条：先保存，再进那一条的阅读页。
 await startEdit(p);await body.fill('编辑到一半的正文');await p.locator('.memo-note-card',{hasText:'合成读书笔记'}).click();
 assert.equal(await modeOf(p),'editor');assert.equal(await body.inputValue(),'编辑到一半的正文');
 await p.locator('.memo-note-card',{hasText:'另一条合成备忘录'}).click();await p.waitForFunction(()=>document.querySelector('.memo-reading .diary-reader-title')?.textContent==='另一条合成备忘录');
 assert.equal(await modeOf(p),'reader');assert.equal(await p.evaluate(()=>ChronicleMemoModel.get(memoDoc,'memo_read').body),'编辑到一半的正文','换到另一条之前先保存');
});

test('另一端更新了正在看的这一条：阅读状态直接显示新内容；编辑状态只出横幅，输入和光标不被覆盖，两边的内容都保留',async t=>{const p=await fixture(t);
 await p.evaluate(()=>{memoDoc=ChronicleMemoModel.save(memoDoc,{id:'memo_sync',title:'本机标题',body:'本机正文'},{deviceId:'fixture',now:Date.now()+1});});await p.evaluate(()=>view.refresh(false));
 // 另一台设备在当前最新版本的基础上改了这一条，然后同步通知到达。
 const remote=(title,body)=>p.evaluate(({title,body})=>{const M=ChronicleMemoModel,current=M.get(memoDoc,'memo_sync'),result=M.save(memoDoc,{id:'memo_sync',baseRevision:current.revision,title,body,format:'plain',tags:[],category:''},{deviceId:'other-device',now:Date.now()+(++sequence)*10});memoDoc=result.doc||result;subscriber({type:'remote'});},{title,body});
 await p.locator('.memo-note-card').click();await p.waitForFunction(()=>view.mode()==='reader');
 assert.equal(await p.locator('.memo-reading .diary-reader-text').textContent(),'本机正文');
 await remote('另一端标题','另一端第一次更新');
 await p.waitForFunction(()=>document.querySelector('.memo-reading .diary-reader-title')?.textContent==='另一端标题');
 assert.equal(await p.locator('.memo-reading .diary-reader-text').textContent(),'另一端第一次更新','阅读时直接换成新内容');
 assert.equal(await modeOf(p),'reader');assert.equal(await p.locator('.memo-banner').isVisible(),false,'不用横幅');
 assert.equal(await saveCount(p),0,'载入另一端的内容不会反过来再保存一次');
 // 编辑中（有没保存的输入；这里把保存按住，模拟保存还没完成）：只出横幅。
 await startEdit(p);const body=p.getByLabel('备忘录正文',{exact:true});assert.equal(await body.inputValue(),'另一端第一次更新','进入编辑时已经是最新内容');
 await p.evaluate(()=>{holdSave=true;});await body.fill('本机正在写的内容');await body.evaluate(el=>el.setSelectionRange(2,5));
 await remote('另一端又改了标题','另一端第二次更新');await p.waitForFunction(()=>!document.querySelector('.memo-banner').hidden);
 assert.match(await p.locator('.memo-banner').innerText(),/另一端已更新这篇备忘录，当前输入保持不变/);
 assert.equal(await modeOf(p),'editor');assert.equal(await body.inputValue(),'本机正在写的内容','输入不被覆盖');
 assert.deepEqual(await body.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,5],'光标位置不动');
 assert.equal(await p.getByLabel('备忘录标题').inputValue(),'另一端标题','标题输入框也不换');assert.equal(await p.locator('.memo-reading').isVisible(),false);
 // 放行保存：本机的输入照常保存；另一端那一版没有被盖掉，作为“其他版本”留着。
 assert.equal(await p.evaluate(async()=>{holdSave=false;for(const release of saveResolvers.splice(0))release();return view.flush();}),true);
 const kept=await p.evaluate(()=>{const note=ChronicleMemoModel.get(memoDoc,'memo_sync');return[note.body,...note.conflicts.map(item=>item.body)].sort();});
 assert.deepEqual(kept,['另一端第二次更新','本机正在写的内容'].sort(),'两边的内容都保留');
 assert.equal(await body.inputValue(),'本机正在写的内容');assert.match(await p.locator('.memo-banner').innerText(),/其他版本/);
});

test('保存失败时点“完成”：留在编辑页，输入和光标都还在，草稿已经落到本机，原来保存的内容没动；能保存了再点“完成”才回到阅读页',async t=>{const p=await fixture(t);
 await p.evaluate(()=>{const M=ChronicleMemoModel,now=Date.now();memoDoc=M.save(memoDoc,{id:'memo_other',title:'另一条合成备忘录',body:'合成正文'},{deviceId:'fixture',now:now+1});memoDoc=M.save(memoDoc,{id:'memo_fail',title:'合成待改',body:'原来的正文'},{deviceId:'fixture',now:now+2});});await p.evaluate(()=>view.refresh(false));
 await p.locator('.memo-note-card',{hasText:'合成待改'}).click();await p.waitForFunction(()=>view.mode()==='reader');await startEdit(p);
 const body=p.getByLabel('备忘录正文',{exact:true}),text='保存失败时也不能丢的新正文';
 await p.evaluate(()=>{failSave=true;});await body.fill(text);await body.evaluate(el=>el.setSelectionRange(3,6));
 await finishEdit(p);await p.locator('.memo-error').waitFor({state:'visible'});
 const stuck=()=>p.evaluate(()=>{const area=document.querySelector('.memo-body');return{mode:view.mode(),reading:!document.querySelector('.memo-reading').hidden,body:area.value,selection:[area.selectionStart,area.selectionEnd],title:document.querySelector('.memo-title').value,dirty:view.isDirty(),draft:localDrafts.get('memo_fail')?.body,stored:ChronicleMemoModel.get(memoDoc,'memo_fail').body};});
 const expected={mode:'editor',reading:false,body:text,selection:[3,6],title:'合成待改',dirty:true,draft:text,stored:'原来的正文'};
 assert.deepEqual(await stuck(),expected,'没保存成功就留在编辑页');
 assert.match(await p.locator('.memo-error').innerText(),/保存未完成，输入仍保留在这里/);assert.match(await p.locator('.memo-save-state').textContent(),/保存未完成/);
 assert.equal(await p.getByRole('button',{name:'重试保存',exact:true}).isVisible(),true);assert.equal(await body.isVisible(),true);
 // 返回键、点列表里另一条、新建：都离不开这一页，输入原样。
 assert.equal(await p.evaluate(()=>view.handleBack()),true,'返回键被这一页接住');assert.deepEqual(await stuck(),expected,'按返回键也不离开');
 await p.locator('.memo-note-card',{hasText:'另一条合成备忘录'}).click();await p.locator('.memo-error').waitFor({state:'visible'});assert.deepEqual(await stuck(),expected,'点另一条也不离开');
 assert.equal(await p.evaluate(()=>view.newNote()),false);assert.deepEqual(await stuck(),expected,'新建也不离开');
 // 能保存了：再点“完成”，回到阅读页，草稿清掉。
 await p.evaluate(()=>{failSave=false;});await finishEdit(p);await p.waitForFunction(()=>view.mode()==='reader');
 assert.equal(await p.locator('.memo-reading .diary-reader-text').textContent(),text);assert.equal(await p.locator('.memo-error').isVisible(),false);
 assert.deepEqual(await p.evaluate(()=>[ChronicleMemoModel.get(memoDoc,'memo_fail').body,localDrafts.size,view.isDirty()]),[text,0,false]);
});

test('阅读页里的图片：插图时自动写的占位说明“图片”不显示成图片下面的文字，自己写的说明照常显示',async t=>{const p=await fixture(t);await withImages(p);await fresh(p);
 const body=p.getByLabel('备忘录正文',{exact:true});await body.fill('前文后文');await body.evaluate(el=>{el.focus();el.setSelectionRange(2,2);});
 await pasteImage(p,'.memo-body');await p.waitForSelector('.memo-flow-image img[src^="data:image/png"]');
 await finishEdit(p);await p.waitForFunction(()=>view.mode()==='reader');
 const reading=p.locator('.memo-reading .diary-reader-text');await reading.locator('img[src^="data:image/png"]').waitFor();
 assert.equal(await reading.locator('.chronicle-image-caption').count(),0,'占位说明不显示');
 assert.match(await reading.innerText(),/前文[\s\S]*后文/);assert.doesNotMatch(await reading.innerText(),/图片|chronicle-asset/,'图片就位，正文里没有占位文字和标记');
 // 同一张图片、自己写了说明的另一条备忘录。
 await p.evaluate(()=>{const id=ChronicleMemoImages.idsIn(ChronicleMemoModel.list(memoDoc)[0].body)[0];memoDoc=ChronicleMemoModel.save(memoDoc,{id:'memo_caption',title:'带说明的合成图片',body:'![窗外的树](chronicle-asset:'+id+')\n合成正文',format:'plain'},{deviceId:'fixture',now:Date.now()+50});});
 await p.evaluate(()=>view.refresh(false));await p.locator('.memo-note-card',{hasText:'带说明的合成图片'}).click();
 await p.waitForFunction(()=>document.querySelector('.memo-reading .diary-reader-title')?.textContent==='带说明的合成图片');
 await reading.locator('img[src^="data:image/png"]').waitFor();
 assert.deepEqual(await reading.locator('.chronicle-image-caption').allTextContents(),['窗外的树']);
});

// 存储里的备忘录数（含回收站）、保存次数、草稿数、列表里的卡片数（含“未提交草稿”）。
const leftovers=p=>p.evaluate(()=>[ChronicleMemoModel.list(memoDoc,{includeDeleted:true}).length,calls.filter(c=>c[0]==='save').length,localDrafts.size,document.querySelectorAll('.memo-note-card,.memo-draft-card').length]);
test('新建后什么都没写就点“完成”：不留下空备忘录，也不留草稿；没有别的备忘录时回到空白页，有的话宽屏打开列表里第一条',async t=>{const p=await fixture(t);
 await p.getByRole('button',{name:'＋ 新建',exact:true}).click();assert.equal(await modeOf(p),'editor');
 await finishEdit(p);await p.waitForFunction(()=>view.mode()==='list');
 assert.equal(await p.locator('.memo-empty').isVisible(),true,'回到空白页');assert.equal(await p.locator('.memo-writing').isVisible(),false);assert.deepEqual(await leftovers(p),[0,0,0,0]);
 await seedNotes(p,2);
 await p.getByRole('button',{name:'＋ 新建',exact:true}).click();assert.equal(await modeOf(p),'editor');assert.equal(await p.getByLabel('备忘录标题').inputValue(),'');
 await finishEdit(p);await p.waitForFunction(()=>view.mode()==='reader');
 const first=await p.locator('.memo-note-card').first().locator('strong').textContent();
 assert.equal(await p.locator('.memo-reading .diary-reader-title').textContent(),first,'宽屏：右侧换成列表里第一条的阅读页');assert.deepEqual(await leftovers(p),[2,0,0,2]);
 // 返回键（handleBack）同样只是放弃这一条。
 await p.getByRole('button',{name:'＋ 新建',exact:true}).click();assert.equal(await modeOf(p),'editor');
 assert.equal(await p.evaluate(()=>view.handleBack()),true);assert.equal(await modeOf(p),'reader');assert.deepEqual(await leftovers(p),[2,0,0,2]);
});
test('窄屏：新建后什么都没写，点“完成”或“‹ 列表”都回到列表，不留下空备忘录',async t=>{const p=await fixture(t,390);await seedNotes(p,2);
 assert.equal(await modeOf(p),'list','窄屏不自动打开第一条');
 for(const leave of ['.memo-done-button:visible','.memo-back:visible']){
  await p.getByRole('button',{name:'＋ 新建',exact:true}).click();assert.equal(await modeOf(p),'editor');assert.equal(await p.locator('.memo-sidebar').isVisible(),false,'窄屏编辑时只显示编辑这一栏');
  await p.locator(leave).click();await p.waitForFunction(()=>view.mode()==='list');
  assert.equal(await p.locator('.memo-sidebar').isVisible(),true);assert.equal(await p.locator('.memo-editor').isVisible(),false);assert.deepEqual(await leftovers(p),[2,0,0,2],leave);
 }
});

// 手机窄屏（创建时传 pageMount）：阅读 / 编辑是 body 下的整屏页。页面骨架和样式用手机端真实的（去掉脚本），加上 shared/motion.js（整屏页进退场）；
// 备忘录数据仍是合成的。选项与 mobile/www/js/memo-workspace.js 一致（这里没有附件库，所以工具条没有“图片”“拍照”）。
async function phone(t,width=390){const p=await fixture(t,width);
 const source=fs.readFileSync(path.join(ROOT,'mobile/www/index.html'),'utf8'),html=source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,'');
 await p.evaluate(()=>view.destroy());await p.setContent(html);
 for(const match of source.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)){let file=path.join(ROOT,'mobile/www',match[1]);if(!fs.existsSync(file))file=path.join(ROOT,'shared',path.basename(match[1]));await p.addStyleTag({path:file});}
 await p.addScriptTag({path:path.join(ROOT,'shared/motion.js')});
 await p.evaluate(()=>{
  // 与手机端 applyLayout 相同的判断：外屏 compact，内屏 expanded。
  window.applyShell=()=>{const expanded=matchMedia('(min-width: 600px) and (min-height: 480px)').matches;document.body.classList.toggle('expanded',expanded);document.body.classList.toggle('compact',!expanded);};applyShell();
  document.body.dataset.activePane='memos';document.querySelectorAll('.pane').forEach(el=>el.classList.toggle('visible',el.id==='paneMemos'));
  window.view=ChronicleMemoView.create(document.getElementById('mobileMemoContent'),adapter,{focusMode:false,indentButtons:true,contextMenu:true,pageMount:document.body});view.setVisible(true);
 });
 return p;}
// 等进场 / 退场动画播完再量位置（整屏页是从右侧推进来的，途中带着横向位移）。
const settled=p=>p.evaluate(()=>Promise.allSettled(document.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished)));
// 整屏页的状态：是否开着（show 类，状态立即生效）、位置大小、屏幕上中下三处是不是都被它盖住、编辑和阅读用的元素在哪一边。
const pageState=p=>p.evaluate(()=>{const host=document.getElementById('mobileMemoContent'),sheet=document.querySelector('.memo-page'),box=sheet.getBoundingClientRect(),covered=(x,y)=>sheet.contains(document.elementFromPoint(x,y));
 return{mode:view.mode(),shown:sheet.classList.contains('show'),hasPage:host.classList.contains('has-page'),onBody:sheet.parentElement===document.body,box:[box.left,box.top,box.width,box.height].map(Math.round),covers:[covered(195,30),covered(195,450),covered(195,880)],
  inList:host.querySelectorAll('.memo-editor,.memo-reading,.memo-body,.memo-title').length,inPage:sheet.querySelectorAll('.memo-reading,.memo-body,.memo-title').length,cards:host.querySelectorAll('.memo-note-card').length};});
const pageBar=p=>p.evaluate(()=>{const bar=document.querySelector('.memo-page-bar');return{heading:bar.querySelector('.memo-heading').textContent,back:bar.querySelector('.memo-back').getAttribute('aria-label'),state:!bar.querySelector('.memo-save-state').hidden,buttons:[...bar.querySelectorAll('button')].filter(el=>!el.hidden).map(el=>el.textContent||el.getAttribute('aria-label'))};});

test('手机整屏页：点卡片后阅读页盖满屏幕（列表留在下面），编辑和阅读用的元素不在列表那一栏里；返回键先回阅读页，再回列表',async t=>{const p=await phone(t);await seedNotes(p,2);
 assert.deepEqual(await pageState(p),{mode:'list',shown:false,hasPage:true,onBody:true,box:[0,0,0,0],covers:[false,false,false],inList:0,inPage:3,cards:2},'列表：整屏页收着');
 await p.locator('.memo-note-card',{hasText:'合成备忘录 2'}).click();await p.waitForFunction(()=>view.mode()==='reader');await settled(p);
 assert.deepEqual(await pageState(p),{mode:'reader',shown:true,hasPage:true,onBody:true,box:[0,0,390,900],covers:[true,true,true],inList:0,inPage:3,cards:2},'阅读页盖满屏幕（顶栏、底部导航都在它下面）');
 assert.deepEqual(await pageBar(p),{heading:'备忘录',back:'关闭',state:false,buttons:['✕','更多操作','编辑']});
 assert.equal(await p.locator('.memo-page .memo-reading .diary-reader-title').textContent(),'合成备忘录 2');assert.equal(await p.locator('.memo-page .memo-reading').isVisible(),true);
 assert.equal(await p.locator('.memo-editor-bar').isVisible(),false,'整屏页用自己的顶栏，双栏那条不显示');
 // “更多”里的编辑历史：弹层放在整屏页里（不会被它盖在下面）；返回键先关弹层。
 await more(p,'编辑历史');await p.getByRole('dialog',{name:'备忘录版本'}).waitFor();
 assert.equal(await p.locator('.memo-page .memo-history-overlay:not(.is-leaving)').count(),1);
 assert.equal(await p.evaluate(()=>view.handleBack()),true);assert.equal(await p.getByRole('dialog',{name:'备忘录版本'}).count(),0);assert.equal(await modeOf(p),'reader','返回键只关掉弹层');
 // “编辑”：同一页换成编辑；触屏工具条跟着编辑区在整屏页里，编辑正文时出现。
 await startEdit(p);await settled(p);
 assert.deepEqual(await pageBar(p),{heading:'编辑备忘录',back:'结束编辑',state:true,buttons:['✕','更多操作','完成']});
 const body=p.getByLabel('备忘录正文',{exact:true});await body.focus();await p.waitForFunction(()=>document.querySelector('.memo-page .memo-indent-tools.is-touch').classList.contains('is-active'));
 assert.deepEqual(await p.locator('.memo-page .memo-indent-tools .writing-tool').allTextContents(),['缩进','减少缩进','表情']);assert.equal(await p.locator('.memo-page .memo-indent-tools').isVisible(),true);
 assert.equal((await pageState(p)).inList,0);
 await body.fill('手机上改过的合成正文');
 // 返回键第一下：结束编辑（先保存）回阅读页；第二下：回列表，整屏页收起；第三下交还给应用。
 assert.equal(await p.evaluate(()=>view.handleBack()),true);assert.equal(await modeOf(p),'reader');
 assert.equal(await p.evaluate(()=>ChronicleMemoModel.get(memoDoc,'memo_2').body),'手机上改过的合成正文','结束编辑前先保存');
 assert.equal(await p.locator('.memo-page .memo-reading .diary-reader-text').textContent(),'手机上改过的合成正文');assert.equal((await pageState(p)).shown,true);
 assert.equal(await p.evaluate(()=>view.handleBack()),true);assert.equal(await modeOf(p),'list');
 assert.equal((await pageState(p)).shown,false,'回列表：整屏页立即收起（状态不等退场动画）');
 await p.locator('.memo-page').waitFor({state:'hidden',timeout:5000});assert.equal(await p.locator('.memo-page').evaluate(el=>el.classList.contains('is-leaving')||el.hasAttribute('aria-hidden')),false,'退场结束后不留退场标记');
 assert.deepEqual((await pageState(p)).covers,[false,false,false]);assert.equal(await p.locator('.memo-sidebar').isVisible(),true);
 assert.equal(await p.evaluate(()=>view.handleBack()),false,'列表页的返回键交还给应用');
 // 新建：直接进编辑页；写了内容点“完成”，保存后回列表（没有“阅读页”可回）。
 await p.getByRole('button',{name:'＋ 新建',exact:true}).click();await p.waitForFunction(()=>view.mode()==='editor');await settled(p);
 assert.equal((await pageBar(p)).heading,'新建备忘录');assert.equal((await pageState(p)).shown,true);
 await p.getByLabel('备忘录标题').fill('手机上新建的合成备忘录');await finishEdit(p);await p.waitForFunction(()=>view.mode()==='list');
 assert.equal(await p.locator('.memo-note-card',{hasText:'手机上新建的合成备忘录'}).count(),1);assert.equal((await pageState(p)).cards,3);
});

test('手机整屏页：展开成宽屏（折叠屏内屏）再合上，正文文本框还是同一个节点，焦点、选区和没保存的输入都在',async t=>{const p=await phone(t);await seedNotes(p,1);
 await p.locator('.memo-note-card').click();await p.waitForFunction(()=>view.mode()==='reader');await startEdit(p);
 const body=p.getByLabel('备忘录正文',{exact:true}),text='折叠屏开合时正在输入的正文';
 // 把保存按住：开合期间这段输入一直是“还没保存”的。
 await p.evaluate(()=>{holdSave=true;});await body.fill(text);await body.evaluate(el=>{el.focus();el.setSelectionRange(2,7);window.bodyNode=el;});
 const state=()=>p.evaluate(()=>{const host=document.getElementById('mobileMemoContent'),sheet=document.querySelector('.memo-page'),nodes=document.querySelectorAll('.memo-body'),area=window.bodyNode;
  return{same:nodes.length===1&&nodes[0]===area,focused:document.activeElement===area,selection:[area.selectionStart,area.selectionEnd],value:area.value,mode:view.mode(),dirty:view.isDirty(),inList:host.contains(area),inPage:sheet.contains(area),hasPage:host.classList.contains('has-page'),shown:sheet.classList.contains('show')};});
 const narrow={same:true,focused:true,selection:[2,7],value:text,mode:'editor',dirty:true,inList:false,inPage:true,hasPage:true,shown:true},wide={...narrow,inList:true,inPage:false,hasPage:false,shown:false};
 assert.deepEqual(await state(),narrow);
 await p.setViewportSize({width:840,height:900});await p.evaluate(()=>applyShell());await p.waitForFunction(()=>document.getElementById('mobileMemoContent').contains(window.bodyNode));
 assert.deepEqual(await state(),wide,'展开：编辑区搬回双栏，整屏页收起');
 assert.equal(await body.isVisible(),true);assert.equal(await p.locator('.memo-sidebar').isVisible(),true,'宽屏是双栏：列表和编辑区并排');
 await p.setViewportSize({width:390,height:900});await p.evaluate(()=>applyShell());await p.waitForFunction(()=>document.querySelector('.memo-page').contains(window.bodyNode));
 assert.deepEqual(await state(),narrow,'合上：编辑区搬回整屏页');
 // 来回一趟之后照常接着写（替换掉选中的那几个字）、照常保存。
 await p.keyboard.type('接着写');const typed=text.slice(0,2)+'接着写'+text.slice(7);assert.equal(await body.inputValue(),typed);
 assert.equal(await p.evaluate(async()=>{holdSave=false;for(const release of saveResolvers.splice(0))release();return view.flush();}),true);
 assert.equal(await p.evaluate(()=>ChronicleMemoModel.get(memoDoc,'memo_1').body),typed);
});
