(function(root,factory){const api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;else root.ChronicleMemoAdapter=api.create();})(typeof globalThis!=='undefined'?globalThis:this,function(root){
    'use strict';
    // 手机页面里由 i18n.js 先行载入；Node 测试直接 require 本文件时退回仓库里的 shared/i18n.js。
    const T=(text,params,context)=>(globalThis.ChronicleI18n||require('../../../shared/i18n.js')).t(text,params,context);
    const FOLDER='chronicle-memos-v1',MAX=64*1024*1024;
    const missing=error=>/not exist|not found|ENOENT/i.test(String(error?.message||error?.code||error));
    function createFileStorage(options={}){
        const fs=options.filesystem;
        if(fs){let ready;
            const folder=()=>ready||(ready=fs.mkdir({path:FOLDER,directory:'DATA',recursive:true}).catch(()=>fs.stat({path:FOLDER,directory:'DATA'})));
            const path=name=>{if(!/^[A-Za-z0-9_.-]{1,180}$/.test(name)||name.includes('..'))throw new Error(T('备忘录文件名无效'));return FOLDER+'/'+name;};
            return{
                async read(name){await folder();try{const value=await fs.readFile({path:path(name),directory:'DATA',encoding:'utf8'}),text=typeof value.data==='string'?value.data:await value.data.text();if(text.length>MAX)throw new Error(T('备忘录文件过大，原文件已保留'));return text;}catch(error){if(missing(error))return null;throw error;}},
                async remove(name){if(!/^cloud-[a-f0-9]{64}\.json$/.test(name))throw new Error(T('无效缓存路径'));await fs.deleteFile({path:path(name),directory:'DATA'}).catch(error=>{if(!missing(error))throw error;});},
                async list(){await folder();const value=await fs.readdir({path:FOLDER,directory:'DATA'});return value.files.map(item=>typeof item==='string'?item:item.name);},
                async write(name,data){await folder();if(data.length>MAX)throw new Error(T('备忘录文件过大，原文件已保留'));await fs.writeFile({path:path(name),directory:'DATA',encoding:'utf8',data});}
            };
        }
        const idb=options.indexedDB||root.indexedDB;let ready;
        function database(){if(!idb)return Promise.reject(new Error(T('此环境不支持本地备忘录存储')));if(!ready)ready=new Promise((resolve,reject)=>{const req=idb.open(FOLDER,1);req.onupgradeneeded=()=>req.result.createObjectStore('files');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});return ready;}
        async function txn(mode,action){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('files',mode),req=action(tx.objectStore('files'));tx.oncomplete=()=>resolve(req.result??null);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}
        return{remove:name=>txn('readwrite',store=>store.delete(name)),read:name=>txn('readonly',store=>store.get(name)),write:(name,data)=>txn('readwrite',store=>store.put(data,name)),list:()=>txn('readonly',store=>store.getAllKeys())};
    }
    function create(options={}){
        const Model=options.Model||root.ChronicleMemoModel,Store=options.Store||root.ChronicleMemoStore,Service=options.Service||root.ChronicleMemoService,Sync=options.Sync||root.ChronicleMemoSync;
        const cap=options.capacitor||root.Capacitor,crypto=options.crypto||root.crypto;
        const store=options.store||Store.create({Model,files:options.files||createFileStorage({filesystem:options.filesystem||cap?.Plugins?.Filesystem,indexedDB:options.indexedDB}),
            hash:async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),value=>value.toString(16).padStart(2,'0')).join(''),randomId:()=>crypto.randomUUID()});
        const service=Service.create({Model,store,Sync,autoStart:options.autoStart,getConfig:options.getConfig||(()=>root.MobileChronicle?.getUsageSyncConfig?.()||{enabled:false}),
            transport:options.transport||(request=>root.MobileChronicle?.usageTransport?.(request)||Promise.reject(new Error(T('同步连接尚未准备好')))),allowHttpForTests:options.allowHttpForTests,
            onUpdate:value=>root.dispatchEvent?.(new root.CustomEvent('chronicle-memo-updated',{detail:value}))});
        async function download(args){
            const data=await service.exportPayload(args),plugin=options.documentPlugin||cap?.Plugins?.JournalContext;
            if(plugin){const bytes=new TextEncoder().encode(data.text);let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
                const result=await plugin.saveDocument({name:data.name,mime:data.mime,base64:root.btoa(binary)});
                if(result.status==='cancelled')return{status:'canceled'};if(result.status!=='ok')throw new Error(T('备忘录导出未成功，请重试'));return{status:'saved'};
            }
            const url=URL.createObjectURL(new Blob([data.text],{type:data.mime})),link=root.document.createElement('a');link.href=url;link.download=data.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return{status:'saved'};
        }
        const adapter={...service,exportDocument:args=>download(args),exportAll:()=>download({}),
            importBackup:()=>new Promise((resolve,reject)=>{
                const input=root.document.createElement('input');input.type='file';input.accept='.json,application/json';input.hidden=true;root.document.body.append(input);
                const cleanup=()=>input.remove();input.oncancel=()=>{cleanup();resolve({status:'canceled'});};
                input.onchange=async()=>{try{const file=input.files?.[0];if(!file){resolve({status:'canceled'});return;}if(file.size>MAX)throw new Error(T('备忘录备份超过 64 MB，未导入'));resolve(await service.importPayload(await file.text()));}catch(error){reject(error);}finally{cleanup();}};input.click();
            })
        };
        if(options.autoStart!==false){service.start().catch(()=>{});root.document?.addEventListener('visibilitychange',()=>{if(!root.document.hidden)service.syncNow().catch(()=>{});});
            cap?.Plugins?.App?.addListener('appStateChange',state=>{if(state.isActive)service.syncNow().catch(()=>{});});}
        return adapter;
    }
    return{create,createFileStorage};
});
