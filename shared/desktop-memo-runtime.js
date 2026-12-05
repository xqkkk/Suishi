'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const Store=require('./desktop-memo-store'),Model=require('./memo-model'),Sync=require('./memo-sync'),Service=require('./memo-service'),WebDAV=require('./webdav-client');
const {writeAtomic}=require('./export-backup');
const I18n=require('./i18n.js');const T=(...a)=>I18n.t(...a);
function create(options){
    const store=options.store||Store.create({dataDir:options.dataDir});
    return Service.create({store,Model,Sync,autoStart:options.testMode?false:options.autoStart,
        transport:options.transport||WebDAV.createNodeTransport(require,{dataDir:options.dataDir}),
        getConfig:options.getConfig||(async()=>{if(options.testMode||options.cloudEnabled?.()===false)return{enabled:false};try{return JSON.parse(await fs.readFile(path.join(options.dataDir,'sync-config.json'),'utf8'));}catch(error){if(error.code==='ENOENT')return{enabled:false};throw new Error(T('无法读取同步设置，请检查菜单中的同步配置'));}}),
        onUpdate:options.onUpdate||(value=>{const win=options.getWindow?.();if(win&&!win.isDestroyed())win.webContents.send('memo-updated',value||{type:'updated'});})
    });
}
function register(options){
    const runtime=create(options),ipcMain=options.ipcMain||options.electron?.ipcMain,dialog=options.dialog||options.electron?.dialog;
    const withDialog=options.withDialog||(fn=>fn());
    const guard=action=>async(event,args)=>{const win=options.getWindow();if(!win||win.isDestroyed()||event.sender!==win.webContents)throw new Error(T('备忘录窗口无效'));return action(args);};
    for(const method of ['list','get','save','trash','restore','history','restoreRevision','purge','emptyTrash','reorder','relabel','saveDraft','getDraft','listDrafts','clearDraft','status','syncNow','refreshSync'])ipcMain.handle('memo-'+method,guard(args=>runtime[method](args)));
    ipcMain.handle('memo-exportDocument',guard(async(args={})=>withDialog(async()=>{
        const data=await runtime.exportPayload(args),extension=path.extname(data.name).slice(1);
        const choice=await dialog.showSaveDialog(options.getWindow(),{title:args.id?T('导出备忘录'):T('备份全部备忘录'),defaultPath:path.join(options.downloadsDir||options.electron?.app.getPath('downloads')||options.dataDir,data.name),filters:[{name:extension==='json'?T('岁时备忘录备份'):extension.toUpperCase(),extensions:[extension]}],properties:['createDirectory','showOverwriteConfirmation']});
        if(choice.canceled||!choice.filePath)return{status:'canceled'};await writeAtomic(choice.filePath,data.text);return{status:'saved',filePath:choice.filePath};
    })));
    ipcMain.handle('memo-importBackup',guard(async()=>withDialog(async()=>{
        const choice=await dialog.showOpenDialog(options.getWindow(),{title:T('导入岁时备忘录备份'),filters:[{name:T('岁时备忘录备份'),extensions:['json']}],properties:['openFile']});
        if(choice.canceled||!choice.filePaths?.[0])return{status:'canceled'};
        const file=choice.filePaths[0];if((await fs.stat(file)).size>64*1024*1024)throw new Error(T('备忘录备份超过 64 MB，未导入'));return runtime.importPayload(await fs.readFile(file,'utf8'));
    })));
    return runtime;
}
module.exports={create,register};
