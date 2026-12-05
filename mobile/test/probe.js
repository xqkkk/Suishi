(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const cells = () => document.querySelectorAll('.days .day:not(.empty)');
  await wait(6000);

  const result = {};
  result.布局 = { 类名: document.body.className, 宽度: window.innerWidth };
  result.同步状态 = $('syncChip').textContent.trim();
  result.表格标签 = Array.from(document.querySelectorAll('.table-tab')).map((t) => t.textContent);
  result.月份标题 = $('monthTitle').textContent;
  result.日历格子数 = cells().length;

  // 编辑第 10 个格子
  cells()[9].click();
  await wait(300);
  result.编辑面板已打开 = $('editorMask').classList.contains('show');
  result.编辑标题 = $('editorTitle').textContent;

  $('editorText').value = '手机端写入的内容';
  document.querySelector('#colorRow .color-dot[data-color="purple"]').click();
  $('editorSaveBtn').click();
  await wait(500);

  // 重绘后必须重新查询节点
  const saved = cells()[9];
  result.保存结果 = {
    文字: saved.querySelector('.day-text') ? saved.querySelector('.day-text').textContent : null,
    类名: saved.className
  };

  // 添加标签并验证
  cells()[9].click();
  await wait(200);
  $('newTagInput').value = '手机标签';
  $('addTagBtn').click();
  await wait(200);
  $('editorSaveBtn').click();
  await wait(400);
  result.标签 = {
    格子上显示: Array.from(cells()[9].querySelectorAll('.day-tag')).map((t) => t.textContent)
  };

  // 待办
  $('todoInput').value = '手机端添加的待办';
  $('todoAddBtn').click();
  await wait(300);
  result.待办条数 = document.querySelectorAll('#todoList .todo-item').length;
  result.待办文字 = document.querySelector('#todoList .todo-text') ? document.querySelector('#todoList .todo-text').textContent : null;

  // 勾选完成 -> 应从「待办」页消失，出现在「已完成」页
  document.querySelector('#todoList .todo-check').click();
  await wait(300);
  result.勾选后未完成数 = document.querySelectorAll('#todoList .todo-item').length;
  document.querySelector('.todo-tab[data-tab="done"]').click();
  await wait(200);
  result.已完成页条数 = document.querySelectorAll('#todoList .todo-item').length;
  document.querySelector('.todo-tab[data-tab="active"]').click();
  await wait(200);

  // 待办页：给某天加待办
  $('pageToggleBtn').click();
  await wait(300);
  cells()[14].click();
  await wait(300);
  result.日待办面板已打开 = $('dayTodoMask').classList.contains('show');
  $('dayTodoInput').value = '这一天的待办';
  $('dayTodoAddBtn').click();
  await wait(300);
  result.日待办条数 = document.querySelectorAll('#dayTodoList .todo-item').length;
  $('dayTodoCloseBtn').click();
  await wait(300);
  result.待办页格子显示 = cells()[14].querySelector('.cell-todo') ? cells()[14].querySelector('.cell-todo').textContent : null;
  $('pageToggleBtn').click();
  await wait(300);

  // 带日期的待办应出现在下方列表并标注日期
  const dated = Array.from(document.querySelectorAll('#todoList .todo-item'))
    .map((el) => el.textContent.trim());
  result.待办列表内容 = dated;

  // 等去抖上传后确认已推到云端
  await wait(4000);
  const prefs = window.Capacitor.Plugins.Preferences;
  const widget = JSON.parse((await prefs.get({ key: 'widgetData' })).value || 'null');
  result.小组件快照 = widget ? {
    表格: widget.tableName,
    年月: widget.year + '-' + widget.month,
    有标记的天数: Object.keys(widget.days || {}).length,
    待办条数: (widget.todos || []).length,
    待办样例: (widget.todos || [])[0] || null
  } : null;

  return result;
})()
