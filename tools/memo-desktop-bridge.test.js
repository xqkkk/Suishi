'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const Runtime=require('../shared/desktop-memo-runtime');
test('desktop IPC delivers sync-only events separately from durable content updates',async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chronicle-memo-bridge-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const events=[],window={webContents:{send:(...args)=>events.push(args)},isDestroyed:()=>false};
    const runtime=Runtime.create({dataDir:dir,testMode:true,getWindow:()=>window});
    await runtime.save({id:'isolated',title:'Synthetic',body:'Only temporary fixture'});
    assert(events.some(([name,value])=>name==='memo-updated'&&value.type==='local'));
    events.length=0;await runtime.syncNow();
    assert(events.some(([name,value])=>name==='memo-updated'&&value.type==='sync'&&value.sync.status==='disabled'));
    assert(events.every(([,value])=>value.type==='sync'),'Checking status must not rebuild the memo list');
    await runtime.stop();
});
test('renderer acknowledges quit only after saved text is confirmed, and declines a failed flush',async()=>{
    const handlers=new Map(),sent=[],updates=[];let finish;
    const ipc={on:(name,fn)=>handlers.set(name,fn),removeListener:(name)=>handlers.delete(name),send:(...args)=>sent.push(args),invoke:async()=>{}};
    const window={ChronicleMemoWorkspace:{beforeLeave:()=>new Promise(resolve=>{finish=resolve;})}};
    vm.runInNewContext(await fs.readFile(path.join(__dirname,'../scripts/memo-adapter.js'),'utf8'),{window,require:()=>({ipcRenderer:ipc})});
    window.ChronicleMemoAdapter.subscribe(value=>updates.push(value));
    handlers.get('memo-updated')({}, {type:'sync',sync:{status:'ok'}});
    assert.deepEqual(JSON.parse(JSON.stringify(updates)),[{type:'sync',sync:{status:'ok'}}]);
    const task=handlers.get('memo-before-quit')({},'first');assert.equal(sent.length,0);finish(true);await task;
    assert.deepEqual(sent,[['memo-quit-ready','first',true]]);
    window.ChronicleMemoWorkspace.beforeLeave=async()=>{throw new Error('Synthetic disk failure');};
    await handlers.get('memo-before-quit')({},'second');assert.deepEqual(sent[1],['memo-quit-ready','second',false]);
});
