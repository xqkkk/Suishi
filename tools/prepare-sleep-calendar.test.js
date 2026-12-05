'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const Plan=require('./prepare-sleep-calendar'),Model=require('../shared/sync-model');
test('保留每行睡/躺原字，孤立颜色排除，邻接未知说明显式交人工复核',()=>{
 const result=Plan.extractSleep('黄\n  01:00睡到08:00\n08:00躺到08:30\n备注待人工判断\n白天读书');
 assert.deepEqual(result.selected.map(line=>line.text),['  01:00睡到08:00','08:00躺到08:30']);
 assert.equal(result.excludedColors,1);assert.equal(result.excludedOthers,2);
 assert.deepEqual(result.needsReview.map(line=>line.text),['备注待人工判断']);
});
test('追加逐行幂等，保留现有内容与换行风格，不计算或改写时长',()=>{
 const original='其他原有内容\r\n01:00睡到08:00',lines=[{text:'01:00睡到08:00'},{text:'08:00躺到08:30'},{text:'08:00躺到08:30'}];
 const next=Plan.appendText(original,lines);assert.equal(next.value,original+'\r\n08:00躺到08:30');assert.equal(next.additions.length,1);
 assert.equal(Plan.appendText(next.value,lines).value,next.value);
});
test('同日多篇合并去重，未含睡眠的日期在追加/替换预览均保持原格',()=>{
 const tables={t:{name:'Daily Routine',data:{'2026-8-28':{text:'原有备注\n01:00睡到08:00',color:'red',tags:[]},'2026-8-29':{text:'其他日期原文',color:'blue',tags:[]}},todos:[],todoData:{}}};
 const doc=Model.docFromLegacy(tables,[],1);Model.saveDiaryCategory(doc,{id:'c',name:'daily routine'});
 Model.saveDiaryEntry(doc,{id:'a',date:'2026-8-28',category:'c',content:'红\n01:00睡到08:00\n08:00躺到08:30'});
 Model.saveDiaryEntry(doc,{id:'b',date:'2026-8-28',category:'c',content:'蓝\n01:00睡到08:00'});
 const storage={syncDoc:JSON.stringify(doc),calendarTables:JSON.stringify(tables),currentTableId:'t'},before=JSON.stringify(storage);
 const plan=Plan.buildPlan(storage,{}, {from:'2026-08-28',to:'2026-08-29'});
 assert.equal(plan.summary.daysWithMultipleSourceEntries,1);assert.equal(plan.summary.duplicateSourceLines,1);assert.equal(plan.summary.appendAddedLines,1);
 assert.equal(plan.days[0].suggestedText,'原有备注\n01:00睡到08:00\n08:00躺到08:30');assert.equal(plan.days[0].target.color,'red');
 assert.equal(plan.days[1].proposedAppendText,'其他日期原文');assert.equal(plan.days[1].proposedReplaceText,'其他日期原文');
 assert(plan.days.every(day=>day.appendIsIdempotent));assert.equal(plan.writeAuthorized,false);assert.equal(JSON.stringify(storage),before);
 doc.tables.t.days['2026-8-28'].text='另一个版本';storage.syncDoc=JSON.stringify(doc);
 const conflict=Plan.buildPlan(storage,{}, {from:'2026-08-28',to:'2026-08-28'});assert.equal(conflict.summary.legacySyncTextMismatchDays,1);assert.equal(conflict.days[0].status,'target-version-conflict');
});
