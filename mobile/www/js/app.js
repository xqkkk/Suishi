/**
 * Chronicle · 安卓端主逻辑
 *
 * 与桌面端共用 shared/ 下的同步内核，数据结构、日期键格式完全一致，
 * 所以两端读写的是同一份内容。
 */
(function () {
    'use strict';

    const Model = window.CalendarSyncModel;
    const WebDAV = window.CalendarWebDAV;
    const Engine = window.CalendarSyncEngine;
    // 表格与页面：一个表格有若干页，页面就是原来的 tables[id]（见 shared/calendar-books.js）。
    const Books = window.ChronicleCalendarBooks;

    // ---------------------------------------------------------------
    // Capacitor 插件访问（没装插件时退化成浏览器实现，方便在电脑上调试界面）
    // ---------------------------------------------------------------
    function plugin(name) {
        const cap = window.Capacitor;
        if (cap && cap.Plugins && cap.Plugins[name]) return cap.Plugins[name];
        return null;
    }

    const isNative = Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

    /** 存储：原生上走 Preferences（同时也是桌面小组件的数据来源），否则用 localStorage */
    const store = (function () {
        const prefs=plugin('Preferences'),widget=plugin('CalendarWidget'),cache={},written={},pending={};
        const runtimeKeys=new Set(['syncConfig','deviceId','currentTableId','currentPage','todoFilter','todoSort','upcomingFeatureEnabled','overdueFeatureEnabled','widgetData','widgetPendingActions','pendingSyncTimestamp','pendingLegacyChanges']);
        // 大文档（同步文档、日历界面数据）在原生端存进 SQLite，一篇日记、一条日历记录信息、一个表格各一行（拆分规则见 record-store.js）。
        // 保存时在这里算出哪些行变了，只把这些行交给原生层；以前每次都要把十几 MB 的整份文档传过去再整份写一遍。
        const documentKeys=new Set(['syncDoc','legacyData']),Records=window.ChronicleRecordStore;
        const recordMode=key=>Boolean(prefs&&Records&&documentKeys.has(key)&&Records.layout(key)&&widget?.readRecords&&widget?.writeRecords);
        // 每份文档在库里现在的样子：{generation, state}。generation 是原生层的写入序号，用来发现“后台同步在这期间写过”。
        const recordStates={};
        async function fetchText(file){
            if(!file||typeof window.Capacitor?.convertFileSrc!=='function'||typeof fetch!=='function')return null;
            try{const response=await fetch(window.Capacitor.convertFileSrc(file),{cache:'no-store'});return response.ok?await response.text():null;}catch(_){return null;}
        }
        async function readRecords(key){
            // 原生层把这份文档的全部行导出成一个文件，界面直接读文件；读不到再让插件把内容传回来。
            // 读取或解析失败会抛出，不能当成“没有数据”。
            const info=await widget.readRecords({key,pathOnly:true});
            if(!info?.exists){recordStates[key]={generation:Number(info?.generation)||0,state:null};return null;}
            let dump=null;const direct=typeof info.value==='string'?info.value:await fetchText(info.path);
            if(direct!==null){try{dump=JSON.parse(direct);}catch(_){dump=null;}}
            if(!dump){const full=await widget.readRecords({key});if(typeof full?.value!=='string')throw new Error(T('本机文档暂时读不出来'));dump=JSON.parse(full.value);}
            const loaded=Records.fromDump(dump);
            // relayout：库里这份文档是按旧规则存的（刚从旧版本搬进来时整份放在根里）。下一次写入会按现行规则拆开。
            recordStates[key]={generation:Number(dump.generation)||0,state:loaded.state,relayout:Number(dump.layout)!==Records.LAYOUT_VERSION};
            return JSON.stringify(loaded.value);
        }
        async function writeRecords(key,next){
            for(let attempt=0;attempt<3;attempt++){
                if(!recordStates[key])await readRecords(key);
                const current=recordStates[key],change=Records.diff(current.state,next);
                if(!change.changed&&current.state&&!current.relayout)return;
                try{
                    const result=await widget.writeRecords({key,baseGeneration:current.generation,layout:Records.LAYOUT_VERSION,root:change.rootText,upserts:change.upserts,deletes:change.deletes});
                    recordStates[key]={generation:Number(result?.generation)||0,state:next};return;
                }catch(error){
                    if(error?.code!=='STALE')throw error;
                    // 原生后台同步在这期间写过这份文档：重新读出库里现在的样子，再拿整份文档比一次。结果与以前“整份覆盖”相同。
                    delete recordStates[key];
                }
            }
            throw new Error(T('本机文档正被后台同步占用，稍后重试'));
        }
        // 启动读到按旧规则存的文档时，等界面起来之后（relayoutStale）在后台把它按现行规则重存一遍（内容不变），之后的保存才是“只写变了的行”。
        // 排在这份文档的保存队列里，执行时以库里当时的内容为准：期间若已有新的保存，那次保存已经顺带拆好，这里就什么都不做。
        function scheduleRelayout(key){
            const task=(pending[key]||Promise.resolve()).then(async()=>{const current=recordStates[key];if(!current?.relayout||!current.state)return;await writeRecords(key,Records.snapshot(Records.materialize(current.state),Records.layout(key)));}).catch(error=>console.error('本机文档整理未完成，下次保存时再试',key,error));
            pending[key]=task;task.then(()=>{if(pending[key]===task)delete pending[key];});
        }
        async function readDocument(key){
            if(recordMode(key))return readRecords(key);
            // 旧接口（2.41.0 的原生层、测试桥）：文档是一个文件，先只要位置、直接读文件；读不到再让插件把内容传回来。
            const info=await widget.readDocument({key,pathOnly:true});
            if(typeof info?.value==='string')return info.value;
            if(!info?.exists)return null;
            const direct=await fetchText(info.path);if(direct!==null)return direct;
            const full=await widget.readDocument({key});return typeof full?.value==='string'?full.value:null;
        }
        return {
            async load(keys){const runtime=prefs&&widget?.readSyncState?await widget.readSyncState():null;await Promise.all(keys.map(async key=>{const value=runtime&&runtimeKeys.has(key)?runtime[key]:prefs&&documentKeys.has(key)&&(recordMode(key)||widget?.readDocument)?await readDocument(key):prefs?(await prefs.get({key})).value:localStorage.getItem(key);cache[key]=written[key]=value??null;}));},
            get(key){return cache[key]!==undefined?cache[key]:prefs?null:localStorage.getItem(key);},
            isPersisted(key,value){return prefs?written[key]===value:localStorage.getItem(key)===value;},
            set(key,value,ready=Promise.resolve()){
                const previous=cache[key];cache[key]=value;if(prefs&&pending[key]&&previous===value)return pending[key];
                if(!prefs){if(localStorage.getItem(key)===value)return Promise.resolve(false);localStorage.setItem(key,value);written[key]=value;return Promise.resolve(true);}
                if(!pending[key]&&written[key]===value)return Promise.resolve(false);
                // 按记录保存时，在调用的这一刻就把内容拆好定下来：排队等待期间文档再变也不会写进这一次。内容不是有效 JSON 时任务失败，不写入。
                let snapshot=null,snapshotError=null;if(recordMode(key)){try{snapshot=Records.snapshot(JSON.parse(value),Records.layout(key));}catch(error){snapshotError=error;}}
                const task=(pending[key]||Promise.resolve()).then(()=>ready).then(async()=>{if(written[key]===value)return false;if(snapshotError)throw snapshotError;if(snapshot)await writeRecords(key,snapshot);else if(documentKeys.has(key)&&widget?.writeDocument)await widget.writeDocument({key,value});else if(key==='syncDoc'&&widget?.writeSyncDocument)await widget.writeSyncDocument({value});else if(runtimeKeys.has(key)&&widget?.writeSyncState)await widget.writeSyncState({key,value});else await prefs.set({key,value});written[key]=value;return true;}).catch(error=>{console.error('保存失败',key,error);return false;});
                pending[key]=task;task.then(()=>{if(pending[key]===task)delete pending[key];});return task;
            },
            setPendingSync(stamp,changes){
                const values={pendingSyncTimestamp:String(stamp||0),pendingLegacyChanges:JSON.stringify(Array.isArray(changes)?changes:[])};
                if(!prefs||!widget?.writeSyncStateBatch)return Promise.all(Object.entries(values).map(([key,value])=>this.set(key,value)));
                for(const [key,value]of Object.entries(values))cache[key]=value;
                const task=(pending.__syncClock||Promise.resolve()).then(async()=>{if(Object.entries(values).every(([key,value])=>written[key]===value))return;await widget.writeSyncStateBatch({values});for(const [key,value]of Object.entries(values))written[key]=value;});
                pending.__syncClock=task.catch(error=>console.error('保存同步修改时间失败',error));return task;
            },
            /** 启动完成后调用：把仍按旧规则存放的文档在后台重存一遍。 */
            relayoutStale(){for(const key of documentKeys)if(recordMode(key)&&recordStates[key]?.relayout&&recordStates[key].state)scheduleRelayout(key);},
            async readNative(key){if(!prefs)return this.get(key);if(runtimeKeys.has(key)&&widget?.readSyncState)return (await widget.readSyncState())[key]??null;if(documentKeys.has(key)&&(recordMode(key)||widget?.readDocument))return readDocument(key);const result=await prefs.get({key});return result?.value??null;}
        };
    })();

    // ---------------------------------------------------------------
    // 状态
    // ---------------------------------------------------------------
    const DEFAULT_CONFIG = {
        enabled: false,
        baseUrl: 'https://dav.jianguoyun.com/dav',
        folder: 'CalendarSync',
        username: '',
        password: '',
        activeInterval: 15000,
        idleInterval: 90000
    };

    let config = Object.assign({}, DEFAULT_CONFIG);
    let usageConfigReady = false;
    let tables = {};
    let customTags = [];
    let currentTableId = '';
    let currentDate = new Date();
    // 旧版“日历页 / 待办页”的选择，只在一次性整理（migratePagesOnce）时读取。
    let legacyPage = 'calendar';
    let todoTab = 'active';
    // 筛选、排序和可选日期分类只影响本机查看，不参与同步。
    let todoFilter = 'all';
    let todoSort = 'default';
    let todoAllCalendars = false;
    let todoTargetTableId = '', todoTargetExplicit = false, todoDraftTableId = '';
    let todoSearch = '';
    let upcomingFeatureEnabled = false;
    let overdueFeatureEnabled = false;
    let activePane = 'calendar';        // 窄屏时当前显示哪个面板
    let engine = null,syncWorker=null;
    let legacyRevision=0,docRevision=0,lastSyncMode=null,legacyWrite=Promise.resolve(),pendingClockWrite=Promise.resolve(),canonicalWrite=Promise.resolve();
    let sectionFingerprints=null;
    let localLegacyMaterialized=false,localMaterialization=null;
    // passwordEdited：打开表单后动过密码栏（哪怕填回同一个），才算同意把它用在新的服务器或账号上。
    let settingsDirty=false,settingsLoaded=false,passwordEdited=false;

    let editingKey = null,editingTableId=null,editingTextBase='',editingInitialCell={},editingLinkBase=false,editorSession=0,editingSaving=false;
    let editingColor = '';
    let editingTags = [];
    let dayTodoKey = null, dayTodoTableId = null;
    // 全新安装时先不建默认表，等首轮同步结束再决定（见 ensureTable）
    let allowDefaultTable = true;
    let firstSyncSettled = false;
    // 日记模块拿到同步文档之后才画“写过日记”的小圆点（启动时日历先于文档显示）。
    let diaryReady = false;

    const $ = (id) => document.getElementById(id);
    // 日期时间按界面语言显示（中文界面仍是 zh-CN）。
    const uiLocale = () => window.ChronicleI18n?.locale?.() || 'zh-CN';
    // 页面上写死的文字由 i18n-static.js 统一换成当前语言，但它不改 textarea；两处正文框的提示文字在这里补上。
    (() => { const diary = $('diaryContent'), cell = $('editorText'); if (diary) { diary.placeholder = T('今天发生了什么…'); diary.setAttribute('aria-label', T('日记正文')); } if (cell) cell.placeholder = T('记录点什么…'); })();
    const calendarMetadata=window.ChronicleCalendarMetadataUI.create({host:$('calendarMetadataHost'),isActive:()=>Boolean(editingKey)&&!journalLocked(),
        getPreference:()=>window.ChronicleDiaryContext.autoPreference(localStorage.getItem('chronicle.autoContext')),
        setPreference:value=>{localStorage.setItem('chronicle.autoContext',value==='auto'?'true':'false');if($('journalAutoContext'))$('journalAutoContext').checked=value==='auto';},
        getLatestMetadata:target=>target?Model.readCellMetadata(currentDoc(),target.tableId,target.date):editingKey?Model.readCellMetadata(currentDoc(),editingTableId,editingKey):null,
        lateStatusHost:$('paneCalendar'),persistCaptured:persistCapturedCalendarContext,isSavedTargetValid:target=>{const fresh=calendarContextTarget(target.tableId,target.date);return Boolean(fresh&&fresh.cellClock===target.cellClock&&fresh.createdAt===target.createdAt);},
        platform:{getDeviceInfo:()=>plugin('JournalContext')?.getDevice?.(),capabilities:async()=>({location:Boolean(plugin('JournalContext')?.locate)}),
            getCurrentLocation:async()=>{const value=await plugin('JournalContext').locate({includeAddress:true});if(value.status!=='ok')throw Object.assign(Error(T('暂未取得定位')),{code:value.status});return value;},
            request:plugin('CapacitorHttp')?async url=>(await plugin('CapacitorHttp').get({url,connectTimeout:12000,readTimeout:12000})).data:undefined}});
    function calendarRecordExists(doc,tableId,key){const same=value=>String(value).split('-').map(Number).join('-')===String(key).split('-').map(Number).join('-');return Object.entries(doc.tables?.[tableId]?.days||{}).some(([date,cell])=>same(date)&&cell&&!cell.deleted)||Object.keys(doc.calendarMetadata?.[tableId]||{}).some(same);}
    function calendarContextTarget(tableId,date){const doc=currentDoc(),table=doc.tables?.[tableId],key=window.ChronicleCalendarJournal.dateKey(date),cell=Object.entries(table?.days||{}).find(([value])=>window.ChronicleCalendarJournal.dateKey(value)===key)?.[1],meta=Model.readCellMetadata(doc,tableId,date);if(!table||table.deleted||table.archive?.archived||!tables[tableId]||tables[tableId].archived||cell?.deleted||(!cell&&!calendarRecordExists(doc,tableId,date)))return null;return{tableId,date,cellClock:cell?.updatedAt??null,createdAt:meta.details.createdAt??null};}
    async function persistCapturedCalendarContext(target,makePatch,allowed){
        if(!allowed())return;await window.MobileChronicle.flushLocal();if(!allowed())return;
        const freshTarget=calendarContextTarget(target.tableId,target.date);if(!freshTarget||freshTarget.cellClock!==target.cellClock||freshTarget.createdAt!==target.createdAt)return;
        const base=currentDoc(),patch=makePatch(Model.readCellMetadata(base,target.tableId,target.date));if(!Object.keys(patch).length||!allowed())return;
        const key=window.ChronicleCalendarJournal.dateKey(target.date),oldRecord=base.calendarMetadata?.[target.tableId]?.[key];
        const nextDoc={...base,calendarMetadata:{...(base.calendarMetadata||{}),[target.tableId]:{...(base.calendarMetadata?.[target.tableId]||{})}}};
        if(!Model.saveCellMetadata(nextDoc,target.tableId,target.date,patch).changed)return;
        nextDoc.calendarMetadata[target.tableId][key]={...(oldRecord||{}),...nextDoc.calendarMetadata[target.tableId][key]};
        const candidate=Model.stableStringify(nextDoc.calendarMetadata[target.tableId][key]),context={tableId:target.tableId,key:target.date,session:-1,lateContext:true};
        try{await commitCalendarDate({doc:nextDoc,dateKey:key,changed:true,metadataChanged:true},context,tables[target.tableId].data[target.date]||null);}
        catch(error){
            // Revert only our still-unmodified metadata candidate. Keep any
            // concurrent body, journal, todo, or metadata edit intact.
            const current=currentDoc();if(Model.stableStringify(current.calendarMetadata?.[target.tableId]?.[key])===candidate){
                const dates={...(current.calendarMetadata?.[target.tableId]||{})};if(oldRecord)dates[key]=oldRecord;else delete dates[key];
                const ledger={...(current.calendarMetadata||{})};if(Object.keys(dates).length)ledger[target.tableId]=dates;else delete ledger[target.tableId];
                syncDocCache={...current};if(Object.keys(ledger).length)syncDocCache.calendarMetadata=ledger;else delete syncDocCache.calendarMetadata;
                const table={...tables[target.tableId]};if(ledger[target.tableId])table.calendarMetadata=ledger[target.tableId];else delete table.calendarMetadata;
                tables={...tables,[target.tableId]:table};docCanonical=Model.stableStringify(syncDocCache);docRevision++;legacyRevision++;window.MobileDiary?.setDoc(syncDocCache,{render:false});
                const raw=docCanonical,legacyRaw=JSON.stringify({tables,customTags});legacyWrite=store.set('legacyData',legacyRaw,pendingClockWrite).then(()=>{if(!store.isPersisted('legacyData',legacyRaw))throw Error(T('本机日历尚未保存，请重试'));});canonicalWrite=legacyWrite.then(()=>persistCanonical(raw,true));legacyWrite.catch(()=>{});canonicalWrite.catch(()=>{});
            }throw error;
        }
    }

    // 与桌面端保持完全一致的日期键格式（不补零）
    const dateKey = (year, month, day) => `${year}-${month + 1}-${day}`;

    function currentTable() {
        return tables[currentTableId];
    }

    function visibleTableIds() {
        return Object.keys(tables).filter((id) => !tables[id].archived);
    }

    // 每个表格上次停留的页面、新待办默认放进哪一页：只记在本机。
    function readLocalMap(key){try{const value=JSON.parse(localStorage.getItem(key)||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch(_){return {};}}
    function writeLocalMap(key,id,value){try{const map=readLocalMap(key);if(map[id]===value)return;map[id]=value;localStorage.setItem(key,JSON.stringify(map));}catch(_){/* 只是便利设置，失败不影响数据 */}}
    function bookIdOf(pageId){const book=Books.bookOf(tables,pageId);return book?book.id:'';}
    function rememberBookPage(pageId){const book=bookIdOf(pageId);if(book)writeLocalMap('chronicle.bookPages',book,pageId);}
    /** 当前表格：当前页面所在的表格；不可用时取第一个未归档的表格。 */
    function currentBookId(){const books=Books.list(tables),id=bookIdOf(currentTableId);return books.some(book=>book.id===id)?id:(books[0]?books[0].id:'');}
    function bookPageIds(bookId){return bookId?Books.pagesOf(tables,bookId):[];}
    function defaultTodoTarget(bookId){return bookId?Books.todoTarget(tables,bookId,{preferred:readLocalMap('chronicle.todoTargets')[bookId],fallback:currentTableId}):'';}

    function hasTable() {
        ensureTable();
        return Boolean(tables[currentTableId]);
    }

    /** 首轮同步结束后放开建表限制：云端没有数据才建默认表 */
    function settleFirstSync() {
        if (firstSyncSettled) return;
        firstSyncSettled = true;
        allowDefaultTable = true;
        const had = Boolean(tables[currentTableId]);
        ensureTable();
        if (!had) {
            if(persistLocal(()=>{legacyRevision++;engine?.notifyLocalChange();})&&!engine){Model.applyLegacyChanges(currentDoc(),tables,customTags);persistDoc();}
            renderTableTabs();
            renderCalendar();
            renderTodoList();
            exportWidgetData();
        }
    }

    function ensureTable() {
        // 全新安装且还没同步过时不要急着建表：先等云端数据下来。
        // 否则这张空的「默认表格」会被推上云，每装一台新设备就多一张废表。
        if (Object.keys(tables).length === 0 && allowDefaultTable) {
            const id = 'table_' + Date.now();
            tables[id] = { name: T('默认表格'), data: {}, todoData: {}, todos: [] };
            currentTableId = id;
        }
        if (Object.keys(tables).length === 0) return;
        const visibleIds = visibleTableIds();
        if (!visibleIds.includes(currentTableId)) currentTableId = visibleIds[0] || '';
        // 并发归档可能暂时没有可见表格；保留数据，让用户从设置恢复。
        if (!currentTableId) return;
        const table = tables[currentTableId];
        if (!table.data) table.data = {};
        if (!table.todoData) table.todoData = {};
        if (!Array.isArray(table.todos)) table.todos = [];
    }

    function persistLocal(beforeWrite) {
        const raw=JSON.stringify({tables:tables,customTags:customTags}),changed=store.get('legacyData')!==raw;
        if(changed)beforeWrite?.();pendingClockWrite=pendingClockWrite.catch(()=>{let changes=[];try{changes=JSON.parse(store.get('pendingLegacyChanges')||'[]');}catch(_){}return store.setPendingSync(Number(store.get('pendingSyncTimestamp'))||0,changes);});legacyWrite=store.set('legacyData',raw,pendingClockWrite).then(()=>{if(!store.isPersisted('legacyData',raw))throw new Error(T('本机日历尚未保存，请重试'));});legacyWrite.catch(error=>console.error('本机日历保存失败',error));store.set('currentTableId',currentTableId);return changed;
    }

    /** 任何本地改动都走这里：存本地 -> 通知同步 -> 重绘 -> 更新桌面小组件 */
    function commit(rerender) {
        ensureTable();
        if(persistLocal(()=>{legacyRevision++;engine?.notifyLocalChange();})&&!engine){Model.applyLegacyChanges(currentDoc(),tables,customTags);persistDoc();}
        if (rerender !== false) {
            renderCalendar();
            renderTodoList();
        }
        exportWidgetData();
        window.MobileJournalReview?.refresh();
    }

    // ---------------------------------------------------------------
    // 渲染：表格标签
    // ---------------------------------------------------------------
    // 页签只显示当前表格的页面；＋ 新建一页，⋯（或长按页签）重命名、移动、删除。
    // 正在给页面改名时，同步刷新不重建页签，免得输入到一半的名字被冲掉。
    let pageRenameActive = false;
    function renderTableTabs() {
        if (pageRenameActive) return;
        const host = $('tableTabs');
        host.innerHTML = '';
        const bookId = currentBookId(), group = bookId ? Books.find(tables, bookId) : null, pages = group ? group.visible : [];
        host.setAttribute('aria-label', group ? T('“{name}”的页面', { name: group.name }) : T('页面'));
        // 最前面的放大镜：在所有页面的日期格子里搜索。
        if (group) {
            const search = document.createElement('button');
            search.type = 'button'; search.id = 'calendarSearchBtn'; search.className = 'table-tab table-tab-tool calendar-search-button';
            search.title = T('搜索日历'); search.setAttribute('aria-label', T('搜索日历')); search.innerHTML = SEARCH_ICON; search.onclick = openCalendarSearch;
            host.appendChild(search);
        }
        pages.forEach((id, index) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'table-tab' + (id === currentTableId ? ' active' : '');
            btn.dataset.pageId = id;
            btn.textContent = tables[id].name || T('未命名');
            btn.onclick = () => switchTable(id);
            window.ChronicleContextMenu?.bind(btn, () => pageMenu(id, index, pages.length), { label: T('页面操作') });
            host.appendChild(btn);
        });
        if (!group) { renderCalendarJump(); return; }
        const add = document.createElement('button');
        add.type = 'button'; add.id = 'addPageBtn'; add.className = 'table-tab table-tab-tool'; add.textContent = '＋';
        add.title = T('在当前表格新建一页'); add.setAttribute('aria-label', T('新建页面')); add.onclick = addPage;
        const more = document.createElement('button');
        more.type = 'button'; more.id = 'pageMenuBtn'; more.className = 'table-tab table-tab-tool'; more.textContent = '⋯';
        more.title = T('当前页面：重命名、移动、删除'); more.setAttribute('aria-label', T('当前页面操作'));
        more.onclick = () => {
            const box = more.getBoundingClientRect(), index = pages.indexOf(currentTableId);
            window.ChronicleContextMenu?.open({ x: Math.max(8, box.right - 180), y: box.bottom + 4, items: pageMenu(currentTableId, index, pages.length), label: T('页面操作'), target: more });
        };
        host.append(add, more);
        renderCalendarJump();
    }

    // 页签行右端的“今天 / 返回刚才的月份”（不占月历的位置，只在用得上时出现）：
    // 不在本月时是“今天”；按它或点月份标题回到本月后，变成“↩ 刚才的月份”，点它回去——两边可以来回切换。
    // 规则见 shared/return-jump.js。
    const calendarReturn = window.ChronicleReturnJump ? window.ChronicleReturnJump.tracker() : null;
    const monthKey = date => date.getFullYear() + '-' + (date.getMonth() + 1);
    let calendarJump = null;
    function goToToday() {
        const now = new Date();
        if (calendarReturn) calendarReturn.leave(monthKey(currentDate), monthKey(now));
        currentDate = now; renderCalendar(); animateCalendarTurn();
    }
    function returnFromToday() {
        if (!calendarReturn || !calendarReturn.target) return;
        const [year, month] = calendarReturn.target.split('-').map(Number);
        currentDate = new Date(year, month - 1, 1); renderCalendar(); animateCalendarTurn();
    }
    // 翻月的一下轻动画（样式在 shared/motion.css，与电脑端 animateCalendarTransition 同一套）：上一月从左、下一月从右，
    // “今天”“返回”只淡入。只在用户翻月时调用；保存、同步引起的重画不经过这里。
    let calendarTurnTimer = null;
    function animateCalendarTurn(direction = '') {
        const grid = $('daysGrid');
        if (!grid) return;
        clearTimeout(calendarTurnTimer);
        grid.classList.remove('calendar-month-enter');
        if (!window.ChronicleMotion || window.ChronicleMotion.reduced()) return;
        grid.dataset.direction = direction;
        void grid.offsetWidth;
        grid.classList.add('calendar-month-enter');
        calendarTurnTimer = setTimeout(() => grid.classList.remove('calendar-month-enter'), 360);
    }
    function renderCalendarJump() {
        const host = $('tableTabs'), Jump = window.ChronicleReturnJump;
        if (!host || !Jump || !calendarReturn) return;
        if (!calendarJump) { calendarJump = document.createElement('button'); calendarJump.type = 'button'; calendarJump.id = 'calendarJumpBtn'; calendarJump.className = 'calendar-jump'; }
        const here = monthKey(currentDate), away = here !== monthKey(new Date()), back = !away && calendarReturn.visible(here);
        if (away) {
            calendarJump.textContent = T('今天'); calendarJump.title = T('回到今天'); calendarJump.setAttribute('aria-label', T('回到今天'));
            calendarJump.dataset.jump = 'today'; calendarJump.onclick = goToToday;
        } else if (back) {
            Jump.fill(calendarJump, Jump.monthText(calendarReturn.target), Jump.monthLabel(calendarReturn.target));
            calendarJump.dataset.jump = 'back'; calendarJump.onclick = returnFromToday;
        }
        calendarJump.hidden = !away && !back;
        if (host.lastElementChild !== calendarJump) host.append(calendarJump);
    }

    function pageMenu(id, index, count) {
        return [
            { label: T('重命名'), action: () => renamePage(id) },
            { label: T('向左移'), disabled: index <= 0, action: () => movePage(id, -1) },
            { label: T('向右移'), disabled: index < 0 || index >= count - 1, action: () => movePage(id, 1) },
            { label: T('新建一页'), action: addPage },
            '-',
            { label: T('删除这一页…'), danger: true, disabled: count <= 1, hint: count <= 1 ? T('最后一页') : '', action: () => deletePage(id) }
        ];
    }

    function renamePage(id) {
        const tab = Array.from($('tableTabs').querySelectorAll('.table-tab')).find(node => node.dataset.pageId === id);
        if (!tab || !tables[id]) return;
        const input = document.createElement('input');
        input.type = 'text'; input.className = 'table-tab-input'; input.maxLength = 40;
        input.value = tables[id].name || ''; input.setAttribute('aria-label', T('页面名称'));
        let done = false;
        const finish = (save) => { if (done) return; done = true; pageRenameActive = false; if (save && Books.renamePage(tables, id, input.value)) commit(false); renderTableTabs(); };
        input.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); finish(true); } else if (e.key === 'Escape') finish(false); };
        input.onblur = () => finish(true);
        tab.replaceWith(input);
        pageRenameActive = true;
        input.focus(); input.select();
    }

    function addPage() {
        const bookId = currentBookId();
        if (!bookId) return;
        const id = Books.addPage(tables, bookId, { name: T('新页面') });
        if (!id) return;
        commit(false);
        switchTable(id);
        setTimeout(() => renamePage(id), 0);
    }

    function movePage(id, step) {
        if (!Books.movePage(tables, id, step)) return;
        commit(false);
        renderTableTabs();
    }

    function deletePage(id) {
        const pages = bookPageIds(bookIdOf(id));
        if (!tables[id]) return;
        if (pages.length <= 1) { toast(T('这是表格的最后一页，可在 设置 → 通用 → 表格 删除整个表格')); return; }
        if (!confirm(T('永久删除页面「{name}」及其中的全部记录？此操作无法撤销。', { name: tables[id].name || T('未命名') }))) return;
        const index = pages.indexOf(id), next = pages[index + 1] || pages[index - 1] || '';
        delete tables[id];
        if (id === currentTableId) { currentTableId = next; rememberBookPage(next); }
        commit();
        renderTableTabs();
        toast(T('页面已删除'));
    }

    function switchTable(id) {
        if(!tables[id]||tables[id].archived)return false;
        const previousBook=bookIdOf(currentTableId),nextBook=bookIdOf(id);
        currentTableId=id;store.set('currentTableId',id);rememberBookPage(id);
        // 待办栏的范围是整个表格：同一表格内换页不改新增位置，换到别的表格才跟着换。
        if(previousBook!==nextBook&&(!todoAllCalendars||(!todoTargetExplicit&&!hasTodoDraft()))){todoTargetExplicit=false;todoTargetTableId=defaultTodoTarget(nextBook);todoDraftTableId=hasTodoDraft()?todoTargetTableId:'';}
        renderTableTabs();renderCalendar();renderTodoList();exportWidgetData();return true;
    }

    /** 切换到某个表格：回到它上次停留的页面，否则第一页。 */
    function switchBook(bookId){const id=Books.pageToOpen(tables,bookId,readLocalMap('chronicle.bookPages')[bookId]);return id?switchTable(id):false;}

    // ---------------------------------------------------------------
    // 渲染：月历
    // ---------------------------------------------------------------
    function renderCalendar() {
        const grid0 = $('daysGrid');
        if (!hasTable()) {
            // 首次安装、云端数据还没下来
            grid0.innerHTML = '';
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.style.gridColumn = '1/-1';
            empty.textContent = Object.keys(tables).length
                ? T('表格已全部归档，请从设置中恢复。')
                : planApplies(config.baseUrl) ? T('正在从坚果云获取数据…') : T('正在从同步服务器获取数据…');
            grid0.appendChild(empty);
            $('monthTitle').textContent = T('{y}年{m|month}月', { y: currentDate.getFullYear(), m: currentDate.getMonth() + 1 });
            renderCalendarJump();
            return;
        }

        const year = currentDate.getFullYear();
        const month = currentDate.getMonth();

        $('monthTitle').textContent = T('{y}年{m|month}月', { y: year, m: month + 1 });
        renderCalendarJump();

        fillMonth($('daysGrid'), year, month);
        // 编辑面板开着时，别处或同步带来的待办改动也刷新到面板里。
        if (editingKey && $('editorMask').classList.contains('show')) renderEditorTodos();
        // 开着的“这一天”展示页、日历搜索结果跟着更新。
        refreshCalendarLayers();
    }

    /** 把当前页面某一个月的格子画进 grid（先清空）。renderCalendar 画眼前的这个月；拖动翻月时旁边那个月也用它画在一份临时的月历里（monthSlide）。 */
    function fillMonth(grid, year, month) {
        grid.innerHTML = '';

        const firstDay = new Date(year, month, 1);
        // 每周从周日开始（第一列周日、最后一列周六），与桌面端一致
        const leading = firstDay.getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        grid.style.setProperty('--calendar-rows', Math.ceil((leading + daysInMonth) / 7));

        for (let i = 0; i < leading; i++) {
            const cell = document.createElement('div');
            cell.className = 'day empty';
            grid.appendChild(cell);
        }

        const today = new Date();
        const table = currentTable();
        const diaryCounts = diaryReady && window.MobileDiary ? window.MobileDiary.dateCounts() : {};

        for (let day = 1; day <= daysInMonth; day++) {
            const key = dateKey(year, month, day);
            const cell = document.createElement('div');
            const info = table.data[key] || {};
            const isToday = today.getFullYear() === year && today.getMonth() === month && today.getDate() === day;

            // 周六、周日：格子默认带一点浅色底（标了颜色的格子仍按所标颜色）。
            const weekday = (leading + day - 1) % 7;
            cell.className = 'day' + (info.color ? ' ' + info.color : '') + (isToday ? ' today' : '') + (weekday === 0 || weekday === 6 ? ' weekend' : '');
            cell.dataset.date = key;

            const num = document.createElement('div');
            num.className = 'day-num';
            num.textContent = day;
            cell.appendChild(num);

            // 这天写过日记就打个点
            if (diaryCounts[key]) {
                const dot = document.createElement('span');
                dot.className = 'diary-dot';
                dot.textContent = diaryCounts[key] > 1 ? diaryCounts[key] : '';
                dot.onclick = (event) => {
                    event.stopPropagation();
                    switchPane('diary');
                    window.MobileDiary.openForDate(key);
                };
                cell.appendChild(dot);
            }

            // 每一页都同时显示格子文字、标签和当天待办（原“待办页”的内容）。
            if (info.text) {
                const text = document.createElement('div');
                text.className = 'day-text';
                // 关联了日记的格子，文字里可能有日记正文里插入的图片：格子里写作“[图片]”（原文不改）。
                text.textContent = String(info.text).replace(/!\[(?:[^\]\\\n]|\\.)*\]\(chronicle-asset:[A-Za-z0-9][A-Za-z0-9_-]{0,180}\)/g, T('[图片]'));
                if (info.fontSize !== undefined && Number.isFinite(Number(info.fontSize))) text.style.fontSize = Number(info.fontSize) + 'px';
                cell.appendChild(text);
            }
            if (info.tags && info.tags.length) {
                const tagBox = document.createElement('div');
                tagBox.className = 'day-tags';
                info.tags.slice(0, 2).forEach((tag) => {
                    const chip = document.createElement('span');
                    chip.className = 'day-tag';
                    chip.textContent = tag;
                    tagBox.appendChild(chip);
                });
                cell.appendChild(tagBox);
            }
            const todos = (table.todoData || {})[key] || [];
            if (todos.length) {
                cell.classList.add('has-todos');
                if (info.text) cell.classList.add('has-text-and-todos');
                todos.slice(0, 3).forEach((todo) => {
                    const row = document.createElement('div');
                    // 紧急、重要在日历格里也看得出来：圆点和文字带颜色。
                    row.className = 'cell-todo' + (todo.done ? ' done' : '') + (todo.urgent ? ' is-urgent' : '') + (todo.important ? ' is-important' : '');
                    if (window.ChronicleMotion?.marked('todo:' + todo.id)) row.classList.add('is-just-toggled');
                    const dot = document.createElement('i');
                    dot.className = 'cell-todo-dot';
                    const label = document.createElement('span');
                    label.textContent = todo.text;
                    row.appendChild(dot);
                    row.appendChild(label);
                    cell.appendChild(row);
                });
            }
            // 写了内容的格子先看展示页，空格子直接编辑。
            cell.onclick = () => openCalendarDay(key, year, month, day);
            // 长按（电脑上右键）：编辑、当天待办与日记、复制、清空。与电脑端日期格的右键菜单相同。
            window.ChronicleContextMenu?.bind(cell, () => dayMenu(key, year, month, day), { label: T('日期操作'), title: () => dayMenuTitle(key, year, month, day) });

            grid.appendChild(cell);
        }
    }

    /**
     * 拖动翻月（mobile/www/js/pane-swipe.js 在日历页先问这里）：direction 1 是下一个月，-1 是上一个月。
     * 规则（用户 2026-12-03）：往前总是上一个月；往后，眼前的月份还没到本月时是下一个月，已经是本月（或更晚）就不翻月——
     * 交给外面换到下一个页面（日记）。
     * 返回 shared/pane-swipe.js 要的“目标”：旁边那个月先画在一份临时的月历里，盖在原来的位置上，跟着手滑进来；
     * 滑到位后才真的翻月（renderCalendar），临时的那份拿掉。
     */
    function monthSlide(direction) {
        const grid = $('daysGrid'), pane = $('paneCalendar');
        if (!grid || !pane || !hasTable()) return null;
        const today = new Date(), shown = currentDate.getFullYear() * 12 + currentDate.getMonth();
        if (direction > 0 && shown >= today.getFullYear() * 12 + today.getMonth()) return null;
        const next = new Date(currentDate.getFullYear(), currentDate.getMonth() + (direction > 0 ? 1 : -1), 1);
        const shownKey = monthKey(currentDate) + '|' + currentTableId;
        let ghost = null;
        return {
            key: 'month:' + monthKey(next),
            width: pane.clientWidth,
            from: [grid],
            enter() {
                ghost = document.createElement('div');
                ghost.className = 'days calendar-month-peer';
                ghost.setAttribute('aria-hidden', 'true');
                // 刚点过“上个月 / 下个月”的那一下淡入还没播完的话先停掉，不然它会盖住跟手的位移。
                grid.classList.remove('calendar-month-enter');
                fillMonth(ghost, next.getFullYear(), next.getMonth());
                ghost.style.left = grid.offsetLeft + 'px'; ghost.style.top = grid.offsetTop + 'px';
                ghost.style.width = grid.offsetWidth + 'px'; ghost.style.height = grid.offsetHeight + 'px';
                pane.appendChild(ghost);
                // 格子里的文字按格子高度截到整行（和眼前的月历一样）。
                window.MobileLayoutFit?.fitGrid?.(ghost);
                return [ghost];
            },
            leave() { if (ghost) ghost.remove(); ghost = null; pane.scrollLeft = 0; },
            // 滑到位之前别处已经翻了月、换了页面（比如点了“今天”）：以那一次为准，这一次不算。
            commit() { if (monthKey(currentDate) + '|' + currentTableId !== shownKey) return false; currentDate = next; renderCalendar(); window.MobileLayoutFit?.refresh?.(); return true; }
        };
    }

    // ---------------------------------------------------------------
    // 渲染：待办列表（普通待办 + 带日期的待办合在一起）
    // ---------------------------------------------------------------
    function toView(todo, date, index, tableId) {
        return {
            tableId: tableId || currentTableId,
            id: todo.id,
            text: todo.text,
            notes: todo.notes||'',
            images: Array.isArray(todo.images) ? todo.images : [],
            done: Boolean(todo.done),
            urgent: Boolean(todo.urgent),
            important: Boolean(todo.important),
            createdAt: Number(todo.createdAt) || Model.createdAtFromId(todo.id),
            date: date,
            order: index
        };
    }

    /** 汇总指定页面（数组）或全部未归档页面的待办；待办栏与小组件各自传入范围。 */
    function collectTodos(onlyIds) {
        const items = [], scope = Array.isArray(onlyIds) ? onlyIds : null;
        visibleTableIds().filter(id => !scope || scope.includes(id)).forEach(id => {
            const table = tables[id];
            (table.todos || []).forEach((todo, index) => items.push(toView(todo, null, index, id)));
            Object.keys(table.todoData || {}).forEach(key => {
                (table.todoData[key] || []).forEach((todo, index) => items.push(toView(todo, key, index, id)));
            });
        });
        return items;
    }

    function hasTodoDraft(){return Boolean($('todoInput')?.value.trim());}
    function validTodoTable(id){return Boolean(id&&tables[id]&&!tables[id].archived);}
    /** 新待办放进哪一页：全部表格时用选定的页面；当前表格时用手动选的页面，否则默认页面（上次用的或待办最多的一页）。 */
    function selectedTodoTarget(){
        if(todoAllCalendars)return todoTargetTableId;
        const bookId=currentBookId();
        return todoTargetExplicit&&bookPageIds(bookId).includes(todoTargetTableId)?todoTargetTableId:defaultTodoTarget(bookId);
    }
    function todoDraftBlocked(){return hasTodoDraft()&&todoDraftTableId&&(!validTodoTable(todoDraftTableId)||(!todoAllCalendars&&!bookPageIds(currentBookId()).includes(todoDraftTableId)));}
    function noteTodoDraft(){
        if(!hasTodoDraft())todoDraftTableId='';
        else if(!todoDraftTableId)todoDraftTableId=selectedTodoTarget();
        renderTodoTableControls();
    }
    function renderTodoTableControls() {
        const ids=visibleTableIds(),books=Books.list(tables),bookId=currentBookId(),pages=bookPageIds(bookId),scope=$('todoTableFilter'),target=$('todoTargetTable');
        if(!todoTargetExplicit&&!hasTodoDraft())todoTargetTableId=defaultTodoTarget(bookId);
        if(!todoTargetTableId&&!todoDraftTableId&&!todoTargetExplicit)todoTargetTableId=defaultTodoTarget(bookId);
        const choices=todoAllCalendars?ids:pages,chosen=selectedTodoTarget(),multiple=todoAllCalendars||pages.length>1;
        const targetLabel=id=>todoAllCalendars?Books.label(tables,id):(tables[id]?.name||T('未命名页面'));
        function option(select,value,label,disabled=false){const node=document.createElement('option');node.value=value;node.textContent=label;node.disabled=disabled;select.append(node);}
        if(scope){scope.replaceChildren();option(scope,'',books.length?T('全部表格'):T('暂无可用表格'));books.forEach(book=>option(scope,book.id,book.name||T('未命名表格')));scope.value=todoAllCalendars?'':bookId;scope.disabled=!books.length;}
        if(target){target.replaceChildren();if(!choices.includes(chosen))option(target,chosen||'',chosen?T('原位置不可用，请重新选择'):T('请选择新增位置'),true);choices.forEach(id=>option(target,id,targetLabel(id)));target.value=chosen||'';target.disabled=!choices.length;}
        const label=$('todoTargetLabel');if(label)label.hidden=!multiple;
        const detailsSummary=$('todoDetailsSummary');if(detailsSummary){const due=$('todoDueDate')?.value,targetName=validTodoTable(chosen)?targetLabel(chosen):T('选择位置');detailsSummary.textContent=multiple?T('到 {name}',{name:targetName}):(due?T('日期 · 1'):T('选项'));detailsSummary.title=multiple?(due?T('新增到：{name}；截止日期：{due}',{name:targetName,due}):T('新增到：{name}',{name:targetName})):due?T('截止日期：{due}',{due}):T('设置截止日期');detailsSummary.dataset.active=String(Boolean(due)||todoAllCalendars);}
        $('paneTodo').classList.toggle('all-calendars',todoAllCalendars);
        const search=$('todoSearch');if(search){search.placeholder=todoAllCalendars?T('搜索全部表格待办'):T('搜索当前表格待办');search.setAttribute('aria-label',search.placeholder);}
        const blocked=todoDraftBlocked(),valid=validTodoTable(selectedTodoTarget());
        $('todoAddBtn').disabled=Boolean(blocked||!valid);
        const status=$('todoScopeStatus');if(status){status.replaceChildren();status.hidden=!(blocked||(todoAllCalendars&&!valid));if(!status.hidden){status.append(document.createTextNode(hasTodoDraft()?(validTodoTable(todoDraftTableId)?T('当前表格已切换，请确认这条草稿的目标。'):T('原表格已归档或删除，草稿已保留。')):T('新增位置已不可用。')));
            if(!todoAllCalendars&&valid){const use=document.createElement('button');use.type='button';use.className='ghost-btn';use.textContent=T('使用当前表格');use.onclick=()=>{todoTargetExplicit=false;todoTargetTableId=defaultTodoTarget(currentBookId());todoDraftTableId=todoTargetTableId;renderTodoTableControls();};status.append(use);}
            else status.append(document.createTextNode(T('请重新选择新增位置。')));
        }}
    }

    function parseKey(key) {
        const parts = String(key).split('-').map(Number);
        return new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1).getTime();
    }

    function formatDateBadge(key) {
        const parts = String(key).split('-').map(Number);
        return `${parts[1]}/${parts[2]}`;
    }

    function dateFeatureEnabled(filter) {
        if (filter === 'upcoming') return upcomingFeatureEnabled;
        if (filter === 'overdue') return overdueFeatureEnabled;
        return false;
    }

    function matchesDateFeature(item, filter) {
        if (item.done || !item.date) return false;
        const due = parseKey(item.date);
        if (!Number.isFinite(due)) return false;
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        if (filter === 'overdue') return due < today.getTime();
        const end = new Date(today);
        end.setDate(end.getDate() + 7);
        return filter === 'upcoming' && due >= today.getTime() && due < end.getTime();
    }

    function ensureEnabledTodoFilter() {
        if ((todoFilter === 'upcoming' || todoFilter === 'overdue') && !dateFeatureEnabled(todoFilter)) {
            todoFilter = 'all';
            store.set('todoFilter', todoFilter);
        }
    }

    async function setDateFeature(filter, enabled) {
        const key = filter === 'upcoming' ? 'upcomingFeatureEnabled' : 'overdueFeatureEnabled';
        if (filter === 'upcoming') upcomingFeatureEnabled = enabled;
        else overdueFeatureEnabled = enabled;
        ensureEnabledTodoFilter();
        renderTodoList();
        await store.set(key, String(enabled));
    }

    function renderTodoList() {
        const host = $('todoList');
        host.innerHTML = '';

        const wantDone = todoTab === 'done';
        renderTodoTableControls();
        const scopeIds = todoAllCalendars ? null : bookPageIds(currentBookId());
        const all = collectTodos(scopeIds).filter(item => !todoSearch || (item.text+' '+(item.notes||'')).toLocaleLowerCase().includes(todoSearch));
        ensureEnabledTodoFilter();
        const dateFiltered = dateFeatureEnabled(todoFilter)
            ? all.filter((item) => matchesDateFeature(item, todoFilter)) : all;
        const items = Model.arrangeTodos(dateFiltered, { filter: todoFilter, sort: todoSort, done: wantDone });

        renderTodoToolbar(all);

        if (items.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.textContent = wantDone ? T('还没有已完成的事项')
                : todoFilter === 'urgent' ? T('没有标记为紧急的待办')
                : todoFilter === 'important' ? T('没有标记为重要的待办')
                : todoFilter === 'upcoming' ? T('未来 7 天没有即将到期的待办')
                : todoFilter === 'overdue' ? T('没有逾期待办')
                : T('暂无待办，添加一条吧');
            host.appendChild(empty);
            return;
        }

        // 全部表格时注明“表格 · 页面”；当前表格的待办来自不止一页时注明页面。
        const showPage = !todoAllCalendars && new Set(all.map(item => item.tableId)).size > 1;
        items.forEach((item) => {
            host.appendChild(createTodoRow(item, () => toggleTodo(item), () => deleteTodo(item), {showSource:todoAllCalendars||showPage,pageOnly:showPage}));
        });
    }

    /** 刷新筛选/排序按钮的选中状态，并在筛选上标出条数 */
    function renderTodoToolbar(allTodos) {
        const counts = Model.countTodos(allTodos);
        const labels = { all: T('全部'), urgent: T('紧急'), important: T('重要'), upcoming: T('即将到期'), overdue: T('逾期') };
        const summary=$('todoFilterSummary');if(summary){summary.textContent=todoFilter!=='all'?labels[todoFilter]:(todoSort!=='default'?T('排序已选'):T('筛选'));summary.dataset.active=String(todoFilter!=='all'||todoSort!=='default');}
        for (const key of ['upcoming', 'overdue']) {
            if (dateFeatureEnabled(key)) counts[key] = allTodos.filter((item) => matchesDateFeature(item, key)).length;
        }

        document.querySelectorAll('.chip[data-filter]').forEach((chip) => {
            const key = chip.dataset.filter;
            if (key === 'upcoming' || key === 'overdue') chip.hidden = !dateFeatureEnabled(key);
            const count = counts[key] || 0;
            chip.textContent = count > 0 ? `${labels[key]} ${count}` : labels[key];
            chip.classList.toggle('active', todoFilter === key);
        });

        document.querySelectorAll('.chip[data-sort]').forEach((chip) => {
            chip.classList.toggle('active', todoSort === chip.dataset.sort);
        });
    }

    function createTodoRow(item, onToggle, onDelete, options={}) {
        const row = document.createElement('div');
        row.dataset.todoId=item.id;row.dataset.tableId=item.tableId;
        row.className = 'todo-item' + (item.done ? ' done' : '') +
            (item.urgent ? ' is-urgent' : '') + (item.important ? ' is-important' : '');
        if (window.ChronicleMotion?.marked('todo:' + item.id)) row.classList.add('is-just-toggled');

        const check = document.createElement('div');
        check.className = 'todo-check';
        check.setAttribute('role','checkbox');check.setAttribute('aria-checked',String(!!item.done));check.setAttribute('aria-label',T('完成待办：{text}',{text:item.text}));check.tabIndex=0;check.onkeydown=event=>{if(event.key===' '){event.preventDefault();onToggle();}};
        check.onclick = onToggle;
        row.appendChild(check);

        const main = document.createElement('div');
        main.className = 'todo-main';

        const text = document.createElement('div');
        text.className = 'todo-text';
        if (item.date) {
            const badge = document.createElement('span');
            badge.className = 'todo-date';
            badge.textContent = formatDateBadge(item.date);
            text.appendChild(badge);
        }
        text.appendChild(document.createTextNode(item.text));
        for (const key of ['upcoming', 'overdue']) {
            if (!dateFeatureEnabled(key) || !matchesDateFeature(item, key)) continue;
            const state = document.createElement('span');
            state.className = 'todo-due-state ' + key;
            state.textContent = key === 'upcoming' ? T('即将到期') : T('逾期');
            text.appendChild(state);
        }
        text.classList.add('task-title-button');text.setAttribute('role','button');text.tabIndex=0;
        const edit=()=>getTaskEditor().open({tableId:item.tableId,dateKey:item.date,id:item.id});
        text.onclick=edit;text.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();edit();}};
        main.appendChild(text);window.ChronicleTaskEditor.appendImageBadge?.(text,item);window.ChronicleTaskEditor.appendNotes(main,item);
        if (options.showSource && item.tableId && tables[item.tableId]) {
            const source = document.createElement('small'); source.className = 'todo-source';
            source.textContent = options.pageOnly ? (tables[item.tableId].name || T('未命名页面')) : Books.label(tables, item.tableId); main.appendChild(source);
        }

        // 紧急 / 重要：手机上直接点小标签切换
        const flags = document.createElement('div');
        flags.className = 'todo-flags';
        [['urgent', T('紧急')], ['important', T('重要')]].forEach(([flag, label]) => {
            const button = document.createElement('button');
            button.className = 'flag-btn ' + flag + (item[flag] ? ' on' : '');
            button.textContent = label;
            button.onclick = (event) => {
                event.stopPropagation();
                toggleTodoFlag(item, flag);
            };
            flags.appendChild(button);
        });
        const editButton=document.createElement('button');editButton.type='button';editButton.className='task-edit-button';editButton.textContent=T('编辑');editButton.setAttribute('aria-label',T('编辑待办：{text}',{text:item.text}));editButton.onclick=edit;flags.append(editButton);
        main.appendChild(flags);
        // 标题现在只有文字那么宽（“紧急 / 重要”跟在它后面）：点这一条里的空白处同样打开编辑，和原来点整行标题一样。
        main.onclick = event => { if (event.target === main) edit(); };
        row.appendChild(main);

        const del = document.createElement('button');
        del.className = 'todo-del';
        del.textContent = '×';del.setAttribute('aria-label',T('删除待办：{text}',{text:item.text}));
        del.onclick = onDelete;
        row.appendChild(del);
        // 长按（电脑上右键）：与电脑端待办的右键菜单相同。
        window.ChronicleContextMenu?.bind(row, () => journalLocked() ? null : [
            { label: T('编辑'), action: edit },
            { label: item.done ? T('标记为未完成') : T('标记为已完成'), action: onToggle },
            { label: item.urgent ? T('取消紧急') : T('标记为紧急'), action: () => toggleTodoFlag(item, 'urgent') },
            { label: item.important ? T('取消重要') : T('标记为重要'), action: () => toggleTodoFlag(item, 'important') },
            { label: T('复制文字'), disabled: !String(item.text || '').trim(), action: () => copyText(String(item.text || '')) },
            '-',
            { label: T('删除'), danger: true, action: onDelete }
        ], { label: T('待办操作'), title: () => item.text || T('待办', null, 'item') });

        return row;
    }

    /** 切换某条待办的紧急 / 重要标记 */
    function toggleTodoFlag(item, flag) {
        const { list, index } = findTodo(item);
        if (index < 0) return;
        list[index][flag] = !Boolean(item[flag]);
        commit();
        if ($('dayTodoMask').classList.contains('show')) renderDayTodoList();
    }

    /** 新建一条待办 */
    function newTodo(text) {
        return {
            id: Model.createTodoId(),
            text: text,
            done: false,
            urgent: false,
            important: false,
            createdAt: Date.now()
        };
    }

    function findTodo(item) {
        const table = tables[item.tableId || currentTableId];
        if (!table || table.archived) return { list: [], index: -1 };
        const list = item.date ? ((table.todoData || {})[item.date] || []) : (table.todos || []);
        return { list: list, index: list.findIndex((t) => t.id === item.id) };
    }

    function toggleTodo(item) {
        const { list, index } = findTodo(item);
        if (index < 0) return;
        list[index].done = !Boolean(item.done);
        // 记下刚勾选的这一条：紧接着的重画里它那一行播一次打勾动画（shared/motion.js 的 mark / marked），之后的重画不再播。
        window.ChronicleMotion?.mark('todo:' + item.id);
        commit();
    }

    function deleteTodo(item) {
        const { list, index } = findTodo(item);
        if (index < 0) return;
        list.splice(index, 1);
        if (item.date && list.length === 0) delete tables[item.tableId || currentTableId].todoData[item.date];
        commit();
    }

    function addPlainTodo() {
        const input = $('todoInput');
        const text = input.value.trim();
        const targetId=selectedTodoTarget(),table=tables[targetId];
        if(!validTodoTable(targetId)||todoDraftBlocked()){renderTodoTableControls();toast(T('请先确认待办放在哪个表格，输入已保留'));return;}
        if (!text || !table) return;
        const due = $('todoDueDate')?.value || '';
        if (due) {
            const key = due.split('-').map(Number).join('-');
            if (!table.todoData) table.todoData = {};
            if (!Array.isArray(table.todoData[key])) table.todoData[key] = [];
            table.todoData[key].push(newTodo(text));
        } else { if (!Array.isArray(table.todos)) table.todos = []; table.todos.push(newTodo(text)); }
        input.value = '';todoDraftTableId='';
        todoTab = 'active';
        syncTodoTabs();
        commit();
    }

    function syncTodoTabs() {
        document.querySelectorAll('.todo-tab').forEach((tab) => {
            tab.classList.toggle('active', tab.dataset.tab === todoTab);
        });
    }

    // ---------------------------------------------------------------
    // 长按菜单（电脑上是右键菜单）：日期格
    // ---------------------------------------------------------------
    async function copyText(text) {
        try { await navigator.clipboard.writeText(String(text || '')); toast(T('已复制')); }
        catch (_) { toast(T('没能复制，请在编辑框里长按选择文字复制')); }
    }
    function dayMenuTitle(key, year, month, day) {
        const params = { y: year, m: month + 1, d: day, w: new Date(year, month, day).getDay() };
        return year === new Date().getFullYear() ? T('{m|month}月{d}日 周{w|weekday}', params) : T('{y}年{m|month}月{d}日 周{w|weekday}', params);
    }
    function dayMenu(key, year, month, day) {
        if (journalLocked() || !hasTable()) return null;
        const table = currentTable(), info = table.data[key] || {}, text = String(info.text || '');
        const hasContent = Boolean(text.trim() || info.color || (Array.isArray(info.tags) && info.tags.length));
        const todoCount = ((table.todoData || {})[key] || []).length, diaryCount = (diaryReady && window.MobileDiary ? window.MobileDiary.dateCounts() : {})[key] || 0;
        return [
            { label: T('编辑这一天'), action: () => openEditor(key, year, month, day) },
            { label: todoCount ? T('当天待办') : T('添加当天待办'), hint: todoCount ? T('{n} 项', { n: todoCount }) : '', action: () => openDayTodo(key, year, month, day) },
            { label: T('写当天日记'), action: () => { switchPane('diary'); window.MobileDiary?.openEditor(null, key); } },
            diaryCount ? { label: T('查看当天日记'), hint: T('{n} 篇', { n: diaryCount }), action: () => { switchPane('diary'); window.MobileDiary?.openForDate(key); } } : null,
            { label: T('复制文字'), disabled: !text.trim(), action: () => copyText(text) },
            '-',
            { label: T('清空这一天…'), danger: true, disabled: !hasContent, action: () => clearDay(key, year, month, day) }
        ];
    }
    /** 清空走与编辑面板“清空”相同的保存路径（含关联日记与同步），先确认。 */
    function clearDay(key, year, month, day) {
        const label = year === new Date().getFullYear() ? T('{m|month}月{d}日', { m: month + 1, d: day }) : T('{y}年{m|month}月{d}日', { y: year, m: month + 1, d: day });
        const linked = Boolean(window.ChronicleCalendarJournal?.getLink?.(currentDoc(), currentTableId, key));
        if (!confirm(linked ? T('清空 {date} 的文字、颜色和标签？与它关联的日记会移入回收站，可在那里恢复。', { date: label }) : T('清空 {date} 的文字、颜色和标签？日历格没有回收站，清空后无法撤销。', { date: label }))) return;
        openEditor(key, year, month, day);
        if (editingKey !== key) return;
        return clearEditor();
    }

    // ---------------------------------------------------------------
    // 日期编辑
    // ---------------------------------------------------------------
    function openEditor(key, year, month, day) {
        if(document.documentElement.classList.contains('journal-locked')||!hasTable())return;
        const info = currentTable().data[key] || {};
        editingKey = key;editingTableId=currentTableId;editingTextBase=info.text||'';editorSession++;editingSaving=false;
        editingInitialCell=JSON.parse(JSON.stringify(info));
        $('editorSaveBtn').disabled=false;$('editorClearBtn').disabled=false;$('editorJournalStatus').textContent='';
        editingColor = info.color || '';
        editingTags = Array.isArray(info.tags) ? info.tags.slice() : [];

        $('editorTitle').textContent = T('{y}年{m|month}月{d}日', { y: year, m: month + 1, d: day });
        $('editorText').value = info.text || '';
        $('editorTodoInput').value = '';
        renderColorRow();
        renderTagRow();
        renderEditorTodos();
        // 只记待办的页面（例如“待办”页）把“当天待办”放到最上面，其余页面放在“内容”下方。
        const page = currentTable(), todoOnly = !info.text && Object.keys(page.data || {}).length === 0 && Object.keys(page.todoData || {}).length > 0;
        const todoSection = $('editorTodoSection'), anchor = todoOnly ? $('editorTitle') : $('editorTextField');
        if (todoSection && anchor && typeof anchor.after === 'function' && anchor.nextElementSibling !== todoSection) anchor.after(todoSection);
        $('editorMask').classList.add('show');bindEditorBack(true);calendarMetadata.begin({date:key,target:{tableId:currentTableId,date:key},metadata:Model.readCellMetadata(currentDoc(),currentTableId,key),isNew:!currentTable().data[key]&&!calendarRecordExists(currentDoc(),currentTableId,key)});renderEditorJournal(true);
    }

    /** 编辑面板里的“当天待办”：勾选、添加、删除立即保存，与面板的“保存/取消”无关。 */
    function renderEditorTodos() {
        const host = $('editorTodoList');
        if (!host) return;
        host.replaceChildren();
        const table = tables[editingTableId], key = editingKey;
        const list = table && !table.archived && key ? ((table.todoData || {})[key] || []) : [];
        if (!list.length) {
            const empty = document.createElement('div');
            empty.className = 'empty-state editor-todo-empty';
            empty.textContent = T('这一天还没有待办');
            host.appendChild(empty);
            return;
        }
        list.forEach((todo, index) => {
            const item = toView(todo, key, index, editingTableId);
            host.appendChild(createTodoRow(item, () => toggleTodo(item), () => deleteTodo(item)));
        });
    }

    function addEditorTodo() {
        const input = $('editorTodoInput'), text = input.value.trim(), table = tables[editingTableId];
        if (!text || !editingKey || !table || table.archived) return;
        if (!table.todoData) table.todoData = {};
        if (!Array.isArray(table.todoData[editingKey])) table.todoData[editingKey] = [];
        table.todoData[editingKey].push(newTodo(text));
        input.value = '';
        commit();
    }

    function renderColorRow() {
        document.querySelectorAll('#colorRow .color-dot').forEach((dot) => {
            dot.classList.toggle('selected', (dot.dataset.color || '') === editingColor);
        });
    }

    function renderTagRow() {
        const host = $('tagRow');
        host.innerHTML = '';
        if (customTags.length === 0) {
            const hint = document.createElement('span');
            hint.className = 'empty-state';
            hint.style.padding = '0';
            hint.textContent = T('还没有标签，可在下方新建');
            host.appendChild(hint);
            return;
        }
        customTags.forEach((tag) => {
            const chip = document.createElement('button');
            chip.className = 'tag-chip' + (editingTags.indexOf(tag) >= 0 ? ' selected' : '');
            chip.textContent = tag;
            chip.onclick = () => {
                const at = editingTags.indexOf(tag);
                if (at >= 0) editingTags.splice(at, 1);
                else editingTags.push(tag);
                renderTagRow();
            };
            // 长按删除标签
            let timer = null;
            chip.onpointerdown = () => {
                timer = setTimeout(() => {
                    if (confirm(T('删除标签「{tag}」？所有日期上的这个标签都会被移除。', { tag }))) {
                        customTags = customTags.filter((t) => t !== tag);
                        editingTags = editingTags.filter((t) => t !== tag);
                        Object.values(tables).forEach((table) => {
                            Object.values(table.data || {}).forEach((cell) => {
                                if (Array.isArray(cell.tags)) cell.tags = cell.tags.filter((t) => t !== tag);
                            });
                        });
                        renderTagRow();
                        commit();
                    }
                }, 600);
            };
            const cancel = () => clearTimeout(timer);
            chip.onpointerup = cancel;
            chip.onpointerleave = cancel;
            chip.onpointercancel = cancel;
            host.appendChild(chip);
        });
    }

    function journalLocked(){return document.documentElement.classList.contains('journal-locked');}
    // 当天创建的备忘录：只读列出，点一下先保存（未改动时只关闭）再跳到备忘录。
    let memoTicket=0;
    async function renderEditorMemos(){
        const host=$('editorMemoEntries');if(!host)return;const ticket=++memoTicket,key=editingKey,session=editorSession;
        const memos=key?await window.ChronicleCalendarMemos?.load(window.ChronicleMemoAdapter,key)||[]:[];
        if(ticket!==memoTicket||session!==editorSession||key!==editingKey)return;host.replaceChildren();host.hidden=!memos.length;if(!memos.length)return;
        const heading=document.createElement('h3');heading.textContent=T('当天备忘录 · {n}',{n:memos.length});host.append(heading);
        for(const memo of memos){const button=document.createElement('button');button.type='button';button.className='calendar-journal-entry calendar-memo-entry';button.dataset.memoId=memo.id;
            const title=document.createElement('span');title.textContent=window.ChronicleCalendarMemos.titleOf(memo);button.append(title);
            const text=window.ChronicleCalendarMemos.preview(memo,60);if(text){const preview=document.createElement('small');preview.className='calendar-memo-preview';preview.textContent=text;button.append(preview);}
            const hint=document.createElement('small');hint.textContent=T('打开');button.append(hint);button.onclick=()=>openMemoFromEditor(memo.id);host.append(button);}
    }
    async function openMemoFromEditor(id){
        if(editingSaving)return;await saveEditor();if($('editorMask').classList.contains('show'))return;
        await Promise.resolve(window.MobileChronicle?.switchPane?.('memos'));await window.MobileMemoWorkspace?.open?.(id);
    }
    function renderEditorJournal(reset=false){
        const host=$('editorJournalEntries'),toggle=$('editorLinkJournal');if(!host||!toggle)return;host.replaceChildren();
        if(!editingKey)return;
        renderEditorMemos();
        const locked=journalLocked(),api=window.ChronicleCalendarJournal,unavailable=!tables[editingTableId]||tables[editingTableId].archived;toggle.disabled=locked||!api||editingSaving||unavailable;
        $('editorSaveBtn').disabled=locked||editingSaving||unavailable;$('editorClearBtn').disabled=locked||editingSaving||unavailable;
        const status=$('editorJournalStatus');if(unavailable){status.textContent=T('原日历已归档或删除，文字草稿仍在此处，可复制或取消。');status.dataset.reason='targetUnavailable';}else if(status.dataset.reason==='targetUnavailable'){status.textContent='';delete status.dataset.reason;}
        if(locked){const message=document.createElement('p');message.textContent=T('日记已锁定，解锁后查看。');host.append(message);return;}
        const linked=api?.getLink(currentDoc(),editingTableId,editingKey);if(reset===true||toggle.checked===editingLinkBase){toggle.checked=Boolean(linked);editingLinkBase=Boolean(linked);}
        const entries=api?.listForDate(currentDoc(),editingKey)||[];
        const heading=document.createElement('h3');heading.textContent=entries.length?T('当天日记 · {n}',{n:entries.length}):T('当天日记');host.append(heading);
        if(!entries.length){const empty=document.createElement('p');empty.textContent=T('这一天还没有日记。');host.append(empty);return;}
        for(const entry of entries){const button=document.createElement('button');button.type='button';button.className='calendar-journal-entry';button.dataset.entryId=entry.id;
            const title=document.createElement('span');title.textContent=entry.title||window.ChronicleDiaryMarkdown?.summary(window.ChronicleDiaryNative?.visibleBody(entry.content)||entry.content,entry.details?.format,70)||T('无标题日记');button.append(title);
            const hint=document.createElement('small');hint.textContent=linked?.id===entry.id?T('已关联 · 打开'):T('打开');button.append(hint);
            button.onclick=()=>{if(journalLocked()||!window.ChronicleCalendarJournal.listForDate(currentDoc(),editingKey).some(item=>item.id===entry.id))return;window.MobileDiary.openEntry(entry.id);};host.append(button);
        }
    }
    function refreshOpenCalendarText(){
        if(!editingKey||!editingTableId)return;const input=$('editorText'),text=tables[editingTableId]?.data?.[editingKey]?.text||'';
        if(!editingSaving&&tables[editingTableId]&&!tables[editingTableId].archived&&input.value===editingTextBase){input.value=text;editingTextBase=text;}
        renderEditorJournal();
    }
    function editorContext(clear=false){return{key:editingKey,tableId:editingTableId,session:editorSession,text:$('editorText').value,color:editingColor,tags:editingTags.slice(),metadata:clear?{}:calendarMetadata.readPatch(),manualMetadata:clear?{}:calendarMetadata.readPatch({userOnly:true}),linked:!clear&&Boolean($('editorLinkJournal')?.checked),checkbox:Boolean($('editorLinkJournal')?.checked),clear};}
    function editorContextUnchanged(context){const{metadata:beforeMetadata,...before}=context,{metadata:afterMetadata,...after}=editorContext(context.clear);return JSON.stringify(after)===JSON.stringify(before);}
    function usableEditorTarget(context){return Boolean(context.key&&tables[context.tableId]&&!tables[context.tableId].archived);}
    async function waitForLocalPersistence(){
        // Failed native writes remain retryable without losing the editor draft.
        await legacyWrite.catch(()=>{persistLocal();return legacyWrite;});
        await canonicalWrite.catch(()=>{canonicalWrite=persistCanonical(docCanonical,true);return canonicalWrite;});
    }
    async function commitCalendarDate(transaction,context,cell){
        const table=tables[context.tableId],data={...table.data};if(cell===null)delete data[context.key];else data[context.key]=cell;
        const nextTable={...table,data};if(transaction.metadataChanged)nextTable.calendarMetadata=transaction.doc.calendarMetadata[context.tableId];
        const nextTables={...tables,[context.tableId]:nextTable},legacyRaw=JSON.stringify({tables:nextTables,customTags}),raw=transaction.changed?Model.stableStringify(transaction.doc):docCanonical;
        const legacyChanged=store.get('legacyData')!==legacyRaw,docChanged=docCanonical!==raw;
        if(!legacyChanged&&!docChanged){await waitForLocalPersistence();return false;}
        tables=nextTables;syncDocCache=transaction.doc;docCanonical=raw;
        const address=JSON.stringify([context.tableId,transaction.dateKey]),entry=transaction.doc.tables[context.tableId].days[transaction.dateKey];
        if(entry&&!entry.deleted)canonicalCalendarTexts?.set(address,String(entry.text||''));else canonicalCalendarTexts?.delete(address);
        if(legacyChanged)legacyRevision++;if(docChanged)docRevision++;
        window.MobileDiary?.setDoc(transaction.doc,{render:false});if(!context.lateContext)engine?.notifyLocalChange();
        legacyWrite=store.set('legacyData',legacyRaw,pendingClockWrite).then(()=>{if(!store.isPersisted('legacyData',legacyRaw))throw new Error(T('本机日历尚未保存，请重试'));});
        canonicalWrite=legacyWrite.then(()=>persistCanonical(raw,docChanged));
        // Both promises are observed immediately, including native failures.
        legacyWrite.catch(()=>{});canonicalWrite.catch(()=>{});
        try{await canonicalWrite;}catch(error){
            // The pending in-memory operation is now the comparison baseline.
            // A user who undoes a failed attempt must save that undo, rather
            // than accidentally retrying the older candidate as a no-op close.
            if(context.session===editorSession){editingTextBase=context.text;editingInitialCell={...editingInitialCell,color:context.color,tags:context.tags.slice()};editingLinkBase=context.linked;}
            throw error;
        }
        if(context.lateContext)engine?.notifyLocalChange();renderCalendar();exportWidgetData();return true;
    }
    async function saveLinkedCalendarDate(context){
        if(editingSaving||journalLocked()||!usableEditorTarget(context))return;
        editingSaving=true;$('editorSaveBtn').disabled=true;$('editorClearBtn').disabled=true;$('editorJournalStatus').textContent=T('正在保存…');
        try{
            if(!context.clear&&context.text===editingTextBase&&context.color===(editingInitialCell.color||'')&&JSON.stringify(context.tags)===JSON.stringify(editingInitialCell.tags||[])&&context.linked===Boolean(window.ChronicleCalendarJournal.getLink(currentDoc(),context.tableId,context.key))&&!Object.keys(context.metadata).length){await waitForLocalPersistence();if(context.session===editorSession&&editorContextUnchanged(context)){calendarMetadata.markSaved(calendarContextTarget(context.tableId,context.key));closeEditor({contextSaved:true});}return;}
            let device=null;if(context.linked&&!window.ChronicleCalendarJournal.getLink(currentDoc(),context.tableId,context.key)){try{device=await plugin('JournalContext')?.getDevice?.();}catch(_){} }
            if(context.session!==editorSession)return;
            await window.MobileChronicle.flushLocal({forSave:true});
            if(context.session!==editorSession)return;
            const metadataPatch=context.clear?{}:await calendarMetadata.prepareSave({meaningful:Boolean(context.text.trim()||context.color||context.tags.length),allowCreate:!calendarRecordExists(currentDoc(),context.tableId,context.key)});
            if(journalLocked())throw new Error(T('日记已锁定，解锁后再保存。'));
            if(!editorContextUnchanged(context))throw new Error(T('内容在保存期间有变化，草稿已保留，请再次保存。'));
            if(!usableEditorTarget(context))throw new Error(T('原日历已归档或删除，文字草稿已保留。'));
            const api=window.ChronicleCalendarJournal,table=tables[context.tableId];
            const latest=table.data[context.key]||{},cell={...latest};
            cell.text=context.text===editingTextBase?String(latest.text||''):context.text;
            if(context.color!==(editingInitialCell.color||'')||!('color'in cell))cell.color=context.color;
            if(JSON.stringify(context.tags)!==JSON.stringify(editingInitialCell.tags||[])){if(context.tags.length)cell.tags=context.tags.slice();else delete cell.tags;}
            const nextCell=context.clear||(!context.linked&&!cell.text.trim()&&!cell.color&&!cell.tags?.length)?null:cell;
            const finalMetadataPatch=Object.hasOwn(metadataPatch,'createdAt')&&calendarRecordExists(currentDoc(),context.tableId,context.key)?calendarMetadata.readPatch({userOnly:true}):metadataPatch;
            const transaction=api.prepareCellEdit(currentDoc(),{tableId:context.tableId,dateKey:context.key,cell:nextCell,enabled:context.linked,metadata:finalMetadataPatch,details:{format:'markdown',...(device?{device:{name:device.name||'',platform:device.platform||'Android',osVersion:device.osVersion||'',appVersion:device.appVersion||''},...(device.timeZone?{timeZone:device.timeZone}:{})}:{})}});
            await commitCalendarDate(transaction,context,nextCell);
            if(context.session===editorSession){if(!context.clear)calendarMetadata.markSaved(calendarContextTarget(context.tableId,context.key));if(editorContextUnchanged(context))closeEditor({contextSaved:!context.clear});else $('editorJournalStatus').textContent=T('此前内容已保存，新修改仍保留，请再次保存。');}
        }catch(error){if(context.session===editorSession)$('editorJournalStatus').textContent=error.message||T('保存失败，请重试。');}
        finally{if(context.session===editorSession){editingSaving=false;$('editorSaveBtn').disabled=false;$('editorClearBtn').disabled=false;renderEditorJournal();}}
    }
    function saveEditor() {
        if(!editingKey||editingSaving||journalLocked())return;let context;try{context=editorContext();}catch(error){$('editorJournalStatus').textContent=error.message;return;}
        if(!usableEditorTarget(context)){toast(T('原日历已不可用，草稿已保留'));return;}
        return saveLinkedCalendarDate(context);
    }
    function clearEditor() {
        if(!editingKey||editingSaving||journalLocked())return;const context=editorContext(true);if(!usableEditorTarget(context))return;
        return saveLinkedCalendarDate(context);
    }
    // ---- 编辑面板的关闭手势：向下划、系统返回手势或返回键。有未保存的修改时先确认，避免误触丢字。 ----
    function editorDirty(){
        if(!editingKey)return false;
        return $('editorText').value!==editingTextBase||editingColor!==(editingInitialCell.color||'')||JSON.stringify(editingTags)!==JSON.stringify(Array.isArray(editingInitialCell.tags)?editingInitialCell.tags:[])||
            Boolean($('editorLinkJournal')&&$('editorLinkJournal').checked!==editingLinkBase)||Boolean(calendarMetadata.hasUserChanges?.());
    }
    function dismissEditor(){
        if(!editingKey||editingSaving)return false;
        if(editorDirty()&&!confirm(T('这一天有未保存的修改，要放弃吗？')))return false;
        closeEditor();return true;
    }
    let editorBackBinding=null,editorBackTicket=0;
    async function bindEditorBack(open){
        const ticket=++editorBackTicket;
        if(editorBackBinding){const binding=editorBackBinding;editorBackBinding=null;try{await binding.remove();}catch(_){}}
        const app=plugin('App');if(!open||!app?.addListener)return;
        try{
            // 待办详情等对话框开着时由它们自己处理返回；这里只关日期编辑面板。
            const binding=await app.addListener('backButton',()=>{if(window.ChronicleContextMenu?.consumeBack?.())return;if(document.querySelector('dialog[open]'))return;if($('editorMask').classList.contains('show'))dismissEditor();});
            if(ticket!==editorBackTicket||!$('editorMask').classList.contains('show'))await binding.remove();else editorBackBinding=binding;
        }catch(_){/* 没有 App 插件（浏览器预览）时只是少了返回键支持 */}
    }
    /** 底部面板向下划关闭：从顶部把手/标题处开始，或内容已滚到顶、且不是在输入框和列表上滑动。展开屏的居中对话框不启用。 */
    function bindSheetSwipe(sheet,onDismiss){
        let startX=0,startY=0,offset=0,tracking=false,dragging=false;
        sheet.addEventListener('touchstart',event=>{
            tracking=false;dragging=false;offset=0;
            if(event.touches.length!==1||document.body.classList.contains('expanded'))return;
            const target=event.target,grip=target.closest?.('.sheet-handle,.sheet-title');
            const busy=target.closest?.('textarea,input,select,button,[contenteditable="true"],.todo-item,.tag-chip,.color-dot,details');
            if(!grip&&(busy||sheet.scrollTop>0))return;
            tracking=true;startX=event.touches[0].clientX;startY=event.touches[0].clientY;
        },{passive:true});
        sheet.addEventListener('touchmove',event=>{
            if(!tracking)return;
            const dx=event.touches[0].clientX-startX,dy=event.touches[0].clientY-startY;
            if(!dragging){
                if(dy>12&&dy>Math.abs(dx)*1.5&&sheet.scrollTop<=0){dragging=true;sheet.style.transition='none';}
                else if(dy<-8||Math.abs(dx)>16){tracking=false;return;}
                else return;
            }
            offset=Math.max(0,dy);sheet.style.transform='translateY('+offset+'px)';
            if(event.cancelable)event.preventDefault();
        },{passive:false});
        const finish=()=>{
            if(!dragging){tracking=false;return;}
            const far=offset>110,from=offset;tracking=false;dragging=false;offset=0;
            const settle=()=>{sheet.style.transition='transform .18s ease';sheet.style.transform='';setTimeout(()=>{sheet.style.transition='';},220);};
            if(!far){settle();return;}
            // 可能先问“要放弃修改吗”；这期间面板停在松手的位置。
            onDismiss();
            const mask=sheet.parentElement,motion=window.ChronicleMotion;
            if(!mask||mask.classList.contains('show')||!motion){settle();return;}
            // 确实关掉了：退场动画从松手的位置接着往下落（shared/motion.css 的 --chronicle-sheet-from），不先弹回顶上。
            sheet.style.setProperty('--chronicle-sheet-from',from+'px');sheet.style.transition='';sheet.style.transform='';
            motion.leave(mask,{done:()=>sheet.style.removeProperty('--chronicle-sheet-from')});
        };
        sheet.addEventListener('touchend',finish);
        // 手势被系统打断（来电、切到别的应用）只弹回原位，不当成关闭。
        sheet.addEventListener('touchcancel',()=>{offset=0;finish();});
    }

    function closeEditor(options={}) {
        bindEditorBack(false);
        $('editorMask').classList.remove('show');calendarMetadata.end({saved:options.contextSaved===true});editingKey=null;editingTableId=null;editingTextBase='';editingInitialCell={};editingLinkBase=false;editorSession++;editingSaving=false;$('editorJournalEntries')?.replaceChildren();
        // 从展示页进的编辑面板：关掉后回到展示页，显示最新内容（这一格清空了就关掉展示页）。
        refreshCalendarLayers();
    }

    // ---------------------------------------------------------------
    // “这一天”的展示页与日历页的搜索
    // 内容和排版在 shared/calendar-reader.js、shared/calendar-search.js（与电脑共用）；这里只说明手机上的数据在哪、编辑和跳转怎么做。
    // · 点写了内容的格子先看展示页，点“编辑”才升起原来的编辑面板；空格子照旧直接编辑。
    // · 页签行最前面的放大镜打开搜索页；点一条结果先看展示页，要去那一天再点“跳到这一天”。
    // · 回顾里的日历记录也先看展示页。
    // ---------------------------------------------------------------
    let calendarReader = null, calendarSearch = null;
    const keyParts = key => String(key).split('-').map(Number);
    // 放大镜用线条画（不用“🔍”这类字符，安卓会画成彩色表情）。
    const SEARCH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.6 15.6L20 20"/></svg>';
    /** 这一天是不是就在眼前的月历里（同一页、同一个月，而且月历正显示着）。 */
    function calendarDayShown(target) {
        const [y, m] = keyParts(target.dateKey);
        return activePane === 'calendar' && !calendarSearch?.isOpen() && target.tableId === currentTableId && currentDate.getFullYear() === y && currentDate.getMonth() === m - 1;
    }
    /** 把月历翻到那一页、那个月：编辑面板、当天待办、清空只认眼前这一页。页面已归档或不存在时返回 false。 */
    function showCalendarMonth(target) {
        if (!tables[target.tableId] || tables[target.tableId].archived) return false;
        const [y, m] = keyParts(target.dateKey);
        if (target.tableId !== currentTableId && !switchTable(target.tableId)) return false;
        if (currentDate.getFullYear() !== y || currentDate.getMonth() !== m - 1) { currentDate = new Date(y, m - 1, 1); renderCalendar(); }
        return true;
    }
    /** 展示页的“更多”：和格子长按菜单同一组操作（“编辑”已经在展示页上）。 */
    function calendarReaderMenu(target) {
        const [y, m, d] = keyParts(target.dateKey), table = tables[target.tableId] || {}, text = String(table.data?.[target.dateKey]?.text || '');
        const todoCount = ((table.todoData || {})[target.dateKey] || []).length, diaryCount = (diaryReady && window.MobileDiary ? window.MobileDiary.dateCounts() : {})[target.dateKey] || 0;
        return [
            { label: todoCount ? T('当天待办') : T('添加当天待办'), hint: todoCount ? T('{n} 项', { n: todoCount }) : '', action: () => { if (showCalendarMonth(target)) openDayTodo(target.dateKey, y, m - 1, d); } },
            { label: T('写当天日记'), action: () => { switchPane('diary'); window.MobileDiary?.openEditor(null, target.dateKey); } },
            diaryCount ? { label: T('查看当天日记'), hint: T('{n} 篇', { n: diaryCount }), action: () => { switchPane('diary'); window.MobileDiary?.openForDate(target.dateKey); } } : null,
            { label: T('复制文字'), disabled: !text.trim(), action: () => copyText(text) },
            '-',
            { label: T('清空这一天…'), danger: true, action: () => { if (showCalendarMonth(target)) clearDay(target.dateKey, y, m - 1, d); } }
        ];
    }
    function ensureCalendarReader() {
        const Reader = window.ChronicleCalendarReader;
        if (!calendarReader && Reader) calendarReader = Reader.create({
            mobile: true,
            getTables: () => tables,
            getDoc: () => currentDoc(),
            journals: key => {
                if (journalLocked()) return { locked: true, entries: [] };
                const Markdown = window.ChronicleDiaryMarkdown, Native = window.ChronicleDiaryNative;
                return { locked: false, entries: (window.ChronicleCalendarJournal?.listForDate(currentDoc(), key) || []).map(entry => ({ id: entry.id, title: entry.title || Markdown?.summary(Native?.visibleBody(entry.content) || entry.content, entry.details?.format, 60) || '' })) };
            },
            loadMemos: async key => { const Memos = window.ChronicleCalendarMemos; return ((Memos ? await Memos.load(window.ChronicleMemoAdapter, key) : []) || []).map(memo => ({ id: memo.id, title: Memos.titleOf(memo), preview: Memos.preview(memo, 60) })); },
            isShown: calendarDayShown,
            onEdit: target => { if (!showCalendarMonth(target)) return; const [y, m, d] = keyParts(target.dateKey); openEditor(target.dateKey, y, m - 1, d); },
            onJump: target => { calendarSearch?.close(); window.MobileChronicle.openDate(target.tableId, target.dateKey); },
            menu: calendarReaderMenu,
            onToggleTodo: (target, id) => {
                const table = tables[target.tableId], list = table && !table.archived ? ((table.todoData || {})[target.dateKey] || []) : [], index = list.findIndex(todo => todo.id === id);
                if (index >= 0) toggleTodo(toView(list[index], target.dateKey, index, target.tableId));
            },
            onOpenJournal: id => window.MobileDiary?.openEntry(id),
            // 去备忘录：切换页面时这一页和搜索页会自己关掉（见 switchPane）。
            onOpenMemo: async id => { await Promise.resolve(switchPane('memos')); await window.MobileMemoWorkspace?.open?.(id); },
            onVisibility: () => { bindCalendarBack(); }
        });
        return calendarReader;
    }
    /** 打开某一页某一天的展示页；这一格没有可看的内容（或日记锁着）时返回 false。 */
    function openCalendarReader(tableId, key) {
        if (journalLocked() || !ensureCalendarReader()) return false;
        return calendarReader.open({ tableId, dateKey: key });
    }
    /** 点月历里的一格：写了内容的先看，空的直接编辑。 */
    function openCalendarDay(key, year, month, day) {
        if (journalLocked() || !hasTable()) return;
        if (window.ChronicleCalendarReader?.hasContent(currentTable().data[key]) && openCalendarReader(currentTableId, key)) return;
        openEditor(key, year, month, day);
    }
    /** 回顾里的日历记录：先看展示页；那一格已经没有内容了就直接跳过去。 */
    function showCalendarDate(tableId, key) {
        if (!tables[tableId] || tables[tableId].archived) return false;
        if (!openCalendarReader(tableId, key)) window.MobileChronicle.openDate(tableId, key);
        return true;
    }
    // 搜索页：整屏，上面一个输入框，下面是结果。关掉后关键词留着，再打开时全选，直接打字就换一个词。
    function ensureCalendarSearch() {
        const Search = window.ChronicleCalendarSearch;
        if (calendarSearch || !Search?.panel) return calendarSearch;
        const page = document.createElement('div'), header = document.createElement('div'), close = document.createElement('button'), input = document.createElement('input'), body = document.createElement('div');
        page.className = 'full-sheet calendar-search-sheet'; page.setAttribute('role', 'dialog'); page.setAttribute('aria-modal', 'true'); page.setAttribute('aria-label', T('搜索日历'));
        header.className = 'full-sheet-header';
        close.type = 'button'; close.className = 'icon-btn'; close.textContent = '✕'; close.setAttribute('aria-label', T('关闭'));
        input.type = 'text'; input.id = 'calendarSearchInput'; input.className = 'calendar-search-field'; input.placeholder = T('搜索日历…'); input.setAttribute('aria-label', T('搜索日历'));
        input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('enterkeyhint', 'search');
        body.className = 'full-sheet-body'; body.id = 'calendarSearchResults';
        header.append(close, input); page.append(header, body); document.body.append(page);
        window.ChronicleMotion?.watch(page);
        const panel = Search.panel({ input, host: body, getTables: () => tables, idleText: T('在所有页面的日期格子里找：文字和标签都算。'),
            onOpen: hit => { input.blur(); if (!openCalendarReader(hit.tableId, hit.dateKey)) { closeSearch(); window.MobileChronicle.openDate(hit.tableId, hit.dateKey); } } });
        const isOpen = () => page.classList.contains('show');
        function closeSearch() { if (!isOpen()) return; input.blur(); page.classList.remove('show'); bindCalendarBack(); }
        close.onclick = closeSearch;
        // 键盘上的“搜索”：收起键盘看结果。
        input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) input.blur(); });
        calendarSearch = { isOpen, close: closeSearch, refresh: () => { if (isOpen()) panel.refresh(); },
            open() { if (isOpen()) return; panel.refresh(); page.classList.add('show'); bindCalendarBack(); input.focus({ preventScroll: true }); input.select(); } };
        return calendarSearch;
    }
    function openCalendarSearch() {
        if (journalLocked() || !hasTable()) return;
        ensureCalendarSearch()?.open();
    }
    function refreshCalendarLayers() { calendarReader?.refresh(); calendarSearch?.refresh(); }
    /** 去别的页面时，“这一天”的展示页和搜索页一起关掉，不盖在别的页面上。 */
    function closeCalendarLayers() { calendarReader?.close(); calendarSearch?.close(); }
    // 展示页或搜索页开着时接管返回键：上面还盖着别的（菜单、看图、编辑面板、日记页）就由它们处理；否则先关展示页，再关搜索页。
    let calendarBack = null, calendarBackTicket = 0;
    const calendarLayerOpen = () => Boolean(calendarReader?.isOpen() || calendarSearch?.isOpen());
    async function bindCalendarBack() {
        const ticket = ++calendarBackTicket, open = calendarLayerOpen();
        if (calendarBack) { const binding = calendarBack; calendarBack = null; try { await binding.remove(); } catch (_) { /* 监听已失效 */ } }
        const app = plugin('App'); if (!open || !app?.addListener) return;
        try {
            const binding = await app.addListener('backButton', () => {
                if (window.ChronicleContextMenu?.consumeBack?.()) return;
                if (document.querySelector('dialog[open], .journal-attachment-viewer')) return;
                if ($('imageViewer').classList.contains('show')) { $('imageViewer').classList.remove('show'); return; }
                if ($('dayTodoMask').classList.contains('show')) { $('dayTodoMask').classList.remove('show'); return; }
                // 编辑面板、设置，日记的阅读页和编辑页盖在上面时不处理。
                if (document.querySelector('.sheet-mask.show, .full-sheet.show:not(.calendar-reader):not(.calendar-search-sheet)')) return;
                if (calendarReader?.isOpen()) { calendarReader.close(); return; }
                calendarSearch?.close();
            });
            if (ticket !== calendarBackTicket || !calendarLayerOpen()) await binding.remove(); else calendarBack = binding;
        } catch (_) { /* 没有 App 插件（浏览器预览）时只是少了返回键支持 */ }
    }

    // ---------------------------------------------------------------
    // 某天的待办
    // ---------------------------------------------------------------
    let taskEditorInstance;
    function getTaskEditor(){return taskEditorInstance ||= window.ChronicleTaskEditor.create({getTables:()=>tables,createId:()=>Model.createTodoId(),timestamp:()=>Model.nextTimestamp(),media:()=>window.MobileDiary?.getMedia?.()||null,persist:async()=>{commit(false);await waitForLocalPersistence();},onChange:()=>{renderCalendar();renderTodoList();if($('dayTodoMask').classList.contains('show'))renderDayTodoList();},onError:toast});}
    function openNewDetailedTodo(){const id=selectedTodoTarget();if(!validTodoTable(id)||todoDraftBlocked()){toast(T('请先确认待办放在哪个表格'));return;}const text=$('todoInput').value;$('todoDetails').open=false;getTaskEditor().open({tableId:id,dateKey:$('todoDueDate')?.value||null},{text,onSaved:()=>{if($('todoInput').value===text)$('todoInput').value='';}});}

    function openDayTodo(key, year, month, day) {
        dayTodoKey = key;dayTodoTableId=currentTableId;
        $('dayTodoTitle').textContent = T('{y}年{m|month}月{d}日 · 待办', { y: year, m: month + 1, d: day });
        renderDayTodoList();
        $('dayTodoMask').classList.add('show');
    }

    function renderDayTodoList() {
        const host = $('dayTodoList');
        host.innerHTML = '';
        const table=tables[dayTodoTableId];if(!table||table.archived){$('dayTodoMask').classList.remove('show');return;}
        const list = table.todoData[dayTodoKey] || [];

        if (list.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.textContent = T('这一天还没有待办');
            host.appendChild(empty);
            return;
        }

        list.forEach((todo) => {
            const item = toView(todo, dayTodoKey, 0, dayTodoTableId);
            host.appendChild(createTodoRow(item,
                () => { toggleTodo(item); renderDayTodoList(); },
                () => { deleteTodo(item); renderDayTodoList(); }
            ));
        });
    }

    function addDayTodo() {
        const input = $('dayTodoInput');
        const text = input.value.trim();
        if (!text || !dayTodoKey) return;
        const table = tables[dayTodoTableId];if(!table||table.archived)return;
        if (!table.todoData[dayTodoKey]) table.todoData[dayTodoKey] = [];
        table.todoData[dayTodoKey].push(newTodo(text));
        input.value = '';
        renderDayTodoList();
        commit();
    }

    // ---------------------------------------------------------------
    // 同步
    // ---------------------------------------------------------------
    function readLegacy() {
        // 与电脑端相同：只复制日历、待办这些小字段；几 MB 的日历记录信息沿用原引用（它只整体替换、不原地修改），
        // 免得每次保存、每次同步都把它完整复制一遍。
        return typeof Engine.snapshotLegacy === 'function' ? Engine.snapshotLegacy({ tables, customTags }) : { tables: JSON.parse(JSON.stringify(tables)), customTags: customTags.slice() };
    }

    function writeLegacy(legacy) {
        // 草稿输入和 editingColor/editingTags 独立保存，更新底层数据不会改动草稿。
        // 立即接入远端改动，确保编辑期间保存也基于最新的日历数据。
        applyRemote(legacy,{skipUnchanged:true});
    }

    function applyRemote(legacy,options={}) {
        const changed=store.get('legacyData')!==JSON.stringify({tables:legacy.tables||{},customTags:legacy.customTags||[]});
        if(!changed&&options.skipUnchanged){const raw=store.get('legacyData');if(!store.isPersisted('legacyData',raw))persistLocal();return false;}
        const previousTableId = currentTableId;
        tables = legacy.tables || {};
        customTags = legacy.customTags || [];
        ensureTable();
        if (previousTableId !== currentTableId) {
            // The editor keeps its original table identity. Preserve its draft
            // when the global calendar falls back after archiving/deletion.
            if(editingKey)renderEditorJournal();
            $('dayTodoMask').classList.remove('show');
            dayTodoKey = null;
        }
        persistLocal();
        if(options.deferRender)return changed;
        renderTableTabs();
        renderCalendar();
        renderTodoList();
        if ($('dayTodoMask').classList.contains('show')) renderDayTodoList();
        if ($('settingsMask').classList.contains('show')) renderArchiveSettings();
        exportWidgetData();return changed;
    }

    function buildTransport() {
        const nativeWebDav = plugin('ChronicleWebDav');
        if (nativeWebDav) return WebDAV.createNativeTransport(nativeWebDav);
        if (isNative && window.Capacitor?.getPlatform?.() === 'android') {
            return () => Promise.reject(new Error(T('当前安装包缺少同步组件，请安装最新版岁时')));
        }
        const http = plugin('CapacitorHttp');
        if (http) return WebDAV.createCapacitorTransport(http);
        return WebDAV.createFetchTransport();
    }

    // 日记直接读写同步文档，图片同步也要用同一个连接
    let webdavClient = null;
    let syncDocCache = null,docCanonical=null,durableDocCanonical=null,canonicalCalendarTexts=null;

    function currentDoc() {
        if (!syncDocCache) {
            const raw = store.get('syncDoc');
            try {
                const parsed=raw?JSON.parse(raw):Model.createEmptyDoc();
                if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.tables!=null&&(typeof parsed.tables!=='object'||Array.isArray(parsed.tables))||parsed.diary!=null&&(typeof parsed.diary!=='object'||Array.isArray(parsed.diary)))throw new Error('Invalid local document');
                canonicalCalendarTexts=calendarTextSnapshot(parsed);syncDocCache=Model.normalizeDoc(parsed);
            } catch (e) { throw new Error(T('本机日记数据暂无法读取，原始数据已保留；请重试或从完整备份恢复。')); }
            docCanonical=Model.stableStringify(syncDocCache);durableDocCanonical=raw?docCanonical:null;
        }
        return syncDocCache;
    }

    function calendarTextSnapshot(doc){
        const result=new Map();for(const [tableId,table]of Object.entries(doc?.tables||{})){if(table?.deleted)continue;for(const [key,cell]of Object.entries(table.days||{})){if(!cell||cell.deleted)continue;result.set(JSON.stringify([tableId,key]),String(cell.text||''));}}return result;
    }
    function projectCalendarTexts(extra){
        const next=calendarTextSnapshot(syncDocCache),changes=new Map();
        if(canonicalCalendarTexts)for(const [key,text]of next)if(canonicalCalendarTexts.get(key)!==text)changes.set(key,text);
        for(const item of Array.isArray(extra)?extra:[])if(item&&typeof item.text==='string')changes.set(JSON.stringify([item.tableId,item.dateKey]),item.text);
        canonicalCalendarTexts=next;const applied=[];
        for(const [address,text]of changes){const [tableId,key]=JSON.parse(address),table=tables[tableId];if(!table)continue;const cell=table.data?.[key];if(String(cell?.text||'')===text)continue;if(!table.data)table.data={};table.data[key]={...(cell||{color:''}),text};applied.push({tableId,dateKey:key,text});}
        engine?.ackCalendarProjections?.(applied);return applied;
    }
    function persistDoc(meta={}) {
        const projected=projectCalendarTexts(meta?.calendarChanges).length>0,raw=Model.stableStringify(syncDocCache);
        if(docCanonical===raw){if(projected){persistLocal();renderCalendar();exportWidgetData();refreshOpenCalendarText();}if(durableDocCanonical!==raw||!store.isPersisted('syncDoc',store.get('syncDoc')))canonicalWrite=persistCanonical(raw,true);return false;}
        docCanonical=raw;docRevision++;engine?.notifyLocalChange();if(projected)persistLocal();canonicalWrite=legacyWrite.then(()=>persistCanonical(raw,true));canonicalWrite.catch(error=>console.error('本机日记保存失败',error));
        if(projected){renderCalendar();exportWidgetData();}refreshOpenCalendarText();return true;
    }
    function persistCanonical(raw,changed){if(docCanonical!==raw)return Promise.resolve();const stored=store.get('syncDoc');if(durableDocCanonical===raw&&store.isPersisted('syncDoc',stored))return Promise.resolve();return store.set('syncDoc',raw).then(()=>{if(!store.isPersisted('syncDoc',raw))throw new Error(T('本机同步数据尚未保存，请重试'));durableDocCanonical=raw;});}
    async function materializeLocalLegacy(){
        if(localLegacyMaterialized)return waitForLocalPersistence();if(localMaterialization)return localMaterialization;
        localMaterialization=(async()=>{await waitForLocalPersistence();const changed=Model.applyLegacyChanges(currentDoc(),tables,customTags);if(changed)persistDoc();await waitForLocalPersistence();localLegacyMaterialized=true;})();
        try{await localMaterialization;}finally{localMaterialization=null;}
    }
    function applySyncedState(payload){
        const raw=payload.serializedDoc||Model.stableStringify(payload.doc),docChanged=docCanonical!==raw;syncDocCache=payload.doc;docCanonical=raw;canonicalCalendarTexts=calendarTextSnapshot(payload.doc);
        const changed=applyRemote(payload.legacy||Model.docToLegacy(payload.doc),{skipUnchanged:true,deferRender:true});
        const diaryChanged=docChanged&&(!sectionFingerprints||!payload.sectionFingerprints||sectionFingerprints.diary!==payload.sectionFingerprints.diary);
        const contextChanged=docChanged&&(!sectionFingerprints||!payload.sectionFingerprints||sectionFingerprints.calendarMetadata!==payload.sectionFingerprints.calendarMetadata);sectionFingerprints=payload.sectionFingerprints||null;
        window.MobileDiary?.setDoc(payload.doc,{render:diaryChanged});
        if(contextChanged&&!diaryChanged)window.MobileDiary?.prefetchImages();
        if(changed){renderTableTabs();renderTodoList();exportWidgetData();if($('dayTodoMask').classList.contains('show'))renderDayTodoList();if($('settingsMask').classList.contains('show'))renderArchiveSettings();}
        if(changed||diaryChanged)renderCalendar();refreshOpenCalendarText();
        if(docChanged&&$('settingsMask').classList.contains('show'))renderUsageHint();
        return legacyWrite.then(()=>persistCanonical(raw,docChanged));
    }

    async function refreshPendingWidgetActions(){
        const widget=plugin('CalendarWidget');if(!widget?.readSyncState||!widget?.syncNow)return;
        try{const runtime=await widget.readSyncState();if(JSON.parse(runtime.widgetPendingActions||'[]').length&&!Number(runtime.pendingSyncTimestamp))await widget.syncNow();}catch(error){console.warn('小组件待办暂未刷新',error);}
    }

    function startEngine() {
        if (engine) engine.stop();engine=null;webdavClient=null;syncWorker?.dispose?.();syncWorker=null;
        if (!config.enabled || !config.username || !config.password) {
            updateSyncChip({ state: 'idle' });
            return;
        }

        webdavClient = WebDAV.create({
            transport: buildTransport(),
            baseUrl: config.baseUrl,
            username: config.username,
            password: config.password,
            folder: config.folder
        });

        if(window.CalendarSyncWorker)syncWorker=window.CalendarSyncWorker.create();
        engine = Engine.create({
            incremental:true,
            remoteCache:window.ChronicleSyncCache?.create({...config,deviceId:getDeviceId()}),
            webdav: webdavClient,
            deviceId: getDeviceId(),
            activeInterval: Number(config.activeInterval) || 30000,
            idleInterval: Number(config.idleInterval) || 180000,
            pushDebounceMs: Number(config.pushDebounceMs) || 5000,
            getLocalRevision:()=>legacyRevision+':'+docRevision,
            initialLocalChangeTimestamp:Number(store.get('pendingSyncTimestamp'))||0,
            initialLegacyChanges:(()=>{try{return JSON.parse(store.get('pendingLegacyChanges')||'[]');}catch(_){return [];}})(),
            onLocalChangeTimestamp:(stamp,info={})=>{pendingClockWrite=store.setPendingSync(stamp,info.legacyChanges);if(!stamp)pendingClockWrite.then(refreshPendingWidgetActions,()=>{});return pendingClockWrite;},
            ...(syncWorker?{reconcileAsync:request=>syncWorker.reconcile(request),foldCloudAsync:request=>syncWorker.foldCloud(request),verifyPublicationAsync:request=>syncWorker.verifyPublication(request),checkpointAsync:request=>syncWorker.checkpoint(request)}:{}),
            applyLocalState:applySyncedState,
            loadLocalDoc:()=>docCanonical||Model.stableStringify(currentDoc()),
            // 只读查看当前文档对象（保存前判断待同步改动是否已在文档里），不必把十几 MB 的文本再解析一遍。
            peekLocalDoc:()=>currentDoc(),
            saveLocalDoc:(doc,meta={})=>{const raw=meta.serializedDoc||Model.stableStringify(doc),changed=docCanonical!==raw;syncDocCache=doc;docCanonical=raw;canonicalCalendarTexts=calendarTextSnapshot(doc);window.MobileDiary?.setDoc(doc,{render:changed});if(changed)renderCalendar();return legacyWrite.then(()=>persistCanonical(raw,changed));},
            readLegacy: readLegacy,
            writeLegacy: writeLegacy,
            onStatus: updateSyncChip,
            log: (msg) => console.log('[同步]', msg)
        });

        const startedEngine=engine;engine.start().then(()=>{if(engine===startedEngine&&engine.status().state==='ok')window.MobileDiary?.flushUploads?.();}).catch((e) => console.error('同步启动失败', e));
        lastSyncMode=lastSyncMode||(document.hidden?'idle':'active');engine.setMode?.(lastSyncMode);
    }

    function getDeviceId() {
        let id = store.get('deviceId');
        if (!id) {
            id = 'phone-' + Math.random().toString(36).slice(2, 10);
            store.set('deviceId', id);
        }
        return id;
    }

    const FAILURE_PHASE_TEXT = { checking:T('检查时出错'),downloading:T('接收时出错'),merging:T('整理时出错'),uploading:T('上传时出错'),syncing:T('同步时出错') };
    const STATUS_TEXT = { deferred:T('稍后自动同步'),idle:T('待同步'),syncing:T('正在同步'),checking:T('正在检查'),downloading:T('正在接收'),merging:T('正在整理'),uploading:T('正在上传'),ok:T('已同步'),error:T('同步出错') };

    // 表格分页的一次性整理（Daily Routine → 主表格）要基于最新数据：第一次同步成功后再做，
    // 以免用手机上旧的本地数据整理，把电脑上刚做的修改盖掉。没开同步时启动即整理。
    let pagesMigrated=false;
    function migratePagesOnce(){
        if(pagesMigrated||!Books)return false;pagesMigrated=true;
        const result=Books.migrateRoutine(tables,{currentId:currentTableId,page:legacyPage});
        if(!result.changed)return false;
        currentTableId=result.currentId;rememberBookPage(currentTableId);legacyPage='calendar';store.set('currentPage','calendar');
        commit();renderTableTabs();
        if($('settingsMask').classList.contains('show'))renderArchiveSettings();
        return true;
    }

    // 旧日记换成正文插图的新写法：同样等第一次同步成功（没开同步时启动即做），每次打开应用最多做一次。
    let diaryImagesConverted=false;
    function convertOldDiaryImagesOnce(){
        if(diaryImagesConverted||!diaryReady)return 0;diaryImagesConverted=true;
        try{return window.MobileDiary?.convertOldImages?.()||0;}catch(error){console.error('旧日记换新写法失败，原数据保留',error);return 0;}
    }

    function updateSyncChip(status) {
        if (status.state === 'ok') setTimeout(()=>{try{migratePagesOnce();}catch(error){console.error('表格分页整理失败，原数据保留',error);}convertOldDiaryImagesOnce();},0);
        window.ChronicleSyncOverview?.update('calendar',status);
        // 首轮同步有结果了（成功或失败），就可以决定要不要建默认表了
        if (status.state === 'ok' || status.state === 'error' || status.state === 'deferred') settleFirstSync();

        const chip = $('syncChip');
        const className='sync-chip '+status.state;if(chip.className!==className)chip.className=className;
        const icon = status.state === 'error' ? '⚠' : ['syncing','checking','downloading','merging','uploading'].includes(status.state) ? '↻' : '●';
        const text=icon+' '+(STATUS_TEXT[status.state]||status.state);if(chip.textContent!==text)chip.textContent=text;
        const previous=status.lastFailure,lastFailure=previous?T('上次同步未完成：{message}（{time}）',{message:previous.message,time:new Date(previous.at).toLocaleString(uiLocale(),{hour12:false})}):'';
        const transfer=window.CalendarSyncTransfer?.describe(status.lastTransfer)||'';const title=(status.state==='deferred'?status.lastError||T('稍后自动同步'):status.state==='error'?(status.lastError||lastFailure||T('同步失败')):lastFailure||T('检查同步'))+(transfer?'\n'+transfer:'');if(chip.title!==title)chip.title=title;
    }

    // ---------------------------------------------------------------
    // 桌面小组件数据：写一份精简快照给原生端渲染
    // ---------------------------------------------------------------
    function publishWidgetSnapshot(snapshot){
        const raw=store.get('widgetData');let previous=null;try{previous=JSON.parse(raw||'null');if(previous)delete previous.updatedAt;}catch(_){}
        const same=Model.stableStringify(previous)===Model.stableStringify(snapshot);if(same&&store.isPersisted('widgetData',raw))return false;
        store.set('widgetData',same?raw:JSON.stringify({updatedAt:Date.now(),...snapshot})).then(changed=>{if(changed){const widget=plugin('CalendarWidget');widget?.refresh?.().catch(()=>{});}});return true;
    }
    function exportWidgetData() {
        try {
            if (!hasTable()) {
                publishWidgetSnapshot({
                    tableId:'',tableName: '',
                    year: new Date().getFullYear(), month: new Date().getMonth() + 1,
                    days: {}, todos: []
                });
                return;
            }
            const table = currentTable();
            const now = new Date();
            const year = now.getFullYear();
            const month = now.getMonth();

            const days = {};
            const total = new Date(year, month + 1, 0).getDate();
            for (let day = 1; day <= total; day++) {
                const key = dateKey(year, month, day);
                const info = table.data[key];
                const todos = table.todoData[key] || [];
                if ((info && (info.color || info.text)) || todos.some(item=>!item.done)) {
                    days[String(day)] = {
                        c: (info && info.color) || '',
                        t: ((info && info.text) || '').replace(/!\[(?:[^\]\\\n]|\\.)*\]\(chronicle-asset:[A-Za-z0-9][A-Za-z0-9_-]{0,180}\)/g, '[图片]'),
                        n: todos.filter((x) => !x.done).length
                    };
                }
            }

            // 待办小组件汇总整个表格（全部页面），每条带上所在页面 p，勾选时写回对应页面。
            const todos = collectTodos(bookPageIds(currentBookId()))
                .filter((item) => !item.done)
                .sort((a,b)=>(a.date?new Date(a.date).getTime():Infinity)-(b.date?new Date(b.date).getTime():Infinity)||((b.urgent?2:0)+(b.important?1:0))-((a.urgent?2:0)+(a.important?1:0))||a.order-b.order)
                .slice(0, 50)
                .map((item) => ({ id: item.id, t: item.text, d: item.date || '',u:!!item.urgent,i:!!item.important,p:item.tableId }));

            const book = Books.find(tables, currentBookId());
            publishWidgetSnapshot({
                tableId:currentTableId,
                tableName: table.name || '',
                bookName: book ? book.name : (table.name || ''),
                year: year,
                month: month + 1,
                days: days,
                todos: todos
            });
        } catch (error) {
            console.error('生成小组件数据失败', error);
        }
    }

    // ---------------------------------------------------------------
    // 布局：折叠只改变当前工作区的可用宽度，不重建内容或草稿。
    // ---------------------------------------------------------------
    const WIDE_LAYOUT_QUERY = '(min-width: 600px) and (min-height: 480px)';

    function applyLayout() {
        const expanded = window.matchMedia(WIDE_LAYOUT_QUERY).matches;
        document.body.classList.toggle('expanded', expanded);
        document.body.classList.toggle('compact', !expanded);

        for (const pane of document.querySelectorAll('.app-body > .pane')) {
            const visible = pane.id === 'pane' + activePane[0].toUpperCase() + activePane.slice(1);
            pane.classList.toggle('visible', visible);
            pane.setAttribute('aria-hidden', String(!visible));
        }
    }

    function switchPane(pane, options = {}) {
        if (activePane === 'memos' && pane !== 'memos' && !options.memoFlushed) {
            return Promise.resolve(window.MobileMemoWorkspace?.beforeLeave() ?? true).then(ok => { if (ok) return switchPane(pane, { memoFlushed: true }); });
        }
        // 离开日记页（如从别处跳到日历）时，开着的日记阅读页一起关掉，不盖在别的页面上。
        if (pane !== 'diary') window.MobileDiary?.closeReader?.();
        // 日历“这一天”的展示页和搜索页同理：去别的页面时关掉（回顾里打开的那一页，留在回顾时不动）。
        if (pane !== 'calendar' && pane !== activePane) closeCalendarLayers();
        // 切换的方向（shared/motion.css 据此决定新页面从哪边淡入）：按底部导航里的先后，往右边的页面去是 forward。同一页不改。
        const paneOrder = Array.from(document.querySelectorAll('.nav-item'), item => item.dataset.pane);
        const paneDirection = window.ChronicleMotion?.direction(paneOrder.indexOf(activePane), paneOrder.indexOf(pane));
        if (paneDirection) document.body.dataset.motionDirection = paneDirection;
        activePane = pane;
        document.body.dataset.activePane = pane;
        document.querySelectorAll('.nav-item').forEach((item) => {
            item.classList.toggle('active', item.dataset.pane === pane);
            if (item.dataset.pane === pane) item.setAttribute('aria-current', 'page');
            else item.removeAttribute('aria-current');
        });
        applyLayout();
        if (pane === 'review' && window.MobileJournalReview) window.MobileJournalReview.render();
        if (pane === 'diary') window.MobileDiary.render?.();
        window.MobileUsageWorkspace?.setVisible(pane === 'usage');
        window.MobileMemoWorkspace?.setVisible(pane === 'memos');
    }

    // ---------------------------------------------------------------
    // 设置
    // ---------------------------------------------------------------
    // 流量额度、清零周期和图片专项预算只适用于坚果云（shared/sync-plan.js）；其他 WebDAV 服务不套用。
    function planApplies(baseUrl){const Plan=window.ChronicleSyncPlan;return !Plan||typeof Plan.appliesTo!=='function'||Plan.appliesTo(baseUrl);}
    // 连接表单的文字随服务器变化：坚果云写“坚果云账号”“应用密码”，其他服务写通用的“账号”“密码”。
    function renderProviderLabels(){
        const jianguoyun=planApplies($('cfgServer').value.trim()||DEFAULT_CONFIG.baseUrl);
        $('cfgEnabledLabel').textContent=jianguoyun?T('启用坚果云同步'):T('启用同步');
        $('cfgUserLabel').textContent=jianguoyun?T('坚果云账号'):T('账号');
        $('cfgUser').placeholder=jianguoyun?T('邮箱账号'):T('用户名');
        $('cfgPassLabel').textContent=jianguoyun?T('应用密码'):T('密码');
        $('cfgPass').placeholder=jianguoyun?T('坚果云「应用密码」'):T('密码或应用专用密码');
    }
    /** 表单里的服务器地址：与已保存的相同就原样沿用；改过的去掉首尾空白和末尾斜杠；空着按坚果云。 */
    function typedServer(){
        const typed=$('cfgServer').value.trim();
        if(!typed)return DEFAULT_CONFIG.baseUrl;
        if(typed===String(config.baseUrl||'').trim())return config.baseUrl;
        return typed.replace(/\/+$/,'');
    }
    /**
     * 检查连接设置，规则与电脑端 shared/desktop-sync-settings.js 一致：
     * - 换服务器或账号而没有重新填写密码时拒绝，已保存的密码不会送到新的服务器或账号（停用同步时也一样）；
     * - 启用同步或测试连接时，只收 HTTPS 地址（本机回环地址的 http 只供离线测试），地址里不能带账号、密码、查询或锚点，同步目录要有效。
     * 不合格时抛出带提示文字的错误，调用方不写入任何设置、不发请求。
     */
    function checkConnection(next,current,requireConnection){
        const origin=value=>{try{return new URL(value).origin;}catch(_){return String(value||'');}};
        if(current.password&&!passwordEdited&&(next.username!==String(current.username||'')||origin(next.baseUrl)!==origin(current.baseUrl||DEFAULT_CONFIG.baseUrl)))throw new Error(T('更换服务器或账号时，请重新填写应用密码。'));
        if(!requireConnection)return next;
        let url;try{url=new URL(next.baseUrl);}catch(_){throw new Error(T('请填写有效的 WebDAV 服务器地址。'));}
        const loopback=url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname);
        if((url.protocol!=='https:'&&!loopback)||url.username||url.password||url.search||url.hash)throw new Error(T('请填写 HTTPS 服务器地址，将账号和应用密码填入对应栏目。'));
        const folder=String(next.folder||'').replace(/^\/+|\/+$/g,'');
        if(!folder||folder.split('/').some(part=>!part||part==='.'||part==='..')||/[\\\x00-\x1f?#]/.test(folder))throw new Error(T('请填写有效的同步文件夹名称。'));
        return {...next,folder};
    }
    function renderUsageHint() {
        window.ChronicleTrafficSettings?.configure(config);
        const doc = currentDoc();
        // 与坚果云流量同一周期（shared/sync-plan.js 写死），不再手动设置周期起点。
        const cycle = Model.currentUsageCycle(doc);
        const Plan = window.ChronicleSyncPlan;
        const 剩余天 = Model.daysUntilUsageReset(doc);
        const reset = new Date(cycle.end);
        const used = Model.uploadUsage(doc);
        const 已用 = used >= 1024 * 1024
            ? (used / 1024 / 1024).toFixed(1) + ' MB'
            : Math.round(used / 1024) + ' KB';

        $('usageHint').textContent = Plan
            ? T('本周期图片已上传 {used} / 800 MB', { used: 已用 })
            : T('本周期图片已上传 {used} / 800 MB　预算重置：{m|month} 月 {d} 日（{n} 天后）', { used: 已用, m: reset.getMonth() + 1, d: reset.getDate(), n: 剩余天 });
        if (Plan) $('usageCycleNote').textContent = T('岁时自设的上限，为其他内容的同步留出余量；与流量额度一同清零。');
    }

    function renderSyncFrequency(){
        const preset=$('cfgSyncPreset').value,known=window.CalendarSyncPolicy?.PRESETS?.[preset];
        $('cfgSyncCustom').hidden=preset!=='custom';
        if(known){$('cfgInterval').value=known.activeInterval/1000;$('cfgIdleInterval').value=known.idleInterval/1000;$('cfgPushDelay').value=known.pushDebounceMs/1000;}
        $('cfgSyncDescription').textContent=T('前台 {active} 秒、后台 {idle} 秒检查，刚有改动时会加查几次；修改约 {push} 秒后提交。',{active:$('cfgInterval').value,idle:$('cfgIdleInterval').value,push:$('cfgPushDelay').value});
    }
    function openSettings() {
        renderArchiveSettings();
        $('upcomingFeatureEnabled').checked = upcomingFeatureEnabled;
        $('overdueFeatureEnabled').checked = overdueFeatureEnabled;
        if(!settingsLoaded||!settingsDirty){
        $('cfgEnabled').checked=config.enabled!==false;
        $('cfgServer').value = config.baseUrl || DEFAULT_CONFIG.baseUrl;
        $('cfgUser').value = config.username || '';
        $('cfgPass').value = config.password || '';passwordEdited=false;
        $('cfgFolder').value = config.folder || '';
        const select=$('cfgSyncPreset');if(!select.children.length){for(const [key,preset]of Object.entries(window.CalendarSyncPolicy?.PRESETS||{})){const option=document.createElement('option');option.value=key;option.textContent=preset.label;select.append(option);}const custom=document.createElement('option');custom.value='custom';custom.textContent=T('自定义');select.append(custom);}
        select.value=config.syncPreset||'custom';$('cfgInterval').value=(Number(config.activeInterval)||30000)/1000;$('cfgIdleInterval').value=(Number(config.idleInterval)||180000)/1000;$('cfgPushDelay').value=(Number(config.pushDebounceMs)||5000)/1000;renderSyncFrequency();
        settingsLoaded=true;
        }
        renderProviderLabels();
        renderUsageHint();

        const status = engine ? engine.status() : { state: 'idle' };
        $('settingsInfo').textContent =
            T('本机设备号：{id}', { id: getDeviceId() }) + '\n' +
            T('同步文件：{file}', { file: engine ? engine.deviceFileName : T('（未启动）') }) + '\n' +
            T('同步状态：{state}', { state: STATUS_TEXT[status.state] || status.state }) +
            (status.lastSyncAt ? '\n' + T('最近成功：{time}', { time: new Date(status.lastSyncAt).toLocaleString(uiLocale()) }) : '') +
            (status.lastError ? '\n' + T('错误：{error}', { error: status.lastError }) : '') +
            (window.CalendarSyncTransfer?.describe(status.lastTransfer)?`\n${window.CalendarSyncTransfer.describe(status.lastTransfer)}`:'') +
            (status.maintenance?.state==='deferred'?'\n'+T('更改已同步，历史文件整理稍后重试'):'') +
            (status.state!=='error'&&status.lastFailure?'\n'+T('上次失败：{time} · {phase}',{time:new Date(status.lastFailure.at).toLocaleString(uiLocale(),{hour12:false}),phase:FAILURE_PHASE_TEXT[status.lastFailure.phase]||STATUS_TEXT[status.lastFailure.phase]||status.lastFailure.phase})+`\n${status.lastFailure.message}`:'') +
            (status.lastFailure?.provider?.code?'\n'+T('服务代码：{code}',{code:status.lastFailure.provider.code}):'') +
            (status.lastFailure?.provider?.requestId?'\n'+T('请求编号：{id}',{id:status.lastFailure.provider.requestId}):'') +
            '\n' + T('参与设备：{n} 台', { n: status.devices || 1 });

        window.MobileSettingsMenu?.refreshStartupDiagnostics?.();

        $('settingsMask').classList.add('show');
    }

    // 设置 → 通用 → 表格：新建、切换、重命名、归档、删除表格（页面在日历上方的页签里管理）。
    let renamingBookId = '';
    function renderArchiveSettings() {
        const list = $('bookSettingsList'), archivedList = $('archivedTablesList');
        if (!list || !archivedList) return;
        const books = Books.list(tables, { includeArchived: true }), visible = books.filter(book => !book.archived), archived = books.filter(book => book.archived), current = currentBookId();
        // 同步刷新时保留正在输入的表格名。
        const previousInput = $('bookRenameInput');
        const draft = previousInput && renamingBookId ? { value: previousInput.value, focused: document.activeElement === previousInput } : null;
        if (previousInput) previousInput.onblur = null;
        const action = (text, onClick, options = {}) => {
            const button = document.createElement('button');
            button.type = 'button'; button.className = 'ghost-btn book-action' + (options.danger ? ' danger' : ''); button.textContent = text;
            if (options.label) button.setAttribute('aria-label', options.label);
            button.disabled = Boolean(options.disabled);
            button.onclick = (event) => { event?.stopPropagation(); onClick(); };
            return button;
        };
        list.replaceChildren();
        visible.forEach((book) => {
            const row = document.createElement('div');
            row.className = 'book-row' + (book.id === current ? ' is-current' : '');
            row.dataset.bookId = book.id;
            if (renamingBookId === book.id) {
                const input = document.createElement('input');
                input.type = 'text'; input.id = 'bookRenameInput'; input.className = 'book-rename-input'; input.maxLength = 40;
                input.value = draft ? draft.value : book.name; input.setAttribute('aria-label', T('表格名称'));
                if (draft && draft.focused) setTimeout(() => { if ($('bookRenameInput') === input) input.focus(); }, 0);
                let done = false;
                const finish = (save) => { if (done) return; done = true; renamingBookId = ''; if (save && Books.renameBook(tables, book.id, input.value)) { commit(false); renderTableTabs(); } renderArchiveSettings(); };
                input.onkeydown = (event) => { if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); finish(true); } else if (event.key === 'Escape') finish(false); };
                input.onblur = () => finish(true);
                row.appendChild(input);
            } else {
                const name = document.createElement('button');
                name.type = 'button'; name.className = 'book-row-name';
                const title = document.createElement('strong'); title.textContent = book.name;
                const meta = document.createElement('small'); meta.textContent = book.id === current ? T('{n} 页 · 当前', { n: book.visible.length }) : T('{n} 页', { n: book.visible.length });
                name.append(title, meta);
                name.onclick = () => { switchBook(book.id); renderArchiveSettings(); };
                row.appendChild(name);
            }
            const onlyOne = visible.length <= 1;
            const actions = document.createElement('div');
            actions.className = 'book-row-actions';
            actions.append(
                action(T('重命名'), () => { renamingBookId = book.id; renderArchiveSettings(); const input = $('bookRenameInput'); if (input) { input.focus(); input.select(); } }, { label: T('重命名表格 {name}', { name: book.name }) }),
                action(T('归档'), () => archiveBook(book.id), { disabled: onlyOne, label: T('归档表格 {name}', { name: book.name }) }),
                action(T('删除'), () => deleteBook(book.id), { disabled: onlyOne, danger: true, label: T('删除表格 {name}', { name: book.name }) })
            );
            row.appendChild(actions);
            list.appendChild(row);
        });
        archivedList.replaceChildren();
        if (!archived.length) {
            const empty = document.createElement('div');
            empty.className = 'settings-hint';
            empty.textContent = T('暂无已归档表格');
            archivedList.appendChild(empty);
        }
        archived.forEach((book) => {
            const row = document.createElement('div');
            row.className = 'archived-table-row';
            row.dataset.bookId = book.id;
            const name = document.createElement('span');
            name.textContent = book.pages.length > 1 ? T('{name}（{n} 页）', { name: book.name, n: book.pages.length }) : book.name;
            row.append(name, action(T('恢复'), () => restoreBook(book.id), { label: T('恢复表格 {name}', { name: book.name }) }), action(T('删除'), () => deleteBook(book.id), { danger: true, label: T('删除表格 {name}', { name: book.name }) }));
            archivedList.appendChild(row);
        });
    }

    function addBook() {
        const id = Books.addBook(tables, { name: T('新表格') });
        commit(false);
        switchTable(id);
        renamingBookId = id;
        renderArchiveSettings();
        const input = $('bookRenameInput');
        if (input) { input.focus(); input.select(); }
    }

    function archiveBook(bookId) {
        if (Books.list(tables).length <= 1) { toast(T('至少保留一个显示的表格')); return; }
        if (!Books.setArchived(tables, bookId, true)) return;
        closeEditor();
        $('dayTodoMask').classList.remove('show');
        dayTodoKey = null;
        commit();
        renderTableTabs();
        renderArchiveSettings();
        toast(T('已归档，可在下方恢复'));
    }

    function restoreBook(bookId) {
        if (!Books.setArchived(tables, bookId, false)) return;
        commit(false);
        switchBook(bookId);
        renderArchiveSettings();
        toast(T('表格已恢复'));
    }

    function deleteBook(bookId) {
        const book = Books.find(tables, bookId);
        if (!book) return;
        if (!book.archived && Books.list(tables).length <= 1) { toast(T('至少保留一个显示的表格')); return; }
        if (!confirm(book.pages.length > 1 ? T('永久删除表格「{name}」及其中 {n} 页的全部记录？此操作无法撤销。', { name: book.name, n: book.pages.length }) : T('永久删除表格「{name}」的全部记录？此操作无法撤销。', { name: book.name }))) return;
        const removed = Books.removeBook(tables, bookId);
        if (removed.includes(editingTableId)) closeEditor();
        if (removed.includes(currentTableId)) currentTableId = '';
        commit();
        renderTableTabs();
        renderArchiveSettings();
        toast(T('表格已删除'));
    }

    /** 旧入口：归档当前表格、恢复某页所在的表格。 */
    function archiveCurrentTable() { archiveBook(currentBookId()); }
    function restoreTable(id) { const bookId = bookIdOf(id); if (bookId) restoreBook(bookId); }

    async function saveSettings() {
        const previous=JSON.stringify(config),previousConnection=JSON.stringify([config.enabled,config.baseUrl,config.folder,config.username,config.password]);
        let nextConfig={...config,enabled:$('cfgEnabled').checked,baseUrl:typedServer(),username:$('cfgUser').value.trim(),password:$('cfgPass').value.trim(),folder:$('cfgFolder').value.trim()||'CalendarSync'};
        // 不合格时只提示，已保存的设置和正在运行的同步都不动。
        try{nextConfig=checkConnection(nextConfig,config,nextConfig.enabled);}catch(error){toast(error.message);return;}
        const preset=$('cfgSyncPreset').value,policy=window.CalendarSyncPolicy;
        if(preset!=='custom'&&policy){nextConfig=policy.select(nextConfig,preset);}else{const active=Number($('cfgInterval').value),idle=Number($('cfgIdleInterval').value),push=Number($('cfgPushDelay').value);if(![active,idle,push].every(value=>Number.isFinite(value)&&value>0)){toast(T('请填写大于 0 的检查间隔和提交延迟'));return;}nextConfig={...nextConfig,activeInterval:active*1000,idleInterval:idle*1000,pushDebounceMs:push*1000,syncPreset:'custom',syncPolicyVersion:policy?.VERSION||1};}
        const raw=JSON.stringify(nextConfig);await store.set('syncConfig',raw);if(!store.isPersisted('syncConfig',raw)){toast(T('同步设置未能保存，请重试'));return;}config=nextConfig;

        // 图片预算周期与坚果云流量同周期，已在 shared/sync-plan.js 写死，不再从设置页保存锚点。
        settingsDirty=false;passwordEdited=false;$('settingsMask').classList.remove('show');
        const changed=previous!==JSON.stringify(config);toast(changed?T('同步设置已保存'):T('设置未改变'));
        if(changed){const connection=JSON.stringify([config.enabled,config.baseUrl,config.folder,config.username,config.password]);if(connection!==previousConnection){startEngine();window.ChronicleMemoAdapter?.refreshSync?.().catch(()=>{});}else if(engine?.setPolicy)engine.setPolicy(config);else if(engine)startEngine();}
    }

    async function testConnection() {
        // 用表单里正在填写的服务器、账号和目录测试，不必先保存；规则与保存时相同。
        let target;
        try {
            target = checkConnection({ baseUrl: typedServer(), username: $('cfgUser').value.trim(), password: $('cfgPass').value.trim(), folder: $('cfgFolder').value.trim() || 'CalendarSync' }, config, true);
        } catch (error) { toast(error.message); return; }
        toast(T('正在测试连接…'));
        try {
            const client = WebDAV.create({
                transport: buildTransport(),
                baseUrl: target.baseUrl,
                username: target.username,
                password: target.password,
                folder: target.folder
            });
            await client.ensureFolder();
            const files = await client.list();
            toast(T('连接成功，云端有 {n} 个设备文件', { n: files.length }));
        } catch (error) {
            toast(T('连接失败：{error}', { error: error.message }));
        }
    }

    let toastTimer = null;
    function toast(message) {
        const el = $('toast');
        el.textContent = message;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
    }

    // ---------------------------------------------------------------
    // 事件绑定
    // ---------------------------------------------------------------
    function bindEvents() {
        // 弹层退场（shared/motion.js）：这几个弹层靠 show 类显示，去掉 show 时多画一小段退场动画；关闭的状态照常立即生效。
        // 日记阅读页等动态创建的整屏页由它们自己登记；轻提示本来就用过渡收起，不用登记。
        ['editorMask', 'dayTodoMask', 'settingsMask', 'diaryEditor', 'imageViewer'].forEach(id => window.ChronicleMotion?.watch($(id)));
        // Secondary tools overlay the list only when requested; opening them
        // never remounts a list, editor, or pending draft.
        const todoToolbar=document.querySelector('#paneTodo > .todo-toolbar');
        if(todoToolbar&&$('todoFilterPanel'))$('todoFilterPanel').append(todoToolbar);
        document.addEventListener('click',event=>{
            document.querySelectorAll('.mobile-tools[open]').forEach(details=>{if(!details.contains(event.target))details.open=false;});
        },true);
        document.addEventListener('keydown',event=>{if(event.key==='Escape')document.querySelectorAll('.mobile-tools[open]').forEach(details=>{details.open=false;details.querySelector('summary')?.focus();});});
        // 换月前先固定到 1 号：直接改月份时，31 号翻到只有 30 天的月份会多跳一个月。
        $('prevMonthBtn').onclick = () => { currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1); renderCalendar(); animateCalendarTurn('prev'); };
        $('nextMonthBtn').onclick = () => { currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1); renderCalendar(); animateCalendarTurn('next'); };
        $('monthTitle').onclick = goToToday;

        $('syncChip').onclick = () => {
            if (!engine) { toast(T('请在右上菜单开启并配置同步')); return; }
            toast(T('正在同步…'));
            engine.syncNow().then(() => toast(T('同步完成')), (e) => toast(T('同步失败：{error}', { error: e.message })));
        };

        $('settingsBtn').onclick = openSettings;
        $('settingsSyncHost')?.addEventListener('input',()=>{settingsDirty=true;});
        $('settingsSyncHost')?.addEventListener('change',()=>{settingsDirty=true;});
        $('cfgServer').addEventListener('input',renderProviderLabels);
        $('cfgPass').addEventListener('input',()=>{passwordEdited=true;});
        $('settingsCloseBtn').onclick = () => $('settingsMask').classList.remove('show');
        $('cfgSyncPreset').onchange=renderSyncFrequency;['cfgInterval','cfgIdleInterval','cfgPushDelay'].forEach(id=>$(id).addEventListener('input',renderSyncFrequency));
        $('settingsSaveBtn').onclick = saveSettings;
        $('settingsTestBtn').onclick = testConnection;
        $('addBookBtn').onclick = addBook;
        $('upcomingFeatureEnabled').onchange = (event) => setDateFeature('upcoming', event.target.checked);
        $('overdueFeatureEnabled').onchange = (event) => setDateFeature('overdue', event.target.checked);

        $('todoAddBtn').onclick = addPlainTodo;
        $('todoInput').onkeydown = (e) => { if (e.key === 'Enter'&&!e.isComposing&&e.keyCode!==229) addPlainTodo(); };
        $('todoInput').oninput=noteTodoDraft;
        if($('todoDueDate'))$('todoDueDate').onchange=noteTodoDraft;
        if ($('todoTableFilter')) $('todoTableFilter').onchange = e => {
            if(!e.target.value&&todoAllCalendars){renderTodoList();return;}
            if(e.target.value){todoAllCalendars=false;todoTargetExplicit=false;if(bookIdOf(currentTableId)!==e.target.value)switchBook(e.target.value);else renderTodoList();}
            else{const blocked=todoDraftBlocked(),draftTarget=todoDraftTableId,currentTarget=selectedTodoTarget();todoAllCalendars=true;todoTargetExplicit=Boolean(blocked);todoTargetTableId=blocked?draftTarget:currentTarget;if(!blocked)todoDraftTableId=hasTodoDraft()?currentTarget:'';renderTodoList();}
        };
        if($('todoTargetTable'))$('todoTargetTable').onchange=e=>{todoTargetTableId=e.target.value;todoTargetExplicit=true;todoDraftTableId=hasTodoDraft()?todoTargetTableId:'';if(!todoAllCalendars){const book=bookIdOf(todoTargetTableId);if(book)writeLocalMap('chronicle.todoTargets',book,todoTargetTableId);}renderTodoTableControls();};
        if ($('todoSearch')) $('todoSearch').oninput = e => { todoSearch = e.target.value.trim().toLocaleLowerCase(); renderTodoList(); };

        document.querySelectorAll('.todo-tab').forEach((tab) => {
            tab.onclick = () => {
                todoTab = tab.dataset.tab;
                if (todoTab === 'done' && dateFeatureEnabled(todoFilter)) {
                    todoFilter = 'all';
                    store.set('todoFilter', todoFilter);
                }
                syncTodoTabs();
                renderTodoList();
            };
        });

        document.querySelectorAll('.chip[data-filter]').forEach((chip) => {
            chip.onclick = () => {
                const selected = chip.dataset.filter;
                if ((selected === 'upcoming' || selected === 'overdue') && !dateFeatureEnabled(selected)) return;
                todoFilter = chip.dataset.filter;
                if (dateFeatureEnabled(todoFilter)) {
                    todoTab = 'active';
                    syncTodoTabs();
                }
                store.set('todoFilter', todoFilter);
                renderTodoList();
            };
        });

        document.querySelectorAll('.chip[data-sort]').forEach((chip) => {
            chip.onclick = () => {
                todoSort = chip.dataset.sort;
                store.set('todoSort', todoSort);
                renderTodoList();
            };
        });

        document.querySelectorAll('.nav-item').forEach((item) => {
            item.onclick = () => switchPane(item.dataset.pane);
        });

        document.querySelectorAll('#colorRow .color-dot').forEach((dot) => {
            dot.onclick = () => { editingColor = dot.dataset.color || ''; renderColorRow(); };
        });

        $('editorSaveBtn').onclick = saveEditor;
        document.addEventListener('chronicle-journal-lock-change',()=>renderEditorJournal());
        $('editorClearBtn').onclick = clearEditor;
        $('editorCancelBtn').onclick = closeEditor;
        bindSheetSwipe($('editorSheet'), dismissEditor);

        $('addTagBtn').onclick = () => {
            const input = $('newTagInput');
            const name = input.value.trim().slice(0, 20);
            if (!name) return;
            if (customTags.indexOf(name) < 0) customTags.push(name);
            if (editingTags.indexOf(name) < 0) editingTags.push(name);
            input.value = '';
            renderTagRow();
            commit(false);
        };

        $('dayTodoAddBtn').onclick = addDayTodo;
        $('editorTodoAddBtn').onclick = addEditorTodo;
        $('editorTodoInput').onkeydown = (e) => { if (e.key === 'Enter'&&!e.isComposing&&e.keyCode!==229) { e.preventDefault(); addEditorTodo(); } };
        $('editorTodoDetailsBtn').onclick=()=>{const text=$('editorTodoInput').value;if(!editingKey||!tables[editingTableId])return;getTaskEditor().open({tableId:editingTableId,dateKey:editingKey},{text,onSaved:()=>{if($('editorTodoInput').value===text)$('editorTodoInput').value='';}});};
        $('dayTodoDetailsBtn').onclick=()=>{const text=$('dayTodoInput').value;getTaskEditor().open({tableId:dayTodoTableId,dateKey:dayTodoKey},{text,onSaved:()=>{if($('dayTodoInput').value===text)$('dayTodoInput').value='';}});};
        $('todoDetailsBtn').onclick=openNewDetailedTodo;
        $('dayTodoInput').onkeydown = (e) => { if (e.key === 'Enter'&&!e.isComposing&&e.keyCode!==229) addDayTodo(); };
        $('dayTodoCloseBtn').onclick = () => { $('dayTodoMask').classList.remove('show'); };

        // 点遮罩关闭
        [['editorMask', saveEditor],
         ['dayTodoMask', () => { $('dayTodoMask').classList.remove('show'); }],
         ['settingsMask', () => $('settingsMask').classList.remove('show')]
        ].forEach(([id, handler]) => {
            $(id).onclick = (e) => { if (e.target === $(id)) handler(); };
        });

        // 折叠屏展开 / 折叠时调整可用宽度，保留当前工作区与编辑状态。
        // 不同机型上未必都会派发 resize 事件，所以同时监听三种信号，
        // 任何一个先到都能正确切换布局。
        window.addEventListener('resize', applyLayout);
        window.addEventListener('orientationchange', applyLayout);

        const wideQuery = window.matchMedia(WIDE_LAYOUT_QUERY);
        if (wideQuery.addEventListener) {
            wideQuery.addEventListener('change', applyLayout);
        } else if (wideQuery.addListener) {
            wideQuery.addListener(applyLayout);
        }

        if (window.ResizeObserver) {
            new ResizeObserver(applyLayout).observe(document.documentElement);
        }

        // 兜底：各家折叠屏在展开/折叠时派发的事件并不一致，个别机型可能一个都不发。
        // 每秒比对一次实际宽度与当前布局，不一致就纠正。开销可以忽略，
        // 但能保证任何机型上都不会卡在错的布局里。
        setInterval(function () {
            const shouldExpand = window.matchMedia(WIDE_LAYOUT_QUERY).matches;
            if (shouldExpand !== document.body.classList.contains('expanded')) {
                applyLayout();
            }
        }, 1000);

        // Both native and DOM lifecycle events may fire for one transition.
        function setSyncMode(mode){if(lastSyncMode===mode)return;lastSyncMode=mode;engine?.setMode(mode);if(mode==='active')refreshPendingWidgetActions();}
        const appPlugin=plugin('App');if(appPlugin?.addListener)appPlugin.addListener('appStateChange',state=>setSyncMode(state.isActive?'active':'idle'));
        document.addEventListener('visibilitychange',()=>setSyncMode(document.hidden?'idle':'active'));
        window.addEventListener('online',()=>{if(engine)window.MobileDiary?.flushUploads?.();if(engine?.requestProbe)return engine.requestProbe('online');return engine?.syncNow();});
    }

    // 内置坚果云账号：只在原生层确认是 Android 真机时，给从未填写账号的配置补齐；
    // 浏览器预览、模拟器和测试桥没有这个确认，配置保持原样。
    async function withBuiltinAccount(value) {
        const Account = window.ChronicleSyncAccount, widget = plugin('CalendarWidget');
        if (!Account || !isNative || !widget || typeof widget.builtinAccountPolicy !== 'function') return value;
        try { const policy = await widget.builtinAccountPolicy(); if (!policy || policy.allowed !== true) return value; }
        catch (_) { return value; }
        return Account.apply(value).config;
    }

    // ---------------------------------------------------------------
    // 启动
    // ---------------------------------------------------------------
    /**
     * 启动先画日历：日历界面数据只有几 MB，先读它、马上显示；十几 MB 的同步文档随后再读。
     * 文档读完之前界面只能看不能点（body.doc-loading），避免在文档还没到位时保存。这一步失败不影响后面的正常启动。
     */
    function paintCalendarEarly(){
        try{
            const raw=store.get('legacyData');if(!raw)return;
            const parsed=JSON.parse(raw);
            if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||!parsed.tables||typeof parsed.tables!=='object'||Array.isArray(parsed.tables)||!Object.keys(parsed.tables).length)return;
            tables=parsed.tables;customTags=Array.isArray(parsed.customTags)?parsed.customTags:[];
            currentTableId=store.get('currentTableId')||'';
            const visible=visibleTableIds();if(!visible.includes(currentTableId))currentTableId=visible[0]||'';
            if(!currentTableId)return;
            document.body.classList.add('doc-loading');
            applyLayout();renderTableTabs();renderCalendar();
        }catch(error){document.body.classList.remove('doc-loading');console.error('提前显示日历未成功，按正常流程继续',error);}
    }

    async function init() {
        await store.load(['legacyData', 'currentTableId', 'syncConfig', 'deviceId',
            'currentPage', 'todoFilter', 'todoSort', 'upcomingFeatureEnabled', 'overdueFeatureEnabled','widgetData','pendingSyncTimestamp','pendingLegacyChanges']);
        paintCalendarEarly();
        await store.load(['syncDoc']);

        try {
            const saved = store.get('syncConfig');
            if (saved) config = Object.assign({}, DEFAULT_CONFIG, JSON.parse(saved));
        } catch (e) { /* 用默认配置 */ }
        config = await withBuiltinAccount(config);

        if(window.CalendarSyncPolicy)config=window.CalendarSyncPolicy.normalize(config);
        window.ChronicleTrafficSettings?.configure(config);

        // 原生后台也从 Preferences 读取配置；新安装等待用户配置后才同步。
        // 先合并已保存配置再落盘，保留原有账号、路径和开关。
        await store.set('syncConfig', JSON.stringify(config));

        usageConfigReady = true;
        window.ChronicleMemoAdapter?.refreshSync?.().catch(()=>{});

        try {
            const raw = store.get('legacyData');
            if (raw) {
                const parsed = JSON.parse(raw);
                if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||!parsed.tables||typeof parsed.tables!=='object'||Array.isArray(parsed.tables)||parsed.customTags&&!Array.isArray(parsed.customTags))throw new Error('Invalid local calendar snapshot');
                tables = parsed.tables || {};
                customTags = parsed.customTags || [];
            }else if(store.get('syncDoc')){
                // An upgrade may have the durable document without its UI
                // mirror. Recover that mirror before creating a default table.
                const recovered=Model.docToLegacy(currentDoc());tables=recovered.tables;customTags=recovered.customTags;
            }
        } catch (e) { throw new Error(T('本机日历数据暂无法读取，原始数据已保留；请重试或从完整备份恢复。')); }

        currentTableId = store.get('currentTableId') || '';
        legacyPage = store.get('currentPage') === 'todo' ? 'todo' : 'calendar';
        upcomingFeatureEnabled = store.get('upcomingFeatureEnabled') === 'true';
        overdueFeatureEnabled = store.get('overdueFeatureEnabled') === 'true';
        if (Model.TODO_FILTERS.concat(['upcoming', 'overdue']).indexOf(store.get('todoFilter')) >= 0) todoFilter = store.get('todoFilter');
        ensureEnabledTodoFilter();
        if (Model.TODO_SORTS.indexOf(store.get('todoSort')) >= 0) todoSort = store.get('todoSort');

        // 本地已经有数据、或者根本没开同步，才允许直接建默认表；
        // 全新安装 + 开着同步时先等云端，避免推一张废表上去
        const syncing = config.enabled && config.username && config.password;
        allowDefaultTable = !(syncing && Object.keys(tables).length === 0);
        if (!syncing) firstSyncSettled = true;

        ensureTable();
        if (Object.keys(tables).length > 0) persistLocal();

        // 日记：和日历共用同一份同步文档
        window.MobileDiary.init({
            getWebdav: () => webdavClient,
            budgetApplies: () => planApplies(config.baseUrl),
            deviceId: getDeviceId(),
            onSave: persistDoc,
            onChange: () => { renderCalendar(); exportWidgetData(); }
        });
        window.MobileDiary.setDoc(currentDoc());diaryReady=true;
        if(projectCalendarTexts().length){persistLocal();}

        bindEvents();
        applyLayout();
        switchPane('calendar');
        renderTableTabs();
        renderCalendar();
        syncTodoTabs();
        renderTodoList();
        exportWidgetData();
        document.body.classList.remove('doc-loading');
        store.relayoutStale();
        startEngine();
        // Recover an old UI mirror once at startup. Subsequent cell saves only
        // wait for durable writes; they need not compare every archived source.
        if(!syncing)materializeLocalLegacy().catch(error=>console.error('本机旧版日历恢复尚未完成',error)).finally(()=>{try{migratePagesOnce();}catch(error){console.error('表格分页整理失败，原数据保留',error);}convertOldDiaryImagesOnce();});
    }

    window.MobileChronicle = {
        toast: message => toast(message),
        getSyncStatus: () => engine?.status?.() || {state:'idle'},
        syncNow: () => engine ? engine.syncNow() : Promise.resolve(false),
        getUsageSyncConfig: () => usageConfigReady ? { ...config } : { enabled: false },
        usageTransport: request => buildTransport()(request),
        getTables: () => tables, getDoc: currentDoc, getCurrentTableId: () => currentTableId,
        snapshotDoc: currentDoc,
        flushLocal:async(options)=>{await waitForLocalPersistence();if(engine?.flushLocal)await engine.flushLocal(options);else if(!engine)await materializeLocalLegacy();await waitForLocalPersistence();return currentDoc();},
        restoreDoc: doc => { const latest=currentDoc();Model.applyLegacyChanges(latest,tables,customTags);syncDocCache=Model.mergeDocs([latest,doc]);applyRemote(Model.docToLegacy(syncDocCache));window.MobileDiary.setDoc(syncDocCache);persistDoc();return canonicalWrite; },
        // 跳到某个页面的某一天（展示页的“跳到这一天”用）：切到那个月，并把那一格框出来一会儿，免得找不到。
        openDate: (tableId,key) => { if(!switchTable(tableId))return;const parts=key.split('-').map(Number);currentDate=new Date(parts[0],parts[1]-1,1);store.set('currentTableId',tableId);renderTableTabs();renderCalendar();switchPane('calendar');
            const cell=[...document.querySelectorAll('#paneCalendar .day[data-date]')].find(node=>node.dataset.date===key);if(cell){cell.scrollIntoView({block:'nearest'});cell.classList.add('review-highlight');setTimeout(()=>cell.classList.remove('review-highlight'),1800);} },
        // 回顾里的日历记录：先看那一天的展示页（要去日历再点“跳到这一天”）。
        showDate: (tableId,key) => showCalendarDate(tableId,key),
        openCalendarSearch, closeCalendarLayers,
        // 拖动翻月（mobile/www/js/pane-swipe.js）：返回要滑进来的那个月，不能翻月（已经是本月还往后）时返回 null。
        monthSlide,
        openJournalDay:key=>{const [year,month,day]=String(key).split('-').map(Number);if(year&&month&&day)openEditor(key,year,month-1,day);},
        saveDoc: persistDoc, saveTables: commit, switchPane, switchTable, switchBook,
        collectTodos: () => collectTodos(), render: () => { renderTableTabs(); renderCalendar(); renderTodoList(); window.MobileDiary.render(); }
    };
    let started = false;
    function boot() {
        if (started) return;
        started = true;
        init().catch(()=>{
            started=false;document.body.classList.remove('doc-loading');
            syncDocCache=null;docCanonical=null;durableDocCanonical=null;canonicalCalendarTexts=null;
            // A failed native read must not be treated as an empty install or
            // acknowledged as a successful restoration. Reuse the status chip.
            const chip=$('syncChip');chip.className='sync-chip error';chip.textContent=T('本机数据未加载 · 点击重试');chip.title=T('原始数据已保留，点击重试加载。');chip.onclick=boot;
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
