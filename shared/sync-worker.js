/* Runs only CPU-heavy reconciliation; never fetches or writes user files. */
// 界面语言（报错文字用）：文件缺失时照常整理，只是报错保持中文。
try{importScripts('i18n.js');}catch(_){}
try{importScripts('i18n-en.js');}catch(_){}
importScripts('diary-import-source.js','diary-native.js','calendar-journal.js','calendar-native.js', 'sync-plan.js', 'sync-model.js','sync-delta.js','sync-engine.js');
// 这个线程里的文档都是线程独有的副本，可以启用“记住上一次见过的记录”的缓存（见 sync-model.js）。
if(typeof CalendarSyncEngine.enablePrivateCaches==='function')CalendarSyncEngine.enablePrivateCaches();
// 结果里有几段十几 MB 的文本经常是重复的：云端基线没变时与请求里送来的一模一样，发布后的云端基线就是这次的文档文本。
// 重复的部分不再传回去（界面那边自己有），只打个记号，由 sync-worker-client.js 还原。
function slim(operation,request,result){
 if(operation!=='reconcileDocs'||!result||typeof result!=='object')return result;
 const out=Object.assign({},result),same={};
 if(typeof result.cloudSerialized==='string'&&request&&result.cloudSerialized===request.cloudBase){out.cloudSerialized=null;same.cloudBase=true;}
 if(result.publication&&typeof result.publication.targetCloud==='string'&&result.publication.targetCloud===result.serializedDoc){out.publication=Object.assign({},result.publication,{targetCloud:null});same.targetCloud=true;}
 if(same.cloudBase||same.targetCloud)out.__same=same;
 return out;
}
let queue=Promise.resolve();
self.onmessage=event=>{const request=event.data;queue=queue.then(async()=>{const lang=self.ChronicleI18n,T=text=>lang?lang.t(text):text;try{if(lang&&typeof request.language==='string')lang.setLanguage(request.language);const operation=request.operation||'reconcileDocs';if(!['reconcileDocs','foldCloud','verifyPublication','checkpoint'].includes(operation))throw new Error(T('同步后台操作无效'));const result=await CalendarSyncEngine[operation](request.request);self.postMessage({id:request.id,result:slim(operation,request.request,result)});}catch(error){self.postMessage({id:request.id,error:String(error?.message||T('同步合并失败')),remoteFileName:error?.remoteFileName||null});}});};
