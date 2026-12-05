'use strict';
// Full desktop UI, synthetic storage only. Serve source assets and block external traffic.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model');
const Native = require('../shared/diary-native');
const root = path.resolve(__dirname, '..');
const oldTags = Array.from({ length: 8 }, (_, i) => '旧标签' + (i + 1));
const recoveredTags = ['动画观后感', '读书', '笔记'];
const privateTags = ['隐藏独占', '垃圾独占', '历史独占', '模板独占', '草稿独占', '类型目录独占', '硬删除独占'];
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
let server, browser, origin;

function seed() {
    const tables = { sample: { name: '合成表', data: {}, todoData: {}, todos: [] } };
    const doc = Model.docFromLegacy(tables, []);
    const time = Date.parse('2026-10-02T12:00:00+08:00');
    const records = [
        ['anime', '动画记录', ['动画观后感', oldTags[0]], {}],
        ['book', '阅读记录', ['读书', '笔记'], {}],
        ['notes', '另一篇笔记', ['笔记'], {}],
        ['deleted-tag', '保留已删标签的旧端记录', ['已删标签'], {}],
        ['hidden', '隐藏合成记录', [privateTags[0]], { hidden: true }],
        ['trash', '垃圾合成记录', [privateTags[1]], { trashedAt: time + 1 }],
        ['revision', '历史合成记录', [privateTags[2]], { revisionOf: 'anime', revisionAt: time + 2 }],
        ['template', '模板合成记录', [privateTags[3]], { template: true }],
        ['draft', '草稿合成记录', [privateTags[4]], { draft: true }],
        ['event-type', '类型目录合成记录', [privateTags[5]], { recordKind: 'event-type', eventType: { name: '合成事件类型', kind: 'number' } }]
    ];
    for (const [id, title, tags, extra] of records) Model.saveDiaryEntry(doc, { id, date: '2026-10-2', title,
        content: '用于标签验证的合成正文', tags, category: '', images: [],
        details: { ...Native.createDetails({ now: time, timeZone: 'Asia/Shanghai' }), ...extra } });
    doc.diary.entries.hardDeleted = { deleted: true, updatedAt: time + 100, tags: [privateTags[6]] };
    // Reproduce old imported data: eight directory tags, entry-only live tags,
    // and an explicit tombstone whose stale entry reference must not resurrect it.
    doc.diary.tags = Object.fromEntries(oldTags.map((name, order) => [name, { order, updatedAt: time }]));
    doc.diary.tags['已删标签'] = { deleted: true, updatedAt: time + 200 };
    return { tables, doc };
}

