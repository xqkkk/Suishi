#!/usr/bin/env node
// Chronicle 界面预览：用合成数据渲染桌面与安卓（折叠屏外屏/内屏）各页面并截图。
// 只读源码；页面外的网络请求一律拦截，不读写任何真实数据。截图保存到 .mac-build/ui-preview/<label>/。
// 用法：node tools/ui-preview.cjs [--label now] [--platform desktop,mobile] [--themes paper,mist,ink] [--pages calendar,usage] [--sizes main,narrow]
//       加 --showcase 是给说明文档配图用的（见下面 showcase 的说明）。
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { chromium } = require('./playwright-i18n.cjs');
const Model = require('../shared/sync-model'), Native = require('../shared/diary-native');
const root = path.resolve(__dirname, '..');
const argv = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, list) => value.startsWith('--') ? [...pairs, [value.slice(2), list[index + 1] && !list[index + 1].startsWith('--') ? list[index + 1] : 'true']] : pairs, []));
const list = (value, fallback) => (value ? String(value).split(',') : fallback).map(item => item.trim()).filter(Boolean);
const label = argv.label || 'now', out = path.join(root, '.mac-build/ui-preview', label);
// --lang en：界面换成英文（与设置里选 English 相同），截图文件名带 -en。
const lang = argv.lang === 'en' ? 'en' : 'zh', langSuffix = lang === 'en' ? '-en' : '';
// --showcase：给说明文档配图。换一套像日常使用的合成内容（--lang en 时内容也是英文），不显示只为检查界面而设的状态
// （没授权的提示、没开同步的徽标），截图前把鼠标移开；时间轴“上一周”那一页选中周三，手机上看手机自己的记录。
const showcase = argv.showcase === 'true';
const L = (zh, en) => (showcase && lang === 'en' ? en : zh);
const setLanguage = value => { try { window.localStorage.setItem('chronicleLanguage', value); } catch (_) { /* 预览页可能禁用存储 */ } };
// --sync-server <地址>：同步服务器换成坚果云以外的 WebDAV 服务（只换显示用的设置，不联网），看通用文字与隐藏的坚果云额度。
// --open-sync-connection：截“同步”页时展开“账号与自动同步”，看连接表单（给了 --sync-server 时自动展开）。
// --window-mode app：电脑端按“普通窗口”模式预览（顶栏右端多出“最小化”“关闭窗口”）；--window-platform win32 看 Windows 上的说明文字。
const windowMode = argv['window-mode'] === 'app' ? 'app' : 'desktop', windowPlatform = argv['window-platform'] === 'win32' ? 'win32' : 'darwin';
const syncServer = argv['sync-server'] && argv['sync-server'] !== 'true' ? String(argv['sync-server']) : '';
const openSyncConnection = Boolean(syncServer) || argv['open-sync-connection'] === 'true';
const platforms = list(argv.platform, ['desktop', 'mobile']), themes = list(argv.themes, ['paper']);
const pagesWanted = argv.pages ? list(argv.pages) : null, sizesWanted = argv.sizes ? list(argv.sizes) : null;
const NOW = new Date('2026-11-08T22:30:00+08:00').getTime(), TZ = 'Asia/Shanghai';
const DESKTOP_SIZES = [['main', 1561, 976], ['medium', 1200, 850], ['narrow', 760, 900], ['short', 1200, 600], ['tall', 1200, 1300]];
// vivo X Fold5：外屏 6.53 英寸 2748×1172，内屏 8.03 英寸 2480×2200（按常见缩放换算的 CSS 尺寸）。
const MOBILE_SIZES = [['outer', 390, 900, 3], ['inner', 840, 950, 2.625]];
const DESKTOP_PAGES = ['page-menu', 'menu-tables', 'memo-image', 'memo-reader', 'memo-reader-md', 'diary-image', 'image-editor', 'journal-image', 'calendar-menu', 'tasks-menu', 'journal-menu', 'memo-menu', 'journal-trash', 'memo-trash', 'memo-labels', 'memo-labels-manage', 'memo-tag-suggest', 'sync-traffic', 'sync-traffic-fresh', 'calendar', 'calendar-fit', 'calendar-todo', 'day-todo', 'task-editor', 'journal', 'journal-date', 'diary-search', 'calendar-reader', 'calendar-search', 'calendar-search-reader', 'diary-reader', 'diary-reader-md', 'diary-editor', 'diary-editor-tags', 'diary-editor-tools', 'memos', 'tasks', 'usage', 'usage-week', 'usage-week-prev', 'usage-folded', 'review', 'menu', 'editor'];
const MOBILE_PAGES = ['diary-image', 'image-editor', 'diary-image-list', 'calendar-todo', 'day-editor-todo', 'menu-tables', 'page-menu', 'sync-traffic', 'sync-traffic-fresh', 'calendar', 'day-editor', 'todo', 'task-editor', 'memos', 'memo-reader', 'memo-reader-md', 'memo-editor', 'memo-editor-md', 'memo-editor-tools', 'memo-trash', 'memo-labels', 'memo-labels-manage', 'memo-tag-suggest', 'memo-image', 'review', 'review-stats', 'usage', 'usage-android', 'usage-open', 'usage-inspect', 'usage-loupe', 'usage-week', 'usage-week-prev', 'usage-folded', 'diary', 'diary-date', 'diary-search', 'calendar-reader', 'calendar-search', 'calendar-search-reader', 'diary-reader', 'diary-reader-md', 'diary-editor', 'diary-editor-tags', 'diary-editor-tools', 'menu'];

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const at = (day, hh, mm = 0) => new Date(`${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+08:00`).getTime();

