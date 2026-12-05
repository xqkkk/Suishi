'use strict';
const assert=require('node:assert/strict'),fs=require('fs'),Zip=require('../vendor/fflate');
const Import=require('../shared/diary-importers'),Media=require('../shared/media-store'),Model=require('../shared/sync-model'),Native=require('../shared/diary-native');
function memory(){const files=new Map();return{has:async n=>files.has(n),write:async(n,b)=>files.set(n,Buffer.from(b)),readBase64:async n=>files.has(n)?files.get(n).toString('base64'):null,list:async()=>[...files.keys()],remove:async n=>files.delete(n),url:async n=>'memory://'+n};}
(async()=>{
 const original={metadata:{version:'1.0',unknown:{preserve:true}},entries:[{uuid:'same-id',creationDate:'2025-01-01T02:03:04.123Z',modifiedDate:'2025-01-02T02:03:04Z',timeZone:'America/Denver',text:'# One\nBody\n',tags:['tag'],unknown:'kept',location:{latitude:40,longitude:-111,placeName:'Place'},photos:[{md5:'photo1',type:'png',identifier:'P1',orderInEntry:0,width:2,height:3}]}]};
 const photo=Uint8Array.from([137,80,78,71,13,10,26,10,1,2,3]);
 await assert.rejects(()=>Import.parse(original),e=>e.code==='MISSING_MEDIA');
 const zipped=Zip.zipSync({'Journal.json':new TextEncoder().encode(JSON.stringify(original)),'photos/photo1.png':photo});
 const plan=await Import.parse(zipped);assert.equal(plan.entries[0].date,'2024-12-31');assert.equal(plan.fileCount,1);assert.deepEqual(plan.entries[0].details.compat.dayone.record,original.entries[0]);
 const media=Media.create({storage:memory(),autoFlush:false});const result=await Import.apply(plan,{doc:Model.createEmptyDoc(),mediaStore:media});assert.equal(result.imported,1);
 const record=Object.values(result.doc.diary.entries)[0];assert.equal(Native.visibleBody(record.content),original.entries[0].text);assert.deepEqual(Native.detailsForEntry(record).compat.dayone.archiveMetadata,original.metadata?{metadata:original.metadata}:{});assert.deepEqual(Buffer.from(await media.readFile(record.attachments[0].original.path)),Buffer.from(photo));
 const again=await Import.apply(plan,{doc:result.doc,mediaStore:media});assert.equal(again.skipped,1);assert.equal(Object.keys(again.doc.diary.entries).length,1);
 await assert.rejects(()=>Import.parse({entries:[{...original.entries[0],photos:[],creationDate:'bad'}]}),e=>e.code==='INVALID_DATE');
 await assert.rejects(()=>Import.parse({cardData:[]}),e=>e.code==='UNSUPPORTED_FORMAT');
 const official='.mac-build/diary-feature-audit/dayone-official-example.zip';if(fs.existsSync(official)){const example=await Import.parse(fs.readFileSync(official));assert.equal(example.entries.length,7);assert.equal(example.fileCount,10);console.log('官方 Day One 示例：7 篇、10 张原图解析通过。');}
 media.dispose();console.log('通过：JSON/ZIP、精确时区、完整未知字段、媒体原件、稳定去重、缺失媒体/无效日期/不支持格式阻止导入。');
})().catch(e=>{console.error(e);process.exitCode=1;});
