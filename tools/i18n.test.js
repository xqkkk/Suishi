'use strict';
// 中英文界面：翻译函数、语言设置项、静态页面替换与译文完整性。合成页面，不读本机数据、不联网。
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs');
const { chromium } = require('./playwright-i18n.cjs');
const root = path.resolve(__dirname, '..');
const I18n = require('../shared/i18n.js');
let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }); });
after(async () => { await browser?.close(); I18n.setLanguage('zh'); });

test('中文是原文：没设置过语言就是中文，占位符、日期格式与原来逐字相同', () => {
    I18n.init(null, ['en-US']);
    assert.equal(I18n.language, 'zh', '没设置过按中文，即使系统是英文');
    assert.equal(I18n.preference, 'zh');
    assert.equal(I18n.t('保存'), '保存');
    assert.equal(I18n.t('{n} 项', { n: 3 }), '3 项');
    assert.equal(I18n.t('{m|month}月{d}日 周{w|weekday}', { m: 11, d: 23, w: 1 }), '11月23日 周一');
    assert.equal(I18n.t('{y}年{m|monthLong}月', { y: 2026, m: 3 }), '2026年3月');
    assert.equal(I18n.t('{w|weekdayLong}', { w: 0 }), '星期日');
    assert.equal(I18n.t('只填 {a}', { b: 1 }), '只填 {a}', '缺的占位符原样保留');
    assert.equal(I18n.list(['日历', '日记']), '日历、日记');
    assert.equal(I18n.locale(), 'zh-CN');
});

test('英文：按中文原文查译文，单复数、日期格式、同字异义；查不到显示中文', () => {
    I18n.addDictionary('en', {
        '测试 {n} 项': { one: 'Test {n} item', other: 'Test {n} items' },
        '测试 {m|month}月{d}日 周{w|weekday}': '{w|weekday}, {m|month} {d}',
        '测试日': 'day', 'weekday::测试日': 'Sun'
    });
    I18n.setLanguage('en');
    try {
        assert.equal(I18n.t('语言'), 'Language');
        assert.equal(I18n.t('测试 {n} 项', { n: 1 }), 'Test 1 item');
        assert.equal(I18n.t('测试 {n} 项', { n: 2 }), 'Test 2 items');
        assert.equal(I18n.t('测试 {m|month}月{d}日 周{w|weekday}', { m: 11, d: 23, w: 1 }), 'Mon, Nov 23');
        assert.equal(I18n.t('测试日', null, 'weekday'), 'Sun');
        assert.equal(I18n.t('测试日'), 'day');
        assert.equal(I18n.t('没有译文的一句'), '没有译文的一句');
        assert.equal(I18n.weekday(6), 'Sat'); assert.equal(I18n.month(1, true), 'January');
        assert.equal(I18n.list(['a', '', 'b']), 'a, b');
        assert.equal(I18n.locale(), 'en-US');
    } finally { I18n.setLanguage('zh'); }
});

test('设置值：跟随系统按系统语言（中文系统用中文，其他用英文），不认识的值按中文', () => {
    assert.equal(I18n.resolve('system', ['zh-Hans-CN']), 'zh');
    assert.equal(I18n.resolve('system', ['zh-TW']), 'zh');
    assert.equal(I18n.resolve('system', ['en-GB']), 'en');
    assert.equal(I18n.resolve('system', ['fr-FR']), 'en');
    assert.equal(I18n.resolve('en'), 'en');
    assert.equal(I18n.resolve('zh', ['en-US']), 'zh');
    assert.equal(I18n.resolve('klingon', ['en-US']), 'zh');
    assert.equal(I18n.resolve(null, ['en-US']), 'zh');
});

async function page(t, html, language) {
    const context = await browser.newContext({ locale: 'en-US' });
    t.after(() => context.close());
    const tab = await context.newPage(), errors = [];
    tab.on('pageerror', error => errors.push(error.message)); t.after(() => assert.deepEqual(errors, []));
    await tab.route('**/*', route => route.abort());
    await tab.setContent('<!doctype html><meta charset="utf-8"><body>' + html + '</body>');
    await tab.addStyleTag({ path: path.join(root, 'shared/theme-picker.css') });
    if (language) await tab.evaluate(value => ChronicleI18n.init(value), language);
    return tab;
}

