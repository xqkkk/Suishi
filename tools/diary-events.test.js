'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Events = require('../shared/diary-events');
const Native = require('../shared/diary-native');
const Model = require('../shared/sync-model');
const clone = value => JSON.parse(JSON.stringify(value));
const when = Date.UTC(2026, 9, 2, 3, 17, 21, 321);
function setup(kind = 'number') {
    const doc = Model.createEmptyDoc();
    Events.saveEventType(doc, { id: 'type', now: when, eventType: { name: 'Synthetic type', kind, unit: kind === 'number' ? '小时' : '', cumulative: true,
        options: kind === 'choice' ? [{ id: '684531351663149056', label: 'Option A' }, { id: '684531351663149057', label: 'Option B' }] : [] } });
    return doc;
}
function legacy(doc) {
    const result = clone(doc);
    for (const entry of Object.values(result.diary.entries)) { delete entry.details; delete entry.detailsClocks; delete entry.attachments; }
    return result;
}
test('无损JSON在解析前保留相邻64位ID，嵌套原JSON字符串和浮点值不变', () => {
    const raw = '{"ids":[684531351663149056,684531351663149057,-9007199254740992,9007199254740991],"value":3.299999952316284,"raw":"{\\"enumId\\":684531351663149058}","small":1e-7}';
    const parsed = Events.parseLosslessJson(raw);
    assert.deepEqual(parsed.ids, ['684531351663149056', '684531351663149057', '-9007199254740992', 9007199254740991]);
    assert.equal(parsed.value, 3.299999952316284); assert.equal(parsed.raw, '{"enumId":684531351663149058}'); assert.equal(parsed.small, 1e-7);
    assert.throws(() => Events.parseLosslessJson('{"id":01}'));
    assert.throws(() => Events.parseLosslessJson('{"value":1e999}'));
    assert.throws(() => Events.identifier(Number('684531351663149057')), /安全整数/);
});
test('事件类型保存全部选项字段且超safe标识不会合并，未知类型与字段不丢失', () => {
    const raw = Events.parseLosslessJson('{"name":"Synthetic","kind":"choice","options":[{"enumId":684531351663149056,"name":"A","negative":false},{"enumId":684531351663149057,"name":"B","color":123}],"future":{"nested":[false,0,null]}}');
    const type = Events.normalizeEventType(raw);
    assert.deepEqual(type.options.map(o => o.id), ['684531351663149056', '684531351663149057']);
    assert.equal(type.options[0].label, 'A'); assert.equal(type.options[0].negative, false);
    assert.deepEqual(type.future, raw.future);
    assert.equal(Events.kindForSourceType(2), 'unknown'); assert.equal(Events.kindForSourceType(4), 'choice');
    assert.equal(Events.normalizeEvent({ kind: 'future-kind', sourceType: 99 }).kind, 'future-kind');
    assert.throws(() => Events.normalizeEventType({ options: [{ id: 1, label: 'A' }, { id: '1', label: 'B' }] }), /重复/);
});
test('新事件只填值即可保存精确时间，类型库默认隐藏且空正文事件不丢失', () => {
    const doc = setup();
    Events.saveEvent(doc, { id: 'event', now: when, typeId: 'type', event: { value: 3.299999952316284, valueText: '3.3' } });
    const entry = doc.diary.entries.event;
    assert.equal(entry.details.occurredAt, when); assert.equal(entry.details.event.kind, 'number');
    assert.equal(entry.details.event.value, 3.299999952316284); assert.equal(Events.summarizeEvent(entry, doc), '3.3小时');
    assert.equal(entry.details.event.startedAt, null); assert.equal(entry.details.event.endedAt, null);
    assert.deepEqual(Model.listDiaryEntries(doc).map(e => e.id), ['event']);
    assert.equal(Model.listDiaryEntries(doc, { includeEvents: false }).length, 0);
    assert.equal(Model.listAllDiaryEntries(doc).length, 2);
    const empty = clone(doc); empty.diary.entries.event.title = ''; empty.diary.entries.event.content = Native.replaceBody(entry.content, '');
    assert.ok(Model.normalizeDoc(empty).diary.entries.event);
    assert.ok(Model.isEvent(entry)); assert.ok(Model.isEventType(doc.diary.entries.type));
});
test('事件与类型通过旧端字段剥离后均从兼容载体完整恢复', () => {
    const doc = setup('choice');
    Events.saveEvent(doc, { id: 'event', typeId: 'type', now: when, event: { kind: 'choice', optionIds: ['684531351663149057'], optionLabels: ['Snapshot label'], linkedDiaryId: 'original-note', future: ['keep'] } });
    const restored = Model.normalizeDoc(legacy(doc));
    assert.deepEqual(restored.diary.entries.event.details.event, doc.diary.entries.event.details.event);
    assert.deepEqual(restored.diary.entries.type.details.eventType, doc.diary.entries.type.details.eventType);
    assert.equal(Events.summarizeEvent(restored.diary.entries.event, restored), 'Snapshot label');
    assert.equal(Events.listEventTypes(restored).length, 1);
});
test('不同事件并发均保留，事件原子组与正文心情各自保留更新', () => {
    const original = setup(), left = clone(original), right = clone(original);
    Events.saveEvent(left, { id: 'left', typeId: 'type', now: when, event: { value: 1 } });
    Events.saveEvent(right, { id: 'right', typeId: 'type', now: when, event: { value: 2 } });
    const combined = Model.mergeDocs([left, right]); assert.equal(Events.listEvents(combined).length, 2);
    const a = clone(combined), b = clone(combined);
    Events.saveEvent(a, { id: 'left', event: { ...Events.readEvent(a.diary.entries.left), value: 7 } });
    Model.saveDiaryEntry(b, { ...b.diary.entries.left, id: 'left', content: Native.replaceBody(b.diary.entries.left.content, 'Edited body'), mood: '平静', detailsBase: clone(b.diary.entries.left.details) });
    const merged = Model.mergeDocs([a,b]);
    assert.equal(merged.diary.entries.left.details.event.value, 7);
    assert.equal(Native.visibleBody(merged.diary.entries.left.content), 'Edited body'); assert.equal(merged.diary.entries.left.mood, '平静');
    assert.deepEqual(merged, Model.mergeDocs([b,a]));
});
test('detailsBase阻止旧表单覆盖已同步事件值，真正改同组遵循最后更新', () => {
    const doc = setup(); Events.saveEvent(doc, { id: 'event', typeId: 'type', now: when, event: { value: 1 } });
    const opened = clone(doc.diary.entries.event);
    Events.saveEvent(doc, { id: 'event', event: { ...Events.readEvent(opened), value: 8 } });
    Events.saveEvent(doc, { ...opened, id: 'event', detailsBase: opened.details, event: Events.readEvent(opened), content: Native.replaceBody(opened.content, 'Stale form body edit') });
    assert.equal(doc.diary.entries.event.details.event.value, 8);
    assert.equal(Native.visibleBody(doc.diary.entries.event.content), 'Stale form body edit');
    Events.saveEvent(doc, { ...opened, id: 'event', detailsBase: opened.details, event: { ...Events.readEvent(opened), value: 9 } });
    assert.equal(doc.diary.entries.event.details.event.value, 9);
});
test('归档事件类型不删除既有事件，恢复、重复保存和回收站语义保持', () => {
    const doc = setup(); Events.saveEvent(doc, { id: 'event', typeId: 'type', now: when, event: { value: 2 } });
    assert.equal(Events.archiveEventType(doc, 'type').changed, true);
    assert.equal(Events.listEventTypes(doc).length, 0); assert.equal(Events.listEventTypes(doc, { includeArchived: true }).length, 1);
    assert.equal(Events.listEvents(doc).length, 1); assert.ok(Events.getEventType(doc, 'type'));
    assert.equal(Events.archiveEventType(doc, 'type').changed, false);
    Events.archiveEventType(doc, 'type', false); assert.equal(Events.listEventTypes(doc).length, 1);
    Model.trashDiaryEntry(doc, 'event'); assert.equal(Events.listEvents(doc).length, 0); Model.restoreDiaryEntry(doc, 'event'); assert.equal(Events.listEvents(doc).length, 1);
});
test('统计按类型和单位分组，数量不伪造成时间区间或效率评分', () => {
    const doc = setup();
    for (const [id,event] of [['a',{kind:'number',value:2,unit:'小时'}],['b',{kind:'number',value:3,unit:'小时'}],
        ['c',{kind:'number',value:30,unit:'分钟'}],['d',{kind:'interval',startedAt:when,endedAt:when+60000}],
        ['e',{kind:'interval',startedAt:when}],['f',{kind:'choice',optionIds:['large-1'],optionLabels:['Option']} ]]) {
        Events.saveEvent(doc, { id, typeId:'type', now:when, event });
    }
    const all = Events.statistics(Model.listAllDiaryEntries(doc), { doc }), hours = all.find(g=>g.kind==='number'&&g.unit==='小时');
    assert.equal(hours.count,2); assert.equal(hours.sum,5); assert.equal(hours.mean,2.5); assert.equal(hours.intervalCount,0);
    const intervals=all.filter(g=>g.kind==='interval'); assert.equal(intervals.reduce((s,g)=>s+g.durationMs,0),60000); assert.equal(intervals.reduce((s,g)=>s+g.ongoingCount,0),1);
    const choices=all.find(g=>g.kind==='choice');assert.equal(choices.numericCount,0);assert.equal(choices.choices[0].id,'large-1');
    assert.equal(Events.statistics(Model.listAllDiaryEntries(doc), { from: when + 1 }).length, 0);
});
test('浏览器无Node加载可用，64位选项ID和事件保存保持一致', () => {
    const context = vm.createContext({ TextEncoder, TextDecoder, btoa:v=>Buffer.from(v,'binary').toString('base64'),atob:v=>Buffer.from(v,'base64').toString('binary') });
    for(const file of ['diary-import-source.js','diary-native.js','sync-model.js','diary-events.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../shared',file),'utf8'),context);
    const result=vm.runInContext(`(()=>{const d=CalendarSyncModel.createEmptyDoc(),E=ChronicleDiaryEvents;E.saveEventType(d,{id:'type',now:${when},eventType:{name:'Choice',kind:'choice',options:E.parseLosslessJson('[{"id":684531351663149056,"label":"A"},{"id":684531351663149057,"label":"B"}]')}});E.saveEvent(d,{id:'event',typeId:'type',now:${when},event:{kind:'choice',optionIds:['684531351663149057']}});return [E.listEvents(d).length,E.listEventTypes(d).length,E.summarizeEvent(d.diary.entries.event,d)];})()`,context);
    assert.deepEqual(JSON.parse(JSON.stringify(result)),[1,1,'B']);
});
test('搜索命中原生选项数值地点和类型，绝不搜索载体JSON或改写正文', () => {
    const doc=setup('choice');
    Events.saveEvent(doc,{id:'choice',typeId:'type',now:when,content:'Visible body',event:{kind:'choice',optionIds:['684531351663149057'],optionLabels:['Synthetic selected label']}});
    Events.saveEvent(doc,{id:'location',typeId:'type',now:when,event:{kind:'location',location:{address:'Synthetic location address'}}});
    Events.saveEvent(doc,{id:'number',typeId:'type',now:when,event:{kind:'number',value:3.299999952316284,valueText:'3.3',unit:'小时'}});
    const before=JSON.stringify(doc),entries=Model.listDiaryEntries(doc);
    for(const[keyword,id]of [['selected label','choice'],['location address','location'],['3.3小时','number'],['数值','number']]) assert.deepEqual(Model.searchDiary(entries,{keyword}).map(entry=>entry.id),[id]);
    assert.equal(Model.searchDiary(entries,{keyword:'事件'}).length,3);
    assert.equal(Model.searchDiary(entries,{keyword:'ChronicleDetails'}).length,0);
    assert.equal(Model.searchDiary(entries,{keyword:'684531351663149057'}).length,0);
    assert.equal(JSON.stringify(doc),before);
});
test('类型目录不混入日记模板和草稿，即使调用方传包含类型选项',()=>{
    const doc=setup();Model.saveDiaryEntry(doc,{...doc.diary.entries.type,id:'type',details:{...doc.diary.entries.type.details,template:true,draft:true,hidden:true,trashedAt:when}});
    const options={includeEventTypes:true,includeHidden:true,includeTrash:true,includeTemplates:true,includeDrafts:true};
    assert.equal(Model.listTemplates(doc,options).length,0);assert.equal(Model.listDrafts(doc,options).length,0);
    assert.equal(Model.listDiaryEntries(doc,{includeHidden:true,includeTrash:true,includeTemplates:true,includeDrafts:true}).length,0);
});
test('API局部更新值或类型名称保留其余原生字段及未知数据',()=>{
    const doc=setup('choice');Events.saveEvent(doc,{id:'event',typeId:'type',now:when,event:{kind:'choice',optionIds:['684531351663149056'],linkedDiaryId:'note',future:{keep:true}}});
    Events.saveEvent(doc,{id:'event',event:{optionIds:['684531351663149057']}});
    assert.equal(doc.diary.entries.event.details.event.typeId,'type');assert.equal(doc.diary.entries.event.details.event.linkedDiaryId,'note');assert.deepEqual(doc.diary.entries.event.details.event.future,{keep:true});
    Events.saveEventType(doc,{id:'type',eventType:{name:'Renamed'}});
    assert.equal(doc.diary.entries.type.details.eventType.kind,'choice');assert.equal(doc.diary.entries.type.details.eventType.options.length,2);
});
