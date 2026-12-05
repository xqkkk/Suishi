'use strict';
/* 测试用的 Playwright：每个新页面在页面脚本之前先载入界面语言模块（shared/i18n.js、i18n-en.js），
 * 这样只单独加载几个模块的测试页面里，T('中文') 也能用。语言默认中文；要测英文可在页面里调用 ChronicleI18n.init('en')。 */
const fs = require('fs'), path = require('path');
// Playwright 不在项目依赖里。依次找：环境变量 CHRONICLE_PLAYWRIGHT 指的位置、普通的 require('playwright')、
// 当前这个 Node 自带的 node_modules（有的 Node 发行包把常用库放在自己旁边）。
function locate(name, override) {
    const beside = path.dirname(process.execPath);
    for (const candidate of [override, name, path.join(beside, '..', 'node_modules', name), path.join(beside, '..', 'lib', 'node_modules', name)].filter(Boolean)) {
        try { return require(candidate); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
    }
    throw new Error('找不到 ' + name + '：请先安装（npm i -D ' + name + '），或用环境变量指明它的位置。');
}
const playwright = locate('playwright', process.env.CHRONICLE_PLAYWRIGHT);
const SCRIPTS = ['shared/i18n.js', 'shared/i18n-en.js'].map(file => path.join(__dirname, '..', file));

async function prepareContext(context) { for (const file of SCRIPTS) await context.addInitScript({ path: file }); return context; }
async function prepareCurrentDocument(page) { for (const file of SCRIPTS) await page.evaluate(fs.readFileSync(file, 'utf8')).catch(() => {}); return page; }
function patchBrowser(browser) {
    const newContext = browser.newContext.bind(browser), newPage = browser.newPage.bind(browser);
    browser.newContext = async (...args) => prepareContext(await newContext(...args));
    browser.newPage = async (...args) => { const page = await newPage(...args); await prepareContext(page.context()); return prepareCurrentDocument(page); };
    return browser;
}
const chromium = Object.create(playwright.chromium);
chromium.launch = async (...args) => patchBrowser(await playwright.chromium.launch(...args));
chromium.launchPersistentContext = async (...args) => prepareContext(await playwright.chromium.launchPersistentContext(...args));
module.exports = Object.assign({}, playwright, { chromium, prepareContext, I18N_SCRIPTS: SCRIPTS, locateModule: locate });
