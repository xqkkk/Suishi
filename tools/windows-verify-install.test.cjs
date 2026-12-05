'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {verify,allowed}=require('./windows-verify-install.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'chronicle-win-check-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const pe=Buffer.alloc(128);pe.write('MZ');pe.writeUInt32LE(64,60);pe.set([80,69,0,0],64);pe.writeUInt16LE(0x8664,68);
    const payload={'Suishi.exe':pe,'resources/app.asar':Buffer.from('synthetic archive'),'resources/native/usage-capture-windows.exe':pe,'tools/verify-install.cjs':Buffer.from('synthetic self-check')},files={};
    for(const[name,bytes]of Object.entries(payload)){fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});fs.writeFileSync(path.join(root,name),bytes);files[name]=hash(bytes);}
    const manifest={schemaVersion:1,platform:'win32',architecture:'x64',appVersion:'2.11.0',runtime:{version:'44.4.5'},files};
    const save=()=>fs.writeFileSync(path.join(root,'release-manifest.json'),JSON.stringify(manifest));save();return{root,manifest,save};}
const options=runner=>({platform:'win32',versions:{electron:'44.4.5'},execFileSync:runner||(()=>'{"platform":"win32","selfTest":true,"protocol":1}\n')});
test('Windows install checker validates every program and bounded synthetic helper protocol',t=>{
    const{root}=fixture(t);fs.writeFileSync(path.join(root,'calendar_storage.json'),'private sentinel');
    const result=verify(root,options((file,args,opts)=>{assert.equal(path.basename(file),'usage-capture-windows.exe');assert.deepEqual(args,['--self-test']);assert.equal(opts.timeout,8000);return'{"platform":"win32","selfTest":true,"protocol":1}';}));
    assert.equal(result.verifiedFiles,4);assert.equal(result.helperSelfTest,true);assert.equal(result.uiTested,false);assert.equal(fs.readFileSync(path.join(root,'calendar_storage.json'),'utf8'),'private sentinel');
});
test('checksum mismatch prevents helper launch',t=>{const{root}=fixture(t);fs.writeFileSync(path.join(root,'resources/app.asar'),'damaged');let called=false;assert.throws(()=>verify(root,options(()=>{called=true;})),/校验失败/);assert.equal(called,false);});
test('wrong runtime or non-Windows host is rejected',t=>{const{root}=fixture(t);assert.throws(()=>verify(root,{...options(),versions:{electron:'28.3.3'}}),/运行时/);assert.throws(()=>verify(root,{...options(),platform:'darwin'}),/Windows/);});
test('manifest cannot make checker read private files or escape directory',t=>{
    const{root,manifest,save}=fixture(t);for(const name of ['calendar_storage.json','sync-config.json','../private','resources/native/../../calendar_storage.json','tools/notes.json','media/private.jpg']){manifest.files[name]='a'.repeat(64);save();assert.throws(()=>verify(root,options()),/非程序文件/);delete manifest.files[name];}
    assert.equal(allowed('resources/native/windows-runtime-licenses/MINGW-COPYING.txt'),true);
});
test('a distribution whose program still has the old name is rejected',t=>{
    const{root,manifest,save}=fixture(t);fs.renameSync(path.join(root,'Suishi.exe'),path.join(root,'Chronicle.exe'));
    manifest.files['Chronicle.exe']=manifest.files['Suishi.exe'];delete manifest.files['Suishi.exe'];save();
    assert.throws(()=>verify(root,options()),/缺少必要程序文件/);assert.equal(allowed('Chronicle.exe'),false);assert.equal(allowed('Suishi.exe'),true);
});
test('missing helper protocol and timeout fail explicitly',t=>{const{root}=fixture(t);assert.throws(()=>verify(root,options(()=>'{"platform":"win32","selfTest":false,"protocol":1}')),/自检/);assert.throws(()=>verify(root,options(()=>{throw Error('timeout');})),/timeout/);});
