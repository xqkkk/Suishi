'use strict';
// 坚果云在 PROPFIND/GET 中返回不带引号的强 ETag，并按原样比较 If-Match。
// 真实 WebDAV 客户端 + 真实同步引擎 + 内存服务器；只用合成数据，不联网。
const {test}=require('node:test'),assert=require('node:assert/strict');
const WebDAV=require('../shared/webdav-client'),M=require('../shared/sync-model'),E=require('../shared/sync-engine');
const clone=value=>JSON.parse(JSON.stringify(value));
function bareServer({quoted=false}={}){
    const files=new Map(),requests=[];let counter=0;
    const tag=()=>{const value='Etag'+(++counter).toString(36)+'_Synthetic-'+counter;return quoted?'"'+value+'"':value;};
    const folder='/dav/CalendarSync/';
    const transport=async request=>{
        const url=new URL(request.url),headers=request.headers||{},name=decodeURIComponent(url.pathname.slice(folder.length));
        requests.push({method:request.method,name,ifMatch:headers['If-Match'],ifNoneMatch:headers['If-None-Match']});
        if(request.method==='MKCOL')return{status:405,headers:{},body:''};
        if(request.method==='PROPFIND'){
            const rows=[...files].map(([file,value])=>`<d:response><d:href>${folder}${encodeURIComponent(file)}</d:href><d:propstat><d:prop><d:getetag>${value.etag}</d:getetag><d:getcontentlength>${Buffer.byteLength(value.content)}</d:getcontentlength></d:prop></d:propstat></d:response>`).join('');
            return{status:207,headers:{},body:`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${folder}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>${rows}</d:multistatus>`};
        }
        const file=files.get(name);
        if(request.method==='GET'){if(!file)return{status:404,headers:{},body:''};if(headers['If-None-Match']===file.etag)return{status:304,headers:{etag:file.etag},body:''};return{status:200,headers:{etag:file.etag},body:file.content};}
        if(request.method==='PUT'){
            if(headers['If-None-Match']==='*'&&file)return{status:412,headers:{},body:''};
            if(headers['If-Match']!==undefined&&(!file||headers['If-Match']!==file.etag))return{status:412,headers:{},body:''};
            const etag=tag();files.set(name,{content:String(request.body),etag});return{status:201,headers:{etag},body:''};
        }
        if(request.method==='DELETE'){
            if(!file)return{status:404,headers:{},body:''};
            if(headers['If-Match']!==file.etag)return{status:412,headers:{},body:''};
            files.delete(name);return{status:204,headers:{},body:''};
        }
        return{status:405,headers:{},body:''};
    };
    const client=WebDAV.create({baseUrl:'https://dav.example.invalid/dav',folder:'CalendarSync',username:'synthetic',password:'synthetic-only',transport});
    return{files,requests,client,transport};
}
function seed(){return M.docFromLegacy({a:{name:'Synthetic',data:{'2026-10-9':{text:'Initial',color:'blue'}},todos:[],todoData:{}}},[],100);}
function engineFor(t,server,{id='local',doc=seed()}={}){
    const state={doc:clone(doc),legacy:M.docToLegacy(doc),rev:0};
    const engine=E.create({incremental:true,deviceId:id,webdav:server.client,getLocalRevision:()=>state.rev,loadLocalDoc:()=>state.doc,readLegacy:()=>state.legacy,
        saveLocalDoc:value=>{state.doc=clone(value);},writeLegacy:value=>{state.legacy=clone(value);},activeInterval:60000,idleInterval:60000,pushDebounceMs:60000,compactionThreshold:2});
    t.after(()=>engine.stop());
    const edit=text=>{state.legacy.tables.a.data['2026-10-9'].text=text;state.rev++;engine.notifyLocalChange();};
    return{engine,state,edit};
}
test('条件删除按服务器原样回传强 ETag：不带引号与带引号都可用，弱值和非法值拒绝',async()=>{
    const sent=[];const client=WebDAV.create({baseUrl:'https://dav.example.invalid/dav',folder:'CalendarSync',username:'synthetic',password:'synthetic-only',
        transport:async request=>{sent.push(request.headers['If-Match']);return{status:204,headers:{},body:''};}});
    assert.equal(await client.remove('a.json',{ifMatch:'I6alYNZQN1Og_GT1755Zyw'}),true);
    assert.equal(await client.remove('b.json',{ifMatch:'"v1"'}),true);
    assert.deepEqual(sent,['I6alYNZQN1Og_GT1755Zyw','"v1"']);
    for(const bad of ['W/"v1"','w/v1','two words','a,b','"unterminated','tab\tvalue'])assert.throws(()=>client.remove('c.json',{ifMatch:bad}),/强校验值/);
    assert.equal(sent.length,2);
});
test('坚果云式裸 ETag 下整理成功：快照校验后删除本设备旧变更文件，冷启动可还原',async t=>{
    const server=bareServer();
    server.files.set('device-old.json',{content:JSON.stringify({version:2,deviceId:'old',doc:seed()}),etag:'LegacyBareTag'});
    const local=engineFor(t,server);
    await local.engine.start();local.edit('One');await local.engine.syncNow();local.edit('Two');await local.engine.syncNow();
    const status=local.engine.status();assert.equal(status.state,'ok');assert.equal(status.maintenance.state,'ok');assert.equal(status.maintenance.removedFiles,2);
    const names=[...server.files.keys()];
    assert.equal(names.filter(name=>name.startsWith('device-local-change-')).length,0);
    assert.equal(names.filter(name=>name.startsWith('device-local-checkpoint-')).length,1);
    assert.ok(names.includes('device-old.json'));
    const deletes=server.requests.filter(request=>request.method==='DELETE');
    assert.equal(deletes.length,2);assert.ok(deletes.every(request=>/^Etag[0-9a-z]+_Synthetic-\d+$/.test(request.ifMatch)));
    const fresh=engineFor(t,server,{id:'cold',doc:M.createEmptyDoc()});await fresh.engine.start();
    assert.equal(fresh.state.doc.tables.a.days['2026-10-9'].text,'Two');
});
test('带引号 ETag 的服务器整理行为不变',async t=>{
    const server=bareServer({quoted:true});
    const local=engineFor(t,server);await local.engine.start();local.edit('One');await local.engine.syncNow();local.edit('Two');await local.engine.syncNow();
    assert.equal(local.engine.status().maintenance.state,'ok');
    assert.ok(server.requests.filter(request=>request.method==='DELETE').every(request=>/^"Etag/.test(request.ifMatch)));
});
