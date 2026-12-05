#!/usr/bin/env node
/* 从 assets/branding/chronicle.svg 重新生成三端的应用图标和安卓启动画面。
 * 设计源只有那一个 SVG；这里按各平台的规范摆放、缩放、出图，并把全部产物的校验值写进 generated.json（构建和发布门禁会核对）。
 *   macOS   ：圆角方形占画布 824/1024，带投影（系统图标的标准留白）→ chronicle.icns、png/*.png
 *   Windows ：同一图形放大到接近满幅、不带投影 → chronicle.ico（16/32/48/256）、icon.png
 *   Android ：自适应图标（纯色纸底 + 前景）、旧式方形与圆形图标、启动画面
 * 小尺寸（48 像素及以下）印里的“时”已经看不清，改成一方不刻字的红印，并把字和印整体放大一点。 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
// sharp 的位置：环境变量 CHRONICLE_SHARP、普通的 require('sharp')、当前这个 Node 自带的 node_modules。
const candidates = [process.env.CHRONICLE_SHARP, 'sharp', path.join(path.dirname(process.execPath), '..', 'node_modules', 'sharp')].filter(Boolean);
let sharp;
for (const candidate of candidates) { try { sharp = require(candidate); break; } catch {} }
if (!sharp) throw new Error('Install sharp or set CHRONICLE_SHARP to its module path.');

const brand = path.join(root, 'assets/branding');
const source = fs.readFileSync(path.join(brand, 'chronicle.svg'), 'utf8');
const defs = source.match(/<defs>([\s\S]*?)<\/defs>/)[1];
function group(id) { const match = source.match(new RegExp('<g id="' + id + '"[^>]*>([\\s\\S]*?)</g>')); if (!match) throw new Error('chronicle.svg 缺少 <g id="' + id + '">'); return match[1]; }
const background = group('background'), foreground = group('foreground'), finish = group('finish');
if (/<g[\s>]/.test(foreground)) throw new Error('chronicle.svg 的 foreground 里不能再嵌套 <g>（生成器按第一个 </g> 截取）');
const flat = source.match(/<g id="background" data-flat="(#[0-9A-Fa-f]{6})"/)[1];
const plainSeal = foreground.replace(/\s*<path id="seal-glyph"[\s\S]*?\/>/, '');
if (plainSeal === foreground) throw new Error('chronicle.svg 缺少 <path id="seal-glyph">');

// 字和印合在一起的外接圆：圆心约 (545,520)、半径约 423（画布 1024）。各平台按这个圆来缩放、居中。
const ART = { cx: 545, cy: 520, r: 423 };
const SHADOW = '<filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dy="12"/><feComponentTransfer><feFuncA type="linear" slope=".3"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>';
const about = (scale, cx = 512, cy = 512, tx = 512, ty = 512) => `translate(${tx} ${ty}) scale(${scale}) translate(${-cx} ${-cy})`;
const doc = (inner, width = 1024, height = 1024) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs>${defs}${SHADOW}</defs>${inner}</svg>`;
const art = small => small ? `<g transform="${about(1.06, 530, 512, 530, 512)}">${plainSeal}</g>` : foreground;
// 印的边长是画布的 180/1024；出图后不到 17 像素时里面的“时”糊成一团，改用不刻字的印。scale 是该平台对图形的放大倍数。
const tiny = (size, scale = 1) => size * scale * 180 / 1024 < 17;
const WIN_SCALE = 1.105;
const mac = size => doc(`<g filter="url(#shadow)">${background}</g>${art(tiny(size))}${finish}`);
const win = size => doc(`<g transform="${about(WIN_SCALE)}">${background}${art(tiny(size, WIN_SCALE))}${finish}</g>`);
// 安卓自适应图标：108dp 的画布里只有正中直径 66dp 的圆保证不被任何桌面形状裁掉，字和印缩进这个圆（半径 313/1024）。
const ADAPTIVE_SCALE = 313 / ART.r, ROUND_SCALE = ADAPTIVE_SCALE * 474 / 341;
const adaptive = size => doc(`<g transform="${about(ADAPTIVE_SCALE, ART.cx, ART.cy)}">${tiny(size, ADAPTIVE_SCALE) ? plainSeal : foreground}</g>`);
// 旧式圆形图标：整个圆都看得见，按同样的比例放大。
const round = size => doc(`<circle cx="512" cy="512" r="474" fill="url(#paper)"/><g transform="${about(ROUND_SCALE, ART.cx, ART.cy)}">${tiny(size, ROUND_SCALE) ? plainSeal : foreground}</g><circle cx="512" cy="512" r="472.5" fill="none" stroke="url(#rim)" stroke-width="3"/>`);
// 启动画面：纯色纸底，字和印居中，约占短边的三分之一。
const splash = (width, height) => doc(`<rect width="${width}" height="${height}" fill="${flat}"/><g transform="${about(Math.min(width, height) * 0.34 / (2 * ART.r), ART.cx, ART.cy, width / 2, height / 2)}">${foreground}</g>`, width, height);

const outputs = {};
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function write(relative, bytes) {
  fs.mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
  fs.writeFileSync(path.join(root, relative), bytes);
  outputs[relative] = sha(bytes);
}
async function png(svg, width, height = width, options = {}) { return sharp(Buffer.from(svg), {density: 144}).resize(width, height).png({compressionLevel: 9, adaptiveFiltering: false, ...options}).toBuffer(); }
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({size, bytes}, i) => { const p=6+16*i; head[p]=head[p+1]=size===256?0:size; head.writeUInt16LE(1,p+4); head.writeUInt16LE(32,p+6); head.writeUInt32LE(bytes.length,p+8); head.writeUInt32LE(offset,p+12); offset+=bytes.length; });
  return Buffer.concat([head, ...images.map(x => x.bytes)]);
}
function icns(images) {
  const types = {16:'icp4',32:'icp5',64:'icp6',128:'ic07',256:'ic08',512:'ic09',1024:'ic10'};
  const chunks=images.map(({size,bytes})=>{const h=Buffer.alloc(8);h.write(types[size]);h.writeUInt32BE(8+bytes.length,4);return Buffer.concat([h,bytes]);});
  const h=Buffer.alloc(8);h.write('icns');h.writeUInt32BE(8+chunks.reduce((n,b)=>n+b.length,0),4);return Buffer.concat([h,...chunks]);
}
// Windows 的图标只能写进官方 Electron（44.4.5）electron.exe 里原有的图标槽位（tools/icon_resources.py 不移动其他内容），
// 每个尺寸的 PNG 不能超过槽位大小；超了先改用调色板压缩，仍然超出就在这里报错，而不是等到打包时才失败。
const PE_ICON_CAPACITY = {16: 1320, 32: 5160, 48: 11560, 256: 18963};
async function icoImage(size) {
  let bytes = await png(win(size), size);
  if (bytes.length > PE_ICON_CAPACITY[size]) bytes = await png(win(size), size, size, {palette: true, quality: 100, effort: 10});
  if (bytes.length > PE_ICON_CAPACITY[size]) throw new Error(`Windows ${size}px 图标 ${bytes.length} 字节，超过可用的 ${PE_ICON_CAPACITY[size]} 字节，请简化图形。`);
  return {size, bytes};
}

(async()=>{
  const desktop=[];
  for (const size of [16,24,32,48,64,128,256,512,1024]) {
    const bytes=await png(mac(size),size); desktop.push({size,bytes}); write(`assets/branding/png/${size}.png`,bytes);
  }
  write('assets/branding/chronicle.icns',icns(desktop.filter(x=>x.size!==24&&x.size!==48)));
  const windows=[]; for (const size of [16,32,48,256]) windows.push(await icoImage(size));
  write('assets/branding/chronicle.ico',ico(windows));
  write('icon.png', await png(win(1024),1024));

  const res='mobile/android/app/src/main/res/';
  for(const [density,size,fg] of [['mdpi',48,108],['hdpi',72,162],['xhdpi',96,216],['xxhdpi',144,324],['xxxhdpi',192,432]]) {
    const base=`${res}mipmap-${density}/`;
    write(base+'ic_launcher.png',await png(win(size),size));
    write(base+'ic_launcher_round.png',await png(round(size),size));
    write(base+'ic_launcher_foreground.png',await png(adaptive(fg),fg));
  }
  const color=`<?xml version="1.0" encoding="utf-8"?>\n<resources><color name="ic_launcher_background">${flat}</color></resources>\n`;
  write(res+'values/ic_launcher_background.xml',Buffer.from(color));
  for (const name of ['ic_launcher','ic_launcher_round']) {
    write(`${res}mipmap-anydpi-v26/${name}.xml`,Buffer.from('<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/ic_launcher_background"/><foreground android:drawable="@mipmap/ic_launcher_foreground"/></adaptive-icon>\n'));
  }
  write(res+'drawable/ic_launcher_background.xml',Buffer.from('<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle"><solid android:color="@color/ic_launcher_background"/></shape>\n'));
  write(res+'drawable-v24/ic_launcher_foreground.xml',Buffer.from('<?xml version="1.0" encoding="utf-8"?>\n<bitmap xmlns:android="http://schemas.android.com/apk/res/android" android:src="@mipmap/ic_launcher_foreground" android:gravity="fill"/>\n'));
  // 启动画面：沿用原有的文件名和像素尺寸（原来是 Capacitor 自带的蓝色图案）。
  for (const [folder,width,height] of [['drawable',480,320],['drawable-land-mdpi',480,320],['drawable-land-hdpi',800,480],['drawable-land-xhdpi',1280,720],['drawable-land-xxhdpi',1600,960],['drawable-land-xxxhdpi',1920,1280],
    ['drawable-port-mdpi',320,480],['drawable-port-hdpi',480,800],['drawable-port-xhdpi',720,1280],['drawable-port-xxhdpi',960,1600],['drawable-port-xxxhdpi',1280,1920]]) {
    write(`${res}${folder}/splash.png`,await png(splash(width,height),width,height));
  }

  // 预览图只给人看，不进安装包。
  const masked=async(svg,size,shape)=>sharp(await png(svg,size)).composite([{input:Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${shape}</svg>`),blend:'dest-in'}]).png().toBuffer();
  const adaptiveFull=doc(`<rect width="1024" height="1024" fill="${flat}"/><g transform="${about(ADAPTIVE_SCALE, ART.cx, ART.cy)}">${foreground}</g>`);
  // 桌面实际露出的是画布正中 72/108 的区域：先裁出这一块再套形状。
  const visible=async(size,shape)=>sharp(await sharp(await png(adaptiveFull,1024)).extract({left:171,top:171,width:682,height:682}).resize(size,size).png().toBuffer()).composite([{input:Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${shape}</svg>`),blend:'dest-in'}]).png().toBuffer();
  const preview=await sharp({create:{width:1180,height:470,channels:4,background:'#E7E4DE'}}).composite([
    {input:await png(mac(1024),380),left:20,top:36},
    ...await Promise.all([128,64,48,32,24,16].map(async(size,i)=>({input:await png(mac(size),size),left:[430,580,664,730,780,820][i],top:60+(128-size)}))),
    ...await Promise.all([256,48,32,16].map(async(size,i)=>({input:await png(win(size),size===256?128:size),left:[880,1024,1088,1136][i],top:60+(128-(size===256?128:size))}))),
    {input:await visible(150,'<circle cx="75" cy="75" r="75"/>'),left:430,top:250},
    {input:await visible(150,'<rect width="150" height="150" rx="42"/>'),left:610,top:250},
    {input:await png(round(192),150),left:790,top:250},
    {input:await sharp(await png(splash(720,1280),720,1280)).resize(101,180).png().toBuffer(),left:980,top:236}
  ]).png().toBuffer();
  write('assets/branding/preview.png',preview);
  write('assets/branding/generated.json',Buffer.from(JSON.stringify({schemaVersion:1,source:'assets/branding/chronicle.svg',sourceSha256:sha(Buffer.from(source)),generator:'tools/generate-icons.cjs',generatorSha256:sha(fs.readFileSync(__filename)),renderer:`sharp ${sharp.versions.sharp}`,outputs},null,2)+'\n'));
  console.log('已生成三端图标与安卓启动画面。Windows 图标各尺寸字节数：'+windows.map(x=>`${x.size}px ${x.bytes.length}/${PE_ICON_CAPACITY[x.size]}`).join('，'));
})().catch(error=>{console.error(error);process.exitCode=1;});
