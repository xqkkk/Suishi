/* Immutable v2 sparse documents. Missing keys remain unknown, never deletion. */
(function(root,factory){let model=root&&root.CalendarSyncModel;if(!model&&typeof require==='function')model=require('./sync-model');const api=factory(model);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.CalendarSyncDelta=api;})(typeof globalThis!=='undefined'?globalThis:this,function(defaultModel){
 'use strict';
 const T=(text,params,context)=>{let lib=globalThis.ChronicleI18n;if(!lib&&typeof require==='function'){try{lib=require('./i18n.js');}catch(_){lib=null;}}return lib?lib.t(text,params,context):String(text).replace(/\{(\w+)(?:\|\w+)?\}/g,(whole,name)=>params&&Object.prototype.hasOwnProperty.call(params,name)?String(params[name]??''):whole);};
 const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),own=(v,k)=>Object.prototype.hasOwnProperty.call(v||{},k),copy=v=>JSON.parse(JSON.stringify(v));
 const put=(v,k,value)=>Object.defineProperty(v,k,{value,enumerable:true,writable:true,configurable:true});
 const clock=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:0;
 function equal(a,b){if(a===b)return true;if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>equal(v,b[i]));if(!object(a)||!object(b))return false;const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(k=>own(b,k)&&equal(a[k],b[k]));}
 // 后台线程里复用的记录是冻结的（见 sync-model.js 的 enablePrivateCaches），内容不会再变：每个对象完整检查一次，记下来，之后跳过。
 const frozenRecords=typeof globalThis!=='undefined'?globalThis.__chronicleFrozenRecords:null,validated=new WeakSet();
 function validate(value,depth=0,stack=new Set()){
  if(depth>100)throw new TypeError(T('同步变更层级过深，未上传'));if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return;
  if(frozenRecords&&typeof value==='object'&&frozenRecords.has(value)){if(validated.has(value))return;validateDeep(value,depth,stack);validated.add(value);return;}
  validateDeep(value,depth,stack);
 }
 function validateDeep(value,depth,stack){
  if(!value||typeof value!=='object'||Object.prototype.toString.call(value)!==(Array.isArray(value)?'[object Array]':'[object Object]'))throw new TypeError(T('同步变更必须是完整 JSON，未上传'));
  if(stack.has(value))throw new TypeError(T('同步变更存在循环引用，未上传'));stack.add(value);for(const key of Object.keys(value)){const descriptor=Object.getOwnPropertyDescriptor(value,key);if(!descriptor||!own(descriptor,'value'))throw new TypeError(T('同步变更不能含动态属性，未上传'));validate(descriptor.value,depth+1,stack);}stack.delete(value);
 }
 const ROOT_KEYS=['version','tables','tags','diary','usage','usageAnchor','calendarMetadata'],TABLE_KEYS=['name','order','updatedAt','archive','book','deleted','days','todos','dayTodos'],META_KEYS=['version','values','details','clocks','sources','updatedAt'];
 function opaqueChanges(base,latest){
  const paths=[],scan=(a,b,known,path)=>{for(const key of Object.keys(b||{}))if(!known.includes(key)&&!equal(a?.[key],b[key]))paths.push(path.concat(key));},rows=(a,b,known,path)=>{for(const[id,row]of Object.entries(b||{}))scan(a?.[id],row,known,path.concat(id));};
  const tagKeys=['order','updatedAt','deleted'],todoKeys=['text','notes','notesUpdatedAt','done','urgent','important','createdAt','order','updatedAt','deleted'];
  scan(base,latest,ROOT_KEYS,[]);scan(base?.diary,latest.diary,['entries','categories','tags','tagMerges'],['diary']);rows(base?.tags,latest.tags,tagKeys,['tags']);
  rows(base?.diary?.entries,latest.diary?.entries,['date','title','content','category','tags','images','mood','createdAt','updatedAt','deleted','details','detailsClocks','attachments'],['diary','entries']);rows(base?.diary?.categories,latest.diary?.categories,['name','color','order','updatedAt','deleted'],['diary','categories']);rows(base?.diary?.tags,latest.diary?.tags,tagKeys,['diary','tags']);rows(base?.diary?.tagMerges,latest.diary?.tagMerges,['target','updatedAt'],['diary','tagMerges']);rows(base?.usage,latest.usage,['days','updatedAt'],['usage']);scan(base?.usageAnchor,latest.usageAnchor,['date','updatedAt'],['usageAnchor']);
  for(const[id,table]of Object.entries(latest.tables||{})){const old=base?.tables?.[id],path=['tables',id];scan(old,table,TABLE_KEYS,path);scan(old?.archive,table.archive,['archived','updatedAt'],path.concat('archive'));scan(old?.book,table.book,['id','name','updatedAt'],path.concat('book'));rows(old?.days,table.days,['color','text','tags','updatedAt','deleted'],path.concat('days'));rows(old?.todos,table.todos,todoKeys,path.concat('todos'));for(const[date,items]of Object.entries(table.dayTodos||{}))rows(old?.dayTodos?.[date],items,todoKeys,path.concat('dayTodos',date));}
  for(const[id,dates]of Object.entries(latest.calendarMetadata||{}))for(const[date,record]of Object.entries(dates))scan(base?.calendarMetadata?.[id]?.[date],record,META_KEYS,['calendarMetadata',id,date]);return paths;
 }
 function stats(){return{tables:0,tableMetadata:0,days:0,todos:0,dayTodos:0,diaryEntries:0,diaryCategories:0,diaryTags:0,tagMerges:0,tags:0,usage:0,usageAnchor:0,calendarRecords:0,calendarValues:0,calendarSources:0,fullFallback:false};}
 function changedMap(base,latest,count){const out={};for(const[key,value]of Object.entries(latest||{}))if(!equal(base?.[key],value)){put(out,key,copy(value));count();}return out;}
 function sourceBucket(source){return JSON.stringify(Object.keys(source).filter(k=>k!=='importedAt').sort().map(k=>{const v=source[k],type=Array.isArray(v)?'array':v===null?'null':typeof v;return[k,type,typeof v==='string'?(v.length<=256?v:v.length):typeof v==='number'||typeof v==='boolean'?v:null];}));}
 function sameSource(a,b){const ak=Object.keys(a).filter(k=>k!=='importedAt'),bk=Object.keys(b).filter(k=>k!=='importedAt');return ak.length===bk.length&&ak.every(k=>own(b,k)&&equal(a[k],b[k]));}
 function sourceDelta(base,latest){
  const buckets=new Map();for(const source of base||[]){const key=sourceBucket(source);if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(source);}
  const out=[];for(const source of latest||[]){const previous=buckets.get(sourceBucket(source))?.find(value=>sameSource(value,source));if(!previous||clock(source.importedAt)<clock(previous.importedAt))out.push(copy(source));}return out;
 }
 function finish(patch,empty,state,model,reason=null,mode='delta'){const records=['days','todos','dayTodos','diaryEntries','diaryCategories','diaryTags','tagMerges','tags','usage','usageAnchor','calendarRecords'].reduce((n,key)=>n+state[key],0);state.changedRecords=state.fullFallback?null:records+state.tableMetadata;state.publishedRecords=records+state.tables;const serializedPatch=model.stableStringify(patch),bytes=typeof TextEncoder==='function'?new TextEncoder().encode(serializedPatch).byteLength:unescape(encodeURIComponent(serializedPatch)).length;return{patch,empty,serializedPatch,bytes,stats:state,reason,mode};}
 function countSnapshot(doc,state){state.tables=state.tableMetadata=Object.keys(doc.tables||{}).length;for(const table of Object.values(doc.tables||{})){state.days+=Object.keys(table.days||{}).length;state.todos+=Object.keys(table.todos||{}).length;state.dayTodos+=Object.values(table.dayTodos||{}).reduce((n,v)=>n+Object.keys(v).length,0);}for(const[field,count]of [['entries','diaryEntries'],['categories','diaryCategories'],['tags','diaryTags'],['tagMerges','tagMerges']])state[count]=Object.keys(doc.diary?.[field]||{}).length;state.tags=Object.keys(doc.tags||{}).length;state.usage=Object.keys(doc.usage||{}).length;state.usageAnchor=doc.usageAnchor?1:0;for(const dates of Object.values(doc.calendarMetadata||{}))for(const record of Object.values(dates)){state.calendarRecords++;state.calendarValues+=Object.keys(record.values||{}).length;state.calendarSources+=(record.sources||[]).length;}}
 function createDelta(base,latest,options={}){
  const model=options.model||defaultModel;if(!model)throw Error(T('同步模型未加载，未上传'));validate(latest);if(base!==null&&base!==undefined)validate(base);if(latest.version!==undefined&&latest.version!==2)throw Error(T('当前版本无法安全产生此同步版本的增量'));
  const state=stats(),unknown=opaqueChanges(base,latest);
  if(unknown.length){state.fullFallback=true;const patch=copy(latest);patch.version=2;if(!object(patch.tables))patch.tables={};countSnapshot(patch,state);return finish(patch,false,state,model,{code:'opaque-full-context',paths:unknown},'snapshot');}
  if(base===null||base===undefined){const patch=copy(latest);patch.version=2;if(!object(patch.tables))patch.tables={};countSnapshot(patch,state);const empty=equal(model.mergeDocs([patch]),model.createEmptyDoc());return finish(patch,empty,state,model,null,'snapshot');}
  const prior=options.alreadyMerged?base:model.normalizeDoc(base),target=options.alreadyMerged?latest:model.mergeDocs([base,latest]),patch={version:2,tables:{}};
  for(const[id,table]of Object.entries(target.tables||{})){
   const old=prior.tables?.[id];if(equal(old,table))continue;
   if(table.deleted){put(patch.tables,id,copy(table));state.tables++;state.tableMetadata++;continue;}
   if(!old||old.deleted){put(patch.tables,id,copy(table));state.tables++;state.tableMetadata++;state.days+=Object.keys(table.days||{}).length;state.todos+=Object.keys(table.todos||{}).length;state.dayTodos+=Object.values(table.dayTodos||{}).reduce((n,v)=>n+Object.keys(v).length,0);continue;}
   if(['name','order','updatedAt','archive','book'].some(key=>!equal(old[key],table[key])))state.tableMetadata++;
   const next={name:table.name,order:table.order,updatedAt:table.updatedAt,days:{},todos:{},dayTodos:{}};if(table.archive)next.archive=copy(table.archive);if(table.book)next.book=copy(table.book);
   next.days=changedMap(old.days,table.days,()=>state.days++);next.todos=changedMap(old.todos,table.todos,()=>state.todos++);for(const[date,items]of Object.entries(table.dayTodos||{})){const changes=changedMap(old.dayTodos?.[date],items,()=>state.dayTodos++);if(Object.keys(changes).length)put(next.dayTodos,date,changes);}put(patch.tables,id,next);state.tables++;
  }
  const tags=changedMap(prior.tags,target.tags,()=>state.tags++);if(Object.keys(tags).length)patch.tags=tags;
  const diary={};for(const[field,count]of [['entries','diaryEntries'],['categories','diaryCategories'],['tags','diaryTags'],['tagMerges','tagMerges']]){const records=changedMap(prior.diary?.[field],target.diary?.[field],()=>state[count]++);if(Object.keys(records).length)diary[field]=records;}if(Object.keys(diary).length)patch.diary=diary;
  const usage=changedMap(prior.usage,target.usage,()=>state.usage++);if(Object.keys(usage).length)patch.usage=usage;if(target.usageAnchor&&!equal(prior.usageAnchor,target.usageAnchor)){patch.usageAnchor=copy(target.usageAnchor);state.usageAnchor++;}
  const ledger={};for(const[id,dates]of Object.entries(target.calendarMetadata||{}))for(const[date,record]of Object.entries(dates)){
   const old=prior.calendarMetadata?.[id]?.[date];if(equal(old,record))continue;const values={},clocks={};for(const[key,value]of Object.entries(record.values||{}))if(!own(old?.values,key)||!equal(old.values[key],value)||Number(old.clocks?.[key]||0)!==Number(record.clocks?.[key]||0)){put(values,key,copy(value));put(clocks,key,record.clocks?.[key]||0);state.calendarValues++;}
   const sources=sourceDelta(old?.sources,record.sources);if(!Object.keys(values).length&&!sources.length&&Number(old?.updatedAt||0)===Number(record.updatedAt||0))continue;
   if(!ledger[id])put(ledger,id,{});put(ledger[id],date,{version:1,values,clocks,sources,updatedAt:record.updatedAt||0});state.calendarRecords++;state.calendarSources+=sources.length;
  }if(Object.keys(ledger).length)patch.calendarMetadata=ledger;
  const empty=Object.values(state).every(value=>value===0||value===false);return finish(patch,empty,state,model);
 }
 return{createDelta,equal};
});
