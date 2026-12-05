'use strict';
// 日记正文里的图片（2.44）：哪些图片属于这篇日记、列表小图的顺序、纯文本里的图片怎样显示、摘要与导出；
// 旧日记换成新写法（2.45）的规则、范围、编辑历史与失败撤回。
// 全部使用合成数据，不读本机数据，不联网。
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Images = require('../shared/diary-images'), Backup = require('../shared/diary-backup'), Model = require('../shared/sync-model'), Native = require('../shared/diary-native');
const root = path.resolve(__dirname, '..');
const A = 'img_' + 'a'.repeat(16), B = 'img_' + 'b'.repeat(16), C = 'img_' + 'c'.repeat(16);
const t = id => '![](chronicle-asset:' + id + ')';

test('正文里的图片：按出现顺序、不重复；带说明文字、转义的写法也认得；不认坏掉的写法', () => {
    const body = '开头\n' + t(A) + '\n中间 ![说明\\]文字](chronicle-asset:' + B + ') 尾巴\n' + t(A) + '\n![](chronicle-asset:../escape)\n![](https://example.invalid/x.png)';
    assert.deepEqual(Images.idsIn(body), [A, B]);
    assert.equal(Images.has('没有图片'), false); assert.equal(Images.has(t(C)), true);
    assert.equal(Images.strip(body).split('[图片]').length - 1, 3);
    assert.equal(Images.token(A), t(A)); assert.throws(() => Images.token('../x'), /图片标识无效/);
});

test('属于这篇日记的图片 = 正文里的 + 仍保留的正文外图片；附件只留属于它的图片描述', () => {
    const body = '甲\n' + t(B) + '\n乙';
    assert.deepEqual(Images.looseImages([A, B, C, A, '../bad'], body), [A, C], '以前单独加在附件里的图片');
    const attachments = [{ id: A, kind: 'image' }, { id: B, kind: 'image' }, { id: 'aud_1', kind: 'audio' }, { id: C, kind: 'image' }, { id: 'file_1', kind: 'file' }];
    // 正文外只保留 A（C 被移除）：C 的图片描述随之去掉，音频和文件不受影响。
    const result = Images.finalize({ body, loose: [A], attachments });
    assert.deepEqual(result.images, [B, A], '正文里的在前');
    assert.deepEqual(result.attachments.map(item => item.id), [A, B, 'aud_1', 'file_1']);
    // 正文里删掉了的图片不再属于这篇日记。
    assert.deepEqual(Images.finalize({ body: '只剩文字', loose: [], attachments }).images, []);
    assert.deepEqual(Images.finalize({ body: '只剩文字', loose: [], attachments }).attachments.map(item => item.kind), ['audio', 'file']);
    // 同一张图在正文里出现两次，只算一次。
    assert.deepEqual(Images.finalize({ body: t(A) + '\n' + t(A), loose: [], attachments: [] }).images, [A]);
});

test('列表小图：正文里的按顺序在前，正文外的在后，每张只出现一次', () => {
    assert.deepEqual(Images.cardImages({ images: [C, A] }, t(A) + '\n文字\n' + t(B)), [A, B, C]);
    assert.deepEqual(Images.cardImages({ images: [] }, '没有图片'), []);
    assert.deepEqual(Images.cardImages({}, ''), []);
});

test('选择器给的文件：没写类型的交给附件库按内容判断，写明是别的类型的不要；粘贴只取图片', () => {
    const files = [{ name: 'a.png', type: 'image/png' }, { name: 'b.heic', type: '' }, { name: 'c.txt', type: 'text/plain' }];
    assert.deepEqual(Images.imageFiles(files).map(file => file.name), ['a.png', 'b.heic']);
    const transfer = { files: [{ name: 'p.png', type: 'image/png' }, { name: 'q.txt', type: 'text/plain' }], items: [] };
    assert.deepEqual(Images.imageFiles(transfer).map(file => file.name), ['p.png']);
    assert.deepEqual(Images.imageFiles(null), []);
});

