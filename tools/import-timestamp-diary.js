#!/usr/bin/env node
'use strict';
// Offline importer: the app, credentials and WebDAV transport are never loaded.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');
const Guard = require('./migrate-native-diary');
const Importers = require('../shared/diary-importers');
const Backup = require('../shared/diary-backup');
const Media = require('../shared/media-store');
const Native = require('../shared/diary-native');
const Model = require('../shared/sync-model');
const clone = value => JSON.parse(JSON.stringify(value));
const digest = Guard.sha256;
function requireThat(condition, code) { if (!condition) throw new Error(code); }
function json(bytes, label) { try { return JSON.parse(bytes.toString('utf8')); } catch (_) { throw new Error(label + ': invalid JSON'); } }
function read(file) { const stat=fs.lstatSync(file);requireThat(stat.isFile()&&!stat.isSymbolicLink(),'Input is not a regular file');return fs.readFileSync(file); }
function write(file, bytes, exclusive=false) {
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    const target=exclusive?file:file+'.out-'+crypto.randomBytes(8).toString('hex'),fd=fs.openSync(target,'wx',0o600);
    try{fs.fchmodSync(fd,0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    if(!exclusive)fs.renameSync(target,file);
}
function writeJson(file,value,exclusive=false){write(file,JSON.stringify(value,null,2)+'\n',exclusive);}
function omit(value,keys){return Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));}
function inventory(directory){return Guard.hashMediaDirectory(directory).filter(file=>path.basename(file.filename)!=='.DS_Store');}
function sourceInputs(options){
    const files=inventory(options.sourceDir),zips=files.filter(file=>/\.zip$/i.test(file.filename));
    requireThat(zips.length===1,'Source directory must contain exactly one ZIP');
    const additionalMedia={};for(const file of files)if(/\.(png|jpe?g|webp|heic|gif)$/i.test(file.filename))additionalMedia[file.filename]=read(path.join(options.sourceDir,file.filename));
    let mapping=null,authorizationBytes=null;
    if(options.allowMediaSubstitution){
        requireThat(options.substitutionMap,'Substitution needs an explicit --media-substitution-map');
        authorizationBytes=read(options.substitutionMap);mapping=json(authorizationBytes,'Substitution mapping');requireThat(mapping&&typeof mapping==='object'&&!Array.isArray(mapping),'Invalid substitution mapping');
        requireThat(Object.keys(mapping).length>0,'Empty substitution mapping');
    }else requireThat(!options.substitutionMap,'Substitution mapping requires --allow-media-substitution');
    const mediaSubstitutions={};
    for(const [md5,item]of Object.entries(mapping||{})){
        requireThat(item&&item.acknowledged===true&&typeof item.reason==='string'&&item.reason.trim(),'Substitution is not acknowledged');
        requireThat(/^(?:[a-f0-9]{32}|[A-Za-z0-9+/]{22}==)$/i.test(md5),'Invalid expected image digest');
        requireThat(typeof item.file==='string'&&files.some(file=>file.filename===item.file)&&/\.(png|jpe?g|webp|heic|gif)$/i.test(item.file),'Substitution must reference an inventoried source image');
        mediaSubstitutions[md5]={name:item.file,bytes:read(path.join(options.sourceDir,item.file)),acknowledged:true,reason:item.reason};
    }
    return{files,zipFile:zips[0],zip:read(path.join(options.sourceDir,zips[0].filename)),additionalMedia,mediaSubstitutions,mapping,authorizationBytes};
}
function safeName(name){requireThat(typeof name==='string'&&/^[A-Za-z0-9_.-]+$/.test(name)&&!name.includes('..'),'Unsafe staged media name');return name;}
function memoryMedia(existingDir){
    const written=new Map();
    const internal=name=>name==='.chronicle-media-state.json'||name==='.chronicle-media-state.backup.json';
    const storage={
        async readBase64(name){safeName(name);if(written.has(name))return written.get(name).toString('base64');if(internal(name))return null;
            const file=existingDir&&path.join(existingDir,name);return file&&fs.existsSync(file)?read(file).toString('base64'):null;},
        async write(name,data){written.set(safeName(name),Buffer.from(data));},
        async has(name){return(await this.readBase64(name))!==null;},
        async list(){return[...new Set([...(existingDir?fs.readdirSync(existingDir):[]),...written.keys()])];},
        async remove(name){written.delete(name);}
    };
    const media=Media.create({storage,autoFlush:false,getWebdav:()=>null});
    return{media,written,files(){return new Map([...written].filter(([name])=>!internal(name)));}};
}
function csvRows(text){
    const rows=[];let row=[],cell='',quoted=false;
    for(let i=0;i<text.length;i++){
        const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
        else if(c===','&&!quoted){row.push(cell);cell='';}
        else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';}
        else cell+=c;
    }
    requireThat(!quoted,'Malformed CSV quotation');if(cell||row.length){row.push(cell);rows.push(row);}return rows;
}
function compareCsv(sourceDir,files,plan){
    const csv=files.filter(file=>/\.csv$/i.test(file.filename)),events=plan.entries.filter(e=>e.details?.recordKind==='event');
    const types=new Map(plan.entries.filter(e=>e.details?.recordKind==='event-type').map(e=>[e.id,e.details.eventType]));
    let matched=0,roundings=0;const used=new Set(),groups=[];
    for(const file of csv){
        const rows=csvRows(read(path.join(sourceDir,file.filename)).toString('utf8').replace(/^\uFEFF/,''));requireThat(rows.length>0,'Empty CSV');
        const headers=rows.shift(),name=path.basename(file.filename,'.csv'),timeIndex=headers.indexOf('时间'),remarkIndex=headers.indexOf('备注');
        requireThat(timeIndex>=0&&remarkIndex>=0,'Unrecognized CSV columns');
        let count=0;
        for(const row of rows){
            requireThat(row.length===headers.length,'CSV row width mismatch');
            const candidates=events.filter(entry=>{const type=types.get(entry.details.event.typeId),parts=Native.dateTimeParts(entry.details.occurredAt,entry.details.timeZone);return type?.name===name&&parts&&parts.inputDate+' '+parts.time===row[timeIndex];});
            requireThat(candidates.length===1,'CSV row cannot be uniquely matched to database');const entry=candidates[0],event=entry.details.event;
            requireThat(!used.has(entry.id),'Duplicate CSV event');requireThat((entry.content||'')===row[remarkIndex],'CSV remark differs from database');
            if(['number','counter'].includes(event.kind)){
                const displayed=row[0];requireThat(!event.unit||displayed.endsWith(event.unit),'CSV numeric unit differs');
                const number=Number(event.unit?displayed.slice(0,-event.unit.length):displayed);requireThat(Number.isFinite(number),'Invalid CSV number');
                requireThat(number===event.value||Math.fround(number)===event.value,'CSV numeric value differs from database');if(number!==event.value)roundings++;
            }else if(event.kind==='choice')requireThat(row[0]===event.optionLabels.join('、'),'CSV option label differs from exact database option ID');
            else if(event.kind==='location'){
                const location=event.location||{};for(const[label,key]of[['地名','name'],['城市','city'],['地址','address']]){const i=headers.indexOf(label);requireThat(i>=0&&row[i]===(location[key]||''),'CSV location text differs');}
                const raw=row[headers.indexOf('坐标')]||'',values=(raw.match(/[+-]?\d+(?:\.\d+)?/g)||[]).map(Number).sort((a,b)=>a-b),expected=[location.latitude,location.longitude].sort((a,b)=>a-b);
                requireThat(equal(values,expected),'CSV coordinate pair differs');
            }else throw new Error('CSV event kind is not supported for lossless comparison');
            used.add(entry.id);matched++;count++;
        }
        groups.push({fileSha256:file.sha256,rows:count});
    }
    requireThat(csv.length>0&&matched===events.length,'CSV/database event coverage is incomplete');
    return{files:csv.length,rows:matched,allDatabaseEventsMatched:true,float32DisplayRoundings:roundings,groups};
}
function sameSource(existing,prepared){
    if(existing.deleted)return true;
    const a=Native.detailsForEntry(existing).compat?.timestamp,b=prepared.details?.compat?.timestamp;
    return a&&b&&a.table===b.table&&String(a.record?._id||a.record?.id)===String(b.record?._id||b.record?.id);
}
function preserveExisting(before,after){
    requireThat(equal(omit(before,['diary']),omit(after,['diary'])),'Import changed non-diary document fields');
    requireThat(equal(omit(before.diary,['entries']),omit(after.diary,['entries'])),'Import changed existing diary catalogs');
    for(const[id,entry]of Object.entries(before.diary.entries))requireThat(equal(entry,after.diary.entries[id]),'Import changed an existing diary entry');
}
function draftStorage(storage){return Object.fromEntries(['chronicleDiaryDrafts','chronicleMobileDiaryDrafts'].filter(key=>Object.hasOwn(storage,key)).map(key=>[key,storage[key]]));}
function privatePlan(plan){return{...plan,entries:plan.entries.map(entry=>({...entry,media:(entry.media||[]).map(media=>({...omit(media,['bytes']),bytesLength:media.bytes.length,bytesSha256:digest(Buffer.from(media.bytes))}))}))};}
function verifySources(options,sources){requireThat(equal(inventory(options.sourceDir),sources.files),'Source files changed while preparing import');if(sources.authorizationBytes)requireThat(digest(read(options.substitutionMap))===digest(sources.authorizationBytes),'Substitution authorization changed');}
async function prepare(options,deps={}){
    const before=read(options.storagePath),beforeSha=digest(before),storage=json(before,'Storage');requireThat(typeof storage.syncDoc==='string','Storage has no syncDoc');
    const originalDoc=json(Buffer.from(storage.syncDoc),'syncDoc');requireThat(originalDoc.diary?.entries,'Storage has no diary entries');
    const mediaBefore=Guard.hashMediaDirectory(options.mediaDir),sources=sourceInputs(options),parse=deps.parse||Importers.parse;
    requireThat(!options.allowMediaSubstitution,'Media substitution is not implemented; strict originals required');
    const parseOptions={filename:path.basename(sources.zipFile.filename),additionalMedia:sources.additionalMedia,
        allowMediaSubstitution:Boolean(options.allowMediaSubstitution),mediaSubstitutions:sources.mediaSubstitutions};
    let plan,strictMissing=false;
    try{plan=await parse(sources.zip,parseOptions);}catch(error){if(error.code!=='MISSING_MEDIA')throw error;strictMissing=true;plan=await parse(sources.zip,{...parseOptions,allowMissingMedia:true});}
    requireThat(plan.format==='timestamp-v20'&&Array.isArray(plan.entries),'Not a supported timestamp diary plan');
    const counts={notes:plan.entries.filter(e=>e.details?.recordKind!=='event'&&e.details?.recordKind!=='event-type').length,
        events:plan.entries.filter(e=>e.details?.recordKind==='event').length,eventTypes:plan.entries.filter(e=>e.details?.recordKind==='event-type').length};
    requireThat(equal(counts,options.expectedCounts),'Source record counts differ from expected review counts');
    requireThat(new Set(plan.entries.map(entry=>entry.id)).size===plan.entries.length,'Duplicate planned entry IDs');
    for(const entry of plan.entries){requireThat(['Note','Thing','Pattern'].includes(entry.details?.compat?.timestamp?.table),'Non-diary account data in import plan');
        if(originalDoc.diary.entries[entry.id])requireThat(sameSource(originalDoc.diary.entries[entry.id],entry),'Existing entry ID belongs to a different source');
        for(const media of entry.media||[])requireThat(digest(Buffer.from(media.bytes))===media.sha256&&media.id==='img_'+media.sha256,'Planned media hash or identity differs');}
    const csv=compareCsv(options.sourceDir,sources.files,plan),substitutions=plan.mediaSubstitutions||[];
    requireThat(!substitutions.length||options.allowMediaSubstitution,'Substitution was not explicitly enabled');
    for(const substitution of substitutions){const mapping=sources.mediaSubstitutions[substitution.expected?.md5];requireThat(mapping&&mapping.acknowledged&&substitution.byteExact===false&&digest(Buffer.from(mapping.bytes))===substitution.actual?.sha256,'Substitution does not match explicit authorization');}
    requireThat(plan.allOriginalBytesVerified!==false||substitutions.length>0||plan.incomplete,'Unexplained original-media mismatch');
    const blocked=Boolean(plan.incomplete||plan.missingMedia?.length),report={version:1,status:blocked?'blocked_missing_media':'validated_dry_run',readyToApply:!blocked,
        storageSha256:beforeSha,archiveSha256:digest(sources.zip),sourceFiles:sources.files.length,sourceManifestSha256:digest(JSON.stringify(sources.files)),
        counts,totalPlanned:plan.entries.length,csv,missingOriginals:plan.missingMedia?.length||0,substitutions:substitutions.length,
        allOriginalBytesVerified:!blocked&&substitutions.length===0,strictMissingAudit:strictMissing,oldMediaFiles:mediaBefore.length,oldMediaManifestSha256:digest(JSON.stringify(mediaBefore)),
        changed:false,imported:0,skipped:0,snapshotSha256:null,checks:{accountTablesExcluded:true,sourceFilesUnchanged:true,productionUnchanged:true}};
    const context={before,sources,originalDoc,storage,mediaBefore,plan,report,files:new Map(),after:null,bundle:null};
    if(!blocked){
        const staged=memoryMedia(options.mediaDir);
        try{
            const imported=await Importers.apply(plan,{doc:originalDoc,mediaStore:staged.media,allowMediaSubstitution:Boolean(options.allowMediaSubstitution)});
            preserveExisting(originalDoc,imported.doc);
            const normalized=Model.normalizeDoc(imported.doc);
            for(const planned of plan.entries)if(!originalDoc.diary.entries[planned.id]){
                const entry=imported.doc.diary.entries[planned.id],roundtrip=normalized.diary.entries[planned.id];
                requireThat(roundtrip&&!roundtrip.deleted,'Synchronization normalization would drop a new source record');
                requireThat(Native.visibleBody(entry.content)===Native.visibleBody(roundtrip.content),'Synchronization normalization changed imported visible body');
                for(const key of ['date','title','createdAt','images','attachments','details'])requireThat(equal(entry[key],roundtrip[key]),'Synchronization normalization changed imported field: '+key);
            }
            const repeat=await Importers.apply(plan,{doc:imported.doc,mediaStore:staged.media,allowMediaSubstitution:Boolean(options.allowMediaSubstitution)});
            requireThat(repeat.imported===0&&repeat.skipped===plan.entries.length&&equal(repeat.doc,imported.doc),'Repeat import is not idempotent');
            const next=clone(storage);if(!equal(imported.doc,originalDoc))next.syncDoc=JSON.stringify(imported.doc);
            requireThat(equal(omit(storage,['syncDoc']),omit(next,['syncDoc'])),'Import changed local preferences');
            context.after=equal(next,storage)?before:Buffer.from(JSON.stringify(next,null,2)+'\n');context.files=staged.files();
            const bundle=await Backup.createBundle({doc:imported.doc,storageData:draftStorage(storage),mediaStore:staged.media,fetchMissing:false});
            const restored=memoryMedia();let restoredDoc,restoredStorage;
            try{await Backup.restoreBundle(bundle,{mediaStore:restored.media,writeDoc:async(doc,prefs)=>{restoredDoc=doc;restoredStorage=prefs;}});
                requireThat(equal(restoredDoc,imported.doc)&&equal(restoredStorage,draftStorage(storage)),'Complete backup document roundtrip failed');
                for(const file of bundle.files)requireThat(digest(await restored.media.readFile(file.name))===file.sha256,'Complete backup original-media roundtrip failed');
            }finally{restored.media.dispose();}
            context.bundle=bundle;
            Object.assign(report,{changed:!context.after.equals(before),imported:imported.imported,skipped:imported.skipped,snapshotSha256:digest(context.after),
                newMediaFiles:context.files.size,newMediaBytes:[...context.files.values()].reduce((n,b)=>n+b.length,0),completeBackupSha256:bundle.sha256,
                backupFiles:bundle.files.length,repeatImported:repeat.imported,repeatSkipped:repeat.skipped});
            Object.assign(report.checks,{existingEntriesUnchanged:true,nonDiaryUnchanged:true,localPreferencesUnchanged:true,normalizationPreservesImportedRecords:true,idempotent:true,completeBackupRestoreVerified:true});
        }finally{staged.media.dispose();}
    }
    requireThat(digest(read(options.storagePath))===beforeSha,'Production storage changed while preparing import');
    requireThat(equal(Guard.hashMediaDirectory(options.mediaDir),mediaBefore),'Production media changed while preparing import');verifySources(options,sources);
    return context;
}
function persistAudit(options,context){
    const dir=options.auditDir;fs.mkdirSync(dir,{recursive:true,mode:0o700});
    writeJson(path.join(dir,'import-report.json'),context.report);writeJson(path.join(dir,'import-plan.private.json'),privatePlan(context.plan));
    writeJson(path.join(dir,'source-manifest.json'),context.sources.files);writeJson(path.join(dir,'media-before.sha256.json'),context.mediaBefore);
    if(context.after){write(path.join(dir,'staged-calendar-storage.json'),context.after);writeJson(path.join(dir,'complete-backup.private.json'),context.bundle);
        for(const[name,bytes]of context.files)write(path.join(dir,'staged-media',safeName(name)),bytes);
        writeJson(path.join(dir,'staged-media-manifest.json'),[...context.files].map(([filename,bytes])=>({filename,bytes:bytes.length,sha256:digest(bytes)})));
    }
}
function apply(options,context,deps={}){
    requireThat(context.report.readyToApply&&context.after,'Incomplete import cannot be applied');
    requireThat(/^[a-f0-9]{64}$/i.test(options.expectedSha||''),'--apply requires --expected-sha SHA256');
    requireThat(context.report.storageSha256===options.expectedSha.toLowerCase(),'Expected storage SHA256 changed');
    const stopped=()=>Guard.assertStopped(deps.getCommands);stopped();
    const lockPath=options.storagePath+'.native-migration.lock';let lock,temp,committed=false;const created=[];
    try{
        lock=fs.openSync(lockPath,'wx',0o600);
        requireThat(digest(read(options.storagePath))===context.report.storageSha256,'Production storage changed before apply');
        requireThat(equal(Guard.hashMediaDirectory(options.mediaDir),context.mediaBefore),'Production media changed before apply');verifySources(options,context.sources);
        if(!context.report.changed)return{...context.report,status:'unchanged',applied:false};
        const backupDir=options.backupDir||path.join(path.dirname(options.storagePath),'_merge_backup','timestamp-diary-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+context.report.storageSha256.slice(0,12));
        requireThat(!fs.existsSync(backupDir),'Backup directory already exists');fs.mkdirSync(backupDir,{recursive:true,mode:0o700});
        write(path.join(backupDir,'calendar_storage.before.json'),context.before,true);writeJson(path.join(backupDir,'media-before.sha256.json'),context.mediaBefore,true);
        writeJson(path.join(backupDir,'import-report.json'),context.report,true);writeJson(path.join(backupDir,'source-manifest.json'),context.sources.files,true);
        writeJson(path.join(backupDir,'complete-backup.after.private.json'),context.bundle,true);
        for(const file of context.sources.files){const bytes=read(path.join(options.sourceDir,file.filename));requireThat(digest(bytes)===file.sha256,'Source archive changed');write(path.join(backupDir,'originals',file.filename),bytes,true);}
        if(context.sources.authorizationBytes)write(path.join(backupDir,'media-substitution-authorization.private.json'),context.sources.authorizationBytes,true);
        requireThat(digest(read(path.join(backupDir,'calendar_storage.before.json')))===context.report.storageSha256,'Before backup verification failed');
        stopped();
        for(const[name,bytes]of context.files){const file=path.join(options.mediaDir,safeName(name));
            if(fs.existsSync(file))requireThat(digest(read(file))===digest(bytes),'Existing media file differs');else{
                const mediaTemp=file+'.timestamp-'+crypto.randomBytes(8).toString('hex')+'.tmp';
                try{write(mediaTemp,bytes,true);requireThat(digest(read(mediaTemp))===digest(bytes),'Staged media verification failed');
                    // Link publishes a complete file exclusively; unlike rename,
                    // it cannot replace an existing content-addressed original.
                    fs.linkSync(mediaTemp,file);created.push({file,sha256:digest(bytes)});
                }finally{if(fs.existsSync(mediaTemp))fs.unlinkSync(mediaTemp);}
            }
            requireThat(digest(read(file))===digest(bytes),'New media verification failed');}
        const expectedMedia=[...context.mediaBefore,...created.map(item=>({filename:path.relative(options.mediaDir,item.file),bytes:fs.statSync(item.file).size,sha256:item.sha256}))].sort((a,b)=>a.filename<b.filename?-1:a.filename>b.filename?1:0);
        temp=options.storagePath+'.timestamp-'+crypto.randomBytes(8).toString('hex')+'.tmp';write(temp,context.after,true);
        requireThat(digest(read(temp))===context.report.snapshotSha256,'Staged document verification failed');stopped();verifySources(options,context.sources);
        requireThat(digest(read(options.storagePath))===context.report.storageSha256,'Production changed while staging; original retained');
        requireThat(equal(Guard.hashMediaDirectory(options.mediaDir),expectedMedia),'Media changed while staging; original retained');
        fs.renameSync(temp,options.storagePath);temp=null;committed=true;
        return{...context.report,status:'applied',applied:true,backupDir};
    }finally{
        if(temp)try{fs.unlinkSync(temp);}catch(_){}
        if(!committed)for(const item of created)try{if(digest(read(item.file))===item.sha256)fs.unlinkSync(item.file);}catch(_){}
        if(lock!==undefined){try{fs.closeSync(lock);}catch(_){}try{fs.unlinkSync(lockPath);}catch(_){}}
    }
}
function argumentsFor(argv){
    const project=path.resolve(__dirname,'..'),out={sourceDir:path.join(project,'时间戳日记备份'),storagePath:path.join(project,'calendar_storage.json'),expectedCounts:{notes:607,events:51,eventTypes:21}};
    const names={'--source-dir':'sourceDir','--storage':'storagePath','--media-dir':'mediaDir','--audit-dir':'auditDir','--expected-sha':'expectedSha','--backup-dir':'backupDir','--media-substitution-map':'substitutionMap'};
    for(let i=0;i<argv.length;i++){
        const flag=argv[i];if(flag==='--apply'){out.apply=true;continue;}if(flag==='--allow-media-substitution'){out.allowMediaSubstitution=true;continue;}
        if(flag==='--expected-counts'){const text=argv[++i];requireThat(/^\d+,\d+,\d+$/.test(text||''),'Expected counts must be notes,events,types');const [notes,events,eventTypes]=text.split(',').map(Number);out.expectedCounts={notes,events,eventTypes};continue;}
        requireThat(names[flag]&&argv[i+1]&&!argv[i+1].startsWith('--'),'Unknown or incomplete importer argument');out[names[flag]]=argv[++i];
    }
    for(const name of ['sourceDir','storagePath'])out[name]=path.resolve(out[name]);const dir=path.dirname(out.storagePath);
    out.mediaDir=path.resolve(out.mediaDir||path.join(dir,'media'));out.auditDir=path.resolve(out.auditDir||path.join(dir,'.mac-build','timestamp-import-stage'));
    for(const name of ['backupDir','substitutionMap'])if(out[name])out[name]=path.resolve(out[name]);
    if(out.apply)requireThat(/^[a-f0-9]{64}$/i.test(out.expectedSha||''),'--apply requires --expected-sha SHA256');return out;
}
function ensureOutputDirectory(options){
    function canonical(file){const absolute=path.resolve(file);return fs.existsSync(absolute)?fs.realpathSync(absolute):path.join(canonical(path.dirname(absolute)),path.basename(absolute));}
    const audit=canonical(options.auditDir);
    for(const output of [audit,canonical(path.join(audit,'staged-media')),...(options.backupDir?[canonical(options.backupDir)]:[])]) {
        for(const source of [options.sourceDir,options.mediaDir]){const relative=path.relative(canonical(source),output);requireThat(relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative),'Audit/backup output must be outside source and production media');}
    }
    for(const name of ['import-report.json','import-plan.private.json','source-manifest.json','media-before.sha256.json','staged-calendar-storage.json','complete-backup.private.json','staged-media-manifest.json']){
        const file=canonical(path.join(audit,name));requireThat(file!==canonical(options.storagePath),'Audit output must not overwrite production storage');
        if(fs.existsSync(path.join(audit,name)))requireThat(!fs.lstatSync(path.join(audit,name)).isSymbolicLink(),'Audit output must not be a symlink');
    }
}
async function run(options,deps){ensureOutputDirectory(options);const context=await prepare(options,deps);persistAudit(options,context);
    if(options.apply){context.report=apply(options,context,deps);try{writeJson(path.join(options.auditDir,'import-report.json'),context.report);}catch(_){context.report.reportWriteWarning=true;}}
    return context.report;
}
if(require.main===module)Promise.resolve().then(()=>run(argumentsFor(process.argv.slice(2)))).then(report=>{console.log(JSON.stringify(report));if(!report.readyToApply)process.exitCode=2;}).catch(error=>{console.error('Timestamp diary import stopped: '+String(error.code||error.message).split('\n')[0]);process.exitCode=1;});
module.exports={argumentsFor,prepare,persistAudit,apply,run,compareCsv,csvRows,memoryMedia,preserveExisting,sourceInputs};
