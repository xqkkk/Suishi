(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ChronicleDiaryContext = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';
    const I18N = () => globalThis.ChronicleI18n || require('./i18n.js');
    const T = (text, params, context) => I18N().t(text, params, context);
    // 天气名称会写进日记的天气信息（数据），不随界面语言翻译。
    const WEATHER_NAMES = { 0: '晴', 1: '大致晴朗', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
        51: '细雨', 53: '小雨', 55: '中雨', 56: '冻毛雨', 57: '强冻毛雨', 61: '小雨', 63: '中雨', 65: '大雨',
        66: '冻雨', 67: '强冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
        80: '阵雨', 81: '强阵雨', 82: '暴雨', 85: '阵雪', 86: '强阵雪', 95: '雷雨', 96: '雷雨伴冰雹', 99: '强雷雨伴冰雹' };

    // 显示用：存下来的天气名（固定的几种）按当前语言显示；用户自己填的天气原样显示。编辑框里仍是原值。
    const KNOWN_WEATHER = new Set(Object.values(WEATHER_NAMES));
    function weatherLabel(condition) {
        const text = condition === null || condition === undefined ? '' : String(condition);
        if (KNOWN_WEATHER.has(text)) return T(text, null, 'weather');
        const code = /^天气代码 (-?\d+)$/.exec(text);
        return code ? T('天气代码 {code}', { code: code[1] }) : text;
    }

    function coordinates(location) {
        if (!location || typeof location.latitude !== 'number' || typeof location.longitude !== 'number' ||
            !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude) ||
            Math.abs(location.latitude) > 90 || Math.abs(location.longitude) > 180) throw new Error(T('需要有效的经纬度才能获取天气'));
        return { latitude: location.latitude, longitude: location.longitude };
    }
    function weatherUrl(location) {
        const point = coordinates(location);
        // Exact coordinates remain in the diary; weather receives ~1 km precision.
        const query = new URLSearchParams({ latitude: point.latitude.toFixed(2), longitude: point.longitude.toFixed(2),
            current: 'temperature_2m,weather_code', timezone: 'auto', timeformat: 'unixtime' });
        return 'https://api.open-meteo.com/v1/forecast?' + query;
    }
    async function fetchJson(url) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        try {
            const response = await fetch(url, { signal: controller.signal, credentials: 'omit' });
            if (!response.ok) throw new Error(T('天气服务暂不可用'));
            return await response.json();
        } finally { clearTimeout(timeout); }
    }
    async function fetchWeather(location, options = {}) {
        const result = await bounded((options.request || fetchJson)(weatherUrl(location)), options.weatherTimeoutMs ?? 12000);
        const current = result && result.current;
        if (!current || !Number.isFinite(current.temperature_2m) || !Number.isFinite(current.weather_code)) {
            throw new Error(T('天气服务没有返回完整的当前天气'));
        }
        return { condition: WEATHER_NAMES[current.weather_code] || '天气代码 ' + current.weather_code,
            temperature: String(current.temperature_2m) + '℃', code: current.weather_code,
            capturedAt: Number.isFinite(current.time) ? current.time * 1000 : Date.now(),
            provider: 'Open-Meteo', coordinatePrecision: '0.01 degrees' };
    }
    function timeZone() { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
    function browserDevice() {
        const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
        const platform = /Android/i.test(agent) ? 'android' : /Macintosh|Mac OS X/i.test(agent) ? 'macos'
            : /Windows/i.test(agent) ? 'windows' : 'browser';
        return { name: { android: 'Android', macos: 'Mac', windows: 'Windows', browser: '浏览器' }[platform],
            platform, osVersion: '', appVersion: root?.ChronicleAppInfo?.version || '' };
    }
    const clone=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
    const stable=value=>Array.isArray(value)?'['+value.map(stable).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stable(value[key])).join(',')+'}':JSON.stringify(value??null);
    function autoPreference(value){if(value===false||value==='false'||value==='off')return'off';if(value==='prompt')return'prompt';return'auto';}
    function formatTimestamp(value,zone){if(!Number.isFinite(value)||value<=0)return T('未记录');const locale=I18N().locale();try{return new Date(value).toLocaleString(locale,{hour12:false,timeZone:zone||undefined});}catch(_){return new Date(value).toLocaleString(locale,{hour12:false});}}
    function isToday(date,now=Date.now()) {const parts=new Date(now);return String(date||'').split('-').map(Number).join('-')===[parts.getFullYear(),parts.getMonth()+1,parts.getDate()].join('-');}
    const GROUP_FIELDS={location:['address','latitude','longitude','accuracy','capturedAt'],weather:['condition','temperature','code','capturedAt'],device:['name','platform','osVersion','appVersion']};
    function groupHasValue(group,value){return GROUP_FIELDS[group].some(key=>value?.[key]!==null&&value?.[key]!==undefined&&value?.[key]!=='');}
    function rememberCaptured(previous,current,patch,fields,versions){
        const next={...previous};for(const group of ['location','weather']){
            if(!patch[group])continue;const old=previous?.[group],before=clone(current[group]||{}),base=old?clone(old.base):before;
            if(old)for(const key of Object.keys(before)){const id=fields[group]?.find(([,name])=>name===key)?.[0];if(id&&(versions[id]||0)!==(old.versions[id]||0)||stable(before[key])!==stable(old.value[key]))base[key]=clone(before[key]);}
            next[group]={base,value:clone(patch[group]),versions:{...versions}};
        }return next;
    }
    function retractCaptured(current,record,fields,versions){
        const next=clone(current);for(const [group,entry]of Object.entries(record||{})){
            const value={...(next[group]||{})};for(const key of Object.keys(entry.value)){
                const id=fields[group]?.find(([,name])=>name===key)?.[0];if(id&&(versions[id]||0)!==(entry.versions[id]||0)||stable(value[key])!==stable(entry.value[key]))continue;
                if(Object.prototype.hasOwnProperty.call(entry.base,key))value[key]=clone(entry.base[key]);else delete value[key];
            }next[group]=value;
        }return next;
    }
    function capturedPatch(base,current,result,options={}){
        const patch={};for(const group of Object.keys(GROUP_FIELDS)){
            if(!result?.[group]||options.blockedGroups?.includes(group)||options.dirtyGroups?.includes(group)||stable(base?.[group])!==stable(current?.[group]))continue;
            const clocks=Object.keys({...options.baseClocks,...options.currentClocks}).filter(key=>{if(key==='details.'+group||key.startsWith('details.'+group+'.'))return true;try{return JSON.parse(key)[0]===group;}catch(_){return false;}});
            if(clocks.some(key=>(options.baseClocks?.[key]||0)!==(options.currentClocks?.[key]||0)))continue;
            // A location retry does not replace the record's original device.
            const replace=options.replace&&group!=='device';
            if(!replace&&!((group==='device')&&options.provisionalDevice)&&groupHasValue(group,current?.[group]))continue;
            patch[group]={...clone(current?.[group]),...clone(result[group])};
        }
        if(patch.weather&&!patch.location){
            const a=current?.location,b=result.weatherLocation||result.location;
            const locationClocks=Object.keys({...options.baseClocks,...options.currentClocks}).filter(key=>{if(key==='details.location'||key.startsWith('details.location.'))return true;try{return JSON.parse(key)[0]==='location';}catch(_){return false;}});
            const changed=options.dirtyGroups?.includes('location')||stable(base?.location)!==stable(current?.location)||locationClocks.some(key=>(options.baseClocks?.[key]||0)!==(options.currentClocks?.[key]||0));
            // A second CAS against the saved document may follow an editor
            // coordinate check; it still must reject any changed location.
            if(changed||!options.weatherDependencyVerified&&(!Number.isFinite(a?.latitude)||!Number.isFinite(a?.longitude)||a.latitude!==b?.latitude||a.longitude!==b?.longitude))delete patch.weather;
        }
        return patch;
    }
    function bounded(promise,ms){let timer;return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error(T('信息获取超时')),{code:'timeout'})),ms);})]).finally(()=>clearTimeout(timer));}
    let automaticLocationBlockedUntil=0;
    async function collect(options = {}) {
        const platform=options.platform||{},capturedAt=Date.now(),result={device:browserDevice(),timeZone:timeZone(),capturedAt,warnings:[]};
        try{if(platform.getDeviceInfo)result.device=await bounded(platform.getDeviceInfo(),options.deviceTimeoutMs??1500)||result.device;}catch(_){result.warnings.push(T('设备详细信息暂未取得，已保留本机可确定信息'));}
        const permitted=()=>!options.shouldContinue||options.shouldContinue();
        if(!options.includeLocation)return result;
        if(!permitted()||options.recordDate&&!isToday(options.recordDate)){result.locationStatus='cancelled';return result;}
        if(options.automatic&&Date.now()<automaticLocationBlockedUntil){result.locationStatus='retry-required';result.warnings.push(T('自动定位暂不可用，可手动填写或点击获取位置重试'));return result;}
        try {
            if(!platform.getCurrentLocation)throw Object.assign(new Error('不支持定位'),{code:'unsupported'});
            const location=await bounded(platform.getCurrentLocation(),options.locationTimeoutMs??12000);
            if(!permitted()||options.recordDate&&!isToday(options.recordDate))throw Object.assign(new Error('采集已停止'),{code:'cancelled'});
            if(location?.status&&location.status!=='ok')throw Object.assign(new Error('未取得定位'),{code:location.status});
            coordinates(location);result.location={...location,capturedAt:location.capturedAt||Date.now()};result.locationStatus='ok';automaticLocationBlockedUntil=0;
            if(options.includeWeather){try{const weather=await fetchWeather(location,{request:options.request,weatherTimeoutMs:options.weatherTimeoutMs});if(permitted()&&(!options.recordDate||isToday(options.recordDate)))result.weather=weather;}catch(_){result.warnings.push(T('天气获取失败，可稍后重试'));}}
        }catch(error){
            result.locationStatus=error.code||'unavailable';if(options.automatic&&error.code!=='cancelled')automaticLocationBlockedUntil=error.code==='denied'?Infinity:Date.now()+300000;
            if(error.code!=='cancelled')result.warnings.push(T('定位获取失败，可手动填写或重试'));
        }return result;
    }
    return { collect, fetchWeather, weatherUrl, weatherNames: WEATHER_NAMES, weatherLabel, browserDevice, timeZone, coordinates, autoPreference, isToday, groupHasValue, capturedPatch, rememberCaptured, retractCaptured, formatTimestamp, sameValue:(a,b)=>stable(a)===stable(b) };
});
