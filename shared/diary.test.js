/**
 * 日记功能测试：条目增删改、类别、标签、搜索、那年今日、多端合并。
 * 运行：node shared/diary.test.js
 */
const assert = require('assert');
const M = require('./sync-model.js');

let passed = 0;
const cases = [];
const test = (name, fn) => cases.push({ name, fn });
const clone = (v) => JSON.parse(JSON.stringify(v));

const newDoc = () => M.createEmptyDoc();

// ---------------------------------------------------------------

test('新建日记并读回', () => {
    const doc = newDoc();
    const { id, changed } = M.saveDiaryEntry(doc, {
        date: '2026-8-2', title: '今天很好', content: '写了一整天代码。',
        category: '', tags: ['编程', '心情'], images: []
    });

    assert.ok(changed);
    const list = M.listDiaryEntries(doc);
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].id, id);
    assert.strictEqual(list[0].title, '今天很好');
    assert.deepStrictEqual(list[0].tags, ['编程', '心情']);
});

test('写日记时新标签自动进标签库', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'a', content: 'x', tags: ['旅行'] });
    assert.deepStrictEqual(M.listDiaryTags(doc), ['旅行']);
});

test('内容没变时不算改动（不会顶掉别的设备）', () => {
    const doc = newDoc();
    const { id } = M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'a', content: 'b', tags: [] });
    const before = doc.diary.entries[id].updatedAt;

    const again = M.saveDiaryEntry(doc, { id, date: '2026-8-2', title: 'a', content: 'b', tags: [] });
    assert.strictEqual(again.changed, false);
    assert.strictEqual(doc.diary.entries[id].updatedAt, before, '时间戳被无故刷新了');
});

test('空日记不会被保存', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '   ', content: '  ', tags: [], images: [] });
    assert.strictEqual(M.listDiaryEntries(doc).length, 0);
});

test('删除日记留墓碑，不会被别的设备复活', () => {
    const doc = newDoc();
    const { id } = M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'a', content: 'b' });

    const other = clone(doc);          // 另一台设备还留着这条
    assert.ok(M.deleteDiaryEntry(doc, id));
    assert.strictEqual(M.listDiaryEntries(doc).length, 0);

    const merged = M.mergeDocs([doc, other]);
    assert.strictEqual(M.listDiaryEntries(merged).length, 0, '删掉的日记又活过来了');
});

test('一天可以写多条日记', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '早上', content: 'a' });
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '晚上', content: 'b' });
    assert.strictEqual(M.listDiaryEntries(doc).length, 2);
});

test('列表按日期倒序（新的在前）', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-1-1', title: '元旦', content: 'a' });
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '八月', content: 'b' });
    M.saveDiaryEntry(doc, { date: '2026-5-1', title: '五一', content: 'c' });

    assert.deepStrictEqual(
        M.listDiaryEntries(doc).map((e) => e.title),
        ['八月', '五一', '元旦']
    );
});

// --- 类别 -------------------------------------------------------

test('类别的增删，删除后条目归为未分类', () => {
    const doc = newDoc();
    const cat = M.saveDiaryCategory(doc, { name: '工作', color: 'blue' });
    const { id } = M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'a', content: 'b', category: cat.id });

    assert.strictEqual(M.listDiaryCategories(doc)[0].name, '工作');
    assert.strictEqual(M.listDiaryEntries(doc)[0].category, cat.id);

    M.deleteDiaryCategory(doc, cat.id);
    assert.strictEqual(M.listDiaryCategories(doc).length, 0);
    assert.strictEqual(M.listDiaryEntries(doc)[0].category, '', '类别删了但日记还指向它');
});

test('删除标签会同时从所有日记上摘掉', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-1', title: 'a', content: 'x', tags: ['旅行', '美食'] });
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'b', content: 'y', tags: ['旅行'] });

    M.deleteDiaryTag(doc, '旅行');
    const list = M.listDiaryEntries(doc);
    assert.ok(list.every((e) => e.tags.indexOf('旅行') < 0), '还有日记带着已删除的标签');
    assert.deepStrictEqual(M.listDiaryTags(doc), ['美食']);
});

// --- 搜索与筛选 -------------------------------------------------

const searchDoc = () => {
    const doc = newDoc();
    const work = M.saveDiaryCategory(doc, { name: '工作' });
    const life = M.saveDiaryCategory(doc, { name: '生活' });
    M.saveDiaryEntry(doc, { date: '2026-8-1', title: '项目上线', content: '终于发布了', category: work.id, tags: ['编程'] });
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '去爬山', content: '天气很好，风景不错', category: life.id, tags: ['运动'] });
    M.saveDiaryEntry(doc, { date: '2026-8-3', title: '读书', content: '看完了一本关于编程的书', category: life.id, tags: ['阅读', '编程'] });
    return { doc, work: work.id, life: life.id };
};