test('导出 TXT：正文里的图片写作“[图片]”，原图另列在附件里', () => {
    const doc = Model.createEmptyDoc();
    Model.saveDiaryEntry(doc, { id: 'e1', date: '2026-11-8', title: '合成', content: '第一段\n' + t(A) + '\n第二段', images: [A], attachments: [{ id: A, kind: 'image', mime: 'image/png', name: '照片.png', size: 3 }], details: Native.createDetails({ now: Date.parse('2026-11-08T10:00:00+08:00') }) });
    const text = Backup.exportText(doc);
    assert.match(text, /第一段\n\[图片\]\n第二段/); assert.doesNotMatch(text, /chronicle-asset/); assert.match(text, /附件：照片\.png/);
});

// ---------------------------------------------------------------
// 旧日记换成新写法（2.45）：合成数据，不碰本机数据。
// ---------------------------------------------------------------
const Journal = require('../shared/calendar-journal');
const same = (a, b) => Model.stableStringify(a) === Model.stableStringify(b);
const copy = value => JSON.parse(JSON.stringify(value));

test('旧写法换新：只因插图才是 Markdown 的改回纯文本，图片各占一行，空行与转义整理干净，图片一张不少', () => {
    const cases = [
        // 以前插图会在图片上下加空行、正文末尾留空行。
        [{ body: '首战托福\n\n' + t(A) + '\n\n', format: 'markdown', images: [A] }, '首战托福\n' + t(A)],
        // 同一行里的图片单独成行；反斜杠转义还原；行末反斜杠（Markdown 的换行）去掉；开头空行去掉。
        [{ body: '\n前文 ' + t(A) + ' 后文\n2025\\-11\\\n下一行', format: 'markdown', images: [A] }, '前文\n' + t(A) + '\n后文\n2025-11\n下一行'],
        // 图片说明里的转义属于图片写法，原样保留；两张图紧挨着也各占一行。
        [{ body: '甲 ![说明\\]文字](chronicle-asset:' + B + ')' + t(C), format: 'markdown', images: [B, C] }, '甲\n![说明\\]文字](chronicle-asset:' + B + ')\n' + t(C)],
        // 只挂在附件里的图片接到末尾。
        [{ body: '正文\n\n' + t(A), format: 'markdown', images: [A, B] }, '正文\n' + t(A) + '\n' + t(B)],
        // 段落之间（不挨着图片）的空行保留。
        [{ body: '第一段\n\n第二段\n\n' + t(A), format: 'markdown', images: [A] }, '第一段\n\n第二段\n' + t(A)]
    ];
    for (const [input, body] of cases) {
        const change = Images.convertOld(input);
        assert.equal(change.body, body); assert.equal(change.format, 'plain'); assert.equal(change.toPlain, true);
        assert.deepEqual(change.images, Images.idsIn(body));
        for (const id of input.images) assert.ok(change.images.includes(id), '图片不能丢');
        assert.equal(Images.convertOld({ ...input, body: change.body, format: change.format, images: change.images }), null, '再换一次不再改动');
    }
});

test('旧写法换新：真用了 Markdown 写法的保持 Markdown 原文不动，只把附件里的图片各成一段接在末尾', () => {
    const samples = ['# 标题', '> 引用', '- 列表', '* 列表', '1. 有序', '    缩进代码', '```\n代码\n```', '用 `代码`', '**加粗**', '我*很*好', '_斜体_', '~~删掉~~', '[链接](https://example.invalid)',
        '看 https://example.invalid', 'www.example.invalid', '写信 a@example.invalid', '<b>粗</b>', '&amp;', '---', '***', '标题\n===', '标题\n-', '| a | b |', 'a | b\n--- | ---', '[脚注]: https://example.invalid'];
    for (const sample of samples) {
        assert.equal(Images.usesMarkdown(sample + '\n' + t(A)), true, sample);
        const body = sample + '\n\n' + t(A), change = Images.convertOld({ body, format: 'markdown', images: [A, B] });
        assert.equal(change.format, 'markdown', sample); assert.equal(change.body, body + '\n\n' + t(B), sample);
        assert.equal(Images.convertOld({ body: change.body, format: 'markdown', images: change.images }), null);
        assert.equal(Images.convertOld({ body, format: 'markdown', images: [A] }), null, '图片都在正文里、又用了 Markdown：不改');
    }
    // 转义过的符号、普通标点、句中的星号和下划线不算 Markdown 写法。
    for (const sample of ['\\- 不是列表', '\\# 不是标题', '5 * 3 = 15', 'snake_case_name', '3 < 5 & 6 > 2', '今天-明天', 'C:\\Users']) assert.equal(Images.usesMarkdown(sample + '\n' + t(A)), false, sample);
    // 转义的反斜杠后面紧跟的星号仍是强调。
    assert.equal(Images.usesMarkdown('\\\\*强调*'), true);
});

