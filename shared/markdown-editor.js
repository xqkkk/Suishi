/* One Markdown writing surface for desktop and Android; the textarea remains the source of truth. */
(function(root,factory){const api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleMarkdownEditor=api;})(typeof globalThis!=='undefined'?globalThis:this,function(root){
    'use strict';
    const T=(text,params,context)=>(globalThis.ChronicleI18n||require('./i18n.js')).t(text,params,context);
    const bindings=new WeakMap();
    function edit(value,start,end,action){
        value=String(value);start=Math.max(0,Math.min(value.length,start));end=Math.max(start,Math.min(value.length,end));
        const result=(from,to,text,a=from+text.length,b=a)=>({from,to,text,start:a,end:b,value:value.slice(0,from)+text+value.slice(to)});
        const marks={bold:'**',italic:'*',strike:'~~',code:'`'};
        if(marks[action]){
            const mark=marks[action],selected=value.slice(start,end),sample=selected||(action==='code'?'代码':'文字');
            if(selected.startsWith(mark)&&selected.endsWith(mark)&&selected.length>mark.length*2)return result(start,end,selected.slice(mark.length,-mark.length),start,end-mark.length*2);
            if(value.slice(Math.max(0,start-mark.length),start)===mark&&value.slice(end,end+mark.length)===mark)return result(start-mark.length,end+mark.length,selected,start-mark.length,end-mark.length);
            return result(start,end,mark+sample+mark,start+mark.length,start+mark.length+sample.length);
        }
        if(action==='table'||action==='rule'||action==='codeblock'){
            const prefix=start&&!value.slice(0,start).endsWith('\n\n')?(value[start-1]==='\n'?'\n':'\n\n'):'';
            const content=action==='table'?'| 项目 | 内容 |\n| --- | --- |\n|  |  |':action==='rule'?'---':'```\n'+(value.slice(start,end)||'代码')+'\n```';
            const text=prefix+content+'\n\n';return result(start,end,text,action==='codeblock'?start+prefix.length+4:start+text.length,action==='codeblock'?start+prefix.length+content.length-4:start+text.length);
        }
        const from=start?value.lastIndexOf('\n',start-1)+1:0,last=end>start&&value[end-1]==='\n'?end-1:end;
        let to=value.indexOf('\n',last);if(to<0)to=value.length;
        const lines=value.slice(from,to).split('\n');
        const patterns={h1:/^#{1,6} /,h2:/^#{1,6} /,h3:/^#{1,6} /,paragraph:/^#{1,6} /,list:/^[-+*] (?!\[[ xX]\] )/,ordered:/^\d+\. /,task:/^[-+*] \[[ xX]\] /,quote:/^> /};
        if(!patterns[action])return null;
        const prefix={h1:'# ',h2:'## ',h3:'### ',paragraph:'',list:'- ',task:'- [ ] ',quote:'> '};
        const toggle=!['h1','h2','h3','paragraph'].includes(action)&&lines.every(line=>patterns[action].test(line.trimStart()));
        const transformed=lines.map((line,index)=>{
            const indent=line.match(/^\s*/)[0],body=line.slice(indent.length);
            const clean=body.replace(['list','ordered','task'].includes(action)?/^(?:[-+*] (?:\[[ xX]\] )?|\d+\. )/:patterns[action],'');
            const marker=toggle?'':action==='ordered'?(index+1)+'. ':prefix[action];
            return indent+marker+clean;
        }).join('\n');
        if(start===end){const firstDelta=transformed.length-(to-from);return result(from,to,transformed,Math.max(from,Math.min(from+transformed.length,start+firstDelta)));}
        return result(from,to,transformed,from,from+transformed.length);
    }
    function continuation(value,start,end){
        if(start!==end)return null;
        const from=start?value.lastIndexOf('\n',start-1)+1:0,line=value.slice(from,start);
        const match=/^(\s*)(?:(\d+)\. |([-+*]) (\[[ xX]\] )?|(>) )(.*)$/.exec(line);
        if(!match)return null;
        if(!match[6].trim())return{from,to:start,text:'',start:from,end:from,value:value.slice(0,from)+value.slice(start)};
        const marker=match[2]?(Number(match[2])+1)+'. ':match[3]?match[3]+' '+(match[4]?'[ ] ':''):'> ';
        const text='\n'+match[1]+marker;return{from:start,to:end,text,start:start+text.length,end:start+text.length,value:value.slice(0,start)+text+value.slice(end)};
    }
    function attach(options){
        const input=options.textarea;if(bindings.has(input))return bindings.get(input);
        const doc=input.ownerDocument,win=doc.defaultView;
        const node=(tag,cls,text)=>{const n=doc.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
        const shell=node('section','chronicle-md-editor');shell.setAttribute('aria-label',T('Markdown 编辑器'));
        const toolbar=node('div','cmd-toolbar');toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label',T('Markdown 格式工具'));
        const panes=node('div','cmd-panes'),preview=options.preview||node('div');preview.classList.add('cmd-preview');preview.setAttribute('aria-label',T('Markdown 预览'));preview.tabIndex=0;
        const footer=node('div','cmd-footer'),status=node('span','cmd-count'),modes=node('div','cmd-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label',T('编辑视图'));
        input.before(shell);shell.append(toolbar,panes,footer);panes.append(input,preview);footer.append(status,modes);
        let enabled=false,readOnly=false,mode='edit',composing=false,timer=null,linkForm=null,linkRange=null;
        const actions=[],modeButtons=[];
        function button(label,caption,handler,parent=toolbar){const b=node('button','cmd-button',caption);b.type='button';b.title=label;b.setAttribute('aria-label',label);b.addEventListener('mousedown',e=>e.preventDefault());b.onclick=handler;parent.append(b);return b;}
        const heading=node('select','cmd-heading');heading.setAttribute('aria-label',T('段落样式'));
        [['',T('段落')],['paragraph',T('正文')],['h1',T('一级标题')],['h2',T('二级标题')],['h3',T('三级标题')]].forEach(([v,t])=>{const o=node('option','',t);o.value=v;heading.append(o);});
        heading.onchange=()=>{if(heading.value)command(heading.value);heading.value='';};toolbar.append(heading);actions.push(heading);
        for(const [action,label,caption] of [['bold',T('粗体（⌘/Ctrl+B）'),'B'],['italic',T('斜体（⌘/Ctrl+I）'),'I'],['strike',T('删除线'),'S'],['list',T('无序列表'),T('• 列表')],['ordered',T('有序列表'),T('1. 列表')],['task',T('任务清单'),'☑'],['quote',T('引用'),'❝'],['code',T('行内代码'),T('〈〉')],['codeblock',T('代码块'),'```'],['link',T('插入链接（⌘/Ctrl+K）'),T('链接')],['table',T('插入表格'),T('表格',null,'markdown')],['rule',T('分隔线'),'—']]){
            const b=button(label,caption,()=>command(action));b.dataset.command=action;actions.push(b);
        }
        for(const [key,label] of [['edit',T('编辑')],['preview',T('预览')],['split',T('对照')]]){const b=button(label,label,()=>setMode(key),modes);b.dataset.mode=key;modeButtons.push(b);}
        function render(){
            clearTimeout(timer);timer=null;if(!enabled)return;
            const length=Array.from(input.value).length;status.textContent=T('{n} 字',{n:length});
            if(mode!=='edit'){
                if(input.value){if(options.renderPreview)options.renderPreview(preview,input.value);else if(root.ChronicleDiaryMarkdown)root.ChronicleDiaryMarkdown.render(preview,input.value,{format:'markdown'});else preview.textContent=input.value;}
                else preview.replaceChildren(node('p','cmd-empty',T('写下内容后，这里会显示排版效果。')));
            }
        }
        function refresh(){clearTimeout(timer);timer=null;render();}
        function setMode(next){
            if(!['edit','preview','split'].includes(next))return;
            mode=enabled?next:'edit';shell.dataset.mode=mode;input.hidden=enabled&&mode==='preview';preview.hidden=!enabled||mode==='edit';
            modeButtons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));closeLink();refresh();
        }
        function setEnabled(value){enabled=Boolean(value);shell.classList.toggle('is-markdown',enabled);toolbar.hidden=!enabled;footer.hidden=!enabled;setMode('edit');}
        function setReadOnly(value){readOnly=Boolean(value);input.readOnly=readOnly;actions.forEach(n=>n.disabled=readOnly);if(readOnly)closeLink();}
        function apply(result){
            if(!result||result.value===input.value||readOnly||input.readOnly||input.disabled||composing)return;
            if(mode==='preview')setMode('edit');
            const top=input.scrollTop,left=input.scrollLeft;input.focus({preventScroll:true});input.setSelectionRange(result.from,result.to);
            let notified=false;const notice=()=>{notified=true;};input.addEventListener('input',notice);
            try{try{doc.execCommand('insertText',false,result.text);}catch(_){}if(input.value!==result.value)input.setRangeText(result.text,result.from,result.to,'end');}finally{input.removeEventListener('input',notice);}
            input.setSelectionRange(result.start,result.end);input.scrollTop=top;input.scrollLeft=left;
            if(!notified)input.dispatchEvent(new win.Event('input',{bubbles:true}));refresh();
        }
        function closeLink(){linkForm?.remove();linkForm=null;linkRange=null;}
        function showLink(){
            closeLink();linkRange={start:input.selectionStart,end:input.selectionEnd,value:input.value};
            linkForm=node('div','cmd-link-form');linkForm.setAttribute('role','group');linkForm.setAttribute('aria-label',T('插入链接'));
            const text=node('input'),url=node('input');text.type='text';text.placeholder=T('链接文字');text.setAttribute('aria-label',T('链接文字'));text.value=input.value.slice(linkRange.start,linkRange.end);url.type='url';url.placeholder='https://';url.setAttribute('aria-label',T('链接地址'));
            const message=node('small','cmd-link-error');message.setAttribute('role','status');linkForm.append(text,url);
            const insert=()=>{
                const target=url.value.trim();if(!/^(https?:\/\/|mailto:)\S+$/i.test(target)){message.textContent=T('请输入 http、https 或 mailto 链接。');url.focus();return;}
                if(input.value!==linkRange.value){closeLink();return;}
                const {start,end}=linkRange,label=(text.value||target).replace(/[\[\]\\]/g,'\\$&');
                const token='['+label+']('+target.replace(/ /g,'%20').replace(/\(/g,'%28').replace(/\)/g,'%29')+')';closeLink();
                apply({from:start,to:end,text:token,start:start+token.length,end:start+token.length,value:input.value.slice(0,start)+token+input.value.slice(end)});
            };
            button(T('插入链接'),T('插入'),insert,linkForm);button(T('取消插入链接'),T('取消'),()=>{closeLink();input.focus({preventScroll:true});},linkForm);linkForm.append(message);toolbar.after(linkForm);
            linkForm.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeLink();input.focus();}else if(e.key==='Enter'){e.preventDefault();insert();}});url.focus();
        }
        function command(name){if(!enabled||readOnly||input.readOnly||input.disabled||composing)return;if(name==='link')return showLink();apply(edit(input.value,input.selectionStart,input.selectionEnd,name));}
        function onInput(){if(!enabled)return;clearTimeout(timer);timer=win.setTimeout(render,160);}
        function onKey(e){
            if(!enabled||readOnly||input.readOnly||input.disabled||composing||e.isComposing||e.keyCode===229)return;
            if((e.metaKey||e.ctrlKey)&&!e.altKey&&!e.shiftKey&&['b','i','k'].includes(e.key.toLowerCase())){e.preventDefault();command({b:'bold',i:'italic',k:'link'}[e.key.toLowerCase()]);}
            else if(e.key==='Enter'&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!e.altKey){const next=continuation(input.value,input.selectionStart,input.selectionEnd);if(next){e.preventDefault();apply(next);}}
        }
        const startComposition=()=>{composing=true;closeLink();},endComposition=()=>{composing=false;onInput();};
        input.addEventListener('input',onInput);input.addEventListener('keydown',onKey);input.addEventListener('compositionstart',startComposition);input.addEventListener('compositionend',endComposition);
        const api={setEnabled,setReadOnly,setMode,refresh,command,get enabled(){return enabled;},get mode(){return mode;},destroy(){clearTimeout(timer);closeLink();input.removeEventListener('input',onInput);input.removeEventListener('keydown',onKey);input.removeEventListener('compositionstart',startComposition);input.removeEventListener('compositionend',endComposition);input.hidden=false;shell.before(input);shell.remove();bindings.delete(input);}};
        bindings.set(input,api);setEnabled(options.enabled);setReadOnly(options.readOnly);return api;
    }
    return{attach,edit,continuation};
});
