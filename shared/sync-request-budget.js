/* Account-wide local request admission. No URL, username or password is persisted. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleRequestBudget=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    const T=(text,params,context)=>{let lib=globalThis.ChronicleI18n;if(!lib&&typeof require==='function'){try{lib=require('./i18n.js');}catch(_){lib=null;}}return lib?lib.t(text,params,context):String(text).replace(/\{(\w+)(?:\|\w+)?\}/g,(whole,name)=>params&&Object.prototype.hasOwnProperty.call(params,name)?String(params[name]??''):whole);};
    const WINDOW_MS=30*60000,LIMIT=180,SPACING_MS=600;
    // 定时检查（目录列表请求）最多占用 POLL_LIMIT 个名额，其余留给真正的上传和下载：
    // 检查把额度用到这个数就先停，保存后的上传、打开应用后的下载不会被检查挤到“等几分钟”。
    const POLL_LIMIT=130;
    function header(headers,key){return String(Object.entries(headers||{}).find(([name])=>name.toLowerCase()===key.toLowerCase())?.[1]||'');}
    function retryTime(headers,now){const raw=header(headers,'retry-after').trim();if(!raw)return 0;if(/^\d+$/.test(raw))return now+Math.max(1000,Math.min(86400000,Number(raw)*1000));const date=Date.parse(raw),server=Date.parse(header(headers,'date'));return Number.isFinite(date)?now+Math.max(1000,Math.min(86400000,date-(Number.isFinite(server)?server:now))):0;}
    function normalize(value,now){const state=value&&typeof value==='object'?value:{};return{requests:(Array.isArray(state.requests)?state.requests:[]).filter(at=>Number.isFinite(at)&&at>now-WINDOW_MS&&at<=now+WINDOW_MS).slice(-LIMIT),nextAt:Math.min(Number(state.nextAt)||0,now+SPACING_MS),blockedUntil:Math.min(Number(state.blockedUntil)||0,now+86400000),strikes:Math.min(8,Math.max(0,Number(state.strikes)||0)),reason:String(state.reason||''),httpStatus:Number(state.httpStatus)||0};}
    function admission(state,now,limited=true,poll=false){if(state.blockedUntil>now)return{deferred:true,retryAt:state.blockedUntil,reason:state.reason,httpStatus:state.httpStatus};if(limited&&state.requests.length>=LIMIT)return{deferred:true,retryAt:state.requests[0]+WINDOW_MS+1000,reason:'request-budget',httpStatus:0};if(limited&&poll&&state.requests.length>=POLL_LIMIT)return{deferred:true,retryAt:state.requests[state.requests.length-POLL_LIMIT]+WINDOW_MS+1000,reason:'request-budget',httpStatus:0,poll:true};return{waitMs:limited?Math.max(0,state.nextAt-now):0};}
    const isPoll=method=>String(method||'').toUpperCase()==='PROPFIND';
    function reserve(state,now,limited=true){if(limited)state.requests.push(now);state.nextAt=now+(limited?SPACING_MS:0);return state;}
    function observe(state,status,headers,now){if(status===429||status===503){state.strikes++;state.reason=status===429?'rate-limit':'service-busy';state.httpStatus=status;const delay=Math.min(WINDOW_MS,(status===429?300000:60000)*2**Math.min(5,state.strikes-1));state.blockedUntil=retryTime(headers,now)||now+delay;return{deferred:true,retryAt:state.blockedUntil,reason:state.reason,httpStatus:status};}if(status>=200&&status<300){state.strikes=0;state.blockedUntil=0;state.reason='';state.httpStatus=0;}return null;}
    function message(value,now=Date.now()){const minutes=Math.max(1,Math.ceil((Number(value.retryAt)-now)/60000));if(value.reason==='rate-limit')return T('同步请求较多，约 {n} 分钟后自动继续',{n:minutes});if(value.reason==='service-busy')return T('同步服务暂忙，约 {n} 分钟后自动继续',{n:minutes});if(value.reason==='request-budget')return T('本机内容已保留，约 {n} 分钟后继续下一批同步',{n:minutes});return T('正在分批同步，稍后自动继续');}
    function deferred(value,now=Date.now()){const error=new Error(value.message||message(value,now));return Object.assign(error,value,{deferred:true,rateLimited:value.reason==='rate-limit',retryAt:Math.max(now+1000,Number(value.retryAt)||now+30000)});}
    function responseError(status,headers,now=Date.now()){return deferred(observe(normalize({},now),Number(status),headers,now),now);}
    function createNodeGate(nodeRequire,options={}){
        const fs=nodeRequire('fs/promises'),path=nodeRequire('path'),crypto=nodeRequire('crypto'),now=options.now||Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const folder=path.join(options.dataDir,'sync-request-v1');let ready;
        return async function(request,perform){
            const url=new URL(request.url),limited=options.forceBudget===true||/(^|\.)jianguoyun\.com$/i.test(url.hostname);
            const key=crypto.createHash('sha256').update(url.origin+'\0'+String(request.trafficUsername||'')).digest('hex'),file=path.join(folder,key+'.json'),lock=file+'.lock';
            await(ready ||= fs.mkdir(folder,{recursive:true,mode:0o700}));let handle;
            // The renderer and main process share a small lock, including the
            // socket flight, so calendar/memo/usage cannot burst independently.
            for(;;){try{handle=await fs.open(lock,'wx',0o600);await handle.writeFile(String(process.pid));break;}catch(error){if(error.code!=='EEXIST')throw error;try{const stat=await fs.stat(lock);let alive=true;const pid=Number(await fs.readFile(lock,'utf8'));try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}if(!alive||Date.now()-stat.mtimeMs>180000){await fs.unlink(lock).catch(()=>{});continue;}}catch(_){}await sleep(80);}}
            const lease=setInterval(()=>fs.utimes(lock,new Date(),new Date()).catch(()=>{}),30000);lease.unref?.();
            async function save(state){const temp=file+'.pending-'+process.pid;try{await fs.writeFile(temp,JSON.stringify(state),{mode:0o600});await fs.rename(temp,file);}finally{await fs.unlink(temp).catch(()=>{});}}
            try{
                let raw;try{raw=JSON.parse(await fs.readFile(file,'utf8'));}catch(_){}let state=normalize(raw,now()),next=admission(state,now(),limited,isPoll(request.method));
                if(next.deferred)throw deferred(next,now());if(next.waitMs)await sleep(next.waitMs);
                state=normalize(state,now());reserve(state,now(),limited);await save(state);
                const result=await perform(),pause=observe(state,Number(result.status),result.headers,now());await save(state);if(pause)Object.assign(result,{retryAt:pause.retryAt});return result;
            }finally{clearInterval(lease);await handle.close().catch(()=>{});await fs.unlink(lock).catch(()=>{});}
        };
    }
    return{WINDOW_MS,LIMIT,POLL_LIMIT,SPACING_MS,isPoll,header,retryTime,normalize,admission,reserve,observe,message,deferred,responseError,createNodeGate};
});
