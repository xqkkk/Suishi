(function(){
 'use strict';let view;
 function getView(){if(view)return view;const host=document.getElementById('memoWorkspace');if(host&&window.ChronicleMemoView&&window.ChronicleMemoAdapter)view=window.ChronicleMemoView.create(host,window.ChronicleMemoAdapter,{preferences:typeof appStorage!=='undefined'?appStorage:undefined,contextMenu:true,getMedia:()=>window.getDiaryMedia?.()});return view;}
 window.ChronicleMemoWorkspace={setVisible(value){if(value)getView()?.setVisible(true);else view?.setVisible(false);},beforeLeave:()=>view?.beforeLeave()??Promise.resolve(true),newNote:()=>getView()?.newNote(),open:id=>getView()?.open(id),refresh:()=>view?.refresh(),
  // 当前是列表、阅读还是编辑（'list' | 'reader' | 'editor'）；edit 进入编辑，back 相当于按一次返回。
  mode:()=>view?.mode()||'list',edit:()=>view?.edit(),back:()=>view?.handleBack()??Promise.resolve(false)};
})();
