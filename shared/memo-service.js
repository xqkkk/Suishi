(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleMemoService=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    const T=(text,params,context)=>(globalThis.ChronicleI18n||require('./i18n.js')).t(text,params,context);
    const clone=value=>JSON.parse(JSON.stringify(value));
    function create(options){
        const Model=options.Model,Store=options.store,Sync=options.Sync,listeners=new Set();let started,engine,stopped=false,refreshing=null;
        const notify=value=>{for(const fn of listeners){try{fn(value||{type:'updated'});}catch(_){}}options.onUpdate?.(value||{type:'updated'});};
        function start(){if(!started)started=(async()=>{
            await Store.init();
            const syncStore={deviceId:Store.deviceId,read:Store.read,getSyncState:Store.getSyncState,setSyncState:Store.setSyncState,async merge(doc){const value=await Store.merge(doc);notify({type:'remote'});return value;}};
            engine=Sync.create({store:syncStore,getConfig:options.getConfig,transport:options.transport,onStatus:value=>notify({type:'sync',sync:value}),allowHttpForTests:options.allowHttpForTests===true});
            if(options.autoStart!==false&&!stopped)engine.start();
        })();return started;}
        // 彻底删除后，这些备忘录留在本机的未提交草稿也一并丢弃，不再出现在列表里。
        async function clearDrafts(ids){for(const id of ids){const draft=await Store.getDraft(id);if(draft)await Store.clearDraft({id,savedAt:draft.savedAt});}}
        async function mutate(action,patch){await start();const id=patch.id||Model.uid('memo_');
            const doc=await Store.mutate((doc,deviceId)=>{const opts={deviceId,now:(options.now||Date.now)(),baseRevision:patch.baseRevision};
                return action==='save'?Model.save(doc,{...patch,id},opts):action==='restoreRevision'?Model.restoreRevision(doc,id,patch.revisionId,opts):Model[action](doc,id,opts);
            });
            engine.markDirty();notify({type:'local',id});return Model.get(doc,id);
        }
        const api={
            start,
            async list(query){await start();return Model.list(await Store.read(),query);},
            async get(id){await start();return Model.get(await Store.read(),id);},
            async history(id){await start();return Model.history(await Store.read(),id);},
            save:patch=>mutate('save',patch),trash:patch=>mutate('trash',patch),restore:patch=>mutate('restore',patch),restoreRevision:patch=>mutate('restoreRevision',patch),
            // 彻底删除一条或清空回收站；只作用于回收站里的备忘录，并像其他修改一样同步出去。
            async purge(patch){await start();const ids=[].concat(patch?.ids||patch?.id||[]);if(!ids.length)return{status:'unchanged',count:0};
                await Store.mutate(doc=>Model.purge(doc,ids,{now:(options.now||Date.now)()}));await clearDrafts(ids);engine.markDirty();notify({type:'local',ids});return{status:'purged',count:ids.length};},
            async emptyTrash(){await start();let count=0;
                let ids=[];await Store.mutate(doc=>{ids=Model.list(doc,{deleted:true}).map(note=>note.id);count=ids.length;return ids.length?Model.purge(doc,ids,{now:(options.now||Date.now)()}):doc;});await clearDrafts(ids);
                if(count){engine.markDirty();notify({type:'local'});}return{status:count?'purged':'unchanged',count};},
            // 手动排序：只记位置（[{id,pos}]），不产生新版本；像其他修改一样同步到别的设备。
            async reorder(entries){await start();await Store.mutate((doc,deviceId)=>Model.reorder(doc,entries,{deviceId,now:(options.now||Date.now)()}));engine.markDirty();notify({type:'local',reorder:true});return{status:'ok'};},
            // 批量改分类或标签（改名、合并、删除）：一次排队写完，改动像普通保存一样同步；返回改了几条。
            // 写到一半失败时，已写好的几条照常同步，再做一次会把剩下的改完。
            async relabel(change){await start();let count=0,skipped=0;
                try{await Store.mutate((doc,deviceId)=>{const result=Model.relabel(doc,change,{deviceId,now:(options.now||Date.now)()});count=result.count;skipped=result.skipped;return result.doc;});}
                finally{if(count){engine.markDirty();notify({type:'local',relabel:true});}}
                return{status:count?'ok':'unchanged',count,skipped};},
            async saveDraft(value){await start();return Store.saveDraft(value);},
            async getDraft(id){await start();return Store.getDraft(id);},
            async listDrafts(){await start();return Store.listDrafts();},
            async clearDraft(value){await start();return Store.clearDraft(value);},
            async status(){await start();return{...await Store.status(),sync:engine.getStatus()};},
            async syncNow(){await start();return engine.syncNow();},
            async refreshSync(){
                await start();const config=await options.getConfig();
                // This signature exists only in memory while a refresh is active.
                // Never persist it or expose credentials through status/events.
                const key=JSON.stringify([config?.enabled,config?.baseUrl,config?.folder,config?.username,config?.password]);
                if(refreshing?.key===key)return refreshing.promise;
                const promise=(async()=>{await engine.stop();if(stopped)return{status:'canceled'};if(options.autoStart!==false)engine.start();return engine.syncNow();})();
                const current={key,promise};refreshing=current;
                try{return await promise;}finally{if(refreshing===current)refreshing=null;}
            },
            subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
            async exportPayload(args={}){
                await start();const doc=await Store.read(),format=args.format||'json';
                if(args.id){const note=Model.get(doc,args.id);if(!note)throw new Error(T('备忘录不存在'));
                    if(!['txt','md','json'].includes(format))throw new Error(T('导出格式无效'));
                    const name=(note.title.trim()||T('未命名备忘录')).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,100);
                    // TXT 导出把图片写成“[图片]”；Markdown 保留图片标记，原样导回时图片仍能显示。
                    if(format!=='json'){const images=typeof module==='object'&&module.exports?require('./memo-images'):globalThis.ChronicleMemoImages,body=format==='txt'&&images?images.strip(note.body):note.body;return{name:name+'.'+format,mime:format==='md'?'text/markdown':'text/plain',text:(note.title?note.title+'\n\n':'')+body};}
                    const single=Model.createDocument();single.notes[note.id]=doc.notes[note.id];
                    return{name:name+'.json',mime:'application/json',text:JSON.stringify({version:1,kind:'chronicle-memo-backup',exportedAt:Date.now(),document:single,drafts:(await Store.listDrafts()).filter(d=>d.id===args.id)},null,2)};
                }
                return{name:T('岁时-备忘录-{date}.json',{date:new Date().toISOString().slice(0,10)}),mime:'application/json',text:JSON.stringify({version:1,kind:'chronicle-memo-backup',exportedAt:Date.now(),document:doc,drafts:await Store.listDrafts()},null,2)};
            },
            async importPayload(input){await start();const value=typeof input==='string'?JSON.parse(input):input;let doc,drafts=[];
                if(value?.kind==='chronicle-memo-backup'&&value.version===1){doc=Model.normalizeDocument(value.document);if(!Array.isArray(value.drafts||[]))throw new Error(T('备忘录草稿备份无效'));drafts=value.drafts||[];}
                else doc=Model.normalizeDocument(value);
                // Validate all drafts before changing durable files. Existing local
                // drafts are never replaced: differing restored drafts get a new id.
                for(const draft of drafts)if(!Model.safeId(draft?.id)||typeof draft.title!=='string'||typeof draft.body!=='string'||!Number.isFinite(draft.savedAt))throw new Error(T('备忘录草稿备份无效'));
                await Store.merge(doc);for(const draft of drafts){const prior=await Store.getDraft(draft.id);if(prior&&JSON.stringify(prior)===JSON.stringify(draft))continue;await Store.saveDraft({...clone(draft),id:prior?Model.uid('memo_'):draft.id});}
                engine.markDirty();notify({type:'import'});return{status:'imported',count:Object.keys(doc.notes).length};
            },
            async stop(){stopped=true;if(started)await started;await engine?.stop();await Store.whenIdle();},
            whenIdle:()=>Store.whenIdle()
        };return api;
    }
    return{create};
});
