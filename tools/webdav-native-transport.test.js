'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const WebDAV=require('../shared/webdav-client');

test('专用安卓桥保留 WebDAV 方法、认证与 UTF-8 原始字符串',async()=>{
 const requests=[];
 const transport=WebDAV.createNativeTransport({async request(value){requests.push(value);return{status:value.method==='PROPFIND'?207:201,headers:{ETag:'"revision1"'},body:value.method==='PROPFIND'?'<d:multistatus><d:response><d:href>/dav/合成/device.json</d:href><d:getetag>"revision1"</d:getetag></d:response></d:multistatus>':''};}});
 const client=WebDAV.create({baseUrl:'https://example.invalid/dav',folder:'合成/日记',username:'测试用户',password:'合成应用密码',transport});
 await client.ensureFolder();const files=await client.list();await client.put('device.json','{"正文":"原文 🤦"}');
 assert.deepEqual(requests.map(r=>r.method),['MKCOL','PROPFIND','PUT']);assert.equal(files[0].name,'device.json');
 assert.equal(requests[1].headers.Depth,'1');assert.equal(requests[2].body,'{"正文":"原文 🤦"}');assert.match(requests[0].url,/%E5%90%88%E6%88%90\/%E6%97%A5%E8%AE%B0/);
 assert.equal(Buffer.from(requests[0].headers.Authorization.slice(6),'base64').toString(),'测试用户:合成应用密码');
});
test('原生桥不重复序列化二进制，规范响应头',async()=>{
 let options;
 const transport=WebDAV.createNativeTransport({async request(value){options=value;return{status:200,headers:{ETag:'"image"'},body:'',base64:'AP8B'};}});
 const result=await transport({method:'PUT',url:'https://example.invalid/test',headers:{},binaryBase64:'AP8B',wantBinary:true});
 assert.equal(options.binaryBase64,'AP8B');assert.equal(options.wantBinary,true);assert.equal(result.base64,'AP8B');assert.equal(result.headers.etag,'"image"');
});
test('认证与限流错误仅展示解释，不回显远端返回值',async()=>{
 for(const [status,pattern]of[[401,/认证失败/],[429,/同步请求较多.*自动继续|限流/]]){
  const client=WebDAV.create({username:'fake',password:'synthetic-secret',transport:WebDAV.createNativeTransport({async request(){return{status,body:'synthetic-secret'};}})});
  await assert.rejects(client.list(),error=>pattern.test(error.message)&&!error.message.includes('synthetic-secret'));
 }
});
test('网络超时沿用原生已脱敏诊断',async()=>{
 const transport=WebDAV.createNativeTransport({async request(){throw new Error('同步请求超时，请检查网络后重试');}});
 await assert.rejects(transport({method:'PROPFIND',url:'https://example.invalid',headers:{Authorization:'synthetic-secret'}}),/同步请求超时/);
});
