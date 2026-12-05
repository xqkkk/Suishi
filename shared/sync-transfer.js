/* Human-readable, confirmed upload sizes shared by every client. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.CalendarSyncTransfer=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    const T=(text,params,context)=>{let lib=globalThis.ChronicleI18n;if(!lib&&typeof require==='function'){try{lib=require('./i18n.js');}catch(_){lib=null;}}return lib?lib.t(text,params,context):String(text).replace(/\{(\w+)(?:\|\w+)?\}/g,(whole,name)=>params&&Object.prototype.hasOwnProperty.call(params,name)?String(params[name]??''):whole);};
    function bytes(value){
        if(!Number.isSafeInteger(value)||value<0)return '';
        if(value<1024)return value+' B';
        if(value<1024*1024)return (value/1024).toFixed(value<10240?1:0)+' KB';
        return (value/(1024*1024)).toFixed(1)+' MB';
    }
    function describe(transfer){
        if(!transfer||!Number.isFinite(transfer.verifiedAt)||transfer.verifiedAt<=0)return '';
        const size=bytes(transfer.bytes);if(!size)return '';
        const mode=transfer.kind==='checkpoint'?T('整理云端记录'):transfer.mode==='delta'?T('增量上传'):transfer.mode==='snapshot'?T('完整备份'):'';
        if(!mode)return '';
        const counted=transfer.mode==='delta'&&transfer.kind!=='checkpoint'&&Number.isSafeInteger(transfer.changeCount)&&transfer.changeCount>0;
        return counted?T('最近成功：{mode} {size} · {n} 项变更',{mode,size,n:transfer.changeCount}):T('最近成功：{mode} {size}',{mode,size});
    }
    return {bytes,describe};
});