test('旧写法换新：纯文本日记只把附件里的图片接到末尾；没有图片、图片都已在正文里的不改', () => {
    assert.deepEqual(Images.convertOld({ body: '导入的正文\n第二行\n\n', format: 'plain', images: [B, C] }),
        { body: '导入的正文\n第二行\n' + t(B) + '\n' + t(C), format: 'plain', images: [B, C], appended: [B, C], toPlain: false });
    assert.deepEqual(Images.convertOld({ body: '', format: 'plain', images: [B] }).body, t(B), '只有图片的日记');
    assert.equal(Images.convertOld({ body: '纯文本\n' + t(A), format: 'plain', images: [A] }), null);
    assert.equal(Images.convertOld({ body: '没有图片', format: 'plain', images: [] }), null);
    assert.equal(Images.convertOld({ body: '没有图片的 **Markdown**', format: 'markdown', images: [] }), null);
    assert.equal(Images.convertOld({ body: '坏编号', format: 'plain', images: ['../bad'] }), null, '无效的图片编号不写进正文');
    // Markdown 日记正文里没有图片、只有附件图片、也没用别的写法：直接换成纯文本，一次到位。
    assert.deepEqual(Images.convertOld({ body: 'Markdown 无图正文', format: 'markdown', images: [B] }).body, 'Markdown 无图正文\n' + t(B));
});

function oldDoc() {
    const doc = Model.docFromLegacy({ a: { name: '合成日历', data: { '2026-10-3': { text: '格子原文', color: 'red', tags: [] } }, todos: [], todoData: {} } }, [], 100);
    const details = (extra = {}) => ({ ...Native.createDetails({ now: Date.parse('2026-10-03T09:00:00+08:00') }), location: { address: '合成地点', latitude: null, longitude: null, accuracy: null, capturedAt: null }, ...extra });
    const image = id => ({ id, kind: 'image', mime: 'image/jpeg', name: id + '.jpg', size: 3 });
    const save = (id, body, images, extra, more = {}) => Model.saveDiaryEntry(doc, { id, date: '2026-10-3', title: id, content: body, images, attachments: images.map(image), details: details(extra), ...more });
    save('md_old', '托福首战\n\n' + t(A) + '\n\n', [A], { format: 'markdown' });
    save('plain_loose', '导入的正文', [B, C], {});
    save('hidden_loose', '隐藏的', [C], { hidden: true });
    save('md_real', '# 真的 Markdown\n\n' + t(A), [A, B], { format: 'markdown' });
    save('trash_loose', '回收站里的', [B], { trashedAt: Date.parse('2026-10-04T09:00:00+08:00') });
    save('template_loose', '模板', [B], { template: true });
    save('draft_loose', '草稿', [B], { draft: true });
    save('event_loose', '事件', [B], { recordKind: 'event', event: {} });
    save('editing_loose', '正在编辑的', [B], {});
    save('no_images', '没有图片', [], { format: 'markdown' });
    // 关联了日历格的旧日记：正文改了，格子文字跟着改。
    const linked = Journal.setLinked(doc, { tableId: 'a', dateKey: '2026-10-3', enabled: true }).id;
    const entry = Native.normalizeEntry(doc.diary.entries[linked]), current = Native.detailsForEntry(entry);
    Model.saveDiaryEntry(doc, { ...entry, id: linked, content: Native.replaceBody(entry.content, '格子原文\n\n' + t(A)), images: [A], attachments: [image(A)], detailsBase: current, details: { ...current, format: 'markdown' } });
    // 一篇已有的历史版本（带旧写法）也不能动。
    Model.saveDiaryEntryWithHistory(doc, { ...Native.normalizeEntry(doc.diary.entries.plain_loose), id: 'plain_loose', title: '改过标题' });
    return { doc, linked };
}