before(async () => {
    server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        const allowed = pathname === '/index.html' || /^\/(scripts|styles|shared|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(js|css)$/.test(pathname);
        if (!allowed || pathname.includes('..')) { response.writeHead(404).end(); return; }
        try {
            response.setHeader('Content-Type', pathname.endsWith('.js') ? 'text/javascript' : pathname.endsWith('.css') ? 'text/css' : 'text/html');
            response.end(fs.readFileSync(path.join(root, pathname)));
        } catch (_) { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
after(async () => { await browser?.close(); if (server) await new Promise(resolve => server.close(resolve)); });

async function fixture(t) {
    const initial = seed(), context = await browser.newContext({ viewport: { width: 1250, height: 1050 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date('2026-10-03T04:00:00Z') });
    await page.addInitScript(data => {
        localStorage.setItem('calendarTables', JSON.stringify(data.tables));
        localStorage.setItem('currentTableId', 'sample'); localStorage.setItem('customTags', '[]');
        localStorage.setItem('syncDoc', JSON.stringify(data.doc)); localStorage.setItem('activeWorkspace', 'journal');
        localStorage.setItem('journalAutoContext', 'off'); localStorage.setItem('journalView', 'list');
    }, initial);
    await page.goto(origin + '/index.html');
    await page.waitForFunction(() => window.activeWorkspace === 'journal' && document.querySelectorAll('#diaryList .diary-card').length === 4);
    t.after(async () => { await context.close(); assert.deepEqual(errors, [], '合成页面没有未处理异常'); });
    assert.equal(hash(await page.evaluate(() => localStorage.getItem('syncDoc'))), hash(JSON.stringify(initial.doc)), '页面初次读取也不能回写目录');
    return page;
}
async function snapshot(page) {
    const value = await page.evaluate(() => ({ stored: localStorage.getItem('syncDoc'), memory: JSON.stringify(loadDiaryDoc()), tables: localStorage.getItem('calendarTables') }));
    return Object.fromEntries(Object.entries(value).map(([key, text]) => [key, hash(text)]));
}
async function candidateNames(page, host) { return page.locator(host + ' button.diary-chip').allTextContents(); }

test('桌面侧栏保留8个目录标签并只读补齐3个entry-only标签，逐一点击筛选匹配', async t => {
    const page = await fixture(t), before = await snapshot(page);
    const names = await candidateNames(page, '#diaryTagChips');
    assert.equal(names.length, 11);
    assert.deepEqual(new Set(names), new Set([...oldTags, ...recoveredTags].map(name => '#' + name)));
    for (const [tag, expected] of [['动画观后感', ['动画记录']], ['读书', ['阅读记录']], ['笔记', ['另一篇笔记', '阅读记录']]]) {
        const chip = page.locator('#diaryTagChips').getByRole('button', { name: '#' + tag, exact: true });
        await chip.click();
        assert.deepEqual((await page.locator('#diaryList .diary-card-title').allTextContents()).sort(), expected.sort());
        assert.match(await chip.getAttribute('class'), /active/);
        await chip.click(); assert.equal(await page.locator('#diaryList .diary-card').count(), 4);
    }
    assert.deepEqual(await snapshot(page), before, '读取和标签筛选不改内存/持久化文档');
});

test('新日记标签候选也补齐缺失目录项，打开和取消不修改syncDoc', async t => {
    const page = await fixture(t), before = await snapshot(page);
    await page.evaluate(() => openDiaryEditor(null));
    await page.locator('#diaryEditorOverlay').waitFor({ state: 'visible' });
    assert.deepEqual(new Set(await candidateNames(page, '#diaryEditorTags')), new Set([...oldTags, ...recoveredTags].map(name => '#' + name)));
    const tag = page.locator('#diaryEditorTags').getByRole('button', { name: '#动画观后感', exact: true });
    await tag.click(); assert.match(await tag.getAttribute('class'), /active/);
    await page.locator('#diaryEditorOverlay .diary-header-actions').getByRole('button', { name: '取消', exact: true }).click();
    await page.locator('#diaryEditorOverlay').waitFor({ state: 'hidden' });
    assert.deepEqual(await snapshot(page), before);
});

test('已删标签及隐藏/垃圾/历史/模板/草稿/类型目录独占标签不泄漏到侧栏或新篇候选', async t => {
    const page = await fixture(t), before = await snapshot(page);
    for (const name of ['已删标签', ...privateTags]) assert.equal(await page.locator('#diaryTagChips').getByRole('button', { name: '#' + name, exact: true }).count(), 0);
    await page.evaluate(() => { for (let i = 0; i < 3; i++) { CalendarSyncModel.listDiaryTags(loadDiaryDoc()); renderDiaryList(); } openDiaryEditor(null); });
    for (const name of ['已删标签', ...privateTags]) assert.equal(await page.locator('#diaryEditorTags').getByRole('button', { name: '#' + name, exact: true }).count(), 0);
    const tombstone = await page.evaluate(() => loadDiaryDoc().diary.tags['已删标签']); assert.equal(tombstone.deleted, true);
    await page.evaluate(() => closeDiaryEditor());
    assert.deepEqual(await snapshot(page), before);
});
