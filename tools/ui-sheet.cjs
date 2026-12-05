#!/usr/bin/env node
// 把多张预览截图拼成一张对比图：node tools/ui-sheet.cjs <输出.png> <每张宽度px> <图片...>
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const [output, width, ...files] = process.argv.slice(2);
(async () => {
  const cells = files.map(file => `<figure><img src="data:image/png;base64,${fs.readFileSync(file).toString('base64')}"><figcaption>${path.basename(file).replace(/\.png$/, '')}</figcaption></figure>`).join('');
  const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const page = await browser.newPage({ viewport: { width: Number(width) * Math.min(files.length, 7) + 24 * Math.min(files.length, 7) + 24, height: 800 }, deviceScaleFactor: 1 });
  await page.setContent(`<style>body{margin:0;padding:12px;background:#ddd;font:12px system-ui;display:flex;flex-wrap:wrap;gap:12px}figure{margin:0;width:${width}px}img{width:100%;display:block;border:1px solid #999}figcaption{padding:4px 0}</style>${cells}`);
  await page.waitForFunction(() => [...document.images].every(img => img.complete));
  await page.screenshot({ path: output, fullPage: true }); await browser.close();
})();
