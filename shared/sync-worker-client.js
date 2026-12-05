/* Keep large sync merges off the UI thread; release the worker after idle. */
(function(root){
    'use strict';
    const T=(text,params,context)=>{let lib=globalThis.ChronicleI18n;if(!lib&&typeof require==='function'){try{lib=require('./i18n.js');}catch(_){lib=null;}}return lib?lib.t(text,params,context):String(text).replace(/\{(\w+)(?:\|\w+)?\}/g,(whole,name)=>params&&Object.prototype.hasOwnProperty.call(params,name)?String(params[name]??''):whole);};
    const scriptUrl=typeof document!=='undefined'?document.currentScript?.src:null;
    function create(options={}){
        let worker=null,sequence=0,idleTimer=null,closed=false;
        const jobs=new Map(),idleMs=options.idleMs??30000;
        const url=options.url||(scriptUrl?new URL('sync-worker.js',scriptUrl).href:null);
        // 后台线程没有传回的重复文本（见 sync-worker.js 的 slim）在这里补回去：结果与完整传回时一模一样。
        function restore(request,result){
            const same=result&&result.__same;if(!same)return result;
            delete result.__same;
            if(same.cloudBase)result.cloudSerialized=request.cloudBase;
            if(same.targetCloud&&result.publication)result.publication.targetCloud=result.serializedDoc;
            return result;
        }
        function release(){clearTimeout(idleTimer);idleTimer=null;if(worker)worker.terminate();worker=null;}
        function idle(){if(jobs.size)return;clearTimeout(idleTimer);idleTimer=setTimeout(release,idleMs);}
        function fail(error){for(const job of jobs.values())job.reject(error);jobs.clear();release();}
        function start(){if(worker)return;worker=new Worker(url);worker.onmessage=event=>{const job=jobs.get(event.data.id);if(!job)return;jobs.delete(event.data.id);if(event.data.error){const error=new Error(event.data.error);if(event.data.remoteFileName)error.remoteFileName=event.data.remoteFileName;job.reject(error);}else job.resolve(restore(job.request,event.data.result));idle();};worker.onerror=()=>fail(new Error(T('后台同步处理器失败，尚未覆盖本机数据')));}
        async function run(operation,request){if(closed)throw new Error(T('同步处理器已关闭'));if(!url||typeof Worker==='undefined')return root.CalendarSyncEngine[operation](request);clearTimeout(idleTimer);start();const id=++sequence;return new Promise((resolve,reject)=>{jobs.set(id,{resolve,reject,request});try{worker.postMessage({id,operation,request,language:globalThis.ChronicleI18n?.language});}catch(error){jobs.delete(id);reject(error);idle();}});}
        return{reconcile:request=>run('reconcileDocs',request),verifyPublication:request=>run('verifyPublication',request),checkpoint:request=>run('checkpoint',request),foldCloud:request=>run('foldCloud',request),dispose(){closed=true;fail(new Error(T('同步处理器已关闭')));},isRunning:()=>Boolean(worker),pending:()=>jobs.size};
    }
    root.CalendarSyncWorker={create};
})(typeof globalThis!=='undefined'?globalThis:this);