test('语言选项：三项、默认中文；选 English 先保存再重新载入；保存失败时提示并保持原样', async t => {
    const tab = await page(t, '<div id="host"><p id="first">原有设置</p></div>');
    await tab.evaluate(() => {
        window.saved = new Map(); window.reloads = [];
        window.store = { getItem: key => window.saved.has(key) ? window.saved.get(key) : null, setItem: (key, value) => { if (window.failWrites) throw new Error('disk full'); window.saved.set(key, String(value)); }, flush() { window.flushed = (window.flushed || 0) + 1; } };
        ChronicleI18n.mountPicker(document.getElementById('host'), { storage: window.store, reload: (language, preference) => window.reloads.push([language, preference]) });
    });
    const options = tab.getByRole('radio');
    assert.deepEqual(await options.evaluateAll(nodes => nodes.map(node => node.dataset.language)), ['system', 'zh', 'en']);
    assert.equal(await tab.locator('#host > :last-child').evaluate(node => node.className), 'chronicle-language-picker', '语言不常改，放在已有设置后面');
    assert.equal(await tab.locator('#host > :first-child').evaluate(node => node.id), 'first', '原有设置仍在前面');
    assert.equal(await tab.getByRole('radio', { checked: true }).getAttribute('data-language'), 'zh');
    await tab.locator('[data-language="en"]').click();
    assert.deepEqual(await tab.evaluate(() => [window.saved.get('chronicleLanguage'), window.flushed, window.reloads]), ['en', 1, [['en', 'en']]]);
    // 再选“跟随系统”：这个页面的系统语言是英文，设置照样保存。
    await tab.locator('[data-language="system"]').click();
    assert.equal(await tab.evaluate(() => window.saved.get('chronicleLanguage')), 'system');
    await tab.evaluate(() => { window.failWrites = true; });
    await tab.locator('[data-language="zh"]').click();
    assert.equal(await tab.getByRole('radio', { checked: true }).getAttribute('data-language'), 'system', '保存失败时选中项不变');
    assert.match(await tab.getByRole('status').textContent(), /未能保存/);
    // 键盘：方向键在三项间移动并选中。
    await tab.evaluate(() => { window.failWrites = false; });
    await tab.getByRole('radio', { checked: true }).focus(); await tab.keyboard.press('ArrowRight');
    assert.equal(await tab.evaluate(() => window.saved.get('chronicleLanguage')), 'zh');
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.language), 'zh');
});

test('语言选项位置：插在给定元素前面（取第一个在这一层找到的）；都找不到或不在这一层时放在最后', async t => {
    const tab = await page(t, '<div id="host"><p id="first">原有设置</p><div class="actions">窗口操作</div><p id="version">版本</p></div>'
        + '<div id="other"><p id="kept">原有设置</p></div><p id="outside">别处</p>');
    const order = id => tab.evaluate(value => [...document.getElementById(value).children].map(node => node.id || node.className), id);
    await tab.evaluate(() => {
        const store = { getItem: () => null, setItem() {} };
        ChronicleI18n.mountPicker(document.getElementById('host'), { storage: store, before: ['#missing', '.actions', '#version'], reload() {} });
        ChronicleI18n.mountPicker(document.getElementById('other'), { storage: store, before: ['#missing', document.getElementById('outside')], reload() {} });
    });
    assert.deepEqual(await order('host'), ['first', 'chronicle-language-picker', 'actions', 'version']);
    assert.deepEqual(await order('other'), ['kept', 'chronicle-language-picker']);
});

test('静态页面：英文时整段对上的文字和提示换成英文；输入框、正文、标了不翻译的地方不动；中文时什么都不改', async t => {
    const html = '<nav aria-label="语言"><button title="语言">语言</button><span> 跟随系统 </span></nav>'
        + '<div data-i18n-context="weekday"><span>测试日</span></div><span>测试日</span>'
        + '<textarea>语言</textarea><div contenteditable="true">语言</div><p translate="no">语言</p><p>语言和别的字</p>'
        + '<input type="button" value="语言"><input placeholder="语言">';
    const zh = await page(t, html);
    assert.equal(await zh.evaluate(() => ChronicleI18n.translateDom(document.body)), 0);
    const en = await page(t, html, 'en');
    await en.evaluate(() => ChronicleI18n.addDictionary('en', { '测试日': 'day', 'weekday::测试日': 'Sun' }));
    await en.evaluate(() => ChronicleI18n.translateDom(document.body));
    const result = await en.evaluate(() => ({
        nav: document.querySelector('nav').getAttribute('aria-label'), button: document.querySelector('button').textContent, title: document.querySelector('button').title,
        follow: document.querySelector('nav span').textContent, weekday: document.querySelector('[data-i18n-context] span').textContent, plain: document.querySelector('body > span').textContent,
        textarea: document.querySelector('textarea').value, editable: document.querySelector('[contenteditable]').textContent, no: document.querySelector('[translate=no]').textContent,
        partial: document.querySelectorAll('p')[1].textContent, value: document.querySelector('input[type=button]').value, placeholder: document.querySelector('input[placeholder]').placeholder, lang: document.documentElement.lang
    }));
    assert.deepEqual(result, { nav: 'Language', button: 'Language', title: 'Language', follow: ' System default ', weekday: 'Sun', plain: 'day', textarea: '语言', editable: '语言', no: '语言', partial: '语言和别的字', value: 'Language', placeholder: 'Language', lang: 'en' });
});

test('页面里有全局 T()；英文译文文件里没有中文、占位符与原文一致，代码和页面用到的每一句都有译文', () => {
    const { run } = require('./i18n-check.cjs');
    const original = console.log; console.log = () => {};
    let report; try { report = run(['--json']); } finally { console.log = original; }
    assert.deepEqual(report.bad, [], '译文问题');
    assert.deepEqual(report.missing.map(item => `${item.file}:${item.line} ${item.key}`), [], '缺译');
    assert.ok(report.entries > 1000, '译文条数 ' + report.entries);
    assert.ok(fs.readFileSync(path.join(root, 'shared/i18n.js'), 'utf8').includes('root.T = api.t'));
});
