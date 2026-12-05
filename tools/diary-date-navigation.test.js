const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model');
const root = path.resolve(__dirname, '..');
let server, browser, origin;

function makeData() {
    const tables = { sample: { name: '合成日历', data: { '2026-10-3': { text: '合成关联日记', color: 'blue' } }, todoData: {}, todos: [] } };
    const doc = Model.docFromLegacy(tables, []);
    doc.diary.categories = { active: { name: '工作', order: 0, updatedAt: 1 } };
    for (const [id,date,category,tags,details] of [
        ['oct1','2026-10-1','active',['导航'],{}], ['oct1b','2026-10-01','',[],{}],
        ['oct3','2026-10-3','active',['导航'],{}], ['oct10','2026-10-10','',[],{}],
        ['oldpin','2024-10-1','active',['导航'],{pinnedAt:Date.now()}],
        ['hidden','2026-10-1','',[],{hidden:true}], ['trash','2026-10-1','',[],{trashedAt:Date.now()}]
    ]) Model.saveDiaryEntry(doc,{id,date,title:'合成 '+id,category,tags,details,content:'只用于隔离导航测试',images:[]});
    for(let i=0;i<180;i++){const d=new Date(Date.UTC(2026,0,1+i));Model.saveDiaryEntry(doc,{id:'older-'+i,date:`${d.getUTCFullYear()}-${d.getUTCMonth()+1}-${d.getUTCDate()}`,title:'合成历史 '+i,content:'历史合成内容',category:'',tags:[],images:[]});}
    require('../shared/calendar-journal').setLinked(doc,{tableId:'sample',dateKey:'2026-10-3',enabled:true});
    return { tables, doc };
}

before(async () => {
    server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        const resource = pathname.startsWith('/mobile/www/') ? pathname.slice('/mobile/www'.length) : pathname;
        if (resource !== '/index.html' && !/^\/(styles|scripts|shared|vendor|css|js(?:\/shared)?)\/[a-zA-Z0-9._-]+\.(css|js)$/.test(resource)) {
            response.writeHead(404); response.end(); return;
        }
        try {
            const file = pathname.startsWith('/mobile/www/js/shared/')
                ? path.join(root, 'shared', path.basename(pathname)) : path.join(root, pathname);
            let data = fs.readFileSync(file);
            if (pathname === '/mobile/www/index.html') data = Buffer.from(data.toString().replace(/<script src="js\/app\.js"><\/script>/, ''));
            response.setHeader('Content-Type', pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.js') ? 'text/javascript' : 'text/html');
            response.end(data);
        } catch (error) { response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHRONICLE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
});

async function fixture(t, mobile) {
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 940 }, timezoneId: 'Asia/Shanghai', locale:'zh-CN' });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date('2026-10-01T04:00:00Z') });
    await page.addInitScript(data => {
        if (!localStorage.getItem('syncDoc')) {
            localStorage.setItem('calendarTables', JSON.stringify(data.tables));
            localStorage.setItem('currentTableId', 'sample');
            localStorage.setItem('customTags', '[]');
            localStorage.setItem('syncDoc', JSON.stringify(data.doc));
            localStorage.setItem('activeWorkspace', 'journal');
        }
    }, makeData());
    async function initialize() {
        if (mobile) await page.evaluate(() => {
            document.body.classList.add('compact');
            document.querySelectorAll('.pane').forEach(el => el.classList.toggle('visible', el.id === 'paneDiary'));
            window.testDoc = JSON.parse(localStorage.getItem('syncDoc')); window.testSaves = 0;
            MobileDiary.init({ onSave() { window.testSaves++; } });
            MobileDiary.setDoc(window.testDoc);
            document.getElementById('diaryFilters').open = false;
        });
        else await page.waitForFunction(() => activeWorkspace === 'journal');
        await page.addStyleTag({ path: path.join(root, 'shared/diary-date-navigation.css') });
    }
    await page.goto(origin + (mobile ? '/mobile/www/index.html' : '/index.html'));
    await initialize();
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    return { page, reload: async () => { await page.reload(); await initialize(); } };
}

