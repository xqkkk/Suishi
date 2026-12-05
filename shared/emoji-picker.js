/* Offline Unicode emoji picker shared by desktop and Android editors. */
(function(root){
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境原样用中文。
    const T=(text,params,context)=>{let api=globalThis.ChronicleI18n;if(!api&&typeof require==='function'){try{api=require('./i18n.js');}catch(_){api=null;}}return api?api.t(text,params,context):String(text).replace(/\{(\w+)\}/g,(whole,key)=>params&&Object.prototype.hasOwnProperty.call(params,key)?String(params[key]??''):whole);};
    const GROUPS=[
        {id:'faces',name:'心情',items:[
            ['😓','汗颜','尴尬 流汗 无语'],['😭','大哭','哭泣 难过'],['😂','笑哭'],['🤣','笑倒'],['😅','尴尬','冷汗'],['🥲','笑着流泪'],['🥹','感动'],['😊','开心'],['🙂','微笑'],['🙃','倒脸'],['😍','喜欢'],['🥰','爱你'],['🤔','思考'],['😴','困了','睡觉'],['😎','酷'],['😤','哼'],['😡','生气'],['🥳','庆祝'],['😀','大笑'],['😆','眯眼笑'],['😉','眨眼'],['😋','美味'],['😘','飞吻'],['😌','释然'],['😔','失落'],['😢','流泪'],['😩','疲惫'],['😫','累了'],['🥺','可怜'],['😰','紧张'],['😨','害怕'],['😱','震惊'],['😳','脸红'],['😶','无言'],['😐','面无表情'],['😑','无语'],['🙄','白眼'],['😒','不开心'],['😮','惊讶'],['🤯','脑袋爆炸'],['🤗','抱抱'],['🤫','嘘'],['🤨','怀疑'],['🫠','融化'],['😪','困倦'],['🤤','流口水'],['🤒','发烧'],['🤕','受伤'],['🤧','感冒'],['🤢','恶心'],['🤡','小丑'],['😈','小恶魔']
        ]},
        {id:'gestures',name:'动作',items:[
            ['🤦','捂脸','facepalm'],['🤦‍♂️','男士捂脸','facepalm'],['🤦‍♀️','女士捂脸','facepalm'],['🫣','捂眼偷看'],['🤭','捂嘴笑'],['🙈','捂眼'],['😮‍💨','叹气'],['👍','赞'],['🙏','谢谢'],['👏','鼓掌'],['💪','加油'],['👌','好的'],['✌️','胜利'],['🤞','好运'],['🤝','握手'],['👋','挥手'],['🫶','比心'],['🤷','摊手'],['🙆','没问题'],['🙅','拒绝'],['🙋','举手'],['🧘','冥想'],['🏃','跑步'],['🚶','散步'],['💃','跳舞'],['🙇','鞠躬']
        ]},
        {id:'life',name:'生活',items:[
            ['🎉','礼花'],['☀️','晴天'],['🌧️','下雨'],['🌈','彩虹'],['🌙','月亮'],['⭐','星星'],['🌸','花'],['🌿','绿叶'],['🍀','幸运草'],['🐱','猫'],['🐶','狗'],['☕','咖啡'],['🍵','茶'],['🍜','面条'],['🍰','蛋糕'],['🍎','苹果'],['💤','睡眠'],['🛌','休息'],['📚','读书'],['📖','阅读'],['✍️','写作'],['💻','电脑'],['📝','笔记'],['🎬','电影'],['🎵','音乐'],['🎮','游戏'],['🏠','回家'],['🚆','火车'],['✈️','旅行'],['⏰','闹钟'],['🎯','目标'],['💡','想法'],['🏆','成就'],['🎁','礼物']
        ]},
        {id:'symbols',name:'符号',items:[
            ['❤️','爱心'],['🧡','橙心'],['💛','黄心'],['💚','绿心'],['💙','蓝心'],['💜','紫心'],['🤍','白心'],['🖤','黑心'],['💔','心碎'],['💕','两颗心'],['✨','闪亮'],['🔥','火热'],['✅','完成'],['☑️','勾选'],['❌','取消'],['❗','注意'],['❓','问号'],['⚠️','警告'],['📌','置顶'],['🔖','书签'],['📍','地点'],['💯','满分'],['🔴','红色圆点'],['🟡','黄色圆点'],['🟢','绿色圆点'],['🔵','蓝色圆点'],['🟣','紫色圆点']
        ]}
    ];
    const CATALOG=GROUPS.flatMap(group=>group.items.map(([emoji,label,keywords=''])=>({emoji,label,keywords,group:group.id})));
    const COMMON=['😓','😭','🤦','🤦‍♂️','🤦‍♀️','🫣','🤭','🙈','😂','🤣','😅','🥲','🥹','😮‍💨','😊','🙂','🙃','😍','🥰','🤔','😴','😎','😤','😡','🥳','🎉','❤️','👍','🙏','👏','💪','✨','✅','☕','📚','💤'];
    const EMOJI=CATALOG.map(({emoji,label})=>[emoji,label]),bindings=new WeakMap();
    // 分类名、表情名按中文原名查译文（context 'emoji'）；GROUPS、EMOJI 里仍是中文原名。搜索时中文名、中文关键词和译名都能搜到。
    const groupName=id=>({common:T('常用',null,'emoji'),faces:T('心情',null,'emoji'),gestures:T('动作',null,'emoji'),life:T('生活',null,'emoji'),symbols:T('符号',null,'emoji')})[id];
    const nameOf=item=>T(item.label,null,'emoji');
    const searchText=item=>{const name=nameOf(item);return(item.emoji+' '+item.label+' '+item.keywords+(name!==item.label?' '+name:'')).toLocaleLowerCase();};
    // target（可选）：返回当前要插入的文本框；备忘录图文编辑时是正在编辑的那一段，缺省为 textarea。
    function attach({button,textarea:fallback,target}){
        if(!button||!fallback)return null;
        let textarea=fallback;const pick=()=>{textarea=(typeof target==='function'&&target())||fallback;};
        if(bindings.has(button))return bindings.get(button);
        const doc=button.ownerDocument,win=doc.defaultView;let popup=null,selection=null,composing=false,search=null,category='common';
        const compositionStart=()=>{composing=true;close();},compositionEnd=()=>{composing=false;};
        button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');
        // 面板关掉后状态立即清掉；节点交给 shared/motion.js 多画一小段退场动画再移除（没有它或“减少动态效果”时立即移除）。
        function close(){if(popup){if(win.ChronicleMotion?.remove)win.ChronicleMotion.remove(popup);else popup.remove();}popup=null;search=null;button.setAttribute('aria-expanded','false');}
        function position(event){if(!popup||event&&popup.contains(event.target))return;const view=win.visualViewport,rect=button.getBoundingClientRect(),x=view?.offsetLeft||0,y=view?.offsetTop||0,w=view?.width||win.innerWidth,h=view?.height||win.innerHeight;
            popup.style.width=Math.min(344,Math.max(180,w-24))+'px';popup.style.maxHeight=Math.max(100,Math.min(430,h-16))+'px';const box=popup.getBoundingClientRect();
            popup.style.left=Math.max(x+8,Math.min(rect.left,x+w-box.width-8))+'px';
            popup.style.top=Math.max(y+8,rect.bottom+box.height+8<=y+h?rect.bottom+6:Math.min(rect.top-box.height-6,y+h-box.height-8))+'px';
        }
        function insert(emoji){
            pick();
            if(composing||textarea.disabled||textarea.readOnly){close();return;}
            const range=selection?.value===textarea.value?selection:{start:textarea.selectionStart,end:textarea.selectionEnd};
            const top=textarea.scrollTop,left=textarea.scrollLeft;close();textarea.focus({preventScroll:true});textarea.setSelectionRange(range.start,range.end);
            const before=textarea.value,expected=before.slice(0,range.start)+emoji+before.slice(range.end);let notified=false;const notice=()=>{notified=true;};textarea.addEventListener('input',notice);
            try{try{doc.execCommand('insertText',false,emoji);}catch(_){}if(textarea.value!==expected)textarea.setRangeText(emoji,range.start,range.end,'end');}finally{textarea.removeEventListener('input',notice);}
            textarea.setSelectionRange(range.start+emoji.length,range.start+emoji.length);textarea.scrollTop=top;textarea.scrollLeft=left;
            if(!notified)textarea.dispatchEvent(new win.Event('input',{bubbles:true}));
        }
        function open(event){
            if(popup){close();return;}pick();if(composing||textarea.disabled||textarea.readOnly)return;
            selection={start:textarea.selectionStart,end:textarea.selectionEnd,value:textarea.value};category='common';
            popup=doc.createElement('section');popup.className='chronicle-emoji-picker';popup.setAttribute('role','dialog');popup.setAttribute('aria-label',T('选择表情'));
            const header=doc.createElement('div');header.className='chronicle-emoji-header';const title=doc.createElement('strong');title.textContent=T('表情');
            const dismiss=doc.createElement('button');dismiss.type='button';dismiss.textContent='×';dismiss.setAttribute('aria-label',T('关闭表情'));dismiss.onclick=()=>{close();button.focus({preventScroll:true});};header.append(title,dismiss);popup.append(header);
            search=doc.createElement('input');search.type='search';search.className='chronicle-emoji-search';search.placeholder=T('搜索表情，如：哭、捂脸、读书');search.setAttribute('aria-label',T('搜索表情'));search.autocomplete='off';popup.append(search);
            const tabs=doc.createElement('div');tabs.className='chronicle-emoji-categories';tabs.setAttribute('role','group');tabs.setAttribute('aria-label',T('表情分类'));
            const grid=doc.createElement('div');grid.className='chronicle-emoji-grid';grid.setAttribute('aria-label',T('可选表情'));
            function render(){
                const query=search.value.trim().toLocaleLowerCase(),items=query?CATALOG.filter(item=>searchText(item).includes(query)):category==='common'?COMMON.map(emoji=>CATALOG.find(item=>item.emoji===emoji)):CATALOG.filter(item=>item.group===category);
                for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(!query&&tab.dataset.category===category));
                grid.replaceChildren();for(const entry of items){const {emoji}=entry,label=nameOf(entry),item=doc.createElement('button');item.type='button';item.textContent=emoji;item.title=label;item.setAttribute('aria-label',label+' '+emoji);item.onmousedown=e=>e.preventDefault();item.onclick=()=>insert(emoji);grid.append(item);}
                if(!items.length){const empty=doc.createElement('p');empty.className='chronicle-emoji-empty';empty.setAttribute('role','status');empty.textContent=T('没有找到表情');grid.append(empty);}position();
            }
            for(const group of [{id:'common',name:'常用'},...GROUPS]){const tab=doc.createElement('button');tab.type='button';tab.textContent=groupName(group.id)||group.name;tab.dataset.category=group.id;tab.onclick=()=>{category=group.id;search.value='';render();};tabs.append(tab);}
            search.addEventListener('input',render);popup.append(tabs,grid);doc.body.append(popup);button.setAttribute('aria-expanded','true');render();if(event?.detail===0)grid.firstElementChild?.focus({preventScroll:true});
        }
        function pointer(event){if(popup&&!popup.contains(event.target)&&!button.contains(event.target))close();}
        function key(event){if(popup&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close();textarea.focus({preventScroll:true});}}
        button.addEventListener('click',open);doc.addEventListener('pointerdown',pointer,true);doc.addEventListener('keydown',key,true);win.addEventListener('resize',position);win.addEventListener('scroll',position,true);win.visualViewport?.addEventListener('resize',position);win.visualViewport?.addEventListener('scroll',position);
        fallback.addEventListener('compositionstart',compositionStart);fallback.addEventListener('compositionend',compositionEnd);
        const api={open,close,destroy(){close();button.removeEventListener('click',open);doc.removeEventListener('pointerdown',pointer,true);doc.removeEventListener('keydown',key,true);win.removeEventListener('resize',position);win.removeEventListener('scroll',position,true);win.visualViewport?.removeEventListener('resize',position);win.visualViewport?.removeEventListener('scroll',position);fallback.removeEventListener('compositionstart',compositionStart);fallback.removeEventListener('compositionend',compositionEnd);bindings.delete(button);}};bindings.set(button,api);return api;
    }
    // Both calendar shells already load this shared module. Keep their compact
    // insertion control beside the text area without a separate platform editor.
    function installCalendar(doc=root.document){
        if(!doc)return null;const textarea=doc.getElementById('textInput')||doc.getElementById('editorText');if(!textarea)return null;
        const existing=doc.getElementById('calendarEmojiButton');if(existing)return bindings.get(existing);
        const button=doc.createElement('button');button.id='calendarEmojiButton';button.type='button';button.className='diary-emoji-button calendar-emoji-button';button.textContent=T('☺ 表情');button.title=T('插入表情');button.setAttribute('aria-label',T('日历插入表情'));
        let toolbar=textarea.previousElementSibling;if(!toolbar?.classList.contains('format-toolbar')){toolbar=doc.createElement('div');toolbar.className='calendar-emoji-toolbar';textarea.before(toolbar);}toolbar.append(button);
        const picker=attach({button,textarea}),overlay=textarea.closest('#editOverlay,#editorMask');
        // 编辑框关掉时一起收起；编辑框自己正在播退场动画（is-leaving，画面上还在）也算已经关掉。
        if(overlay){const observer=new MutationObserver(()=>{if(overlay.classList.contains('is-leaving')||doc.defaultView.getComputedStyle(overlay).display==='none'||overlay.id==='editorMask'&&!overlay.classList.contains('show'))picker.close();});observer.observe(overlay,{attributes:true,attributeFilter:['style','class']});}
        return picker;
    }
    root.ChronicleEmojiPicker={attach,EMOJI,GROUPS,installCalendar};
    if(root.document){if(root.document.readyState==='loading')root.document.addEventListener('DOMContentLoaded',()=>installCalendar(),{once:true});else installCalendar();}
})(typeof globalThis!=='undefined'?globalThis:this);
