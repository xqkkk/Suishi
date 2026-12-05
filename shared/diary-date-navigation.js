/* Read-only date browsing. Calendar days use UTC ordinals, never elapsed local hours. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleDiaryDates=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const I18N=()=>globalThis.ChronicleI18n||require('./i18n.js'),T=(text,params,context)=>I18N().t(text,params,context);
 // “今天”之后的“返回刚才的日期”（shared/return-jump.js）；没有加载时这部分不出现，其余照常。
 const Jump=()=>{if(globalThis.ChronicleReturnJump)return globalThis.ChronicleReturnJump;try{return require('./return-jump.js');}catch(_){return null;}};
 const DAY=86400000;
 function parse(value){const match=/^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value||''));if(!match)return null;const [year,month,day]=match.slice(1).map(Number),date=new Date(0);date.setUTCFullYear(year,month-1,day);date.setUTCHours(0,0,0,0);if(year<1||date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;return{year,month,day,key:`${year}-${month}-${day}`,ordinal:date.getTime()/DAY};}
 function fromOrdinal(value){const date=new Date(value*DAY);return`${date.getUTCFullYear()}-${date.getUTCMonth()+1}-${date.getUTCDate()}`;}
 function today(){const date=new Date();return`${date.getFullYear()}-${date.getMonth()+1}-${date.getDate()}`;}
 function inputMonth(value){const date=parse(value);return date?`${String(date.year).padStart(4,'0')}-${String(date.month).padStart(2,'0')}`:'';}
 function eligible(entry){const d=entry?.details||{};return entry&&!entry.deleted&&!d.hidden&&!d.trashedAt&&!d.template&&!d.draft&&!d.revisionOf&&d.recordKind!=='event-type';}
 function buildIndex(entries){
  const groups=new Map();for(const entry of entries||[]){if(!eligible(entry))continue;const date=parse(entry.date);if(!date)continue;let group=groups.get(date.key);if(!group){group={...date,entries:[],start:0};groups.set(date.key,group);}group.entries.push(entry);}
  const days=[...groups.values()].sort((a,b)=>b.ordinal-a.ordinal),ordered=[],positions=new Map();let hasEvents=false;for(const day of days){day.start=ordered.length;for(const entry of day.entries){positions.set(entry.id,ordered.length);ordered.push(entry);if(entry.details?.recordKind==='event')hasEvents=true;}}
  function locate(value){const date=parse(value);if(!date||!days.length)return null;let low=0,high=days.length;while(low<high){const mid=(low+high)>>>1;if(days[mid].ordinal>date.ordinal)low=mid+1;else high=mid;}const older=days[low],newer=days[low-1];const day=!newer?older:!older?newer:date.ordinal-older.ordinal<=newer.ordinal-date.ordinal?older:newer;return{day,index:day.start,exact:day.key===date.key,count:groups.get(date.key)?.entries.length||0};}
  return{groups,days,entries:ordered,positions,hasEvents,locate};
 }
 function create({host,mobile=false,onSelect,onClear}){
  const document=host.ownerDocument,el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  const button=(text,label,run)=>{const e=el('button','',text);e.type='button';e.setAttribute('aria-label',label);e.onclick=run;return e;};
  host.classList.add('diary-date-navigation');host.classList.toggle('is-mobile',mobile);
  let index=buildIndex([]),selected='',month=inputMonth(today()),filtered=false;
  const jump=Jump(),back=jump?jump.tracker():null;
  // 按“今天”时记下之前选中的日期；“返回”回到那一天。两边可以来回切换。
  function goToday(){const now=today();if(back&&selected)back.leave(selected,now);select(now);}
  function goBack(){if(back&&back.target)select(back.target);}
  const fold=el('details','diary-date-fold'),summary=el('summary','',T('按日期浏览')),panel=el('div','diary-date-panel');fold.open=!mobile&&!document.defaultView?.matchMedia('(max-width:760px)').matches;fold.append(summary,panel);host.append(fold);
  const toolbar=el('div','diary-date-toolbar'),monthWrap=el('div','diary-date-month'),monthLabel=el('span'),monthInput=el('input');monthInput.type='month';monthInput.min='0001-01';monthInput.max='9999-12';monthInput.setAttribute('aria-label',T('跳转年月'));monthLabel.setAttribute('aria-hidden','true');monthWrap.append(monthLabel,monthInput);
  function shiftMonth(delta){const d=parse(month+'-1');const next=new Date(d.ordinal*DAY);next.setUTCMonth(next.getUTCMonth()+delta);const year=next.getUTCFullYear();if(year<1||year>9999)return;month=inputMonth(fromOrdinal(next.getTime()/DAY));renderMonth();}
  toolbar.append(button('‹',T('上个月'),()=>shiftMonth(-1)),monthWrap,button('›',T('下个月'),()=>shiftMonth(1)));panel.append(toolbar);
  monthInput.onchange=()=>{if(parse(monthInput.value+'-1')){month=monthInput.value;renderMonth();}};
  monthInput.oninput=monthInput.onchange;
  const showMonthPicker=()=>{try{monthInput.showPicker?.();}catch(_){/* The native input still accepts keyboard entry. */}};
  monthInput.onclick=showMonthPicker;monthInput.onkeydown=event=>{if((event.key==='Enter'||event.key===' ')&&monthInput.showPicker){event.preventDefault();showMonthPicker();}};
  const grid=el('div','diary-date-grid');grid.setAttribute('role','group');grid.setAttribute('aria-label',T('每天的日记篇数'));panel.append(grid);
  const foot=el('div','diary-date-foot'),hint=el('span',''),todayButton=button(T('今天'),T('定位今天'),()=>select(today()));foot.append(hint,todayButton);panel.append(foot);
  const steps=el('div','diary-date-steps');steps.hidden=true;
  // 手机上这四个按钮和“▶ 2026 / 11 / 7 · 1 篇”排在同一行，所以用短写法（‹ 今天 › 全部）；读屏文字和电脑端相同。
  // 这一行位置很窄，“返回刚才的日期”只画一个箭头（悬停提示和读屏文字里有完整日期）。
  // 电脑端：按过“今天”后在它右边多出这个箭头；手机这一行已经排满，不加按钮，回到今天后“今天”这一格自己变成箭头。
  const todayStep=button(T('今天'),T('定位今天'),goToday),backStep=button('','',goBack);todayStep.classList.add('diary-date-today');backStep.className='diary-date-return';backStep.hidden=true;
  steps.append(button(mobile?'‹':T('前一天',null,'date-step'),T('查看前一天'),()=>select(fromOrdinal(parse(selected).ordinal-1))),todayStep,...(mobile?[]:[backStep]),button(mobile?'›':T('后一天',null,'date-step'),T('查看后一天'),()=>select(fromOrdinal(parse(selected).ordinal+1))),button(mobile?T('全部'):T('看全部'),T('退出日期定位'),()=>{selected='';if(back)back.clear();renderMonth();onClear?.();}));
  if(mobile)for(const control of steps.children)control.title=control.getAttribute('aria-label');
  host.append(steps);
  function select(value){const date=parse(value);if(!date)return;const fromPanel=panel.contains(document.activeElement);selected=date.key;month=inputMonth(selected);if(mobile)fold.open=false;renderMonth();if(mobile&&fromPanel)summary.focus({preventScroll:true});onSelect?.(selected,index.locate(selected));}
  function renderMonth(){
   const focusedDate=document.activeElement?.dataset.date,date=parse(month+'-1'),records=index.hasEvents;monthInput.value=month;monthLabel.textContent=T('{y}年{m|month}月 ▾',{y:date.year,m:date.month});grid.replaceChildren();for(let w=0;w<7;w++)grid.append(el('span','diary-date-weekday',I18N().weekday(w)));
   const weekday=new Date(date.ordinal*DAY).getUTCDay();for(let i=0;i<weekday;i++)grid.append(el('span','diary-date-gap'));
   const next=new Date(date.ordinal*DAY);next.setUTCMonth(next.getUTCMonth()+1);const length=Math.round(next.getTime()/DAY-date.ordinal),now=today(),note=filtered?T('（当前筛选）'):'';
   for(let day=1;day<=length;day++){const key=`${date.year}-${date.month}-${day}`,count=index.groups.get(key)?.entries.length||0,label={y:date.year,m:date.month,d:day,n:count,filtered:note},e=button('',count?(records?T('{y}年{m|month}月{d}日，{n}条{filtered}',label):T('{y}年{m|month}月{d}日，{n}篇{filtered}',label)):T('{y}年{m|month}月{d}日，没有记录{filtered}',label),()=>select(key));e.className='diary-date-day';e.dataset.date=key;e.dataset.count=String(count);e.setAttribute('aria-pressed',String(key===selected));if(key===now)e.setAttribute('aria-current','date');e.append(el('span','diary-date-number',String(day)),el('small','diary-date-count',count>99?'99+':count>1?String(count):''));if(count)e.classList.add('has-entries');grid.append(e);if(key===focusedDate&&!mobile)e.focus({preventScroll:true});}
   const [y,m,d]=selected.split('-'),shown={y,m,d,n:index.groups.get(selected)?.entries.length||0};
   summary.textContent=selected?(records?T('{y} / {m|month} / {d} · {n} 条',shown):T('{y} / {m|month} / {d} · {n} 篇',shown)):T('按日期浏览');steps.hidden=!selected;renderReturn();hint.textContent=filtered?(records?T('只显示符合筛选的条'):T('只显示符合筛选的篇')):'';hint.hidden=!hint.textContent;todayButton.hidden=Boolean(selected);foot.hidden=Boolean(selected)&&hint.hidden;
  }
  function renderReturn(){
   if(!back)return;const show=Boolean(selected)&&back.visible(selected);
   if(!mobile){backStep.hidden=!show;if(show)jump.fill(backStep,'',jump.dayLabel(back.target));return;}
   const returning=show&&selected===today();todayStep.classList.toggle('is-return',returning);
   if(returning){jump.fill(todayStep,'',jump.dayLabel(back.target));todayStep.onclick=goBack;}
   else{todayStep.textContent=T('今天');todayStep.setAttribute('aria-label',T('定位今天'));todayStep.title=T('定位今天');todayStep.onclick=goToday;}
  }
  renderMonth();return{setEntries(entries,options={}){index=buildIndex(entries);filtered=Boolean(options.filtered);renderMonth();return index;},select,clear(){selected='';if(back)back.clear();renderMonth();},get selected(){return selected;},get index(){return index;},get element(){return host;}};
 }
 // unit 是调用方传入的标记：'条'（含事件记录）或 '篇'（只有日记），不是直接显示的文字。
 function selectionText(date,location,filtered,unit='篇'){
  const records=unit==='条',dayText=day=>day?T('{y}-{m}-{d}',{y:day.year,m:day.month,d:day.day}):String(date);
  const params={date:dayText(parse(date)),n:location?.count,prefix:filtered?T('当前筛选中，'):'',nearest:location?dayText(location.day):''};
  if(location?.exact)return records?T('{date} · {n} 条 · 按日期查看前后记录',params):T('{date} · {n} 篇 · 按日期查看前后日记',params);
  if(location)return records?T('{prefix}{date} 没有记录 · 已定位最近的 {nearest}',params):T('{prefix}{date} 没有日记 · 已定位最近的 {nearest}',params);
  return records?T('{prefix}{date} 没有记录，可调整筛选或选择其他日期',params):T('{prefix}{date} 没有日记，可调整筛选或选择其他日期',params);
 }
 function originLabel(entry,doc){const link=entry?.details?.calendarLink,validId=typeof link?.tableId==='string'&&link.tableId&&!['__proto__','constructor','prototype'].includes(link.tableId),table=validId&&Object.prototype.hasOwnProperty.call(doc?.tables||{},link.tableId)&&doc.tables[link.tableId],date=parse(entry?.date);return eligible(entry)&&entry.details?.recordKind!=='event'&&link?.version===1&&link.active===true&&date&&date.key===parse(link.dateKey)?.key&&table&&!table.deleted?String(table.name||T('日历')):'';}
 function renderWindow({host,index,entries,selected,page,queryKey,size,createCard,rerender,emptyText,filtered=false}){
  const document=host.ownerDocument,changed=page.query!==queryKey,location=selected?index.locate(selected):null,ordered=selected?index.entries:entries;
  const oldScroll=host.scrollTop,oldTop=host.getBoundingClientRect().top;
  const anchor=!changed&&[...host.querySelectorAll('.diary-card')].find(card=>card.getBoundingClientRect().bottom>oldTop);
  const anchorId=anchor?.dataset?.entryId,anchorOffset=anchor?anchor.getBoundingClientRect().top-oldTop:0;
  const firstId=host.querySelector('.diary-card')?.dataset.entryId;
  if(changed){page.query=queryKey;page.limit=size;page.start=selected&&location?Math.max(0,location.index-3):0;}
  else if(selected&&page.index!==index){const nextStart=index.positions.get(firstId);page.start=nextStart??(location?Math.max(0,location.index-3):0);}
  page.index=index;
  page.start=Math.min(page.start||0,Math.max(0,ordered.length-1));host.replaceChildren();
  const addButton=(id,text,run)=>{const button=document.createElement('button');button.type='button';button.id=id;button.className='diary-load-more';button.textContent=text;button.onclick=run;host.append(button);};
  if(selected){const note=document.createElement('div');note.className='diary-date-position';note.classList.toggle('is-exact',Boolean(location?.exact));note.setAttribute('role','status');note.textContent=selectionText(selected,location,filtered,index.hasEvents?'条':'篇');host.append(note);}
  if(!ordered.length){const empty=document.createElement('div');empty.className='diary-empty empty-state';empty.textContent=emptyText;host.append(empty);return;}
  if(page.start>0)addButton('diaryLoadNewer',T('查看更近日记'),()=>{const step=Math.min(size,page.start);page.start-=step;page.limit+=step;rerender();});
  const end=Math.min(ordered.length,page.start+page.limit),fragment=document.createDocumentFragment();let target;
  for(let i=page.start;i<end;i++){const entry=ordered[i],card=createCard(entry);card.dataset.entryId=entry.id;card.dataset.date=parse(entry.date)?.key||'';if(selected&&card.dataset.date===location?.day.key){card.classList.add('is-date-target');if(!target)target=card;}fragment.append(card);}host.append(fragment);
  if(end<ordered.length)addButton('diaryLoadMore',selected?T('查看更早日记（已显示 {shown} / {total}）',{shown:end-page.start,total:ordered.length}):T('已显示 {shown} / {total} 条 · 加载更多',{shown:end,total:ordered.length}),()=>{page.limit+=size;rerender();});
  if(changed){host.scrollTop=0;if(target)host.scrollTop=target.getBoundingClientRect().top-host.getBoundingClientRect().top-(host.querySelector('.diary-date-position')?.getBoundingClientRect().height||0);}
  else{host.scrollTop=oldScroll;const restored=anchorId&&[...host.querySelectorAll('.diary-card')].find(card=>card.dataset.entryId===anchorId);if(restored)host.scrollTop+=restored.getBoundingClientRect().top-host.getBoundingClientRect().top-anchorOffset;}
 }
 return{parse,fromOrdinal,buildIndex,create,selectionText,originLabel,renderWindow};
});
