'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),T=require('../shared/sync-transfer');
test('only confirmed transfers have a success label; failure and unknown sizes do not fabricate zero uploads',()=>{
    for(const value of [undefined,{}, {verifiedAt:0,bytes:123,mode:'delta'}, {verifiedAt:1,bytes:NaN,mode:'delta'}, {verifiedAt:1,bytes:-1,mode:'delta'}, {verifiedAt:1,bytes:10,mode:'unknown'}])assert.equal(T.describe(value),'');
    assert.equal(T.describe({verifiedAt:1,bytes:713,mode:'delta',changeCount:1}),'最近成功：增量上传 713 B · 1 项变更');
    assert.equal(T.describe({verifiedAt:1,bytes:16912724,mode:'snapshot'}),'最近成功：完整备份 16.1 MB');
    assert.equal(T.describe({verifiedAt:1,bytes:2048,mode:'snapshot',kind:'checkpoint',changeCount:99}),'最近成功：整理云端记录 2.0 KB');
    assert(!T.describe({verifiedAt:1,bytes:100,mode:'delta',changeCount:'private'}).includes('private'));
});