test('搜索：标题、正文、标签都能命中', () => {
    const { doc } = searchDoc();
    const all = M.listDiaryEntries(doc);

    assert.deepStrictEqual(M.searchDiary(all, { keyword: '爬山' }).map((e) => e.title), ['去爬山']);
    assert.deepStrictEqual(M.searchDiary(all, { keyword: '风景' }).map((e) => e.title), ['去爬山']);
    assert.deepStrictEqual(
        M.searchDiary(all, { keyword: '编程' }).map((e) => e.title).sort(),
        ['读书', '项目上线'],
        '标签和正文里的关键词都该命中'
    );
});

test('搜索大小写不敏感', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-1', title: 'Hello World', content: 'Nice Day' });
    const all = M.listDiaryEntries(doc);
    assert.strictEqual(M.searchDiary(all, { keyword: 'hello' }).length, 1);
    assert.strictEqual(M.searchDiary(all, { keyword: 'NICE' }).length, 1);
});

test('按类别、按标签筛选，并可与搜索叠加', () => {
    const { doc, life } = searchDoc();
    const all = M.listDiaryEntries(doc);

    assert.strictEqual(M.searchDiary(all, { category: life }).length, 2);
    assert.deepStrictEqual(M.searchDiary(all, { tag: '阅读' }).map((e) => e.title), ['读书']);
    assert.deepStrictEqual(
        M.searchDiary(all, { category: life, keyword: '编程' }).map((e) => e.title),
        ['读书'],
        '类别 + 关键词应该同时生效'
    );
});

// --- 那年今日 ---------------------------------------------------

test('那年今日：只取往年同月同日', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2024-8-2', title: '两年前', content: 'a' });
    M.saveDiaryEntry(doc, { date: '2025-8-2', title: '一年前', content: 'b' });
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '今天', content: 'c' });
    M.saveDiaryEntry(doc, { date: '2025-8-3', title: '差一天', content: 'd' });

    const found = M.findOnThisDay(M.listDiaryEntries(doc), new Date(2026, 7, 2));
    assert.deepStrictEqual(found.map((x) => x.entry.title), ['一年前', '两年前'], '应按年份由近及远');
    assert.deepStrictEqual(found.map((x) => x.yearsAgo), [1, 2]);
});

test('那年今日不会把今年和未来的算进去', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '今天', content: 'a' });
    M.saveDiaryEntry(doc, { date: '2027-8-2', title: '明年', content: 'b' });
    const found = M.findOnThisDay(M.listDiaryEntries(doc), new Date(2026, 7, 2));
    assert.strictEqual(found.length, 0);
});

test('闰年 2月29 日不会错配到 3月1日', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2024-2-29', title: '闰日', content: 'a' });
    const hit = M.findOnThisDay(M.listDiaryEntries(doc), new Date(2028, 1, 29));
    assert.strictEqual(hit.length, 1, '2028 年闰日应该能找到 2024 年的');

    const miss = M.findOnThisDay(M.listDiaryEntries(doc), new Date(2026, 2, 1));
    assert.strictEqual(miss.length, 0, '3月1日不该匹配到 2月29日');
});

test('日历打点：哪些日期写过日记', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'a', content: '1' });
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'b', content: '2' });
    M.saveDiaryEntry(doc, { date: '2026-8-5', title: 'c', content: '3' });

    const dots = M.diaryDateSet(M.listDiaryEntries(doc));
    assert.deepStrictEqual(dots, { '2026-8-2': 2, '2026-8-5': 1 });
});

// --- 图片与多端合并 ---------------------------------------------

test('图片 id 会被完整保留并能汇总', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-1', title: 'a', content: 'x', images: ['img_aaa', 'img_bbb'] });
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'b', content: 'y', images: ['img_bbb', 'img_ccc'] });

    const all = M.listDiaryEntries(doc);
    assert.deepStrictEqual(all[0].images, ['img_bbb', 'img_ccc']);
    assert.deepStrictEqual(M.collectDiaryImages(all).sort(), ['img_aaa', 'img_bbb', 'img_ccc']);
});

test('只有图片没有文字的日记也能保存', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '', content: '', images: ['img_a'] });
    assert.strictEqual(M.listDiaryEntries(doc).length, 1);
});

