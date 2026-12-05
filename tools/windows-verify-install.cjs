'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const rootProgramFiles=new Set(['Suishi.exe','LICENSE','LICENSES.chromium.html','version','vk_swiftshader_icd.json','使用说明.txt','导入旧版数据.cmd','检查程序.cmd']);
function allowed(name){
    if(typeof name!=='string'||!name||name.includes('\\')||name.includes(':')||name.includes('\0')||name.startsWith('/')||name.split('/').some(p=>p==='..'||p==='.'||p===''))return false;
    if(rootProgramFiles.has(name))return true;
    if(/^[A-Za-z0-9_-]+\.(dll|pak|bin|dat)$/.test(name))return true;
    if(/^locales\/[A-Za-z0-9_-]+\.pak$/.test(name))return true;
    if(['resources/app.asar','resources/native/usage-capture-windows.exe','resources/native/usage-capture-windows.build.json','tools/import-old-data.cjs','tools/verify-install.cjs'].includes(name))return true;
    return /^resources\/native\/windows-runtime-licenses\/[A-Za-z0-9_.-]+$/.test(name);
}
function plainFile(root,name){
    let current=root;
    for(const part of name.split('/')){current=path.join(current,part);if(fs.lstatSync(current).isSymbolicLink())throw Error('程序文件是链接，请重新完整解压。');}
    if(!fs.statSync(current).isFile())throw Error('程序文件缺失：'+name);
    return current;
}
function hash(file){const h=crypto.createHash('sha256'),buf=Buffer.alloc(1024*1024),fd=fs.openSync(file,'r');try{let n;while((n=fs.readSync(fd,buf))>0)h.update(buf.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
function peX64(file){
    const fd=fs.openSync(file,'r'),head=Buffer.alloc(64),pe=Buffer.alloc(6);
    try{if(fs.readSync(fd,head,0,64,0)!==64||head.toString('ascii',0,2)!=='MZ')return false;
        if(fs.readSync(fd,pe,0,6,head.readUInt32LE(60))!==6)return false;
        return pe.subarray(0,4).equals(Buffer.from([80,69,0,0]))&&pe.readUInt16LE(4)===0x8664;
    }finally{fs.closeSync(fd);}
}
function verify(root,options={}){
    const platform=options.platform||process.platform,versions=options.versions||process.versions;
    if(platform!=='win32')throw Error('此检查需要在 Windows 中双击“检查程序.cmd”运行。');
    const manifest=JSON.parse(fs.readFileSync(plainFile(root,'release-manifest.json'),'utf8'));
    if(manifest.schemaVersion!==1||manifest.platform!=='win32'||manifest.architecture!=='x64'||!manifest.files||typeof manifest.files!=='object'||Array.isArray(manifest.files))throw Error('发行清单无效。');
    if(!versions.electron||versions.electron!==manifest.runtime?.version)throw Error('Electron 运行时不符合发行版本，请重新完整解压。');
    const entries=Object.entries(manifest.files);
    for(const name of ['Suishi.exe','resources/app.asar','resources/native/usage-capture-windows.exe','tools/verify-install.cjs'])if(!Object.hasOwn(manifest.files,name))throw Error('发行清单缺少必要程序文件。');
    // Validate the complete list before opening any payload, so this tool cannot
    // be tricked into inspecting diaries or cloud credentials by a bad manifest.
    if(entries.some(([name,digest])=>!allowed(name)||typeof digest!=='string'||!/^[0-9a-f]{64}$/.test(digest)))throw Error('发行清单包含非程序文件，检查已停止。');
    for(const [name,digest]of entries)if(hash(plainFile(root,name))!==digest)throw Error('程序文件校验失败：'+name);
    const exe=plainFile(root,'Suishi.exe'),helper=plainFile(root,'resources/native/usage-capture-windows.exe');
    if(!peX64(exe)||!peX64(helper))throw Error('程序架构不是 Windows x64。');
    const runner=options.execFileSync||execFileSync;
    const response=JSON.parse(runner(helper,['--self-test'],{encoding:'utf8',timeout:8000,windowsHide:true,maxBuffer:16384}).trim());
    if(response.platform!=='win32'||response.selfTest!==true||response.protocol!==1)throw Error('Windows 原生组件自检未通过。');
    return {appVersion:manifest.appVersion,runtimeVersion:versions.electron,verifiedFiles:entries.length,helperSelfTest:true,platform:'win32',uiTested:false};
}
module.exports={verify,allowed,peX64};
if(require.main===module){try{const result=verify(path.resolve(__dirname,'..'));console.log(`岁时（Suishi）${result.appVersion} 程序检查通过：${result.verifiedFiles} 个程序文件、Electron ${result.runtimeVersion} 和 Windows 原生组件均通过校验。`);console.log('本检查没有读取日记、同步账号或使用时间记录，也没有启动记录服务。界面和桌面行为仍需实际使用确认。');}catch(error){console.error('程序检查未通过：'+error.message);process.exitCode=1;}}
