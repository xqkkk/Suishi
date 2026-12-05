'use strict';
// 桌面日历的待办勾选/标记写入“界面显示时用户想要的目标值”：远端刚改过同一条时不会被反向撤销。
// 从真实 scripts/calendar.js 取出相关函数，在隔离 vm 中用合成数据运行。
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'scripts/calendar.js'), 'utf8');
function load() {
    let saves = 0, renders = 0;
    // 勾选状态真的变了时，会通过 window.ChronicleMotion.mark 记下“刚被动过的那一条”（那一行只播一次打勾动画）。
    // 隔离 vm 里没有浏览器的 window：给一个只做记录的替身。
    const marks = [];
    const ctx = { console, window: { ChronicleMotion: { mark: key => { marks.push(key); }, marked: () => false } },
        saveTables() { saves++; }, renderCalendar() { renders++; }, renderTodoPanel() { renders++; }, renderDayTodoList() { renders++; },
        currentPage: 'todo', currentTodoEditDate: '2026-11-8', currentTableId: 't',
        getCurrentTable() { return ctx.tables[ctx.currentTableId]; }, getPlainTodos() { return ctx.tables[ctx.currentTableId].todos; } };
    ctx.tables = { t: { name: '合成', data: {}, todos: [{ id: 'plain', text: '普通', done: false, urgent: false }], todoData: { '2026-11-8': [{ id: 'day', text: '日期', done: false, important: false }] } } };
    vm.createContext(ctx);
    for (const name of ['getDayTodoMap', 'findTodoById', 'toggleTodoDone', 'toggleTodoFlag', 'updateTodoAtReference']) {
        const start = source.indexOf(`function ${name}(`), end = source.indexOf('\n}', start) + 2;
        assert.ok(start >= 0 && end > start, name); vm.runInContext(source.slice(start, end), ctx);
    }
    return { ctx, saves: () => saves, renders: () => renders, marks };
}
// 模拟界面渲染后同步回写整体替换了 tables：界面闭包里仍是旧对象。
function remoteReplace(ctx, mutate) { const next = JSON.parse(JSON.stringify(ctx.tables)); mutate(next.t); ctx.tables = next; }
test('日期弹窗：远端已完成后再点勾选，结果仍为完成且不重复保存', () => {
    const h = load(), shown = h.ctx.tables.t.todoData['2026-11-8'][0];
    remoteReplace(h.ctx, table => { table.todoData['2026-11-8'][0].done = true; });
    h.ctx.updateTodoAtReference({ tableId: 't', dateKey: '2026-11-8', id: 'day' }, 'done', !shown.done);
    assert.equal(h.ctx.tables.t.todoData['2026-11-8'][0].done, true); assert.equal(h.saves(), 0); assert.ok(h.renders() > 0);
    h.ctx.updateTodoAtReference({ tableId: 't', dateKey: '2026-11-8', id: 'day' }, 'important', true);
    assert.equal(h.ctx.tables.t.todoData['2026-11-8'][0].important, true); assert.equal(h.saves(), 1);
    assert.deepEqual(h.marks, [], '勾选状态没变、只改标记时不播打勾动画');
    h.ctx.updateTodoAtReference({ tableId: 't', dateKey: '2026-11-8', id: 'day' }, 'done', false);
    assert.equal(h.ctx.tables.t.todoData['2026-11-8'][0].done, false); assert.equal(h.saves(), 2);
    assert.deepEqual(h.marks, ['todo:day'], '勾选状态真的变了：记下这一条，那一行播一次打勾动画');
});
test('待办页单元格与标记按钮：按显示状态写目标值，正常切换照常保存', () => {
    const h = load(), shown = h.ctx.tables.t.todos[0];
    remoteReplace(h.ctx, table => { table.todos[0].done = true; table.todos[0].urgent = true; });
    h.ctx.toggleTodoDone('plain', !shown.done); h.ctx.toggleTodoFlag('plain', 'urgent', !shown.urgent);
    assert.equal(h.ctx.tables.t.todos[0].done, true); assert.equal(h.ctx.tables.t.todos[0].urgent, true); assert.equal(h.saves(), 0);
    assert.deepEqual(h.marks, [], '没有实际变化时不播打勾动画');
    h.ctx.toggleTodoDone('plain', false); assert.equal(h.ctx.tables.t.todos[0].done, false); assert.equal(h.saves(), 1);
    h.ctx.toggleTodoDone('plain'); assert.equal(h.ctx.tables.t.todos[0].done, true); assert.equal(h.saves(), 2);
    assert.deepEqual(h.marks, ['todo:plain', 'todo:plain'], '每次真的勾选 / 取消都记一次');
});
test('界面入口都传入显示时的目标值', () => {
    assert.match(source, /toggleTodoDone\(todo\.id, !todo\.done\)/);
    assert.match(source, /onToggle:\(\)=>updateTodoAtReference\(reference,'done',!todo\.done\)/);
    assert.match(source, /onFlag:flag=>updateTodoAtReference\(reference,flag,!todo\[flag\]\)/);
    assert.match(source, /toggleTodoFlag\(todo\.id, flag, !on\)/);
});
