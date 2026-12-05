/* Local reading preferences; applying a font size never rewrites a record. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleFontSettings=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    // 界面文字的翻译（见 shared/i18n.js）。没有语言模块的环境（如后台同步线程）按中文原文显示。
    const T = (text, params, context) => {
        let translator = typeof globalThis !== 'undefined' ? globalThis.ChronicleI18n : null;
        if (!translator && typeof require === 'function') { try { translator = require('./i18n.js'); } catch (_) { translator = null; } }
        return translator ? translator.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
    };
    const KEY='chronicleFontSettings',MIN=10,MAX=32;
    const FIELDS=Object.freeze([['calendar',T('日历')],['diary',T('日记')],['tasks',T('待办')],['memos',T('备忘录')],['usage',T('时间轴')],['review',T('回顾')],['editor',T('所有编辑框')]].map(([key,label])=>Object.freeze({key,label})));
    const DEFAULTS=Object.freeze({calendar:15,diary:16,memos:16,tasks:15,usage:14,review:15,editor:18});
    const MOBILE_DEFAULTS=Object.freeze({calendar:11,diary:15,memos:15,tasks:14,usage:13,review:14,editor:17});
    const valid=value=>value!==null&&value!==''&&Number.isFinite(Number(value));
    const size=(value,fallback)=>valid(value)?Math.max(MIN,Math.min(MAX,Math.round(Number(value)))):fallback;
    function create({storage,document:doc,platform='desktop'}={}){
        const read=key=>{try{return storage?.getItem(key)??null;}catch(_){return null;}};
        const mobile=platform==='mobile',defaults={...(mobile?MOBILE_DEFAULTS:DEFAULTS)};
        let parsed;try{parsed=JSON.parse(read(KEY)||'null');}catch(_){}
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))parsed=null;
        const oldCalendar=read('globalFontSize'),oldDiary=read(mobile?'chronicle.fontSize':'journalFontSize');
        // Apply the smaller Android profile once, including existing local sizes.
        // A persisted marker prevents another reduction after a restart or slider edit.
        const migrate=mobile&&parsed?.mobileTypography!==1&&Boolean(parsed||valid(oldCalendar)||valid(oldDiary));
        const base=migrate?{...DEFAULTS,calendar:12}:defaults;
        const legacy={...base,calendar:size(oldCalendar,base.calendar),diary:size(oldDiary,base.diary)};
        let current=Object.fromEntries(FIELDS.map(({key})=>[key,size(parsed?.[key],legacy[key])])),error='';
        const mounts=new Set();
        function apply(){
            const style=doc?.documentElement?.style;if(!style)return;
            for(const {key}of FIELDS)style.setProperty('--chronicle-'+key+'-font-size',current[key]+'px');
            style.setProperty('--global-font-size',current.calendar+'px');
            style.setProperty('--diary-font-size',current.diary+'px');
            style.setProperty('--journal-font-size',current.diary+'px');
        }
        function refresh(){for(const {fields,status}of mounts){for(const [key,input,output]of fields){input.value=String(current[key]);output.textContent=current[key]+' px';}status.textContent=error||T('即时生效，已保存在本机。');status.classList.toggle('is-error',Boolean(error));}}
        function save(next){
            const previous=read(KEY);
            try{storage.setItem(KEY,JSON.stringify({version:mobile?2:1,...(mobile?{mobileTypography:1}:{}),...next}));}
            catch(_){try{if(previous===null)storage.removeItem(KEY);else storage.setItem(KEY,previous);}catch(_){}error=T('字号未能保存，请检查本机可用空间后重试。');refresh();return false;}
            current=next;error='';apply();refresh();return true;
        }
        function set(key,value){if(!FIELDS.some(field=>field.key===key)||!valid(value))return false;return save({...current,[key]:size(value,current[key])});}
        function mount(parent){
            if(!parent||parent.querySelector('.chronicle-font-settings'))return null;
            const make=(tag,cls,text)=>{const node=doc.createElement(tag);if(cls)node.className=cls;if(text)node.textContent=text;return node;};
            const section=make('section','chronicle-font-settings'),heading=make('h3','',T('文字大小'));section.setAttribute('aria-label',T('文字大小'));section.append(heading,make('p','chronicle-font-hint',T('各板块的阅读字号可单独调整，编辑框字号统一设置。')));
            const list=make('div','chronicle-font-grid'),fields=[];
            for(const {key,label}of FIELDS){
                const row=make('label','chronicle-font-row'+(key==='editor'?' chronicle-editor-font-row':'')),caption=make('span','chronicle-font-label',label),input=make('input'),output=make('output');
                input.type='range';input.min=String(MIN);input.max=String(MAX);input.step='1';input.value=String(current[key]);input.dataset.fontSetting=key;input.setAttribute('aria-label',T('{label}字号',{label}));input.id='chronicle-font-'+key;output.htmlFor=input.id;output.textContent=current[key]+' px';input.addEventListener('input',()=>set(key,input.value));row.append(caption,input,output);list.append(row);fields.push([key,input,output]);
            }
            const footer=make('div','chronicle-font-footer'),reset=make('button','chronicle-font-reset',T('恢复默认字号')),status=make('p','chronicle-font-status',T('10–32 px · 调整后即时保存'));reset.type='button';reset.addEventListener('click',()=>save({...defaults}));status.setAttribute('role','status');footer.append(reset,status);section.append(list,footer);parent.append(section);mounts.add({fields,status});if(error)refresh();return section;
        }
        if(migrate)save(Object.fromEntries(FIELDS.map(({key})=>[key,size(current[key]-1,current[key])])));
        apply();return{get:()=>({...current}),set,apply,mount,getError:()=>error};
    }
    return{KEY,MIN,MAX,FIELDS,DEFAULTS,MOBILE_DEFAULTS,create};
});
