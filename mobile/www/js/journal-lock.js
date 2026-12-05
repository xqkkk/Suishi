(function(){
    'use strict';
    const native=()=>window.Capacitor?.Plugins?.JournalContext;
    let service=null,screen=null,cached=null;
    const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
    const button=(text,fn)=>{const n=el('button','journal-tool',text);n.type='button';n.onclick=fn;return n;};
    try{const value=JSON.parse(localStorage.getItem('journalPrivacyLock')||'null');if(value?.enabled)document.documentElement.classList.add('journal-locked');}catch(_){document.documentElement.classList.add('journal-locked');}
    function pattern(host,label){
        const box=el('div','journal-pattern-field');box.append(el('span','',label));const grid=el('div','journal-pattern');
        grid.setAttribute('aria-label',label);const values=[];let drawing=false;const dots=[];
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 100 100');const path=document.createElementNS(svg.namespaceURI,'polyline');svg.append(path);grid.append(svg);
        function add(index){if(index<0||index>8||values.includes(index))return;values.push(index);dots[index].classList.add('selected');dots[index].textContent=String(values.length);path.setAttribute('points',values.map(value=>`${(value%3)*33.333+16.666},${Math.floor(value/3)*33.333+16.666}`).join(' '));}
        for(let i=0;i<9;i++){const dot=button('·',()=>add(i));dot.className='journal-pattern-dot';dot.dataset.dot=String(i);dot.setAttribute('aria-label',T('{label}第{n}点',{label,n:i+1}));dots.push(dot);grid.append(dot);}
        grid.onpointerdown=e=>{drawing=true;grid.setPointerCapture?.(e.pointerId);const dot=e.target.closest('[data-dot]');if(dot)add(Number(dot.dataset.dot));};
        grid.onpointermove=e=>{if(!drawing)return;const dot=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-dot]');if(dot&&grid.contains(dot))add(Number(dot.dataset.dot));};
        grid.onpointerup=()=>drawing=false;grid.onpointercancel=()=>drawing=false;
        box.append(grid,button(T('重画'),()=>{values.length=0;dots.forEach(dot=>{dot.classList.remove('selected');dot.textContent='·';});path.setAttribute('points','');}));host.append(box);return()=>values.slice();
    }
    function secretInput(host,method,label){if(method==='pattern')return pattern(host,label);const wrapper=el('label','journal-field');wrapper.append(el('span','',label));const input=el('input');input.type='password';input.inputMode='numeric';input.maxLength=12;input.autocomplete='off';input.setAttribute('aria-label',label);wrapper.append(input);host.append(wrapper);return()=>input.value;}
    async function reflect(){cached=await service.status();document.documentElement.classList.toggle('journal-locked',cached.locked);document.dispatchEvent(new CustomEvent('chronicle-journal-lock-change',{detail:{locked:cached.locked}}));if(cached.locked){window.MobileJournalFeatures?.closeEmoji?.();native()?.stopSpeaking?.();window.speechSynthesis?.cancel();window.MobileJournalFeatures?.stopRecording();document.querySelectorAll('audio,video').forEach(media=>media.pause());renderUnlock();}const label=document.getElementById('journalLockState');if(label)label.textContent=cached.enabled?(cached.method==='pattern'?T('已启用手势锁'):T('已启用PIN锁')):T('未启用隐私锁');}
    function renderUnlock(){
        screen.replaceChildren(el('h1','',T('岁时')),el('p','',T('日记已锁定')));
        const form=el('form','journal-unlock-form');const getSecret=secretInput(form,cached.method||'pin',cached.method==='pattern'?T('解锁手势'):T('解锁 PIN'));const message=el('p','journal-context-status');
        const submit=el('button','journal-tool',T('解锁'));submit.type='submit';form.append(submit,message);form.onsubmit=async event=>{event.preventDefault();submit.disabled=true;try{if(await service.unlock(getSecret()))await reflect();else message.textContent=T('验证失败，请检查后重试。');}catch(error){message.textContent=error.message;}finally{submit.disabled=false;}};
        if(cached.useSystemAuth&&native())form.append(button(T('使用系统验证'),async()=>{const result=await service.unlockWithSystem();if(result.success)await reflect();else message.textContent=T('设备验证未通过');}));screen.append(form);
    }
    async function configure(method,host){
        document.getElementById('journalLockConfig')?.remove();const box=el('section','journal-lock-config');box.id='journalLockConfig';box.append(el('h4','',method==='pattern'?T('设置手势'):T('设置 PIN')));
        const state=await service.status();const old=state.configured?secretInput(box,state.method,state.method==='pattern'?T('当前手势'):T('当前PIN')):null;
        const value=secretInput(box,method,method==='pattern'?T('新手势'):T('新 PIN（4–12 位数字）'));const confirmation=secretInput(box,method,T('再次确认'));
        const autoLabel=el('label','journal-lock-option');const auto=el('input');auto.type='checkbox';auto.checked=true;autoLabel.append(auto,document.createTextNode(T('离开应用自动锁定')));
        const systemLabel=el('label','journal-lock-option');const system=el('input');system.type='checkbox';system.checked=Boolean(native());systemLabel.append(system,document.createTextNode(T('允许使用设备锁屏密码解锁')));
        const message=el('p','journal-context-status');const save=button(T('保存隐私锁'),async()=>{save.disabled=true;try{if(old&&!await service.verify(old()))throw new Error(T('当前锁验证失败'));await service.configure({method,secret:value(),confirmation:confirmation(),autoLock:auto.checked,useSystemAuth:system.checked});await native()?.setPrivacyLock({enabled:true,appOnly:true});box.remove();await reflect();}catch(error){message.textContent=error.message;}finally{save.disabled=false;}});
        box.append(autoLabel,systemLabel,save,button(T('取消'),()=>box.remove()),message);host.append(box);
    }
    async function initialize(host,overlay){
        if(!window.ChronicleDiaryLock||service)return;screen=overlay;
        service=window.ChronicleDiaryLock.create({storage:localStorage,authenticateSystem:async()=>{if(!native())return{success:false,available:false};const value=await native().authenticate();return{success:value.status==='ok',available:value.status!=='not_configured'};}});
        const panel=el('div','journal-lock-settings');panel.append(el('h4','',T('本机隐私锁')),el('p','journal-context-status',T('使用 PIN 或手势解锁岁时。')));
        const label=el('p');label.id='journalLockState';panel.append(label,button(T('设置 PIN'),()=>configure('pin',panel)),button(T('设置手势'),()=>configure('pattern',panel)),button(T('立即锁定'),async()=>{await service.lock();await reflect();}));
        panel.append(button(T('关闭隐私锁'),async()=>{
            const state=await service.status();if(!state.configured)return;const box=el('div','journal-lock-config');const value=secretInput(box,state.method,state.method==='pattern'?T('当前手势'):T('当前PIN'));const msg=el('p','journal-context-status');box.append(button(T('验证并关闭'),async()=>{if(!await service.verify(value())){msg.textContent=T('验证失败，锁仍启用');return;}await service.disable();await native()?.setPrivacyLock({enabled:false,appOnly:true});box.remove();await reflect();}),button(T('取消'),()=>box.remove()),msg);panel.append(box);
        }));host.append(panel);const old=document.getElementById('journalPrivacy');if(old)old.closest('label').hidden=true;
        const pause=async()=>{if(cached?.enabled&&cached.autoLock){document.documentElement.classList.add('journal-locked');await service.lock();await reflect();}};
        document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});window.Capacitor?.Plugins?.App?.addListener('appStateChange',state=>{if(!state.isActive)pause();});await reflect();
    }
    window.MobileJournalLock={initialize,status:()=>service?.status(),lock:async()=>{if(service){await service.lock();await reflect();}}};
})();