async function dataSnapshot(page, mobile) {
    return page.evaluate(mobile => ({ doc: JSON.stringify(mobile ? window.testDoc : loadDiaryDoc()),
        stored: localStorage.getItem('syncDoc'), tables: localStorage.getItem('calendarTables') }), mobile);
}

const Dates=require('../shared/diary-date-navigation');
test('date index canonicalizes dates, rejects invalid dates, ignores hidden/trash and crosses DST by calendar day',()=>{
    const records=[{id:'pin',date:'2024-1-1',details:{pinnedAt:10}},{id:'a',date:'2026-03-08'},{id:'b',date:'2026-3-8'},
        {id:'hidden',date:'2026-3-8',details:{hidden:true}},{id:'trash',date:'2026-3-8',details:{trashedAt:2}},
        {id:'bad',date:'2026-2-30'},{id:'template',date:'2026-3-8',details:{template:true}},{id:'deleted',date:'2026-3-8',deleted:true}];
    const before=JSON.stringify(records),index=Dates.buildIndex(records);
    assert.deepEqual(index.entries.map(e=>e.id),['a','b','pin']);assert.equal(index.locate('2026-3-8').count,2);
    assert.equal(Dates.parse('2026-3-9').ordinal-Dates.parse('2026-3-8').ordinal,1);
    assert.equal(Dates.parse('2026-11-2').ordinal-Dates.parse('2026-11-1').ordinal,1);
    assert.equal(Dates.fromOrdinal(Dates.parse('2024-2-28').ordinal+1),'2024-2-29');assert.equal(Dates.parse('2026-2-29'),null);
    assert.equal(index.locate('2026-3-7').day.key,'2026-3-8');assert.equal(JSON.stringify(records),before);
});
test('100k entries on one day stay bounded without spread overflow; binary nearest does not scan entries',()=>{
    const records=Array.from({length:100000},(_,i)=>({id:String(i),date:'2026-10-1'}));const start=performance.now(),index=Dates.buildIndex(records);
    for(let i=0;i<10000;i++)assert.equal(index.locate('2026-10-2').count,0);
    assert.equal(index.entries.length,100000);assert.equal(index.groups.get('2026-10-1').entries.length,100000);
    assert.ok(performance.now()-start<5000,'100k indexing and 10k nearest queries finish within 5 seconds');
});
test('origin badge is restricted to active valid calendar journal links',()=>{
    const doc={tables:{a:{name:'A'},removed:{name:'removed',deleted:true}}},entry={date:'2026-10-1',details:{calendarLink:{version:1,active:true,tableId:'a',dateKey:'2026-10-01'}}};
    assert.equal(Dates.originLabel(entry,doc),'A');
    for(const details of [{hidden:true},{trashedAt:1},{template:true},{draft:true},{revisionOf:'x'},{recordKind:'event'}])assert.equal(Dates.originLabel({...entry,details:{...entry.details,...details}},doc),'');
    for(const link of [{active:false},{dateKey:'2026-10-2'},{tableId:'removed'},{tableId:'missing'},{version:2}])assert.equal(Dates.originLabel({...entry,details:{calendarLink:{...entry.details.calendarLink,...link}}},doc),'');
});