test('旧日记换新写法：只改正常日记（含隐藏的），回收站、模板、草稿、事件、历史版本、正在编辑的都不动；旧版本进编辑历史可恢复；再跑一次不再改', () => {
    const { doc, linked } = oldDoc(), before = copy(doc);
    assert.equal(doc.tables.a.days['2026-10-3'].text, '格子原文\n\n' + t(A));
    const result = Images.convertOldImages(doc, { Model, Native, skip: ['editing_loose'] });
    assert.deepEqual(result.converted.sort(), ['hidden_loose', linked, 'md_old', 'md_real', 'plain_loose'].sort());
    assert.deepEqual(result.failed, []);
    const read = id => Native.normalizeEntry(doc.diary.entries[id]), body = id => Native.visibleBody(read(id).content), format = id => Native.detailsForEntry(doc.diary.entries[id]).format;
    assert.equal(body('md_old'), '托福首战\n' + t(A)); assert.equal(format('md_old'), 'plain');
    assert.equal(body('plain_loose'), '导入的正文\n' + t(B) + '\n' + t(C)); assert.equal(format('plain_loose'), 'plain');
    assert.equal(body('hidden_loose'), '隐藏的\n' + t(C)); assert.equal(Native.detailsForEntry(doc.diary.entries.hidden_loose).hidden, true);
    assert.equal(body('md_real'), '# 真的 Markdown\n\n' + t(A) + '\n\n' + t(B)); assert.equal(format('md_real'), 'markdown');
    assert.equal(body(linked), '格子原文\n' + t(A));
    assert.equal(doc.tables.a.days['2026-10-3'].text, '格子原文\n' + t(A), '关联的日历格跟着更新');
    assert.ok(result.calendarChanges.some(item => item.tableId === 'a' && item.text === '格子原文\n' + t(A)));
    assert.equal(Native.detailsForEntry(doc.diary.entries.md_old).location.address, '合成地点');
    for (const id of ['md_old', 'plain_loose', 'hidden_loose', 'md_real', linked]) {
        const entry = read(id), old = Native.normalizeEntry(before.diary.entries[id]);
        assert.deepEqual(entry.attachments, old.attachments, '附件描述不变');
        assert.deepEqual([...entry.images].sort(), [...old.images].sort(), '图片一张不少');
        // 除了格式、修改时间（以及关联日记随正文更新的日历文字），其他资料原样保留。
        const rest = details => { const { format, modifiedAt, calendarText, ...others } = details; return others; };
        assert.deepEqual(rest(Native.detailsForEntry(entry)), rest(Native.detailsForEntry(old)), id);
        assert.equal(entry.title, old.title); assert.equal(entry.date, old.date);
    }
    // 没动的：逐字节不变。
    for (const id of ['trash_loose', 'template_loose', 'draft_loose', 'event_loose', 'editing_loose', 'no_images']) assert.ok(same(doc.diary.entries[id], before.diary.entries[id]), id);
    for (const id of Object.keys(before.diary.entries).filter(id => Native.detailsForEntry(before.diary.entries[id]).revisionOf)) assert.ok(same(doc.diary.entries[id], before.diary.entries[id]), '已有历史版本不动');
    // 旧版本进了编辑历史，恢复后正文、格式都回到原样。
    const revisions = Model.listDiaryRevisions(doc, 'md_old');
    assert.equal(revisions.length, 1); assert.equal(Native.visibleBody(revisions[0].content), '托福首战\n\n' + t(A) + '\n\n'); assert.equal(revisions[0].details.format, 'markdown');
    const restoreDoc = copy(doc); Model.restoreDiaryRevision(restoreDoc, revisions[0].id);
    assert.equal(Native.visibleBody(Native.normalizeEntry(restoreDoc.diary.entries.md_old).content), '托福首战\n\n' + t(A) + '\n\n');
    assert.equal(Native.detailsForEntry(restoreDoc.diary.entries.md_old).format, 'markdown');
    // 再跑一次：没有可改的，文档逐字节不变；之前跳过的那篇这次照常处理。
    const settled = copy(doc);
    assert.deepEqual(Images.convertOldImages(doc, { Model, Native, skip: ['editing_loose'] }).converted, []);
    assert.ok(same(doc, settled));
    assert.deepEqual(Images.convertOldImages(doc, { Model, Native }).converted, ['editing_loose']);
});

