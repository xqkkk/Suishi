/* ETag probes are cheap; reconcile changed snapshots in an idle-reclaimable worker. */
(function(){
    'use strict';
    if(!window.require)return;
    const T=(text,params,context)=>window.ChronicleI18n?window.ChronicleI18n.t(text,params,context):String(text).replace(/\{(\w+)(?:\|\w+)?\}/g,(whole,name)=>params&&Object.prototype.hasOwnProperty.call(params,name)?String(params[name]??''):whole),clock=time=>new Date(time).toLocaleTimeString(window.ChronicleI18n?.locale?.()||'zh-CN',window.ChronicleI18n?.isEnglish?.()?{hourCycle:'h23'}:undefined);
    const fs=window.require('fs'),path=window.require('path'),{ipcRenderer}=window.require('electron');
    const Model=window.CalendarSyncModel,WebDAV=window.CalendarWebDAV,Engine=window.CalendarSyncEngine,Policy=window.CalendarSyncPolicy;
    if(!Model||!WebDAV||!Engine)return;
    const dir=ipcRenderer.sendSync('get-data-dir')||'',appDir=ipcRenderer.sendSync('get-app-path')||'';if(!dir)return;
    const configPath=path.join(dir,'sync-config.json');let config={};
    function persistConfig(value){const temporary=configPath+'.tmp';try{fs.writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{mode:0o600});fs.renameSync(temporary,configPath);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}}
    function readConfig(){
      try{
        if(fs.existsSync(configPath))config=JSON.parse(fs.readFileSync(configPath,'utf8'));
        else if(appDir&&fs.existsSync(path.join(appDir,'sync-config.default.json'))){config=JSON.parse(fs.readFileSync(path.join(appDir,'sync-config.default.json'),'utf8'));persistConfig(config);}
        if(config&&Policy){const normalized=Policy.normalize(config);if(JSON.stringify(normalized)!==JSON.stringify(config))persistConfig(normalized);config=normalized;}
      }catch(error){config={};console.error('无法读取同步设置');}
      window.ChronicleTrafficSettings?.configure(config);
      return config;
    }
    readConfig();
    function deviceId(){const key=process.platform==='darwin'?'macSyncDeviceId':'syncDeviceId';let id=appStorage.getItem(key);if(!id){id=(process.platform==='darwin'?'mac-':'pc-')+Math.random().toString(36).slice(2,10);appStorage.setItem(key,id);}return id;}
    window.getSyncDeviceId=deviceId;
    // 当前保存的同步服务器地址（不含账号密码）；图片专项预算等坚果云专属规则据此判断是否适用。
    window.getSyncServerUrl=()=>String(config?.baseUrl||'');
    const businessKeys=['syncDoc','calendarTables','customTags'];
    const revision=typeof appStorage.getRevision==='function'?()=>businessKeys.map(key=>appStorage.getRevision(key)).join(':'):null;
    let applying=false,lastNotifiedRevision=revision?.(),engine,lastStatus='idle',lastSections=null;
    function readLegacy(){if(currentTableId&&tables[currentTableId])tables[currentTableId].data=dayData;return Engine.snapshotLegacy({tables,customTags});}
    function persistDoc(doc,meta={}){if(typeof appStorage.setDocument==='function')appStorage.setDocument('syncDoc',doc);else appStorage.setItem('syncDoc',meta.serializedDoc||JSON.stringify(doc));const changed=!lastSections||!meta.sectionFingerprints||lastSections.diary!==meta.sectionFingerprints.diary;const contextChanged=!lastSections||!meta.sectionFingerprints||lastSections.calendarMetadata!==meta.sectionFingerprints.calendarMetadata;if(window.setDiaryDoc)window.setDiaryDoc(doc,{render:changed,prefetch:changed||contextChanged});if(meta.sectionFingerprints)lastSections=meta.sectionFingerprints;}
    // 单格字号只保存在本机界面层、不进入同步文档；同步回写时沿用本机已有的字号，
    // 只复制需要补字号的表和格子，日历记录信息账本仍保持原引用。
    function withLocalCellFormatting(legacy){
        const incoming=legacy?.tables;if(!incoming||typeof incoming!=='object')return legacy;let nextTables=null;
        for(const [id,table]of Object.entries(incoming)){
            const local=id===currentTableId&&dayData&&typeof dayData==='object'?dayData:tables[id]?.data;if(!local||!table?.data||typeof table.data!=='object')continue;let nextData=null;
            for(const [date,cell]of Object.entries(table.data)){
                const size=local[date]?.fontSize;if(size===undefined||!cell||typeof cell!=='object'||Object.hasOwn(cell,'fontSize'))continue;
                (nextData||=({...table.data}))[date]={...cell,fontSize:size};
            }
            if(nextData)(nextTables||=({...incoming}))[id]={...table,data:nextData};
        }
        return nextTables?{...legacy,tables:nextTables}:legacy;
    }
    function applyRemote(remote){
        const legacy=withLocalCellFormatting(remote);
        const changed=Model.stableStringify({tables,customTags})!==Model.stableStringify(legacy);
        if(!changed)return;
        tables=legacy.tables||{};customTags=legacy.customTags||[];
        if(!Object.keys(tables).length){const id='table_'+Date.now();tables[id]={name:'默认日历',data:{},todoData:{},todos:[]};currentTableId=id;}
        normalizeTables(tables);ensureCurrentVisibleTable();saveTables();saveCustomTags();
        renderTableTabs();if(window.activeWorkspace==='calendar')renderCalendar();
        if(window.activeWorkspace==='tasks')renderTodoPanel();
        if(window.activeWorkspace==='review')window.refreshChronicleWorkspace?.();
    }
    function applyLocalState(meta){
        applying=true;
        try{const update=()=>{applyRemote(meta.legacy);persistDoc(meta.doc,meta);};if(appStorage.batch)appStorage.batch(update);else update();}
        finally{applying=false;lastNotifiedRevision=revision?.();}
    }
    // 后台整理线程空闲 2.5 分钟后才回收：来回编辑时连续几次同步可以复用已经热起来的缓存（电脑内存充裕；手机仍是 30 秒）。
    const worker=window.CalendarSyncWorker?.create({idleMs:150000});
    window.calendarWebdav=null;
    function loadDoc(){if(typeof loadDiaryDoc==='function')return loadDiaryDoc();const raw=appStorage.getItem('syncDoc');if(raw)return JSON.parse(raw);const legacy=readLegacy();const doc=Model.docFromLegacy(legacy.tables,legacy.customTags,Date.now());appStorage.setItem('syncDoc',JSON.stringify(doc));return doc;}
    const statusText={deferred:T('稍后自动同步'),idle:T('待同步'),checking:T('正在检查'),downloading:T('正在接收'),merging:T('正在整理'),uploading:T('正在上传'),syncing:T('正在同步'),ok:T('已同步'),error:T('同步出错')};
    // 表格分页的一次性整理（Daily Routine → 主表格）、旧日记换成正文插图的新写法，都要基于最新数据：
    // 第一次同步成功后再做，以免手机或另一台电脑用旧的本地数据整理，把别处刚做的修改盖掉。
    let pagesMigrated=false;
    function migratePagesOnce(){if(pagesMigrated)return;pagesMigrated=true;Promise.resolve().then(()=>{try{window.migrateCalendarPages?.();}catch(error){console.error('表格分页整理失败，原数据保留',error);}try{window.convertOldDiaryImages?.();}catch(error){console.error('旧日记换新写法失败，原数据保留',error);}});}
    function renderStatus(status){
        if(status.state==='ok')migratePagesOnce();
        window.ChronicleSyncOverview?.update('calendar',status);
        const badge=document.getElementById('syncStatus');if(!badge)return;
        const passive=status.state==='checking'&&lastStatus==='ok',state=passive?'ok':status.state;
        if(status.state!=='checking')lastStatus=status.state;
        const active=['downloading','merging','uploading','syncing'].includes(state),text=(state==='error'?'⚠':active?'↻':'●')+' '+(statusText[state]||state),className='sync-status '+(state==='ok'?'ok':state==='error'?'error':active?'syncing':'idle');
        if(badge.textContent!==text)badge.textContent=text;if(badge.className!==className)badge.className=className;
        let title=T('坚果云 · {state}',{state:statusText[status.state]||status.state});if(status.lastCheckAt||status.lastSyncAt)title+='\n'+T('最近检查：{time}',{time:clock(status.lastCheckAt||status.lastSyncAt)});if(status.lastError)title+='\n'+status.lastError;if(Policy)title+='\n'+Policy.describe(config);badge.title=title;
        const previousFailure=status.state!=='error'&&status.lastFailure?.message?T('上次失败（{time}）：{message}',{time:clock(status.lastFailure.at),message:status.lastFailure.message}):'';
        if(previousFailure)badge.title+='\n'+previousFailure;
        const detail=document.getElementById('syncOperationStatus');if(detail)detail.textContent=(status.state==='ok'?T('已是最新'):status.state==='error'?status.lastError||T('同步失败'):statusText[status.state]||'')+(previousFailure?T('；')+previousFailure:'');
        const transferred=window.CalendarSyncTransfer?.describe(status.lastTransfer)||'';if(transferred){badge.title+='\n'+transferred;if(detail)detail.textContent+=T('；')+transferred;}
        if(detail&&status.maintenance?.state==='deferred')detail.textContent+=T('；')+T('更改已同步，历史文件整理稍后重试');
    }
    function createEngine(){
      const client=WebDAV.create({transport:WebDAV.createNodeTransport(window.require,{dataDir:dir}),baseUrl:config.baseUrl,username:config.username,password:config.password,folder:config.folder});
      window.calendarWebdav=client;
      return Engine.create({incremental:true,remoteCache:window.ChronicleSyncCache?.create({...config,deviceId:deviceId()}),webdav:client,deviceId:deviceId(),activeInterval:config.activeInterval||30000,idleInterval:config.idleInterval||180000,pushDebounceMs:config.pushDebounceMs||5000,
        initialLocalChangeTimestamp:Number(appStorage.getItem('pendingSyncTimestamp'))||0,initialLegacyChanges:JSON.parse(appStorage.getItem('pendingLegacyChanges')||'[]'),
        onLocalChangeTimestamp:(stamp,pending={})=>{const save=()=>{appStorage.setItem('pendingSyncTimestamp',String(stamp));appStorage.setItem('pendingLegacyChanges',JSON.stringify(pending.legacyChanges||[]));};if(appStorage.batch)appStorage.batch(save);else save();},
        ...(revision?{getLocalRevision:revision}:{}),...(worker?{reconcileAsync:request=>worker.reconcile(request),foldCloudAsync:request=>worker.foldCloud(request),verifyPublicationAsync:request=>worker.verifyPublication(request),checkpointAsync:request=>worker.checkpoint(request)}:{}),loadLocalDoc:loadDoc,saveLocalDoc:persistDoc,readLegacy,writeLegacy:applyRemote,applyLocalState,onStatus:renderStatus,log:message=>console.log('[同步]',message)});
    }
    function signal(){if(applying)return;const next=revision?.();if(revision&&next===lastNotifiedRevision)return;lastNotifiedRevision=next;engine?.notifyLocalChange();}
    for(const name of['saveTables','saveData','saveCustomTags']){const original=window[name];if(typeof original==='function')window[name]=function(){const value=original.apply(this,arguments);signal();return value;};}
    window.addEventListener('focus',()=>engine?.setMode('active'));
    window.addEventListener('blur',()=>engine?.setMode('idle'));
    document.addEventListener('visibilitychange',()=>engine?.setMode(document.hidden?'idle':'active'));
    window.addEventListener('online',()=>engine?.requestProbe?.('online'));
    ipcRenderer.on('sync-after-resume',()=>engine?.requestProbe?.('resume'));
    ipcRenderer.on('cloud-sync-enabled-changed',()=>reload().catch(()=>{}));
    window.addEventListener('beforeunload',()=>{engine?.stop();worker?.dispose();});
    window.syncNow=()=>engine?engine.syncNow():Promise.resolve(false);
    const preset=document.getElementById('syncPreset'),summary=document.getElementById('syncPolicySummary');
    function showPolicy(){if(preset)preset.value=config.syncPreset||'custom';if(summary&&Policy)summary.textContent=Policy.describe(config);}
    if(preset&&Policy)preset.onchange=()=>{if(!Object.hasOwn(Policy.PRESETS,preset.value))return;config=Policy.select(config,preset.value);persistConfig(config);engine?.setPolicy?.(config);showPolicy();};
    let reloading=null;
    async function reload(){
        if(reloading)return reloading;
        reloading=(async()=>{
            const previous=engine;engine=null;window.calendarSyncEngine=null;window.calendarWebdav=null;
            if(previous){previous.stop();await previous.flushLocal?.();}
            readConfig();showPolicy();
            // Independent memo replicas share this connection, but never the
            // calendar document. Cancel an old-account cycle immediately.
            window.ChronicleMemoAdapter?.refreshSync?.().catch(()=>{});
            const enabled=ipcRenderer.sendSync('get-cloud-sync-enabled')&&config.enabled&&config.username&&config.password;
            window.ChronicleSyncOverview?.configure({...config,enabled:Boolean(enabled)});
            // 同步到坚果云以外的 WebDAV 服务时，界面文字不再写“坚果云”。
            const Plan=window.ChronicleSyncPlan,jianguoyun=!Plan||typeof Plan.appliesTo!=='function'||Plan.appliesTo(config.baseUrl);
            const operationTitle=document.getElementById('syncOperationTitle');if(operationTitle)operationTitle.textContent=jianguoyun?T('坚果云同步'):T('同步');
            if(preset)preset.disabled=false;
            if(!enabled){
                const badge=document.getElementById('syncStatus');if(badge){badge.textContent='● '+T('本地数据');badge.className='sync-status idle';badge.title=jianguoyun?T('可在菜单 → 同步中设置坚果云连接'):T('可在菜单 → 同步中设置同步连接');}
                const detail=document.getElementById('syncOperationStatus');if(detail)detail.textContent=config.username?T('自动同步已关闭'):jianguoyun?T('请先填写坚果云连接设置'):T('请先填写同步连接设置');
                migratePagesOnce();
                return false;
            }
            lastStatus='idle';lastSections=null;engine=createEngine();window.calendarSyncEngine=engine;
            engine.setMode(document.hasFocus()?'active':'idle');engine.start().catch(()=>{});
            return true;
        })();
        try{return await reloading;}finally{reloading=null;}
    }
    window.ChronicleDesktopSync={reload};
    reload().catch(()=>{const detail=document.getElementById('syncOperationStatus');if(detail)detail.textContent=T('同步重载失败，请重新打开岁时。');});
})();
