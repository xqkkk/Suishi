(function(root,factory){const api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleTaskEditor=api;})(typeof globalThis!=='undefined'?globalThis:this,function(root){
    'use strict';
    const T=(text,params,context)=>(globalThis.ChronicleI18n||require('./i18n.js')).t(text,params,context);
    const locale=()=>(globalThis.ChronicleI18n||require('./i18n.js')).locale();
    const FIELDS=['text','notes','done','urgent','important','images'],IMAGE_LIMIT=9;
    // 图片只保存附件描述；比较时用规整后的 JSON，避免数组引用不同被当成修改。
    function imageList(value){const model=root.CalendarSyncModel;if(model?.normalizeTodoImages)return model.normalizeTodoImages({images:value}).images||[];return Array.isArray(value)?value.filter(item=>item&&typeof item.id==='string'&&/^img_[A-Za-z0-9_-]{1,180}$/.test(item.id)).slice(0,IMAGE_LIMIT):[];}
    function dateKey(value){if(!value)return null;const m=/^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);if(!m)throw Error(T('请选择有效日期'));const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));if(d.getUTCFullYear()!==+m[1]||d.getUTCMonth()!==+m[2]-1||d.getUTCDate()!==+m[3])throw Error(T('请选择有效日期'));return [+m[1],+m[2],+m[3]].join('-');}
    function values(todo,date){return{text:String(todo?.text||''),notes:String(todo?.notes||''),done:!!todo?.done,urgent:!!todo?.urgent,important:!!todo?.important,images:JSON.stringify(imageList(todo?.images)),date:date||null};}
    function createController(options){
        function table(id){const value=options.getTables()[id];if(!value||value.archived)throw Error(T('所属日历已被删除或归档，编辑内容已保留'));return value;}
        function find(ref){const t=table(ref.tableId),list=ref.dateKey?(t.todoData||{})[ref.dateKey]:t.todos;const index=(list||[]).findIndex(v=>v.id===ref.id);return index<0?null:{table:t,list,index,todo:list[index]};}
        function begin(reference,initial={}){const ref={...reference,dateKey:dateKey(reference.dateKey)};const found=ref.id?find(ref):null;if(ref.id&&!found)throw Error(T('待办已被删除或移动'));const t=table(ref.tableId);const todo=found?.todo||{text:initial.text||'',notes:initial.notes||'',createdAt:0};return{ref,draftRef:{...ref},creating:!found,tableName:t.name||T('未命名日历'),base:values(todo,ref.dateKey),createdAt:todo.createdAt||0};}
        async function save(session,input,force=false){
            const desired=values(input,dateKey(input.date));desired.text=desired.text.trim();if(!desired.text)throw Error(T('请填写待办标题'));if(desired.notes.length>200000)throw Error(T('详细说明过长，请控制在 20 万字以内'));
            let found=session.creating?null:find(session.ref);if(!session.creating&&!found)throw Error(T('这项待办已被删除或移动，输入已保留'));
            const latest=found?values(found.todo,session.ref.dateKey):session.base;
            const changed=Object.keys(desired).filter(key=>desired[key]!==session.base[key]);
            const conflicts=changed.filter(key=>latest[key]!==session.base[key]&&latest[key]!==desired[key]);
            if(conflicts.length&&!force){const error=Error(T('这项待办在其他地方有更新，你的输入已保留。'));error.conflict=latest;throw error;}
            const next={...latest};for(const key of changed)next[key]=desired[key];
            const t=table(session.ref.tableId),created=session.creating;
            let todo=found?.todo;
            if(!todo){todo={id:options.createId(),text:next.text,done:next.done,urgent:next.urgent,important:next.important,createdAt:Date.now()};}
            for(const key of FIELDS){
                if(key==='images'){const list=JSON.parse(next.images||'[]');if(list.length)todo.images=list;else delete todo.images;continue;}
                if(key!=='notes'||next.notes!==''||Object.hasOwn(todo,'notes'))todo[key]=next[key];
            }
            if(next.notes!==latest.notes||(created&&next.notes))todo.notesUpdatedAt=options.timestamp?.()||Date.now();
            if(created||next.date!==session.ref.dateKey){
                if(found){found.list.splice(found.index,1);if(session.ref.dateKey&&!found.list.length)delete t.todoData[session.ref.dateKey];}
                let list;if(next.date){t.todoData ||= {};list=t.todoData[next.date] ||= [];}else list=t.todos ||= [];
                list.push(todo);
            }
            // Pin a retry to the same task and new date before attempting I/O.
            // A failed native write must never create a second task on retry.
            session.ref={...session.ref,id:todo.id,dateKey:next.date};session.creating=false;session.base=values(todo,next.date);session.createdAt=todo.createdAt;
            if(created||changed.length||session.pending){session.pending=true;await options.persist();session.pending=false;options.onChange?.();}
            return{reference:{...session.ref},todo};
        }
        return{begin,save};
    }
    function appendNotes(parent,todo){
        if(!String(todo?.notes||'').trim())return;
        const d=parent.ownerDocument,details=d.createElement('details');details.className='task-notes';
        const summary=d.createElement('summary'),preview=d.createElement('span');preview.className='task-notes-preview';preview.textContent=todo.notes;
        const toggle=d.createElement('span');toggle.className='task-notes-toggle';toggle.textContent=T('展开说明');
        const full=d.createElement('div');full.className='task-notes-body';full.textContent=todo.notes;
        summary.append(preview,toggle);details.append(summary,full);details.addEventListener('toggle',()=>{toggle.textContent=details.open?T('收起说明'):T('展开说明');});parent.append(details);
    }
    function appendImageBadge(parent,todo){const count=imageList(todo?.images).length;if(!count)return null;const d=parent.ownerDocument,badge=d.createElement('span');badge.className='task-image-count';badge.textContent=T('图片 {n}',{n:count});badge.title=T('这项待办附有 {n} 张图片',{n:count});parent.append(badge);return badge;}
    function create(options){
        const controller=createController(options),d=options.document||root.document;
        let dialog,session,returnFocus,busy=false,conflict=null,dirty=false,draftTimer,backBinding,backTicket=0,onSaved,imageState=[],viewer;
        const node=(tag,cls,text)=>{const n=d.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
        const byId=id=>d.getElementById(id);
        function read(){return{text:byId('taskEditorTitle').value,notes:byId('taskEditorNotes').value,date:byId('taskEditorDate').value,done:byId('taskEditorDone').checked,urgent:byId('taskEditorUrgent').checked,important:byId('taskEditorImportant').checked,images:imageState.map(item=>JSON.parse(JSON.stringify(item)))};}
        // ---------- 图片：原图存入附件库并排队上传，这里只记描述 ----------
        function mediaStore(){try{return options.media?.()||null;}catch(_){return null;}}
        function markDirty(){dirty=true;clearTimeout(draftTimer);draftTimer=setTimeout(keepDraft,400);}
        function renderImages(){
            const grid=byId('taskEditorImages');if(!grid)return;grid.replaceChildren();const media=mediaStore();
            imageState.forEach((image,index)=>{
                const item=node('div','task-editor-image'),show=node('button','task-editor-image-open'),img=node('img'),remove=node('button','task-editor-image-remove','×');
                show.type='button';show.setAttribute('aria-label',T('查看第 {n} 张图片',{n:index+1}));img.alt='';img.decoding='async';show.append(img);show.onclick=()=>showImage(image);
                remove.type='button';remove.setAttribute('aria-label',T('移除第 {n} 张图片',{n:index+1}));remove.onclick=()=>{imageState.splice(index,1);markDirty();renderImages();};
                item.append(show,remove);
                // 编辑（旋转、裁剪）：有图片编辑模块、附件库能存图时才出现，在左上角。
                if(root.ChronicleImageEditor&&media?.addImage){const edit=node('button','task-editor-image-edit');edit.type='button';edit.title=T('编辑图片');edit.setAttribute('aria-label',T('编辑第 {n} 张图片',{n:index+1}));edit.append(root.ChronicleImageEditor.icon(d,'crop',14,2.4));edit.onclick=()=>editImage(image);item.append(edit);}
                grid.append(item);
                if(!media?.urlForAttachment){item.classList.add('is-missing');return;}
                Promise.resolve().then(()=>media.urlForAttachment(image,{preview:true})).then(url=>{if(!img.isConnected)return;if(url)img.src=url;else item.classList.add('is-missing');}).catch(()=>{if(img.isConnected)item.classList.add('is-missing');});
            });
            byId('taskEditorAddImage').hidden=imageState.length>=IMAGE_LIMIT;byId('taskEditorImageCount').textContent=imageState.length?imageState.length+' / '+IMAGE_LIMIT:'';
        }
        async function addImages(files){
            const media=mediaStore(),status=byId('taskEditorStatus');
            if(!media?.addImage){status.textContent=T('当前环境暂不能添加图片');return;}
            const room=IMAGE_LIMIT-imageState.length;if(room<=0){status.textContent=T('每项待办最多 {limit} 张图片',{limit:IMAGE_LIMIT});return;}
            status.textContent=T('正在添加图片…');let added=0,failed=0;
            for(const file of files.slice(0,room)){
                try{const image=imageList([await media.addImage(file)])[0];if(image&&!imageState.some(item=>item.id===image.id)){imageState.push(image);added++;}}
                catch(_){failed++;}
            }
            status.textContent=failed?(added?T('已添加 {added} 张，{failed} 张未能添加',{added,failed}):T('图片未能添加，请换一张或重试')):files.length>room?T('已添加 {added} 张；每项待办最多 {limit} 张',{added,limit:IMAGE_LIMIT}):'';
            if(added){markDirty();renderImages();}
        }
        // 编辑结果当作一张新图片存进附件库，在这项待办里换掉原来那张；原图文件不动。取消、没改动、没存成都保持原样。
        let editingImage=false;
        async function editImage(image){
            const Editor=root.ChronicleImageEditor,media=mediaStore(),status=byId('taskEditorStatus');
            if(!Editor||!media?.addImage||editingImage||busy)return;
            editingImage=true;const current=session;
            try{
                const result=await Editor.open({document:d,source:()=>Editor.loadOriginal(media,image.id)});
                if(!result||session!==current||!dialog?.open)return;
                status.textContent=T('正在保存编辑后的图片…');
                let next=null;try{next=imageList([await media.addImage(result.file)])[0]||null;}catch(_){next=null;}
                if(session!==current||!dialog?.open)return;
                if(!next){status.textContent=T('编辑后的图片没能保存，原图没有改动，请重试。');return;}
                const at=imageState.findIndex(item=>item.id===image.id);
                if(at<0){status.textContent='';return;}
                if(imageState.some((item,i)=>i!==at&&item.id===next.id))imageState.splice(at,1);else imageState[at]=next;
                status.textContent='';markDirty();renderImages();
            }finally{editingImage=false;}
        }
        function showImage(image){
            if(!viewer){viewer=node('dialog','task-image-viewer');const img=node('img'),closeViewer=node('button','task-image-viewer-close','×');img.alt='';closeViewer.type='button';closeViewer.setAttribute('aria-label',T('关闭图片'));closeViewer.onclick=()=>viewer.close();viewer.append(img,closeViewer);viewer.addEventListener('click',event=>{if(event.target===viewer)viewer.close();});d.body.append(viewer);}
            const img=viewer.querySelector('img'),media=mediaStore();img.removeAttribute('src');viewer.showModal();
            Promise.resolve().then(()=>media?.urlForAttachment?.(image)).then(url=>{if(url)img.src=url;else byId('taskEditorStatus').textContent=T('原图还没下载到这台设备，联网后再试');}).catch(()=>{byId('taskEditorStatus').textContent=T('原图暂时打不开');});
        }
        function draftKey(){return 'chronicle-task-draft:'+JSON.stringify([session.draftRef.tableId,session.draftRef.id||'new',session.draftRef.dateKey]);}
        function keepDraft(){clearTimeout(draftTimer);if(!session||!dirty)return true;try{root.localStorage?.setItem(draftKey(),JSON.stringify({base:session.base,input:read(),at:Date.now()}));return true;}catch(_){byId('taskEditorStatus').textContent=T('草稿未能暂存，请先保存再关闭');return false;}}
        async function bindBack(){const ticket=++backTicket;const app=root.Capacitor?.Plugins?.App;if(!app?.addListener)return;try{const binding=await app.addListener('backButton',()=>{if(root.ChronicleContextMenu?.consumeBack?.())return;if(dialog.open)close();});if(ticket!==backTicket||!dialog.open)await binding.remove();else backBinding=binding;}catch(_){}}
        function focusBack(){if(returnFocus?.isConnected){returnFocus.focus({preventScroll:true});return;}const row=[...d.querySelectorAll('[data-todo-id]')].find(row=>row.dataset.todoId===session?.ref.id&&row.dataset.tableId===session.ref.tableId);row?.querySelector('.task-title-button')?.focus({preventScroll:true});}
        function fitViewport(){if(!dialog?.open)return;const view=root.visualViewport,height=view?.height||root.innerHeight;dialog.style.setProperty('--task-editor-height',height+'px');dialog.style.top=((view?.offsetTop||0)+height/2)+'px';}
        function close(discard=false){if(busy)return;if(discard){try{root.localStorage?.removeItem(draftKey());}catch(_){}dirty=false;}else if(!keepDraft())return;clearTimeout(draftTimer);dialog.close();focusBack();}
        async function save(force=false){
            if(busy)return;keepDraft();busy=true;const button=byId('taskEditorSave'),status=byId('taskEditorStatus'),key=draftKey();for(const input of dialog.querySelectorAll('input,textarea'))input.disabled=true;button.disabled=true;button.textContent=T('保存中…');byId('taskEditorClose').disabled=true;byId('taskEditorCancel').disabled=true;
            try{const result=await controller.save(session,read(),force);onSaved?.(result);try{root.localStorage?.removeItem(key);}catch(_){}dirty=false;dialog.close();focusBack();}
            catch(error){status.textContent=error.message||T('本机保存失败，请重试，输入已保留');if(error.conflict){conflict=error.conflict;byId('taskEditorConflict').hidden=false;byId('taskEditorLatest').textContent=[conflict.text,conflict.notes].filter(Boolean).join('\n\n');}keepDraft();}
            finally{busy=false;for(const input of dialog.querySelectorAll('input,textarea'))input.disabled=false;button.disabled=false;button.textContent=T('保存');byId('taskEditorClose').disabled=false;byId('taskEditorCancel').disabled=false;}
        }
        function field(label,id,tag,type){const holder=node('label','task-editor-field'),title=node('span','task-editor-label',label),input=node(tag);input.id=id;if(type)input.type=type;holder.append(title,input);return holder;}
        function ensure(){if(dialog)return;dialog=node('dialog','task-editor-dialog');dialog.id='taskEditorDialog';dialog.setAttribute('aria-labelledby','taskEditorHeading');
            const form=node('form','task-editor-form');form.noValidate=true;form.onsubmit=e=>{e.preventDefault();save();};
            const header=node('header','task-editor-header'),heading=node('div'),h=node('h2','',T('编辑待办'));h.id='taskEditorHeading';const context=node('p','task-editor-context');context.id='taskEditorContext';heading.append(h,context);
            const closeButton=node('button','task-editor-close','×');closeButton.id='taskEditorClose';closeButton.type='button';closeButton.setAttribute('aria-label',T('关闭待办编辑'));closeButton.onclick=()=>close();header.append(heading,closeButton);
            const body=node('div','task-editor-content'),title=field(T('标题'),'taskEditorTitle','textarea'),notes=field(T('详细说明（选填）'),'taskEditorNotes','textarea');title.querySelector('textarea').rows=2;title.querySelector('textarea').placeholder=T('例如：托福考试');notes.querySelector('textarea').rows=9;notes.querySelector('textarea').placeholder=T('考试时间、完整地点、交通安排、需要携带的材料…\n可以换行，完整记录所有补充信息。');notes.querySelector('textarea').maxLength=200000;
            const imagesBox=node('div','task-editor-field task-editor-images'),imagesHead=node('div','task-editor-images-head'),imageCount=node('span','task-editor-image-count'),imageGrid=node('div','task-editor-image-grid'),addImage=node('button','task-editor-secondary task-editor-add-image',T('添加图片')),picker=node('input');
            imageCount.id='taskEditorImageCount';imageGrid.id='taskEditorImages';addImage.id='taskEditorAddImage';addImage.type='button';picker.id='taskEditorImageInput';picker.type='file';picker.accept='image/*';picker.multiple=true;picker.hidden=true;
            addImage.onclick=()=>picker.click();picker.onchange=()=>{const files=[...(picker.files||[])];picker.value='';if(files.length)addImages(files);};
            imagesHead.append(node('span','task-editor-label',T('图片（选填）')),imageCount);imagesBox.append(imagesHead,imageGrid,addImage,picker);
            const meta=node('div','task-editor-meta'),date=field(T('日期（选填）'),'taskEditorDate','input','date'),flags=node('div','task-editor-flags');
            for(const [id,label]of [['Done',T('已完成')],['Urgent',T('紧急')],['Important',T('重要')]]){const holder=node('label'),input=node('input');input.type='checkbox';input.id='taskEditor'+id;holder.append(input,node('span','',label));flags.append(holder);}meta.append(date,flags);
            const conflictBox=node('div','task-editor-conflict');conflictBox.id='taskEditorConflict';conflictBox.hidden=true;const details=node('details'),summary=node('summary','',T('查看其他地方的最新内容')),latest=node('pre');latest.id='taskEditorLatest';details.append(summary,latest);const overwrite=node('button','task-editor-secondary',T('保存我的修改'));overwrite.type='button';overwrite.onclick=()=>save(true);conflictBox.append(details,overwrite);
            body.append(title,notes,imagesBox,meta,conflictBox);const footer=node('footer','task-editor-footer'),info=node('div','task-editor-info'),stamp=node('span');stamp.id='taskEditorCreated';const status=node('span','task-editor-status');status.id='taskEditorStatus';status.setAttribute('role','status');info.append(stamp,status);
            const buttons=node('div','task-editor-buttons'),cancel=node('button','task-editor-secondary',T('取消')),submit=node('button','task-editor-primary',T('保存'));cancel.id='taskEditorCancel';cancel.type='button';cancel.onclick=()=>close(true);submit.id='taskEditorSave';submit.type='submit';buttons.append(cancel,submit);footer.append(info,buttons);form.append(header,body,footer);dialog.append(form);d.body.append(dialog);
            form.addEventListener('input',()=>{dirty=true;clearTimeout(draftTimer);draftTimer=setTimeout(keepDraft,400);});
            dialog.addEventListener('cancel',event=>{event.preventDefault();close();});dialog.addEventListener('keydown',event=>{if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)&&!event.isComposing){event.preventDefault();save();}});
            dialog.addEventListener('close',()=>{backTicket++;backBinding?.remove?.();backBinding=null;});
            root.visualViewport?.addEventListener('resize',fitViewport);root.visualViewport?.addEventListener('scroll',fitViewport);root.addEventListener?.('resize',fitViewport);
            root.addEventListener?.('pagehide',keepDraft);
        }
        function open(ref,initial={}){ensure();if(dialog.open)return;try{session=controller.begin(ref,initial);}catch(error){options.onError?.(error.message);return false;}returnFocus=d.activeElement;onSaved=initial.onSaved;conflict=null;dirty=false;byId('taskEditorConflict').hidden=true;byId('taskEditorStatus').textContent='';let input=session.base;
            try{const raw=JSON.parse(root.localStorage?.getItem(draftKey())||'null');if(raw&&Date.now()-raw.at<30*86400000&&(!session.creating||!initial.text||initial.text===raw.base.text)){input=raw.input;if(raw.base&&typeof raw.base.text==='string'&&typeof raw.base.notes==='string')session.base=raw.base;dirty=true;byId('taskEditorStatus').textContent=T('已恢复未保存的草稿');}}catch(_){}
            byId('taskEditorHeading').textContent=session.creating?T('新建待办'):T('编辑待办');byId('taskEditorContext').textContent=session.tableName+(session.ref.dateKey?' · '+session.ref.dateKey.replace(/-/g,'/'): ' · '+T('无指定日期'));
            byId('taskEditorTitle').value=input.text||'';byId('taskEditorNotes').value=input.notes||'';byId('taskEditorDate').value=input.date?input.date.split('-').map((v,i)=>i?String(v).padStart(2,'0'):v).join('-'):'';
            for(const field of ['done','urgent','important'])byId('taskEditor'+field[0].toUpperCase()+field.slice(1)).checked=!!input[field];
            imageState=imageList(typeof input.images==='string'?JSON.parse(input.images||'[]'):input.images);renderImages();
            byId('taskEditorCreated').textContent=session.createdAt?T('创建于 {time}',{time:new Date(session.createdAt).toLocaleString(locale(),{hour12:false})}):T('标题用于列表展示，详细说明可随时展开');dialog.showModal();fitViewport();bindBack();byId('taskEditorTitle').focus({preventScroll:true});return true;
        }
        return{open,close,isOpen:()=>!!dialog?.open};
    }
    return{createController,create,appendNotes,appendImageBadge,imageList,dateKey,IMAGE_LIMIT};
});
