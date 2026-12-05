'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const Native = require('../shared/calendar-native'), Diary = require('../shared/diary-native'), Source = require('../shared/diary-import-source');
const Model = require('../shared/sync-model'), Engine = require('../shared/sync-engine'), Backup = require('../shared/diary-backup');
const clone = value => JSON.parse(JSON.stringify(value));
const date = '2026-10-5', tableId = 'routine';
function base() { return Model.docFromLegacy({ routine: { name: 'Daily Routine', data: { [date]: { text: '02:00—10:00 睡了八小时', color: 'green' } }, todoData: {}, todos: [] } }, [], 123); }
function read(doc) { return Model.readCellMetadata(doc, tableId, date); }
function save(doc, patch, time) { return Native.save(doc, tableId, date, patch, time); }
function source(overrides = {}) { return { id: 'diary:one', origin: 'diary', entryId: 'one', snapshot: { title: '', content: 'Sleep 原文\r\n', tags: ['a'], updatedAt: 321, unknown: { original: true } }, categoryDefinition: { name: 'Daily Routine', color: '#eaeaea' }, tagsDefinitions: { a: { order: 1 } }, calendarSnapshot: { text: 'old exact text', color: 'green' }, removedSpans: [{ start: 0, end: 5 }], ...overrides }; }

