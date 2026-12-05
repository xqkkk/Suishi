'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { migrate, fileInventory } = require('./windows-import-data.cjs');
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-win-migrate-'));
    t.after(() => fs.rmSync(root, {recursive:true,force:true}));
    const old = path.join(root, 'old'), next = path.join(root, 'new'); fs.mkdirSync(old);fs.mkdirSync(next);
    fs.writeFileSync(path.join(next,'release-manifest.json'),'{}');
    fs.writeFileSync(path.join(old,'calendar_storage.json'),JSON.stringify({diary:'synthetic fixture'}));
    fs.writeFileSync(path.join(old,'sync-config.json'),'synthetic-secret-do-not-log');
    fs.writeFileSync(path.join(old,'ui-preferences.json'),JSON.stringify({theme:'dusk',workspace:'memo',pendingSyncTimestamp:123}));
    for (const dir of ['media','memos-v1','usage-v1']) { fs.mkdirSync(path.join(old,dir));fs.writeFileSync(path.join(old,dir,'fixture.bin'),Buffer.from([0,1,2,3])); }
    return {root,old,next};
}
test('copy-only migration verifies all records, settings and attachments, source unchanged',t=>{
    const {old,next}=fixture(t),before=fileInventory(old),result=migrate(old,next);
    assert.equal(result.copiedFiles,6);assert.deepEqual(fileInventory(next),before);assert.deepEqual(fileInventory(old),before);
    const receipt=JSON.parse(fs.readFileSync(path.join(next,'data-import-receipt.json')));
    assert.equal(receipt.sourceUnchanged,true);assert.equal(JSON.stringify(receipt).includes('synthetic-secret'),false);
});
test('existing new data is never overwritten',t=>{
    const {old,next}=fixture(t);fs.writeFileSync(path.join(next,'calendar_storage.json'),'NEW');
    assert.throws(()=>migrate(old,next),/已经有数据/);assert.equal(fs.readFileSync(path.join(next,'calendar_storage.json'),'utf8'),'NEW');
});
test('active old process stops copying',t=>{
    const {old,next}=fixture(t);assert.throws(()=>migrate(old,next,{assertNotRunning:()=>{throw Error('still running');}}),/still running/);
    assert.deepEqual(fs.readdirSync(next),['release-manifest.json']);
});
test('changed source during copy is never promoted',t=>{
    const {old,next}=fixture(t);let calls=0;
    assert.throws(()=>migrate(old,next,{assertNotRunning:()=>{if(++calls===2)fs.writeFileSync(path.join(old,'calendar_storage.json'),'edited meanwhile');}}),/发生了变化/);
    assert.equal(fs.existsSync(path.join(next,'calendar_storage.json')),false);assert.equal(fs.readFileSync(path.join(old,'calendar_storage.json'),'utf8'),'edited meanwhile');
});
test('symlinked user data stops migration without dereferencing',t=>{
    const {root,old,next}=fixture(t);fs.writeFileSync(path.join(root,'outside'),'outside');fs.symlinkSync(path.join(root,'outside'),path.join(old,'media','link'));
    assert.throws(()=>migrate(old,next),/包含链接/);assert.equal(fs.existsSync(path.join(next,'calendar_storage.json')),false);
});
test('nested/same source and destination are rejected',t=>{
    const {old,next}=fixture(t);assert.throws(()=>migrate(old,old),/分开的/);const nested=path.join(old,'new');fs.mkdirSync(nested);assert.throws(()=>migrate(old,nested),/分开的/);
});
test('unrelated files, program files and backups are not copied',t=>{
    const {old,next}=fixture(t);fs.writeFileSync(path.join(old,'Chronicle.exe'),'old code');fs.writeFileSync(path.join(old,'private-notes.txt'),'unrelated');
    migrate(old,next);assert.equal(fs.existsSync(path.join(next,'Chronicle.exe')),false);assert.equal(fs.existsSync(path.join(next,'private-notes.txt')),false);assert.equal(fs.existsSync(path.join(old,'private-notes.txt')),true);
});
test('old installations are found by their data, whether the program is Chronicle.exe, Suishi.exe or 我的日历.exe',t=>{
    for (const program of ['Chronicle.exe','Suishi.exe','我的日历.exe']) {
        const {old,next}=fixture(t);fs.writeFileSync(path.join(old,program),'MZold program');fs.writeFileSync(path.join(next,'Suishi.exe'),'MZnew program');
        fs.writeFileSync(path.join(old,'chronicle.db'),Buffer.from('synthetic sqlite bytes'));
        const before=fileInventory(old),result=migrate(old,next);
        assert.equal(result.copiedFiles,7,program);assert.deepEqual(fileInventory(next),before);assert.deepEqual(fileInventory(old),before);
        if (program !== 'Suishi.exe') assert.equal(fs.existsSync(path.join(next,program)),false,program);
        assert.equal(fs.readFileSync(path.join(next,'Suishi.exe'),'utf8'),'MZnew program');assert.equal(fs.readFileSync(path.join(old,program),'utf8'),'MZold program');
    }
});
test('database-era data is copied: chronicle.db with its journal, old JSON and draft file when present; a folder without either store is refused',t=>{
    const {old,next}=fixture(t);
    fs.writeFileSync(path.join(old,'chronicle.db'),Buffer.from('synthetic sqlite bytes'));fs.writeFileSync(path.join(old,'chronicle.db-journal'),Buffer.from('synthetic hot journal'));
    fs.writeFileSync(path.join(old,'local-drafts.json'),'{"chronicleDiaryDrafts":"{}"}');
    const before=fileInventory(old),result=migrate(old,next);
    assert.equal(result.copiedFiles,9);assert.deepEqual(fileInventory(next),before);
    assert.deepEqual(fs.readFileSync(path.join(next,'chronicle.db-journal')),Buffer.from('synthetic hot journal'),'异常退出留下的日志必须随数据库一起带走');
    // 只有数据库、没有旧 JSON 的目录同样可以导入。
    const second=fixture(t);fs.rmSync(path.join(second.old,'calendar_storage.json'));fs.writeFileSync(path.join(second.old,'chronicle.db'),Buffer.from('db only'));
    assert.equal(migrate(second.old,second.next).copiedFiles,6);assert.equal(fs.existsSync(path.join(second.next,'chronicle.db')),true);
    // 新目录里已经有数据库：不覆盖、不混合。
    const third=fixture(t);fs.writeFileSync(path.join(third.next,'chronicle.db'),'NEW');
    assert.throws(()=>migrate(third.old,third.next),/已经有数据/);assert.equal(fs.readFileSync(path.join(third.next,'chronicle.db'),'utf8'),'NEW');
    // 两种数据都没有：拒绝。
    const empty=fixture(t);fs.rmSync(path.join(empty.old,'calendar_storage.json'));
    assert.throws(()=>migrate(empty.old,empty.next),/没有岁时数据.*Chronicle\.exe 或 Suishi\.exe/);
});
