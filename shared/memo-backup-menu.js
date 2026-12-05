(function(){
    'use strict';
    const T=(text,params,context)=>(globalThis.ChronicleI18n||require('./i18n.js')).t(text,params,context);
    function mount(){
        const host=document.getElementById('menuDataSettings')||document.getElementById('settingsDataHost');
        if(!host||document.getElementById('memoBackupSettings'))return;
        const make=(tag,className,text)=>{const el=document.createElement(tag);el.className=className||'';if(text)el.textContent=text;return el;};
        const section=make('section','jls-section mobile-usage-settings');section.id='memoBackupSettings';
        section.append(make('h3','',T('备忘录备份')),make('p','jls-note settings-hint',T('单独备份所有备忘录，包括历史版本、冲突副本、回收站和未完成草稿。导入只合并，不替换本机内容。')));
        const actions=make('div','jls-actions journal-inline-actions'),status=make('p','jls-note settings-hint');status.setAttribute('role','status');
        for(const [text,method] of [[T('导出备忘录完整备份'),'exportAll'],[T('导入备忘录备份'),'importBackup']]){
            const button=make('button','jls-button ghost-btn',text);button.type='button';button.onclick=async()=>{
                for(const item of actions.children)item.disabled=true;status.textContent='';
                try{
                    const workspace=window.ChronicleMemoWorkspace||window.MobileMemoWorkspace;
                    if(workspace&&await workspace.beforeLeave()===false){status.textContent=T('当前备忘录尚未保存，请先回到备忘录重试保存。');return;}
                    const result=await window.ChronicleMemoAdapter[method]();
                    if(['canceled','cancelled'].includes(result?.status))return;
                    if(result?.status==='error')throw new Error(T('操作未完成'));
                    status.textContent=method==='exportAll'?T('备忘录完整备份已导出。'):T('备忘录备份已合并，原有内容保留。');
                    if(method==='importBackup')workspace?.refresh();
                }catch(_){status.textContent=T('操作未完成，本机内容已保留，请重试。');}
                finally{for(const item of actions.children)item.disabled=false;}
            };actions.append(button);
        }
        section.append(actions,status);host.append(section);
    }
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
