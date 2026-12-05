#!/usr/bin/env node
'use strict';
/* 中英文界面检查：
 *   1. 代码里 T('中文') / ChronicleI18n.t('中文') 用到的每一句、两个 index.html 里写死的每一句，英文译文里都要有；
 *   2. 英文译文里不能残留中文，占位符要和中文原文一一对应；
 *   3. 列出还没包起来的中文字符串（仅供参考：数据、正则、日志里的中文本来就不该翻译）。
 * 用法：node tools/i18n-check.cjs [--json] [--extra 译文片段.json ...] [--files 只看这些文件 ...] [--unwrapped]
 * 不读用户数据、不联网。 */
const fs = require('fs'), path = require('path');
const ts = require(process.env.CHRONICLE_TYPESCRIPT || 'typescript');
const ROOT = path.resolve(__dirname, '..');
const CJK = /[㐀-鿿豈-﫿]/;
const CJK_ANY = /[㐀-鿿豈-﫿　-〿！-｠]/;

function sourceFiles() {
    const list = [];
    const add = (dir, filter) => { const abs = path.join(ROOT, dir); if (!fs.existsSync(abs)) return; for (const name of fs.readdirSync(abs).sort()) if (name.endsWith('.js') && filter(name)) list.push(path.join(dir, name)); };
    const notTest = name => !/\.test\.|\.spec\./.test(name);
    add('shared', name => notTest(name) && !/^i18n(-en)?\.js$/.test(name));
    add('scripts', notTest);
    add('mobile/www/js', notTest);
    for (const file of ['main.js', 'preload.js']) if (fs.existsSync(path.join(ROOT, file))) list.push(file);
    return list;
}
function loadDictionary(extras) {
    delete require.cache[require.resolve(path.join(ROOT, 'shared/i18n-en.js'))];
    const dict = Object.assign({}, require(path.join(ROOT, 'shared/i18n-en.js')));
    for (const file of extras) Object.assign(dict, JSON.parse(fs.readFileSync(file, 'utf8')));
    return dict;
}
const isT = callee => (ts.isIdentifier(callee) && callee.text === 'T')
    || (ts.isPropertyAccessExpression(callee) && callee.name.text === 't' && /^(ChronicleI18n|I18n|I18N|i18n)$/.test(callee.expression.getText()));
const literal = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

function scanScript(file) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const used = [], dynamic = [], unwrapped = [];
    const line = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    function inside(node, test) { for (let p = node.parent; p; p = p.parent) if (test(p)) return true; return false; }
    const inTCall = node => inside(node, p => ts.isCallExpression(p) && isT(p.expression));
    const inConsole = node => inside(node, p => ts.isCallExpression(p) && /^console\./.test(p.expression.getText(source)));
    function visit(node) {
        if (ts.isCallExpression(node) && isT(node.expression)) {
            const key = literal(node.arguments[0]);
            const context = literal(node.arguments[2]);
            if (key === null) dynamic.push({ line: line(node), text: node.getText(source).slice(0, 120) });
            else used.push({ key, context, line: line(node), params: node.arguments[1] ? node.arguments[1].getText(source) : '' });
        } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && CJK.test(node.text)) {
            if (!inTCall(node) && !inConsole(node)) unwrapped.push({ line: line(node), text: node.text.slice(0, 80) });
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
    return { used, dynamic, unwrapped };
}

