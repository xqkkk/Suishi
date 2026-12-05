/* Shared textarea indentation, using native editing to retain undo history. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleTextIndent=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    const INDENT='    ',bindings=new WeakMap();
    function edit(value,start,end,options={}){
        value=String(value);start=Math.max(0,Math.min(value.length,start));end=Math.max(start,Math.min(value.length,end));
        if(!options.outdent&&start===end)return{value:value.slice(0,start)+INDENT+value.slice(end),start:start+4,end:end+4,from:start,to:end,text:INDENT};
        const from=start===0?0:value.lastIndexOf('\n',start-1)+1;
        const last=end>start&&value[end-1]==='\n'?end-1:end;
        let to=value.indexOf('\n',last);if(to<0)to=value.length;
        const changes=[];let offset=from;
        const text=value.slice(from,to).split('\n').map(line=>{
            const remove=options.outdent?(line[0]==='\t'?1:(line.match(/^ {1,4}/)?.[0].length||0)):0;
            const added=options.outdent?'':INDENT;changes.push({at:offset,remove,add:added.length});offset+=line.length+1;
            return added+line.slice(remove);
        }).join('\n');
        const mapped=pos=>pos+changes.reduce((delta,c)=>delta+(pos>=c.at?c.add-Math.min(c.remove,pos-c.at):0),0);
        return{value:value.slice(0,from)+text+value.slice(to),start:start!==end&&start===from?from:mapped(start),end:mapped(end),from,to,text};
    }
    /** 对当前选区缩进或减少缩进；手机没有 Tab 键时由按钮调用。保留系统撤销记录。 */
    function apply(input,options={}){
        if(!input||input.readOnly||input.disabled)return false;
        const before=input.value,result=edit(before,input.selectionStart,input.selectionEnd,{outdent:Boolean(options.outdent)});
        if(result.value===before)return false;
        const direction=input.selectionDirection,top=input.scrollTop,left=input.scrollLeft;
        let notified=false;const notice=()=>{notified=true;};input.addEventListener('input',notice);
        try{
            input.setSelectionRange(result.from,result.to);
            try{input.ownerDocument.execCommand('insertText',false,result.text);}catch(_){}
            if(input.value!==result.value)input.setRangeText(result.text,result.from,result.to,'end');
        }finally{input.removeEventListener('input',notice);}
        input.setSelectionRange(result.start,result.end,direction);input.scrollTop=top;input.scrollLeft=left;
        if(!notified)input.dispatchEvent(new Event('input',{bubbles:true}));
        return true;
    }
    function bind(input){
        if(bindings.has(input))return bindings.get(input);
        let escapeNextTab=false,composing=false;
        const compositionStart=()=>{composing=true;},compositionEnd=()=>{composing=false;},blur=()=>{escapeNextTab=false;};
        function onKey(event){
            if(event.key==='Escape'&&!input.readOnly&&!input.disabled){event.stopPropagation();if(!composing&&!event.isComposing)escapeNextTab=true;return;}
            if(event.key!=='Tab'){escapeNextTab=false;return;}
            if(escapeNextTab){escapeNextTab=false;return;}
            if(event.ctrlKey||event.metaKey||event.altKey||composing||event.isComposing||event.keyCode===229||input.readOnly||input.disabled)return;
            event.preventDefault();
            apply(input,{outdent:event.shiftKey});
        }
        input.addEventListener('keydown',onKey);
        input.addEventListener('compositionstart',compositionStart);input.addEventListener('compositionend',compositionEnd);input.addEventListener('blur',blur);
        const dispose=()=>{input.removeEventListener('keydown',onKey);input.removeEventListener('compositionstart',compositionStart);input.removeEventListener('compositionend',compositionEnd);input.removeEventListener('blur',blur);bindings.delete(input);};bindings.set(input,dispose);return dispose;
    }
    return{edit,bind,apply,INDENT};
});
