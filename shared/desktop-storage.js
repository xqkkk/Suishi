/*
 * 电脑端本机存储：SQLite 数据库（chronicle.db），按记录保存。
 *
 * 以前所有数据放在一个 JSON 文件（calendar_storage.json）里，改任何一处都把二十多 MB 整份重写。
 * 现在一篇日记、一条日历记录信息、一个表格各是数据库里的一行（拆分规则见 record-store.js），保存时只写变了的行，
 * 多项修改放在同一个事务里：要么全部写进去，要么一项都不写。对外仍是原来的 getItem / setItem 接口。
 * 纯界面偏好（窗口、主题、字号等）仍放在旁边的小文件 ui-preferences.json，不进数据库。
 *
 * 第一次用新版本启动时把旧 JSON 文件导入数据库，读回逐项核对一致后才启用；旧文件改名留存，不删除。
 */
(function(root,factory){let Records=root&&root.ChronicleRecordStore;if(!Records&&typeof require==='function')Records=require('./record-store');const api=factory(Records,typeof require==='function'?require:root&&root.require);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ChronicleDesktopStorage=api;})(typeof globalThis!=='undefined'?globalThis:this,function(Records,nodeRequire){
    'use strict';
    const T=(text,params,context)=>{let lib=globalThis.ChronicleI18n;if(!lib&&typeof require==='function'){try{lib=require('./i18n.js');}catch(_){lib=null;}}return lib?lib.t(text,params,context):String(text).replace(/\{(\w+)(?:\|\w+)?\}/g,(whole,name)=>params&&Object.prototype.hasOwnProperty.call(params,name)?String(params[name]??''):whole);};
    const UI_KEYS=new Set(['chronicleLanguage','chronicleMemoSort','activeWorkspace','currentTableId','calendarPage','calendarBookPages','todoTargetPages','todoFilter','todoSort','todoPanelCollapsed','globalFontSize','widgetOpacity','cellAspectRatio','journalView','journalRecordKind','diaryOnThisDayState','journalFontSize','journalFontFamily','journalFirstLineIndent','journalTheme','chronicleTheme','chronicleFontSettings','journalDefaultTemplate','journalMapMode','journalMapAllowed','upcomingFeatureEnabled','overdueFeatureEnabled','pendingSyncTimestamp','pendingLegacyChanges']);
    // 2.41.0 曾把日记草稿单独放在 local-drafts.json；数据库里写一小行很便宜，草稿回到数据库，旧小文件在导入时并入。
    const DRAFT_KEYS=['chronicleDiaryDrafts'];
    const DATABASE_NAME='chronicle.db',SCHEMA_VERSION=1;
    const SCHEMA=[
        'CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID',
        // 零散的小项：值按 JSON 字符串存，任何字符都能原样取回。
        'CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID',
        // 大文档：根一行，其余每条记录一行；id 递增，读出来的先后就是写入的先后。
        'CREATE TABLE IF NOT EXISTS doc_roots(doc TEXT PRIMARY KEY,value TEXT NOT NULL,layout INTEGER NOT NULL) WITHOUT ROWID',
        'CREATE TABLE IF NOT EXISTS doc_records(id INTEGER PRIMARY KEY,doc TEXT NOT NULL,path TEXT NOT NULL,value TEXT NOT NULL,UNIQUE(doc,path))'
    ];
    const sibling=(dataFile,name)=>dataFile.replace(/[^/\\]+$/,name);
    const databaseFileFor=dataFile=>sibling(dataFile,DATABASE_NAME);
    const draftFileFor=dataFile=>sibling(dataFile,'local-drafts.json');
    const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
    function same(a,b){
        if(a===b)return true;
        if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((item,index)=>same(item,b[index]));
        if(!plain(a)||!plain(b))return false;
        const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(key=>Object.prototype.hasOwnProperty.call(b,key)&&same(a[key],b[key]));
    }
    function sqliteModule(given){
        if(given)return given;
        if(typeof nodeRequire!=='function')throw new Error(T('当前环境没有 SQLite，无法打开本机数据'));
        return nodeRequire('node:sqlite');
    }
    function openDatabase(sqlite,file,readOnly){
        const db=new sqlite.DatabaseSync(file,readOnly?{readOnly:true}:{});
        try{
            // 主进程导出备份时会同时读这个库；遇到对方正在写就等一会儿，不直接报错。
            db.exec('PRAGMA busy_timeout=5000');
            if(!readOnly){
                // 回滚日志模式：程序退出后数据库就是单独一个文件，整个目录拷走即可用。
                db.exec('PRAGMA journal_mode=DELETE');db.exec('PRAGMA synchronous=FULL');
                for(const statement of SCHEMA)db.exec(statement);
            }
            const version=db.prepare("SELECT value FROM meta WHERE key='schema'").get();
            if(version&&Number(version.value)>SCHEMA_VERSION)throw new Error(T('本机数据由更新版本的岁时创建，请先升级程序'));
            if(!version&&!readOnly)db.prepare("INSERT INTO meta(key,value) VALUES('schema',?)").run(String(SCHEMA_VERSION));
            return db;
        }catch(error){try{db.close();}catch(_){/* 保留原始错误 */}throw error;}
    }
    /** 一项数据在内存里的样子：普通文本，或拆好的文档。 */
    function entryFor(key,text){
        const rules=Records.layout(key);
        if(rules){
            // 约定是 JSON 的大文档才拆；解析不了的内容原样当文本保存，不丢。
            let value,parsed=false;try{value=JSON.parse(text);parsed=true;}catch(_){/* 当普通文本 */}
            if(parsed)return{kind:'doc',state:Records.snapshot(value,rules)};
        }
        return{kind:'text',text};
    }
    const entryText=entry=>entry.kind==='doc'?JSON.stringify(Records.materialize(entry.state)):entry.text;
    function entriesEqual(a,b){
        if(!a||!b)return !a&&!b;
        if(a.kind!==b.kind)return false;
        return a.kind==='text'?a.text===b.text:!Records.diff(a.state,b.state).changed;
    }
    function readDatabase(db){
        const entries=new Map(),stale=new Set(),docs=new Map();
        for(const row of db.prepare('SELECT key,value FROM kv').all())entries.set(row.key,{kind:'text',text:JSON.parse(row.value)});
        for(const row of db.prepare('SELECT doc,value,layout FROM doc_roots').all()){
            if(entries.has(row.doc))throw new Error(T('本机数据库内容不一致：{key}',{key:row.doc}));
            const state={rootText:row.value,records:new Map()};docs.set(row.doc,state);entries.set(row.doc,{kind:'doc',state});
            if(row.layout!==Records.LAYOUT_VERSION)stale.add(row.doc);
        }
        for(const row of db.prepare('SELECT doc,path,value FROM doc_records ORDER BY id').all()){
            const state=docs.get(row.doc);if(!state)throw new Error(T('本机数据库内容不一致：{key}',{key:row.doc}));
            state.records.set(row.path,row.value);
        }
        return{entries,stale};
    }
    /** 在一个事务里把若干项从“库里现在的样子”改成“想要的样子”。失败时整体回滚，库保持原样。 */
    function writeEntries(db,changes){
        db.exec('BEGIN IMMEDIATE');
        try{
            const dropDoc=key=>{db.prepare('DELETE FROM doc_records WHERE doc=?').run(key);db.prepare('DELETE FROM doc_roots WHERE doc=?').run(key);};
            for(const{key,have,want}of changes){
                if(!want||want.kind==='text'){
                    if(have&&have.kind==='doc')dropDoc(key);
                    if(want)db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,JSON.stringify(want.text));
                    else db.prepare('DELETE FROM kv WHERE key=?').run(key);
                    continue;
                }
                if(have&&have.kind==='text')db.prepare('DELETE FROM kv WHERE key=?').run(key);
                const change=Records.diff(have&&have.kind==='doc'?have.state:null,want.state);
                if(change.rootText!==null||!have||have.kind!=='doc'||want.relayout)db.prepare('INSERT INTO doc_roots(doc,value,layout) VALUES(?,?,?) ON CONFLICT(doc) DO UPDATE SET value=excluded.value,layout=excluded.layout').run(key,want.state.rootText,Records.LAYOUT_VERSION);
                if(change.deletes.length){const remove=db.prepare('DELETE FROM doc_records WHERE doc=? AND path=?');for(const path of change.deletes)remove.run(key,path);}
                if(change.upserts.length){const upsert=db.prepare('INSERT INTO doc_records(doc,path,value) VALUES(?,?,?) ON CONFLICT(doc,path) DO UPDATE SET value=excluded.value');for(const[path,value]of change.upserts)upsert.run(key,path,value);}
            }
            db.exec('COMMIT');
        }catch(error){try{db.exec('ROLLBACK');}catch(_){/* 事务没开成或已回滚 */}throw error;}
    }
    function readDraftFile(fs,file){
        if(!fs.existsSync(file))return{};
        try{const value=JSON.parse(fs.readFileSync(file,'utf8'));if(plain(value))return value;}catch(_){/* 读不懂就不用它 */}
        return{};
    }
    /** 读旧的 JSON 数据文件（含 2.41.0 的草稿小文件）。文件损坏时抛错，不当成空数据。 */
    function readLegacyFile(fs,dataFile){
        const storage=JSON.parse(fs.readFileSync(dataFile,'utf8'))||{};
        if(!plain(storage))throw new Error(T('旧数据文件格式无效'));
        const drafts=readDraftFile(fs,draftFileFor(dataFile));
        for(const key of DRAFT_KEYS)if(Object.hasOwn(drafts,key)){if(drafts[key]===null)delete storage[key];else storage[key]=String(drafts[key]);}
        return storage;
    }
    // Windows 上杀毒或索引程序可能短暂占着刚写完的文件，改名会被拒绝；稍等再试几次。
    function rename(fs,from,to){
        for(let attempt=0;;attempt++){
            try{fs.renameSync(from,to);return;}
            catch(error){
                if(attempt>=20||!['EPERM','EBUSY','EACCES'].includes(error&&error.code))throw error;
                try{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);}catch(_){/* 环境不支持等待就直接重试 */}
            }
        }
    }
    function aside(fs,file,label){
        if(!fs.existsSync(file))return null;
        const base=file.replace(/\.json$/,''),stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z');
        let target=base+'.'+label+'.json';if(fs.existsSync(target))target=base+'.'+label+'-'+stamp+'.json';
        for(let index=1;fs.existsSync(target);index++)target=base+'.'+label+'-'+stamp+'-'+index+'.json';
        rename(fs,file,target);return target;
    }
    function fingerprint(text){let a=2166136261,b=5381;for(let index=0;index<text.length;index++){const code=text.charCodeAt(index);a=Math.imul(a^code,16777619);b=(Math.imul(b,33)+code)|0;}return text.length+':'+(a>>>0).toString(16)+':'+(b>>>0).toString(16);}
    /**
     * 把旧 JSON 文件导入数据库。先写进临时库、重新打开读回、逐项核对，全部一致才改名成正式库；
     * 任何一步失败都不留下半成品，旧文件原封不动，下次启动重试。
     */
    function importLegacy(fs,sqlite,dataFile){
        const sourceText=fs.readFileSync(dataFile,'utf8'),storage=readLegacyFile(fs,dataFile),databaseFile=databaseFileFor(dataFile);
        const temporary=databaseFile+'.importing-'+Date.now();
        const cleanup=()=>{for(const suffix of ['','-journal','-wal','-shm'])try{if(fs.existsSync(temporary+suffix))fs.unlinkSync(temporary+suffix);}catch(_){/* 下次导入会换一个名字 */}};
        cleanup();
        try{
            let db=openDatabase(sqlite,temporary,false);
            try{
                const changes=[];
                for(const[key,value]of Object.entries(storage)){if(UI_KEYS.has(key)||typeof value!=='string')continue;changes.push({key,have:null,want:entryFor(key,value)});}
                writeEntries(db,changes);
                db.prepare("INSERT INTO meta(key,value) VALUES('importedFrom',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(fingerprint(sourceText));
            }finally{db.close();}
            db=openDatabase(sqlite,temporary,true);
            try{
                const stored=readDatabase(db).entries;let expected=0;
                for(const[key,value]of Object.entries(storage)){
                    if(UI_KEYS.has(key)||typeof value!=='string')continue;expected++;
                    const entry=stored.get(key);if(!entry)throw new Error(T('导入核对失败：缺少 {key}',{key}));
                    const matches=entry.kind==='doc'?same(Records.materialize(entry.state),JSON.parse(value)):entry.text===value;
                    if(!matches)throw new Error(T('导入核对失败：{key} 与原文件不一致',{key}));
                }
                if(stored.size!==expected)throw new Error(T('导入核对失败：项数不一致'));
            }finally{db.close();}
            rename(fs,temporary,databaseFile);
        }catch(error){cleanup();throw error;}
        // 旧文件改名留存。非字符串、界面偏好等没有导入的内容仍在这份旧文件里。
        // 数据库此时已经核对无误并就位；万一改名没成，不影响使用，下次启动会认出这份旧文件并再改一次。
        try{aside(fs,dataFile,'before-sqlite');aside(fs,draftFileFor(dataFile),'before-sqlite');}catch(_){/* 下次启动处理 */}
    }
    /** 数据库已经在用、旁边又出现一份 JSON 数据文件：导入时中断留下的源文件，或是后来放进来的。都改名留存，不合并、不删除。 */
    function setAsideStrayLegacy(fs,db,dataFile){
        if(!fs.existsSync(dataFile))return;
        let imported=false;
        try{const mark=db.prepare("SELECT value FROM meta WHERE key='importedFrom'").get();imported=Boolean(mark&&mark.value===fingerprint(fs.readFileSync(dataFile,'utf8')));}catch(_){/* 读不了就按“后来放进来的”处理 */}
        // 改名不成不影响使用（数据以数据库为准），下次启动再试。
        try{aside(fs,dataFile,imported?'before-sqlite':'not-imported');if(imported)aside(fs,draftFileFor(dataFile),'before-sqlite');}catch(_){/* 下次启动处理 */}
    }
    function create({fs,dataFile,browserStore,sqlite:givenSqlite}){
        const sqlite=sqliteModule(givenSqlite),databaseFile=databaseFileFor(dataFile),preferenceFile=sibling(dataFile,'ui-preferences.json');
        let preferences={},depth=0,prefsDirty=false,sequence=0;const revisions=new Map(),dirty=new Set();
        const importedPreferences={};
        if(!fs.existsSync(databaseFile)&&fs.existsSync(dataFile)){
            // 旧文件里若夹着界面偏好（很早的版本），照旧由偏好文件接管。
            const legacy=readLegacyFile(fs,dataFile);for(const key of UI_KEYS)if(typeof legacy[key]==='string')importedPreferences[key]=legacy[key];
            importLegacy(fs,sqlite,dataFile);
        }
        const db=openDatabase(sqlite,databaseFile,false);
        let memory,disk;
        try{
            setAsideStrayLegacy(fs,db,dataFile);
            const loaded=readDatabase(db);disk=loaded.entries;memory=new Map(disk);
            // 拆分规则更新过：按新规则重拆，下一次保存时写回。
            for(const key of loaded.stale){const entry=disk.get(key);memory.set(key,{kind:'doc',relayout:true,state:Records.snapshot(Records.materialize(entry.state),Records.layout(key))});dirty.add(key);}
            if(fs.existsSync(preferenceFile))preferences=JSON.parse(fs.readFileSync(preferenceFile,'utf8'))||{};
        }catch(error){try{db.close();}catch(_){/* 保留原始错误 */}throw error;}
        // 界面偏好：偏好文件优先（值为 null 表示已删除），其次是旧数据文件里夹带的。
        const ui=new Map();
        for(const key of UI_KEYS){
            if(Object.hasOwn(preferences,key)){if(preferences[key]!==null)ui.set(key,String(preferences[key]));}
            // 旧文件已经改名，这些偏好从此只存在偏好文件里：现在就记进去。
            else if(Object.hasOwn(importedPreferences,key)){ui.set(key,importedPreferences[key]);preferences[key]=importedPreferences[key];prefsDirty=true;}
        }
        function atomic(file,value){const temporary=file+'.tmp-'+Date.now()+'-'+(++sequence);try{fs.writeFileSync(temporary,JSON.stringify(value),{encoding:'utf8',mode:0o600});fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}}
        function commit(view,keys){
            const changes=[];for(const key of keys){const have=disk.get(key)||null,want=view.get(key)||null;if(!entriesEqual(have,want)||want&&want.relayout)changes.push({key,have,want});}
            if(changes.length)writeEntries(db,changes);
            for(const key of keys){const want=view.get(key);if(want){if(want.relayout)delete want.relayout;disk.set(key,want);}else disk.delete(key);}
        }
        function flush(){
            if(depth)return;
            if(dirty.size){commit(memory,[...dirty]);dirty.clear();}
            if(prefsDirty){atomic(preferenceFile,preferences);prefsDirty=false;}
        }
        const bump=key=>revisions.set(key,(revisions.get(key)||0)+1);
        function setUi(key,text){
            if(text===null?!ui.has(key):ui.get(key)===text){flush();return false;}
            if(text===null)ui.delete(key);else ui.set(key,text);
            preferences[key]=text;prefsDirty=true;bump(key);flush();return true;
        }
        function store(key,entry){
            if(entriesEqual(memory.get(key)||null,entry)){flush();return false;}
            if(entry)memory.set(key,entry);else memory.delete(key);
            dirty.add(key);bump(key);flush();return true;
        }
        function setItem(key,value){const text=String(value);return UI_KEYS.has(key)?setUi(key,text):store(key,entryFor(key,text));}
        function removeItem(key){return UI_KEYS.has(key)?setUi(key,null):store(key,null);}
        function getItem(key){if(UI_KEYS.has(key))return ui.has(key)?ui.get(key):null;const entry=memory.get(key);return entry?entryText(entry):null;}
        /** 直接取文档对象（每次都是新对象），省去“拼成整段文本再解析”。不是拆分保存的键返回 undefined。 */
        function getDocument(key){const entry=memory.get(key);if(!entry)return null;return entry.kind==='doc'?Records.materialize(entry.state):undefined;}
        /** 直接保存文档对象，省去调用方先把整份文档转成文本。只接受有拆分规则的键。 */
        function setDocument(key,value){const rules=Records.layout(key);if(!rules||UI_KEYS.has(key))throw new Error(T('这一项不是按记录保存的文档'));return store(key,{kind:'doc',state:Records.snapshot(value,rules)});}
        function batch(action){depth++;try{return action();}finally{depth--;flush();}}
        // 一组相关的业务数据在同一个事务里落盘，成功之后才更新内存里的基线和修订号；
        // 失败时内存不变，同步看不到没有写成的修改。之前没写成的其他项会搭这次事务一起写。
        function setItemsAtomic(values){
            if(depth)throw new Error(T('不能在其他本机保存事务中提交日历'));
            const view=new Map(memory),keys=[];
            for(const[key,value]of Object.entries(values||{})){
                if(UI_KEYS.has(key))throw new Error(T('日历事务只接受业务数据'));
                const entry=entryFor(key,String(value));if(!entriesEqual(memory.get(key)||null,entry)){view.set(key,entry);keys.push(key);}
            }
            if(!keys.length){flush();return false;}
            commit(view,[...new Set([...dirty,...keys])]);
            memory=view;dirty.clear();for(const key of keys)bump(key);
            return true;
        }
        function close(){try{flush();}finally{db.close();}}
        const api={mode:'file',path:databaseFile,legacyPath:dataFile,preferencePath:preferenceFile,getItem,setItem,removeItem,getDocument,setDocument,batch,setItemsAtomic,flush,close,getRevision:key=>revisions.get(key)||0};
        if(!memory.has('calendarTables')&&browserStore?.getItem('calendarTables'))batch(()=>{for(const key of ['calendarTables','currentTableId','globalFontSize','widgetOpacity','cellAspectRatio','customTags']){const value=browserStore.getItem(key);if(value!==null)setItem(key,value);}});
        else flush();
        return api;
    }
    /**
     * 供主进程和工具读取全部数据，得到与旧 JSON 文件相同形状的 { 键: 文本 }。
     * 有数据库读数据库（只读打开，不改动任何东西）；还没有数据库时读旧文件。
     */
    function readFile(fs,dataFile,givenSqlite){
        const databaseFile=databaseFileFor(dataFile);
        if(!fs.existsSync(databaseFile))return readLegacyFile(fs,dataFile);
        const db=openDatabase(sqliteModule(givenSqlite),databaseFile,true);
        try{const out={};for(const[key,entry]of readDatabase(db).entries)out[key]=entryText(entry);return out;}
        finally{db.close();}
    }
    // internals：只给测试和只读的核对脚本用（例如在内存数据库里演练一遍导入）。
    return{create,readFile,databaseFileFor,DATABASE_NAME,DRAFT_KEYS:[...DRAFT_KEYS],UI_KEYS:[...UI_KEYS],internals:{openDatabase,readDatabase,writeEntries,entryFor,entryText,same}};
});
