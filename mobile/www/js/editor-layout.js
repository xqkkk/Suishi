/* Resize the existing writing surface; never rebuild, blur, save, or close it. */
(function(){
    'use strict';
    let frame=0,last='';
    function refresh(){
        const viewport=window.visualViewport;
        // VisualViewport also covers Android keyboards which resize only the
        // visible viewport. adjustResize handles the native layout counterpart.
        const height=Math.max(160,Math.round(Math.min(window.innerHeight,viewport?.height||window.innerHeight)));
        const top=Math.max(0,Math.round(viewport?.offsetTop||0));
        const value=height+':'+top;if(value===last)return;last=value;
        document.documentElement.style.setProperty('--journal-visible-height',height+'px');
        document.documentElement.style.setProperty('--journal-visible-top',top+'px');
        document.body.classList.toggle('keyboard-open', window.innerHeight - height > 120);
    }
    function schedule(){if(frame)return;frame=requestAnimationFrame(()=>{frame=0;refresh();});}
    window.addEventListener('resize',schedule,{passive:true});
    window.addEventListener('orientationchange',schedule,{passive:true});
    window.visualViewport?.addEventListener('resize',schedule,{passive:true});
    window.visualViewport?.addEventListener('scroll',schedule,{passive:true});
    window.MobileJournalEditorLayout={refresh};refresh();
})();
