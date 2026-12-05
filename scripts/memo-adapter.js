(function(){
    'use strict';
    const ipc=typeof require==='function'?require('electron').ipcRenderer:null;
    const call=(method,args)=>ipc?ipc.invoke('memo-'+method,args):Promise.reject(new Error(T('请从岁时桌面程序打开备忘录')));
    const adapter={};
    for(const method of ['list','get','save','trash','restore','history','restoreRevision','purge','emptyTrash','reorder','relabel','saveDraft','getDraft','listDrafts','clearDraft','status','syncNow','refreshSync','exportDocument','importBackup'])adapter[method]=args=>call(method,args);
    adapter.exportAll=()=>call('exportDocument',{});
    adapter.subscribe=fn=>{const listener=(_event,value)=>fn(value||{type:'updated'});ipc?.on('memo-updated',listener);return()=>ipc?.removeListener('memo-updated',listener);};
    window.ChronicleMemoAdapter=adapter;
    ipc?.on('memo-before-quit', async (_event, requestId) => {
        let saved = false;
        try { saved = await (window.ChronicleMemoWorkspace?.beforeLeave() ?? Promise.resolve(true)); }
        catch (_) { saved = false; }
        finally { ipc.send('memo-quit-ready', requestId, saved === true); }
    });
})();
