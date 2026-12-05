'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const Context=require('../shared/diary-context');
const today=()=>{const d=new Date();return`${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`};
const location={latitude:31,longitude:121,address:'合成地点',capturedAt:Date.now()};
const weatherRequest=async()=>({current:{temperature_2m:22,weather_code:3,time:Date.now()/1000}});

test('automatic preference defaults to authorized auto while preserving explicit off and prompt',()=>{
 for(const value of [null,undefined,'unset','auto','true',true])assert.equal(Context.autoPreference(value),'auto');
 for(const value of ['off','false',false])assert.equal(Context.autoPreference(value),'off');assert.equal(Context.autoPreference('prompt'),'prompt');
});
test('explicit location retry preserves an existing original device',()=>{
 const base={device:{name:'Original device',appVersion:'old'},location:{address:'Old place'}};
 const patch=Context.capturedPatch(base,base,{device:{name:'Current device'},location:{address:'New place'}},{replace:true});
 assert.equal(patch.device,undefined);assert.equal(patch.location.address,'New place');
});
test('a stalled weather adapter times out while preserving acquired location',async()=>{
 const result=await Context.collect({platform:{getCurrentLocation:async()=>location},includeLocation:true,includeWeather:true,recordDate:today(),weatherTimeoutMs:5,request:()=>new Promise(()=>{})});
 assert.equal(result.location.address,location.address);assert.equal(result.weather,undefined);assert.match(result.warnings.join('；'),/天气.*重试/);
});
test('retracting session capture preserves empty/null baseline and manual fields',()=>{
 const fields={location:[['address','address'],['lat','latitude'],['lon','longitude']],weather:[['temp','temperature'],['condition','condition']]};
 const baseline={location:{address:'',latitude:null,longitude:null},weather:{condition:'',temperature:''}},patch={location:{address:'Auto',latitude:31,longitude:121,capturedAt:10},weather:{condition:'阴',temperature:'21℃',capturedAt:11}};
 const record=Context.rememberCaptured({},baseline,patch,fields,{}),current={...patch,location:{...patch.location,address:'Manual'},weather:{...patch.weather,temperature:'手填'}};
 const restored=Context.retractCaptured(current,record,fields,{address:1,temp:1});
 assert.equal(restored.location.address,'Manual');assert.equal(restored.location.latitude,null);assert.equal(restored.location.longitude,null);assert.equal(restored.location.capturedAt,undefined);
 assert.equal(restored.weather.temperature,'手填');assert.equal(restored.weather.condition,'');assert.equal(restored.weather.capturedAt,undefined);
});
test('repeated captures retract to manual value between captures, never older GPS',()=>{
 const fields={location:[['address','address']]},baseline={location:{address:''}},first={location:{address:'GPS A'}};
 const original=Context.rememberCaptured({},baseline,first,fields,{}),second=Context.rememberCaptured(original,{location:{address:'Manual B'}},{location:{address:'GPS C'}},fields,{address:1});
 assert.equal(Context.retractCaptured({location:{address:'GPS C'}},second,fields,{address:1}).location.address,'Manual B');
});
test('weather stays bound to its requested coordinates even for explicit retries',()=>{
 const base={location:{latitude:31,longitude:121,address:'A'},weather:{condition:'',temperature:''}},changed={...base,location:{latitude:40,longitude:116,address:'B'}},result={weather:{condition:'阴',temperature:'22℃'},weatherLocation:base.location};
 assert.deepEqual(Context.capturedPatch(base,changed,result,{replace:true,dirtyGroups:['location']}),{});
 assert.deepEqual(Context.capturedPatch(base,base,result,{replace:true,baseClocks:{'details.location':1},currentClocks:{'details.location':2}}),{});
 assert.equal(Context.capturedPatch(base,base,result,{replace:true}).weather.temperature,'22℃');
 assert.deepEqual(Context.capturedPatch(base,changed,{...result,location:base.location},{replace:true,dirtyGroups:['location']}),{});
});
test('unknown app versions stay unknown instead of being invented',()=>{
 const previous=globalThis.ChronicleAppInfo;delete globalThis.ChronicleAppInfo;assert.equal(Context.browserDevice().appVersion,'');globalThis.ChronicleAppInfo={version:'test-real-version'};assert.equal(Context.browserDevice().appVersion,'test-real-version');if(previous)globalThis.ChronicleAppInfo=previous;else delete globalThis.ChronicleAppInfo;
});
test('device failures and deadlines do not prevent available location and weather',async()=>{
 for(const getDeviceInfo of [async()=>{throw Error('device unavailable')},()=>new Promise(()=>{})]){const result=await Context.collect({platform:{getDeviceInfo,getCurrentLocation:async()=>location},deviceTimeoutMs:5,includeLocation:true,includeWeather:true,recordDate:today(),request:weatherRequest});assert.equal(result.location.address,'合成地点');assert.equal(result.weather.temperature,'22℃');assert.ok(result.device.name);}
});
test('historic dates and cancelled sessions never trigger current location',async()=>{
 let calls=0;for(const options of [{recordDate:'2000-1-1'},{recordDate:today(),shouldContinue:()=>false}]){const result=await Context.collect({...options,includeLocation:true,platform:{getCurrentLocation:async()=>{calls++;return location}}});assert.equal(result.locationStatus,'cancelled');assert.equal(result.location,undefined);}assert.equal(calls,0);
});
test('a permission denial suppresses automatic re-prompts but an explicit retry can recover',async()=>{
 let calls=0;const denied=await Context.collect({recordDate:today(),automatic:true,includeLocation:true,platform:{getCurrentLocation:async()=>{calls++;return{status:'denied'}}}});assert.equal(denied.locationStatus,'denied');
 const blocked=await Context.collect({recordDate:today(),automatic:true,includeLocation:true,platform:{getCurrentLocation:async()=>{calls++;return location}}});assert.equal(blocked.locationStatus,'retry-required');assert.equal(calls,1);
 const retry=await Context.collect({recordDate:today(),automatic:false,includeLocation:true,platform:{getCurrentLocation:async()=>{calls++;return location}}});assert.equal(retry.locationStatus,'ok');assert.equal(calls,2);
});
test('late capture cannot overwrite partial manual metadata or remote changed/cleared fields',()=>{
 const empty={location:{address:'',latitude:null,longitude:null},weather:{condition:'',temperature:''},device:{}},captured={location,weather:{condition:'阴',temperature:'22℃'},device:{name:'合成设备'}};
 const partial={...empty,location:{...empty.location,longitude:110},weather:{...empty.weather,temperature:'手填温度'}};assert.deepEqual(Context.capturedPatch(empty,partial,captured),{device:{name:'合成设备'}});
 const clearingClock={'details.weather.condition':100};const patch=Context.capturedPatch(empty,empty,captured,{baseClocks:{},currentClocks:clearingClock,dirtyGroups:['location']});assert.deepEqual(patch,{device:{name:'合成设备'}});
 const pristine=Context.capturedPatch(empty,empty,captured);assert.equal(pristine.weather.temperature,'22℃');assert.equal(pristine.location.address,'合成地点');assert.equal(empty.location.address,'');
});
test('provisional new-record device can be refined, while an existing real device is preserved',()=>{
 const base={device:{name:'Android',platform:'android'}},actual={device:{name:'合成手机',platform:'android',appVersion:'真实版本'}};assert.deepEqual(Context.capturedPatch(base,base,actual),{});assert.equal(Context.capturedPatch(base,base,actual,{provisionalDevice:true}).device.name,'合成手机');
});
test('weather arriving after the record leaves today is not committed as today weather',async()=>{
 let active=true;const result=await Context.collect({recordDate:today(),includeLocation:true,includeWeather:true,shouldContinue:()=>active,platform:{getCurrentLocation:async()=>location},request:async()=>{active=false;return weatherRequest()}});assert.equal(result.weather,undefined);
});
test('calendar JSON clocks and explicit registered clear groups block automatic refill',()=>{
 const base={weather:{condition:'',temperature:''}},result={weather:{condition:'阴',temperature:'22℃'}};
 assert.deepEqual(Context.capturedPatch(base,base,result,{baseClocks:{'["weather","temperature"]':1},currentClocks:{'["weather","temperature"]':2}}),{});
 assert.deepEqual(Context.capturedPatch(base,base,result,{blockedGroups:['weather']}),{});
});
