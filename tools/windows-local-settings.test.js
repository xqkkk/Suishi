'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const Runtime=require('../shared/desktop-runtime');
test('Windows local position, dimensions, opacity and tray preferences survive restart without diary writes',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-windows-settings-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const data=path.join(dir,'calendar_storage.json');fs.writeFileSync(data,'synthetic diary remains exact');
 const settings={windowOpacity:.7,openAtLogin:false,cloudSync:false,windowHeightMode:'manual',windowHeight:720,windowWidthMode:'manual',windowWidth:1100,bounds:{x:-1100,y:55,width:1100,height:720}};
 Runtime.saveWindowSettings(dir,settings);assert.deepEqual(Runtime.readWindowSettings(dir),{...settings,desktopMode:true});
 // 窗口模式（桌面模式 / 普通窗口）同样留在这台电脑上；没有这一项的旧设置按桌面模式。
 Runtime.saveWindowSettings(dir,{...settings,desktopMode:false});assert.deepEqual(Runtime.readWindowSettings(dir),{...settings,desktopMode:false});
 assert.deepEqual(Runtime.readWindowSettings(path.join(dir,'missing')),{windowOpacity:1,openAtLogin:true,cloudSync:true,desktopMode:true});
 assert.equal(fs.readFileSync(data,'utf8'),'synthetic diary remains exact');
 Runtime.saveWindowSettings(dir,{...settings,bounds:{x:10,y:10,width:-1,height:0}});assert.equal(Runtime.readWindowSettings(dir).bounds,undefined);
});
test('legacy Windows opacity preferences migrate additively and failed writes preserve the prior file',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-windows-settings-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'window-settings.json');fs.writeFileSync(file,'{"windowOpacity":0.4}');
 const before=fs.readFileSync(file,'utf8'),value=Runtime.readWindowSettings(dir);
 assert.deepEqual(value,{windowOpacity:.4,openAtLogin:true,cloudSync:true,desktopMode:true});assert.equal(fs.readFileSync(file,'utf8'),before);
 const rename=fs.renameSync;fs.renameSync=()=>{throw Error('synthetic disk error');};
 try{assert.throws(()=>Runtime.saveWindowSettings(dir,{...value,cloudSync:false}));assert.equal(fs.readFileSync(file,'utf8'),before);}finally{fs.renameSync=rename;}
});
test('Windows reminder registration preserves unrelated shortcuts and uses the current executable',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-windows-shortcut-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const start=path.join(dir,'Microsoft','Windows','Start Menu','Programs');fs.mkdirSync(start,{recursive:true});
 const unrelated=path.join(start,'Chronicle.lnk');fs.writeFileSync(unrelated,'other application');
 const calls=[],trashed=[],app={isPackaged:true,getPath:name=>name==='appData'?dir:path.join(dir,'new','Suishi.exe')};
 const shell={readShortcutLink:()=>({appUserModelId:'other.application',target:'other.exe'}),writeShortcutLink:(file,mode,details)=>{calls.push({file,mode,details});return true;},trashItem:file=>{trashed.push(file);return Promise.resolve();}};
 assert.equal(Runtime.ensureWindowsNotificationShortcut({app,shell,platform:'win32'}),true);
 assert.equal(fs.readFileSync(unrelated,'utf8'),'other application');assert.deepEqual(trashed,[]);assert.equal(calls[0].file,path.join(start,'岁时.lnk'));
 assert.equal(calls[0].details.target,app.getPath('exe'));assert.equal(calls[0].details.appUserModelId,'com.calendar.desktop');
 assert.equal(Runtime.ensureWindowsNotificationShortcut({app,shell,platform:'darwin'}),false);assert.equal(calls.length,1);
});
test('old-name shortcuts created by this app go to the recycle bin and the new shortcut points at Suishi.exe',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-windows-shortcut-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const start=path.join(dir,'Microsoft','Windows','Start Menu','Programs');fs.mkdirSync(start,{recursive:true});
 for(const name of ['Chronicle.lnk','Chronicle Calendar.lnk'])fs.writeFileSync(path.join(start,name),'synthetic old shortcut');
 const calls=[],trashed=[],app={isPackaged:true,getPath:name=>name==='appData'?dir:path.join(dir,'new','Suishi.exe')};
 const shell={readShortcutLink:()=>({appUserModelId:'com.calendar.desktop',target:path.join(dir,'old','Chronicle.exe')}),
  writeShortcutLink:(file,mode,details)=>{calls.push({file,mode,details});return true;},trashItem:file=>{trashed.push(path.basename(file));return Promise.resolve();}};
 assert.equal(Runtime.ensureWindowsNotificationShortcut({app,shell,platform:'win32'}),true);
 assert.deepEqual(trashed,['Chronicle.lnk','Chronicle Calendar.lnk']);
 assert.deepEqual(calls.map(call=>[path.basename(call.file),call.mode,call.details.target]),[['岁时.lnk','create',app.getPath('exe')]]);
});