test('旧日记换新写法：某篇保存出错只把这一篇（含历史版本、标签、日历格）原样撤回，其余照常；计划后又被改过的日记跳过', () => {
    const { doc, linked } = oldDoc(), before = copy(doc);
    // 模拟保存把所有东西都写完之后才出错（最坏的时机）：关联日记那篇。
    const failing = { ...Model, saveDiaryEntryWithHistory(target, entry) { const result = Model.saveDiaryEntryWithHistory(target, entry); target.diary.tags['合成新标签'] = { order: 99, updatedAt: 1 }; if (entry.id === linked) throw new Error('合成故障'); return result; } };
    const result = Images.convertOldImages(doc, { Model: failing, Native, skip: ['editing_loose'] });
    assert.deepEqual(result.failed, [linked]);
    assert.ok(same(doc.diary.entries[linked], before.diary.entries[linked]), '出错那篇原样');
    assert.equal(doc.tables.a.days['2026-10-3'].text, before.tables.a.days['2026-10-3'].text, '日历格原样');
    assert.equal(Model.listDiaryRevisions(doc, linked).length, Model.listDiaryRevisions(before, linked).length, '没有留下半截历史版本');
    assert.ok(result.converted.includes('md_old') && result.converted.includes('plain_loose'));
    // 出错之后再跑一次（故障排除了），出错那篇照常换好。
    assert.deepEqual(Images.convertOldImages(doc, { Model, Native, skip: ['editing_loose'] }).converted, [linked]);
    // 计划之后被别处改过（比如同步合并进来新版本）：这篇跳过，不用旧计划覆盖。
    const other = oldDoc().doc, plan = Images.planOldImages(other, { Model, Native });
    const fresh = Native.normalizeEntry(other.diary.entries.md_old);
    Model.saveDiaryEntry(other, { ...fresh, id: 'md_old', title: '别处刚改的标题' });
    const applied = Images.applyOldImages(other, plan, { Model, Native });
    assert.ok(!applied.converted.includes('md_old')); assert.equal(Native.normalizeEntry(other.diary.entries.md_old).title, '别处刚改的标题');
    assert.equal(Native.detailsForEntry(other.diary.entries.md_old).format, 'markdown');
});

let browser, page;
before(async () => {
    browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent('<!doctype html><meta charset="utf-8"><body></body>');
    for (const file of ['vendor/marked.min.js', 'vendor/purify.min.js', 'shared/diary-markdown.js']) {
        const full = path.join(root, file);
        if (require('node:fs').existsSync(full)) await page.addScriptTag({ path: full });
    }
    if (!(await page.evaluate(() => Boolean(window.DOMPurify)))) {
        const purify = require('node:fs').readdirSync(path.join(root, 'vendor/dompurify')).find(name => /purify(\.min)?\.js$/.test(name));
        await page.addScriptTag({ path: path.join(root, 'vendor/dompurify', purify) });
    }
});
after(async () => { await browser?.close(); });