test('两端各写各的日记，合并后都在', () => {
    const base = newDoc();
    M.saveDiaryEntry(base, { date: '2026-7-1', title: '共同的', content: 'x' });

    const pc = clone(base);
    M.saveDiaryEntry(pc, { date: '2026-8-1', title: '电脑写的', content: 'a' });

    const phone = clone(base);
    M.saveDiaryEntry(phone, { date: '2026-8-2', title: '手机写的', content: 'b' });

    const merged = M.mergeDocs([pc, phone]);
    const titles = M.listDiaryEntries(merged).map((e) => e.title).sort();
    assert.deepStrictEqual(titles, ['共同的', '手机写的', '电脑写的']);
});

test('两端改同一条日记，晚的赢且三端一致', () => {
    const base = newDoc();
    const { id } = M.saveDiaryEntry(base, { date: '2026-8-2', title: '原始', content: 'x' });

    const pc = clone(base);
    M.saveDiaryEntry(pc, { id, date: '2026-8-2', title: '电脑改的', content: 'a' });

    const phone = clone(base);
    M.saveDiaryEntry(phone, { id, date: '2026-8-2', title: '手机改的', content: 'b' });

    const merged1 = M.listDiaryEntries(M.mergeDocs([pc, phone]))[0].title;
    const merged2 = M.listDiaryEntries(M.mergeDocs([phone, pc]))[0].title;
    assert.strictEqual(merged1, merged2, '合并顺序不同导致结果不同');
    assert.strictEqual(merged1, '手机改的', '后改的应该赢');
});

test('日记与日历数据互不干扰', () => {
    const doc = M.docFromLegacy({
        t1: { name: '表', data: { '2026-8-2': { color: 'red', text: '日历内容' } }, todoData: {}, todos: [] }
    }, ['日历标签'], 100);

    M.saveDiaryEntry(doc, { date: '2026-8-2', title: '日记标题', content: '日记内容', tags: ['日记标签'] });

    const legacy = M.docToLegacy(doc);
    assert.strictEqual(legacy.tables.t1.data['2026-8-2'].text, '日历内容');
    assert.deepStrictEqual(legacy.customTags, ['日历标签'], '日记标签串到日历标签里了');
    assert.deepStrictEqual(M.listDiaryTags(doc), ['日记标签']);
    assert.strictEqual(M.listDiaryEntries(doc)[0].content, '日记内容');
});

// 永久删除的日记必须挡住长期离线的设备：条目墓碑长期保留（不含正文），分类墓碑仍按期清理。
test('日记条目墓碑长期保留且不含正文，分类墓碑按期清理', () => {
    const doc = newDoc();
    const { id } = M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'a', content: 'b' });
    M.deleteDiaryEntry(doc, id);
    M.saveDiaryCategory(doc, { id: 'category', name: '合成分类' });
    M.deleteDiaryCategory(doc, 'category');
    const stamp = Math.max(doc.diary.entries[id].updatedAt, doc.diary.categories.category.updatedAt);

    const ttl = 60 * 24 * 60 * 60 * 1000;
    M.purgeTombstones(doc, stamp + ttl - 1, ttl);
    assert.ok(doc.diary.categories.category, '分类墓碑被提前清掉了');

    M.purgeTombstones(doc, stamp + ttl + 1, ttl);
    assert.ok(doc.diary.entries[id] && doc.diary.entries[id].deleted, '日记条目墓碑不应被清理');
    assert.strictEqual(doc.diary.entries[id].content, undefined, '日记墓碑不应保留正文');
    assert.strictEqual(doc.diary.categories.category, undefined, '过期分类墓碑没清掉');
});

test('反复合并保持稳定（幂等）', () => {
    const doc = newDoc();
    M.saveDiaryEntry(doc, { date: '2026-8-2', title: 'a', content: 'x', tags: ['t'], images: ['img_1'] });
    M.saveDiaryCategory(doc, { name: '类别' });

    const once = M.mergeDocs([doc]);
    const twice = M.mergeDocs([once, doc, once]);
    assert.strictEqual(M.stableStringify(once), M.stableStringify(twice));
});

// ---------------------------------------------------------------

cases.forEach(({ name, fn }) => {
    try {
        M.resetClock();
        fn();
        passed++;
        console.log(`  通过  ${name}`);
    } catch (error) {
        console.error(`  失败  ${name}\n        ${error.message}`);
        process.exitCode = 1;
    }
});
console.log(`\n${passed}/${cases.length} 项通过`);
