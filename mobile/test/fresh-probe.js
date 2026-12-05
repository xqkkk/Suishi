(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);

  const result = {};
  result.同步状态 = $('syncChip').textContent.trim();
  result.表格标签 = Array.from(document.querySelectorAll('.table-tab')).map((t) => t.textContent);
  result.日历格子数 = document.querySelectorAll('.days .day:not(.empty)').length;
  result.有内容的格子 = document.querySelectorAll('.days .day-text').length;

  // 统计拉到了多少真实数据
  const prefs = window.Capacitor.Plugins.Preferences;
  const raw = (await prefs.get({ key: 'legacyData' })).value;
  const parsed = raw ? JSON.parse(raw) : null;
  result.本地数据 = parsed ? Object.entries(parsed.tables).map(([id, t]) =>
    `${t.name}: 日期${Object.keys(t.data || {}).length}条 待办${(t.todos || []).length}条`) : null;
  result.标签 = parsed ? parsed.customTags : null;
  result.有没有多出默认表格 = parsed ? Object.values(parsed.tables).some((t) => t.name === '默认表格') : null;

  const widget = JSON.parse((await prefs.get({ key: 'widgetData' })).value || 'null');
  result.小组件快照 = widget ? {
    表格: widget.tableName,
    年月: widget.year + '-' + widget.month,
    有标记天数: Object.keys(widget.days || {}).length,
    待办数: (widget.todos || []).length
  } : null;

  return result;
})()
