const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  const elements = new Map();
  function element() {
    const value = { children: [], style: {}, dataset: {}, classList: { contains: () => false },
      appendChild(child) { this.children.push(child); },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, item) { this[key] = item; } };
    Object.defineProperty(value, 'innerHTML', { set() { this.children = []; } });
    return value;
  }
  const memory = new Map();
  const tables = {
    daily: { name: 'Daily Routine', data: { day: { text: '每日内容' } }, todoData: {}, todos: [] },
    todo: { name: 'Todo Calendar', data: { day: { text: '保留日历' } },
      todoData: { day: [{ id: 'dated', text: '保留日期待办' }] }, todos: [{ id: 'plain', text: '保留普通待办' }] },
    blank: { name: 'Blank', data: {}, todoData: {}, todos: [] }
  };
  const context = {
    tables, currentTableId: 'todo', dayData: tables.todo.data,
    document: { createElement: element, getElementById(id) {
      if (!elements.has(id)) elements.set(id, element()); return elements.get(id);
    } },
    appStorage: { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value) },
    renderCalendar() {}, renderTodoPanel() {}, normalizeTables() {}, alert() {}, confirm: () => true,
    window: {}, console, CalendarBooks: require('../shared/calendar-books.js'), pageRenameActive: false, renamingBookId: '', setTimeout: () => 0,
    // 页面里由 shared/i18n.js 提供的全局 T()（默认中文）。
    T: require('../shared/i18n.js').t
  };
  vm.createContext(context);
  const source = fs.readFileSync(path.join(__dirname, '../scripts/calendar.js'), 'utf8');
  for (const name of ['visibleTableIds', 'ensureCurrentVisibleTable', 'getCurrentTable',
    'saveTables', 'saveCurrentTableId', 'renderTableTabs', 'renderTableArchiveMenu',
    'archiveTable', 'restoreArchivedTable', 'switchTable', 'deleteTable', 'loadTables', 'fitOpenMenu',
    'currentBook', 'readBookPages', 'rememberBookPage', 'switchBook', 'archiveBook', 'restoreBook', 'deleteBook', 'deletePage',
    'renderBookSettings', 'startRenamingBook', 'renameBookTo']) {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start) + 2;
    assert.ok(start >= 0 && end > start, name);
    vm.runInContext(source.slice(start, end), context);
  }
  return { context, memory, elements };
}

test('归档当前表格只隐藏标签，菜单恢复后日期和两种待办完整保留', () => {
  const { context: c, memory, elements } = fixture();
  const original = JSON.parse(JSON.stringify(c.tables.todo));
  assert.equal(c.archiveTable('todo'), true);
  assert.equal(c.currentTableId, 'daily');
  assert.equal(c.tables.todo.archived, true);
  // 右上角只显示当前表格的页面；表格列表在菜单里。
  const tabNames = elements.get('tableTabs').children.map(tab => tab.children[0].textContent);
  assert.deepEqual(tabNames, ['Daily Routine']);
  assert.deepEqual(elements.get('bookSettingsList').children.map(row => row.dataset.bookId), ['daily', 'blank']);
  const row = elements.get('archivedTablesList').children[0];
  assert.equal(row.children[0].textContent, 'Todo Calendar');
  assert.deepEqual(JSON.parse(memory.get('calendarTables')).todo, { ...original, archived: true });
  row.children[1].onclick();
  assert.equal(c.currentTableId, 'todo');
  assert.deepEqual(JSON.parse(memory.get('calendarTables')).todo, { ...original, archived: false });
  assert.equal(elements.get('tableTabs').children.length, 1);
  assert.deepEqual(elements.get('bookSettingsList').children.map(row => row.dataset.bookId), ['daily', 'todo', 'blank']);
});

test('重载和远端归档不会把已归档的旧当前表格重新选中', () => {
  const { context: c, memory } = fixture();
  c.tables.todo.archived = true;
  memory.set('calendarTables', JSON.stringify(c.tables));
  memory.set('currentTableId', 'todo');
  c.currentTableId = '';
  c.loadTables();
  assert.equal(c.currentTableId, 'daily');
  assert.equal(c.tables.todo.archived, true);
  c.switchTable('todo');
  assert.equal(c.currentTableId, 'daily');
  for (const table of Object.values(c.tables)) table.archived = true;
  c.ensureCurrentVisibleTable();
  assert.equal(c.currentTableId, '');
  assert.equal(Object.keys(c.tables).length, 3);
  assert.ok(Object.values(c.tables).every(table => table.archived));
});

test('最后一个可见表格不能误归档或删除，归档名称以纯文本显示', () => {
  const { context: c, elements } = fixture();
  c.archiveTable('todo'); c.archiveTable('blank');
  assert.equal(c.archiveTable('daily'), false);
  c.deleteTable('daily');
  assert.ok(c.tables.daily);
  c.tables.todo.name = '<img src=x onerror=alert(1)>';
  c.renderTableArchiveMenu();
  assert.equal(elements.get('archivedTablesList').children[0].children[0].textContent, c.tables.todo.name);
  // 只剩一个未归档的表格时，它的“归档”“删除”不可用。
  const actions = elements.get('bookSettingsList').children[0].children[1];
  assert.equal(actions.children[1].disabled, true);
  assert.equal(actions.children[2].disabled, true);
});