test('纯文本日记里的图片：文字段保留空格换行，图片按原位置成块；卡片只要文字时图片不出现、段落仍分行', async () => {
    const result = await page.evaluate(({ A, B }) => {
        const host = document.createElement('div'); document.body.append(host);
        const body = '  第一段 有空格\n![](chronicle-asset:' + A + ')\n第二段\n\n![合成说明](chronicle-asset:' + B + ')\n';
        const assets = [{ id: A, kind: 'image', mime: 'image/png', name: 'a' }, { id: B, kind: 'image', mime: 'image/png', name: 'b' }];
        const urls = { [A]: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', [B]: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' };
        ChronicleDiaryMarkdown.render(host, body, { format: 'plain', attachments: assets, getMedia: () => ({ urlForAttachment: async asset => urls[asset.id] }) });
        const order = [...host.children].map(node => node.classList.contains('chronicle-plain-text') ? 'text:' + node.textContent : 'image:' + node.dataset.chronicleAsset);
        const card = document.createElement('div');
        ChronicleDiaryMarkdown.render(card, body, { format: 'plain', compact: true, maxChars: 200, inlineImages: false, attachments: assets });
        const markdownCard = document.createElement('div');
        ChronicleDiaryMarkdown.render(markdownCard, '甲\n\n![](chronicle-asset:' + A + ')\n\n乙', { format: 'markdown', compact: true, inlineImages: false, attachments: assets });
        return { order, rich: host.classList.contains('chronicle-plain-rich'), whiteSpace: getComputedStyle(host.querySelector('.chronicle-plain-text')).whiteSpace,
            caption: host.querySelector('[data-chronicle-asset="' + B + '"] .chronicle-image-caption')?.textContent || '',
            card: card.textContent, cardImages: card.querySelectorAll('[data-chronicle-asset],img').length,
            markdownCard: markdownCard.textContent.trim(), markdownImages: markdownCard.querySelectorAll('[data-chronicle-asset],img').length, emptyParagraphs: [...markdownCard.querySelectorAll('p')].filter(p => !p.textContent.trim()).length,
            plainWithoutImages: (() => { const node = document.createElement('div'); ChronicleDiaryMarkdown.render(node, '只有文字', { format: 'plain' }); return { text: node.textContent, rich: node.classList.contains('chronicle-plain-rich') }; })() };
    }, { A, B });
    assert.deepEqual(result.order, ['text:  第一段 有空格', 'image:' + A, 'text:第二段\n', 'image:' + B]);
    assert.equal(result.rich, true);
    assert.equal(result.caption, '合成说明');
    assert.equal(result.card, '  第一段 有空格\n第二段\n', '卡片只要文字：图片那一行去掉，原本隔开的段落仍分行，空行照旧');
    assert.equal(result.cardImages, 0);
    assert.equal(result.markdownCard.replace(/\s+/g, ''), '甲乙'); assert.equal(result.markdownImages, 0); assert.equal(result.emptyParagraphs, 0, '只放图片的段落不留空白');
    assert.deepEqual(result.plainWithoutImages, { text: '只有文字', rich: false }, '没有图片的纯文本照旧原样显示');
});

test('摘要：纯文本与 Markdown 里的图片都写作“[图片]”，不露出图片写法', async () => {
    const result = await page.evaluate(({ A }) => ({
        plain: ChronicleDiaryMarkdown.summary('看完电影\n![](chronicle-asset:' + A + ')\n回家', 'plain', 80),
        markdown: ChronicleDiaryMarkdown.summary('# 标题\n\n![](chronicle-asset:' + A + ')\n\n**正文**', 'markdown', 80)
    }), { A });
    assert.equal(result.plain, '看完电影 [图片] 回家');
    assert.equal(result.markdown, '标题 [图片] 正文');
});

test('导出 PDF/HTML：纯文本正文里的图片放回原位置，附件图不再在文末重复', async () => {
    const result = await page.evaluate(async ({ A, B }) => {
        const doc = document.implementation.createHTMLDocument('export');
        doc.body.innerHTML = '<article><div class="body" data-format="plain"></div><figure data-attachment-id="' + A + '"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></figure><figure data-attachment-id="' + B + '"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></figure></article>'
            + '<article><div class="body" data-format="plain">没有图片的纯文本\n保持原样</div></article>';
        doc.querySelector('.body').textContent = '前面\n![](chronicle-asset:' + A + ')\n后面';
        await ChronicleDiaryMarkdown.renderExportDocument(doc);
        const [first, second] = doc.querySelectorAll('article');
        return { inline: first.querySelectorAll('.body img').length, figures: [...first.querySelectorAll('figure')].map(node => node.dataset.attachmentId), text: first.querySelector('.body').textContent.replace(/\s+/g, ' ').trim(), plainUntouched: second.querySelector('.body').textContent, rendered: second.querySelector('.body').dataset.rendered || '' };
    }, { A, B });
    assert.equal(result.inline, 1); assert.deepEqual(result.figures, [B], '正文里放过的图不在文末重复，没放进正文的仍在');
    assert.match(result.text, /^前面.*后面$/); assert.equal(result.plainUntouched, '没有图片的纯文本\n保持原样'); assert.equal(result.rendered, '');
});