async function pickDate(page,date){
    const fold=page.locator('#diaryDateNavigation .diary-date-fold');if(!await fold.evaluate(e=>e.open))await fold.locator('summary').click();
    const month=date.split('-').slice(0,2).map((v,i)=>i?v.padStart(2,'0'):v).join('-');
    await page.locator('#diaryDateNavigation input[type=month]').fill(month);await page.locator('#diaryDateNavigation input[type=month]').dispatchEvent('change');
    await page.locator(`#diaryDateNavigation [data-date="${Dates.parse(date).key}"]`).click();
}
for(const mobile of [false,true]){
    const platform=mobile?'mobile':'desktop';
    test(platform+' date navigation is chronological, paged and read-only; blank day locates nearest and restores pinned list',async t=>{
        const {page}=await fixture(t,mobile),before=await dataSnapshot(page,mobile);
        assert.equal(await page.locator('#diaryList .diary-card').first().getAttribute('data-entry-id'),'oldpin');
        assert.equal(await page.locator('#diaryDateNavigation [data-date="2026-10-1"]').getAttribute('data-count'),'2');
        if(mobile){assert.equal(await page.locator('.diary-date-fold').evaluate(e=>e.open),false);assert.ok((await page.locator('#diaryDateNavigation').boundingBox()).height<55);}
        await pickDate(page,'2026-10-3');
        assert.equal(await page.locator('#diaryList .is-date-target').count(),2);
        assert.ok(await page.locator('#diaryList .diary-card').count()<=(mobile?40:60));
        assert.match(await page.locator('.diary-date-position').innerText(),/2026-10-3 · 2 篇/);
        assert.equal(await page.locator('#diaryList .diary-calendar-origin').count(),1);
        const dates=await page.locator('#diaryList .diary-card').evaluateAll(nodes=>nodes.map(e=>e.dataset.date));
        assert.ok(dates.every((date,i)=>!i||Dates.parse(dates[i-1]).ordinal>=Dates.parse(date).ordinal));
        await page.getByRole('button',{name:'查看前一天',exact:true}).click();
        assert.match(await page.locator('.diary-date-position').innerText(),/2026-10-2 没有日记.*最近的 2026-10-1/);
        assert.ok(await page.locator('.diary-date-position').isVisible());
        await pickDate(page,'2026-2-4');
        assert.ok(await page.locator('#diaryList .diary-card').count()<=(mobile?40:60));
        assert.equal(await page.locator('#diaryList .is-date-target').first().getAttribute('data-date'),'2026-2-4');
        assert.equal(await page.locator('#diaryLoadNewer').isVisible(),true);
        await page.locator('#diaryLoadNewer').click();assert.ok(await page.locator('#diaryList .diary-card').count()<=(mobile?80:120));
        await page.getByRole('button',{name:'退出日期定位',exact:true}).click();
        assert.equal(await page.locator('#diaryList .diary-card').first().getAttribute('data-entry-id'),'oldpin');
        assert.deepEqual(await dataSnapshot(page,mobile),before);
    });
    test(platform+' month counts follow combined category tag and search, navigation never re-queries historical documents',async t=>{
        const {page}=await fixture(t,mobile);if(mobile)await page.locator('#diaryFilters>summary').click();
        await page.locator('#diaryCategoryChips').getByRole('button',{name:'工作',exact:true}).click();
        await page.locator('#diaryTagChips').getByRole('button',{name:'#导航',exact:true}).click();
        await page.locator('#diarySearch').fill('oct');await page.waitForFunction(()=>document.querySelectorAll('#diaryList .diary-card').length===2);
        if(mobile)await page.locator('#diaryFilters>summary').click();
        assert.equal(await page.locator('#diaryDateNavigation [data-date="2026-10-1"]').getAttribute('data-count'),'1');
        assert.equal(await page.locator('#diaryDateNavigation [data-date="2026-10-3"]').getAttribute('data-count'),'1');
        await page.evaluate(()=>{window.__dateReads=0;const original=CalendarSyncModel.listDiaryEntries;CalendarSyncModel.listDiaryEntries=(...args)=>{__dateReads++;return original(...args);};});
        await pickDate(page,'2026-10-2');assert.match(await page.locator('.diary-date-position').innerText(),/当前筛选中/);
        await page.getByRole('button',{name:'查看后一天',exact:true}).click();assert.equal(await page.evaluate(()=>__dateReads),0);
        assert.equal(await page.locator('#diaryList .diary-card').count(),2);
        await page.locator('#diarySearch').fill('不存在');await page.waitForFunction(()=>document.querySelectorAll('#diaryList .diary-card').length===0);
        assert.match(await page.locator('.diary-date-position').innerText(),/没有日记.*调整筛选/);
    });
    test(platform+' synthetic screenshots and narrow fold preserve navigation and avoid horizontal overflow',async t=>{
        const {page}=await fixture(t,mobile),shots=path.join(root,'.mac-build/diary-navigation-20261008/screenshots');fs.mkdirSync(shots,{recursive:true});
        await pickDate(page,'2026-10-3');
        await page.screenshot({path:path.join(shots,platform+'-date-context.png')});
        await page.setViewportSize({width:mobile?320:620,height:900});
        const fold=page.locator('.diary-date-fold');if(await fold.evaluate(e=>e.open))await fold.locator('summary').click();
        assert.ok(await page.locator('#diaryDateNavigation').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        await page.screenshot({path:path.join(shots,platform+'-narrow-collapsed.png')});
        await fold.locator('summary').click();
        assert.ok(await page.locator('.diary-date-grid').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        assert.ok(await page.locator('#diaryList').evaluate(e=>e.clientHeight>100));
        await page.screenshot({path:path.join(shots,platform+'-narrow-calendar.png')});
        await page.getByRole('button',{name:'定位今天',exact:true}).click();
        assert.equal(await page.locator('.diary-date-fold>summary').innerText(),'2026 / 10 / 1 · 2 篇');
        await page.setViewportSize({width:mobile?320:540,height:900});
        await page.evaluate(()=>{document.documentElement.dataset.appTheme='ink';document.documentElement.dataset.themeMode='dark';document.documentElement.style.setProperty('--chronicle-diary-font-size','32px');});
        await page.waitForTimeout(250);
        if(!await fold.evaluate(e=>e.open))await fold.locator('summary').click();
        assert.ok(await page.locator('#diaryDateNavigation').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        assert.ok(await page.locator('#diaryList').evaluate(e=>e.clientHeight>100));
        await page.screenshot({path:path.join(shots,platform+'-narrow-ink-large.png')});
    });
    test(platform+' cross-year keyboard selection and refreshed document preserve date position and update counts',async t=>{
        const {page}=await fixture(t,mobile);await pickDate(page,'2024-10-1');
        assert.equal(await page.locator('#diaryList .is-date-target').first().getAttribute('data-entry-id'),'oldpin');
        await pickDate(page,'2026-2-4');
        await page.evaluate(mobile=>{
            const doc=JSON.parse(JSON.stringify(mobile?testDoc:loadDiaryDoc()));
            for(let i=0;i<100;i++)CalendarSyncModel.saveDiaryEntry(doc,{id:'fresh-'+i,date:'2026-10-4',title:'合成刷新',content:'只用于导航刷新测试'});
            if(mobile){window.testDoc=doc;MobileDiary.setDoc(doc);}else setDiaryDoc(doc);
        },mobile);
        assert.equal(await page.locator('#diaryList .is-date-target').first().getAttribute('data-date'),'2026-2-4');
        assert.ok(await page.locator('#diaryList .diary-card').count()<=(mobile?40:60));
        const fold=page.locator('.diary-date-fold');if(!await fold.evaluate(e=>e.open))await fold.locator('summary').click();
        const day=page.locator('.diary-date-day[data-date="2026-2-5"]');await day.focus();await page.keyboard.press('Enter');
        assert.equal(await page.locator('#diaryList .is-date-target').first().getAttribute('data-date'),'2026-2-5');
        assert.equal(await page.evaluate(()=>document.activeElement?.matches('.diary-date-fold>summary,.diary-date-day')),true);
        await page.getByRole('button',{name:'查看后一天',exact:true}).focus();await page.keyboard.press('Enter');
        assert.equal(await page.locator('#diaryList .is-date-target').first().getAttribute('data-date'),'2026-2-6');
        await page.evaluate(mobile=>{
            const doc=JSON.parse(JSON.stringify(mobile?testDoc:loadDiaryDoc()));CalendarSyncModel.trashDiaryEntry(doc,'older-36');
            if(mobile){window.testDoc=doc;MobileDiary.setDoc(doc);}else setDiaryDoc(doc);
        },mobile);
        assert.match(await page.locator('.diary-date-position').innerText(),/2026-2-6 没有日记/);
    });
    test(platform+' newer and older pagination really adds adjacent entries while holding the visible anchor',async t=>{
        const {page}=await fixture(t,mobile);await pickDate(page,'2026-4-4');
        const cards=page.locator('#diaryList .diary-card'),ids=await cards.evaluateAll(nodes=>nodes.map(e=>e.dataset.entryId));
        await page.locator('#diaryLoadNewer').scrollIntoViewIfNeeded();
        const firstTop=(await cards.first().boundingBox()).y;await page.locator('#diaryLoadNewer').click();
        const newer=await cards.evaluateAll(nodes=>nodes.map(e=>e.dataset.entryId));assert.notEqual(newer[0],ids[0]);assert.ok(newer.indexOf(ids[0])>0);assert.equal(newer.at(-1),ids.at(-1));
        assert.ok(Math.abs((await page.locator(`[data-entry-id="${ids[0]}"]`).boundingBox()).y-firstTop)<2);
        const more=page.locator(mobile?'#diaryLoadMoreBtn':'#diaryLoadMore');await more.scrollIntoViewIfNeeded();
        const anchor=await page.locator('#diaryList').evaluate(host=>{const top=host.getBoundingClientRect().top,card=[...host.querySelectorAll('.diary-card')].find(e=>e.getBoundingClientRect().bottom>top);return{id:card.dataset.entryId,top:card.getBoundingClientRect().top};});
        await more.click();const older=await cards.evaluateAll(nodes=>nodes.map(e=>e.dataset.entryId));assert.equal(older[0],newer[0]);assert.ok(older.length>newer.length);assert.notEqual(older.at(-1),newer.at(-1));
        assert.ok(Math.abs((await page.locator(`[data-entry-id="${anchor.id}"]`).boundingBox()).y-anchor.top)<2);
    });
    test(platform+' existing privacy lock conceals date counts, selected summary and date position',async t=>{
        const {page}=await fixture(t,mobile);await pickDate(page,'2026-10-3');
        const fold=page.locator('.diary-date-fold');if(!await fold.evaluate(e=>e.open))await fold.locator('summary').click();
        await page.evaluate(mobile=>(mobile?document.documentElement:document.body).classList.add('journal-locked'),mobile);
        for(const selector of ['#diaryDateNavigation','.diary-date-fold>summary','.diary-date-day[data-date="2026-10-3"]','.diary-date-position'])assert.equal(await page.locator(selector).isVisible(),false,selector);
        await page.evaluate(mobile=>(mobile?document.documentElement:document.body).classList.remove('journal-locked'),mobile);
        assert.equal(await page.locator('.diary-date-fold>summary').innerText(),'2026 / 10 / 3 · 2 篇');
        // 手机上选中的日期有日记时，日期和篇数已写在上面那一行，列表里重复的那句说明不再占一行；电脑端照常显示。
        assert.equal(await page.locator('.diary-date-position').isVisible(),!mobile);
        assert.equal(await page.locator('.diary-date-position').evaluate(node=>node.classList.contains('is-exact')),true);
    });
    if(mobile)test('mobile date steps share one compact row with the selected date; an empty date still explains itself',async t=>{
        const {page}=await fixture(t,true);await pickDate(page,'2026-10-3');
        const nav=await page.locator('#diaryDateNavigation').boundingBox(),summary=await page.locator('.diary-date-fold>summary').boundingBox(),steps=await page.locator('.diary-date-steps').boundingBox();
        assert.ok(nav.height<=46,'日期一行加四个按钮不超过一行高：'+nav.height);
        assert.ok(Math.abs((summary.y+summary.height/2)-(steps.y+steps.height/2))<=3,'按钮和日期在同一行');
        assert.deepEqual(await page.locator('.diary-date-steps button').evaluateAll(nodes=>nodes.map(node=>[node.textContent,node.getAttribute('aria-label'),Math.round(node.getBoundingClientRect().height)>=40])),
            [['‹','查看前一天',true],['今天','定位今天',true],['›','查看后一天',true],['全部','退出日期定位',true]]);
        await page.getByRole('button',{name:'查看前一天',exact:true}).click();
        assert.match(await page.locator('.diary-date-position').innerText(),/2026-10-2 没有日记/);
        assert.equal(await page.locator('.diary-date-position').isVisible(),true,'选中的日期没有日记时，说明照常显示');
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    });
}