// 静态页面：标签之间的文字和几种属性（与 shared/i18n.js 的 translateDom 一致）。
const ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'alt', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'data-tooltip', 'data-placeholder', 'label'];
function decode(text) { return text.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); }
function scanHtml(file) {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
    const lineAt = index => html.slice(0, index).split('\n').length;
    const strings = [], handlers = [];
    const stripped = html.replace(/<(script|style|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, m => m.replace(/[^\n]/g, ' '));
    for (const match of stripped.matchAll(/>([^<]+)</g)) { const text = decode(match[1]).trim(); if (text && CJK_ANY.test(text)) strings.push({ key: text, line: lineAt(match.index) }); }
    for (const match of stripped.matchAll(/<[a-zA-Z][^>]*>/g)) {
        const tag = match[0];
        for (const attr of tag.matchAll(/\s([a-zA-Z-:]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
            const name = attr[1].toLowerCase(), value = decode(attr[3] !== undefined ? attr[3] : attr[4]);
            if (!CJK_ANY.test(value)) continue;
            if (ATTRIBUTES.includes(name)) strings.push({ key: value.trim(), line: lineAt(match.index) });
            else if (name.startsWith('on')) handlers.push({ line: lineAt(match.index), text: value.slice(0, 100) });
            else if (name === 'value' && /type\s*=\s*["']?(button|submit|reset)/i.test(tag)) strings.push({ key: value.trim(), line: lineAt(match.index) });
            else if (!['class', 'id', 'style', 'href', 'src'].includes(name)) handlers.push({ line: lineAt(match.index), text: name + '=' + value.slice(0, 80) });
        }
    }
    return { strings, handlers };
}
const placeholders = text => [...String(text).matchAll(/\{(\w+)(?:\|\w+)?\}/g)].map(m => m[1]).sort().join(',');
function checkValue(key, value) {
    const problems = [], source = key.includes('::') ? key.slice(key.indexOf('::') + 2) : key;
    const values = typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value) : [null];
    for (const item of values) {
        if (typeof item !== 'string') { problems.push('译文不是字符串'); continue; }
        if (CJK_ANY.test(item)) problems.push('译文里有中文：' + item);
        const want = placeholders(source), got = placeholders(item);
        if (want !== got) problems.push('占位符不一致：原文 {' + want + '}，译文 {' + got + '}');
    }
    return problems;
}

function run(argv = process.argv.slice(2)) {
    const extras = [], only = []; let mode = null, json = false, showUnwrapped = false;
    for (const arg of argv) {
        if (arg === '--json') json = true; else if (arg === '--unwrapped') showUnwrapped = true;
        else if (arg === '--extra') mode = 'extra'; else if (arg === '--files') mode = 'files';
        else if (mode === 'extra') extras.push(path.resolve(arg)); else if (mode === 'files') only.push(arg.replace(/\\/g, '/'));
    }
    const dict = loadDictionary(extras);
    const has = (key, context) => (context && Object.prototype.hasOwnProperty.call(dict, context + '::' + key)) || Object.prototype.hasOwnProperty.call(dict, key);
    const report = { missing: [], bad: [], dynamic: [], handlers: [], unwrapped: {}, usedKeys: 0, entries: Object.keys(dict).length };
    const usedSet = new Set();
    const files = sourceFiles().filter(file => !only.length || only.includes(file));
    for (const file of files) {
        if (file.startsWith('mobile/www/js/shared/')) continue;
        const { used, dynamic, unwrapped } = scanScript(file);
        for (const item of used) {
            usedSet.add(item.context ? item.context + '::' + item.key : item.key); report.usedKeys++;
            if (!has(item.key, item.context)) report.missing.push({ file, line: item.line, key: item.key, context: item.context || undefined });
        }
        for (const item of dynamic) report.dynamic.push({ file, ...item });
        if (unwrapped.length) report.unwrapped[file] = unwrapped;
    }
    for (const file of ['index.html', 'mobile/www/index.html']) {
        if (only.length && !only.includes(file)) continue;
        const { strings, handlers } = scanHtml(file);
        // 页面里可用 data-i18n-context 指定语境（如星期表头 weekday::日）：有任一语境的译文即可。
        const hasInContext = key => has(key) || Object.keys(dict).some(entry => entry.endsWith('::' + key));
        for (const item of strings) { usedSet.add(item.key); if (!hasInContext(item.key)) report.missing.push({ file, line: item.line, key: item.key }); }
        for (const item of handlers) report.handlers.push({ file, ...item });
    }
    for (const [key, value] of Object.entries(dict)) for (const problem of checkValue(key, value)) report.bad.push({ key, problem });
    // 同一句在多处缺译只报一次位置最前的。
    const seen = new Set(); report.missing = report.missing.filter(item => { const id = (item.context || '') + '::' + item.key; if (seen.has(id)) return false; seen.add(id); return true; });
    report.unwrappedCount = Object.values(report.unwrapped).reduce((sum, list) => sum + list.length, 0);
    if (json) { process.stdout.write(JSON.stringify(report, null, 1) + '\n'); return report; }
    console.log(`译文 ${report.entries} 条；代码与页面用到 ${usedSet.size} 句；缺译 ${report.missing.length}；译文问题 ${report.bad.length}；非字面量调用 ${report.dynamic.length}；页面内联脚本含中文 ${report.handlers.length}；未包起来的中文字符串 ${report.unwrappedCount}`);
    for (const item of report.missing.slice(0, 400)) console.log(`缺译  ${item.file}:${item.line}  ${item.context ? '[' + item.context + '] ' : ''}${item.key}`);
    for (const item of report.bad.slice(0, 200)) console.log(`问题  ${item.key}  →  ${item.problem}`);
    for (const item of report.dynamic.slice(0, 100)) console.log(`动态  ${item.file}:${item.line}  ${item.text}`);
    for (const item of report.handlers.slice(0, 100)) console.log(`内联  ${item.file}:${item.line}  ${item.text}`);
    if (showUnwrapped) for (const [file, list] of Object.entries(report.unwrapped)) for (const item of list) console.log(`未包  ${file}:${item.line}  ${item.text}`);
    return report;
}
if (require.main === module) { const report = run(); process.exitCode = report.missing.length || report.bad.length ? 1 : 0; }
module.exports = { run, scanScript, scanHtml, checkValue, sourceFiles };
