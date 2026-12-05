(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const result = {};

  result.模块 = {
    日记: !!window.MobileDiary,
    图片: !!window.CalendarMediaStore
  };

  // 切到日记页
  document.querySelector('.nav-item[data-pane="diary"]').click();
  await wait(300);
  result.日记页可见 = getComputedStyle($('paneDiary')).display !== 'none';

  // 写第一篇
  $('diaryNewBtn').click();
  await wait(300);
  result.编辑器已打开 = $('diaryEditor').classList.contains('show');
  $('diaryTitle').value = '手机写的日记';
  $('diaryContent').value = '在手机上记录今天的事情。';
  $('diaryNewTag').value = '手机';
  $('diaryAddTagBtn').click();
  await wait(150);

  // 顺便建个类别
  $('diaryNewCategory').value = '随笔';
  $('diaryAddCategoryBtn').click();
  await wait(250);
  $('diaryCategory').value = Array.from($('diaryCategory').options).find((o) => o.textContent === '随笔').value;

  $('diarySaveBtn').click();
  await wait(400);

  result.列表条数 = document.querySelectorAll('#diaryList .diary-card').length;
  result.卡片标题 = Array.from(document.querySelectorAll('.diary-card-title')).map((e) => e.textContent);
  result.卡片类别 = Array.from(document.querySelectorAll('.diary-card-category')).map((e) => e.textContent);
  result.卡片标签 = Array.from(document.querySelectorAll('.diary-tag-chip')).map((e) => e.textContent);

  // 往年同一天，测那年今日
  const today = window.MobileDiary.todayKey().split('-');
  const lastYear = `${Number(today[0]) - 1}-${today[1]}-${today[2]}`;
  window.MobileDiary.openEditor(null, lastYear);
  await wait(250);
  $('diaryTitle').value = '去年今天';
  $('diaryContent').value = '一年前的记录';
  $('diarySaveBtn').click();
  await wait(400);

  result.那年今日可见 = $('diaryOnThisDay').style.display === 'block';
  result.那年今日 = Array.from(document.querySelectorAll('.diary-onthisday-item')).map((e) => e.textContent);

  // 再写一篇用于搜索
  window.MobileDiary.openEditor(null, '2026-6-15');
  await wait(250);
  $('diaryTitle').value = '爬山记';
  $('diaryContent').value = '今天去了紫金山，风景很好。';
  $('diaryNewTag').value = '运动';
  $('diaryAddTagBtn').click();
  await wait(150);
  $('diarySaveBtn').click();
  await wait(400);
  result.总条数 = document.querySelectorAll('#diaryList .diary-card').length;

  // 搜索
  $('diarySearch').value = '紫金山';
  $('diarySearch').dispatchEvent(new Event('input'));
  await wait(400);
  result.搜索结果 = Array.from(document.querySelectorAll('.diary-card-title')).map((e) => e.textContent);

  $('diarySearch').value = '';
  $('diarySearch').dispatchEvent(new Event('input'));
  await wait(400);

  // 按标签筛选
  const tagChip = Array.from(document.querySelectorAll('#diaryTagChips .chip')).find((c) => c.textContent === '#运动');
  tagChip.click();
  await wait(300);
  result.按标签筛选 = Array.from(document.querySelectorAll('.diary-card-title')).map((e) => e.textContent);
  tagChip.click();
  await wait(200);

  // 按类别筛选
  const catChip = Array.from(document.querySelectorAll('#diaryCategoryChips .chip')).find((c) => c.textContent === '随笔');
  catChip.click();
  await wait(300);
  result.按类别筛选 = Array.from(document.querySelectorAll('.diary-card-title')).map((e) => e.textContent);
  catChip.click();
  await wait(200);

  // 图片：造一张真图走完整流程
  function makeImageFile(name, w, h, color) {
    return new Promise((resolve) => {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#222'; ctx.font = '40px sans-serif'; ctx.fillText(name, 20, h / 2);
      canvas.toBlob((blob) => resolve(new File([blob], name + '.png', { type: 'image/png' })), 'image/png');
    });
  }

  window.MobileDiary.openEditor(null, '2026-8-4');
  await wait(250);
  $('diaryTitle').value = '带图的日记';
  $('diaryContent').value = '附了一张图。';

  const file = await makeImageFile('照片', 2400, 1600, '#9bd0f5');
  result.原图KB = Math.round(file.size / 1024);
  const dt = new DataTransfer();
  dt.items.add(file);
  $('diaryImageInput').files = dt.files;
  $('diaryImageInput').dispatchEvent(new Event('change'));
  await wait(1500);

  result.编辑器图片数 = document.querySelectorAll('#diaryImages .diary-image-box').length;
  $('diarySaveBtn').click();
  await wait(600);
  result.卡片缩略图数 = document.querySelectorAll('.diary-card-images img').length;

  // 日历上的日记点
  document.querySelector('.nav-item[data-pane="calendar"]').click();
  await wait(400);
  result.日历上日记点 = document.querySelectorAll('.days .diary-dot').length;

  // 数据落到同步文档
  const prefs = window.Capacitor.Plugins.Preferences;
  const doc = JSON.parse((await prefs.get({ key: 'syncDoc' })).value || '{}');
  const entries = Object.values((doc.diary && doc.diary.entries) || {}).filter((e) => !e.deleted);
  result.文档里日记数 = entries.length;
  result.文档里带图的 = entries.filter((e) => e.images && e.images.length).length;
  result.文档里类别 = Object.values((doc.diary && doc.diary.categories) || {}).map((c) => c.name);

  return result;
})()
