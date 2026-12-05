'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const Store=require('./memo-store'),Model=require('./memo-model');
const MAX_FILE_BYTES=64*1024*1024;
const I18n=require('./i18n.js');const T=(...a)=>I18n.t(...a);
function createFileStorage(dataDir){
    const dir=path.join(dataDir,'memos-v1');let ready;
    const init=()=>ready||(ready=fs.mkdir(dir,{recursive:true,mode:0o700}));
    const resolve=name=>{if(!/^[A-Za-z0-9_.-]{1,180}$/.test(name)||name.includes('..'))throw new Error(T('备忘录文件名无效'));return path.join(dir,name);};
    return{
        async read(name){await init();try{const file=resolve(name);if((await fs.stat(file)).size>MAX_FILE_BYTES)throw new Error(T('备忘录文件过大，原文件已保留'));return await fs.readFile(file,'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}},
        async remove(name){await init();if(!/^cloud-[a-f0-9]{64}\.json$/.test(name))throw new Error(T('无效缓存路径'));await fs.unlink(resolve(name)).catch(error=>{if(error.code!=='ENOENT')throw error;});},
        async list(){await init();return fs.readdir(dir);},
        async write(name,text){await init();if(Buffer.byteLength(text)>MAX_FILE_BYTES)throw new Error(T('备忘录文件过大，原文件已保留'));const target=resolve(name),temp=target+'.pending-'+crypto.randomUUID();let handle;
            try{handle=await fs.open(temp,'wx',0o600);await handle.writeFile(text,'utf8');await handle.sync();await handle.close();handle=null;await fs.rename(temp,target);
                // Windows does not permit opening directories through this API.
                // The payload itself was flushed before the atomic rename.
                if(process.platform!=='win32'){const directory=await fs.open(dir,'r');try{await directory.sync();}finally{await directory.close();}}
            }finally{if(handle)await handle.close().catch(()=>{});await fs.unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
        }
    };
}
function create(options){return Store.create({...options,Model:options.Model||Model,files:options.files||createFileStorage(options.dataDir),hash:async text=>crypto.createHash('sha256').update(text).digest('hex'),randomId:()=>crypto.randomUUID()});}
module.exports={create,createFileStorage};