test('新单元格时间真实；旧格没有创建时间不使用updatedAt伪造', () => {
    const doc = base(); assert.equal(read(doc).details.createdAt, null);
    save(doc, { weather: { temperature: '23°C' } }, 1000);
    assert.equal(read(doc).details.createdAt, null); assert.equal(read(doc).details.recordedAt, null); assert.equal(read(doc).details.modifiedAt, 1000);
    const fresh = Native.createDetails({ now: 2000, device: { name: 'Synthetic laptop' } });
    assert.equal(fresh.createdAt, 2000); assert.equal(fresh.recordedAt, 2000); assert.equal(fresh.device.name, 'Synthetic laptop');
    assert.equal(Native.detailsFromDiary({ title:'legacy',content:'original',createdAt:99,updatedAt:123 }).createdAt, null);
});
test('元信息修改和旧版正文颜色编辑互不覆盖，打开未改不更新', () => {
    const doc = base(), original = clone(doc); save(doc, { location: { address: 'Synthetic location', latitude: 1.1 }, weather: { temperature: '19' } }, 200);
    assert.deepEqual(doc.tables, original.tables);
    const before = clone(doc); assert.equal(save(doc, { weather: { temperature: '19' } }, 999).changed, false); assert.deepEqual(doc, before);
    const older = clone(original); older.tables.routine.days[date].text = 'corrected sleep'; older.tables.routine.days[date].updatedAt = 300;
    const merged = Model.mergeDocs([doc, older]); assert.equal(merged.tables.routine.days[date].text,'corrected sleep'); assert.equal(read(merged).details.location.address,'Synthetic location');
    assert.deepEqual(Model.mergeDocs([older, doc]), merged);
});
test('叶字段并发更新、显式清空、较新子字段恢复及合并顺序收敛', () => {
    const seed = base(); save(seed, { location: { address:'A',latitude:1,longitude:2 }, weather:{ condition:'sun',temperature:'20' } }, 10);
    const a=clone(seed),b=clone(seed),c=clone(seed);
    save(a,{ weather:{ temperature:'25' } },20);save(b,{ location:{ address:'B' }, weather:{ condition:'rain' } },21);
    const merged=Model.mergeDocs([a,b]);assert.equal(read(merged).details.weather.temperature,'25');assert.equal(read(merged).details.weather.condition,'rain');assert.equal(read(merged).details.location.latitude,1);
    save(c,{location:null},22);save(b,{location:{address:'C'}},23);
    const all=Model.mergeDocs([a,b,c]);assert.equal(read(all).details.location.address,'C');assert.equal(read(all).details.location.latitude,null);
    assert.deepEqual(Model.mergeDocs([Model.mergeDocs([a,c]),b]),all);assert.deepEqual(Model.mergeDocs([c,Model.mergeDocs([b,a])]),all);
});
test('同一来源ID的不同完整快照并存，重复迁移幂等且不修改调用者', () => {
    const doc=base(),first=source(),second=source({snapshot:{content:'另一份原文',unknown:[1,2,3]}}),untouched=clone(first);
    Native.addSource(doc,tableId,date,first,{},100);assert.deepEqual(first,untouched);
    assert.equal(Native.addSource(doc,tableId,date,first,{},200).changed,false);
    const other=base();Native.addSource(other,tableId,'2026-10-05',second,{},150);
    const merged=Model.mergeDocs([doc,other]);assert.equal(read(merged).sources.length,2);assert.deepEqual(read(merged).sources.map(x=>x.snapshot).find(x=>x.unknown?.original),first.snapshot);
    assert.deepEqual(Model.mergeDocs([other,doc]),merged);assert.equal(Model.listDiaryEntries(merged).length,0);
});
test('迁入多份时间地点完整保留，补空primary不盖已知信息，不改正文或日记', () => {
    const doc=base(),before=clone(doc);save(doc,{location:{address:'current'}},50);
    const details={createdAt:null,occurredAt:10,recordedAt:null,location:{address:'old address',latitude:1},weather:{temperature:'18'},device:{name:'old phone'}};
    Native.addSource(doc,tableId,date,source({details}),{fillMissingDetails:true},100);
    Native.addSource(doc,tableId,date,source({id:'diary:two',details:{...details,occurredAt:20,location:{address:'other address'}}}),{fillMissingDetails:true},200);
    assert.equal(read(doc).details.location.address,'current');assert.equal(read(doc).details.location.latitude,1);assert.equal(read(doc).details.createdAt,null);assert.equal(read(doc).details.modifiedAt,50);
    assert.equal(read(doc).sources.length,2);assert.deepEqual(doc.tables,before.tables);assert.deepEqual(doc.diary,before.diary);
});
test('迁入补全只占未注册字段，显式叶清空和父级清空不得复活', () => {
    for (const patch of [{location:{address:''}}, {location:null}, {location:{}}, {location:{latitude:null}}]) {
        const doc=base();save(doc,{location:{address:'人工地点',latitude:1,longitude:2},weather:{temperature:'24'}},20);save(doc,patch,30);
        const before=read(doc).details,original=source({details:{location:{address:'旧日记地点',latitude:9,longitude:8},weather:{condition:'sun',temperature:'15'}}});
        Native.addSource(doc,tableId,date,original,{fillMissingDetails:true},999999);
        assert.deepEqual(read(doc).details.location,before.location);assert.equal(read(doc).details.weather.temperature,'24');assert.equal(read(doc).details.weather.condition,'sun');
        assert.equal(read(doc).clocks['["weather","condition"]'],0);assert.equal(read(doc).updatedAt,999999);assert.deepEqual(read(doc).sources[0].snapshot,original.snapshot);
    }
});
test('另一端旧来源晚导入不覆盖并发人工地点或清空，双向合并保留全部来源', () => {
    for(const action of [{location:{address:'人工最新地点'}},{location:{address:''}},{location:null},{location:{latitude:null}}]){
        const manual=base(),importing=base();save(manual,{location:{address:'已知地点',latitude:1,longitude:2}},10);save(manual,action,20);
        const expected=read(manual).details.location,one=source({details:{location:{address:'陈旧地点',latitude:99,longitude:88},weather:{temperature:'18'}}}),two=source({id:'diary:two',snapshot:{content:'第二份完整快照'},details:{location:{address:'另一历史地点'},weather:{temperature:'12'}}});
        Native.addSource(importing,tableId,date,one,{fillMissingDetails:true},999999);Native.addSource(importing,tableId,date,two,{fillMissingDetails:true},1000000);
        assert.equal(read(importing).details.location.address,'陈旧地点');assert.ok(Object.values(read(importing).clocks).every(clock=>clock===0));
        const forward=Model.mergeDocs([manual,importing]),reverse=Model.mergeDocs([importing,manual]);assert.deepEqual(forward,reverse);
        assert.deepEqual(read(forward).details.location,expected);assert.equal(read(forward).sources.length,2);assert.deepEqual(read(forward).sources.map(record=>record.snapshot).sort((a,b)=>Model.stableStringify(a).localeCompare(Model.stableStringify(b))),[one.snapshot,two.snapshot].sort((a,b)=>Model.stableStringify(a).localeCompare(Model.stableStringify(b))));
        assert.equal(read(forward).updatedAt,1000000);
    }
});
test('完整legacy备份往返和墓碑清理保留独立来源ledger', () => {
    const doc=base();Native.addSource(doc,tableId,date,source(),{},100);save(doc,{weather:{temperature:'20'}},200);
    const legacy=Model.docToLegacy(doc),restored=Model.docFromLegacy(legacy.tables,legacy.customTags,123);
    assert.deepEqual(restored.calendarMetadata,doc.calendarMetadata);
    delete legacy.tables.routine.calendarMetadata;Model.applyLegacyChanges(doc,legacy.tables,legacy.customTags,300);assert.equal(read(doc).sources.length,1);
    doc.tables.routine.days[date]={deleted:true,updatedAt:100};doc.tables.routine={deleted:true,updatedAt:100};Model.purgeTombstones(doc,1e12,1);
    assert.equal(read(Model.normalizeDoc(doc)).sources.length,1);
});
test('元信息变化纳入同步指纹但不变日记section', async () => {
    const doc=base(),initial=await Engine.reconcileDocs({localDocs:[doc],remoteDocs:[],deviceId:'synthetic',now:200});
    save(doc,{location:{address:'Synthetic'}},201);
    const next=await Engine.reconcileDocs({localDocs:[doc],remoteDocs:[],deviceId:'synthetic',now:202});
    assert.notEqual(initial.fingerprint,next.fingerprint);assert.notEqual(initial.sectionFingerprints.calendarMetadata,next.sectionFingerprints.calendarMetadata);assert.equal(initial.sectionFingerprints.diary,next.sectionFingerprints.diary);
});
test('浏览器worker加载calendar ledger，缺模块会拒绝丢弃数据', () => {
    const sandbox={TextEncoder,TextDecoder,Buffer,console};sandbox.globalThis=sandbox;
    vm.createContext(sandbox);for(const name of ['diary-import-source','diary-native','calendar-journal','calendar-native','sync-model'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../shared',name+'.js'),'utf8'),sandbox);
    const doc=base();save(doc,{weather:{temperature:'20'}},200);assert.equal(sandbox.CalendarSyncModel.normalizeDoc(doc).calendarMetadata.routine[date].details.weather.temperature,'20');
    const missing={TextEncoder,TextDecoder,Buffer};missing.globalThis=missing;vm.createContext(missing);vm.runInContext(fs.readFileSync(path.join(__dirname,'../shared/sync-model.js'),'utf8'),missing);assert.throws(()=>missing.CalendarSyncModel.normalizeDoc(doc),/模块未加载/);
});
test('完整导出将仅存于日历来源的媒体纳入附件清单', async () => {
    const doc=base(),id='img_1234567890abcdef';Native.addSource(doc,tableId,date,source({snapshot:{title:'',content:'image',images:[id],attachments:[{id,kind:'image',mime:'image/png',name:'original.png'}]}}),{},100);
    assert.equal(Model.collectCellSourceEntries(doc)[0].images[0],id);
    const refs=Backup.references(doc);assert.ok(refs.some(x=>x.id===id&&x.required));
});
test('原日记source尾块和unknown数据逐字存档，返回值无法反向改原件', () => {
    const payload={version:1,sourceApp:'一本日记',batchId:'synthetic',recordId:'one',record:{text:' original\r\n',unknown:{preserve:[true,null,3]}},presentation:[],assets:[]};
    const record=source({snapshot:{content:Source.pack('Sleep',payload),details:{recordedAt:null,occurredAt:10},tags:['原标签']}}),doc=base();
    Native.addSource(doc,tableId,date,record,{},100);const output=read(doc);assert.equal(output.sources[0].snapshot.content,record.snapshot.content);output.sources[0].snapshot.content='edited';assert.equal(read(doc).sources[0].snapshot.content,record.snapshot.content);
});
test('完整备份恢复保留日历来源，验证失败不发布文档', async () => {
    const doc=base();Native.addSource(doc,tableId,date,source(),{},100);save(doc,{location:{address:'synthetic archive place'}},101);
    const mediaStore={ready:async()=>{},readFile:async()=>null,importFile:async()=>{},registerAttachment:async()=>{}};
    const bundle=await Backup.createBundle({doc,mediaStore,storageData:{synthetic:'only'}});let published;
    await Backup.restoreBundle(bundle,{currentDoc:base(),mediaStore,writeDoc:async value=>{published=value;}});assert.deepEqual(published.calendarMetadata,doc.calendarMetadata);
    const corrupted=clone(bundle);corrupted.doc.calendarMetadata.routine[date].sources[0].snapshot.content='tampered';published=null;
    await assert.rejects(Backup.restoreBundle(corrupted,{currentDoc:base(),mediaStore,writeDoc:async value=>{published=value;}}),/校验失败/);assert.equal(published,null);
});
test('无效元信息及不支持schema拒绝覆盖原数据', () => {
    const doc=base();Native.addSource(doc,tableId,date,source(),{},100);const before=clone(doc);
    assert.throws(()=>save(doc,{weather:{temperature:NaN}},102),/完整 JSON/);assert.deepEqual(doc,before);
    const corrupt=clone(doc);corrupt.calendarMetadata.routine[date].sources={lost:true};assert.throws(()=>Model.normalizeDoc(corrupt),/来源记录列表损坏/);
    const future=clone(doc);future.calendarMetadata.routine[date].version=2;assert.throws(()=>Model.mergeDocs([doc,future]),/先更新软件/);assert.deepEqual(doc,before);
});
test('冻结跨Java fixture与当前JS结果一致', () => {
    const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../mobile/android/app/src/test/resources/calendar-native-parity.json'),'utf8'));
    for(const order of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]])assert.deepEqual(Model.mergeDocs(order.map(i=>fixture.docs[i])).calendarMetadata,fixture.expected);
});
test('导入低优先级冻结fixture与当前JS/Java合并约定一致', () => {
    const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../mobile/android/app/src/test/resources/calendar-native-import-priority.json'),'utf8'));
    for(const item of fixture.cases)for(const order of [[0,1],[1,0]])assert.deepEqual(Model.mergeDocs(order.map(i=>item.docs[i])).calendarMetadata,item.expected,item.name);
});