// ---------- 说明文档配图用的内容（--showcase） ----------
const TAGS = showcase ? [L('生活', 'Life'), L('学习', 'Study'), L('运动', 'Exercise'), L('重要', 'Important'), L('读书', 'Reading')] : ['生活', '学习', '运动', '重要', '读书'];
const PHONE_NAME = showcase ? 'Pixel 9' : 'vivo X Fold5';
function showcaseTables() {
  const [life, study, sport, key, read] = TAGS;
  const cell = (text, color = '', tags) => ({ text, color, ...(tags ? { tags } : {}) });
  const todo = (id, text, extra = {}) => ({ id, text, done: false, urgent: false, important: false, createdAt: NOW - 86400000 * 3, ...extra });
  const shot = n => ({ id: 'img_preview' + n, kind: 'image', mime: 'image/png', name: L('照片', 'Photo ') + n + '.png', size: 1000, width: 4, height: 3 });
  const data = {
    '2026-11-1': cell(L('整理房间\n下午去图书馆', 'Tidy up\nLibrary'), 'green', [life]), '2026-11-2': cell(L('组会汇报 · 10:00', 'Group meeting · 10:00'), 'blue', [study]),
    '2026-11-3': cell(L('跑步 5 公里', '5 km run'), 'green', [sport]), '2026-11-4': cell(L('论文第三章初稿', 'Draft of chapter 3'), 'yellow', [study]),
    '2026-11-5': cell(L('牙医复诊 15:30', 'Dentist · 15:30'), 'red', [key]), '2026-11-6': cell(L('读完《置身事内》', 'Finish Sapiens'), 'purple', [read]),
    '2026-11-7': cell(L('去郊外徒步\n晚上看电影', 'Hike out of town\nMovie night'), 'orange', [life]), '2026-11-8': cell(L('写周记\n给家里打电话', 'Weekly notes\nCall home'), 'blue', [key]),
    '2026-11-10': cell(L('导师见面', 'Meet my advisor'), 'red'), '2026-11-12': cell(L('健身', 'Gym'), 'green', [sport]), '2026-11-14': cell(L('逛书店', 'Book fair'), 'purple', [read]),
    '2026-11-15': cell(L('和朋友吃饭', 'Dinner with friends'), 'pink'), '2026-11-18': cell(L('交课程作业', 'Essay due'), 'red', [key]), '2026-11-21': cell(L('看展', 'Art show'), 'purple'),
    '2026-11-25': cell(L('体检', 'Health check'), 'gray'), '2026-11-28': cell(L('回家', 'Trip home'), 'orange', [life])
  };
  const todoData = { '2026-11-10': [todo('d1', L('准备导师见面材料', 'Prepare for the advisor meeting'), { important: true, notes: L('带上实验数据和下一步计划', 'Bring the results and the plan for next steps'), images: [shot(1), shot(2)] })],
    '2026-11-18': [todo('d2', L('提交课程作业', 'Submit the course assignment'), { urgent: true })],
    '2026-11-8': [todo('d3', L('取快递', 'Pick up the parcel'), { done: true }), todo('d4', L('订周末的车票', 'Book train tickets for the weekend'))] };
  const todos = [todo('t1', L('读完这周的论文', 'Read this week’s papers'), { important: true }), todo('t2', L('整理书架', 'Sort out the bookshelf')), todo('t3', L('给家里打电话', 'Call home'), { urgent: true }),
    todo('t4', L('续费云盘', 'Renew cloud storage'), { done: true }), todo('t5', L('学习 Rust 第 5 章', 'Rust book, chapter 5'), { notes: L('所有权与借用', 'Ownership and borrowing') })];
  const book = { id: 'routine', name: L('主表格', 'Main') };
  return { routine: { name: 'Daily Routine', book, data, todoData: {}, todos: [] }, 'routine-todo': { name: L('待办', 'To-dos'), book, data: {}, todoData, todos },
    study: { name: L('学习计划', 'Study plan'), data: { '2026-11-3': cell(L('线代复习', 'Linear algebra review'), 'blue'), '2026-11-9': cell(L('期中考试', 'Midterm'), 'red', [key]) }, todoData: {}, todos: [todo('s1', L('背单词 50 个', 'Learn 50 words'))] },
    old: { name: L('旧日历', 'Old calendar'), archived: true, data: {}, todoData: {}, todos: [] } };
}
function showcaseEntries() {
  return [
    ['e1', '2026-11-8', L('搬进新家的第一个周末', 'First weekend in the new flat'), L('收拾了一整天，书架终于摆满了。从超市回来的路上买了一盆绿萝和两个靠垫，屋子一下子有了生活的样子。\n\n晚上煮了面，窗外能看见远处的灯。', 'Spent the whole day unpacking, and the bookshelf is finally full. Picked up a pothos and two cushions on the way back from the supermarket, and the place suddenly feels lived in.\n\nNoodles for dinner, with the city lights far off in the window.'), 'daily', [L('生活', 'home')], L('满足', 'Cozy'), 21],
    ['e2', '2026-11-7', L('雨后的傍晚', 'An evening after the rain'), L('傍晚的风有点凉，路灯刚亮。去楼下买了杯热可可，坐在长椅上看了会儿人来人往。', 'The wind turned cool and the street lamps had just come on. Bought a hot chocolate downstairs and sat on a bench for a while, watching people go by.'), 'daily', [L('散步', 'walk')], L('平静', 'Calm'), 19],
    ['e3', '2026-11-6', L('读《置身事内》', 'Reading “Sapiens”'), L('这本书把地方财政讲得很清楚。印象最深的是土地财政那一章，以前只知道结论，现在总算明白来龙去脉。', 'The chapter on the agricultural revolution stayed with me. I knew the conclusion before; now I can see how the argument gets there.'), 'read', [L('读书笔记', 'notes')], L('收获', 'Inspired'), 23],
    ['e4', '2026-11-4', L('论文卡住了', 'Stuck on the paper'), L('第三章的实验结果和预期不一致，换了三种参数都不行。明天去问问师兄。', 'The results in chapter three don’t match what I expected. Tried three sets of parameters and none of them work. Will ask a labmate tomorrow.'), 'work', [L('论文', 'thesis')], L('焦虑', 'Anxious'), 22],
    ['e5', '2026-11-2', L('组会', 'Group meeting'), L('汇报比想象中顺利，老师提了两个改进方向。', 'The talk went better than I feared. Two suggestions to follow up on.'), 'work', [], L('轻松', 'Relieved'), 12],
    ['e6', '2026-10-30', L('第一场秋雨', 'First autumn rain'), L('早上醒来发现下雨了。', 'Woke up to rain.'), 'daily', [], '', 8],
    ['e7', '2025-11-8', L('第一次爬山', 'My first real hike'), L('第一次去爬山，腿酸了两天。', 'First time up a mountain. My legs hurt for two days.'), 'daily', [L('运动', 'exercise')], L('开心', 'Happy'), 18],
    ['e8', '2026-11-5', L('读书笔记：土地财政', 'Reading notes: the wheat bargain'), L('## 三个问题\n\n1. 钱从哪里来\n2. 花到哪里去\n3. **谁来还**\n\n> 以前只知道结论，现在明白来龙去脉。\n\n- [x] 读完第三章\n- [ ] 整理笔记', '## Three questions\n\n1. Who gained from farming\n2. What it cost\n3. **Why nobody went back**\n\n> I knew the conclusion before; now I can see how the argument gets there.\n\n- [x] Finish chapter 5\n- [ ] Write up my notes'), 'read', [L('读书笔记', 'notes')], '', 20]
  ];
}
function showcaseMemos() {
  const trip = L('十一月底去，看红叶。住在四条附近，去哪儿都方便。这次不赶路，每天只排两三个地方，剩下的时间随便走走。\n\n## 行程\n\n1. **第一天**：抵达，傍晚沿鸭川散步\n2. **第二天**：清水寺、二年坂、祇园\n3. **第三天**：岚山竹林、天龙寺\n4. **第四天**：奈良一日往返\n5. **第五天**：锦市场买伴手礼，返程\n\n## 出发前\n\n- [x] 订机票和住处\n- [x] 换日元\n- [ ] 买交通卡\n- [ ] 下载离线地图\n\n> 热门的地方早上去，人少很多。',
    'Going at the end of November for the autumn leaves. Staying near Shijo, so everything is close. No rushing this time: two or three places a day, and the rest of the time just for wandering.\n\n## Plan\n\n1. **Day 1**: arrive, evening walk along the Kamo River\n2. **Day 2**: Kiyomizu-dera, Ninenzaka, Gion\n3. **Day 3**: Arashiyama bamboo grove, Tenryu-ji\n4. **Day 4**: day trip to Nara\n5. **Day 5**: Nishiki Market for gifts, then home\n\n## Before leaving\n\n- [x] Book flights and a place to stay\n- [x] Change some yen\n- [ ] Get a transit card\n- [ ] Download offline maps\n\n> Go to the popular spots early in the morning. Far fewer people.');
  return [
    { title: L('京都五日', 'Five days in Kyoto'), body: trip, category: L('旅行', 'Travel'), tags: [L('行程', 'itinerary'), L('清单', 'list')], pinned: true, format: 'markdown' },
    { title: L('想读的书', 'Reading list'), body: L('《置身事内》《人类简史》《思考，快与慢》《长安的荔枝》', 'Sapiens; Thinking, Fast and Slow; The Remains of the Day; A Gentleman in Moscow'), category: L('读书', 'Reading'), tags: [L('书单', 'books')] },
    { title: L('周末菜单', 'Weekend menu'), body: L('番茄炒蛋、清炒时蔬、紫菜蛋花汤', 'Tomato and egg stir-fry, garlic greens, seaweed soup'), category: L('生活', 'Life'), tags: [L('清单', 'list')] },
    { title: L('健身计划', 'Workout plan'), body: L('周一练胸，周三练背，周五练腿；每次结束拉伸十分钟。', 'Chest on Monday, back on Wednesday, legs on Friday. Ten minutes of stretching after every session.'), category: L('运动', 'Fitness'), tags: [L('计划', 'plan')] },
    { title: L('读书会提纲', 'Book club outline'), body: L('先讲为什么选这本书，再说印象最深的三个观点，最后留两个问题给大家讨论。', 'Start with why this book, then the three ideas that stuck, and leave two questions for the group.'), category: L('读书', 'Reading'), tags: [L('提纲', 'outline')] },
    { title: L('零散的想法', 'Loose ideas'), body: L('给阳台做一个花架；把旧照片扫描存档；学做一道家乡菜。', 'Build a plant shelf for the balcony; scan the old photos; learn one dish from home.'), category: L('生活', 'Life'), tags: [L('想法', 'ideas')] }
  ];
}
// 时间轴：应用和每天的作息。作息按日期定（同一天每次生成都一样）：工作日白天两段、晚上一段，周末起得晚、用得少。
const SHOWCASE_MAC_APPS = () => [['Google Chrome', 'com.google.Chrome', 0.34, [L('京都 红叶', 'Kyoto autumn leaves'), 'GitHub', L('维基百科', 'Wikipedia')]],
  ['Visual Studio Code', 'com.microsoft.VSCode', 0.2, ['thesis.tex', 'analysis.py']], ['Notion', 'notion.id', 0.13, [L('周计划', 'Weekly plan'), L('读书笔记', 'Reading notes')]],
  ['Figma', 'com.figma.Desktop', 0.1, [L('海报草图', 'Poster draft')]], [L('微信', 'WeChat'), 'com.tencent.xinWeChat', 0.09, [L('微信', 'WeChat')]],
  ['Spotify', 'com.spotify.client', 0.08, ['Spotify']], [L('备忘录', 'Notes'), 'com.apple.Notes', 0.06, [L('备忘录', 'Notes')]]];
const SHOWCASE_PHONE_APPS = () => [[L('微信', 'WeChat'), 'com.tencent.mm', 0.3], [L('哔哩哔哩', 'YouTube'), L('tv.danmaku.bili', 'com.google.android.youtube'), 0.2], [L('小红书', 'Instagram'), L('com.xingin.xhs', 'com.instagram.android'), 0.14],
  [L('浏览器', 'Chrome'), 'com.android.chrome', 0.13], [L('地图', 'Maps'), 'com.google.android.apps.maps', 0.08], [L('岁时', 'Suishi'), 'com.mycalendar.sync', 0.07], [L('相机', 'Camera'), 'com.android.camera', 0.05], [L('设置', 'Settings'), 'com.android.settings', 0.03]];
function showcasePlan(day, kind) {
  const random = rng(Number(day.split('-').join('')) * 13 + (kind === 'mac' ? 1 : 2)), weekend = [0, 6].includes(new Date(day + 'T12:00:00+08:00').getUTCDay());
  const c = hours => [Math.floor(hours), Math.min(59, Math.round((hours % 1) * 60))];
  if (kind === 'mac') {
    const start = weekend ? 10 + random() * 1.2 : 9 + random(), noon = weekend ? start + 1 + random() : 12 + random() * 0.4, back = weekend ? 14.5 + random() * 1.5 : noon + 0.8 + random() * 0.5;
    const leave = weekend ? back + 1.2 + random() * 1.3 : 17.2 + random(), evening = weekend ? 20 + random() : 19.8 + random() * 0.9, end = evening + (weekend ? 1 + random() * 1.2 : 0.6 + random() * 1.8);
    return [[c(0), c(start), 'sleep'], [c(start), c(noon), 'active'], [c(noon), c(back), 'locked'], [c(back), c(leave), 'active'], [c(leave), c(evening), 'display_off'], [c(evening), c(end), 'active'], [c(end), [23, 59], 'sleep']];
  }
  const wake = weekend ? 8.5 + random() * 1.5 : 7 + random() * 0.8, up = wake + 0.3 + random() * 0.4, noon = 12.3 + random() * 0.6, dusk = 18.6 + random() * 0.6, late = 21.2 + random() * 0.6, night = Math.min(23.8, late + 0.7 + random() * 1.2);
  return [[c(0), c(wake), 'display_off'], [c(wake), c(up), 'active'], [c(up), c(12), 'locked~'], [c(12), c(noon), 'active'], [c(noon), c(18.2), 'locked~'], [c(18.2), c(dusk), 'active'], [c(dusk), c(late), 'locked~'], [c(late), c(night), 'active'], [c(night), [23, 59], 'display_off']];
}
// 配图前的收拾：顶栏的同步徽标显示成“已同步”（预览里没有同步在跑，徽标停在初始文字；手机备忘录列表底部那行说明同样处理），
// 电脑上把鼠标移到角落不留悬停效果。
async function showcasePolish(page, platform) {
  if (platform === 'desktop') await page.mouse.move(0, 0);
  await page.evaluate(desktop => { const node = document.getElementById(desktop ? 'syncStatus' : 'syncChip'); if (node) { node.textContent = '● ' + T('已同步'); node.className = desktop ? 'sync-status ok' : 'sync-chip ok'; }
    const memo = desktop ? null : document.querySelector('.memo-sync-status');
    if (memo) { memo.dataset.state = 'ok'; memo.textContent = T('已同步 · {time}', { time: new Date(Date.now() - 120000).toLocaleString(document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) }); }
  }, platform === 'desktop');
}

