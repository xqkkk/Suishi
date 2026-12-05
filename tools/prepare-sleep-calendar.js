'use strict';
// Private, read-only copy plan. There is deliberately no apply or network path.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const Model=require('../shared/sync-model'),Native=require('../shared/diary-native');
const ROOT=path.resolve(__dirname,'..'),sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const SLEEP=/(睡|躺|卧床|起床|午休|补觉|入眠|熬夜|醒来|醒了|醒后|早醒|失眠|床上|起夜)/;
const COLOR=/^[\s*_#>\[\]()（）【】~-]*(?:(?:红|黄|绿|蓝)(?:色)?|red|yellow|green|blue|🟥|🟨|🟩|🟦|🔴|🟡|🟢|🔵)[\s*_#>\[\]()（）【】~-]*$/i;
function dateInfo(value){const match=/^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value));if(!match)throw Error('INVALID_DATE');const[y,m,d]=match.slice(1).map(Number),time=Date.UTC(y,m-1,d),actual=new Date(time);if(actual.getUTCFullYear()!==y||actual.getUTCMonth()!==m-1||actual.getUTCDate()!==d)throw Error('INVALID_DATE');return{iso:`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`,key:`${y}-${m}-${d}`,time,year:y};}
function splitLines(body){const result=[];const regex=/([^\r\n]*)(\r\n|\r|\n|$)/g;let match;while((match=regex.exec(body))){if(!match[0])break;result.push({index:result.length+1,text:match[1],separator:match[2]});}return result;}
function extractSleep(body){
 const lines=splitLines(body).map(line=>({...line,kind:!line.text.trim()?'blank':COLOR.test(line.text)?'isolated-color':SLEEP.test(line.text)?'sleep':'other'}));
 const selected=lines.filter(line=>line.kind==='sleep');
 // Do not silently drop a possible explanation next to a sleep line. Unknown
 // prose is preserved for review; this tool never guesses and never applies it.
 const needsReview=lines.filter((line,index)=>line.kind==='other'&&[lines[index-1]?.kind,lines[index+1]?.kind].includes('sleep'));
 return{lines,selected,needsReview,excludedColors:lines.filter(line=>line.kind==='isolated-color').length,excludedOthers:lines.filter(line=>line.kind==='other').length};
}
const lineKey=text=>text.trim();
function uniqueLines(lines){const seen=new Set(),kept=[],duplicates=[];for(const line of lines){const key=lineKey(line.text);if(!key)continue;if(seen.has(key))duplicates.push(line);else{seen.add(key);kept.push(line);}}return{kept,duplicates};}
function appendText(existing,lines){
 const known=new Set(splitLines(existing).map(line=>lineKey(line.text))),additions=[];
 for(const line of lines){const key=lineKey(line.text);if(key&&!known.has(key)){known.add(key);additions.push(line.text);}}
 const separator=existing.includes('\r\n')?'\r\n':existing.includes('\r')&&!existing.includes('\n')?'\r':'\n';
 return{value:additions.length?existing+(existing&&!/[\r\n]$/.test(existing)?separator:'')+additions.join(separator):existing,additions};
}
function buildPlan(storage,preferences,options={}){
 if(!object(storage)||typeof storage.syncDoc!=='string'||typeof storage.calendarTables!=='string')throw Error('INVALID_STORAGE_SCHEMA');
 const doc=JSON.parse(storage.syncDoc),legacy=JSON.parse(storage.calendarTables);if(!object(doc?.diary?.entries)||!object(doc.tables)||!object(legacy))throw Error('INVALID_DOCUMENT_SCHEMA');
 const from=dateInfo(options.from||'2026-08-28'),to=dateInfo(options.to||'2026-09-30');if(from.time>to.time||to.time-from.time>366*86400000)throw Error('INVALID_DATE_RANGE');
 const tableName=options.tableName||'Daily Routine',categoryName=options.categoryName||'daily routine';
 const current=Object.hasOwn(preferences||{},'currentTableId')?preferences.currentTableId:storage.currentTableId;
 const candidates=Object.entries(legacy).filter(([,table])=>table.name===tableName&&!table.archived);
 if(candidates.length!==1)throw Error('TARGET_TABLE_AMBIGUOUS');const[tableId,table]=candidates[0];
 const canonical=doc.tables[tableId];if(!object(table.data)||!object(canonical)||canonical.deleted||canonical.name!==tableName||canonical.archive?.archived)throw Error('TARGET_TABLE_SCHEMA_OR_NAME_MISMATCH');
 const categories=Model.listDiaryCategories(doc).filter(category=>category.name.trim().toLowerCase()===categoryName.trim().toLowerCase());if(categories.length!==1)throw Error('SOURCE_CATEGORY_AMBIGUOUS');const category=categories[0];
 const all=Model.listDiaryEntries(doc,{includeEvents:false}),sources=all.filter(entry=>entry.category===category.id).map(entry=>({entry,date:dateInfo(entry.date)})).filter(item=>item.date.time>=from.time&&item.date.time<=to.time).sort((a,b)=>a.date.time-b.date.time||(a.entry.createdAt||0)-(b.entry.createdAt||0)||a.entry.id.localeCompare(b.entry.id));
 const byDate=new Map();for(const item of sources){if(!byDate.has(item.date.iso))byDate.set(item.date.iso,[]);byDate.get(item.date.iso).push(item.entry);}
 const linkedDates=new Set();for(const entry of all){const link=entry.details?.calendarLink;if(link?.version===1&&link.active===true&&link.tableId===tableId){try{linkedDates.add(dateInfo(link.dateKey).iso);}catch(_){}}}
 const days=[],summary={rangeDays:0,categoryEntriesInRange:sources.length,categoryDaysInRange:byDate.size,sleepEntries:0,sleepDays:0,selectedSleepLines:0,uniqueSleepLines:0,duplicateSourceLines:0,isolatedColorLinesExcluded:0,otherLinesExcluded:0,ambiguousAdjacentLines:0,daysWithoutCategoryDiary:0,daysWithNoSleepLines:0,daysWithMultipleSourceEntries:0,existingTextDays:0,existingTextConflictDays:0,legacySyncTextMismatchDays:0,linkedTargetDays:0,appendChangedDays:0,appendAddedLines:0,alreadyPresentLines:0};
 for(let time=from.time;time<=to.time;time+=86400000){summary.rangeDays++;const date=dateInfo(new Date(time).toISOString().slice(0,10)),sourceEntries=[],lines=[];
  for(const entry of byDate.get(date.iso)||[]){const body=Native.visibleBody(entry.content),extracted=extractSleep(body);summary.isolatedColorLinesExcluded+=extracted.excludedColors;summary.otherLinesExcluded+=extracted.excludedOthers;summary.ambiguousAdjacentLines+=extracted.needsReview.length;summary.selectedSleepLines+=extracted.selected.length;if(extracted.selected.length)summary.sleepEntries++;
   sourceEntries.push({id:entry.id,date:entry.date,updatedAt:entry.updatedAt,bodySha256:sha(body),selectedLines:extracted.selected.map(line=>({line:line.index,text:line.text,separator:line.separator})),sleepText:extracted.selected.map(line=>line.text).join('\n'),possibleContinuationLines:extracted.needsReview.map(line=>({line:line.index,text:line.text})),excludedColorLines:extracted.excludedColors,excludedOtherLines:extracted.excludedOthers});
   for(const line of extracted.selected)lines.push({sourceId:entry.id,line:line.index,text:line.text});
  }
  if(!sourceEntries.length)summary.daysWithoutCategoryDiary++;else if(!lines.length)summary.daysWithNoSleepLines++;if(sourceEntries.length>1)summary.daysWithMultipleSourceEntries++;
  const merged=uniqueLines(lines);summary.uniqueSleepLines+=merged.kept.length;summary.duplicateSourceLines+=merged.duplicates.length;
  const legacyCell=table.data[date.key]||table.data[date.iso]||null,syncCell=canonical.days?.[date.key]||canonical.days?.[date.iso]||null;
  if(legacyCell!==null&&(!object(legacyCell)||typeof legacyCell.text!=='string'))throw Error('INVALID_TARGET_CELL_TEXT');
  if(syncCell!==null&&(!object(syncCell)||!syncCell.deleted&&typeof syncCell.text!=='string'))throw Error('INVALID_SYNC_CELL_TEXT');
  const targetText=legacyCell?.text||'',syncText=syncCell?.deleted?'':syncCell?.text||'',consistent=targetText===syncText;
  const append=appendText(targetText,merged.kept),replacement=merged.kept.length?merged.kept.map(line=>line.text).join('\n'):targetText;
  if(merged.kept.length){summary.sleepDays++;if(linkedDates.has(date.iso))summary.linkedTargetDays++;if(targetText)summary.existingTextDays++;if(targetText&&append.additions.length)summary.existingTextConflictDays++;if(!consistent)summary.legacySyncTextMismatchDays++;if(append.value!==targetText)summary.appendChangedDays++;summary.appendAddedLines+=append.additions.length;summary.alreadyPresentLines+=merged.kept.length-append.additions.length;}
  days.push({date:date.iso,calendarDateKey:date.key,sourceEntries,uniqueSleepLines:merged.kept,duplicateLines:merged.duplicates,
   target:{legacyExists:Boolean(legacyCell),syncExists:Boolean(syncCell),syncDeleted:Boolean(syncCell?.deleted),hasActiveCalendarLink:linkedDates.has(date.iso),text:targetText,syncText,textConsistent:consistent,legacyCellSha256:sha(JSON.stringify(legacyCell)),syncCellSha256:sha(JSON.stringify(syncCell)),color:legacyCell?.color||'',tags:legacyCell?.tags||[]},
   status:!sourceEntries.length?'no-source-diary':!merged.kept.length?'no-sleep-content':linkedDates.has(date.iso)?'linked-target-requires-review':!consistent?'target-version-conflict':append.value===targetText?'already-present':targetText?'existing-text-decision-required':'ready-empty-cell',
   proposedAppendText:append.value,proposedReplaceText:replacement,suggestedText:append.value,appendLineCount:append.additions.length,
   appendIsIdempotent:appendText(append.value,merged.kept).value===append.value});
 }
 return{schemaVersion:1,kind:'sleep-calendar-copy-plan',mode:'preview-only',writeAuthorized:false,productionDataWritten:false,
  range:{from:from.iso,to:to.iso},targetTable:{id:tableId,name:tableName,currentTableId:current,currentTableName:legacy[current]?.name||null,isCurrent:current===tableId},sourceCategory:{id:category.id,name:category.name},summary,
  review:{allSourceYearsMatchRequested:sources.length>0&&sources.every(item=>item.date.year===from.year),unambiguousExtraction:summary.ambiguousAdjacentLines===0,targetTextsConsistent:summary.legacySyncTextMismatchDays===0,unlinkedTargetsOnly:summary.linkedTargetDays===0,existingTextPolicy:'pending-user-choice',suggestion:'Append preview is conservative; replacement preview is also retained. Days without sleep content are unchanged in both previews. Active calendar links require review to avoid changing diary text indirectly. No writes are implemented.'},days};
}
function main(){const input=path.join(ROOT,'calendar_storage.json'),prefsFile=path.join(ROOT,'ui-preferences.json'),before=fs.readFileSync(input),prefsBytes=fs.existsSync(prefsFile)?fs.readFileSync(prefsFile):null;const plan=buildPlan(JSON.parse(before),prefsBytes?JSON.parse(prefsBytes):{});
 if(sha(fs.readFileSync(input))!==sha(before)||Boolean(prefsBytes)!==fs.existsSync(prefsFile)||prefsBytes&&sha(fs.readFileSync(prefsFile))!==sha(prefsBytes))throw Error('SOURCE_CHANGED_DURING_PLANNING');
 plan.snapshot={storageSha256:sha(before),uiPreferencesSha256:prefsBytes?sha(prefsBytes):null};const folder=path.join(ROOT,'.mac-build/calendar-journal-verification');fs.mkdirSync(folder,{recursive:true,mode:0o700});const output=path.join(folder,'sleep-plan.json');fs.writeFileSync(output,JSON.stringify(plan,null,2)+'\n',{mode:0o600});fs.chmodSync(output,0o600);
 console.log(JSON.stringify({mode:plan.mode,targetTable:plan.targetTable,sourceCategory:plan.sourceCategory,summary:plan.summary,review:plan.review,productionDataWritten:false}));if(!plan.review.unlinkedTargetsOnly)process.exitCode=2;}
module.exports={dateInfo,extractSleep,uniqueLines,appendText,buildPlan};
if(require.main===module){try{main();}catch(_){console.error(JSON.stringify({ok:false,error:'SLEEP_PLAN_VALIDATION_FAILED',productionDataWritten:false}));process.exitCode=1;}}
