/* Usage recording preferences live in the existing menu; history stays independent. */
(function () {
    'use strict';
    const ipc = (() => { try { return window.require?.('electron').ipcRenderer; } catch (_) { return null; } })();
    const node = (tag, cls, text) => { const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n; };
    let mounted;
    // 点“授权读取窗口标题”后的指引；授权生效时由 showPermission 清掉，避免与“已获得权限”同时出现。
    const GUIDE=T('请在系统设置 → 隐私与安全性 → 辅助功能中允许“岁时”。授权后会自动开始记录标题。');
    async function mount() {
        const host=document.getElementById('usageSettingsSlot');if(!host||!ipc)return null;if(mounted){mounted.refresh();return mounted;}
        const section=node('section','jls-section');section.append(node('h3','',T('时间轴记录')),node('p','jls-note',T('记录前台应用、窗口标题和屏幕状态，用来生成时间轴。')));
        const controls={};
        for(const [key,label] of [['enabled',T('自动记录本机使用时间')],['recordApplications',T('记录前台应用名称')],['recordTitles',T('记录窗口标题（文档名、网页标题等）')],['syncEnabled',T('使用坚果云同步使用时间')]]){
            const wrap=node('label','jls-check'),input=node('input');input.type='checkbox';input.id='usage-'+key;controls[key]=input;wrap.append(input,node('span','',label));section.append(wrap);
        }
        const row=node('label','jls-field');row.append(node('span','jls-field-label',T('空闲判定')));
        const threshold=node('select');threshold.setAttribute('aria-label',T('使用时间空闲判定'));for(const [value,minutes]of [[60,1],[180,3],[300,5],[600,10]]){const o=node('option','',T('无操作 {n} 分钟',{n:minutes}));o.value=value;threshold.append(o);}controls.idleThresholdSeconds=threshold;row.append(threshold);section.append(row);
        const permission=node('p','jls-note'),actions=node('div','jls-actions'),message=node('p','jls-message');message.setAttribute('role','status');
        const authorize=node('button','jls-button',T('授权读取窗口标题'));authorize.type='button';actions.append(authorize);
        const exportButton=node('button','jls-button',T('导出使用时间'));exportButton.type='button';actions.append(exportButton);
        const cadence=node('p','jls-note');section.append(permission,actions,cadence,message);host.append(section);
        let original=null,config=null,busy=false;
        function showPermission(value){if(value?.titlePermission==='granted'&&message.textContent===GUIDE)message.textContent='';const windows=value.platform==='win32';authorize.hidden=windows||!value.captureSupported;permission.textContent=!value.captureSupported?T('可查看和同步其他设备的记录。'):windows?T('记录前台应用和使用状态，窗口标题可单独开关。'):value.titlePermission==='granted'?T('已获得窗口标题读取权限。'):T('在 macOS「辅助功能」中授权后，可记录窗口标题。');cadence.textContent=windows?T('应用切换、锁屏和电源变化通过系统事件记录；基础状态与标题约 5 秒检查。每 15 秒保存一次，默认每 5 分钟同步更新。'):T('应用切换即时记录；基础状态约 2 秒检查，标题约 5 秒检查。每 15 秒保存一次，默认每 5 分钟同步更新。');}
        const values=()=>({enabled:controls.enabled.checked,recordApplications:controls.recordApplications.checked,recordTitles:controls.recordTitles.checked,syncEnabled:controls.syncEnabled.checked,idleThresholdSeconds:Number(threshold.value)});
        function updateAvailability(){controls.recordTitles.disabled=!config?.captureSupported||!controls.recordApplications.checked;authorize.disabled=!config?.captureSupported||!controls.enabled.checked||!controls.recordApplications.checked||!controls.recordTitles.checked;}
        function fill(value){config=value;for(const [key,control]of Object.entries(controls)){if(control.type==='checkbox')control.checked=Boolean(value[key]);else {if(![...control.options].some(o=>o.value===String(value[key]))){const option=node('option','',T('{n} 秒',{n:value[key]}));option.value=value[key];control.append(option);}control.value=value[key];}}
            original=JSON.stringify(values());if(!value.captureSupported){for(const key of ['enabled','recordApplications','recordTitles','idleThresholdSeconds'])controls[key].disabled=true;}
            showPermission(value);updateAvailability();}
        async function save(){if(!config||busy)return;busy=true;try{fill(await ipc.invoke('usage-set-settings',values()));message.textContent=T('使用时间设置已保存。');message.classList.remove('is-error');}catch(_){message.textContent=T('保存未完成，请重试；已有记录保留。');message.classList.add('is-error');throw Error(message.textContent);}finally{busy=false;}}
        authorize.onclick=async()=>{try{if(JSON.stringify(values())!==original)await save();const status=await ipc.invoke('usage-request-title-permission');if(status?.titlePermission==='granted')showPermission(status);else message.textContent=GUIDE;}catch(_){message.textContent=T('请先保存设置，再重新请求授权。');}};
        exportButton.onclick=async()=>{try{const result=await ipc.invoke('usage-export');if(result.status==='saved')message.textContent=T('使用时间已导出至所选位置。');}catch(_){message.textContent=T('导出未完成，请重试。');}};
        controls.enabled.onchange=updateAvailability;controls.recordApplications.onchange=updateAvailability;controls.recordTitles.onchange=updateAvailability;
        ipc.on?.('usage-updated',()=>{if(document.getElementById('menuDropdown')?.classList.contains('show')&&!document.getElementById('menuPanelRecord')?.hidden)ipc.invoke('usage-status').then(showPermission).catch(()=>{});});
        mounted={changed:()=>Boolean(original&&JSON.stringify(values())!==original),save,refresh:()=>{if(config?.captureSupported)ipc.invoke('usage-status').then(showPermission).catch(()=>{});}};
        try{fill(await ipc.invoke('usage-get-settings'));}catch(_){message.textContent=T('使用时间设置暂不可用，请重新打开岁时。');Object.values(controls).forEach(c=>c.disabled=true);authorize.disabled=true;}
        return mounted;
    }
    window.ChronicleUsageSettings={mount};
})();
