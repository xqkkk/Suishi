'use strict';
const os=require('node:os'),{execFile}=require('node:child_process');
// Public Apple model names, not serial numbers or per-machine identifiers.
// Source: https://support.apple.com/en-au/102869 (checked 2026-10-02).
const MAC_NAMES={
    'Mac16,13':'MacBook Air (15-inch, M4, 2025)', 'Mac16,12':'MacBook Air (13-inch, M4, 2025)',
    'Mac15,13':'MacBook Air (15-inch, M3, 2024)', 'Mac15,12':'MacBook Air (13-inch, M3, 2024)',
    'Mac14,15':'MacBook Air (15-inch, M2, 2023)', 'Mac14,2':'MacBook Air (M2, 2022)',
    'MacBookAir10,1':'MacBook Air (M1, 2020)'
};
function create(options={}){
    const platform=options.platform||process.platform,run=options.execFile||execFile,system=options.os||os;let pending;
    return function deviceInfo(appVersion){
        if(!pending)pending=(async()=>{
            const chip=system.cpus()[0]?.model||system.arch();let modelIdentifier='';
            if(platform==='darwin')modelIdentifier=await new Promise(resolve=>{
                run('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:1000,maxBuffer:1024},(error,out)=>{
                    const model=String(out||'').trim();resolve(!error&&/^[A-Za-z]+\d+,\d+$/.test(model)?model:'');
                });
            });
            const modelName=MAC_NAMES[modelIdentifier]||modelIdentifier;
            return{name:platform==='darwin'?(modelName||'Mac')+' · '+chip:(platform==='win32'?'Windows PC':'Desktop')+' · '+chip,
                platform,osVersion:options.osVersion||system.release(),architecture:system.arch(),...(modelIdentifier?{modelIdentifier,model:modelName}:{})};
        })();
        return pending.then(device=>({...device,appVersion:String(appVersion||'')}));
    };
}
module.exports={create};
