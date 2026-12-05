/* One durable settings surface; switching sections never rebuilds editors. */
(function(){
 'use strict';let selected='general';
 function showSection(name){const panel=document.getElementById('settingsPanel-'+name);if(!panel)return;selected=name;const scroller=document.getElementById('settingsHost');if(scroller)scroller.scrollTop=0;document.querySelectorAll('[data-settings-panel]').forEach(node=>node.hidden=node.dataset.settingsPanel!==name);document.querySelectorAll('[data-settings-section]').forEach(node=>{const active=node.dataset.settingsSection===name;node.setAttribute('aria-selected',String(active));node.classList.toggle('active',active);});}
 for(const button of document.querySelectorAll('[data-settings-section]')){button.onclick=()=>showSection(button.dataset.settingsSection);button.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const tabs=[...document.querySelectorAll('[data-settings-section]')],at=tabs.indexOf(button);const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(at+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;tabs[next].focus();showSection(tabs[next].dataset.settingsSection);};}
 const info=document.getElementById('settingsInfo'),exitFold=document.createElement('details'),exitBody=document.createElement('div');let exitSequence=0;
 exitFold.className='settings-diagnostics';exitFold.id='startupExitDiagnostics';const exitSummary=document.createElement('summary');exitSummary.textContent=T('上次应用退出');exitBody.className='settings-info';exitBody.id='startupExitDiagnosticsBody';exitBody.textContent=T('展开后读取本应用的系统退出记录。');exitFold.append(exitSummary,exitBody);// 与“连接状态与诊断”并列，不再藏在它里面。
 (info?.closest('details')||info)?.insertAdjacentElement('afterend',exitFold);
 const EXIT_REASON={0:T('原因未记录'),1:T('应用自己退出'),2:T('被系统信号结束'),3:T('系统内存不足时回收'),4:T('程序崩溃'),5:T('原生组件崩溃'),6:T('应用无响应（ANR）'),7:T('启动失败'),8:T('权限变更后重启'),9:T('占用资源过多被系统结束'),10:T('用户手动结束（划掉最近任务、清理后台或强行停止）'),11:T('用户停止应用'),12:T('依赖的组件退出'),13:T('系统安排结束（如省电管理清理后台）'),14:T('系统冻结后台应用'),15:T('应用安装状态变化'),16:T('更新安装后重启')};
 // 崩溃、无响应、启动失败才算软件异常；其余是系统或用户正常结束进程。
 const ABNORMAL=new Set([4,5,6,7]);
 // 系统附带的英文说明只翻译已知的几类；其余不显示原文，避免把不明内容带到界面上。
 const DESCRIPTION=[[/remove task|swipe/i,T('从最近任务中划掉')],[/force.?stop|stop app|forcestop/i,T('强行停止')],[/install|replac|pkg |package (changed|removed|updated)|update/i,T('安装或更新应用')],[/too many (cached|empty)|empty for too long|trim empty|cached idle|lru/i,T('后台进程过多，系统回收')],[/low ?mem|lmk|memory pressure|min_adj/i,T('内存紧张，系统回收')],[/excessive cpu/i,T('后台占用 CPU 过多')],[/kill.?(all|background)|clear|clean/i,T('系统或手机管家清理后台')],[/freez/i,T('系统冻结后台应用')],[/depend|provider/i,T('依赖的组件结束')],[/stop user|user (request|stop)/i,T('用户操作')]];
 const describe=text=>{const value=String(text||'');for(const [pattern,label] of DESCRIPTION)if(pattern.test(value))return label;return '';};
 const IMPORTANCE=value=>value<=125?T('前台使用中'):value<=230?T('可见但不在前台'):value<=350?T('后台运行'):value<1000?T('后台缓存'):T('已不在运行');
 async function refreshStartupDiagnostics(){
  if(!exitFold.open)return;const sequence=++exitSequence,native=window.Capacitor?.Plugins?.CalendarWidget;
  if(!native?.readStartupDiagnostics){exitBody.textContent=T('当前系统或安装包不提供历史退出信息。');return;}
  exitBody.textContent=T('正在读取系统退出记录…');
  try{const result=await native.readStartupDiagnostics();if(sequence!==exitSequence||!exitFold.open)return;
   if(!result?.supported||result.available===false){exitBody.textContent=T('当前系统暂不提供历史退出信息。');return;}
   const records=Array.isArray(result.exits)?result.exits.slice(0,5):[],abnormal=records.filter(record=>ABNORMAL.has(Number(record.reason))).length;
   const lines=[records.length?(abnormal?T('发现 {n} 次异常退出（崩溃、无响应或启动失败），请把这里的内容发给开发者。',{n:abnormal}):T('最近 {n} 次退出都是系统或你自己结束进程，没有发现崩溃或无响应。',{n:records.length})):T('系统尚无本应用退出记录。')];
   for(const record of records){const time=Number(record.timestamp),reason=Number(record.reason),stamp=Number.isFinite(time)&&time>0?new Date(time).toLocaleString(window.ChronicleI18n?.locale?.()||'zh-CN',{hour12:false}):T('时间未记录'),memory=value=>Number.isFinite(Number(value))&&Number(value)>0?(Number(value)/1024).toFixed(1)+' MB':T('未采样'),importance=Number(record.importance);
    const parts=[stamp+' · '+(ABNORMAL.has(reason)?'⚠ ':'')+(EXIT_REASON[reason]||T('其他退出（{code}）',{code:reason}))];
    if(Number.isFinite(importance)&&importance>0)parts.push(T('当时：{state}',{state:IMPORTANCE(importance)}));
    const detail=describe(record.description);if(detail)parts.push(T('系统说明：{detail}',{detail}));
    parts.push(T('内存：实际占用（PSS）{pss} · 含共享库（RSS）{rss}',{pss:memory(record.pssKiB),rss:memory(record.rssKiB)}));lines.push(parts.join('\n'));}
   lines.push(T('说明：安卓会在内存紧张或省电时结束后台应用，下次打开会重新启动，本机内容不受影响。RSS 包含系统 WebView 等共享组件，比实际独占的内存大。'));
   exitBody.textContent=lines.join('\n\n');
  }catch(_){if(sequence===exitSequence&&exitFold.open)exitBody.textContent=T('系统退出信息暂未取得，关闭后重新展开可重试。');}
 }
 exitFold.ontoggle=()=>{if(exitFold.open)refreshStartupDiagnostics();else exitSequence++;};
 showSection(selected);window.MobileSettingsMenu={showSection,currentSection:()=>selected,refreshStartupDiagnostics};
})();
