(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const rows = () => Array.from(document.querySelectorAll('#todoList .todo-item'));
  const texts = () => rows().map((r) => r.querySelector('.todo-text').textContent.replace(/^\d+\/\d+/, '').trim());
  const chip = (sel) => document.querySelector(sel);
  const result = {};

  // 通过界面添加两条普通待办
  $('todoInput').value = '手机·先加的';
  $('todoAddBtn').click();
  await wait(250);
  $('todoInput').value = '手机·后加的';
  $('todoAddBtn').click();
  await wait(250);

  // 通过待办页给两个日期加待办
  $('pageToggleBtn').click();
  await wait(300);
  const cells = document.querySelectorAll('.days .day:not(.empty)');
  cells[24].click();
  await wait(250);
  $('dayTodoInput').value = '本月25号截止';
  $('dayTodoAddBtn').click();
  await wait(250);
  $('dayTodoCloseBtn').click();
  await wait(250);
  cells[4].click();
  await wait(250);
  $('dayTodoInput').value = '本月5号截止';
  $('dayTodoAddBtn').click();
  await wait(250);
  $('dayTodoCloseBtn').click();
  await wait(250);
  $('pageToggleBtn').click();
  await wait(300);

  result.条数 = rows().length;
  result.默认顺序 = texts();

  // 打标记
  const target = rows().find((r) => r.textContent.indexOf('手机·先加的') >= 0);
  target.querySelector('.flag-btn.urgent').click();
  await wait(300);
  const target2 = rows().find((r) => r.textContent.indexOf('本月25号截止') >= 0);
  target2.querySelector('.flag-btn.important').click();
  await wait(300);

  result.标记后 = rows().map((r) => ({
    文字: r.querySelector('.todo-text').textContent,
    紧急: r.classList.contains('is-urgent'),
    重要: r.classList.contains('is-important')
  }));
  result.筛选按钮 = Array.from(document.querySelectorAll('.chip[data-filter]')).map((c) => c.textContent);

  chip('.chip[data-filter="urgent"]').click();
  await wait(300);
  result.只看紧急 = texts();

  chip('.chip[data-filter="important"]').click();
  await wait(300);
  result.只看重要 = texts();

  chip('.chip[data-filter="all"]').click();
  await wait(300);

  chip('.chip[data-sort="deadline"]').click();
  await wait(300);
  result.按截止时间 = texts();

  chip('.chip[data-sort="created"]').click();
  await wait(300);
  result.按添加时间 = texts();

  chip('.chip[data-sort="default"]').click();
  await wait(300);

  // 标记是否写进了数据
  const prefs = window.Capacitor.Plugins.Preferences;
  const legacy = JSON.parse((await prefs.get({ key: 'legacyData' })).value || 'null');
  const table = Object.values(legacy.tables).find((t) => (t.todos || []).some((x) => x.text === '手机·先加的'));
  result.数据里的标记 = {
    先加的紧急: table.todos.find((t) => t.text === '手机·先加的').urgent,
    有创建时间: typeof table.todos.find((t) => t.text === '手机·先加的').createdAt === 'number'
  };
  result.保存的偏好 = {
    筛选: (await prefs.get({ key: 'todoFilter' })).value,
    排序: (await prefs.get({ key: 'todoSort' })).value
  };

  return result;
})()
