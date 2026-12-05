/* Date metadata stays in the editor draft until the calendar save succeeds. */
(function(root,factory){const api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleCalendarMetadataUI=api;})(typeof window!=='undefined'?window:globalThis,function(root){
 'use strict';
 const I18N=()=>globalThis.ChronicleI18n||require('./i18n.js');
 const T=(text,params,context)=>(globalThis.ChronicleI18n||require('./i18n.js')).t(text,params,context);
 const copy=value=>JSON.parse(JSON.stringify(value||{}));
 const canonical=value=>String(value||'').split('-').map(Number).join('-');
 const today=()=>{const now=new Date();return`${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}`;};
 const stamp=(value,zone)=>{if(!Number.isFinite(value)||value<=0)return T('未记录');try{return new Date(value).toLocaleString(I18N().locale(),{hour12:false,timeZone:zone||undefined});}catch(_){return new Date(value).toLocaleString(I18N().locale(),{hour12:false});}};
 // 设备说明：没有任何设备信息时为空字符串，界面上再显示“设备未记录”。
 const deviceSummary=value=>[value?.name,({android:'Android',macos:'macOS',darwin:'macOS',windows:'Windows',win32:'Windows',browser:T('浏览器')})[value?.platform]||value?.platform,value?.osVersion,value?.appVersion?T('软件版本 {version}',{version:value.appVersion}):''].filter(Boolean).join(' · ');
 const deviceLabel=value=>deviceSummary(value)||T('设备未记录');
 function create(options){
  const document=options.host.ownerDocument,host=options.host,Native=root.ChronicleDiaryNative,Context=root.ChronicleDiaryContext;
  let current=null,generation=0;const optionsReadLatest=options.getLatestMetadata,savedSessions=new Set();
  const contextFields={location:{address:'address',latitude:'latitude',longitude:'longitude'},weather:{condition:'condition',temperature:'temperature'}};
  const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
  const button=(text,action)=>{const node=el('button','calendar-meta-button',text);node.type='button';node.onclick=action;return node;};
  const active=session=>current===session&&session.generation===generation&&(!options.isActive||options.isActive());
  const preference=()=>Context.autoPreference(options.getPreference?.());
  const locked=()=>document.body.classList.contains('journal-locked')||document.documentElement.classList.contains('journal-locked')||Boolean(root.ChronicleJournalSettings?.isLocked?.());
  function mediaRecords(sources){
   const records=new Map(),Attachments=root.ChronicleDiaryAttachments;
   for(const source of sources||[]){
    const snapshot=source?.snapshot;if(!snapshot)continue;
    for(const asset of Attachments?.list?.(snapshot)||[]){
     if(asset.kind!=='image')continue;
     if(!records.has(asset.id)||records.get(asset.id).legacy)records.set(asset.id,asset);
    }
   }return [...records.values()];
  }
  function renderMedia(session){
   session.mediaHost?.remove();session.mediaHost=null;
   if(!active(session)||locked()||!root.ChronicleDiaryMarkdown)return;
   const assets=mediaRecords(session.sources);if(!assets.length)return;
   const section=el('section','calendar-meta-media');session.mediaHost=section;
   section.append(el('h4','',T('图片 · {n}',{n:assets.length})));
   const gallery=el('div','calendar-meta-media-grid');section.append(gallery);host.prepend(section);
   // Reuse the original-media store and viewer. Thumbnails are only previews;
   // opening or saving the image always addresses the preserved original file.
   root.ChronicleDiaryMarkdown.render(gallery,assets.map(asset=>root.ChronicleDiaryMarkdown.imageToken(asset.id,asset.caption||'')).join('\n\n'),{format:'markdown',compact:true,attachments:assets});
   gallery.addEventListener('click',event=>{if(!active(session)||locked()){event.stopImmediatePropagation();event.preventDefault();}},true);
  }
  document.addEventListener('chronicle-journal-lock-changed',()=>{if(locked()){if(current)cancelCapture(current,T('已锁定，获取已停止；解锁后可点击获取重试。'));for(const session of savedSessions)cancelCapture(session);}if(current){renderMedia(current);if(current.stopReason&&!locked())showStatus(current,current.stopReason);}});
  const isToday=session=>canonical(session.date)===today();
  const targetKey=target=>target?String(target.tableId)+'|'+canonical(target.date):'';
  const manualGroups=session=>Object.entries(contextFields).filter(([,mapping])=>Object.keys(mapping).some(key=>session.manual.has(key))).map(([group])=>group);
  function protectedGroups(metadata){const details=metadata?.details||{};return Object.keys(metadata?.values||{}).map(key=>{try{const group=JSON.parse(key)[0],value=metadata.values[key],empty=value===null||value===''||value&&typeof value==='object'&&!Array.isArray(value)&&!Object.keys(value).length;return['location','weather','device'].includes(group)&&!Context.groupHasValue(group,details[group])&&empty?group:null;}catch(_){return null;}}).filter(Boolean);}
  function clearLateNotice(session){session.lateNotice?.remove();session.lateNotice=null;}
  function cancelCapture(session,reason){if(!session)return;session.cancelled=true;if(reason){session.stopReason=reason;showStatus(session,reason);}if(session.captureRequest)session.captureRequest.cancelled=true;session.collecting=false;if(active(session)&&session.capture)session.capture.disabled=false;savedSessions.delete(session);clearLateNotice(session);}
  function savedTargetValid(session){return !session.saved||!options.isSavedTargetValid||options.isSavedTargetValid(session.saved);}
  function stoppedStatus(session,request){return !isToday(session)?T('历史日期请手动填写当时的地点和天气。'):!savedTargetValid(session)?T('日历记录已更新或不可用，本次信息未写入。'):preference()!=='auto'&&(!request.explicit||session.saved)?T('自动获取已关闭，本次结果未写入。'):locked()?T('已锁定，获取已停止；解锁后可点击获取重试。'):T('获取已暂停，已有输入已保留；可点击获取重试。');}
  function captureAllowed(session,request){return !session.cancelled&&!request.cancelled&&session.captureRequest===request&&!document.hidden&&!locked()&&isToday(session)&&savedTargetValid(session)&&(active(session)?request.explicit||preference()==='auto':session.saved&&preference()==='auto');}
  async function persistLate(session,request){
   if(!session.saved||!request.result||request.persisting||request.finished||typeof options.persistCaptured!=='function')return;
   const allowed=()=>preference()==='auto'&&captureAllowed(session,request);
   if(!allowed()){cancelCapture(session);return;}
   request.persisting=true;
   try{
    await options.persistCaptured(session.saved,fresh=>{
     if(!allowed())return{};
     const dirty=new Set(manualGroups(session));if(current&&targetKey(current.target)===targetKey(session.saved))for(const group of manualGroups(current))dirty.add(group);
     return Context.capturedPatch(request.base,fresh.details,{...(request.result.location?{location:request.result.location}:{}),...(request.result.weather?{weather:request.result.weather}:{})},{baseClocks:request.baseClocks,currentClocks:fresh.clocks,blockedGroups:[...new Set([...request.blockedGroups,...protectedGroups(fresh),...dirty])]});
    },allowed);
    request.finished=true;savedSessions.delete(session);clearLateNotice(session);
   }catch(_){
    if(!allowed()){cancelCapture(session);return;}
    showStatus(session,T('日历已保存，但地点和天气补充未能保存；可重试补充保存。'));
    const parent=options.lateStatusHost;if(parent&&!session.lateNotice){const notice=el('aside','calendar-meta-consent');notice.setAttribute('role','status');notice.append(el('p','',T('日历已保存，但地点和天气补充未能保存。')),button(T('重试补充保存'),()=>persistLate(session,request)));parent.prepend(notice);session.lateNotice=notice;}
   }finally{request.persisting=false;}
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden){if(current)cancelCapture(current,T('获取已暂停，已有输入已保留；返回后可点击获取重试。'));for(const session of savedSessions)cancelCapture(session);}});
  function showStatus(session,text){if(active(session)){session.status.textContent=text;if(session.notice)session.notice.textContent=text;}}
  function field(parent,label,key,type,value,session){
   const wrap=el('label','calendar-meta-field'),input=el('input');wrap.append(el('span','',label));input.type=type;input.dataset.metaField=key;input.value=value??'';
   input.oninput=()=>{session.dirty.add(key);session.manual.add(key);session.userDirty=true;input.setCustomValidity('');session.refreshRecords?.();};
   wrap.append(input);parent.append(wrap);session.fields[key]=input;return input;
  }
  function detailRow(list,label,value){const term=el('dt','',label),description=el('dd','',value??T('未记录'));list.append(term,description);}
  function recordRows(details,source=false){
   const rows=[],add=(key,label,value,display=value)=>{if(value!==null&&value!==undefined&&value!=='')rows.push({key,label,value,display});};
   for(const[key,label]of[['occurredAt',T('记录时间')],['createdAt',T('创建时间')],['recordedAt',T('写入时间')],['modifiedAt',T('修改时间')]]){
    const value=key==='createdAt'?details.createdAt||(source?details.recordedAt:null):details[key];
    if(value)add(key,label,value,stamp(value,details.timeZone));
   }
   add('address',T('地点'),details.location?.address);
   for(const[key,label]of[['latitude',T('纬度')],['longitude',T('经度')],['accuracy',T('定位精度')]])if(Number.isFinite(details.location?.[key]))add(key,label,details.location[key],key==='accuracy'?T('{n} 米',{n:details.location[key]}):String(details.location[key]));
   if(details.location?.capturedAt)add('locationCapturedAt',T('位置采集于'),details.location.capturedAt,stamp(details.location.capturedAt,details.timeZone));
   add('condition',T('天气'),globalThis.ChronicleDiaryContext?.weatherLabel?globalThis.ChronicleDiaryContext.weatherLabel(details.weather?.condition):details.weather?.condition);add('temperature',T('温度'),details.weather?.temperature);
   if(details.weather?.capturedAt)add('weatherCapturedAt',T('天气采集于'),details.weather.capturedAt,stamp(details.weather.capturedAt,details.timeZone));
   const device=deviceSummary(details.device);if(device)add('device',T('设备',null,'metadata'),['name','platform','osVersion','appVersion'].map(key=>details.device?.[key]||''),device);
   add('timeZone',T('时区'),details.timeZone);return rows;
  }
  function records(parent,session){
   const section=el('div','calendar-meta-records'),heading=el('h4');parent.append(section);
   section.append(heading);
   const items=session.sources.map(source=>{
    const details=source.details||{},facts=source.facts||{},rows=recordRows(details,true);
    const category=typeof facts.category==='string'?facts.category:facts.category?.name;
    if(category)rows.push({key:'category',label:T('类别'),display:category,extra:true});
    if(Array.isArray(facts.tags)&&facts.tags.length)rows.push({key:'tags',label:T('标签'),display:I18N().list(facts.tags.map(tag=>typeof tag==='string'?tag:tag?.name||'').filter(Boolean)),extra:true});
    if(typeof facts.mood==='string'&&facts.mood)rows.push({key:'mood',label:T('心情'),display:facts.mood,extra:true});
    const title=typeof facts.title==='string'?facts.title:'',item=el('details','calendar-meta-record'),summary=el('summary'),recorded=Number.isFinite(details.occurredAt)&&details.occurredAt>0;
    summary.textContent=[title||(source.origin==='diary'?T('原日记'):T('原记录')),recorded?stamp(details.occurredAt,details.timeZone):T('时间未记录')].join(' · ');item.append(summary);
    const list=el('dl','calendar-meta-record-fields');for(const row of rows){detailRow(list,row.label,row.display);row.term=list.children[list.children.length-2];row.description=list.lastElementChild;}
    const note=el('p','calendar-meta-record-note',T('时间、地点与天气已合并显示在上方。'));item.append(list,note);section.append(item);
    return{details,title,item,list,note,rows};
   });
   session.refreshRecords=()=>{
    // Compare the visible draft, never modify or deduplicate the source archive.
    const primary=copy(session.base);for(const[group,value]of Object.entries(session.captured))primary[group]={...primary[group],...copy(value)};
    for(const[group,mapping]of Object.entries(contextFields))for(const[field,key]of Object.entries(mapping)){
     primary[group]||={};const value=session.fields[field].value;primary[group][key]=['latitude','longitude'].includes(field)?(value===''?null:Number(value)):value;
    }
    const time=session.fields.time.value;if(time!==(Native.dateTimeParts(primary.occurredAt,primary.timeZone)?.time||''))try{primary.occurredAt=time?Native.timestampForDateTime(session.date,time,primary.timeZone||Context.timeZone(),primary.occurredAt):null;}catch(_){primary.occurredAt=null;}
    if(session.device)primary.device=session.device;
    session.deviceText.textContent=deviceLabel(primary.device);
    const extraText={occurredAt:primary.occurredAt?T('完整记录时间：{time}',{time:stamp(primary.occurredAt,primary.timeZone)}):'',recordedAt:primary.recordedAt&&primary.recordedAt!==primary.createdAt?T('写入时间：{time}',{time:stamp(primary.recordedAt,primary.timeZone)}):'',modifiedAt:primary.modifiedAt&&primary.modifiedAt!==primary.createdAt?T('修改时间：{time}',{time:stamp(primary.modifiedAt,primary.timeZone)}):'',accuracy:Number.isFinite(primary.location?.accuracy)?T('定位精度：{n} 米',{n:primary.location.accuracy}):'',locationCapturedAt:primary.location?.capturedAt?T('位置采集于：{time}',{time:stamp(primary.location.capturedAt,primary.timeZone)}):'',weatherCapturedAt:primary.weather?.capturedAt?T('天气采集于：{time}',{time:stamp(primary.weather.capturedAt,primary.timeZone)}):'',timeZone:primary.timeZone?T('时区：{zone}',{zone:primary.timeZone}):''};
    for(const[key,node]of Object.entries(session.extraTexts))node.textContent=extraText[key];
    const primaryRows=new Map(recordRows(primary).map(row=>[row.key,row.value]));let visible=0;
    for(const entry of items){let count=0;for(const row of entry.rows){
     const same=primaryRows.has(row.key)&&(row.key==='temperature'?String(primaryRows.get(row.key))===String(row.value):Context.sameValue(primaryRows.get(row.key),row.value));
     const differentZone=entry.details.timeZone&&entry.details.timeZone!==primary.timeZone&&['occurredAt','createdAt','recordedAt','modifiedAt','locationCapturedAt','weatherCapturedAt'].includes(row.key);
     row.term.hidden=row.description.hidden=!row.extra&&same&&!differentZone;if(!row.term.hidden)count++;
    }entry.list.hidden=!count;entry.note.hidden=Boolean(count);entry.item.hidden=!count&&!entry.title;if(!entry.item.hidden)visible++;}
    section.hidden=!visible;heading.textContent=T('原记录中的补充信息 · {n}',{n:visible});
   };session.refreshRecords();
  }
  function deviceFallback(){return{...(Context?.browserDevice?.()||{name:'本机',platform:'browser'}),appVersion:root.ChronicleAppInfo?.version||''};}
  async function collect(session,explicit){
   if((!active(session)&&!session.saved)||!isToday(session)||session.collecting||!session.capabilities.location||document.hidden||locked())return;
   if(!explicit&&preference()!=='auto')return;
   session.cancelled=false;
   session.stopReason='';if(session.saved)savedSessions.add(session);
   if(explicit)session.userDirty=true;
   const latest=optionsReadLatest?.(session.target)||{details:session.base,clocks:session.baseClocks};
   const request={explicit,base:copy(latest.details||session.base),baseClocks:copy(latest.clocks||session.baseClocks),blockedGroups:[...new Set([...session.protectedGroups,...protectedGroups(latest)])],cancelled:false,result:null};session.captureRequest=request;
   const valuesBefore=Object.fromEntries(Object.entries(session.fields).map(([key,input])=>[key,input.value]));session.collecting=true;session.capture.disabled=true;
   showStatus(session,T('正在获取当前位置和天气…'));
   try{
    const result=await Context.collect({platform:{getDeviceInfo:async()=>session.device||deviceFallback(),getCurrentLocation:async()=>{
     const location=await options.platform.getCurrentLocation();
     if(!captureAllowed(session,request))throw Object.assign(Error(T('采集已停止')),{code:'cancelled'});return location;
    }},includeLocation:true,includeWeather:true,automatic:!explicit,recordDate:session.date,shouldContinue:()=>captureAllowed(session,request),request:options.platform.request});
    if(!captureAllowed(session,request)){showStatus(session,stoppedStatus(session,request));return;}request.result=result;
    const fresh=optionsReadLatest?.(session.target)||{details:session.base,clocks:session.baseClocks},dirtyGroups=Object.entries(contextFields).filter(([,mapping])=>Object.keys(mapping).some(field=>session.fields[field].value!==valuesBefore[field]||!explicit&&session.dirty.has(field))).map(([group])=>group);
    const accepted=Context.capturedPatch(request.base,fresh.details,result,{baseClocks:request.baseClocks,currentClocks:fresh.clocks,dirtyGroups,blockedGroups:explicit?[]:[...request.blockedGroups,...protectedGroups(fresh)],replace:explicit});const acceptedGroups=[];
    if(active(session))for(const [group,mapping]of Object.entries(contextFields)){
     const entries=Object.entries(mapping),changed=entries.some(([field])=>session.fields[field].value!==valuesBefore[field]);
     if(!accepted[group]||changed)continue;
     session.captured[group]=copy(accepted[group]);for(const[field,key]of entries){session.fields[field].value=accepted[group][key]??'';session.dirty.add(field);if(explicit)session.manual.add(field);}acceptedGroups.push(group);
    }
    session.refreshRecords?.();const keptGroups=Object.keys(contextFields).filter(group=>result[group]).length>acceptedGroups.length;
    const next=keptGroups?T('其余手填或已有信息保持不变。'):result.warnings?.length?T('部分信息暂未取得，可点击获取重试。'):T('请保存本次记录。');
    showStatus(session,acceptedGroups.length?(acceptedGroups.length>1?T('已取得地点、天气；{next}',{next}):acceptedGroups[0]==='location'?T('已取得地点；{next}',{next}):T('已取得天气；{next}',{next})):result.location||result.weather?T('已有手填或更新后的记录，本次自动结果未覆盖；需要时可点击获取重试。'):T('未取得地点或天气，已有输入已保留；可点击获取重试。'));
    if(session.saved)await persistLate(session,request);
   }catch(_){showStatus(session,T('地点和天气获取失败，可手动填写或重试。'));}
   finally{if(session.captureRequest===request){session.collecting=false;if(active(session))session.capture.disabled=false;}if(!captureAllowed(session,request))savedSessions.delete(session);}
  }
  function begin({date,metadata,isNew,target}){
   if(current)cancelCapture(current);
   if(canonical(date)!==today())for(const session of savedSessions)cancelCapture(session);
   generation++;host.replaceChildren();const details=copy(metadata?.details);if(isNew)details.timeZone=Context.timeZone();
   const session={generation,date,target,base:details,baseClocks:copy(metadata?.clocks),protectedGroups:protectedGroups(metadata),sources:metadata?.sources||[],isNew:Boolean(isNew),fields:{},dirty:new Set(),manual:new Set(),userDirty:false,captured:{},device:null,capabilities:{location:false},capabilitiesReady:false,collecting:false,cancelled:false,saved:null,captureRequest:null};current=session;
   const fold=el('details','calendar-metadata'),summary=el('summary','calendar-meta-summary',T('更多信息'));fold.append(summary);session.notice=el('p','calendar-meta-note');host.append(session.notice);
   const body=el('div','calendar-meta-body'),grid=el('div','calendar-meta-grid');fold.append(body);body.append(grid);host.append(fold);
   const parts=Native?.dateTimeParts?.(details.occurredAt||(isNew&&isToday(session)?Date.now():null),details.timeZone);
   field(grid,T('记录时间'),'time','time',parts?.time||'',session);
   const creation=el('div','calendar-meta-field');creation.append(el('span','',T('创建时间')),el('output','calendar-meta-value',isNew?T('首次保存时记录'):stamp(details.createdAt,details.timeZone)));grid.append(creation);
   const address=field(grid,T('地点'),'address','text',details.location?.address,session);address.parentElement.classList.add('calendar-meta-wide');address.placeholder=T('未记录，可手动填写');
   field(grid,T('天气'),'condition','text',details.weather?.condition,session).placeholder=T('未记录');field(grid,T('温度'),'temperature','text',details.weather?.temperature,session).placeholder=T('例如 23℃');
   // 时间、地点、天气、经纬度和设备放在同一个“更多信息”里，不再分两级折叠。
   const coordinates=el('div','calendar-meta-coordinates');const extra=el('div','calendar-meta-grid');coordinates.append(extra);body.append(coordinates);
   for(const [name,label,min,max]of[['latitude',T('纬度'),-90,90],['longitude',T('经度'),-180,180]]){const input=field(extra,label,name,'number',details.location?.[name],session);input.min=min;input.max=max;input.step='any';}
   session.deviceText=el('p','calendar-meta-note',deviceLabel(details.device));extra.append(session.deviceText);
   session.extraTexts={};for(const key of['occurredAt','recordedAt','modifiedAt','accuracy','locationCapturedAt','weatherCapturedAt','timeZone']){session.extraTexts[key]=el('p','calendar-meta-note');extra.append(session.extraTexts[key]);}
   const actions=el('div','calendar-meta-actions');session.capture=button(T('获取当前位置与天气'),()=>collect(session,true));session.capture.hidden=true;actions.append(session.capture);body.append(actions);
   session.status=el('p','calendar-meta-note');session.status.setAttribute('role','status');body.append(session.status);
   const consent=el('div','calendar-meta-consent');consent.hidden=true;consent.append(el('p','',T('是否自动记录当天日历和日记的位置、天气？天气服务只接收近似坐标。')));
   consent.append(button(T('开启自动记录'),()=>{try{options.setPreference?.('auto');consent.hidden=true;collect(session,false);}catch(_){showStatus(session,T('设置保存失败，请重试。'));}}),button(T('暂不开启'),()=>{try{options.setPreference?.('off');consent.hidden=true;}catch(_){showStatus(session,T('设置保存失败，请重试。'));}}));body.append(consent);
   records(body,session);
   renderMedia(session);
   if(isNew||isToday(session)&&!Context.groupHasValue('device',details.device)){session.device=deviceFallback();session.device.capturedAt=Date.now();session.devicePromise=Promise.resolve().then(()=>options.platform.getDeviceInfo?.()).catch(()=>null).then(device=>{if(active(session)){session.device={...(device||deviceFallback()),capturedAt:Date.now()};session.deviceText.textContent=deviceLabel(session.device);session.refreshRecords?.();}return device||deviceFallback();});}
   if(!isToday(session))return;
   Promise.resolve().then(()=>options.platform.capabilities?.()||{location:Boolean(options.platform.getCurrentLocation)}).then(capabilities=>{
    if((!active(session)&&!session.saved)||session.cancelled)return;session.capabilitiesReady=true;session.capabilities=capabilities||{};session.capture.hidden=!session.capabilities.location;
    if(!session.capabilities.location){showStatus(session,T('时间和设备会自动记下；地点和天气可以手动填写，也会从手机上的记录同步过来。'));savedSessions.delete(session);return;}
    if((Context.groupHasValue('location',details.location)||session.protectedGroups.includes('location'))&&(Context.groupHasValue('weather',details.weather)||session.protectedGroups.includes('weather'))){savedSessions.delete(session);return;}if(preference()==='auto')collect(session,false);else if(preference()==='prompt')consent.hidden=false;else showStatus(session,T('自动获取已关闭；时间和设备仍可记录，地点天气可手动填写或点击获取。'));
   }).catch(()=>{savedSessions.delete(session);});
  }
  function readPatch(options={}){
   const session=current;if(!session)return{};const patch={};
   for(const[name,input]of Object.entries(session.fields)){if(!session.dirty.has(name)||(options.userOnly&&!session.manual.has(name)))continue;
    if(!input.checkValidity()){input.reportValidity();throw Error(T('请检查记录时间或经纬度。'));}
    if(name==='time'){const value=input.value;patch.occurredAt=value?Native.timestampForDateTime(session.date,value,session.base.timeZone||Context.timeZone(),session.base.occurredAt):null;continue;}
    const group=['condition','temperature'].includes(name)?'weather':'location';if(!patch[group])patch[group]=options.userOnly?{}:copy(session.captured[group]||{});
    patch[group][name]=['latitude','longitude'].includes(name)?(input.value===''?null:Number(input.value)):input.value;
   }if(!options.userOnly){const latest=typeof optionsReadLatest==='function'?optionsReadLatest():null;const fresh=latest?.details||session.base,clocks=latest?.clocks||session.baseClocks,captureBase=session.captureRequest?.base||session.base,captureClocks=session.captureRequest?.baseClocks||session.baseClocks;const safe=Context.capturedPatch(captureBase,fresh,{...session.captured,...(!session.isNew&&isToday(session)&&session.device?{device:session.device}:{})},{baseClocks:captureClocks,currentClocks:clocks,blockedGroups:[...session.protectedGroups,...protectedGroups(latest)]});for(const group of ['location','weather']){if(patch[group]&&!Object.entries(session.fields).some(([key])=>session.manual.has(key)&&(group==='weather'?['condition','temperature']:['address','latitude','longitude']).includes(key))){if(safe[group])patch[group]=safe[group];else {const captured={...copy(captureBase[group]),...copy(session.captured[group])};if(session.captured[group]&&Context.sameValue(fresh[group],captured))patch[group]=captured;else{delete patch[group];showStatus(session,T('已有手填或更新后的记录，本次自动结果未覆盖；需要时可点击获取重试。'));}}}}if(safe.device)patch.device=safe.device;}return patch;
  }
  async function prepareSave({meaningful=false,allowCreate=true}={}){
   const session=current;if(!session)return{};if(session.isNew&&!meaningful&&!session.userDirty)return{};
   const patch=readPatch();if(!session.isNew)return patch;if(!allowCreate)return readPatch({userOnly:true});
   const device=await Promise.race([session.devicePromise||Promise.resolve(session.device),new Promise(resolve=>setTimeout(()=>resolve(deviceFallback()),1500))]);
   if(!active(session))throw Error(T('编辑已关闭，未保存本次信息。'));
   const now=Date.now(),details=root.ChronicleCalendarNative.createDetails({now,device:device||deviceFallback(),timeZone:Context.timeZone()});
   if(!isToday(session))details.occurredAt=null;
   return{createdAt:details.createdAt,recordedAt:details.recordedAt,occurredAt:details.occurredAt,timeZone:details.timeZone,device:details.device,...readPatch()};
  }
  function markSaved(target){const session=current;if(!session||session.cancelled||!target||typeof options.persistCaptured!=='function'||!isToday(session)||document.hidden||locked()||preference()!=='auto'||session.capabilitiesReady&&!session.captureRequest)return;session.saved=copy(target);savedSessions.add(session);if(session.captureRequest?.result)void persistLate(session,session.captureRequest);}
  return{begin,readPatch,prepareSave,markSaved,hasUserChanges:()=>Boolean(current?.userDirty),hasMetadata:()=>Boolean(current&&(current.base.createdAt||current.base.recordedAt||current.base.occurredAt)),end:({saved=false}={})=>{if(current&&(!saved||!current.saved))cancelCapture(current);generation++;current=null;host.replaceChildren();},capture:()=>current&&collect(current,true)};
 }
 return{create,stamp};
});