// ---------- 日历与待办 ----------
function calendarTables() {
  if (showcase) return showcaseTables();
  const cell = (text, color = '', tags) => ({ text, color, ...(tags ? { tags } : {}) });
  const todo = (id, text, extra = {}) => ({ id, text, done: false, urgent: false, important: false, createdAt: NOW - 86400000 * 3, ...extra });
  const data = {
    '2026-11-1': cell('周末整理房间\n下午去图书馆', 'green', ['生活']), '2026-11-2': cell('组会汇报 · 10:00', 'blue', ['学习']),
    '2026-11-3': cell('跑步 5 公里', 'green', ['运动']), '2026-11-4': cell('论文第三章初稿', 'yellow', ['学习']),
    '2026-11-5': cell('牙医复诊 15:30', 'red', ['重要']), '2026-11-6': cell('读完《置身事内》', 'purple', ['读书']),
    '2026-11-7': cell('岁时新版发布\n修复同步问题', 'orange'), '2026-11-8': cell('全面梳理岁时界面', 'blue', ['重要']),
    '2026-11-10': cell('导师见面', 'red'), '2026-11-12': cell('健身', 'green', ['运动']), '2026-11-15': cell('和朋友吃饭', 'pink'),
    '2026-11-18': cell('交作业', 'red', ['重要']), '2026-11-21': cell('看展', 'purple'), '2026-11-25': cell('体检', 'gray')
  };
  const shot = n => ({ id: 'img_preview' + n, kind: 'image', mime: 'image/png', name: '照片' + n + '.png', size: 1000, width: 4, height: 3 });
  const todoData = { '2026-11-10': [todo('d1', '准备导师见面材料', { important: true, notes: '带上实验数据和下一步计划', images: [shot(1), shot(2)] })], '2026-11-18': [todo('d2', '提交课程作业', { urgent: true })],
    '2026-11-8': [todo('d3', '截图核对界面', { done: true }), todo('d4', '整理使用时间页需求')] };
  const todos = [todo('t1', '读完这周的论文', { important: true }), todo('t2', '整理项目里的零散想法'), todo('t3', '给家里打电话', { urgent: true }),
    todo('t4', '续费云盘', { done: true }), todo('t5', '学习 Rust 第 5 章', { notes: '所有权与借用' })];
  return { routine: { name: 'Daily Routine', data, todoData, todos },
    study: { name: '学习计划', data: { '2026-11-3': cell('线代复习', 'blue'), '2026-11-9': cell('期中考试', 'red', ['重要']) }, todoData: {}, todos: [todo('s1', '背单词 50 个')] },
    old: { name: '旧日历', archived: true, data: {}, todoData: {}, todos: [] } };
}
// ---------- 日记 ----------
function diaryDoc(tables) {
  const doc = Model.docFromLegacy(tables, TAGS, NOW - 86400000 * 30);
  Model.saveDiaryCategory(doc, { id: 'daily', name: L('日常', 'Daily'), color: 'green' }); Model.saveDiaryCategory(doc, { id: 'read', name: L('读书', 'Reading'), color: 'purple' });
  Model.saveDiaryCategory(doc, { id: 'work', name: L('工作', 'Work'), color: 'blue' });
  const entries = showcase ? showcaseEntries() : [
    ['e1', '2026-11-8', '把岁时从头到尾看了一遍', '今天把整个项目梳理了一遍。日历、日记、备忘录、待办和使用时间放在一起，用起来比几个软件来回切换顺手得多。\n\n使用时间页信息有点多，想让它更直观一点。', 'work', ['项目'], '专注', 21],
    ['e2', '2026-11-7', '雨后的傍晚', '傍晚的风有点凉，路灯刚亮。去楼下买了杯热可可，坐在长椅上看了会儿人来人往。', 'daily', ['散步'], '平静', 19],
    ['e3', '2026-11-6', '读《置身事内》', '这本书把地方财政讲得很清楚。印象最深的是土地财政那一章，以前只知道结论，现在总算明白来龙去脉。', 'read', ['读书笔记'], '收获', 23],
    ['e4', '2026-11-4', '论文卡住了', '第三章的实验结果和预期不一致，换了三种参数都不行。明天去问问师兄。', 'work', ['论文'], '焦虑', 22],
    ['e5', '2026-11-2', '组会', '汇报比想象中顺利，老师提了两个改进方向。', 'work', [], '轻松', 12],
    ['e6', '2026-10-30', '第一场秋雨', '早上醒来发现下雨了。', 'daily', [], '', 8],
    ['e7', '2025-11-8', '去年的今天', '第一次去爬山，腿酸了两天。', 'daily', ['运动'], '开心', 18],
    // Markdown 日记：阅读页里要渲染出标题、列表、引用和任务清单。
    ['e8', '2026-11-5', '读书笔记：土地财政', '## 三个问题\n\n1. 钱从哪里来\n2. 花到哪里去\n3. **谁来还**\n\n> 以前只知道结论，现在明白来龙去脉。\n\n- [x] 读完第三章\n- [ ] 整理笔记', 'read', ['读书笔记'], '', 20]
  ];
  for (const [id, date, title, content, category, tags, mood, hour] of entries) {
    const [y, m, d] = date.split('-').map(Number), now = new Date(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(hour).padStart(2, '0')}:20:00+08:00`).getTime();
    const details = Native.createDetails({ now, timeZone: TZ, device: { name: 'MacBook Air' }, location: id === 'e2' ? { address: L('杭州市西湖区', 'West Lake, Hangzhou'), lat: 30.25, lon: 120.15 } : undefined, weather: id === 'e2' ? { summary: L('小雨 14℃', 'Light rain 14℃') } : undefined });
    if (id === 'e1') details.pinnedAt = now;
    if (id === 'e8') details.format = 'markdown';
    // 阅读页里要能看到天气和地点。
    if (id === 'e2') { details.location = { ...details.location, address: L('杭州市西湖区', 'West Lake, Hangzhou') }; details.weather = { ...details.weather, condition: L('小雨', 'Light rain'), temperature: '14℃' }; }
    Model.saveDiaryEntry(doc, { id, date: `${y}-${m}-${d}`, title, content, category, tags, mood, images: [], details });
  }
  return doc;
}
// ---------- 备忘录 ----------
const MEMOS = showcase ? showcaseMemos() : [
  { title: '常用命令', body: 'npm run test\npython3 tools/release.py\nadb -s emulator-5580 shell', category: '开发', tags: ['命令', '开发工具'], pinned: true, format: 'plain' },
  { title: '想读的书', body: '- 置身事内\n- 人类简史\n- 思考，快与慢', category: '读书', tags: ['书单'], format: 'markdown' },
  { title: '旅行清单', body: '身份证、充电器、雨伞、常用药', category: '生活', tags: ['出行', '清单'] },
  { title: '岁时改进想法', body: '使用时间页更清楚；日记列表卡片更紧凑；手机折叠屏展开时双栏。', category: '开发', tags: ['想法', '开发工具'] },
  { title: '周末菜单', body: '番茄炒蛋、清炒时蔬、紫菜蛋花汤', category: '生活', tags: ['清单'] },
  // 没有标题、首行很长：检查列表和“当天备忘录”卡片的截断。
  { title: '', body: '这是一条没有标题而且第一行特别长的备忘录用来检查窄屏上会不会把卡片撑出屏幕之外，后面还有很多很多字。\n    第二行带缩进\n第三行', category: '', tags: [] }
];
// ---------- 使用时间 ----------
const MAC_APPS = [['Google Chrome', 'com.google.Chrome', 0.56, ['GitHub · Suishi', 'Bilibili · 首页', 'Google 搜索 · 折叠屏 适配', '知乎 · 推荐']],
  ['岁时', 'com.calendar.desktop.mac', 0.12, ['岁时']], ['Notion', 'notion.id', 0.09, ['周计划', '读书笔记']], ['Figma', 'com.figma.Desktop', 0.06, ['界面草图']],
  ['WeChat', 'com.tencent.xinWeChat', 0.06, ['微信']], ['Clash Verge', 'io.github.clash-verge-rev', 0.03, ['Clash Verge']], ['Notes', 'com.apple.Notes', 0.03, ['备忘录']],
  ['网易有道翻译', 'com.youdao.YoudaoDict', 0.03, ['有道翻译']], ['QQ', 'com.tencent.qq', 0.02, ['QQ']]];
const PHONE_APPS = [['微信', 'com.tencent.mm', 0.35], ['哔哩哔哩', 'tv.danmaku.bili', 0.2], ['小红书', 'com.xingin.xhs', 0.15], ['岁时', 'com.mycalendar.sync', 0.08], ['浏览器', 'com.vivo.browser', 0.12], ['相机', 'com.android.camera', 0.04], ['设置', 'com.android.settings', 0.06]];
function usageSegments(device, day, plan, apps, platform) {
  const random = rng(day.split('-').join('') * 7 + device.length), rows = [];
  const pick = () => { let x = random(), acc = 0; for (const app of apps) { acc += app[2]; if (x <= acc) return app; } return apps[0]; };
  for (const [from, to, kind] of plan) {
    let cursor = at(day, ...from), end = Math.min(at(day, ...to), NOW);
    // 'locked~'：锁屏期间零星拿起手机看一眼（几秒到一分多钟），用来看点阵里的浅色点。
    if (kind.endsWith('~')) {
      const state = kind.slice(0, -1);
      while (cursor < end) {
        const gap = Math.min(end - cursor, (12 + random() * 45) * 60000); rows.push({ start: cursor, end: cursor + gap, state, platform, timeZone: TZ }); cursor += gap;
        if (cursor >= end) break;
        const app = pick(), blip = Math.min(end - cursor, (6 + random() * 90) * 1000); rows.push({ start: cursor, end: cursor + blip, state: 'active', appName: app[0], bundleId: app[1], platform, timeZone: TZ }); cursor += blip;
      }
      continue;
    }
    if (kind !== 'active') { if (cursor < end) rows.push({ start: cursor, end, state: kind, platform, timeZone: TZ }); continue; }
    while (cursor < end) {
      if (random() < 0.08) { const span = Math.min(end - cursor, (3 + random() * 6) * 60000); rows.push({ start: cursor, end: cursor + span, state: 'idle', appName: pick()[0], platform, timeZone: TZ }); cursor += span; continue; }
      const app = pick(), span = Math.min(end - cursor, (0.5 + random() ** 2 * 28) * 60000), titles = app[3] || [];
      rows.push({ start: cursor, end: cursor + span, state: 'active', appName: app[0], bundleId: app[1], title: titles.length ? titles[Math.floor(random() * titles.length)] : undefined, platform, timeZone: TZ });
      cursor += span;
    }
  }
  return rows.map((row, index) => ({ ...row, id: `${device}-${row.start}-${index}`, deviceId: device }));
}
const MAC_PLAN = [[[0, 0], [1, 20], 'active'], [[1, 20], [1, 30], 'locked'], [[1, 30], [13, 15], 'sleep'], [[13, 15], [13, 40], 'active'], [[13, 40], [14, 0], 'display_off'],
  [[14, 0], [18, 10], 'active'], [[18, 10], [19, 0], 'locked'], [[19, 0], [22, 30], 'active']];
const PHONE_PLAN = [[[0, 0], [0, 40], 'active'], [[0, 40], [8, 10], 'display_off'], [[8, 10], [8, 40], 'active'], [[8, 40], [12, 0], 'locked~'], [[12, 0], [12, 50], 'active'],
  [[12, 50], [18, 15], 'locked~'], [[18, 15], [18, 45], 'active'], [[18, 45], [22, 30], 'locked~']];
function usageData() {
  const macApps = showcase ? SHOWCASE_MAC_APPS() : MAC_APPS, phoneApps = showcase ? SHOWCASE_PHONE_APPS() : PHONE_APPS;
  const devices = [{ id: 'mac-preview', name: showcase ? 'MacBook Air' : 'MacBook Air (15-inch, M4, 2025) · Apple M4', platform: 'darwin', timeZone: TZ },
    { id: 'android-preview', name: PHONE_NAME, platform: 'android', timeZone: TZ }, { id: 'win-preview', name: L('书房台式机', 'Desk PC') + ' · Windows', platform: 'win32', timeZone: TZ }];
  const days = {};
  for (let offset = 0; offset < (showcase ? 16 : 8); offset++) {
    const day = new Date(NOW - offset * 86400000 + 8 * 3600000).toISOString().slice(0, 10);
    days[`mac-preview|${day}`] = usageSegments('mac-preview', day, showcase ? showcasePlan(day, 'mac') : MAC_PLAN, macApps, 'darwin');
    days[`android-preview|${day}`] = usageSegments('android-preview', day, showcase ? showcasePlan(day, 'phone') : PHONE_PLAN, phoneApps, 'android');
    days[`win-preview|${day}`] = offset % 2 ? usageSegments('win-preview', day, [[[20, 0], [22, 0], 'active']], macApps.slice(0, 5), 'win32') : [];
  }
  return { devices, days };
}

// 合成上传统计：上个周期留下的过时记录（fresh=false）或本周期内的提示与网页读数（fresh=true）。
function trafficReport(fresh) {
  const SOURCES = ['calendar', 'memo', 'usage', 'media', 'widget', 'other'];
  const tally = () => ({ bytes: 0, requests: 0, sources: Object.fromEntries(SOURCES.map(key => [key, { bytes: 0, requests: 0 }])) });
  const totals = tally(), days = {};
  const add = (day, source, bytes, requests) => { days[day] ||= tally(); for (const row of [days[day], totals]) { row.bytes += bytes; row.requests += requests; row.sources[source].bytes += bytes; row.sources[source].requests += requests; } };
  add('2026-10-09', 'calendar', 48000, 6); add('2026-10-10', 'memo', 21000, 3);
  for (const [day, mb] of [['2026-11-03', 4.6], ['2026-11-04', 3.8], ['2026-11-05', 5.2], ['2026-11-06', 6.4], ['2026-11-07', 2.9], ['2026-11-08', 3.3]]) {
    const total = Math.round(mb * 1048576); add(day, 'usage', Math.round(total * 0.88), 480); add(day, 'memo', Math.round(total * 0.06), 40); add(day, 'calendar', Math.round(total * 0.04), 60);
  }
  add('2026-11-06', 'media', 820000, 3);
  const at = (day, clock) => new Date(`${day}T${clock}:00+08:00`).getTime();
  const account = { plan: 'free', planTentative: false, planSource: 'manual-account', planObservedAt: at('2026-10-11', '19:07'),
    displaySnapshot: { uploadUsed: '0.98 GB', uploadLimit: '1.00 GB', uploadRemaining: '20.5 MB', downloadUsed: '2.10 GB', downloadLimit: '3.00 GB', downloadRemaining: '0.90 GB', source: 'account-screenshot', observedAt: at('2026-10-10', '16:50'), observedDate: '2026-10-10', resetInDays: 23, estimatedResetDate: '2026-11-02' },
    remainingBytes: 2048, requiredBytes: 50000, capturedAt: at('2026-11-02', '23:30'), observedAt: at('2026-11-02', '23:30'), source: 'server-403', serverTimeKnown: true };
  if (fresh) Object.assign(account, { remainingBytes: 1258291, requiredBytes: 2097152, capturedAt: at('2026-11-08', '21:10'), observedAt: at('2026-11-08', '21:10'),
    uploadUsedBytes: 860 * 1048576, uploadUsedSource: 'manual-account', uploadUsedObservedAt: at('2026-11-08', '20:00'), downloadUsedBytes: 1434 * 1048576, downloadUsedSource: 'manual-account', downloadUsedObservedAt: at('2026-11-08', '20:00') });
  return { version: 1, scope: 'preview', startedAt: at('2026-10-09', '19:02'), updatedAt: at('2026-11-08', '22:00'), totals, days, account, trackingError: null };
}

// ---------- 页面注入 ----------
function desktopInit(seed) {
  const store = window.localStorage;
  if (!store.getItem('calendarTables')) {
    store.setItem('calendarTables', JSON.stringify(seed.tables)); store.setItem('currentTableId', 'routine'); store.setItem('customTags', JSON.stringify(seed.tags));
    store.setItem('syncDoc', JSON.stringify(seed.doc)); store.setItem('chronicleTheme', seed.theme); store.setItem('globalFontSize', '13');
  }
  const usage = seed.usage, memoFiles = new Map();
  window.__preview = { memoFiles };
  const sendSync = channel => ({ 'get-data-dir': '', 'get-app-path': '', 'get-cloud-sync-enabled': true, 'get-window-opacity': 1, 'get-work-area-height': 960,
    'get-window-size': { height: 900, min: 480, max: 1200, mode: 'auto', width: 1200, widthMode: 'auto', minWidth: 600, maxWidth: 1800 },
    'get-window-mode': { mode: seed.windowMode, platform: seed.windowPlatform },
    'get-app-info': { name: 'Chronicle', version: seed.version, platform: 'darwin' } })[channel] ?? null;
  const usageStatus = { enabled: true, captureSupported: true, platform: 'darwin', titlePermission: seed.showcase ? 'granted' : 'denied', captureState: 'running', settings: { enabled: true, recordApplications: true, recordTitles: true, syncEnabled: true, idleThresholdSeconds: 180 }, sync: { status: 'ok', lastSyncedAt: seed.now - 90000 } };
  async function memo(method, args) {
    const service = await window.__previewMemoService();
    if (method === 'exportDocument') return { status: 'canceled' };
    if (method === 'importBackup') return { status: 'canceled' };
    return service[method](args);
  }
  const invoke = async (channel, value) => {
    if (channel === 'usage-devices') return usage.devices;
    if (channel === 'usage-status' || channel === 'usage-get-settings') return { ...usageStatus, ...usageStatus.settings };
    if (channel === 'usage-query') { const device = usage.devices.find(item => item.id === value.deviceId) || usage.devices[0]; return { segments: usage.days[device.id + '|' + value.date] || [], timeZone: device.timeZone, platform: device.platform }; }
    if (channel === 'usage-icons') return { icons: {} };
    if (channel === 'usage-sync-now') return {};
    if (channel.startsWith('memo-')) return memo(channel.slice(5), value);
    if (channel === 'desktop-sync-get-settings') return { enabled: true, baseUrl: seed.syncServer || 'https://dav.jianguoyun.com/dav/', folder: 'CalendarSync', username: 'preview@example.invalid', hasPassword: true, syncPreset: 'balanced' };
    if (channel === 'journal-get-reminder') return { enabled: true, time: '21:30', message: '给今天留下一段记录。' };
    if (channel === 'journal-capabilities') return { location: false, weather: true, reminder: true, authentication: true };
    if (channel === 'journal-device-info') return { name: 'MacBook Air', model: 'Mac16,13' };
    if (channel.startsWith('traffic-')) return window.__previewTraffic || seed.traffic;
    return {};
  };
  const ipcRenderer = { sendSync, invoke, send() {}, on() {}, removeListener() {}, once() {} };
  const nofs = { existsSync: () => false, mkdirSync() {}, readFileSync() { throw Error('preview: no fs'); }, writeFileSync() { throw Error('preview: no fs'); }, readdirSync: () => [], unlinkSync() {}, renameSync() {} };
  window.require = name => { if (name === 'electron') return { ipcRenderer }; if (name === 'fs') return nofs; if (name === 'path') return { join: (...v) => v.join('/'), basename: v => String(v).split('/').pop() }; throw Error('preview require ' + name); };
}
function mobileInit(seed) {
  const store = window.localStorage;
  if (!store.getItem('legacyData')) {
    store.setItem('legacyData', JSON.stringify({ tables: seed.tables, customTags: seed.tags })); store.setItem('currentTableId', 'routine');
    store.setItem('syncDoc', JSON.stringify(seed.doc));
    // 预览不开启同步（不联网）；--sync-server 时填上合成账号，看其他 WebDAV 服务下的表单与概览。
    store.setItem('syncConfig', JSON.stringify(seed.syncServer ? { enabled: false, baseUrl: seed.syncServer, folder: 'CalendarSync', username: 'preview@example.invalid', password: 'preview-only' } : { enabled: false, username: '', password: '' }));
    store.setItem('chronicleTheme', seed.theme); store.setItem('chronicle.autoContext', 'prompt');
  }
  window.Capacitor = { isNativePlatform: () => false, Plugins: {
    JournalContext: { async getDevice() { return { name: seed.phone, platform: 'Android', osVersion: '15', appVersion: seed.version }; }, async locate() { return { status: 'denied' }; },
      async getPreferences() { return { privacyLock: false, reminderEnabled: true, reminderHour: 21, reminderMinute: 30 }; }, async authenticate() { return { status: 'ok' }; },
      async setPrivacyLock() { return { status: 'ok' }; }, async setReminder() { return { status: 'ok' }; }, async saveDocument() { return { status: 'ok' }; }, async requestMicrophone() { return { status: 'denied' }; }, async openMap() { return { status: 'ok' }; } },
    App: { addListener() { return Promise.resolve({ remove() {} }); } } } };
  const usage = seed.usage;
  window.__previewUsage = { native: true, async devices() { return usage.devices; },
    async status() { return { enabled: true, captureSupported: true, platform: 'android', permission: 'granted', captureState: 'running', settings: { enabled: true, recordApplications: true, recordScreenState: true, syncEnabled: true }, sync: { status: 'ok', lastSyncedAt: seed.now - 60000 } }; },
    async query(value) { const device = usage.devices.find(item => item.id === value.deviceId) || usage.devices[1]; return { segments: usage.days[device.id + '|' + value.date] || [], timeZone: device.timeZone, platform: device.platform }; },
    async icons() { return { icons: {} }; }, async syncNow() { return {}; }, async setSettings(value) { return value; }, async openUsageAccessSettings() {} };
}

async function seedMemos(page) {
  await page.evaluate(async memos => {
    const service = window.__previewMemoService ? await window.__previewMemoService() : window.ChronicleMemoAdapter;
    if ((await service.list({})).length) return;
    for (const memo of memos) await service.save(memo);
  }, MEMOS);
}

// 合成图片与带图备忘录（预览用）：附件库返回画布生成的图片。
const MEMO_IMAGE_SETUP = async ({ platform }) => {
  const paint = (w, h, color, label) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h); g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(w * .08, h * .62, w * .84, h * .12); g.fillStyle = '#333'; g.font = Math.round(h / 9) + 'px sans-serif'; g.fillText(label, w * .1, h * .4); return c.toDataURL(); };
  const images = { ['img_' + 'a'.repeat(64)]: paint(1200, 700, '#7fa6c7', '合成截图 1'), ['img_' + 'b'.repeat(64)]: paint(600, 800, '#c9a27a', '合成照片 2') };
  const fake = { async addImage() { throw new Error('preview'); }, async metadataFor(id) { return images[id] ? { id, kind: 'image', mime: 'image/png', name: id, size: 1 } : null; }, async urlForAttachment(meta) { return images[meta.id] || ''; } };
  // 记下真正的附件库：之后的带图日记页（DIARY_IMAGE_SETUP）要换回去，否则它存图时会拿到这个只读的替身。
  if (platform === 'desktop') { window.__realGetDiaryMedia = window.__realGetDiaryMedia || window.getDiaryMedia; window.getDiaryMedia = () => fake; }
  else { window.__realMobileGetMedia = window.__realMobileGetMedia || window.MobileDiary.getMedia; window.MobileDiary.getMedia = () => fake; }
  const t = id => '![图片](chronicle-asset:' + id + ')';
  const service = window.__previewMemoService ? await window.__previewMemoService() : window.ChronicleMemoAdapter;
  if (!(await service.list({})).some(n => n.title === '读书笔记（带图）')) await service.save({ title: '读书笔记（带图）', body: '今天读到一段很有意思的话，先截个图：\n' + t('img_' + 'a'.repeat(64)) + '\n下面是书的封面，还有一些零散的想法。\n' + t('img_' + 'b'.repeat(64)) + '\n第一，作者的论证顺序很清楚。\n第二，例子都来自日常生活。', format: 'plain', category: '读书', tags: [] });
};
// 合成的带图日记（预览用）：图片真的存进附件库（内存），正文里两张图与文字交错，列表卡片下方各出现一次。
// 备忘录先看后改：预览里回到列表（手机整屏页逐层返回），以及“打开某一条后进入编辑”。
const MEMO_TO_LIST = async () => { const ws = window.MobileMemoWorkspace || window.ChronicleMemoWorkspace; for (let i = 0; i < 3 && ws?.mode?.() !== 'list'; i++) await ws.back?.(); };
const MEMO_EDIT = async () => { await (window.MobileMemoWorkspace || window.ChronicleMemoWorkspace).edit(); };
const DIARY_IMAGE_SETUP = async ({ platform }) => {
  if (platform === 'desktop' && window.__realGetDiaryMedia) window.getDiaryMedia = window.__realGetDiaryMedia;
  if (platform !== 'desktop' && window.__realMobileGetMedia) window.MobileDiary.getMedia = window.__realMobileGetMedia;
  if (platform === 'desktop' && !window.__previewDiaryMedia) {
    window.__previewDiaryMedia = true; const files = new Map(), urls = new Map(); diaryMedia = null;
    window.createDesktopMediaStore = () => CalendarMediaStore.create({ autoFlush: false, storage: { has: async n => files.has(n), write: async (n, b) => files.set(n, new Uint8Array(b)), readBase64: async n => files.has(n) ? CalendarMediaStore.bytesToBase64(files.get(n)) : null, url: async (n, mime) => { if (!urls.has(n)) urls.set(n, URL.createObjectURL(new Blob([files.get(n)], { type: mime || 'image/png' }))); return urls.get(n); }, list: async () => [...files.keys()], remove: async n => files.delete(n) } });
  }
  const media = platform === 'desktop' ? getDiaryMedia() : MobileDiary.getMedia(), doc = platform === 'desktop' ? loadDiaryDoc() : MobileDiary.getDoc();
  if (doc.diary.entries['preview-images']) return;
  const paint = (w, h, color, label) => new Promise(resolve => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h); g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(w * .08, h * .62, w * .84, h * .12); g.fillStyle = '#333'; g.font = Math.round(h / 9) + 'px sans-serif'; g.fillText(label, w * .1, h * .4); c.toBlob(resolve, 'image/png'); });
  const a = await media.addImage(new File([await paint(1200, 800, '#8fb3a0', '合成照片 1')], '照片1.png', { type: 'image/png' }));
  const b = await media.addImage(new File([await paint(700, 900, '#c9a27a', '合成照片 2')], '照片2.png', { type: 'image/png' }));
  const t = id => '![](chronicle-asset:' + id + ')';
  CalendarSyncModel.saveDiaryEntry(doc, { id: 'preview-images', date: '2026-11-8', title: '首战托福', content: '口语大败而归，回来路上拍了两张照片。\n' + t(a.id) + '\n下次准备得更充分一点。\n' + t(b.id) + '\n明天继续练听力。', images: [a.id, b.id], attachments: [a, b], tags: [], category: '' });
  if (platform === 'desktop') saveDiaryDoc(); else MobileDiary.persist();
};
// 图片编辑：在带图日记的编辑页里点第一张图片上的“编辑图片”，把裁剪框右下角往里拖一段；截图时编辑器保持打开。
async function openImageEditor(page) {
  const figure = page.locator('#diaryFlow .memo-flow-image').first();
  await figure.scrollIntoViewIfNeeded(); await figure.hover().catch(() => {});
  await figure.locator('.memo-flow-edit').click({ force: true });
  await page.waitForSelector('dialog.image-editor[open] .image-editor-view:not([hidden])');
  const box = await page.locator('.image-editor-crop').boundingBox();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height - 1); await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.74, box.y + box.height * 0.78, { steps: 4 }); await page.mouse.up();
}
// 找到当前可见的最大滚动区域，向下滚动一屏；reset 时滚回顶部。返回是否还有更多内容。
async function scrollDown(page, reset = false) {
  return page.evaluate(reset => {
    const candidates = [...document.querySelectorAll('*')].filter(node => node.scrollHeight > node.clientHeight + 40 && node.clientHeight > 200 && /(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.getClientRects().length);
    // 打开的设置面板优先，避免滚到它后面的日历。
    const open = candidates.filter(node => node.closest('.menu-dropdown.show, #settingsMask.show'));
    const target = (open.length ? open : candidates).sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];
    if (!target) return false;
    if (reset) { target.scrollTop = 0; return false; }
    if (target.scrollTop + target.clientHeight >= target.scrollHeight - 4) return false;
    target.scrollTop += target.clientHeight * 0.85; return true;
  }, reset);
}
// 时间轴“按周一页”的柱子和可收起的卡片（scope：桌面 #usageWorkspace，手机 #paneUsage）：
//   usage-week       把“今天”临时调到周四——一周从周日排到周六，周五、周六是还没到的空格（这一周的周日是 11 月 1 日，标注写成 11/1）；
//   usage-week-prev  点“上一周”（整周都过完了，没有“今天”）；
//   usage-folded     把概览和时段明细收起，看标题旁的摘要。
// 截图之后由 usageWeekCleanup 还原（时钟、日期、展开状态），不影响后面的页面。
const USAGE_WEEK_PAGES = ['usage-week', 'usage-week-prev', 'usage-folded'];
let usageWeekCleanup = null;
async function usageWeekPage(page, pageName, scope) {
  const idle = () => page.waitForFunction(() => !document.querySelector('[aria-busy=true]'));
  const refresh = async () => { await page.evaluate(() => (window.ChronicleUsageWorkspace || window.MobileUsageWorkspace).refresh()); await idle(); };
  await settle(page); await idle();
  if (pageName === 'usage-week') {
    await page.clock.setFixedTime(new Date(NOW - 3 * 86400000)); await refresh();
    usageWeekCleanup = async () => { await page.clock.setFixedTime(new Date(NOW)); await refresh(); };
  } else if (pageName === 'usage-week-prev') {
    // 在页面里直接点（不移动鼠标、不滚动页面），截图里不留指向效果。
    await page.evaluate(scope => document.querySelector(scope + ' .ut-week-prev').click(), scope); await idle();
    if (showcase) { await page.evaluate(scope => document.querySelectorAll(scope + ' .ut-week-day')[3].click(), scope); await idle(); }
    usageWeekCleanup = async () => { await page.evaluate(scope => { const input = document.querySelector(scope + ' .ut-date-input'); input.value = input.max; input.dispatchEvent(new Event('change')); }, scope); await idle(); };
  } else {
    // 把还展开着的“活跃使用”“使用热力图”“全天时间轴”收起来（手机上热力图默认展开、全天时间轴默认收起）；截完再点回去。
    await page.evaluate(scope => { const clicked = []; document.querySelectorAll(scope + ' :is(.ut-summary, .ut-dots, .ut-detail) .ut-fold-toggle[aria-expanded="true"]').forEach(node => { node.click(); clicked.push(node); }); window.__previewFolded = clicked; }, scope);
    usageWeekCleanup = () => page.evaluate(() => { (window.__previewFolded || []).forEach(node => node.click()); window.__previewFolded = null; });
  }
}
// 只等有限次数的动画；循环动画（状态呼吸点等）永远不会结束，最多等 1.5 秒。
async function settle(page) {
  await page.evaluate(() => Promise.race([Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming?.().iterations !== Infinity).map(a => a.finished)), new Promise(resolve => setTimeout(resolve, 1500))]));
  await page.waitForTimeout(350);
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const tables = calendarTables(), seedBase = { tables, doc: diaryDoc(tables), usage: usageData(), traffic: trafficReport(false), now: NOW, version, syncServer, tags: TAGS, phone: PHONE_NAME, showcase, windowMode, windowPlatform };
  const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--disable-background-networking'] });
  const shots = [], problems = [];
  try {
    for (const theme of themes) {
      if (platforms.includes('desktop')) for (const [sizeName, width, height] of DESKTOP_SIZES) {
        if (sizesWanted && !sizesWanted.includes(sizeName)) continue;
        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: TZ, locale: lang === 'en' ? 'en-US' : 'zh-CN', serviceWorkers: 'block' });
        await context.route('**/*', route => {
          const url = new URL(route.request().url()), rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname).slice(1), file = path.resolve(root, rel);
          if (url.origin !== 'https://chronicle.preview' || !file.startsWith(root + path.sep) || !/^(index\.html|(styles|scripts|shared|vendor|assets)\/)/.test(rel) || !fs.existsSync(file)) return route.abort();
          const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : file.endsWith('.png') ? 'image/png' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
          return route.fulfill({ body: fs.readFileSync(file), contentType: type });
        });
        const page = await context.newPage(); page.on('pageerror', error => problems.push(`desktop ${sizeName}: ${error.message}`));
        await page.clock.setFixedTime(new Date(NOW));
        await page.addInitScript(desktopInit, { ...seedBase, theme });
        if (lang !== 'zh') await page.addInitScript(setLanguage, lang);
        await page.goto('https://chronicle.preview/');
        await page.waitForFunction(() => typeof window.switchWorkspace === 'function' && window.ChronicleTheme);
        // 备忘录服务在主进程运行；预览中用同一套共享模块和内存文件。
        for (const file of ['sync-blob-cache.js', 'memo-model.js', 'memo-store.js', 'memo-service.js']) await page.addScriptTag({ url: `https://chronicle.preview/shared/${file}` });
        await page.evaluate(() => {
          let service; const files = window.__preview.memoFiles;
          const fileStore = { read: async name => files.get(name) ?? null, write: async (name, data) => { files.set(name, data); }, list: async () => [...files.keys()], remove: async name => { files.delete(name); } };
          const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), v => v.toString(16).padStart(2, '0')).join('');
          const Sync = { create: () => ({ markDirty() {}, getStatus: () => ({ status: 'ok', lastSyncedAt: Date.now() - 120000 }), syncNow: async () => ({ status: 'ok' }), start() {}, stop() {}, refresh: async () => ({}) }) };
          window.__previewMemoService = async () => { if (!service) { const store = ChronicleMemoStore.create({ Model: ChronicleMemoModel, files: fileStore, hash, randomId: () => crypto.randomUUID() }); service = ChronicleMemoService.create({ Model: ChronicleMemoModel, store, Sync, autoStart: false, getConfig: () => ({ enabled: false }), transport: () => Promise.reject(new Error('preview')) }); await service.start(); } return service; };
        });
        await seedMemos(page);
        // 正式版由 sync-desktop.js 读同步设置后告诉概览；预览没有数据文件夹，这里按 --sync-server 补上同样的一步。
        if (syncServer) await page.evaluate(server => window.ChronicleTrafficSettings?.configure({ enabled: true, baseUrl: server, username: 'preview@example.invalid' }), syncServer);
        for (const tab of ['tools', 'appearance', 'record', 'privacy', 'data', 'sync']) {
          if (!pagesWanted?.includes('settings')) break;
          await page.evaluate(name => { switchWorkspace('calendar'); if (!document.getElementById('menuDropdown')?.classList.contains('show')) window.toggleMenu?.(); window.selectMenuTab?.(name); }, tab);
          if (tab === 'sync' && openSyncConnection) await page.evaluate(() => { const fold = document.getElementById('syncConnectionFold'); if (fold) fold.open = true; });
          await settle(page);
          const file = path.join(out, `desktop-settings-${tab}-${sizeName}-${theme}${langSuffix}.png`);
          await page.screenshot({ path: file, animations: 'disabled' }); shots.push(path.relative(root, file));
          if (await scrollDown(page)) { await settle(page); const more = file.replace(/\.png$/, '-2.png'); await page.screenshot({ path: more, animations: 'disabled' }); shots.push(path.relative(root, more)); await scrollDown(page, true); }
        }
        if (pagesWanted?.includes('settings')) await page.evaluate(() => window.closeMenu?.());
        for (const pageName of DESKTOP_PAGES) {
          if (pagesWanted && !pagesWanted.includes(pageName)) continue;
          await page.evaluate(() => { window.ChronicleImageEditor?.close?.(); window.ChronicleContextMenu?.close?.(); document.querySelector('.memo-labels-overlay header button')?.click(); if (typeof closeDiaryReader === 'function') closeDiaryReader(); window.ChronicleCalendarDesktop?.closeReader(); window.ChronicleCalendarDesktop?.clearSearch(); });
          // 日记阅读页：点开日记先看排版好的内容（e2 纯文本，e8 Markdown）。
          if (pageName.startsWith('diary-search')) { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); switchWorkspace('journal'); if (document.getElementById('diaryEditorOverlay')?.style.display === 'flex') closeDiaryEditor(); const input = document.getElementById('diarySearch'); input.value = '岁时'; onDiarySearchInput(); }); }
          // 日历：点写了内容的格子先看展示页；月份旁边的搜索框，结果占月历的位置，点一条结果也是先看展示页（多一个“跳到这一天”）。
          else if (pageName === 'calendar-reader') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); document.body.classList.remove('window-height-manual'); document.querySelectorAll('.overlay').forEach(node => { if (node.style) node.style.display = 'none'; }); return switchWorkspace('calendar'); }); await settle(page); await page.locator('#daysContainer [data-date="2026-11-8"] .day-number').click(); await page.waitForSelector('.calendar-reader.show'); }
          else if (pageName.startsWith('calendar-search')) { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); document.body.classList.remove('window-height-manual'); document.querySelectorAll('.overlay').forEach(node => { if (node.style) node.style.display = 'none'; }); return switchWorkspace('calendar'); }); await settle(page); await page.evaluate(() => { const input = document.getElementById('calendarSearchInput'); input.value = '岁时'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForSelector('#calendarSearchResults .calendar-search-hit', { timeout: 5000 }); if (pageName.endsWith('reader')) { await page.locator('#calendarSearchResults .calendar-search-hit').last().click(); await page.waitForSelector('.calendar-reader.show'); } }
          else if (pageName.startsWith('diary-reader')) { await page.evaluate(id => { if (document.getElementById('diarySearch')?.value) { document.getElementById('diarySearch').value = ''; onDiarySearchInput(); } document.getElementById('menuDropdown')?.classList.remove('show'); switchWorkspace('journal'); if (document.getElementById('diaryEditorOverlay')?.style.display === 'flex') closeDiaryEditor(); openDiaryEntry(id); }, pageName.endsWith('md') ? 'e8' : 'e2'); }
          else
          if (pageName.startsWith('sync-traffic')) { await page.evaluate(fresh => { window.__previewTraffic = fresh; switchWorkspace('calendar'); if (!document.getElementById('menuDropdown')?.classList.contains('show')) window.toggleMenu?.(); window.selectMenuTab?.('sync'); }, pageName.endsWith('fresh') ? trafficReport(true) : null); await settle(page); await page.evaluate(async () => { window.ChronicleTrafficSettings?.configure?.({ baseUrl: 'https://dav.jianguoyun.com/dav', username: 'preview@example.invalid', enabled: true }); const fold = document.getElementById('syncTrafficFold'); if (fold) fold.open = true; await window.ChronicleTrafficSettings?.render?.(); document.getElementById('syncOverview')?.scrollIntoView({ block: 'start' }); }); }
          else if (pageName === 'diary-image' || pageName === 'journal-image' || pageName === 'image-editor') { await page.evaluate(DIARY_IMAGE_SETUP, { platform: 'desktop' }); await page.evaluate(name => { document.getElementById('menuDropdown')?.classList.remove('show'); document.querySelectorAll('.overlay').forEach(node => { if (node.style) node.style.display = 'none'; }); if (getComputedStyle(document.getElementById('diaryEditorOverlay')).display !== 'none') closeDiaryEditor(); switchWorkspace('journal'); window.ChronicleJournalDesktop?.setView?.('list'); renderDiaryList(); if (name !== 'journal-image') openDiaryEditor('preview-images'); else document.querySelector('#diaryList .diary-card')?.scrollIntoView({ block: 'start' }); }, pageName); if (pageName !== 'journal-image') await page.waitForSelector('#diaryFlow .memo-flow-image img[src]'); else await page.waitForSelector('#diaryList .diary-card-images img[src]'); if (pageName === 'image-editor') await openImageEditor(page); }
          else if (pageName === 'memo-image') { await page.evaluate(MEMO_IMAGE_SETUP, { platform: 'desktop' }); await page.evaluate(async () => { document.getElementById('menuDropdown')?.classList.remove('show'); await switchWorkspace('memos'); await window.ChronicleMemoWorkspace?.refresh?.(); }); await settle(page); await page.locator('#memoWorkspace .memo-note-card', { hasText: '读书笔记（带图）' }).click(); await settle(page); await page.evaluate(MEMO_EDIT); await page.waitForSelector('#memoWorkspace .memo-flow-image img[src]'); }
          else if (pageName.startsWith('memo-reader')) { if (pageName === 'memo-reader') await page.evaluate(MEMO_IMAGE_SETUP, { platform: 'desktop' }); await page.evaluate(async () => { document.getElementById('menuDropdown')?.classList.remove('show'); await switchWorkspace('memos'); await window.ChronicleMemoWorkspace?.refresh?.(); }); await settle(page); await page.evaluate(MEMO_TO_LIST); await settle(page); await page.locator('#memoWorkspace .memo-note-card', { hasText: pageName.endsWith('md') ? '想读的书' : '读书笔记（带图）' }).first().click(); await settle(page); if (pageName === 'memo-reader') await page.waitForSelector('#memoWorkspace .memo-reading img[src]'); }
          // 右键菜单：在对应条目上点右键，截图时菜单保持打开。
          else if (pageName.endsWith('-menu') && pageName !== 'page-menu') {
            const target = { 'calendar-menu': ['calendar', '#daysContainer [data-date="2026-11-8"]'], 'tasks-menu': ['tasks', '.task-workspace-row'], 'journal-menu': ['journal', '#diaryList .diary-card'], 'memo-menu': ['memos', '#memoWorkspace .memo-note-card'] }[pageName];
            await page.evaluate(name => { document.getElementById('menuDropdown')?.classList.remove('show'); document.body.classList.remove('window-height-manual'); window.ChronicleJournalDesktop?.setView?.('list'); return switchWorkspace(name); }, target[0]);
            await settle(page); await page.locator(target[1]).first().click({ button: 'right' });
          }
          // 回收站：先把一篇日记、一条备忘录移入回收站（合成数据）。
          else if (pageName === 'journal-trash') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); const doc = loadDiaryDoc(); if (!CalendarSyncModel.listDiaryEntries(doc, { includeTrashed: true }).some(e => e.details?.trashedAt)) CalendarSyncModel.trashDiaryEntry(doc, 'e6'); saveDiaryDoc(); switchWorkspace('journal'); window.ChronicleJournalDesktop.setView('trash'); }); }
          else if (pageName === 'memo-trash') { await page.evaluate(async () => { document.getElementById('menuDropdown')?.classList.remove('show'); const service = await window.__previewMemoService(); const item = (await service.list({})).find(n => n.title === '周末菜单'); if (item) await service.trash({ id: item.id, baseRevision: item.revision }); await switchWorkspace('memos'); window.ChronicleMemoWorkspace?.refresh?.(); }); await settle(page); await page.evaluate(() => { document.querySelector('#memoWorkspace .memo-view-button').click(); document.querySelectorAll('.chronicle-context-menu [role=menuitemradio]')[3].click(); }); await settle(page); await page.locator('#memoWorkspace .memo-note-card').first().click(); }
          // 分类与标签：筛选菜单、“管理分类和标签”、标签输入框里的候选（合成数据）。
          else if (pageName.startsWith('memo-labels') || pageName === 'memo-tag-suggest') { await page.evaluate(async () => { document.getElementById('menuDropdown')?.classList.remove('show'); await switchWorkspace('memos'); window.ChronicleMemoWorkspace?.refresh?.(); }); await settle(page); await page.locator('#memoWorkspace .memo-note-card', { hasText: '常用命令' }).first().click(); await settle(page); if (pageName === 'memo-tag-suggest') { await page.evaluate(MEMO_EDIT); await page.locator('#memoWorkspace .memo-tag-box input').focus(); } else { await page.locator('#memoWorkspace .memo-label-button').click(); if (pageName === 'memo-labels-manage') { await settle(page); await page.locator('.chronicle-context-menu [role=menuitem]:not(.chronicle-context-cancel)').last().click(); } } }
          else if (pageName === 'menu') { await page.evaluate(() => { switchWorkspace('calendar'); window.ChronicleJournalSettings?.open?.('appearance') || window.toggleMenu?.(); }); }
          else if (pageName === 'calendar-fit') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); document.body.classList.add('window-height-manual'); switchWorkspace('calendar'); }); }
          else if (pageName === 'calendar-todo') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); document.body.classList.remove('window-height-manual'); switchWorkspace('calendar'); const todo = Object.keys(tables).find(id => tables[id].name === '待办'); if (todo) switchTable(todo); }); }
          // 表格管理：菜单 → 通用 → 表格；页面右键菜单。
          else if (pageName === 'menu-tables') { await page.evaluate(() => { switchWorkspace('calendar'); if (!document.getElementById('menuDropdown')?.classList.contains('show')) window.toggleMenu?.(); window.selectMenuTab?.('tools'); }); }
          else if (pageName === 'page-menu') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); return switchWorkspace('calendar'); }); await settle(page); await page.locator('#tableTabs .table-tab').first().click({ button: 'right' }); }
          else if (pageName === 'task-editor') { await page.evaluate(() => { const fakeMedia = { urlForAttachment: async meta => { const c = document.createElement('canvas'); c.width = 120; c.height = 90; const g = c.getContext('2d'); g.fillStyle = meta.id.endsWith('1') ? '#6f9bc4' : '#c99a6b'; g.fillRect(0, 0, 120, 90); g.fillStyle = '#fff'; g.fillRect(20, 50, 80, 12); return c.toDataURL(); } }; window.getDiaryMedia = () => fakeMedia; switchWorkspace('tasks'); openTaskEditor({ tableId: 'routine', dateKey: '2026-11-10', id: 'd1' }); }); }
          else if (pageName === 'day-todo') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); switchWorkspace('calendar'); const todo = Object.keys(tables).find(id => tables[id].name === '待办'); if (todo) switchTable(todo); openEditor(2026, 10, 10); }); }
          else if (pageName === 'journal-date') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); switchWorkspace('journal'); }); await settle(page); await page.locator('.diary-date-day[data-date="2026-11-7"]').first().click(); }
          else if (pageName.startsWith('diary-editor')) { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); switchWorkspace('journal'); if (!document.getElementById('diaryEditorOverlay')?.classList.contains('show')) openDiaryEditor('e1'); }); await settle(page); await page.evaluate(name => { document.querySelectorAll('#diaryEditorOverlay details').forEach(node => { node.open = true; }); const target = document.querySelector({ 'diary-editor-tags': '#journalPrimaryMeta', 'diary-editor-tools': '#journalEditorTools' }[name] || '#diaryTitle'); let box = target?.parentElement; while (box && box.scrollHeight <= box.clientHeight + 4) box = box.parentElement; if (box && target) box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - (name === 'diary-editor-tools' ? 260 : 20); }, pageName); }
          else if (pageName === 'editor') { await page.evaluate(() => { document.getElementById('menuDropdown')?.classList.remove('show'); switchWorkspace('calendar'); }); await settle(page); await page.evaluate(() => openEditor(2026, 10, 8)); await settle(page); await page.evaluate(() => { const fold = document.querySelector('#editOverlay details.calendar-metadata'); if (fold) { fold.open = true; fold.scrollIntoView({ block: 'start' }); } }); }
          // 时间轴的一周柱子与收起的卡片：先切到时间轴页，再由 usageWeekPage 驱动。
          else if (USAGE_WEEK_PAGES.includes(pageName)) { await page.evaluate(() => { document.body.classList.remove('window-height-manual'); document.querySelectorAll('.overlay,.modal').forEach(node => { if (node.style) node.style.display = 'none'; }); document.getElementById('menuDropdown')?.classList.remove('show'); return switchWorkspace('usage'); }); await usageWeekPage(page, pageName, '#usageWorkspace'); }
          else await page.evaluate(name => { document.body.classList.remove('window-height-manual'); document.querySelectorAll('.overlay,.modal').forEach(node => { if (node.style) node.style.display = 'none'; }); document.getElementById('menuDropdown')?.classList.remove('show'); return switchWorkspace(name); }, pageName);
          await settle(page);
          if (argv.probe) { console.log(`probe ${pageName} ${sizeName}:`, JSON.stringify(await page.evaluate(argv.probe))); await settle(page); }
          if (showcase) { await showcasePolish(page, 'desktop'); await settle(page); }
          const file = path.join(out, `desktop-${pageName}-${sizeName}-${theme}${langSuffix}.png`);
          await page.screenshot({ path: file, animations: 'disabled' }); shots.push(path.relative(root, file));
          if (await scrollDown(page)) { await settle(page); const more = file.replace(/\.png$/, '-2.png'); await page.screenshot({ path: more, animations: 'disabled' }); shots.push(path.relative(root, more)); await scrollDown(page, true); }
          if (pageName === 'editor') await page.evaluate(() => typeof closeEditor === 'function' && closeEditor());
          if (usageWeekCleanup) { await usageWeekCleanup(); usageWeekCleanup = null; }
          if (pageName.startsWith('sync-traffic')) await page.evaluate(() => { document.getElementById('syncTrafficFold')?.removeAttribute('open'); window.__previewTraffic = null; window.closeMenu?.(); });
        }
        await context.close();
      }
      if (platforms.includes('mobile')) for (const [sizeName, width, height, scale] of MOBILE_SIZES) {
        if (sizesWanted && !sizesWanted.includes(sizeName)) continue;
        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, isMobile: true, hasTouch: true, timezoneId: TZ, locale: lang === 'en' ? 'en-US' : 'zh-CN', serviceWorkers: 'block' });
        await context.route('**/*', route => {
          const url = new URL(route.request().url()); if (url.origin !== 'https://chronicle.preview') return route.abort();
          const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname).slice(1);
          // 与构建一致：共享脚本和共享样式都以 shared/ 为准（构建时由 copy-shared 复制）。
          const sharedCss = rel.startsWith('css/') && fs.existsSync(path.join(root, 'shared', path.basename(rel)));
          const file = rel.startsWith('js/shared/') || sharedCss ? path.join(root, 'shared', path.basename(rel)) : path.resolve(root, 'mobile/www', rel);
          if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
          const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : file.endsWith('.png') ? 'image/png' : 'application/octet-stream';
          return route.fulfill({ body: fs.readFileSync(file), contentType: type });
        });
        const page = await context.newPage(); page.on('pageerror', error => problems.push(`mobile ${sizeName}: ${error.message}`));
        await page.clock.setFixedTime(new Date(NOW));
        await page.addInitScript(mobileInit, { ...seedBase, theme });
        if (lang !== 'zh') await page.addInitScript(setLanguage, lang);
        await page.goto('https://chronicle.preview/');
        await page.waitForFunction(() => window.MobileChronicle && window.MobileDiary?.getDoc()?.diary);
        await page.evaluate(() => { window.ChronicleUsageMobile = window.__previewUsage; });
        // 安卓 WebView 会按系统字体大小放大文字（布局尺寸不变）；--text-zoom 115 用来模拟，检查窄屏上会不会换行或溢出。
        if (argv['text-zoom']) await page.addStyleTag({ content: `html{-webkit-text-size-adjust:${Number(argv['text-zoom'])}%;text-size-adjust:${Number(argv['text-zoom'])}%}` });
        await seedMemos(page);
        for (const tab of ['general', 'appearance', 'record', 'privacy', 'data', 'sync']) {
          if (!pagesWanted?.includes('settings')) break;
          if (!(await page.evaluate(() => document.getElementById('settingsMask')?.classList.contains('show')))) await page.locator('#settingsBtn').click();
          await page.locator(`#settingsTab-${tab}`).click();
          if (tab === 'sync' && openSyncConnection) await page.evaluate(() => { const fold = document.getElementById('syncConnectionFold'); if (fold) fold.open = true; });
          await settle(page);
          const file = path.join(out, `mobile-settings-${tab}-${sizeName}-${theme}${langSuffix}.png`);
          await page.screenshot({ path: file, animations: 'disabled' }); shots.push(path.relative(root, file));
          if (await scrollDown(page)) { await settle(page); const more = file.replace(/\.png$/, '-2.png'); await page.screenshot({ path: more, animations: 'disabled' }); shots.push(path.relative(root, more)); await scrollDown(page, true); }
        }
        if (pagesWanted?.includes('settings')) await page.evaluate(() => document.getElementById('settingsMask')?.classList.remove('show'));
        for (const pageName of MOBILE_PAGES) {
          if (pagesWanted && !pagesWanted.includes(pageName)) continue;
          await page.evaluate(() => { window.ChronicleImageEditor?.close?.(); window.ChronicleContextMenu?.close?.(); document.querySelector('.memo-labels-overlay header button')?.click(); window.MobileDiary?.closeReader?.(); window.MobileChronicle?.closeCalendarLayers?.(); });
          if (pageName.startsWith('sync-traffic')) {
            if (!(await page.evaluate(() => document.getElementById('settingsMask')?.classList.contains('show')))) await page.locator('#settingsBtn').click();
            await page.locator('#settingsTab-sync').click(); await settle(page);
            await page.evaluate(async report => {
              const identity = { baseUrl: 'https://dav.jianguoyun.com/dav', username: 'preview@example.invalid', enabled: true };
              const scope = await CalendarSyncTraffic.scopeFor(identity.baseUrl, identity.username);
              localStorage.setItem('chronicle-confirmed-traffic-v1-' + scope, JSON.stringify({ ...report, scope }));
              ChronicleTrafficSettings.configure(identity); await ChronicleTrafficSettings.render();
              const fold = document.getElementById('syncTrafficFold'); if (fold) fold.open = true; fold?.scrollIntoView({ block: 'start' });
            }, trafficReport(pageName.endsWith('fresh')));
          }
          else if (pageName === 'menu' || pageName === 'menu-tables') { await page.evaluate(() => { document.getElementById('diaryEditor')?.classList.remove('show'); document.getElementById('editorCancelBtn')?.click(); document.querySelectorAll('.sheet-mask.show, .mask.show').forEach(node => node.classList.remove('show')); window.MobileChronicle.switchPane('calendar'); }); await page.locator('#settingsBtn').click(); }
          else if (!(pageName.startsWith('diary-editor') && await page.evaluate(() => Boolean(MobileDiary.isEditing?.())))) {
            // 先关掉上一页留下的浮层（设置、日历编辑、待办详情），否则底部导航点不到。
            await page.evaluate(() => { document.getElementById('settingsMask')?.classList.remove('show'); document.getElementById('editorCancelBtn')?.click(); document.querySelectorAll('.sheet-mask.show, .mask.show').forEach(node => node.classList.remove('show')); document.querySelectorAll('dialog[open]').forEach(node => node.close()); });
            const pane = { 'image-editor': 'diary', 'task-editor': 'todo', 'day-editor': 'calendar', 'day-editor-todo': 'calendar', 'page-menu': 'calendar', 'memo-editor': 'memos', 'memo-editor-md': 'memos', 'memo-editor-tools': 'memos', 'memo-reader': 'memos', 'memo-reader-md': 'memos', 'memo-trash': 'memos', 'memo-image': 'memos', 'memo-labels': 'memos', 'memo-labels-manage': 'memos', 'memo-tag-suggest': 'memos' }[pageName] || pageName.split('-')[0];
            await page.evaluate(name => window.MobileChronicle.switchPane(name), pane);
          }
          if (pageName === 'calendar-todo' || pageName === 'day-editor-todo') { await settle(page); await page.evaluate(() => { const tables = window.MobileChronicle.getTables(), todo = Object.keys(tables).find(id => tables[id].name === '待办'); if (todo) window.MobileChronicle.switchTable(todo); }); }
          if (pageName === 'day-editor-todo') { await settle(page); await page.locator('#daysGrid .day:not(.empty)', { hasText: '准备导师见面材料' }).first().click(); }
          if (pageName === 'page-menu') { await settle(page); await page.locator('#pageMenuBtn').click(); }
          if (pageName === 'day-editor') { await settle(page); await page.evaluate(() => window.MobileChronicle.openJournalDay('2026-11-8')); await settle(page); await page.waitForFunction(() => !document.getElementById('editorMemoEntries').hidden).catch(() => {}); await page.evaluate(() => { const sheet = document.getElementById('editorMemoEntries').closest('.sheet') || document.getElementById('editorMemoEntries').parentElement; sheet.scrollTop = sheet.scrollHeight; }); }
          if (pageName === 'diary-image' || pageName === 'diary-image-list' || pageName === 'image-editor') { await settle(page); await page.evaluate(DIARY_IMAGE_SETUP, { platform: 'mobile' }); await page.evaluate(name => { if (document.getElementById('diaryEditor').classList.contains('show')) document.getElementById('diaryCancelBtn').click(); window.MobileChronicle.switchPane('diary'); window.MobileDiary.render?.(); if (name !== 'diary-image-list') window.MobileDiary.openEditor('preview-images'); }, pageName); if (pageName !== 'diary-image-list') await page.waitForSelector('#diaryFlow .memo-flow-image img[src]'); else await page.waitForSelector('#diaryList .diary-card-images img[src]'); if (pageName === 'image-editor') await openImageEditor(page); }
          if (pageName === 'memo-image') { await settle(page); await page.evaluate(MEMO_IMAGE_SETUP, { platform: 'mobile' }); await page.evaluate(() => window.MobileMemoWorkspace.refresh()); await settle(page); await page.evaluate(MEMO_TO_LIST); await settle(page); await page.locator('#mobileMemoContent .memo-note-card', { hasText: '读书笔记（带图）' }).click(); await settle(page); await page.evaluate(MEMO_EDIT); await page.waitForSelector('.memo-flow-image img[src]'); }
          if (pageName.startsWith('memo-reader')) { await settle(page); if (pageName === 'memo-reader') { await page.evaluate(MEMO_IMAGE_SETUP, { platform: 'mobile' }); await page.evaluate(() => window.MobileMemoWorkspace.refresh()); await settle(page); } await page.evaluate(MEMO_TO_LIST); await settle(page); await page.locator('#mobileMemoContent .memo-note-card', { hasText: pageName.endsWith('md') ? '想读的书' : '读书笔记（带图）' }).first().click(); await settle(page); if (pageName === 'memo-reader') await page.waitForSelector('.memo-reading img[src]'); }
          if (pageName === 'memo-trash') { await settle(page); await page.evaluate(MEMO_TO_LIST); await settle(page); await page.evaluate(async () => { const a = window.ChronicleMemoAdapter, item = (await a.list({})).find(n => n.title === '周末菜单'); if (item) await a.trash({ id: item.id, baseRevision: item.revision }); await window.MobileMemoWorkspace.refresh(); document.querySelector('#mobileMemoContent .memo-view-button').click(); document.querySelectorAll('.chronicle-context-menu [role=menuitemradio]')[3].click(); }); await settle(page); await page.locator('#mobileMemoContent .memo-note-card').first().click(); }
          if (pageName.startsWith('memo-labels') || pageName === 'memo-tag-suggest') { await settle(page); await page.evaluate(MEMO_TO_LIST); await settle(page); if (pageName === 'memo-tag-suggest') { await page.locator('#mobileMemoContent .memo-note-card', { hasText: '常用命令' }).first().click(); await settle(page); await page.evaluate(MEMO_EDIT); await page.locator('.memo-tag-box input').focus(); } else { await page.locator('#mobileMemoContent .memo-label-button').click(); if (pageName === 'memo-labels-manage') { await settle(page); await page.locator('.chronicle-context-menu [role=menuitem]:not(.chronicle-context-cancel)').last().click(); } } }
          if (pageName === 'review') { await settle(page); await page.evaluate(() => window.MobileJournalReview.show('recent')); }
          if (pageName === 'review-stats') { await settle(page); await page.evaluate(() => window.MobileJournalReview.show('statistics')); }
          if (pageName.startsWith('memo-editor')) { await settle(page); const want = pageName.endsWith('md') ? '想读的书' : '这是一条没有标题'; await page.evaluate(MEMO_TO_LIST); await settle(page); await page.locator('#mobileMemoContent .memo-note-card', { hasText: want }).first().click(); await settle(page); await page.evaluate(MEMO_EDIT); if (pageName.endsWith('tools')) await page.locator('.memo-body').focus(); }
          // 日记搜索。截完后清空搜索，不影响后面的页面。
          if (pageName.startsWith('diary-search')) { await settle(page); await page.evaluate(() => { const input = document.getElementById('diarySearch'); input.value = '岁时'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(400); }
          else if (await page.evaluate(() => Boolean(document.getElementById('diarySearch')?.value))) { await page.evaluate(() => { const input = document.getElementById('diarySearch'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(400); }
          if (pageName.startsWith('diary-reader')) { await settle(page); await page.evaluate(id => { if (MobileDiary.isEditing?.()) document.getElementById('diaryCancelBtn').click(); MobileDiary.openEntry(id); }, pageName.endsWith('md') ? 'e8' : 'e2'); }
          // 日历：点写了内容的格子先看展示页；页签行最前面的放大镜打开搜索页，点一条结果也是先看展示页（多一个“跳到这一天”）。
          if (pageName === 'calendar-reader') { await settle(page); await page.locator('#daysGrid .day[data-date="2026-11-8"] .day-num').click(); await page.waitForSelector('.calendar-reader.show'); }
          if (pageName.startsWith('calendar-search')) { await settle(page); await page.locator('#calendarSearchBtn').click(); await page.waitForSelector('.calendar-search-sheet.show'); await page.evaluate(() => { const input = document.getElementById('calendarSearchInput'); input.value = '岁时'; input.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForSelector('#calendarSearchResults .calendar-search-hit', { timeout: 5000 }); if (pageName.endsWith('reader')) { await page.locator('#calendarSearchResults .calendar-search-hit').last().click(); await page.waitForSelector('.calendar-reader.show'); } }
          if (pageName === 'diary-date') { await settle(page); await page.evaluate(() => { const fold = document.querySelector('#paneDiary .diary-date-fold'); if (fold) fold.open = true; }); await page.locator('#paneDiary .diary-date-day[data-date="2026-11-7"]').first().click(); }
          if (pageName.startsWith('diary-editor')) { await settle(page); await page.evaluate(() => { if (!MobileDiary.isEditing?.()) MobileDiary.openEditor('e1'); }); await settle(page); await page.evaluate(name => { document.querySelectorAll('#diaryEditor details').forEach(node => { node.open = true; }); const target = document.querySelector({ 'diary-editor-tags': '#diaryCommonFields', 'diary-editor-tools': '#journalDisplaySlot' }[name] || '#diaryTitle'); let box = target?.parentElement; while (box && box.scrollHeight <= box.clientHeight + 4) box = box.parentElement; if (box && target) box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - 20; }, pageName); }
          // 手机自己的记录：切到安卓设备，标题用应用名。
          if (pageName === 'task-editor') { await settle(page); await page.evaluate(() => { const fakeMedia = { urlForAttachment: async meta => { const c = document.createElement('canvas'); c.width = 120; c.height = 90; const g = c.getContext('2d'); g.fillStyle = meta.id.endsWith('1') ? '#6f9bc4' : '#c99a6b'; g.fillRect(0, 0, 120, 90); g.fillStyle = '#fff'; g.fillRect(20, 50, 80, 12); return c.toDataURL(); } }; window.MobileDiary.getMedia = () => fakeMedia; [...document.querySelectorAll('#todoList .todo-item .task-title-button')].find(node => node.textContent.includes('准备导师见面材料'))?.click(); }); }
          if (pageName.startsWith('sync-traffic')) { await settle(page); }
          if (pageName === 'usage-android' || ['usage-open', 'usage-inspect', 'usage-loupe'].includes(pageName)) { await settle(page); await page.locator('.ut-device', { hasText: PHONE_NAME }).click(); await page.waitForFunction(() => !document.querySelector('[aria-busy=true]')); }
          if (showcase && pageName.startsWith('usage') && pageName !== 'usage-android') { await settle(page); await page.locator('.ut-device', { hasText: PHONE_NAME }).click(); await page.waitForFunction(() => !document.querySelector('[aria-busy=true]')); }
          // 时间轴的几种状态：展开每小时和应用并选中一小时；点时间条看说明；手指按住时间条出现放大镜（截图时手指还没松开）。
          if (pageName === 'usage-open') { await settle(page); await page.locator('#paneUsage .ut-hours .ut-fold-toggle').click(); await page.locator('#paneUsage .ut-apps .ut-fold-toggle').click(); await page.locator('#paneUsage .ut-hour').nth(12).click(); }
          if (pageName === 'usage-inspect' || pageName === 'usage-loupe') { await settle(page); await page.evaluate(async loupe => { const ribbon = document.querySelector('#paneUsage .ut-ribbon'), rect = ribbon.getBoundingClientRect(), x = hour => rect.left + rect.width * hour / 24, y = rect.top + rect.height / 2; if (!loupe) { ribbon.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x(12.4), clientY: y })); return; } const fire = (type, hour) => ribbon.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x(hour), clientY: y })); fire('pointerdown', 18.2); await new Promise(done => setTimeout(done, 450)); fire('pointermove', 18.35); }, pageName === 'usage-loupe'); }
          if (USAGE_WEEK_PAGES.includes(pageName)) await usageWeekPage(page, pageName, '#paneUsage');
          await settle(page);
          // --probe '<表达式>'：截图前在页面里求值并打印，用来量尺寸、查样式。
          if (argv.probe) console.log(`probe ${pageName} ${sizeName}:`, JSON.stringify(await page.evaluate(argv.probe)));
          if (showcase) { await showcasePolish(page, 'mobile'); await settle(page); }
          const file = path.join(out, `mobile-${pageName}-${sizeName}-${theme}${langSuffix}.png`);
          await page.screenshot({ path: file, animations: 'disabled' }); shots.push(path.relative(root, file));
          if (await scrollDown(page)) { await settle(page); const more = file.replace(/\.png$/, '-2.png'); await page.screenshot({ path: more, animations: 'disabled' }); shots.push(path.relative(root, more)); await scrollDown(page, true); }
          if (usageWeekCleanup) { await usageWeekCleanup(); usageWeekCleanup = null; }
        }
        await context.close();
      }
    }
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ generatedAt: new Date().toISOString(), shots, problems }, null, 2));
  console.log(JSON.stringify({ out: path.relative(root, out), shots: shots.length, problems }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
