(function(root,factory){const api=factory(typeof module==='object'&&module.exports?require('./sync-blob-cache'):root.ChronicleSyncBlobs);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleMemoStore=api;})(typeof globalThis!=='undefined'?globalThis:this,function(Blobs){
    'use strict';
    const T=(text,params,context)=>(globalThis.ChronicleI18n||require('./i18n.js')).t(text,params,context);
    const clone=value=>JSON.parse(JSON.stringify(value));
    const safeId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(value)&&!['__proto__','constructor','prototype'].includes(value);
    function create(options){
        const files=options.files,Model=options.Model,hash=options.hash;
        if(!files||!Model||typeof hash!=='function')throw new Error(T('备忘录存储组件不完整'));
        let ready,doc,identity,sync={},serial=Promise.resolve(),recovery=false;
        const blobCache=Blobs.createStore(files);
        const slots=new Map(),drafts=new Map();
        const queue=fn=>{const result=serial.then(fn);serial=result.catch(()=>{});return result;};
        function keyId(id){if(!safeId(id))throw new Error(T('备忘录编号无效'));return id;}
        async function load(key){
            const records=[];let bad=false;
            for(const slot of [0,1]){
                const raw=await files.read(key+'.'+slot+'.json');if(raw===null||raw===undefined)continue;
                try{const item=JSON.parse(raw);if(item.version!==1||!Number.isSafeInteger(item.sequence)||item.sequence<1||typeof item.payload!=='string'||item.hash!==await hash(item.payload))throw new Error('invalid');records.push({...item,slot,value:JSON.parse(item.payload)});}catch(_){bad=true;}
            }
            if(!records.length){if(bad)throw new Error(T('备忘录文件校验失败，原文件已保留，请从备份恢复'));return null;}
            records.sort((a,b)=>b.sequence-a.sequence);const value=records[0];slots.set(key,{slot:value.slot,sequence:value.sequence});
            if(bad)recovery=true;return value.value;
        }
        async function write(key,value){
            const prior=slots.get(key)||{slot:1,sequence:0},payload=JSON.stringify(value),slot=1-prior.slot;
            const envelope={version:1,sequence:prior.sequence+1,hash:await hash(payload),payload};
            // Alternate slots: the last acknowledged copy survives a truncated or
            // interrupted write. Desktop file adapters additionally fsync+rename.
            await files.write(key+'.'+slot+'.json',JSON.stringify(envelope));
            slots.set(key,{slot,sequence:envelope.sequence});
        }
        function init(){if(!ready)ready=(async()=>{
            identity=await load('identity');
            if(!identity){identity={deviceId:options.deviceId||'memo-'+options.randomId()};if(!safeId(identity.deviceId))throw new Error(T('备忘录设备号无效'));await write('identity',identity);}
            if(!safeId(identity.deviceId))throw new Error(T('备忘录设备号无效'));
            doc=Model.createDocument();
            const keys=new Set((await files.list()).map(name=>name.replace(/\.[01]\.json$/,'')).filter(key=>/^note-[A-Za-z0-9_-]{1,160}$/.test(key)));
            for(const key of keys){const id=keyId(key.slice(5)),note=await load(key);if(note)doc.notes[id]=note;}
            // 彻底删除的记录先于清空正文文件写入；即使中途断电，规范化也会把已删除的备忘录过滤掉。
            doc.purged=await load('purged')||{};
            // 手动排序的位置表（灵活排序），单独一个文件；调整顺序只改写这一个小文件。
            doc.order=await load('order')||{};
            doc=Model.normalizeDocument(doc);sync=await load('sync')||{};
            const draftKeys=new Set((await files.list()).map(name=>name.replace(/\.[01]\.json$/,'')).filter(key=>/^draft-[A-Za-z0-9_-]{1,160}$/.test(key)));
            for(const key of draftKeys){const id=keyId(key.slice(6)),draft=await load(key);if(draft&&draft.id===id)drafts.set(draft.id,draft);}
        })();return ready;}
        async function persist(next){
            next=Model.normalizeDocument(next);
            const removed=Object.keys(doc.notes).filter(id=>!next.notes[id]);
            // 只有彻底删除（purged 里有记录）才允许移除备忘录；其余情况仍拒绝，保护原文。
            for(const id of removed)if(!next.purged?.[id])throw new Error(T('备忘录版本不可直接移除，请使用废纸篓'));
            if(JSON.stringify(next.purged||{})!==JSON.stringify(doc.purged||{}))await write('purged',next.purged||{});
            if(JSON.stringify(next.order||{})!==JSON.stringify(doc.order||{}))await write('order',next.order||{});
            // 两个槽位都写成空，旧槽位里也不留正文。
            for(const id of removed){keyId(id);await write('note-'+id,null);await write('note-'+id,null);}
            // Each note has its own file. Typing never rewrites another note, the
            // diary database, or the synchronization metadata.
            for(const [id,note] of Object.entries(next.notes)){
                keyId(id);if(JSON.stringify(note)!==JSON.stringify(doc.notes[id])){await write('note-'+id,note);doc.notes[id]=clone(note);}
            }
            doc=next;return clone(doc);
        }
        const api={
            init:()=>queue(init),
            get deviceId(){return identity?.deviceId||options.deviceId||'';},
            read:()=>queue(async()=>{await init();return clone(doc);}),
            mutate:fn=>queue(async()=>{await init();return persist(await fn(clone(doc),identity.deviceId));}),
            merge:value=>queue(async()=>{await init();return persist(Model.mergeDocuments(doc,value));}),
            readSyncBlob:key=>queue(async()=>{await init();return blobCache.readSyncBlob(key);}),
            writeSyncBlob:(key,text)=>queue(async()=>{await init();await blobCache.writeSyncBlob(key,text);}),
            getSyncState:()=>queue(async()=>{await init();return clone(sync);}),
            setSyncState:value=>queue(async()=>{await init();const next=clone(value);await write('sync',next);sync=next;}),
            saveDraft:value=>queue(async()=>{await init();keyId(value?.id);if(typeof value.body!=='string'||typeof value.title!=='string'||!Number.isFinite(value.savedAt))throw new Error(T('草稿格式无效'));const prior=drafts.get(value.id);if(prior&&prior.savedAt>value.savedAt)return clone(prior);const next=clone(value);await write('draft-'+value.id,next);drafts.set(value.id,next);return clone(next);}),
            getDraft:id=>queue(async()=>{await init();return clone(drafts.get(keyId(id))||null);}),
            listDrafts:()=>queue(async()=>{await init();return [...drafts.values()].map(clone);}),
            clearDraft:value=>queue(async()=>{await init();const id=keyId(value?.id),prior=drafts.get(id);if(!prior||prior.savedAt!==value.savedAt)return false;await write('draft-'+id,null);drafts.delete(id);return true;}),
            status:()=>queue(async()=>{await init();return{recovered:recovery,deviceId:identity.deviceId};}),
            whenIdle:()=>serial
        };return api;
    }
    return{create,safeId};
});
