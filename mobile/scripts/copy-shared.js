/**
 * 把同步内核从 shared/ 复制到 www/js/，保证手机端和桌面端用的是同一份代码。
 * 每次 npm run sync 之前自动执行，避免两端逻辑走偏。
 */
const fs = require('fs');
const path = require('path');
// Keep test entry points out of generated app assets, including stale copies.
const isTestResource = relative => { const parts=String(relative).split(/[\\/]/); return parts.some(part=>['test','tests','__tests__','__mocks__','__snapshots__'].includes(part.toLowerCase())) || /(?:^|[._-])(?:tests?|specs?)\.(?:[cm]?js|jsx|tsx?|py|sh|json)(?:\.(?:map|snap))?$|^(?:test|spec)[-_].+\.(?:[cm]?js|jsx|tsx?|py|sh|json)(?:\.(?:map|snap))?$/i.test(parts.at(-1)||''); };

const sharedDir = path.resolve(__dirname, '..', '..', 'shared');
const targetDir = path.resolve(__dirname, '..', 'www', 'js', 'shared');
const files = fs.readdirSync(sharedDir).filter(name => name.endsWith('.js') && !isTestResource(name) && !name.startsWith('desktop-') && name !== 'emoticons.js');

fs.mkdirSync(targetDir, { recursive: true });
// 目标目录完全由本脚本生成：shared/ 里已删除的模块也一并移除，旧副本不会留在安装包里。
for (const name of fs.readdirSync(targetDir).filter(name => (name.startsWith('desktop-') && name.endsWith('.js')) || name === 'emoticons.js' || isTestResource(name) || (name.endsWith('.js') && !files.includes(name)))) fs.rmSync(path.join(targetDir,name),{recursive:true,force:true});

let copied = 0;
files.forEach((name) => {
    const source = path.join(sharedDir, name);
    if (!fs.existsSync(source)) {
        console.error(`缺少共享文件：${source}`);
        process.exit(1);
    }
    fs.copyFileSync(source, path.join(targetDir, name));
    copied++;
});

console.log(`已同步 ${copied} 个共享模块到 www/js/shared/`);
const cssDir = path.resolve(__dirname, '..', 'www', 'css');
for (const file of fs.readdirSync(sharedDir).filter(name => name.endsWith('.css'))) fs.copyFileSync(path.join(sharedDir,file),path.join(cssDir,file));
// Theme artwork is bundled locally: switching themes never downloads an image.
const themesSource = path.resolve(__dirname, '../../styles/themes');
const themesTarget = path.resolve(__dirname, '../www/styles/themes');
if (fs.existsSync(themesSource)) fs.cpSync(themesSource, themesTarget, { recursive: true, filter:source=>!isTestResource(path.relative(themesSource,source)) });
const vendorDir = path.resolve(__dirname, '..', '..', 'vendor');
const vendorTarget = path.resolve(__dirname, '..', 'www', 'vendor');
fs.mkdirSync(vendorTarget,{recursive:true});
fs.rmSync(path.join(vendorTarget,'emoticons'),{recursive:true,force:true});
for (const name of ['marked.min.js','dompurify','leaflet','fflate.js','fflate.LICENSE','sqljs','fonts']) fs.cpSync(path.join(vendorDir,name),path.join(vendorTarget,name),{recursive:true,filter:source=>!isTestResource(path.relative(vendorDir,source))});

// Keep the web footer, mobile package metadata, and Android manifest in lockstep.
const rootPackage = JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../package.json'),'utf8'));
const releaseVersion = rootPackage.version;
if (!/^\d+\.\d+\.\d+$/.test(releaseVersion)) throw new Error('Invalid Suishi release version');
fs.writeFileSync(path.resolve(__dirname,'../www/js/version.js'), 'window.ChronicleAppInfo=Object.freeze('+JSON.stringify({name:'Suishi',version:releaseVersion})+');\n');
for (const name of ['package.json','package-lock.json']) {
    const file=path.resolve(__dirname,'..',name),value=JSON.parse(fs.readFileSync(file,'utf8'));
    if(value.version!==releaseVersion || value.packages?.['']?.version && value.packages[''].version!==releaseVersion){value.version=releaseVersion;if(value.packages?.[''])value.packages[''].version=releaseVersion;fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');}
}
