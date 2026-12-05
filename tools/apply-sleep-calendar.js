#!/usr/bin/env node
'use strict';
// Offline maintenance only. Default is dry-run; no network or app control.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const Model=require('../shared/sync-model'),Plan=require('./prepare-sleep-calendar'),Guard=require('./migrate-native-diary');
const ROOT=path.resolve(__dirname,'..'),clone=value=>JSON.parse(JSON.stringify(value)),own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key),sha=value=>crypto.createHash('sha256').update(value).digest('hex');
function fail(code){const error=new Error(code);error.code=code;throw error;}
function ensure(value,code){if(!value)fail(code);}
function read(file){const stat=fs.lstatSync(file);ensure(stat.isFile()&&!stat.isSymbolicLink(),'UNSAFE_INPUT');return fs.readFileSync(file);}
function parse(bytes){try{return JSON.parse(bytes.toString('utf8'));}catch(_){fail('INVALID_JSON');}}
function without(value,keys){return Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));}
function canonicalPath(file){const p=path.resolve(file);return fs.existsSync(p)?fs.realpathSync(p):path.join(canonicalPath(path.dirname(p)),path.basename(p));}
function privateWrite(file,bytes,exclusive=false){
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const temporary=exclusive?file:file+'.tmp-'+crypto.randomBytes(8).toString('hex');
 const fd=fs.openSync(temporary,'wx',0o600);try{fs.fchmodSync(fd,0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 if(!exclusive)try{fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
}
function jsonWrite(file,value,exclusive=false){privateWrite(file,JSON.stringify(value,null,2)+'\n',exclusive);}
function prepare(options){
 const before=read(options.storagePath),planBytes=read(options.planPath),plan=parse(planBytes),storage=parse(before);
 const preferenceBytes=fs.existsSync(options.preferencesPath)?read(options.preferencesPath):null,preferences=preferenceBytes?parse(preferenceBytes):{};
 ensure(plan.kind==='sleep-calendar-copy-plan'&&plan.mode==='preview-only'&&plan.schemaVersion===1,'INVALID_PLAN');
 ensure(plan.snapshot?.storageSha256===sha(before),'PLAN_STORAGE_CHANGED_REGENERATE');
 ensure((plan.snapshot.uiPreferencesSha256||null)===(preferenceBytes?sha(preferenceBytes):null),'PLAN_PREFERENCES_CHANGED_REGENERATE');
 const fresh=Plan.buildPlan(storage,preferences,{from:plan.range?.from,to:plan.range?.to,tableName:plan.targetTable?.name,categoryName:plan.sourceCategory?.name});
 ensure(equal(fresh.targetTable,plan.targetTable)&&equal(fresh.sourceCategory,plan.sourceCategory),'PLAN_TARGET_CHANGED');
 ensure(fresh.targetTable.isCurrent,'TARGET_IS_NOT_CURRENT');
 ensure(equal(fresh.days,plan.days)&&equal(fresh.range,plan.range),'PLAN_SOURCE_OR_TARGET_MISMATCH');
 ensure(fresh.review.unambiguousExtraction&&fresh.review.targetTextsConsistent,'PLAN_REQUIRES_REVIEW');
 ensure(fresh.review.unlinkedTargetsOnly,'TARGET_HAS_ACTIVE_JOURNAL_LINK');
 const originalDoc=parse(Buffer.from(storage.syncDoc)),originalTables=parse(Buffer.from(storage.calendarTables)),nextTables=clone(originalTables),nextDoc=clone(originalDoc),tableId=fresh.targetTable.id;
 const changedDays=fresh.days.filter(day=>day.uniqueSleepLines.length&&day.proposedAppendText!==day.target.text);
 const edits=[];let stamp=null;
 if(changedDays.length){
  // Observe all clocks, but never adopt the normalized diary snapshot.
  Model.normalizeDoc(originalDoc);stamp=Model.nextTimestamp();
  const legacyForSync=Model.docToLegacy(originalDoc),working=clone(originalDoc);
  for(const day of changedDays){const key=day.calendarDateKey,iso=day.date,legacyMap=originalTables[tableId].data,syncMap=originalDoc.tables[tableId].days;
   ensure(key===Plan.dateInfo(day.date).key,'INVALID_DATE_KEY');
   ensure(!(iso!==key&&(own(legacyMap,iso)||own(syncMap,iso))),'DATE_ALIAS_REQUIRES_REVIEW');
   const oldLegacy=legacyMap[key]||null,oldSync=syncMap[key]||null;
   ensure(!oldSync?.deleted,'TARGET_TOMBSTONE_REQUIRES_REVIEW');
   ensure(String(oldLegacy?.color||'')===String(oldSync?.color||'')&&equal(oldLegacy?.tags||[],oldSync?.tags||[]),'TARGET_METADATA_VERSION_MISMATCH');
   nextTables[tableId].data[key]={...(oldLegacy||{color:'',tags:[]}),text:day.proposedAppendText};
   ensure(legacyForSync.tables[tableId],'MISSING_CANONICAL_TARGET');
   const projected=legacyForSync.tables[tableId].data[key]||{color:'',tags:[]};
   legacyForSync.tables[tableId].data[key]={...projected,text:day.proposedAppendText};
   edits.push({date:day.date,key,oldLegacy,oldSync,text:day.proposedAppendText,addedLines:day.appendLineCount});
  }
  Model.applyLegacyChanges(working,legacyForSync.tables,legacyForSync.customTags,stamp);
  // Only these exact day patches may enter the original document. Model's
  // incidental normalization of other tables/catalogs is deliberately discarded.
  for(const edit of edits){const generated=working.tables[tableId].days[edit.key];ensure(generated&&generated.text===edit.text&&generated.updatedAt===stamp,'SYNC_PATCH_INVALID');
   nextDoc.tables[tableId].days[edit.key]=edit.oldSync?{...edit.oldSync,text:edit.text,updatedAt:stamp}:generated;
   ensure(equal(without(nextTables[tableId].data[edit.key],['text']),without(edit.oldLegacy||{color:'',tags:[]},['text'])),'LEGACY_CELL_METADATA_CHANGED');
   if(edit.oldSync)ensure(equal(without(nextDoc.tables[tableId].days[edit.key],['text','updatedAt']),without(edit.oldSync,['text','updatedAt'])),'SYNC_CELL_METADATA_CHANGED');
   ensure(Plan.appendText(edit.text,fresh.days.find(day=>day.calendarDateKey===edit.key).uniqueSleepLines).value===edit.text,'APPEND_NOT_IDEMPOTENT');
  }
 }
 ensure(JSON.stringify(nextDoc.diary)===JSON.stringify(originalDoc.diary),'DIARY_JSON_CHANGED');
 ensure(equal(without(nextDoc,['tables']),without(originalDoc,['tables'])),'NON_CALENDAR_DOC_CHANGED');
 const allowed=new Set(edits.map(edit=>edit.key));
 for(const id of Object.keys(originalDoc.tables)){
  if(id!==tableId){ensure(equal(nextDoc.tables[id],originalDoc.tables[id]),'OTHER_SYNC_TABLE_CHANGED');continue;}
  ensure(equal(without(nextDoc.tables[id],['days']),without(originalDoc.tables[id],['days'])),'SYNC_TABLE_METADATA_CHANGED');
  for(const key of Object.keys(originalDoc.tables[id].days))if(!allowed.has(key))ensure(equal(nextDoc.tables[id].days[key],originalDoc.tables[id].days[key]),'OUT_OF_RANGE_SYNC_DAY_CHANGED');
 }
 for(const id of Object.keys(originalTables)){
  if(id!==tableId){ensure(equal(nextTables[id],originalTables[id]),'OTHER_LEGACY_TABLE_CHANGED');continue;}
  ensure(equal(without(nextTables[id],['data']),without(originalTables[id],['data'])),'LEGACY_TABLE_METADATA_CHANGED');
  for(const key of Object.keys(originalTables[id].data))if(!allowed.has(key))ensure(equal(nextTables[id].data[key],originalTables[id].data[key]),'OUT_OF_RANGE_LEGACY_DAY_CHANGED');
 }
 const nextStorage=clone(storage);if(edits.length){nextStorage.calendarTables=JSON.stringify(nextTables);nextStorage.syncDoc=JSON.stringify(nextDoc);}
 ensure(equal(without(nextStorage,['calendarTables','syncDoc']),without(storage,['calendarTables','syncDoc'])),'LOCAL_PREFERENCES_CHANGED');
 const after=edits.length?Buffer.from(JSON.stringify(nextStorage,null,2)+'\n'):before;
 const report={schemaVersion:1,status:'validated_dry_run',applied:false,changed:edits.length>0,policy:'append',range:fresh.range,targetTable:fresh.targetTable,
  storageSha256:sha(before),snapshotSha256:sha(after),planSha256:sha(planBytes),uiPreferencesSha256:preferenceBytes?sha(preferenceBytes):null,
  changedDays:edits.length,addedLines:edits.reduce((sum,edit)=>sum+edit.addedLines,0),alreadyPresentLines:fresh.summary.alreadyPresentLines,
  dates:edits.map(edit=>edit.date),sourceEntries:fresh.summary.sleepEntries,sourceSleepLines:fresh.summary.uniqueSleepLines,
  diaryEntries:Object.keys(originalDoc.diary.entries).length,diaryJsonSha256:sha(JSON.stringify(originalDoc.diary)),timestamp:stamp,
  checks:{sourceSleepTextStillMatches:true,targetStillMatches:true,appendIdempotent:true,allDiaryEntriesUnchanged:true,sourceCapsulesUnchanged:true,cellMetadataPreserved:true,outsideRangeUnchanged:true,otherTablesUnchanged:true,preferencesUnchanged:true}};
 const context={before,after,planBytes,preferenceBytes,report};verifyCurrent(options,context);return context;
}
function verifyCurrent(options,context){
 ensure(sha(read(options.storagePath))===context.report.storageSha256,'STORAGE_CHANGED_REGENERATE_PLAN');
 ensure(sha(read(options.planPath))===context.report.planSha256,'PLAN_CHANGED_DURING_REVIEW');
 const pref=fs.existsSync(options.preferencesPath)?read(options.preferencesPath):null;
 ensure((pref?sha(pref):null)===context.report.uiPreferencesSha256,'PREFERENCES_CHANGED_REGENERATE_PLAN');
}
function apply(options,context,deps={}){
 ensure(options.apply===true,'EXPLICIT_APPLY_REQUIRED');
 ensure(/^[a-f0-9]{64}$/i.test(options.expectedSha||'')&&options.expectedSha.toLowerCase()===context.report.storageSha256,'EXPECTED_SHA_REQUIRED_OR_CHANGED');
 const stopped=()=>Guard.assertStopped(deps.getCommands);stopped();
 const lockPath=options.storagePath+'.native-migration.lock';let lock,temporary;
 try{
  lock=fs.openSync(lockPath,'wx',0o600);verifyCurrent(options,context);
  if(!context.report.changed)return{...context.report,status:'unchanged',applied:false};
  const backup=options.backupDir||path.join(path.dirname(options.storagePath),'_merge_backup','sleep-calendar-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+context.report.storageSha256.slice(0,12));
  ensure(!fs.existsSync(backup),'BACKUP_ALREADY_EXISTS');fs.mkdirSync(backup,{recursive:true,mode:0o700});
  privateWrite(path.join(backup,'calendar_storage.before.json'),context.before,true);privateWrite(path.join(backup,'sleep-plan.private.json'),context.planBytes,true);
  if(context.preferenceBytes)privateWrite(path.join(backup,'ui-preferences.before.json'),context.preferenceBytes,true);
  jsonWrite(path.join(backup,'receipt.json'),context.report,true);
  ensure(sha(read(path.join(backup,'calendar_storage.before.json')))===context.report.storageSha256,'BACKUP_VERIFICATION_FAILED');
  temporary=options.storagePath+'.sleep-copy-'+crypto.randomBytes(8).toString('hex')+'.tmp';privateWrite(temporary,context.after,true);
  ensure(sha(read(temporary))===context.report.snapshotSha256,'STAGED_DATA_VERIFICATION_FAILED');
  if(deps.beforeCommit)deps.beforeCommit();stopped();verifyCurrent(options,context);
  fs.renameSync(temporary,options.storagePath);temporary=null;
  return{...context.report,status:'applied',applied:true,backupDir:backup};
 }finally{
  if(temporary&&fs.existsSync(temporary))fs.unlinkSync(temporary);
  if(lock!==undefined){fs.closeSync(lock);fs.unlinkSync(lockPath);}
 }
}
function optionsFor(argv){const out={storagePath:path.join(ROOT,'calendar_storage.json'),planPath:path.join(ROOT,'.mac-build/calendar-journal-verification/sleep-plan.json')};const names={'--storage':'storagePath','--plan':'planPath','--preferences':'preferencesPath','--expected-sha':'expectedSha','--audit-dir':'auditDir','--backup-dir':'backupDir'};
 for(let i=0;i<argv.length;i++){const flag=argv[i];if(flag==='--apply'){out.apply=true;continue;}ensure(names[flag]&&argv[i+1]&&!argv[i+1].startsWith('--'),'INVALID_ARGUMENT');out[names[flag]]=argv[++i];}
 for(const name of ['storagePath','planPath'])out[name]=path.resolve(out[name]);const dir=path.dirname(out.storagePath);out.preferencesPath=path.resolve(out.preferencesPath||path.join(dir,'ui-preferences.json'));out.auditDir=path.resolve(out.auditDir||path.join(dir,'.mac-build/calendar-journal-verification'));if(out.backupDir)out.backupDir=path.resolve(out.backupDir);return out;}
function validateOutputs(options){const inputs=[options.storagePath,options.planPath,options.preferencesPath].map(canonicalPath);const output=path.join(options.auditDir,'sleep-apply-report.json');ensure(!inputs.includes(canonicalPath(output)),'AUDIT_OVERWRITES_INPUT');if(fs.existsSync(output))ensure(!fs.lstatSync(output).isSymbolicLink(),'UNSAFE_AUDIT_OUTPUT');if(options.backupDir)ensure(!inputs.some(input=>input===canonicalPath(options.backupDir)||input.startsWith(canonicalPath(options.backupDir)+path.sep)),'BACKUP_CONTAINS_INPUT');}
function run(options,deps={}){validateOutputs(options);const context=prepare(options);let report=options.apply?apply(options,context,deps):context.report;try{jsonWrite(path.join(options.auditDir,'sleep-apply-report.json'),report);}catch(error){if(!report.applied)throw error;report.reportWriteWarning=true;}return report;}
module.exports={optionsFor,prepare,apply,run,verifyCurrent};
if(require.main===module){try{const report=run(optionsFor(process.argv.slice(2)));console.log(JSON.stringify(Object.fromEntries(['status','applied','changed','policy','storageSha256','snapshotSha256','planSha256','changedDays','addedLines','alreadyPresentLines','sourceEntries','sourceSleepLines','diaryEntries','checks','backupDir','reportWriteWarning'].filter(key=>own(report,key)).map(key=>[key,report[key]]))));}catch(error){console.error(JSON.stringify({ok:false,error:error.code||(/quit Chronicle/.test(error.message)?'CHRONICLE_MUST_BE_STOPPED':'SLEEP_COPY_ABORTED'),applied:false}));process.exitCode=1;}}
