/* Shared settings for desktop and Android. Intervals govern metadata probes. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.CalendarSyncPolicy=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    const T=(text,params,context)=>{let lib=globalThis.ChronicleI18n;if(!lib&&typeof require==='function'){try{lib=require('./i18n.js');}catch(_){lib=null;}}return lib?lib.t(text,params,context):String(text).replace(/\{(\w+)(?:\|\w+)?\}/g,(whole,name)=>params&&Object.prototype.hasOwnProperty.call(params,name)?String(params[name]??''):whole);};
    const VERSION=1;
    const PRESETS={balanced:{label:T('均衡'),activeInterval:30000,idleInterval:180000,pushDebounceMs:5000},responsive:{label:T('较及时'),activeInterval:15000,idleInterval:90000,pushDebounceMs:3000},quiet:{label:T('省电'),activeInterval:90000,idleInterval:600000,pushDebounceMs:8000}};
    function positive(value,fallback){const n=Number(value);return Number.isFinite(n)&&n>0?n:fallback;}
    function normalize(input={}){
        const result={...input};
        if(Number(input.syncPolicyVersion)>=VERSION&&Object.hasOwn(PRESETS,input.syncPreset))return select(result,input.syncPreset);
        const active=positive(input.activeInterval,30000),idle=positive(input.idleInterval,180000);
        const legacy=(active===8000&&idle===60000)||(active===15000&&idle===90000)||(!input.activeInterval&&!input.idleInterval);
        if(Number(input.syncPolicyVersion)<VERSION||!input.syncPolicyVersion){
            if(legacy)return select(result,'balanced');
            result.activeInterval=Math.max(30000,active);result.idleInterval=Math.max(180000,idle);result.pushDebounceMs=Math.max(5000,positive(input.pushDebounceMs,5000));
        }else{result.activeInterval=active;result.idleInterval=idle;result.pushDebounceMs=positive(input.pushDebounceMs,5000);}
        result.syncPreset='custom';result.syncPolicyVersion=VERSION;return result;
    }
    function select(input,preset){if(!Object.hasOwn(PRESETS,preset))throw new Error('Unknown synchronization preset');const p=PRESETS[preset];return{...input,syncPreset:preset,syncPolicyVersion:VERSION,activeInterval:p.activeInterval,idleInterval:p.idleInterval,pushDebounceMs:p.pushDebounceMs};}
    function describe(input){const c=normalize(input),duration=ms=>ms<60000?T('{n}秒',{n:ms/1000}):T('{n}分钟',{n:ms/60000});return T('前台每{active}、后台每{idle}检查更新，刚有改动时会加查几次；本机修改约{push}后提交。',{active:duration(c.activeInterval),idle:duration(c.idleInterval),push:duration(c.pushDebounceMs)});}
    return{VERSION,PRESETS,normalize,select,describe};
});
