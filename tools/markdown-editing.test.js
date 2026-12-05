'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const Markdown=require('../shared/markdown-editor');
test('多段文字一键设标题或列表，选择终点不影响下一段且再次点选可取消列表',()=>{
    const value='第一段\n第二段\n保留这一段';
    let result=Markdown.edit(value,0,8,'h2');assert.equal(result.value,'## 第一段\n## 第二段\n保留这一段');
    result=Markdown.edit(result.value,result.start,result.end,'h1');assert.equal(result.value,'# 第一段\n# 第二段\n保留这一段');
    result=Markdown.edit(result.value,result.start,result.end,'paragraph');assert.equal(result.value,value);
    result=Markdown.edit(value,0,8,'ordered');assert.equal(result.value,'1. 第一段\n2. 第二段\n保留这一段');
    result=Markdown.edit(result.value,result.start,result.end,'ordered');assert.equal(result.value,value);
});
test('格式按钮只修改选区并保留 Unicode、首尾空白和原文',()=>{
    const value='  原文🫣\n尾部  ',start=value.indexOf('🫣');
    const result=Markdown.edit(value,start,start+2,'strike');assert.equal(result.value,'  原文~~🫣~~\n尾部  ');
    assert.equal(result.value.slice(result.start,result.end),'🫣');
    assert.equal(Markdown.edit(result.value,result.start,result.end,'strike').value,value);
});
test('列表续行保留缩进，新任务未完成，空项退出，不接管普通行或选中替换',()=>{
    const value='    - [x] 做完';let result=Markdown.continuation(value,value.length,value.length);assert.equal(result.value,value+'\n    - [ ] ');
    result=Markdown.continuation(result.value,result.value.length,result.value.length);assert.equal(result.value,value+'\n');
    assert.equal(Markdown.continuation('普通段落',4,4),null);assert.equal(Markdown.continuation('- 一项',0,4),null);
});
test('已有列表切换类型不会叠加标记，已勾选项目转普通列表保留文字',()=>{
    let r=Markdown.edit('- 阅读\n- [x] 写作',0,13,'ordered');assert.equal(r.value,'1. 阅读\n2. 写作');
    r=Markdown.edit(r.value,0,r.value.length,'task');assert.equal(r.value,'- [ ] 阅读\n- [ ] 写作');
    r=Markdown.edit(r.value,0,r.value.length,'list');assert.equal(r.value,'- 阅读\n- 写作');
});
