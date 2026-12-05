/* 时间轴视图（桌面与手机共用）：全天时间条、每 5 分钟点阵、每小时柱状图、应用排行，以及“时间轴 / 明细”两种看法。数据只经 adapter 读取：devices / status / query / icons / sync。
   页面结构：日期与设备 → 当天概览（总时长、与前几天对比、这一周每天的柱子、全天时间条） → 使用热力图（每 5 分钟一个圆点） → 每小时柱状图 + 应用排行 → 所选时段的连续使用明细。
   概览里的 7 根柱子按周一页：固定画选中那天所在的周日到周六（和月历一样周日开头），点同一周的日子只换选中；两端的小箭头翻到上一周 / 下一周。
   全天时间条按格画深浅：点一下在下面说明那一段用了哪些应用；手机上按住（或直接左右拖动）出现放大镜，看前后一小时的细节。
   电脑上的时间条还可以缩放和左右拖动：滚轮 / 触控板双指缩放，放大后按住拖动平移。
   五张卡片（概览、使用热力图、每小时、应用、时段明细）用同一种写法收起 / 展开：概览和时段明细默认展开，使用热力图默认收起，每小时、应用手机默认收起、电脑默认展开。 */
(function (root) {
    'use strict';
    const I18N = () => globalThis.ChronicleI18n || require('./i18n.js');
    const T = (text, params, context) => I18N().t(text, params, context);
    const STATES = Object.freeze({active:T('活跃'),idle:T('空闲'),locked:T('锁屏'),display_off:T('熄屏'),sleep:T('睡眠'),paused:T('暂停记录'),unknown:T('未记录')});
    const APP_COLORS=['#3579b8','#8250a8','#b36726','#258477','#b9496a','#596ab8','#657e2f','#a76043','#277e98','#925889','#566f8b','#8d701f'];
    const TOP_APPS=4;
    function appIdentity(row){return row.bundleId||row.appName||'未识别应用';}
    const APP_PROFILES=[
        {match:/chrome/,ids:[],color:'#3579b8',glyph:'G'},
        {match:/claude/,ids:[],color:'#b36726',glyph:'Cl'},
        {match:/chronicle|suishi|岁时/,ids:['comcalendardesktop','comcalendardesktopmac','commycalendarsync'],color:'#258477',glyph:T('岁',null,'appGlyph')},
        {match:/chatgpt/,ids:['comopenaichat'],color:'#8250a8',glyph:'AI'},
        {match:/wechat|weixin|微信/,ids:['comtencentmm'],color:'#357e40',glyph:T('微',null,'appGlyph')},
        {match:/safari/,ids:[],color:'#596ab8',glyph:'S'}
    ];
    const appAppearances=new Map();
    function appAppearance(key,name=''){
        const cacheKey=String(key)+'\0'+String(name);if(appAppearances.has(cacheKey))return appAppearances.get(cacheKey);
        let profile;for(const value of [key,name]){const signature=String(value||'').toLowerCase().replace(/[^a-z0-9㐀-鿿]/g,'');profile=APP_PROFILES.find(item=>item.ids.includes(signature)||item.match.test(signature));if(profile)break;}
        let hash=2166136261;for(const char of String(key)){hash^=char.codePointAt(0);hash=Math.imul(hash,16777619);}
        const value={color:profile?.color||APP_COLORS[(hash>>>0)%APP_COLORS.length],glyph:profile?.glyph||(Array.from(String(name||'?').replace(/[^\p{L}\p{N}]/gu,''))[0]?.toLocaleUpperCase()||'?')};
        if(appAppearances.size>=512)appAppearances.clear();appAppearances.set(cacheKey,value);return value;
    }
    function appColor(key,name=''){return appAppearance(key,name).color;}
    const aliases = {'screen-off':'display_off',screen_off:'display_off','display-off':'display_off',asleep:'sleep',sleeping:'sleep',unrecorded:'unknown',offline:'unknown',online:'active'};
    const normalizeState = value => Object.hasOwn(STATES,value) ? value : (aliases[value] || 'unknown');
    function matchesState(row, filter) {
        if (!filter) return true;
        if (filter === 'away') return ['locked','display_off','sleep'].includes(row.state) || (row.state !== 'active' && (row.locked === true || row.displayState === 'off'));
        return row.state === filter || (filter === 'display_off' && row.displayState === 'off') || (filter === 'locked' && row.locked === true);
    }
    const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const timeFormatters = new Map();
    function validTimeZone(value) { try { new Intl.DateTimeFormat('en', {timeZone:value}).format(); return value || localTimeZone; } catch (_) { return localTimeZone; } }
    function zonedParts(time, timeZone=localTimeZone) {
        let format=timeFormatters.get(timeZone);if(!format){format=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});if(timeFormatters.size>16)timeFormatters.clear();timeFormatters.set(timeZone,format);}
        return Object.fromEntries(format.formatToParts(time).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
    }
    function localDate(date = new Date(), timeZone=localTimeZone) { const p=zonedParts(+date,timeZone);return [p.year,String(p.month).padStart(2,'0'),String(p.day).padStart(2,'0')].join('-'); }
    function midnight(year,month,day,timeZone) {
        const nominal=Date.UTC(year,month-1,day);let instant=nominal;
        for(let i=0;i<5;i++){const p=zonedParts(instant,timeZone),asLocal=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second),delta=nominal-asLocal;if(!delta)break;instant+=delta;}
        return instant;
    }
    function bounds(key,timeZone=localTimeZone) { const [year,month,day]=String(key).split('-').map(Number),next=new Date(Date.UTC(year,month-1,day+1));return {start:midnight(year,month,day,timeZone),end:midnight(next.getUTCFullYear(),next.getUTCMonth()+1,next.getUTCDate(),timeZone)}; }
    // 兼容旧接口：精确到秒的时长。
    function duration(ms) { if(ms>0&&ms<1000)return T('不足1秒');const seconds=Math.max(0,Math.round(ms/1000));if(seconds<60)return T('{n}秒',{n:seconds});const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60),rest=seconds%60;return [hours?T('{n}小时',{n:hours}):'',minutes?T('{n}分钟',{n:minutes}):'',rest?T('{n}秒',{n:rest}):''].filter(Boolean).join(I18N().isEnglish()?' ':''); }
    // 界面用：整体时长到分钟，短时段才显示秒。
    function span(ms, {seconds=false}={}) {
        if (!(ms > 0)) return T('0 分');
        if (ms < 1000) return T('不足 1 秒');
        if (ms < 60000) return seconds ? T('{n} 秒',{n:Math.round(ms/1000)}) : T('不足 1 分');
        const minutes=Math.round(ms/60000),hours=Math.floor(minutes/60),rest=minutes%60;
        return hours ? (rest?T('{h} 小时 {m} 分',{h:hours,m:rest}):T('{h} 小时',{h:hours})) : T('{m} 分',{m:rest});
    }
    function clock(time, dayEnd, timeZone=localTimeZone) { if(time===dayEnd)return '24:00:00';return new Date(time).toLocaleTimeString('zh-CN',{timeZone,hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'}); }
    // 只补已经过去的空档；未来时间不会被标成未记录或睡眠。
    function prepare(segments, date, now=Date.now(), timeZone=localTimeZone) {
        timeZone=validTimeZone(timeZone);
        const span=bounds(date,timeZone),end=Math.min(span.end,now),rows=[];let cursor=span.start;
        const source=(Array.isArray(segments)?segments:[]).filter(s=>Number.isFinite(Number(s.start))&&Number.isFinite(Number(s.end))).sort((a,b)=>a.start-b.start);
        for(const item of source){const start=Math.max(cursor,span.start,Number(item.start)),finish=Math.min(end,Number(item.end));if(finish<=start)continue;
            if(start>cursor)rows.push({start:cursor,end:start,state:'unknown',appName:'',title:''});
            rows.push({...item,start,end:finish,state:normalizeState(item.state),appName:String(item.appName||''),title:String(item.title||'')});cursor=finish;
        }
        if(cursor<end)rows.push({start:cursor,end,state:'unknown',appName:'',title:''});
        const byState=Object.fromEntries(Object.keys(STATES).map(key=>[key,0])),apps=new Map();
        for(const row of rows){const ms=row.end-row.start;byState[row.state]+=ms;if(row.state==='active'){const key=row.bundleId||row.appName||'未识别应用',app=apps.get(key)||{key,name:row.appName||T('未识别应用'),ms:0};app.ms+=ms;apps.set(key,app);}}
        return {rows,span,byState,apps:Array.from(apps.values()).sort((a,b)=>b.ms-a.ms)};
    }
    function dateParts(key){const [y,m,d]=String(key).split('-').map(Number);return {y,m,d,weekday:new Date(Date.UTC(y,m-1,d)).getUTCDay()};}
    function shiftDate(key,delta){const {y,m,d}=dateParts(key);return new Date(Date.UTC(y,m-1,d+delta)).toISOString().slice(0,10);}
    function hm(time,dayEnd,timeZone){return clock(time,dayEnd,timeZone).slice(0,5);}
    function hms(time,dayEnd,timeZone){return clock(time,dayEnd,timeZone);}

    // options.foldCards：每小时、应用两张卡片开始时收起（手机）。电脑默认展开（用户 2026-11-25 决定），两种都能点标题收起或展开。
    // options.openDots：使用热力图开始时展开；options.foldDetail：全天时间轴开始时收起。手机两项都开（用户 2026-12-03：“手机端默认使用热力图展开、详细时间轴收起”），电脑不变（热力图收起、全天时间轴展开）。
    function create(host,adapter,options={}) {
        const bucketsApi=root.ChronicleUsageBuckets;
        const make=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const button=(label,action,cls='')=>{const el=make('button','ut-button '+cls,label);el.type='button';el.onclick=action;return el;};
        const iconButton=(glyph,label,action,cls='')=>{const el=button(glyph,action,'ut-icon-button '+cls);el.setAttribute('aria-label',label);el.title=label;return el;};
        let selectedDate=localDate(),followToday=true,deviceId='',timeZone=localTimeZone,devices=[],selectedPlatform='',status={};
        let rows=[],daySpan=bounds(selectedDate),day={rows:[],byState:{},apps:[]},columns=[],palette=new Map(),elapsedEnd=daySpan.start;
        let appFilter='',stateFilter='',search='',selectedColumn=-1,limit=80,appsExpanded=false,visible=false,timer=null,request=0,loading=false,disposed=false,selectionScope='';
        let line={entries:[],totals:{}},detailMode='timeline',entryLimit=120,flashTimer=0;
        // 每 5 分钟点阵：summarizeDots 的结果；选中的点、键盘光标、指向的点（都是点的序号）。
        let dots={points:[],columns:[]},selectedDot=-1,dotCursor=-1,hoverDot=-1;
        try{if(localStorage.getItem('chronicle.usage.detailMode')==='sessions')detailMode='sessions';}catch(_){/* 浏览器预览可能不允许本地存储 */}
        // 展开的“切换记录”按段的开始时间记住，30 秒自动刷新后保持展开。
        const openEntries=new Map();
        // 一段里的原始记录很多时先显示 200 条；后面可以“再显示 200 条”或“全部显示”，不会有看不到的记录。
        const PART_PAGE=200;
        function fillParts(list,parts,shown,makeItem){
            list.replaceChildren();const count=Math.min(parts.length,Math.max(PART_PAGE,shown.count||PART_PAGE));
            // 每条记录一行，标题太长时截断；点一下这一行换行显示完整标题（鼠标停留也能看到）。
            for(const part of parts.slice(0,count)){const item=makeItem(part),text=item.children[1];if(text){item.title=text.textContent;item.onclick=()=>item.classList.toggle('is-full');}list.append(item);}
            const rest=parts.length-count;if(rest<=0)return;
            const tail=make('li','ut-parts-more'),next=Math.min(PART_PAGE,rest);
            tail.append(make('span','ut-muted',T('还有 {n} 条未显示',{n:rest})),button(T('再显示 {n} 条',{n:next}),()=>{shown.count=count+next;fillParts(list,parts,shown,makeItem);},'ut-link'));
            if(rest>next)tail.append(button(T('全部显示'),()=>{shown.count=parts.length;fillParts(list,parts,shown,makeItem);},'ut-link'));
            list.append(tail);
        }
        const weekCache=new Map();let weekRequest=0;
        const android=()=>selectedPlatform==='android';
        const stateLabel=state=>state==='active'&&android()?T('亮屏前台'):STATES[state]||state;
        host.classList.add('chronicle-usage');

        // ---------- 工具栏：日期、设备、刷新 ----------
        const toolbar=make('header','ut-toolbar'),datebar=make('div','ut-datebar');
        const prev=iconButton('‹',T('前一天'),()=>shiftDay(-1),'ut-step'),next=iconButton('›',T('后一天'),()=>shiftDay(1),'ut-step');
        const dateButton=button('',()=>{try{dateInput.showPicker();}catch(_){dateInput.focus();}},'ut-date-button'),dateMain=make('strong','ut-date-main'),dateSub=make('span','ut-date-sub');
        const dateText=make('span','ut-date-text');dateText.append(dateMain,dateSub);dateButton.append(dateText);dateButton.setAttribute('aria-label',T('选择日期'));
        const dateInput=make('input','ut-date-input');dateInput.type='date';dateInput.tabIndex=-1;dateInput.setAttribute('aria-hidden','true');
        dateInput.onchange=()=>{if(!dateInput.value||dateInput.value>localDate(new Date(),timeZone)){dateInput.value=selectedDate;return;}goToDate(dateInput.value);};
        // “回到今天”之后在同一个位置出现“↩ 刚才的日期”，两边可以来回切换（shared/return-jump.js；没加载时不出现）。
        const Jump=(()=>{if(globalThis.ChronicleReturnJump)return globalThis.ChronicleReturnJump;try{return require('./return-jump.js');}catch(_){return null;}})(),back=Jump?Jump.tracker():null;
        const todayButton=button(T('回到今天'),()=>{const today=localDate(new Date(),timeZone);if(back)back.leave(selectedDate,today);followToday=true;goToDate(today,true);},'ut-today');
        const backButton=button('',()=>{if(back&&back.target)goToDate(back.target);},'ut-today ut-return');backButton.hidden=true;
        datebar.append(prev,dateButton,dateInput,next,todayButton,backButton);
        const deviceGroup=make('div','ut-devices');deviceGroup.setAttribute('role','group');deviceGroup.setAttribute('aria-label',T('设备',null,'usageDevices'));
        const refreshButton=iconButton('↻',T('同步并刷新'),async()=>{if(loading)return;refreshButton.disabled=true;try{if(adapter.sync)await adapter.sync({date:selectedDate,deviceId});await refresh();}catch(_){showMessage(T('暂时无法刷新，请稍后再试。'));}finally{refreshButton.disabled=false;}},'ut-refresh');
        toolbar.append(datebar,deviceGroup,refreshButton);
        const statusLine=make('p','ut-status'),statusDot=make('span','ut-status-dot'),statusText=make('span');statusDot.setAttribute('aria-hidden','true');statusLine.append(statusDot,statusText);
        const notice=make('p','ut-notice');notice.hidden=true;
        const message=make('p','ut-message');message.setAttribute('role','status');message.hidden=true;

        // ---------- 概览 ----------
        // 标题（活跃使用 / 亮屏使用）在卡片的标题行里，和其余几张卡片一样可以收起；收起时标题旁写当天时长和那句对比。
        const summary=make('section','ut-card ut-summary'),summaryHead=make('div','ut-card-head ut-summary-head'),hero=make('div','ut-hero'),heroValue=make('strong','ut-hero-value'),heroDelta=make('span','ut-hero-delta');
        hero.append(heroValue,heroDelta);
        const filterNote=make('div','ut-filter-note'),filterText=make('span'),filterClear=button(T('显示全部'),()=>{appFilter='';limit=80;renderAll();},'ut-link');filterNote.append(filterText,filterClear);filterNote.hidden=true;
        // 这一周的柱子：周日到周六固定 7 格，两端的小箭头翻到上一周 / 下一周。格子只建一次，之后原地更新（柱高有过渡，键盘焦点不丢）。
        const week=make('div','ut-week'),weekDays=make('div','ut-week-days');week.setAttribute('role','group');
        const weekPrev=iconButton('‹',T('上一周'),()=>shiftWeek(-1),'ut-week-step ut-week-prev'),weekNext=iconButton('›',T('下一周'),()=>shiftWeek(1),'ut-week-step ut-week-next');
        const weekCells=Array.from({length:7},()=>{
            const cell=button('',()=>{const date=cell.dataset.date;if(date&&!cell.disabled&&date!==selectedDate)goToDate(date);},'ut-week-day'),bar=make('span','ut-week-bar'),fill=make('span','ut-week-fill'),label=make('span','ut-week-label'),name=make('span','ut-week-name'),number=make('span','ut-week-date');
            fill.style.height='0%';bar.append(fill);label.append(name,number);cell.append(bar,label);weekDays.append(cell);return {cell,fill,name,number};
        });
        // 这一周的日均：横穿七根柱子的一条虚线（像手机“屏幕使用时间”那样）；高度由 paintWeek 按比例写进 --ut-week-avg。
        const weekAverage=make('span','ut-week-average');weekAverage.hidden=true;weekAverage.setAttribute('aria-hidden','true');weekDays.append(weekAverage);
        week.append(weekPrev,weekDays,weekNext);
        const summaryMain=make('div','ut-summary-main');summaryMain.append(hero,filterNote);
        summary.append(summaryHead,summaryMain,week);
        // 全天时间条：指向查看，点一下跳到下方时间轴里那一段。
        const ribbonWrap=make('div','ut-ribbon-wrap'),ribbon=make('div','ut-ribbon'),ribbonRuns=make('div','ut-ribbon-runs'),ribbonScope=make('span','ut-ribbon-scope'),nowMark=make('span','ut-ribbon-now'),ribbonTicks=make('div','ut-ribbon-ticks'),ribbonLegend=make('div','ut-legend ut-ribbon-legend');
        // 选中的那一段：两边盖一层淡色（聚光），和“选中的小时”的黑框区分开。
        const ribbonPick=make('span','ut-ribbon-pick'),pickBefore=make('span','ut-ribbon-shade'),pickAfter=make('span','ut-ribbon-shade'),ribbonFuture=make('span','ut-ribbon-future');ribbonPick.append(pickBefore,pickAfter);
        ribbon.tabIndex=0;ribbon.setAttribute('role','group');ribbon.setAttribute('aria-label',T('一天的时间分布：点一下查看那一段用了哪些应用；方向键逐段查看，回车在时间轴中查看；加减号缩放，0 还原'));ribbonScope.hidden=true;nowMark.hidden=true;nowMark.setAttribute('aria-hidden','true');ribbonScope.setAttribute('aria-hidden','true');
        ribbonPick.hidden=ribbonFuture.hidden=true;ribbonPick.setAttribute('aria-hidden','true');ribbonFuture.setAttribute('aria-hidden','true');
        // 点一下：在时间条下面写出这一段用了哪些应用，不跳走；需要时再点“在时间轴中查看”。
        const inspect=make('div','ut-inspect'),inspectHead=make('div','ut-inspect-head'),inspectTime=make('strong','ut-inspect-time'),inspectTotal=make('span','ut-inspect-total'),inspectClose=iconButton('×',T('关闭'),()=>clearInspect(),'ut-inspect-close');
        const inspectApps=make('ul','ut-inspect-apps'),inspectGo=button(T('在时间轴中查看'),()=>goInspected(),'ut-link ut-inspect-go');
        inspect.hidden=true;inspect.setAttribute('aria-live','polite');inspectHead.append(inspectTime,inspectTotal,inspectClose);inspect.append(inspectHead,inspectApps,inspectGo);
        // 手机上按住（或直接左右拖动）时间条：上方的放大镜跟着手指，显示前后一小时的细节。
        const loupe=make('div','ut-loupe'),loupeLabel=make('div','ut-loupe-label'),loupeTrack=make('div','ut-loupe-track'),loupeRuns=make('div','ut-loupe-runs'),loupeCursor=make('span','ut-loupe-cursor'),loupeEdges=make('div','ut-loupe-edges'),loupeFrom=make('span'),loupeTo=make('span');
        loupe.hidden=true;loupe.setAttribute('aria-hidden','true');loupeTrack.append(loupeRuns,loupeCursor);loupeEdges.append(loupeFrom,loupeTo);loupe.append(loupeLabel,loupeTrack,loupeEdges);
        const ribbonFoot=make('div','ut-timebar-foot'),ribbonZoomNote=make('div','ut-zoom-note');ribbonFoot.append(ribbonLegend,ribbonZoomNote);
        ribbon.append(ribbonRuns,ribbonFuture,ribbonScope,ribbonPick,nowMark);ribbonWrap.append(loupe,ribbon,ribbonTicks,inspect,ribbonFoot);ribbonWrap.hidden=true;summary.append(ribbonWrap);
        // 概览默认展开（两端都是）。收起期间时间条量不到宽度，展开时按实际宽度重画一次。
        const summaryFold=foldable(summary,summaryHead,T('活跃使用'),{open:true,classes:{name:'ut-hero-label'},onToggle:open=>{if(open&&line.entries.length)renderRibbon();}}),heroLabel=summaryFold.name;

        // ---------- 使用热力图：每列一小时，从上到下每 5 分钟一个圆点；零星的使用也看得见 ----------
        // 默认收起：只有标题和占比，点整个卡片展开（这次打开应用期间保持展开）；展开后点标题这一行收起。
        const dotsCard=make('section','ut-card ut-dots'),dotsHead=make('div','ut-card-head ut-dots-head'),dotScale=make('div','ut-dot-scale');
        dotScale.setAttribute('aria-hidden','true');dotScale.append(make('span','ut-dot-scale-label',T('少',null,'heatScale')));
        for(const level of [0,1,2,3,4]){const sample=make('span','ut-dot');sample.dataset.level=String(level);sample.dataset.band='a';dotScale.append(sample);}
        dotScale.append(make('span','ut-dot-scale-label',T('多',null,'heatScale')));dotsHead.append(dotScale);
        const dotsSide=make('div','ut-dots-side'),dotsShare=make('div','ut-dots-share'),dotsShareValue=make('strong','ut-dots-share-value'),dotsShareLabel=make('span','ut-dots-share-label');
        dotsShare.append(dotsShareValue,dotsShareLabel);
        const dotsInfo=make('div','ut-dots-info'),dotsInfoTime=make('strong','ut-dots-info-time'),dotsInfoText=make('span','ut-dots-info-text'),dotsInfoApps=make('ul','ut-dots-apps');
        dotsInfo.setAttribute('aria-live','polite');dotsInfo.append(dotsInfoTime,dotsInfoText,dotsInfoApps);dotsSide.append(dotsShare,dotsInfo);
        const dotsGrid=make('div','ut-dot-grid'),dotsAxis=make('div','ut-dot-axis');
        dotsGrid.tabIndex=0;dotsGrid.setAttribute('role','group');dotsAxis.setAttribute('aria-hidden','true');
        dotsCard.append(dotsHead,dotsSide,dotsGrid,dotsAxis);dotsCard.hidden=true;
        // 收起时不画点（展开时才画），几块内容同时标成 hidden。
        const showDotParts=open=>{dotsSide.hidden=dotsGrid.hidden=dotsAxis.hidden=dotScale.hidden=!open;};
        const dotsFold=foldable(dotsCard,dotsHead,T('使用热力图'),{open:Boolean(options.openDots),summary:false,classes:{toggle:'ut-dots-toggle',name:'ut-dots-name',summary:'ut-dots-summary'},onToggle:open=>{hoverDot=-1;showDotParts(open);renderDots();}});
        showDotParts(dotsFold.open);

        // ---------- 可收起的卡片 ----------
        // 五张卡片（概览、使用热力图、每小时、应用、时段明细）都用这一个函数：标题行是一个按钮（小箭头 + 标题 + 收起时的一句摘要），整行都能点；
        // 收起时只剩这一行，整张卡片都能点开；展开时内容轻轻淡入。各卡片各记各的，这次打开应用期间保持（30 秒自动刷新、换日期都不变）。
        // settings.open：开始时是否展开；settings.classes：给按钮 / 标题 / 摘要再加的类名（原有的类名，测试和样式仍在用）；settings.onToggle：展开或收起之后要做的事；
        // settings.summary：false 表示收起时不写摘要（用户 2026-12-03：除了概览，另外四张收起时右侧的说明“都没什么用”，删掉）。
        function foldable(card,head,name,settings={}){
            const extra=part=>settings.classes?.[part]?' '+settings.classes[part]:'';
            const title=make('h3','ut-fold-title'),toggle=make('button','ut-fold-toggle'+extra('toggle')),chevron=make('span','ut-fold-chevron','›'),label=make('span','ut-fold-label'),nameText=make('span','ut-fold-name'+extra('name'),name),summaryText=make('span','ut-fold-summary'+extra('summary'));
            toggle.type='button';chevron.setAttribute('aria-hidden','true');label.append(nameText,summaryText);toggle.append(chevron,label);title.append(toggle);head.prepend(title);card.classList.add('ut-fold');
            const state={open:settings.open!==false,name:nameText,summary:summaryText,toggle,set};
            // settings.summary 为 false：收起时标题旁不写说明（只有概览那一张写当天时长和对比）。
            const apply=()=>{card.classList.toggle('is-open',state.open);toggle.setAttribute('aria-expanded',String(state.open));summaryText.hidden=state.open||settings.summary===false;};
            function set(open){
                open=Boolean(open);if(state.open===open)return;state.open=open;hideTip();apply();
                // 重新触发一次淡入：先去掉类名、强制重排，再加上。
                card.classList.remove('is-unfolding');if(open){void card.offsetWidth;card.classList.add('is-unfolding');}
                settings.onToggle?.(open);
            }
            const flip=()=>set(!state.open);
            toggle.onclick=flip;
            // 标题这一行整行都能点；行里另有的按钮（上一小时 / 下一小时、全天）照常做自己的事，不收起卡片。
            head.addEventListener('click',event=>{if(toggle.contains(event.target)||event.target.closest('button,a,input,select,.ut-fold-keep'))return;flip();});
            card.addEventListener('click',event=>{if(!state.open&&!head.contains(event.target))flip();});
            card.addEventListener('animationend',event=>{if(event.animationName==='ut-fold-in')card.classList.remove('is-unfolding');});
            apply();return state;
        }

        // ---------- 每小时 ----------
        // 每小时、应用两张卡片：手机默认收起，电脑默认展开（options.foldCards）。
        const hoursCard=make('section','ut-card ut-hours'),hoursHead=make('div','ut-card-head'),legend=make('div','ut-legend');
        hoursHead.append(legend);
        const chart=make('div','ut-hour-chart'),yAxis=make('div','ut-hour-y'),plot=make('div','ut-hour-plot'),hourColumns=make('div','ut-hour-columns'),xAxis=make('div','ut-hour-x');
        for(const label of [T('{m} 分',{m:60}),T('{m} 分',{m:30}),'0'])yAxis.append(make('span','',label));
        for(const level of [1,0.5])plot.append(Object.assign(make('span','ut-gridline'),{style:'--level:'+level}));
        plot.append(hourColumns);chart.append(yAxis,plot,xAxis);hourColumns.setAttribute('role','group');hourColumns.setAttribute('aria-label',T('每小时活跃时长，选择一小时查看明细'));
        const hoursHint=make('p','ut-hint',T('点一根柱子，在下方查看那一小时的时间轴'));
        hoursCard.append(hoursHead,chart,hoursHint);const hoursFold=foldable(hoursCard,hoursHead,T('每小时'),{open:!options.foldCards,summary:false});

        // ---------- 应用 ----------
        const appsCard=make('section','ut-card ut-apps'),appsHead=make('div','ut-card-head');
        const appList=make('ol','ut-app-list'),appsMore=button('',()=>{appsExpanded=!appsExpanded;renderApps();},'ut-link ut-apps-more');
        appsCard.append(appsHead,appList,appsMore);const appsFold=foldable(appsCard,appsHead,T('应用'),{open:!options.foldCards,summary:false});
        const grid=make('div','ut-grid');grid.append(hoursCard,appsCard);

        // ---------- 时段明细 ----------
        const detail=make('section','ut-card ut-detail'),detailHead=make('div','ut-card-head ut-detail-head'),detailNav=make('div','ut-detail-nav ut-fold-keep');
        const earlier=iconButton('‹',T('上一小时'),()=>moveColumn(-1),'ut-step'),later=iconButton('›',T('下一小时'),()=>moveColumn(1),'ut-step'),wholeDay=button(T('全天'),()=>selectColumn(-1),'ut-chip');
        // 标题行和其余卡片一样（小箭头 + 标题，点一下收起）；“上一小时 / 下一小时”紧跟在标题后面，“全天”在这一行最右边；“时间轴 / 明细”放到下面的筛选行。窄屏上这一行也不换行。
        detailNav.append(earlier,later);
        // 两种看法：时间轴（按段落叙述一天）和明细（逐段连续记录）。
        const modeGroup=make('div','ut-mode');modeGroup.setAttribute('role','group');modeGroup.setAttribute('aria-label',T('查看方式'));
        const modeButtons=[['timeline',T('时间轴')],['sessions',T('明细')]].map(([value,label])=>{const control=button(label,()=>setMode(value),'ut-mode-button');control.dataset.mode=value;modeGroup.append(control);return control;});
        detailHead.append(detailNav,wholeDay);
        const filters=make('div','ut-filters'),searchInput=make('input','ut-search');searchInput.type='search';let searchTimer;
        searchInput.oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{search=searchInput.value.trim().toLocaleLowerCase();limit=80;entryLimit=120;renderRibbon();renderDetail();},150);};
        const stateSelect=make('select','ut-select');stateSelect.setAttribute('aria-label',T('筛选状态'));stateSelect.onchange=()=>{stateFilter=stateSelect.value;limit=80;entryLimit=120;renderDetail();renderSummary();renderRibbon();};
        const count=make('span','ut-muted ut-count');filters.append(searchInput,stateSelect,count,modeGroup);
        const strip=make('div','ut-strip'),stripRuns=make('div','ut-strip-runs'),stripTicks=make('div','ut-strip-ticks'),stripZoomNote=make('div','ut-zoom-note ut-strip-zoom');strip.tabIndex=0;strip.append(stripRuns);
        const sessions=make('ol','ut-sessions'),more=button('',()=>{limit+=80;renderDetail();},'ut-link ut-more');sessions.setAttribute('aria-label',T('连续使用明细'));
        const entriesList=make('ol','ut-entries'),entriesMore=button('',()=>{entryLimit+=120;renderDetail();},'ut-link ut-more');entriesList.setAttribute('aria-label',T('时间轴'));entriesMore.hidden=true;
        detail.append(detailHead,filters,strip,stripTicks,stripZoomNote,entriesList,entriesMore,sessions,more);
        // 时段明细默认展开（两端都是）；标题随所选时段和看法变化，收起时标题旁写“N 段使用”这类计数。
        const detailFold=foldable(detail,detailHead,T('全天时间轴'),{open:!options.foldDetail,summary:false,classes:{name:'ut-detail-title'}}),detailTitle=detailFold.name;
        const footnote=make('p','ut-footnote');footnote.hidden=true;
        const tooltip=make('div','ut-tooltip');tooltip.hidden=true;tooltip.setAttribute('role','tooltip');
        host.replaceChildren(toolbar,statusLine,notice,message,summary,dotsCard,grid,detail,footnote);
        // 数据还没读到时先把这一周的 7 格标好（周几、几号）。
        paintWeek();
        // 提示框挂在 body 上，固定定位不受外层滚动容器影响。
        tooltip.classList.add('chronicle-usage-tooltip');document.body.append(tooltip);

        // ---------- 图标（按需读取，只缓存在内存） ----------
        const iconCache=new Map(),iconQueue=new Map(),iconPending=new Map(),iconFlights=new Map();let iconBytes=0,iconEpoch=0,iconScope='',iconSequence=0,iconPumpQueued=false;
        const ICON_LIMIT=256,ICON_BYTES=4*1024*1024,ICON_TTL=300000;
        function cachedIcon(cacheKey){const entry=iconCache.get(cacheKey);if(!entry)return null;if(Date.now()-entry.time>ICON_TTL){iconBytes-=entry.value?.length||0;iconCache.delete(cacheKey);return null;}iconCache.delete(cacheKey);iconCache.set(cacheKey,entry);return entry;}
        function storeIcon(cacheKey,value){const previous=iconCache.get(cacheKey);if(previous)iconBytes-=previous.value?.length||0;iconCache.delete(cacheKey);iconCache.set(cacheKey,{value,time:Date.now()});iconBytes+=value?.length||0;while(iconCache.size>ICON_LIMIT||iconBytes>ICON_BYTES){const key=iconCache.keys().next().value,entry=iconCache.get(key);iconBytes-=entry.value?.length||0;iconCache.delete(key);}}
        function applyBadgeIcon(node,value){
            if(!value||!node.isConnected)return;let image=node.querySelector('.ut-app-icon');if(image?.getAttribute('src')===value)return;
            if(!image){image=make('img','ut-app-icon');image.alt='';image.draggable=false;image.setAttribute('aria-hidden','true');image.decoding='async';node.append(image);}
            image.onload=()=>{if(!node.isConnected||disposed)return;node.classList.add('has-icon');};
            image.onerror=()=>{if(disposed||!node.isConnected)return;image.remove();node.classList.remove('has-icon');storeIcon(node.dataset.iconKey,null);};image.src=value;
        }
        function iconContext(){const scope=selectedPlatform+'|'+deviceId+'|'+selectedDate+'|'+timeZone;if(scope!==iconScope){iconScope=scope;iconEpoch++;iconQueue.clear();iconPending.clear();}}
        function queueIcon(key,name){
            if(typeof adapter.icons!=='function'||!key||String(key).length>256||/[\\/\0]/.test(key))return;
            const cacheKey=selectedPlatform+'|'+key;if(cachedIcon(cacheKey)||iconPending.get(cacheKey)===iconEpoch||iconQueue.size>=ICON_LIMIT)return;
            iconPending.set(cacheKey,iconEpoch);iconQueue.set(cacheKey,{key,name:/[\\/\0]/.test(name)?'':String(name||'').slice(0,192),platform:selectedPlatform,cacheKey,epoch:iconEpoch});
            if(!iconPumpQueued){iconPumpQueued=true;Promise.resolve().then(()=>{iconPumpQueued=false;pumpIcons();});}
        }
        function pumpIcons(){
            if(disposed||typeof adapter.icons!=='function')return;
            while(iconFlights.size<2&&iconQueue.size){const batch=[];for(const [key,item]of iconQueue){iconQueue.delete(key);if(item.epoch===iconEpoch)batch.push(item);if(batch.length===64)break;}if(!batch.length)continue;
                const id=++iconSequence,epoch=iconEpoch;let timeout;const timed=new Promise(resolve=>{timeout=setTimeout(()=>resolve({icons:{}}),8000);});iconFlights.set(id,{timeout});
                Promise.race([Promise.resolve().then(()=>adapter.icons({apps:batch.map(({key,name})=>({key,name})),platform:batch[0].platform})),timed]).then(result=>{
                    if(disposed||epoch!==iconEpoch)return;const accepted=new Map();for(const item of batch){const candidate=result?.icons?.[item.key],value=typeof candidate==='string'&&candidate.length<=256*1024&&/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(candidate)?candidate:null;storeIcon(item.cacheKey,value);if(value)accepted.set(item.cacheKey,value);}
                    for(const node of host.querySelectorAll('.ut-badge')){const value=accepted.get(node.dataset.iconKey);if(value)applyBadgeIcon(node,value);}
                }).catch(()=>{if(!disposed&&epoch===iconEpoch)for(const item of batch)storeIcon(item.cacheKey,null);}).finally(()=>{clearTimeout(timeout);iconFlights.delete(id);for(const item of batch)if(iconPending.get(item.cacheKey)===item.epoch)iconPending.delete(item.cacheKey);pumpIcons();});
            }
        }
        function badge(key,name){
            const appearance=appAppearance(key,name),node=make('span','ut-badge'),glyph=make('span','ut-badge-glyph',appearance.glyph);node.append(glyph);
            node.style.setProperty('--ut-app',appearance.color);node.setAttribute('aria-hidden','true');node.dataset.iconKey=selectedPlatform+'|'+key;
            const entry=cachedIcon(node.dataset.iconKey);if(entry?.value)Promise.resolve().then(()=>applyBadgeIcon(node,entry.value));else if(!entry)queueIcon(key,name);return node;
        }

        // ---------- 数据整理 ----------
        function appKeyOf(row){return row.state==='active'?appIdentity(row):'';}
        function colorFor(key){return palette.get(key)||null;}
        function assignPalette(apps){
            // 当天前几名应用各用一种颜色；颜色跟着应用走，撞色时顺延到下一个未用的颜色。
            palette=new Map();const used=new Set();
            for(const app of apps.slice(0,TOP_APPS)){let color=appColor(app.key,app.name);if(used.has(color))color=APP_COLORS.find(item=>!used.has(item))||color;used.add(color);palette.set(app.key,color);}
        }
        function rowMatches(row){
            if(!matchesState(row,stateFilter))return false;
            if(appFilter&&(row.state!=='active'||appIdentity(row)!==appFilter))return false;
            return !search||(row.appName+' '+(row.title||'')+' '+stateLabel(row.state)).toLocaleLowerCase().includes(search);
        }
        function buildColumns(){
            columns=[];dots={points:[],columns:[]};if(!bucketsApi)return;
            dots=bucketsApi.summarizeDots(rows,daySpan,{now:Date.now(),timeZone});
            for(const column of dots.columns){
                const apps=new Map();let active=0,elapsed=0,future=0,idle=0,away=0;
                for(const point of column.points){
                    elapsed+=point.elapsedMs;future+=point.futureMs;active+=point.byState.active||0;idle+=point.byState.idle||0;away+=(point.byState.locked||0)+(point.byState.display_off||0)+(point.byState.sleep||0);
                    for(const group of point.groups){if(group.state!=='active')continue;const key=group.bundleId||group.appName||'未识别应用',app=apps.get(key)||{key,name:group.appName||T('未识别应用'),ms:0};app.ms+=group.ms;apps.set(key,app);}
                }
                columns.push({start:column.start,end:column.end,hour:Number(column.hour),label:column.label,active,elapsed,future,idle,away,apps:Array.from(apps.values()).sort((a,b)=>b.ms-a.ms)});
            }
        }
        function columnActive(column){return appFilter?(column.apps.find(app=>app.key===appFilter)?.ms||0):column.active;}

        // ---------- 渲染：工具栏与状态 ----------
        function renderToolbar(){
            const today=localDate(new Date(),timeZone),{m,d,y,weekday}=dateParts(selectedDate);
            dateMain.textContent=T('{m|month}月{d}日 周{w|weekday}',{m,d,w:weekday});
            dateSub.textContent=selectedDate===today?T('今天'):selectedDate===shiftDate(today,-1)?T('昨天'):(y!==dateParts(today).y?T('{y}年',{y}):'');
            dateSub.hidden=!dateSub.textContent;dateInput.value=selectedDate;dateInput.max=today;
            next.disabled=selectedDate>=today;todayButton.hidden=selectedDate===today;
            if(back){const show=selectedDate===today&&back.visible(selectedDate);backButton.hidden=!show;if(show){Jump.fill(backButton,Jump.dayText(back.target),Jump.dayLabel(back.target));backButton.append(make('span','return-jump-short',Jump.dayShort(back.target)));}}
            deviceGroup.replaceChildren();
            if(!devices.length){deviceGroup.append(make('span','ut-muted',T('还没有记录设备')));return;}
            for(const item of devices){
                const label=deviceLabel(item),control=button(label,()=>{if(String(item.id)===deviceId)return;deviceId=String(item.id);resetSelection();refresh();},'ut-device');
                control.setAttribute('aria-pressed',String(String(item.id)===deviceId));control.title=String(item.name||item.deviceName||item.id);deviceGroup.append(control);
            }
        }
        function deviceLabel(item){
            const name=String(item.name||item.deviceName||item.id||''),platform=item.platform||(String(item.id).startsWith('android-')?'android':'');
            const short=name.split(/\s+·\s+|\s*\(/)[0].trim();
            if(short&&short.length<=16)return short;
            return platform==='android'?T('手机'):platform==='win32'?'Windows':platform==='darwin'?'Mac':short.slice(0,14)+'…';
        }
        function renderStatus(value){
            status=value||{};
            const sync=status.sync?.status==='deferred'?T('稍后自动同步'):status.sync?.status==='error'?T('同步未成功，记录保留在本机'):status.sync?.status==='syncing'?T('正在同步'):status.sync?.status==='ok'&&status.sync.lastSyncedAt?T('已同步 {time}',{time:new Date(status.sync.lastSyncedAt).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit'})}):status.sync?.status==='disabled'?T('未开启云同步'):'';
            const config={...status,...status.settings},enabled=status.enabled??status.settings?.enabled;let text,tone='ok',hint='';
            if(status.captureState==='plugin-unavailable'){text=T('当前安装包缺少使用时间组件，请安装最新版岁时');tone='warn';}
            else if(adapter.readOnly||status.captureSupported===false){text=T('查看各设备同步来的记录（这台设备不记录）');tone='idle';}
            else if(status.platform==='android'){
                const granted=status.permission==='granted'||status.usagePermission==='granted'||status.usageAccessGranted===true;
                if(!granted){text=T('尚未开启“使用情况访问”权限');tone='warn';hint=T('在菜单 → 记录中开启后才会开始记录。');}
                else if(enabled===false){text=T('记录已暂停');tone='idle';}
                else text=config.recordApplications===false&&config.recordScreenState===false?T('记录范围都已关闭'):config.recordApplications===false?T('正在记录屏幕状态'):config.recordScreenState===false?T('正在记录应用时间'):T('正在记录');
            }else{
                text=enabled===false?T('记录已暂停'):enabled===true?T('正在记录'):T('从开启时开始记录，不补过去的活动');tone=enabled===true?'ok':'idle';
                if(enabled&&config.recordApplications===false)text=T('正在记录屏幕状态（不记应用名称）');
                else if(enabled&&config.recordTitles&&status.platform!=='win32'&&status.titlePermission!=='granted')hint=T('窗口标题需要“辅助功能”授权，可在菜单 → 记录中开启。');
            }
            if(status.captureState==='starting'){text=T('正在启动记录…');tone='idle';}
            if(status.error||status.captureState==='error'){text=T('记录暂不可用，请在菜单 → 记录中检查');tone='warn';}
            statusText.textContent=text+(sync?' · '+sync:'');statusLine.dataset.tone=tone;
            notice.hidden=!hint;notice.textContent=hint;
        }
        function showMessage(text){message.hidden=!text;message.textContent=text||'';}

        // ---------- 渲染：概览与这一周的柱子 ----------
        function activeTotal(){return appFilter?(day.apps.find(app=>app.key===appFilter)?.ms||0):(day.byState.active||0);}
        function renderSummary(){
            heroLabel.textContent=android()?T('亮屏使用'):T('活跃使用');
            const total=activeTotal();heroValue.textContent=rows.length?span(total):T('暂无记录');
            heroValue.classList.toggle('is-empty',!rows.length);
            // “几点开始 · 最后几点 · 锁屏 / 熄屏多久”那一行已按用户要求去掉（2026-12-03）：这些在下面的时间条和图例里看得到。
            const app=appFilter&&day.apps.find(item=>item.key===appFilter);
            filterNote.hidden=!appFilter;filterText.textContent=app?T('只看 {app}',{app:app.name}):'';
            renderDelta();
        }
        function weekKey(date){return deviceId+'|'+timeZone+'|'+date;}
        // 一周从周日开始（和月历一致）：那一天所在的周日，以及周日到周六这 7 天。
        function weekStart(date){return shiftDate(date,-dateParts(date).weekday);}
        function weekDates(date){const first=weekStart(date);return Array.from({length:7},(_,index)=>shiftDate(first,index));}
        function summarizeDay(prepared,date){
            const start=prepared.span.start,intervals=[];let active=0;
            for(const row of prepared.rows){if(row.state!=='active')continue;active+=row.end-row.start;const last=intervals.at(-1),from=row.start-start,to=row.end-start;if(last&&last[1]===from)last[1]=to;else intervals.push([from,to]);}
            // final：这一天已经过完，结果不会再变；还没过完的一天（今天）下次要重新读取，柱子才不会停在旧数上。
            return {date,active,intervals,hasData:prepared.rows.some(row=>row.state!=='unknown'),final:Date.now()>=prepared.span.end};
        }
        function activeBefore(entry,cutoff){let total=0;for(const [from,to] of entry.intervals){if(from>=cutoff)break;total+=Math.min(to,cutoff)-from;}return total;}
        async function loadWeek(){
            const id=++weekRequest,today=localDate(new Date(),timeZone),scope=deviceId+'|'+selectedDate;
            // 要读两批：这一周里已经到了的日子（画柱子、算日均），和前一周的 7 天（“比上周……”那句对比要用）。每天只读一次；先读这一周的。
            const dates=[...new Set([...weekDates(selectedDate).filter(date=>date<=today),...weekDates(shiftDate(selectedDate,-7))])].filter(date=>date!==selectedDate);
            weekCache.set(weekKey(selectedDate),summarizeDay(day,selectedDate));renderWeek();
            for(const date of dates){
                // 已经过完的日子读过一次就不再读；今天不是选中的那天时，每次刷新重新读。
                const cached=weekCache.get(weekKey(date));if(cached&&(cached.final||cached.failed))continue;
                try{const result=await adapter.query({date,deviceId});if(disposed||id!==weekRequest||scope!==deviceId+'|'+selectedDate)return;
                    const zone=validTimeZone(result?.timeZone||result?.segments?.[0]?.timeZone||timeZone);weekCache.set(weekKey(date),summarizeDay(prepare(result?.segments,date,Date.now(),zone),date));}
                catch(_){weekCache.set(weekKey(date),{date,active:0,intervals:[],hasData:false,failed:true});}
                renderWeek();
            }
            if(weekCache.size>120)for(const key of Array.from(weekCache.keys()).slice(0,weekCache.size-120))weekCache.delete(key);
        }
        // 柱子固定画选中那天所在的一周（周日到周六）：点同一周里的日子只换选中，窗口不动；还没到的日子只留空柱槽，不能点。
        // 每格两行标注，写法一律相同：上面周几（今天写“今天”），下面几号（每月 1 号写成“月/日”，跨月时看得出）。柱高按这一周里最多的那天为满（至少按 1 小时算满）。
        function paintWeek(){
            const today=localDate(new Date(),timeZone),dates=weekDates(selectedDate),thisWeek=weekStart(today);
            const stats=weekStats(),entries=dates.map(date=>date>today?null:weekCache.get(weekKey(date))),max=Math.max(3600000,stats?.average||0,...entries.map(entry=>entry?.active||0));
            weekAverage.hidden=!stats;if(stats)weekAverage.style.setProperty('--ut-week-avg',String(Math.max(0,Math.min(1,stats.average/max))));
            const dayText=date=>{const {m,d}=dateParts(date);return T('{m|month}月{d}日',{m,d});},first=dateParts(dates[0]),last=dateParts(dates[6]);
            week.setAttribute('aria-label',dates[0]===thisWeek?T('本周'):dates[0]===shiftDate(thisWeek,-7)?T('上周'):T('{from}–{to}这一周',{from:dayText(dates[0]),to:first.m===last.m?T('{d}日',{d:last.d}):dayText(dates[6])}));
            weekNext.disabled=dates[0]>=thisWeek;
            for(const [index,date] of dates.entries()){
                const {cell,fill,name,number}=weekCells[index],entry=entries[index],{m,d,weekday}=dateParts(date),selected=date===selectedDate,future=date>today;
                cell.dataset.date=date;cell.disabled=future;cell.setAttribute('aria-pressed',String(selected));cell.classList.toggle('is-today',date===today);cell.classList.toggle('is-future',future);
                if(date===today)cell.setAttribute('aria-current','date');else cell.removeAttribute('aria-current');
                fill.style.height=entry?Math.max(entry.active?6:0,entry.active/max*100)+'%':'0%';
                name.textContent=date===today?T('今天'):T('周{w|weekday}',{w:weekday});number.textContent=d===1?m+'/'+d:String(d);
                const text=T('{time}，{m|month}月{d}日 周{w|weekday}',{time:future?T('尚未到来'):entry?span(entry.active):T('读取中'),m,d,w:weekday});cell.setAttribute('aria-label',text);cell.title=text;
            }
            // “下一周”刚被禁用时如果焦点还在它上面，挪到选中的那一天，键盘可以接着操作。
            if(weekNext.disabled&&document.activeElement===weekNext)weekCells[dates.indexOf(selectedDate)]?.cell.focus();
        }
        function renderWeek(){paintWeek();renderDelta();}
        // 翻到上一周 / 下一周：选中那一周里同一个星期几；下一周的那天还没到就选今天。已经是本周时不再往后翻。
        function shiftWeek(delta){
            const today=localDate(new Date(),timeZone);if(delta>0&&weekStart(selectedDate)>=weekStart(today))return;
            const target=shiftDate(selectedDate,delta*7);goToDate(target>today?today:target);
        }
        // 卡片收起时标题旁的一句：当天时长和与前几天的对比（按应用筛选时先写“只看某应用”）；没有记录时写“暂无记录”。
        function summaryLine(){
            if(!rows.length)return T('暂无记录');
            const app=appFilter&&day.apps.find(item=>item.key===appFilter),parts=[span(activeTotal())];
            if(app)parts.unshift(T('只看 {app}',{app:app.name}));
            if(!heroDelta.hidden&&heroDelta.textContent)parts.push(heroDelta.textContent);
            return parts.join(' · ');
        }
        function renderDelta(){paintDelta();summaryFold.summary.textContent=summaryLine();}
        // 这一周的日均，以及和前一周的比较（用户 2026-12-03：“这一周的平均时间应该画条横线……使用时间的变化固定和前一周比较得了”）。
        //   average：这一周已有记录的那些天的平均（今天按到现在为止的时长算），柱子上的虚线画的就是它；
        //   diff：和前一周相同的那几天相比，平均每天多 / 少多少。今天只算到现在这个时刻，前一周对应的那天也只算到同一时刻，
        //         这样一周刚开始时不会因为“今天还没过完”显得比上周少一大截。前一周没有能对上的记录时是 null。
        function weekStats(){
            const today=localDate(new Date(),timeZone),cutoff=Math.max(0,Date.now()-bounds(today,timeZone).start);
            const days=weekDates(selectedDate).filter(date=>date<=today).map(date=>({date,entry:weekCache.get(weekKey(date))})).filter(item=>item.entry?.hasData);
            if(!days.length)return null;
            let mine=0,theirs=0,pairs=0,partial=false;
            for(const item of days){const previous=weekCache.get(weekKey(shiftDate(item.date,-7)));if(!previous?.hasData)continue;mine+=item.entry.active;theirs+=item.date===today?activeBefore(previous,cutoff):previous.active;pairs++;if(item.date===today)partial=true;}
            // partial：比较里有没有“今天”这一天（它只算到现在这个时刻）。
            return {average:days.reduce((sum,item)=>sum+item.entry.active,0)/days.length,days:days.length,pairs,partial,diff:pairs?(mine-theirs)/pairs:null};
        }
        function paintDelta(){
            const stats=appFilter?null:weekStats();
            if(!stats){heroDelta.textContent='';heroDelta.hidden=true;heroDelta.removeAttribute('title');delete heroDelta.dataset.direction;return;}
            const current=weekStart(selectedDate)===weekStart(localDate(new Date(),timeZone)),average={time:span(stats.average)},parts=[current?T('本周日均 {time}',average):T('这一周日均 {time}',average)];
            if(stats.diff!==null){
                const amount={time:span(Math.abs(stats.diff))},flat=Math.abs(stats.diff)<5*60000;
                parts.push(current?(flat?T('和上周差不多'):stats.diff>0?T('比上周多 {time}',amount):T('比上周少 {time}',amount)):(flat?T('和前一周差不多'):stats.diff>0?T('比前一周多 {time}',amount):T('比前一周少 {time}',amount)));
                heroDelta.dataset.direction=flat?'flat':stats.diff>0?'up':'down';
            }else delete heroDelta.dataset.direction;
            heroDelta.hidden=false;heroDelta.textContent=parts.join(' · ');
            heroDelta.title=stats.diff===null?T('这一周有记录的 {n} 天的平均',{n:stats.days}):stats.partial?T('这一周有记录的 {n} 天的平均；和前一周相同的 {m} 天相比，今天只算到现在这个时刻',{n:stats.days,m:stats.pairs}):T('这一周有记录的 {n} 天的平均；和前一周相同的 {m} 天相比',{n:stats.days,m:stats.pairs});
        }

        // ---------- 渲染：每小时柱状图 ----------
        function renderLegend(){
            legend.replaceChildren();const items=day.apps.slice(0,TOP_APPS);
            for(const app of items){const item=make('span','ut-legend-item');const swatch=make('span','ut-swatch');swatch.style.background=colorFor(app.key);item.append(swatch,make('span','',app.name));legend.append(item);}
            if(day.apps.length>TOP_APPS){const item=make('span','ut-legend-item');item.append(make('span','ut-swatch ut-swatch-other'),make('span','',T('其他应用')));legend.append(item);}
            legend.hidden=!items.length||Boolean(appFilter);
        }
        function renderHours(){
            hourColumns.replaceChildren();xAxis.replaceChildren();
            const count=columns.length||24;hourColumns.style.setProperty('--ut-columns',count);xAxis.style.setProperty('--ut-columns',count);
            for(const [index,column] of columns.entries()){
                const control=make('button','ut-hour');control.type='button';control.dataset.index=String(index);
                const stack=make('span','ut-hour-stack'),hourMs=Math.max(1,column.end-column.start);
                const segments=[];
                if(appFilter){const own=column.apps.find(app=>app.key===appFilter)?.ms||0;if(own)segments.push({ms:own,color:appColor(appFilter,'')});if(column.active-own>0)segments.push({ms:column.active-own,cls:'is-dim'});}
                else{let other=column.active;for(const app of column.apps){const color=colorFor(app.key);if(!color)continue;segments.push({ms:app.ms,color});other-=app.ms;}if(other>1000)segments.push({ms:other,cls:'is-other'});}
                for(const part of segments){const piece=make('span','ut-hour-piece '+(part.cls||''));piece.style.height=Math.min(100,part.ms/3600000*100)+'%';if(part.color)piece.style.background=part.color;stack.append(piece);}
                if(column.future>=column.end-column.start)control.classList.add('is-future');
                control.append(stack);control.setAttribute('aria-pressed',String(index===selectedColumn));
                control.setAttribute('aria-label',columnLabel(column)+T('，')+columnSummary(column));
                // 点柱子是为了看下方那一小时：时段明细收起着的话顺手展开（点热力图的圆点不展开，圆点旁边已有说明）。
                control.onclick=()=>{const target=index===selectedColumn?-1:index;if(target>=0)detailFold.set(true);selectColumn(target);};
                control.onpointerenter=event=>{if(event.pointerType!=='touch')showColumnTip(control,column);};control.onpointerleave=()=>hideTip();
                control.onfocus=()=>showColumnTip(control,column);control.onblur=hideTip;
                control.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const target=event.key==='Home'?0:event.key==='End'?columns.length-1:index+(event.key==='ArrowLeft'?-1:1);hourColumns.children[Math.max(0,Math.min(columns.length-1,target))]?.focus();};
                control.style.setProperty('--ut-share',String(Math.min(1,hourMs/3600000)));
                hourColumns.append(control);
                const tick=make('span','ut-hour-tick',column.hour%3===0||column.label.includes('·')?String(column.label).replace(/^0(\d)/,'$1'):'');xAxis.append(tick);
            }
            hourColumns.classList.toggle('has-selection',selectedColumn>=0);
            renderLegend();
        }
        function columnLabel(column){return hm(column.start,daySpan.end,timeZone)+'–'+hm(column.end,daySpan.end,timeZone);}
        function columnSummary(column){
            if(column.future>=column.end-column.start)return T('尚未到来');
            const active=columnActive(column);if(!active)return android()?T('没有亮屏使用'):T('没有活跃使用');
            return appFilter?span(active):T('活跃 {time}',{time:span(active)})+column.apps.slice(0,3).map(app=>T('，')+app.name+' '+span(app.ms)).join('');
        }
        function showColumnTip(target,column){
            const lines=[columnLabel(column)];
            if(column.future>=column.end-column.start)lines.push(T('尚未到来'));
            else{const active=columnActive(column);lines.push(android()?T('亮屏 {time}',{time:span(active)}):T('活跃 {time}',{time:span(active)}));if(!appFilter)for(const app of column.apps.slice(0,4))lines.push(app.name+' '+span(app.ms));if(column.idle>=60000&&!android())lines.push(T('空闲 {time}',{time:span(column.idle)}));if(column.away>=60000)lines.push(android()?T('锁屏/熄屏 {time}',{time:span(column.away)}):T('离开 {time}',{time:span(column.away)}));}
            showTip(target.getBoundingClientRect(),lines);
        }
        function showTip(rect,lines){
            tooltip.replaceChildren(...lines.map((line,index)=>make(index?'span':'strong','',line)));tooltip.hidden=false;
            const box=tooltip.getBoundingClientRect(),view=document.documentElement;
            const left=Math.max(8,Math.min(view.clientWidth-box.width-8,rect.left+rect.width/2-box.width/2)),top=rect.top-box.height-8<8?rect.bottom+8:rect.top-box.height-8;
            tooltip.style.left=left+'px';tooltip.style.top=top+'px';
        }
        function hideTip(){tooltip.hidden=true;}

        // ---------- 渲染：每 5 分钟点阵 ----------
        // 用量分四档：不足 1 分、1–2.5 分、2.5–4 分、4 分以上；没在用的点很淡，尚未到来的只画空心圈，没有记录的画虚圈。
        const DOT_STEPS=[60000,150000,240000];
        function dotLevel(ms){if(!(ms>0))return 0;let level=1;for(const limit of DOT_STEPS)if(ms>=limit)level++;return level;}
        function dotUsed(point){
            if(!point)return 0;if(!appFilter)return point.byState?.active||0;
            let ms=0;for(const group of point.groups||[])if(group.state==='active'&&(group.bundleId||group.appName||'未识别应用')===appFilter)ms+=group.ms;return ms;
        }
        function dotKind(point){
            if(point.futureMs>=point.durationMs)return 'future';
            if(point.elapsedMs>0&&(point.byState?.unknown||0)+(point.byState?.paused||0)>=point.elapsedMs)return 'unknown';
            return '';
        }
        function dotApps(point){
            const apps=new Map();
            for(const group of point.groups||[]){if(group.state!=='active')continue;const key=group.bundleId||group.appName||'未识别应用';if(appFilter&&key!==appFilter)continue;const app=apps.get(key)||{key,name:group.appName||T('未识别应用'),ms:0};app.ms+=group.ms;apps.set(key,app);}
            return Array.from(apps.values()).sort((a,b)=>b.ms-a.ms);
        }
        function dotRange(point){return hm(point.start,daySpan.end,timeZone)+'–'+hm(point.end,daySpan.end,timeZone);}
        function dotStatus(point){
            const kind=dotKind(point);
            if(kind==='future')return T('尚未到来');
            if(kind==='unknown')return (point.byState?.paused||0)>=point.elapsedMs?T('暂停记录'):T('没有记录');
            const used=dotUsed(point);
            if(used>0){const time=span(used,{seconds:true});return appFilter?time:android()?T('亮屏 {time}',{time}):T('活跃 {time}',{time});}
            // 没在用：只有一种状态时顺带说明（锁屏、空闲……）。
            const states=['locked','display_off','sleep','idle'].filter(state=>(point.byState?.[state]||0)>0);
            return (appFilter?T('没有用这个应用'):android()?T('没有亮屏使用'):T('没有使用'))+(states.length===1?' · '+stateLabel(states[0]):'');
        }
        function dotLines(point){
            const lines=[dotRange(point),dotStatus(point)];
            if(!dotKind(point))for(const app of dotApps(point).slice(0,3))lines.push(app.name+' '+span(app.ms,{seconds:true}));
            return lines;
        }
        function usedDots(){return dots.points.filter(point=>!dotKind(point)&&dotUsed(point)>0).length;}
        // 占比：活跃（手机为亮屏）时长占这一天已过去时间的比例；按应用筛选时只算这个应用。
        function dotsShareInfo(){
            const elapsed=Math.max(0,Math.min(Date.now(),daySpan.end)-daySpan.start),used=appFilter?(day.apps.find(app=>app.key===appFilter)?.ms||0):(day.byState.active||0),share=elapsed?used/elapsed*100:0;
            return {used,text:!used?'0%':share<1?'<1%':Math.round(share)+'%',label:appFilter?T('这个应用的占比'):android()?T('亮屏占比'):T('使用占比')};
        }
        function dotsCountText(count){
            if(count)return appFilter?T('{n} 个 5 分钟有用这个应用',{n:count}):android()?T('{n} 个 5 分钟有亮屏使用',{n:count}):T('{n} 个 5 分钟有使用',{n:count});
            return appFilter?T('没有用这个应用'):android()?T('没有亮屏使用'):T('没有使用');
        }
        function renderDots(){
            dotsGrid.replaceChildren();dotsAxis.replaceChildren();
            // 整天都没有记录（或都还没到）时不显示，免得一屏空圈。
            const points=dots.points||[];dotsCard.hidden=!points.length||!rows.length||!points.some(point=>!dotKind(point));
            if(dotsCard.hidden)return;
            if(!dotsFold.open)return;
            const count=dots.columns.length||24,now=Date.now(),inColumn=selectedColumn>=0;
            dotsGrid.style.setProperty('--ut-columns',count);dotsAxis.style.setProperty('--ut-columns',count);dotsGrid.classList.toggle('has-selection',inColumn);
            points.forEach((point,index)=>{
                const node=make('span','ut-dot'),column=dots.columns[point.column],kind=dotKind(point);
                node.style.gridColumn=String(point.column+1);node.style.gridRow=String(point.row+1);
                // 每 6 小时换一种颜色（0–6、12–18 冷色，6–12、18–24 暖色），一眼分出一天的四段。
                node.dataset.band=Math.floor(Number(column?.hour||0)/6)%2?'b':'a';
                node.dataset.level=String(kind?0:dotLevel(dotUsed(point)));if(kind)node.dataset.kind=kind;
                if(now>=point.start&&now<point.end)node.classList.add('is-now');
                if(index===selectedDot)node.classList.add('is-selected');
                if(index===hoverDot||(index===dotCursor&&document.activeElement===dotsGrid))node.classList.add('is-hover');
                dotsGrid.append(node);
            });
            // 选中的小时：那一列垫一道浅底色（放在所有点之后，点的序号与子元素一一对应）。
            if(inColumn&&dots.columns[selectedColumn]){const mark=make('span','ut-dot-column');mark.style.gridColumn=String(selectedColumn+1);mark.setAttribute('aria-hidden','true');dotsGrid.append(mark);}
            dots.columns.forEach((column,index)=>{
                if(Number(column.hour)%3!==0&&!String(column.label).includes('·'))return;
                const tick=make('span','ut-dot-tick',String(column.label).replace(/^0(\d)/,'$1'));tick.style.gridColumn=String(index+1);dotsAxis.append(tick);
            });
            dotsGrid.setAttribute('aria-label',T('使用热力图，每列一小时、从上到下每 5 分钟一个圆点：{summary}。方向键逐个查看，回车选中并在下方查看那一小时',{summary:dotsCountText(usedDots())}));
            renderDotsSide();
        }
        function renderDotsSide(){
            const shareInfo=dotsShareInfo();dotsShareValue.textContent=shareInfo.text;dotsShareLabel.textContent=shareInfo.label;
            const shareTime={time:span(shareInfo.used)};
            dotsShare.title=appFilter?T('这个应用 {time}，占这一天已过去时间的比例',shareTime):android()?T('亮屏 {time}，占这一天已过去时间的比例',shareTime):T('活跃 {time}，占这一天已过去时间的比例',shareTime);
            const point=dots.points[selectedDot];dotsInfoApps.replaceChildren();
            // 没选圆点时只留占比；选了才写那 5 分钟。
            dotsInfo.hidden=!point;
            if(!point){dotsInfoTime.textContent='';dotsInfoText.textContent='';dotsInfoApps.hidden=true;return;}
            dotsInfoTime.textContent=dotRange(point);dotsInfoText.textContent=dotStatus(point);
            const apps=dotKind(point)?[]:dotApps(point).slice(0,3);dotsInfoApps.hidden=!apps.length;
            for(const app of apps){const item=make('li','ut-dots-app');item.append(badge(app.key,app.name),make('span','ut-dots-app-name',app.name),make('span','ut-dots-app-time',span(app.ms,{seconds:true})));dotsInfoApps.append(item);}
        }
        // 按位置找最近的点：点与点之间的空隙也算，手指不必正好按在圆点上。
        function dotAt(event){
            const rect=dotsGrid.getBoundingClientRect(),count=dots.columns.length||24,style=getComputedStyle(dotsGrid);if(!rect.width||!rect.height)return -1;
            const columnGap=parseFloat(style.columnGap)||0,rowGap=parseFloat(style.rowGap)||0,pitchX=(rect.width+columnGap)/count,pitchY=(rect.height+rowGap)/12;
            const column=Math.max(0,Math.min(count-1,Math.floor((event.clientX-rect.left)/pitchX))),row=Math.max(0,Math.min(11,Math.floor((event.clientY-rect.top)/pitchY)));
            return dots.points.findIndex(point=>point.column===column&&point.row===row);
        }
        function showDotTip(index){const node=dotsGrid.children[index],point=dots.points[index];if(!node||!point){hideTip();return;}showTip(node.getBoundingClientRect(),dotLines(point));}
        function markDots(){Array.from(dotsGrid.children).forEach((node,index)=>{if(node.classList.contains('ut-dot'))node.classList.toggle('is-hover',index===hoverDot||(index===dotCursor&&document.activeElement===dotsGrid));});}
        // 选中一个点：旁边写出那 5 分钟，下方切到那一小时（与点柱子相同）；再点一次取消，回到全天。
        function selectDot(index){
            const point=dots.points[index];if(!point)return;
            if(index===selectedDot){selectedDot=-1;selectColumn(-1);return;}
            selectedDot=index;
            if(dotKind(point)==='future'){renderDots();return;}
            selectColumn(point.column);
        }
        dotsGrid.onpointermove=event=>{if(event.pointerType==='touch')return;const index=dotAt(event);if(index===hoverDot)return;hoverDot=index;markDots();if(index<0)hideTip();else showDotTip(index);};
        dotsGrid.onpointerleave=event=>{if(event.pointerType==='touch')return;hoverDot=-1;markDots();hideTip();};
        dotsGrid.onclick=event=>{const index=dotAt(event);if(index<0)return;hideTip();dotCursor=index;selectDot(index);};
        dotsGrid.onkeydown=event=>{
            if(event.key==='Escape'){hideTip();return;}
            const points=dots.points;if(!points.length)return;
            if(event.key==='Enter'||event.key===' '){if(dotCursor<0)return;event.preventDefault();selectDot(dotCursor);dotsGrid.focus();markDots();showDotTip(dotCursor);return;}
            if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();
            let target=dotCursor<0?Math.max(0,selectedDot):dotCursor;const current=points[dotCursor];
            if(event.key==='Home')target=0;else if(event.key==='End')target=points.length-1;
            else if(current){
                const column=current.column+(event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0),row=current.row+(event.key==='ArrowUp'?-1:event.key==='ArrowDown'?1:0);
                const found=points.findIndex(point=>point.column===column&&point.row===row);if(found>=0)target=found;
            }
            dotCursor=target;markDots();showDotTip(dotCursor);
        };
        dotsGrid.onfocus=()=>{if(dotCursor<0)dotCursor=Math.max(0,selectedDot);markDots();};
        dotsGrid.onblur=()=>{markDots();hideTip();};

        // ---------- 渲染：应用排行 ----------
        function renderApps(){
            grid.classList.toggle('apps-expanded',appsExpanded&&day.apps.length>8);
            appList.replaceChildren();
            if(!day.apps.length){appList.append(make('li','ut-empty',android()?T('这一天没有应用前台记录'):T('这一天没有应用使用记录')));appsMore.hidden=true;return;}
            const total=day.byState.active||1,max=day.apps[0].ms||1,shown=appsExpanded?day.apps.length:Math.min(day.apps.length,8);
            for(const app of day.apps.slice(0,shown)){
                const item=make('li'),control=button('',()=>{appFilter=appFilter===app.key?'':app.key;limit=80;entryLimit=120;renderAll();},'ut-app');control.dataset.appKey=app.key;
                control.setAttribute('aria-pressed',String(app.key===appFilter));
                const top=make('span','ut-app-top'),name=make('span','ut-app-name');name.append(badge(app.key,app.name),make('span','ut-app-label',app.name));
                const value=make('span','ut-app-value');value.append(make('span','',span(app.ms)),make('span','ut-app-share',Math.round(app.ms/total*100)+'%'));
                top.append(name,value);const track=make('span','ut-app-track'),fill=make('span','ut-app-fill');fill.style.width=Math.max(2,app.ms/max*100)+'%';const color=colorFor(app.key);if(color)fill.style.setProperty('--ut-fill',color);track.append(fill);
                const share={app:app.name,time:span(app.ms),percent:Math.round(app.ms/total*100)};
                control.append(top,track);control.setAttribute('aria-label',app.key===appFilter?T('{app} {time}，占 {percent}%，已筛选，再点一次取消',share):T('{app} {time}，占 {percent}%',share));
                item.append(control);appList.append(item);
            }
            appsMore.hidden=day.apps.length<=8;appsMore.textContent=appsExpanded?T('收起'):T('显示全部 {n} 个应用',{n:day.apps.length});
        }

        // ---------- 渲染：时段明细 ----------
        // whole：全天（不按显示文字判断，英文界面同样适用）。
        function scope(){const column=columns[selectedColumn];return column?{start:column.start,end:column.end,label:columnLabel(column),whole:false}:{start:daySpan.start,end:daySpan.end,label:T('全天'),whole:true};}
        function scopedRows(range){
            const result=[];for(const row of rows){if(row.end<=range.start)continue;if(row.start>=range.end)break;result.push(row.start>=range.start&&row.end<=range.end?row:{...row,start:Math.max(row.start,range.start),end:Math.min(row.end,range.end)});}
            return result;
        }
        function sessionLabel(bucket){
            const app=bucket.apps?.[0];if(bucket.pureState==='active'&&app)return {primary:app.name||(android()?T('亮屏前台'):T('未识别应用')),key:app.key,appName:app.name};
            if(bucket.pureState)return {primary:stateLabel(bucket.pureState)};
            return {primary:app?app.name:T('多种状态'),key:app?.key,appName:app?.name};
        }
        function rangeText(start,end){const a=hms(start,daySpan.end,timeZone),b=hms(end,daySpan.end,timeZone),seconds=a.slice(0,5)===b.slice(0,5)||end-start<60000;return seconds?a+'–'+b:a.slice(0,5)+'–'+b.slice(0,5);}
        // “N 段使用”这类计数：写在筛选行里。一段也没有时留空（列表里另有说明）。
        function setCount(text){count.textContent=text;}
        function renderDetail(){
            const range=scope(),inScope=scopedRows(range),timelineMode=detailMode==='timeline';
            detailTitle.textContent=range.whole?(timelineMode?T('全天时间轴'):T('全天明细')):(timelineMode?T('{range} 时间轴',{range:range.label}):T('{range} 明细',{range:range.label}));
            for(const control of modeButtons)control.setAttribute('aria-pressed',String(control.dataset.mode===detailMode));
            earlier.hidden=later.hidden=selectedColumn<0;earlier.disabled=selectedColumn<=0;later.disabled=selectedColumn>=columns.length-1||columns[selectedColumn+1]?.future>=(columns[selectedColumn+1]?.end-columns[selectedColumn+1]?.start);
            wholeDay.hidden=selectedColumn<0;
            searchInput.placeholder=android()?T('搜索应用'):T('搜索应用或窗口标题');searchInput.setAttribute('aria-label',searchInput.placeholder);
            // 全天的时间轴有上方的全天时间条；选中某一小时或看明细时，这里显示更细的时间条。
            const showStrip=!timelineMode||selectedColumn>=0;strip.hidden=stripTicks.hidden=stripZoomNote.hidden=!showStrip;if(showStrip)renderStrip(range,inScope);
            sessions.hidden=timelineMode;entriesList.hidden=!timelineMode;
            if(timelineMode){more.hidden=true;sessions.replaceChildren();renderEntries(range);return;}
            entriesMore.hidden=true;entriesList.replaceChildren();
            const matched=inScope.filter(rowMatches);
            let summaryRows=[];
            if(matched.length){try{summaryRows=bucketsApi.summarizeContinuous(matched,range,{now:Date.now(),elapsedEnd:Math.max(range.start,Math.min(range.end,elapsedEnd))}).buckets;}catch(_){summaryRows=[];}}
            const total=matched.reduce((sum,row)=>sum+row.end-row.start,0);
            setCount(summaryRows.length?T('{n} 段 · {time}',{n:summaryRows.length,time:span(total)}):'',range,0);
            sessions.replaceChildren();
            if(!summaryRows.length){sessions.append(make('li','ut-empty',!rows.length?T('这一天还没有使用记录。'):!inScope.length?T('这个时段还没有到来。'):T('没有符合条件的记录。')));more.hidden=true;return;}
            for(const bucket of summaryRows.slice(0,limit))sessions.append(sessionItem(bucket));
            more.hidden=summaryRows.length<=limit;more.textContent=T('再显示 {n} 段',{n:Math.min(80,summaryRows.length-limit)});
        }
        function sessionItem(bucket){
            const label=sessionLabel(bucket),li=make('li','ut-session');li.dataset.state=bucket.pureState||'mixed';
            const time=make('span','ut-session-time',rangeText(bucket.start,bucket.end)),main=make('span','ut-session-main'),title=make('span','ut-session-title');
            if(label.key)title.append(badge(label.key,label.appName));else{const dot=make('span','ut-state-dot');dot.dataset.state=bucket.pureState||'mixed';title.append(dot);}
            title.append(make('strong','',label.primary));
            const flags=new Set();for(const part of bucket.parts){if(part.row.state!=='locked'&&part.row.locked===true)flags.add(T('已锁屏'));if(part.row.state!=='display_off'&&part.row.displayState==='off')flags.add(T('屏幕熄灭'));if(part.row.state==='idle'&&part.row.appName)flags.add(T('前台：{app}',{app:part.row.appName}));}
            for(const flag of flags)title.append(make('span','ut-flag',flag));
            main.append(title);
            const titles=[];for(const part of bucket.parts){const text=part.row.state==='active'?String(part.row.title||'').trim():'';if(text&&!titles.includes(text))titles.push(text);if(titles.length>3)break;}
            if(titles.length)main.append(make('span','ut-session-windows',titles.slice(0,3).join(' · ')+(titles.length>3?' …':'')));
            const total=make('span','ut-session-duration',span(bucket.end-bucket.start,{seconds:true}));
            li.append(time,main,total);
            if(bucket.parts.length>1){
                const disclosure=make('details','ut-session-parts'),toggle=make('summary','',T('原始记录 {n} 条',{n:bucket.parts.length})),list=make('ol');disclosure.append(toggle,list);
                const shown={count:PART_PAGE};
                disclosure.ontoggle=()=>{if(!disclosure.open||list.children.length)return;fillParts(list,bucket.parts,shown,part=>{const row=part.row,item=make('li');item.append(make('span','ut-session-time',rangeText(part.start,part.end)),make('span','',row.state==='active'?(row.appName||T('未识别应用'))+(row.title?' · '+row.title:''):stateLabel(row.state)),make('span','ut-session-duration',span(part.end-part.start,{seconds:true})));return item;});};
                li.append(disclosure);
            }
            return li;
        }
        // ---------- 时间条缩放：滚轮 / 触控板双指 / 手机双指缩放，按住拖动或单指左右滑动平移 ----------
        // 只改显示的时间范围，不动数据；换日期、换设备、换所选小时时回到完整范围。
        const ZOOM_MIN=5*60000;
        const TICK_STEPS=[6,3,2,1].map(hours=>hours*3600000).concat([30,15,10,5,2,1].map(minutes=>minutes*60000));
        function createZoom(bar,{range,onChange,touch=true}){
            let view=null,gesture=null,suppress=false;const pointers=new Map();
            const full=()=>{const value=range();return value&&value.end>value.start?value:{start:0,end:1};};
            function current(){const all=full();if(!view)return {start:all.start,end:all.end};const length=Math.min(all.end-all.start,Math.max(ZOOM_MIN,view.end-view.start)),start=Math.max(all.start,Math.min(view.start,all.end-length));return {start,end:start+length};}
            function set(next,quiet){
                const all=full(),total=all.end-all.start,before=current();
                if(!next||next.end-next.start>=total-1)view=null;
                else{const length=Math.max(Math.min(ZOOM_MIN,total),next.end-next.start),start=Math.max(all.start,Math.min(next.start,all.end-length));view={start,end:start+length};}
                const after=current();bar.classList.toggle('is-zoomed',Boolean(view));
                if(!quiet&&(after.start!==before.start||after.end!==before.end))onChange();
            }
            const fractionAt=clientX=>{const rect=bar.getBoundingClientRect();return Math.max(0,Math.min(1,(clientX-rect.left)/Math.max(1,rect.width)));};
            function zoomAt(at,factor){const all=full(),v=current(),length=v.end-v.start,anchor=v.start+at*length,next=Math.max(Math.min(ZOOM_MIN,all.end-all.start),Math.min(all.end-all.start,length*factor));set({start:anchor-at*next,end:anchor-at*next+next});}
            function panBy(ms){if(!view)return;const v=current();set({start:v.start+ms,end:v.end+ms});}
            // 键盘逐段查看时，把那一段移进可见范围。
            function reveal(start,end){if(!view)return;const v=current(),length=v.end-v.start;if(start<v.start||end-start>=length)set({start,end:start+length});else if(end>v.end)set({start:end-length,end});}
            bar.addEventListener('wheel',event=>{
                const rect=bar.getBoundingClientRect(),v=current(),unit=event.deltaMode===1?40:event.deltaMode===2?rect.width:1,across=Math.abs(event.deltaX)>Math.abs(event.deltaY);
                if(across||event.shiftKey){if(!view)return;event.preventDefault();hideTip();panBy((across?event.deltaX:event.deltaY)*unit/Math.max(1,rect.width)*(v.end-v.start));return;}
                if(!event.deltaY)return;
                // 没放大时往下滚照常滚动页面；往上滚（或触控板双指张开）才开始放大。
                if(!view&&event.deltaY>0)return;
                event.preventDefault();hideTip();zoomAt(fractionAt(event.clientX),Math.exp(event.deltaY*unit*(event.ctrlKey?0.01:0.0025)));
            },{passive:false});
            bar.addEventListener('pointerdown',event=>{
                if(event.pointerType==='mouse'&&event.button!==0)return;
                if(event.pointerType==='touch'&&!touch)return;
                pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
                if(pointers.size===1)gesture={type:'pending',x:event.clientX,y:event.clientY,view:current()};
                else if(pointers.size===2){const [a,b]=Array.from(pointers.values());gesture={type:'pinch',distance:Math.max(12,Math.abs(a.x-b.x)),center:(a.x+b.x)/2,view:current()};hideTip();}
            });
            bar.addEventListener('pointermove',event=>{
                if(!pointers.has(event.pointerId)||!gesture)return;pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
                const rect=bar.getBoundingClientRect(),width=Math.max(1,rect.width);
                if(gesture.type==='pinch'){
                    if(pointers.size<2)return;const [a,b]=Array.from(pointers.values()),start=gesture.view,length=start.end-start.start;
                    const anchor=start.start+(gesture.center-rect.left)/width*length,next=length*gesture.distance/Math.max(12,Math.abs(a.x-b.x)),center=((a.x+b.x)/2-rect.left)/width;
                    set({start:anchor-center*next,end:anchor-center*next+next});suppress=true;event.preventDefault();return;
                }
                const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
                if(gesture.type==='pending'){
                    // 没放大时拖动不做事（点一下仍是跳到那一段）；竖向滑动交给页面滚动。
                    if(!view||Math.abs(dx)<4||Math.abs(dx)<Math.abs(dy))return;
                    gesture.type='pan';bar.classList.add('is-dragging');hideTip();try{bar.setPointerCapture(event.pointerId);}catch(_){}
                }
                const start=gesture.view,shift=-dx/width*(start.end-start.start);set({start:start.start+shift,end:start.end+shift});suppress=true;event.preventDefault();
            });
            const finish=event=>{pointers.delete(event.pointerId);if(gesture?.type==='pinch'&&pointers.size===1){const [rest]=Array.from(pointers.values());gesture={type:'pending',x:rest.x,y:rest.y,view:current()};return;}if(!pointers.size){bar.classList.remove('is-dragging');gesture=null;}};
            bar.addEventListener('pointerup',finish);bar.addEventListener('pointercancel',finish);
            // 拖动或双指缩放之后松手，不算一次点击。
            bar.addEventListener('click',event=>{if(!suppress)return;suppress=false;event.preventDefault();event.stopImmediatePropagation();},true);
            bar.addEventListener('pointerdown',()=>{suppress=false;},true);
            return {view:current,zoomed:()=>Boolean(view),zoomAt,panBy,reveal,set,reset(){set(null);},dragging:()=>Boolean(gesture&&gesture.type!=='pending')};
        }
        function zoomTicks(v){const length=v.end-v.start,step=TICK_STEPS.find(item=>length/item>=3)||60000,list=[];for(let time=daySpan.start+Math.ceil((v.start-daySpan.start)/step)*step;time<=v.end;time+=step)list.push(time);return list;}
        function placeTick(node,left){node.style.left=left+'%';if(left<4)node.classList.add('is-start');else if(left>96)node.classList.add('is-end');}
        function renderZoomNote(note,zoom,coarse=''){
            note.replaceChildren();const v=zoom.view(),zoomed=zoom.zoomed();note.classList.toggle('is-zoomed',zoomed);
            if(zoomed){note.append(make('span','ut-zoom-range',T('已放大 {from}–{to}',{from:hm(v.start,daySpan.end,timeZone),to:hm(v.end,daySpan.end,timeZone)})),button(T('还原'),()=>{zoom.reset();},'ut-link ut-zoom-reset'));return;}
            note.append(make('span','ut-zoom-hint ut-zoom-hint-fine',T('滚轮缩放，放大后可左右拖动')),make('span','ut-zoom-hint ut-zoom-hint-coarse',coarse));
        }
        function zoomKeys(event,zoom,at){
            if(event.key==='+'||event.key==='='){event.preventDefault();zoom.zoomAt(at,.5);return true;}
            if(event.key==='-'||event.key==='_'){event.preventDefault();zoom.zoomAt(at,2);return true;}
            if(event.key==='0'){event.preventDefault();zoom.reset();return true;}
            return false;
        }

        // 时间条：按像素分段取主要状态绘制；悬停时按原始记录精确查找。
        let stripRange=null,stripRows=[],stripZoomKey='';
        const stripZoom=createZoom(strip,{range:()=>stripRange,touch:false,onChange:()=>{hideTip();if(stripRange)renderStrip(stripRange,stripRows);}});
        function visualKey(row){
            if(row.state==='active'){if(appFilter)return appIdentity(row)===appFilter?'app:'+appFilter:'dim';const key=appIdentity(row);return palette.has(key)?'app:'+key:'other';}
            if(['locked','display_off','sleep'].includes(row.state))return 'away';
            return row.state;
        }
        function renderStrip(range,inScope){
            stripRange=range;stripRows=inScope;stripRuns.replaceChildren();stripTicks.replaceChildren();
            const zoomKey=range.start+'|'+range.end;if(zoomKey!==stripZoomKey){stripZoomKey=zoomKey;stripZoom.set(null,true);}
            const v=stripZoom.view(),width=Math.max(120,strip.clientWidth||600),bins=Math.max(24,Math.min(480,Math.floor(width/2))),binMs=(v.end-v.start)/bins,weights=Array.from({length:bins},()=>new Map());
            let index=0;
            for(const row of inScope){
                if(row.end<=v.start)continue;if(row.start>=v.end)break;
                const key=visualKey(row);let from=Math.max(v.start,row.start);
                while(index<bins&&v.start+(index+1)*binMs<=from)index++;
                while(from<row.end&&index<bins){const binEnd=v.start+(index+1)*binMs,to=Math.min(row.end,binEnd);weights[index].set(key,(weights[index].get(key)||0)+(to-from));if(to>=binEnd)index++;from=to;}
                if(index>=bins)break;
            }
            const elapsedLimit=Math.max(range.start,Math.min(range.end,Math.min(Date.now(),daySpan.end)));
            let run=null;const runs=[];
            for(let i=0;i<bins;i++){const binStart=v.start+i*binMs;let key='';let best=0;for(const [candidate,ms] of weights[i])if(ms>best){best=ms;key=candidate;}if(!key&&binStart>=elapsedLimit)key='future';if(!key)key='none';if(run&&run.key===key)run.end=i+1;else{run={key,start:i,end:i+1};runs.push(run);}}
            for(const item of runs){
                if(item.key==='none')continue;const node=make('span','ut-strip-run');node.style.left=(item.start/bins*100)+'%';node.style.width=((item.end-item.start)/bins*100)+'%';
                if(item.key.startsWith('app:'))node.style.background=colorFor(item.key.slice(4))||appColor(item.key.slice(4),'');else node.dataset.kind=item.key;stripRuns.append(node);
            }
            const total=Math.max(1,v.end-v.start),ticks=stripZoom.zoomed()?zoomTicks(v):(range.end-range.start>6*3600000?[0,6,12,18,24].map(hour=>range.start+(range.end-range.start)*hour/24):[0,0.25,0.5,0.75,1].map(fraction=>range.start+(range.end-range.start)*fraction));
            for(const time of ticks){const tick=make('span','',hm(Math.round(time),daySpan.end,timeZone));placeTick(tick,(time-v.start)/total*100);stripTicks.append(tick);}
            strip.setAttribute('aria-label',T('时间条 {range}，用方向键逐段查看，加减号缩放，0 还原',{range:range.label}));
            renderZoomNote(stripZoomNote,stripZoom);
        }
        let stripCursor=-1;
        function stripRowAt(time){let low=0,high=stripRows.length-1;while(low<=high){const mid=(low+high)>>1,row=stripRows[mid];if(time<row.start)high=mid-1;else if(time>=row.end)low=mid+1;else return mid;}return -1;}
        function showStripRow(index,anchor){
            const row=stripRows[index];if(!row){hideTip();return;}stripCursor=index;
            const label=row.state==='active'?(row.appName||(android()?T('亮屏前台'):T('未识别应用'))):stateLabel(row.state);
            const lines=[rangeText(row.start,row.end)+' · '+span(row.end-row.start,{seconds:true}),label];if(row.state==='active'&&row.title)lines.push(row.title);
            if(anchor===undefined)stripZoom.reveal(Math.max(stripRange.start,row.start),Math.min(stripRange.end,row.end));
            const v=stripZoom.view(),rect=strip.getBoundingClientRect(),middle=(Math.max(v.start,row.start)+Math.min(v.end,row.end))/2,x=anchor??rect.left+(middle-v.start)/(v.end-v.start)*rect.width;
            showTip({left:x,width:0,top:rect.top,bottom:rect.bottom},lines);
        }
        strip.onpointermove=event=>{if(!stripRange)return;if(stripZoom.dragging()||(event.pointerType==='mouse'&&event.buttons&1)){hideTip();return;}const v=stripZoom.view(),rect=strip.getBoundingClientRect(),time=v.start+(event.clientX-rect.left)/Math.max(1,rect.width)*(v.end-v.start),index=stripRowAt(time);if(index<0)hideTip();else showStripRow(index,event.clientX);};
        strip.onpointerleave=event=>{if(event.pointerType!=='touch')hideTip();};
        strip.onpointerdown=event=>{if(event.pointerType==='touch')strip.onpointermove(event);};
        strip.onkeydown=event=>{
            if(event.key==='Escape'){hideTip();return;}
            if(stripRange&&zoomKeys(event,stripZoom,stripCursor>=0&&stripRows[stripCursor]?Math.max(0,Math.min(1,((stripRows[stripCursor].start+stripRows[stripCursor].end)/2-stripZoom.view().start)/(stripZoom.view().end-stripZoom.view().start))):.5))return;
            if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||!stripRows.length)return;event.preventDefault();
            const target=event.key==='Home'?0:event.key==='End'?stripRows.length-1:(stripCursor<0?0:stripCursor+(event.key==='ArrowLeft'?-1:1));showStripRow(Math.max(0,Math.min(stripRows.length-1,target)));
        };
        strip.onblur=hideTip;
        const outside=event=>{if(!tooltip.hidden&&!strip.contains(event.target)&&!hourColumns.contains(event.target)&&!ribbon.contains(event.target)&&!dotsGrid.contains(event.target))hideTip();};
        document.addEventListener('pointerdown',outside,true);

        function buildLine(){
            try{line=bucketsApi?.timeline?bucketsApi.timeline(rows,daySpan,{now:Date.now(),elapsedEnd}):{entries:[],totals:{}};}
            catch(_){line={entries:[],totals:{}};}
        }
        function entryColor(entry){const app=entry.primary;return app?(colorFor(app.key)||appColor(app.key,app.name)):'';}
        function periodOf(time){const hour=Number(hm(time,daySpan.end,timeZone).slice(0,2));return hour<6?T('凌晨'):hour<12?T('上午'):hour<18?T('下午'):T('晚上');}
        const GAP_LABELS={idle:T('空闲'),sleep:T('睡眠'),paused:T('暂停记录'),unknown:T('没有记录')};
        function gapLabel(kind){return kind==='away'?(android()?T('锁屏 / 熄屏'):T('离开')):GAP_LABELS[kind]||kind;}
        function headlineOf(entry){
            // 有窗口标题时，用这一段停留最久的标题说明“在做什么”；没有标题（如手机）就用应用名。
            const app=entry.primary,title=!android()&&app?.titles?.[0]?.text||'',name=app?.name||(android()?T('亮屏前台'):T('未识别应用'));
            // 标题和应用名一样（如“ChatGPT”）时不算作标题，避免同一个词出现两遍。
            const fromTitle=Boolean(title)&&title.toLocaleLowerCase()!==name.toLocaleLowerCase();
            return {text:fromTitle?title:name,fromTitle};
        }
        function entryTime(entry,showEnd){const time=make('div','ut-entry-time');time.append(make('strong','',hm(entry.start,daySpan.end,timeZone)));if(showEnd)time.append(make('span','',entry.ongoing?T('现在'):hm(entry.end,daySpan.end,timeZone)));return time;}
        function activityItem(entry){
            const li=make('li','ut-entry');li.dataset.kind='activity';li.dataset.start=String(entry.start);
            li.style.setProperty('--ut-entry',entryColor(entry));
            // 段越长，竖线越长（有上下限），一眼看出一天的节奏。
            li.style.setProperty('--ut-entry-h',Math.round(Math.min(150,44+(entry.end-entry.start)/60000*.75))+'px');
            const rail=make('span','ut-entry-rail');rail.setAttribute('aria-hidden','true');
            const body=make('div','ut-entry-body'),head=make('div','ut-entry-head'),headline=headlineOf(entry);
            if(entry.primary)head.append(badge(entry.primary.key,entry.primary.name));
            head.append(make('strong','ut-entry-title',headline.text),make('span','ut-entry-duration',entry.ongoing?T('进行中 · {time}',{time:span(entry.end-entry.start)}):span(entry.end-entry.start)));
            body.append(head);
            const info=[];if(headline.fromTitle)info.push(entry.primary.name);
            const others=entry.apps.slice(1).filter(app=>app.ms>=60000).slice(0,3);if(others.length)info.push(T('也用了 {apps}',{apps:others.map(app=>app.name+' '+span(app.ms)).join(T('、'))}));
            if(!android()&&entry.idleMs>=60000)info.push(T('含空闲 {time}',{time:span(entry.idleMs)}));
            if(info.length)body.append(make('p','ut-entry-app',info.join(' · ')));
            if(!android()){const names=new Set(entry.apps.map(app=>app.name.toLocaleLowerCase())),useful=entry.titles.filter(title=>title.ms>=60000&&title.text!==headline.text&&!names.has(title.text.toLocaleLowerCase())),titles=useful.slice(0,3);if(titles.length)body.append(make('p','ut-entry-windows',titles.map(title=>title.text).join(' · ')+(useful.length>titles.length?' …':'')));}
            if(entry.parts.length>1){
                const disclosure=make('details','ut-entry-parts'),toggle=make('summary','',T('切换记录 {n} 条',{n:entry.parts.length})),list=make('ol');disclosure.append(toggle,list);
                // 展开到第几条按段记住：30 秒自动刷新后，展开的状态和已经点开的条数都保持。
                const shown={get count(){return openEntries.get(entry.start)||PART_PAGE;},set count(value){openEntries.set(entry.start,value);}};
                const fill=()=>{if(list.children.length)return;fillParts(list,entry.parts,shown,part=>{const row=part.row,item=make('li');item.append(make('span','ut-entry-part-time',rangeText(part.start,part.end)),make('span','',row.state==='active'?(row.appName||(android()?T('亮屏前台'):T('未识别应用')))+(row.title?' · '+row.title:''):stateLabel(row.state)),make('span','ut-entry-part-duration',span(part.end-part.start,{seconds:true})));return item;});};
                disclosure.ontoggle=()=>{if(disclosure.open){if(!openEntries.has(entry.start))openEntries.set(entry.start,PART_PAGE);fill();}else openEntries.delete(entry.start);};
                if(openEntries.has(entry.start)){disclosure.open=true;fill();}
                body.append(disclosure);
            }
            li.append(entryTime(entry,true),rail,body);
            return li;
        }
        function gapItem(entry){
            const li=make('li','ut-entry ut-gap');li.dataset.kind=entry.kind;li.dataset.start=String(entry.start);
            const rail=make('span','ut-entry-rail');rail.setAttribute('aria-hidden','true');
            const body=make('div','ut-entry-body'),head=make('div','ut-entry-head');
            let detail='';
            if(entry.kind==='idle'&&entry.apps[0])detail=T('前台 {app}',{app:entry.apps[0].name})+(entry.apps[0].title&&entry.apps[0].title!==entry.apps[0].name?' · '+entry.apps[0].title:'');
            else if(entry.kind==='away'&&!android())detail=entry.locked?T('已锁屏'):entry.displayOff?T('屏幕熄灭'):'';
            const label=make('span','ut-gap-label',gapLabel(entry.kind));if(detail)label.append(make('span','ut-gap-detail',detail));
            head.append(label,make('span','ut-entry-duration',span(entry.ms)));body.append(head);
            li.append(entryTime(entry,false),rail,body);
            return li;
        }
        function entrySummary(entry){
            const lines=[hm(entry.start,daySpan.end,timeZone)+'–'+(entry.ongoing?T('现在'):hm(entry.end,daySpan.end,timeZone))+' · '+span(entry.end-entry.start)];
            if(entry.type==='activity'){const headline=headlineOf(entry);lines.push(headline.text);if(headline.fromTitle)lines.push(entry.primary.name);}
            else lines.push(gapLabel(entry.kind));
            return lines;
        }
        // ---------- 时间轴：把来回切换整理成“什么时候在做什么”的段落 ----------
        function setMode(value){detailMode=value==='sessions'?'sessions':'timeline';try{localStorage.setItem('chronicle.usage.detailMode',detailMode);}catch(_){}limit=80;entryLimit=120;hideTip();renderDetail();}
        function entryInRange(entry,range){return entry.end>range.start&&entry.start<range.end;}
        function entryMatches(entry){
            if(entry.type!=='activity'){
                if(appFilter||search)return false;
                if(!stateFilter)return true;
                if(stateFilter==='idle')return entry.kind==='idle';
                if(stateFilter==='away')return entry.kind==='away'||entry.kind==='sleep';
                if(stateFilter==='unknown')return entry.kind==='unknown'||entry.kind==='paused';
                return false;
            }
            if(stateFilter&&stateFilter!=='active')return false;
            if(appFilter&&!entry.apps.some(app=>app.key===appFilter))return false;
            if(!search)return true;
            return entry.apps.some(app=>(app.name+' '+app.titles.map(title=>title.text).join(' ')).toLocaleLowerCase().includes(search));
        }
        function renderEntries(range){
            const filtering=Boolean(appFilter||search||stateFilter),shown=line.entries.filter(entry=>entryInRange(entry,range)&&entryMatches(entry)),acts=shown.filter(entry=>entry.type==='activity');
            setCount(filtering?(shown.length?T('找到 {n} 段',{n:shown.length}):''):(acts.length?T('{n} 段使用',{n:acts.length}):''),range,shown.length);
            entriesList.replaceChildren();
            if(!shown.length){entriesList.append(make('li','ut-empty',!rows.length?T('这一天还没有使用记录。'):!scopedRows(range).length?T('这个时段还没有到来。'):T('没有符合条件的记录。')));entriesMore.hidden=true;return;}
            let period='';
            for(const entry of shown.slice(0,entryLimit)){
                const name=periodOf(entry.start);if(name!==period){period=name;entriesList.append(make('li','ut-period',name));}
                entriesList.append(entry.type==='activity'?activityItem(entry):gapItem(entry));
            }
            entriesMore.hidden=shown.length<=entryLimit;entriesMore.textContent=T('再显示 {n} 段',{n:Math.min(120,shown.length-entryLimit)});
        }
        // 全天时间条：每一段一块颜色（应用）或底纹（空闲、离开、睡眠）；选中某小时时框出那一小时。
        function renderRibbon(){
            ribbonRuns.replaceChildren();ribbonTicks.replaceChildren();
            const v=ribbonZoom.view(),total=Math.max(1,v.end-v.start),at=time=>(time-v.start)/total*100;
            ribbonWrap.hidden=!line.entries.length;
            const model=ribbonModel(v);ribbonBlocks=model.blocks;ribbonBinMs=model.binMs;ribbonCount=model.count;
            for(const piece of model.pieces){
                const node=make('span','ut-ribbon-run');node.style.left=(piece.from/model.count*100)+'%';node.style.width=((piece.to-piece.from)/model.count*100)+'%';
                if(piece.kind)node.dataset.kind=piece.kind;else{node.style.height=piece.height+'%';if(piece.dim)node.classList.add('is-dim');else node.style.setProperty('--ut-run',piece.color);}
                if(piece.first)node.classList.add('is-first');if(piece.last)node.classList.add('is-last');
                ribbonRuns.append(node);
            }
            const elapsed=Math.max(daySpan.start,Math.min(Date.now(),daySpan.end));ribbonFuture.hidden=!(elapsed<daySpan.end&&elapsed<v.end);
            if(!ribbonFuture.hidden)ribbonFuture.style.left=Math.max(0,at(elapsed))+'%';
            const column=columns[selectedColumn],scopeShown=Boolean(column)&&column.end>v.start&&column.start<v.end;ribbonScope.hidden=!scopeShown;
            if(scopeShown){ribbonScope.style.left=at(column.start)+'%';ribbonScope.style.width=((column.end-column.start)/total*100)+'%';}
            const now=Date.now(),isToday=now>daySpan.start&&now<daySpan.end&&now>=v.start&&now<=v.end;nowMark.hidden=!isToday;if(isToday)nowMark.style.left=at(now)+'%';
            if(ribbonZoom.zoomed())for(const time of zoomTicks(v)){const tick=make('span','ut-ribbon-tick',hm(time,daySpan.end,timeZone));placeTick(tick,at(time));ribbonTicks.append(tick);}
            else{
                // 刻度按实际钟点放：夏令时那天也落在真实的 0/6/12/18 点上。
                for(let time=daySpan.start;time<daySpan.end;time+=3600000){const label=hm(time,daySpan.end,timeZone);if(!['00:00','06:00','12:00','18:00'].includes(label))continue;const tick=make('span','ut-ribbon-tick',label.slice(0,2));placeTick(tick,at(time));ribbonTicks.append(tick);}
                const endTick=make('span','ut-ribbon-tick is-end','24');endTick.style.left='100%';ribbonTicks.append(endTick);
            }
            ribbonLegend.replaceChildren();
            const kinds=new Set(line.entries.filter(entry=>entry.type==='gap').map(entry=>entry.kind)),acts=line.entries.some(entry=>entry.type==='activity');
            for(const [kind,label] of [['activity',android()?T('亮屏使用'):T('使用',null,'usageLegend')],['idle',T('空闲')],['away',gapLabel('away')],['unknown',T('没有记录')]]){
                // 睡眠和锁屏、熄屏一样只留底色，图例合在一起；暂停记录算作没有记录。
                if(kind==='activity'?!acts:!(kinds.has(kind)||(kind==='away'&&kinds.has('sleep'))||(kind==='unknown'&&kinds.has('paused'))))continue;
                const item=make('span','ut-legend-item'),swatch=make('span','ut-swatch');swatch.dataset.kind=kind;item.append(swatch,make('span','',label));ribbonLegend.append(item);
            }
            ribbonWrap.hidden=!line.entries.length;renderZoomNote(ribbonZoomNote,ribbonZoom,T('点一下查看，按住左右拖动可放大'));
            renderInspect();
        }
        // 全天时间条：约 3 像素一格，每格的高低表示这一格里亮屏（电脑上是活跃）用了多久——一直在用是满格，偶尔看一眼只是矮矮一截，
        // 整天看起来像起伏的山形，不再是一排细竖线。相邻有使用的格连成一段，整段用这段里用得最多的应用的颜色。
        // 锁屏、熄屏、睡眠只留底色；电脑上的空闲是浅色；没有记录画细斜纹。筛选时不符合的使用变灰。
        let ribbonBlocks=[],ribbonBinMs=0,ribbonCount=0,inspected=null,scrub=null,ribbonClickBlockedUntil=0;
        function activeRowMatches(row){if(stateFilter&&stateFilter!=='active')return false;if(appFilter&&appIdentity(row)!==appFilter)return false;return !search||((row.appName||'')+' '+(row.title||'')).toLocaleLowerCase().includes(search);}
        function ribbonModel(v){
            const width=Math.max(120,ribbon.clientWidth||600),count=Math.max(48,Math.min(480,Math.round(width/3))),binMs=(v.end-v.start)/count;
            const bins=Array.from({length:count},()=>({active:0,matched:0,idle:0,unknown:0,apps:new Map()}));
            for(const row of rows){
                if(row.end<=v.start)continue;if(row.start>=v.end)break;
                const kind=row.state==='active'?'active':row.state==='idle'?'idle':(row.state==='paused'||row.state==='unknown')?'unknown':'';if(!kind)continue;
                const matches=kind==='active'&&activeRowMatches(row),key=kind==='active'?appIdentity(row):'',end=Math.min(v.end,row.end);
                let from=Math.max(v.start,row.start),index=Math.min(count-1,Math.floor((from-v.start)/binMs));
                while(from<end&&index<count){
                    const binEnd=v.start+(index+1)*binMs,to=Math.min(end,binEnd),ms=to-from,bin=bins[index];
                    if(kind==='active'){bin.active+=ms;if(matches)bin.matched+=ms;bin.apps.set(key,(bin.apps.get(key)||0)+ms);}else bin[kind]+=ms;
                    from=to;if(to>=binEnd)index++;
                }
            }
            // 高度按用量的平方根：一两分钟也看得见（至少约四分之一格），用满一格才到顶。
            const filtering=Boolean(appFilter||search||stateFilter),height=ms=>Math.round(Math.max(.24,Math.sqrt(Math.min(1,ms/binMs)))*20)*5;
            const blocks=[],pieces=[];let block=null;
            for(let i=0;i<count;i++){
                const bin=bins[i];if(!(bin.active>0)){block=null;continue;}
                if(!block){block={from:i,to:i+1,apps:new Map()};blocks.push(block);}
                block.to=i+1;for(const [key,ms] of bin.apps)block.apps.set(key,(block.apps.get(key)||0)+ms);
            }
            for(const item of blocks){
                let best='',top=0;for(const [key,ms] of item.apps)if(ms>top){top=ms;best=key;}
                const app=day.apps.find(entry=>entry.key===best);item.color=colorFor(best)||appColor(best,app?.name||'');item.start=v.start+item.from*binMs;item.end=v.start+item.to*binMs;
                // 高度相同（取整到 5%）的相邻格合成一块，元素不会太多。
                let piece=null;
                for(let i=item.from;i<item.to;i++){
                    const bin=bins[i],dim=filtering&&!bin.matched,value=height(dim?bin.active:filtering?bin.matched:bin.active);
                    if(piece&&piece.height===value&&piece.dim===dim){piece.to=i+1;continue;}
                    piece={height:value,dim,from:i,to:i+1,color:item.color,first:i===item.from};pieces.push(piece);
                }
                if(piece)piece.last=true;
            }
            let gap=null;
            for(let i=0;i<count;i++){
                const bin=bins[i],kind=bin.active>0?'':bin.unknown>=binMs*.5?'unknown':bin.idle>=binMs*.3?'idle':'';
                if(kind&&gap&&gap.kind===kind&&gap.to===i){gap.to=i+1;continue;}
                gap=kind?{kind,from:i,to:i+1}:null;if(gap)pieces.push(gap);
            }
            return {count,binMs,blocks,pieces};
        }
        function ribbonTimeAt(clientX){const rect=ribbon.getBoundingClientRect(),v=ribbonZoom.view();return v.start+Math.max(0,Math.min(1,(clientX-rect.left)/Math.max(1,rect.width)))*(v.end-v.start);}
        // 那一段里真正有使用的开始和结束（格子边界不一定正好落在使用上）。
        function activeSpan(from,to){let start=to,end=from;for(const row of rows){if(row.end<=from)continue;if(row.start>=to)break;if(row.state!=='active')continue;start=Math.min(start,Math.max(from,row.start));end=Math.max(end,Math.min(to,row.end));}return end>start?{start,end}:{start:from,end:to};}
        // precise：放大镜里按手指所在的那一段；否则（点一下）选附近的一整段使用（reach 格以内：手指约 2.5 格；鼠标点得准，只认点在那一段上），附近没有使用就选那一刻所在的空档。
        function inspectAt(time,precise,reach=2.5){
            if(!line.entries.length)return;
            if(!precise){
                let best=null,distance=Infinity;for(const block of ribbonBlocks){const d=time<block.start?block.start-time:time>block.end?time-block.end:0;if(d<distance){distance=d;best=block;}}
                if(best&&distance<=ribbonBinMs*reach){const found=activeSpan(best.start,best.end);inspected={start:found.start,end:found.end,index:-1};renderInspect();return;}
            }
            let index=entryIndexAt(time);if(index<0&&precise)index=entryIndexAt(time-1000);
            const entry=line.entries[index];if(!entry){if(!precise)clearInspect();return;}
            inspected={start:entry.start,end:entry.end,index};renderInspect();
        }
        function renderInspect(){
            if(!inspected){inspect.hidden=true;ribbonPick.hidden=true;return;}
            const {start,end}=inspected,apps=new Map();let active=0;
            for(const row of rows){
                if(row.end<=start)continue;if(row.start>=end)break;if(row.state!=='active')continue;
                const ms=Math.min(end,row.end)-Math.max(start,row.start);if(ms<=0)continue;active+=ms;
                const key=appIdentity(row),item=apps.get(key)||{key,name:row.appName||(android()?T('亮屏前台'):T('未识别应用')),ms:0};item.ms+=ms;apps.set(key,item);
            }
            const entry=inspected.index>=0?line.entries[inspected.index]:null,ongoing=line.entries.some(item=>item.ongoing&&item.start<end&&item.end>=end-1000);
            inspectTime.textContent=hm(start,daySpan.end,timeZone)+'–'+(ongoing?T('现在'):hm(end,daySpan.end,timeZone));
            inspectTotal.textContent=active>0?(android()?T('亮屏 {time}',{time:span(active)}):T('活跃 {time}',{time:span(active)})):(entry&&entry.type!=='activity'?gapLabel(entry.kind):T('没有使用'))+' '+span(end-start);
            const list=[...apps.values()].sort((a,b)=>b.ms-a.ms);inspectApps.replaceChildren();
            for(const app of list.slice(0,4)){const item=make('li','ut-inspect-app');item.append(badge(app.key,app.name),make('span','ut-inspect-name',app.name),make('span','ut-inspect-ms',span(app.ms)));inspectApps.append(item);}
            if(list.length>4)inspectApps.append(make('li','ut-inspect-more',T('还有 {n} 个应用',{n:list.length-4})));
            inspectApps.hidden=!list.length;inspect.hidden=false;
            // 时间条上框出这一段：框外盖一层浅色。时间条是一格一格画的（手机上一格十几分钟，电脑上几分钟），一格只画一根柱子；
            // 框的两边对齐到格子边上，选中的使用所在的那几格整根都是深色，不会一根柱子被遮住半截、看着像有一截没选上（用户 2026-12-03）。
            // 选中的是空档（锁屏、空闲等）时往里收：两边有使用的那两格不算进来，仍然盖着。空档短到不满一格时按实际时刻框。
            const v=ribbonZoom.view(),total=Math.max(1,v.end-v.start),shown=end>v.start&&start<v.end;ribbonPick.hidden=!shown;
            if(shown){
                const count=Math.max(1,ribbonCount),unit=total/count,cell=time=>(time-v.start)/unit;
                // 和 ribbonModel 分格的算法一致：结束时刻正好落在格子边上时，后面那一格不算。
                let from=active>0?Math.floor(cell(start)):Math.ceil(cell(start)-1e-6),to=active>0?Math.floor(cell(end-1))+1:Math.floor(cell(end)+1e-6);
                from=Math.max(0,Math.min(count,from));to=Math.max(0,Math.min(count,to));
                let left=from/count*100,right=to/count*100;
                if(to<=from){left=Math.max(0,(start-v.start)/total*100);right=Math.min(100,(end-v.start)/total*100);}
                right=Math.max(right,Math.min(100,left+.8));pickBefore.style.width=left+'%';pickAfter.style.left=right+'%';
            }
        }
        function clearInspect(){inspected=null;renderInspect();}
        function goInspected(){if(!inspected)return;const index=inspected.index>=0?inspected.index:line.entries.findIndex(entry=>entry.type==='activity'&&entry.end>inspected.start&&entry.start<inspected.end);if(index>=0)focusEntry(index);}
        // 放大镜：以手指处为中心的一小时（到一天的头尾时靠边），按原始记录逐段画应用颜色。
        const LOUPE_SPAN=3600000;
        function showLoupe(time,clientX){
            const from=Math.max(daySpan.start,Math.min(time-LOUPE_SPAN/2,daySpan.end-LOUPE_SPAN)),to=from+LOUPE_SPAN,at=value=>(value-from)/LOUPE_SPAN*100;
            loupeRuns.replaceChildren();let last=null;
            for(const row of rows){
                if(row.end<=from)continue;if(row.start>=to)break;
                const kind=row.state==='active'?'app':row.state==='idle'?'idle':(row.state==='paused'||row.state==='unknown')?'unknown':'';if(!kind)continue;
                const key=kind==='app'?appIdentity(row):kind,start=Math.max(from,row.start),end=Math.min(to,row.end);
                if(last&&last.key===key&&start-last.end<1000){last.end=end;last.node.style.width=Math.max(.5,at(end)-at(last.start))+'%';continue;}
                const node=make('span','ut-loupe-run');node.style.left=at(start)+'%';node.style.width=Math.max(.5,at(end)-at(start))+'%';
                if(kind==='app')node.style.background=colorFor(key)||appColor(key,row.appName||'');else node.dataset.kind=kind;
                loupeRuns.append(node);last={key,start,end,node};
            }
            loupeCursor.style.left=at(time)+'%';
            const entry=line.entries[entryIndexAt(time)],what=entry?(entry.type==='activity'?headlineOf(entry).text:gapLabel(entry.kind)):'';
            loupeLabel.textContent=hm(time,daySpan.end,timeZone)+(what?' · '+what:'');loupeFrom.textContent=hm(from,daySpan.end,timeZone);loupeTo.textContent=hm(to,daySpan.end,timeZone);
            loupe.hidden=false;
            const wrap=ribbonWrap.getBoundingClientRect(),width=loupe.offsetWidth||Math.min(300,wrap.width);loupe.style.left=Math.max(0,Math.min(wrap.width-width,clientX-wrap.left-width/2))+'px';
        }
        const scrubTime=clientX=>Math.max(daySpan.start,Math.min(Math.min(Date.now(),daySpan.end)-1000,ribbonTimeAt(clientX)));
        function beginScrub(clientX){if(!scrub)return;clearTimeout(scrub.timer);scrub.active=true;ribbon.classList.add('is-scrubbing');hideTip();try{ribbon.setPointerCapture(scrub.id);}catch(_){/* 合成事件没有真实指针 */}moveScrub(clientX);}
        function moveScrub(clientX){const time=scrubTime(clientX);showLoupe(time,clientX);inspectAt(time,true);}
        function endScrub(){if(!scrub)return;clearTimeout(scrub.timer);const was=scrub.active;scrub=null;ribbon.classList.remove('is-scrubbing');loupe.hidden=true;if(was)ribbonClickBlockedUntil=Date.now()+500;}
        let ribbonCursor=-1;
        function entryIndexAt(time){const list=line.entries;let low=0,high=list.length-1;while(low<=high){const mid=(low+high)>>1,entry=list[mid];if(time<entry.start)high=mid-1;else if(time>=entry.end)low=mid+1;else return mid;}return -1;}
        function ribbonIndex(event){const rect=ribbon.getBoundingClientRect(),v=ribbonZoom.view();return entryIndexAt(v.start+(event.clientX-rect.left)/Math.max(1,rect.width)*(v.end-v.start));}
        function showRibbonEntry(index,anchor){
            const entry=line.entries[index];if(!entry){hideTip();return;}ribbonCursor=index;
            if(anchor===undefined)ribbonZoom.reveal(entry.start,entry.end);
            const v=ribbonZoom.view(),rect=ribbon.getBoundingClientRect(),middle=(Math.max(v.start,entry.start)+Math.min(v.end,entry.end))/2,x=anchor??rect.left+(middle-v.start)/(v.end-v.start)*rect.width;
            showTip({left:x,width:0,top:rect.top,bottom:rect.bottom},entrySummary(entry));
        }
        // 点时间条：切到“时间轴”看法，看全天，滚动到那一段并短暂高亮。
        function focusEntry(index){
            const entry=line.entries[index];if(!entry)return;hideTip();
            // 时段明细收起着的话先展开，否则无处可跳。
            detailFold.set(true);detailMode='timeline';selectedColumn=-1;
            if(!entryMatches(entry)){appFilter='';search='';stateFilter='';searchInput.value='';stateSelect.value='';}
            const position=line.entries.filter(entryMatches).indexOf(entry);if(position>=entryLimit)entryLimit=Math.ceil((position+1)/120)*120;
            renderAll();
            const node=entriesList.querySelector('[data-start="'+entry.start+'"]');if(!node)return;
            node.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
            for(const old of entriesList.querySelectorAll('.is-flash'))old.classList.remove('is-flash');
            node.classList.add('is-flash');clearTimeout(flashTimer);flashTimer=setTimeout(()=>node.classList.remove('is-flash'),1600);
        }
        const ribbonZoom=createZoom(ribbon,{range:()=>daySpan,touch:false,onChange:()=>{hideTip();renderRibbon();}});
        ribbon.onpointermove=event=>{if(event.pointerType==='touch')return;if(ribbonZoom.dragging()||event.buttons&1){hideTip();return;}const index=ribbonIndex(event);if(index<0)hideTip();else showRibbonEntry(index,event.clientX);};
        ribbon.onpointerleave=event=>{if(event.pointerType!=='touch')hideTip();};
        // 点一下（鼠标或手指）：在时间条下面说明那一段。拖动放大镜之后松手不算点击。
        let ribbonPointerType='';ribbon.addEventListener('pointerdown',event=>{ribbonPointerType=event.pointerType||'';},true);
        ribbon.onclick=event=>{if(Date.now()<ribbonClickBlockedUntil)return;inspectAt(ribbonTimeAt(event.clientX),false,(event.pointerType||ribbonPointerType)==='mouse'?0:2.5);};
        // 手机：按住约 0.35 秒或直接左右拖动，出现放大镜；竖着滑仍是滚动页面。
        ribbon.addEventListener('pointerdown',event=>{
            if(event.pointerType!=='touch'||!event.isPrimary||!line.entries.length)return;
            endScrub();const id=event.pointerId;
            scrub={id,x:event.clientX,y:event.clientY,lastX:event.clientX,active:false,timer:setTimeout(()=>{if(scrub&&scrub.id===id&&!scrub.active)beginScrub(scrub.lastX);},350)};
        });
        ribbon.addEventListener('pointermove',event=>{
            if(!scrub||event.pointerId!==scrub.id)return;scrub.lastX=event.clientX;
            if(!scrub.active){const dx=event.clientX-scrub.x,dy=event.clientY-scrub.y;if(Math.hypot(dx,dy)<8)return;if(Math.abs(dx)<=Math.abs(dy)){endScrub();return;}beginScrub(event.clientX);return;}
            moveScrub(event.clientX);
        });
        ribbon.addEventListener('pointerup',event=>{if(scrub&&event.pointerId===scrub.id)endScrub();});
        ribbon.addEventListener('pointercancel',event=>{if(scrub&&event.pointerId===scrub.id)endScrub();});
        ribbon.addEventListener('touchmove',event=>{if(scrub?.active&&event.cancelable)event.preventDefault();},{passive:false});
        ribbon.addEventListener('contextmenu',event=>{if(scrub||matchMedia('(hover: none)').matches)event.preventDefault();});
        ribbon.onkeydown=event=>{
            if(event.key==='Escape'){hideTip();clearInspect();return;}
            const cursorEntry=line.entries[ribbonCursor],v=ribbonZoom.view();
            if(zoomKeys(event,ribbonZoom,cursorEntry?Math.max(0,Math.min(1,((cursorEntry.start+cursorEntry.end)/2-v.start)/(v.end-v.start))):.5))return;
            if(event.key==='Enter'&&ribbonCursor>=0){event.preventDefault();focusEntry(ribbonCursor);return;}
            if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||!line.entries.length)return;event.preventDefault();
            const target=event.key==='Home'?0:event.key==='End'?line.entries.length-1:(ribbonCursor<0?0:ribbonCursor+(event.key==='ArrowLeft'?-1:1));showRibbonEntry(Math.max(0,Math.min(line.entries.length-1,target)));
        };
        ribbon.onblur=hideTip;

        // ---------- 交互 ----------
        function resetSelection(){selectedColumn=-1;selectedDot=-1;dotCursor=-1;hoverDot=-1;limit=80;entryLimit=120;appFilter='';openEntries.clear();}
        function selectColumn(index){
            selectedColumn=index;limit=80;entryLimit=120;hideTip();
            // 选的是别的小时（或回到全天）：原来选中的点不在里面，取消。
            if(selectedDot>=0&&dots.points[selectedDot]?.column!==index)selectedDot=-1;
            renderHours();renderRibbon();renderDots();renderDetail();
        }
        function moveColumn(delta){if(selectedColumn<0)return;const target=selectedColumn+delta;if(target<0||target>=columns.length||columns[target].future>=columns[target].end-columns[target].start)return;selectColumn(target);}
        function shiftDay(delta){const nextDate=shiftDate(selectedDate,delta);if(nextDate>localDate(new Date(),timeZone))return;goToDate(nextDate);}
        function goToDate(date,follow=false){followToday=follow||date===localDate(new Date(),timeZone);selectedDate=date;selectedColumn=-1;selectedDot=-1;dotCursor=-1;limit=80;entryLimit=120;openEntries.clear();refresh();}
        function renderAll(){renderSummary();renderRibbon();renderDots();renderHours();renderApps();renderDetail();}
        function renderDay(result){
            selectedPlatform=result?.platform||devices.find(d=>String(d.id)===deviceId)?.platform||result?.segments?.find(s=>s.platform)?.platform||(String(deviceId).startsWith('android-')?'android':'');
            host.dataset.usagePlatform=selectedPlatform||'desktop';
            timeZone=validTimeZone(result?.timeZone||result?.segments?.[0]?.timeZone||devices.find(d=>String(d.id)===deviceId)?.timeZone||timeZone);
            day=prepare(result?.segments,selectedDate,Date.now(),timeZone);rows=day.rows;daySpan=day.span;elapsedEnd=rows.at(-1)?.end||daySpan.start;
            const scopeKey=deviceId+'|'+selectedDate+'|'+timeZone;if(scopeKey!==selectionScope){selectionScope=scopeKey;selectedColumn=-1;selectedDot=-1;dotCursor=-1;hoverDot=-1;inspected=null;endScrub();ribbonZoom.set(null,true);}
            if(appFilter&&!day.apps.some(app=>app.key===appFilter))appFilter='';
            iconContext();assignPalette(day.apps);buildColumns();buildLine();if(selectedColumn>=columns.length)selectedColumn=-1;if(selectedDot>=dots.points.length)selectedDot=-1;if(dotCursor>=dots.points.length)dotCursor=-1;
            stateSelect.replaceChildren();for(const [value,label] of [['',T('全部状态')],['active',android()?T('亮屏前台'):T('活跃')],['idle',T('空闲')],['away',android()?T('锁屏 / 熄屏'):T('锁屏 / 熄屏 / 睡眠')],['unknown',T('未记录')]]){if(android()&&value==='idle')continue;const option=make('option','',label);option.value=value;stateSelect.append(option);}
            if(android()&&stateFilter==='idle')stateFilter='';stateSelect.value=stateFilter;
            const zoneNote=timeZone!==localTimeZone;footnote.hidden=!zoneNote;footnote.textContent=zoneNote?T('时间按记录设备的时区（{zone}）显示。',{zone:timeZone}):'';
            renderToolbar();renderAll();loadWeek();
        }
        async function refresh(){
            if(disposed)return;const id=++request;loading=true;refreshButton.disabled=true;host.setAttribute('aria-busy','true');showMessage('');
            try{
                const [deviceResult,currentStatus]=await Promise.all([adapter.devices?.()||[],adapter.status?.()||{}]);if(id!==request||disposed)return;
                devices=Array.isArray(deviceResult)?deviceResult:(deviceResult?.devices||[]);
                if(!devices.some(d=>String(d.id)===deviceId))deviceId=String(devices[0]?.id??'');
                timeZone=validTimeZone(devices.find(d=>String(d.id)===deviceId)?.timeZone||timeZone);
                if(followToday)selectedDate=localDate(new Date(),timeZone);
                // 日期栏和这一周的柱子先换到选中的那天（柱高等数据到了再长出来）。
                renderStatus(currentStatus);renderToolbar();paintWeek();
                const result=await adapter.query({date:selectedDate,deviceId});if(id!==request||disposed)return;
                const resultZone=validTimeZone(result?.timeZone||result?.segments?.[0]?.timeZone||timeZone);
                if(followToday&&selectedDate!==localDate(new Date(),resultZone)){timeZone=resultZone;selectedDate=localDate(new Date(),timeZone);return refresh();}
                renderDay(result||{});
            }catch(_){if(id!==request||disposed)return;showMessage(T('使用记录暂时读不出来，请点右上角刷新重试。'));}
            finally{if(id===request){loading=false;refreshButton.disabled=false;host.removeAttribute('aria-busy');}}
        }
        function setVisible(value){visible=Boolean(value);clearInterval(timer);timer=null;if(visible){refresh();timer=setInterval(()=>{if(!document.hidden&&!loading)refresh();},30000);}else hideTip();}
        let resizeFrame=0,ribbonWidth=0;const repaint=()=>{if(resizeFrame)return;resizeFrame=requestAnimationFrame(()=>{resizeFrame=0;if(!strip.hidden&&(rows.length||columns.length))renderStrip(scope(),scopedRows(scope()));const width=ribbon.clientWidth;if(width&&width!==ribbonWidth){const first=!ribbonWidth;ribbonWidth=width;if(!first&&!ribbonWrap.hidden&&line.entries.length)renderRibbon();}});};
        const resizeObserver=typeof ResizeObserver==='function'?new ResizeObserver(repaint):null;resizeObserver?.observe(strip);resizeObserver?.observe(ribbon);
        const themeChanged=()=>{if(rows.length)renderAll();};document.addEventListener('chronicle-theme-changed',themeChanged);
        const onVisibility=()=>{if(document.hidden)hideTip();else if(visible)refresh();};document.addEventListener('visibilitychange',onVisibility);
        return {refresh,setVisible,destroy(){disposed=true;request++;weekRequest++;iconEpoch++;iconQueue.clear();iconPending.clear();for(const flight of iconFlights.values())clearTimeout(flight.timeout);iconCache.clear();clearInterval(timer);clearTimeout(searchTimer);clearTimeout(flashTimer);resizeObserver?.disconnect();if(resizeFrame)cancelAnimationFrame(resizeFrame);document.removeEventListener('chronicle-theme-changed',themeChanged);document.removeEventListener('visibilitychange',onVisibility);document.removeEventListener('pointerdown',outside,true);tooltip.remove();host.replaceChildren();}};
    }
    const api=Object.freeze({create,prepare,normalizeState,duration,bounds,localDate,clock,span});root.ChronicleUsageView=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
