/** Day One's official JSON/ZIP export adapter. Unknown metadata is retained verbatim. */
(function (root, factory) {
    const node = typeof module === 'object' && module.exports;
    const dependency = (key, file) => root && root[key] || (node ? require(file) : null);
    const api = factory(dependency('fflate','../vendor/fflate'), dependency('CalendarMediaStore','./media-store'),
        dependency('ChronicleDiaryAttachments','./diary-attachments'), dependency('CalendarSyncModel','./sync-model'),
        dependency('ChronicleDiaryNative','./diary-native'), dependency('ChronicleDiarySource','./diary-import-source'),
        () => dependency('ChronicleDiaryTimestampImport','./diary-timestamp-import'));
    if (node) module.exports = api;
    if (root) root.ChronicleDiaryImporters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Zip, Media, Attachments, Model, Native, Source, getTimestampImport) {
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境（vm 测试、导出 PDF 的预览窗口）原样用中文。
    const T = (text, params, context) => {
        let api = globalThis.ChronicleI18n;
        if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } }
        return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole);
    };
    const clone = value => JSON.parse(JSON.stringify(value));
    // Public v3 file-format constants from the official Android backup implementation; not user credentials.
    const YIBEN_FORMAT_CONSTANTS = {"source.json":"wxaj19sd","category.json":"usdfi8op","tag.json":"91knu3nj","model.json":"ssd00dsd","version":"uqwjhd0l"};
    function safePath(path) { return typeof path === 'string' && !path.startsWith('/') && !path.includes('\\') && !path.split('/').some(part => part === '..' || part === '.') && !/^[A-Za-z]:/.test(path); }
    function fail(code, message, details) { const error = new Error(message); error.code = code; error.details = details; throw error; }
    function finiteDate(value, field) { const time = typeof value === 'number' ? value : Date.parse(value); if (!Number.isFinite(time)) fail('INVALID_DATE', T('日记的{field}无效，已停止导入', { field })); return time; }
    function timeZone(value) { try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); return value; } catch (_) { return 'UTC'; } }
    function mediaReferences(record) {
        const refs = [];
        for (const [field, kind] of [['photos','image'],['videos','video'],['audios','audio'],['pdfs','file']]) {
            if (record[field] !== undefined && !Array.isArray(record[field])) fail('INVALID_MEDIA', T('日记附件列表格式无效'));
            for (const item of record[field] || []) refs.push({ field, kind, record: clone(item), order: Number.isFinite(item.orderInEntry) ? item.orderInEntry : refs.length });
        }
        return refs.sort((a,b) => a.order-b.order);
    }
    function findMedia(ref, files, directory) {
        const record = ref.record, explicit = [record.filename, record.fileName, record.path].filter(v => typeof v === 'string');
        const keys = [record.md5, record.identifier, record.uuid].filter(v => typeof v === 'string' && v).map(v => v.toLowerCase());
        const extension = typeof record.type === 'string' && /^[a-zA-Z0-9]{1,8}$/.test(record.type) ? record.type : '';
        const candidates = [...explicit];
        for (const key of keys) if (extension) candidates.push(ref.field + '/' + key + '.' + extension);
        for (const name of candidates) {
            if (!safePath(name)) fail('UNSAFE_PATH', T('备份附件路径不安全'));
            for (const candidate of [directory + name, name]) if (files.has(candidate)) return candidate;
        }
        const matches = [...files.keys()].filter(name => {
            const basename = name.split('/').pop(), stem = basename.replace(/\.[^.]+$/, '').toLowerCase();
            return keys.includes(stem) || explicit.some(e => e.split('/').pop().toLowerCase() === basename.toLowerCase());
        });
        const local = matches.filter(name => name.startsWith(directory + ref.field + '/'));
        if (local.length === 1) return local[0];
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) fail('AMBIGUOUS_MEDIA', T('备份中存在无法唯一对应的附件'), { count: matches.length });
        return null;
    }
    function unzipFiles(bytes, maxBytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), files = new Map();
        const u16 = at => view.getUint16(at, true), u32 = at => view.getUint32(at, true);
        const u64 = at => { const value = Number(view.getBigUint64(at, true)); if (!Number.isSafeInteger(value)) fail('ARCHIVE_TOO_LARGE', T('ZIP 数值超出支持范围')); return value; };
        let end = -1;
        for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (u32(i) === 0x06054b50 && i + 22 + u16(i + 20) === bytes.length) { end = i; break; }
        if (end < 0) fail('INVALID_ZIP', T('ZIP 目录不完整'));
        let count = u16(end + 10), offset = u32(end + 16);
        if (count === 65535 || offset === 0xffffffff) {
            if (end < 20 || u32(end - 20) !== 0x07064b50) fail('INVALID_ZIP', T('ZIP64 目录缺失'));
            const zip64 = u64(end - 12);
            if (u32(zip64) !== 0x06064b50) fail('INVALID_ZIP', T('ZIP64 目录无效'));
            count = u64(zip64 + 32); offset = u64(zip64 + 48);
        }
        if (count > 50000) fail('ARCHIVE_TOO_LARGE', T('ZIP 文件数量过多，请分批导入'));
        let total = 0;
        for (let n = 0; n < count; n++) {
            if (u32(offset) !== 0x02014b50) fail('INVALID_ZIP', T('ZIP 文件目录损坏'));
            const flag = u16(offset + 8), method = u16(offset + 10), crc = u32(offset + 16), nameLength = u16(offset + 28), extraLength = u16(offset + 30), commentLength = u16(offset + 32);
            let compressed = u32(offset + 20), size = u32(offset + 24), local = u32(offset + 42);
            const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
            if (!safePath(name) || files.has(name)) fail('UNSAFE_PATH', T('ZIP 包含重复或不安全路径'));
            let extra = offset + 46 + nameLength, extraEnd = extra + extraLength;
            while (extra + 4 <= extraEnd) {
                const type = u16(extra), length = u16(extra + 2); let cursor = extra + 4;
                if (cursor + length > extraEnd) fail('INVALID_ZIP', T('ZIP 扩展信息损坏'));
                if (type === 1) { if (size === 0xffffffff) { size = u64(cursor); cursor += 8; } if (compressed === 0xffffffff) { compressed = u64(cursor); cursor += 8; } if (local === 0xffffffff) local = u64(cursor); }
                extra += 4 + length;
            }
            offset += 46 + nameLength + extraLength + commentLength;
            if (name.endsWith('/')) continue;
            if (flag & 1) fail('ENCRYPTED_ZIP', T('请提供不带 ZIP 密码的本机导出文件'));
            total += size;
            if (total > maxBytes || size > maxBytes || compressed > bytes.length) fail('ARCHIVE_TOO_LARGE', T('备份解压后过大，请分批导入'));
            if (u32(local) !== 0x04034b50) fail('INVALID_ZIP', T('ZIP 本地文件头无效'));
            const start = local + 30 + u16(local + 26) + u16(local + 28), end = start + compressed;
            if (end > bytes.length) fail('INVALID_ZIP', T('ZIP 附件不完整'));
            const content = method === 0 ? bytes.slice(start, end) : method === 8 ? Zip.inflateSync(bytes.subarray(start, end), { out: new Uint8Array(size) }) : null;
            if (!content || content.length !== size) fail('UNSUPPORTED_ZIP', T('ZIP 压缩方式不支持或文件长度错误'));
            let actual = -1;
            for (const value of content) { actual ^= value; for (let k=0;k<8;k++) actual = (actual >>> 1) ^ ((actual & 1) ? 0xedb88320 : 0); }
            if (((actual ^ -1) >>> 0) !== crc) fail('INVALID_ZIP', T('ZIP 附件校验失败'));
            files.set(name, content);
        }
        return files;
    }
    async function decodeYibenFile(bytes, filename) {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
        // Older official v3 Android exports also write plain JSON before packaging.
        if (text === '3' || text.startsWith('[')) { try { return JSON.parse(text); } catch (_) { fail('INVALID_YIBEN', T('一本日记元数据 JSON 不完整')); } }
        try {
            const encrypted = Media.base64ToBytes(text), constant = new TextEncoder().encode(YIBEN_FORMAT_CONSTANTS[filename]);
            let decoded;
            if (typeof crypto !== 'undefined' && crypto.subtle) {
                const hash = await crypto.subtle.digest('SHA-256', constant), key = await crypto.subtle.importKey('raw', hash, { name: 'AES-CBC' }, false, ['decrypt']);
                decoded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, encrypted));
            } else if (typeof require === 'function') {
                const c = require('crypto'), key = c.createHash('sha256').update(constant).digest(), decipher = c.createDecipheriv('aes-256-cbc', key, Buffer.alloc(16));
                decoded = new Uint8Array(Buffer.concat([decipher.update(encrypted), decipher.final()]));
            } else fail('CRYPTO_UNAVAILABLE', T('当前环境无法解码一本日记备份'));
            return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
        } catch (error) {
            if (error.code === 'CRYPTO_UNAVAILABLE') throw error;
            fail('INVALID_YIBEN', T('一本日记备份解码失败，请选择完整的 v3 备份'));
        }
    }
    function requireLosslessName(value, maximum, label, tag) {
        if (typeof value !== 'string' || value.length > maximum || value !== value.trim() || tag && value !== value.replace(/\s+/g, ' ')) fail('UNSUPPORTED_FIELD_LENGTH', T('{label}超出当前可无损导入的格式范围，已停止导入', { label }));
    }
    function yibenMedia(record) {
        const found = [], seen = new Set();
        for (const field of ['images', 'localImages', 'audio', 'localAudio', 'draw', 'localDraw']) {
            if (record[field] === undefined || record[field] === null || record[field] === '') continue;
            if (typeof record[field] !== 'string') fail('INVALID_YIBEN', T('一本日记附件字段格式无效'));
            for (const raw of record[field].split('|').filter(Boolean)) {
                let name;
                try { name = decodeURIComponent(/^https?:\/\//i.test(raw) ? new URL(raw).pathname.split('/').pop() : raw.replace(/\\/g,'/').split('/').pop()); } catch (_) { fail('INVALID_MEDIA', T('附件名称无法解析')); }
                if (!name || !safePath(name) || name.includes('/')) fail('UNSAFE_PATH', T('一本日记附件名称不安全'));
                if (seen.has(name)) continue; seen.add(name); found.push({ name, raw, field });
            }
        }
        return found;
    }
    async function parseYiben(files, archiveHash, config) {
        const sources = [...files.keys()].filter(name => name.split('/').pop() === 'source.json');
        if (sources.length !== 1) fail('INVALID_YIBEN', T('一本日记备份应包含唯一 source.json'));
        const directory = sources[0].slice(0, -'source.json'.length), decoded = {};
        for (const name of Object.keys(YIBEN_FORMAT_CONSTANTS)) {
            const bytes = files.get(directory + name); if (!bytes) fail('INVALID_YIBEN', T('一本日记备份缺少元数据：{name}', { name }));
            decoded[name] = await decodeYibenFile(bytes, name);
        }
        if (decoded.version !== 3) fail('UNSUPPORTED_YIBEN_VERSION', T('目前支持一本日记 v3 完整备份'));
        const records = decoded['source.json'], categories = decoded['category.json'], tags = decoded['tag.json'], models = decoded['model.json'];
        if (![records,categories,tags,models].every(Array.isArray)) fail('INVALID_YIBEN', T('一本日记备份目录结构无效'));
        if (!records.length && (categories.length || tags.length || models.length)) fail('EMPTY_DIARY_CATALOGS', T('备份中只有分类或模板，请选择包含日记的备份'));
        const catalogs = { categories: clone(categories), tags: clone(tags), models: clone(models), backupVersion: 3 }, seen = new Set(), used = new Set(), missing = [], entries = [];
        const batchId = 'yiben-' + archiveHash.slice(0,16), activeCategories = new Map(), activeTags = [];
        for (const category of categories) if (category && !category.isDeleted && !category.deleted && typeof category.name === 'string' && category.name) { requireLosslessName(category.name,20,T('分类名称', null, 'importField'));activeCategories.set(category.name,{name:category.name,color:category.color||'',order:Number(category.order)||0}); }
        for (const tag of tags) if (tag && !tag.deleted && !tag.isDeleted && typeof tag.name === 'string' && tag.name) { requireLosslessName(tag.name,20,T('标签名称', null, 'importField'),true);activeTags.push({name:tag.name,order:Number(tag.order)||0}); }
        for (let index=0;index<records.length;index++) {
            const record = records[index];
            if (!record || typeof record !== 'object' || typeof record.uuid !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(record.uuid) || typeof record.content !== 'string') fail('INVALID_YIBEN', T('一本日记记录或原始 UUID 无效'));
            if (seen.has(record.uuid)) fail('DUPLICATE_ENTRY', T('一本日记备份含重复 UUID，已停止导入')); seen.add(record.uuid);
            if (!Number.isSafeInteger(record.createTime) || record.createTime < 0 || record.updateTime !== undefined && (!Number.isSafeInteger(record.updateTime) || record.updateTime < 0) || record.tag !== undefined && record.tag !== null && typeof record.tag !== 'string') fail('INVALID_YIBEN', T('一本日记时间或标签字段类型无效'));
            const occurredAt = finiteDate(record.createTime,T('发生时间', null, 'importField')), modifiedAt = record.updateTime === undefined ? occurredAt : finiteDate(record.updateTime,T('修改时间', null, 'importField'));
            const zone = config.timeZone || 'Asia/Shanghai', date = Native.dateKeyForTimestamp(occurredAt,zone);
            if (!date || [record.year,record.monthOfYear,record.dayOfMonth].some(value => value !== undefined) && date !== [record.year,record.monthOfYear,record.dayOfMonth].map(Number).join('-')) fail('DATE_MISMATCH', T('一本日记年月日与时间戳不一致，请确认原导出时区'));
            const title = record.title === undefined || record.title === null ? '' : record.title;requireLosslessName(title,120,T('日记标题', null, 'importField'));
            const categoryName = record.category || record.type || '';requireLosslessName(categoryName,20,T('分类名称', null, 'importField'));
            if (categoryName && !activeCategories.has(categoryName)) activeCategories.set(categoryName,{name:categoryName,color:'',order:activeCategories.size});
            const entryTags = record.tag ? record.tag.split('|') : [], uniqueTags = new Set();
            for(const tag of entryTags){requireLosslessName(tag,20,T('标签', null, 'importField'),true);if(!tag || uniqueTags.has(tag.toLowerCase()))fail('UNSUPPORTED_TAGS',T('标签存在会被旧同步格式合并的重复值，已停止导入'));uniqueTags.add(tag.toLowerCase());}
            const media = [], assets = [];
            for (const ref of yibenMedia(record)) {
                let path = directory + ref.name;
                if (!files.has(path)) { const matches = [...files.keys()].filter(n => n.split('/').pop() === ref.name); if(matches.length>1)fail('AMBIGUOUS_MEDIA',T('附件无法唯一对应'));path=matches[0]; }
                if (!path || !files.has(path)) {missing.push({ordinal:index+1,name:ref.name});continue;}
                used.add(path);const bytes=files.get(path),sha256=await Media.hashBytes(bytes),mime=Attachments.detectMime(bytes,'',ref.name),kind=Attachments.kindFor(mime),id=({image:'img_',audio:'aud_',video:'vid_',file:'att_'})[kind]+sha256;
                media.push({path,bytes,name:ref.name,mime,kind,original:{sourceUrl:ref.raw,field:ref.field},sha256,id});
                assets.push({id,kind,mime,sha256,bytes:bytes.length,sourceName:ref.name,sourceUrl:ref.raw,filename:Media.fileName(id)});
            }
            const payload = {version:1,sourceApp:'一本日记',batchId,recordId:record.uuid,record:clone(record),catalogs,presentation:[],assets};
            const content = Source.pack(record.content,payload), details = Native.sourceDetails(payload);
            details.timeZone=zone;details.hidden=record.isHidden===true||record.isHidden===1;details.trashedAt=record.deleted?modifiedAt:0;
            if(record.m!==undefined)details.compat={...(details.compat||{}),yibenMood:clone(record.m)};
            const entry={id:'yiben_'+record.uuid,date,title,content,category:'',categoryName,tags:entryTags,images:assets.filter(a=>a.kind==='image').map(a=>a.id),attachments:assets.map(a=>({id:a.id,kind:a.kind,mime:a.mime,name:a.sourceName,size:a.bytes,sha256:a.sha256,original:{path:a.filename,sha256:a.sha256,bytes:a.bytes,mime:a.mime}})),mood:'',createdAt:occurredAt,updatedAt:modifiedAt,details,media};
            // Preflight both carriers before any original bytes are written by apply().
            Native.normalizeEntry(entry);entries.push(entry);
        }
        if(missing.length)fail('MISSING_MEDIA',T('一本日记备份缺少 {n} 个原始附件，请补齐附件后重新导入。',{n:missing.length}),missing);
        const metadataFiles = new Set(Object.keys(YIBEN_FORMAT_CONSTANTS).map(n=>directory+n));
        const extras=[...files.keys()].filter(n=>!used.has(n)&&!metadataFiles.has(n)&&!n.startsWith('__MACOSX/')&&!n.endsWith('.DS_Store'));
        return {format:'yiben-v3',version:1,batchId,entries,catalogs,categories:[...activeCategories.values()],tags:activeTags,extraFiles:extras,fileCount:used.size,sources:[sources[0]],modelsPreserved:models.length};
    }
    async function parse(input, options) {
        const config = options || {}, files = new Map();
        let roots = [], archiveHash = '';
        if (input && typeof input === 'object' && !ArrayBuffer.isView(input) && !(input instanceof ArrayBuffer) && typeof input.arrayBuffer !== 'function') roots.push({ name: config.filename || 'Journal.json', value: clone(input) });
        else {
            const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : await Attachments.readBytes(input);
            if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
                if (!Zip) fail('ZIP_UNAVAILABLE', T('ZIP 导入模块尚未加载'));
                archiveHash = await Media.hashBytes(bytes);
                for (const [name, value] of unzipFiles(bytes, config.maxArchiveBytes || 1024 * 1024 * 1024)) files.set(name, value);
                if ([...files.keys()].some(name => name.split('/').pop() === 'diary' && files.has(name.slice(0, -'diary'.length) + 'version_db'))) {
                    const adapter = getTimestampImport();
                    if (!adapter) fail('TIMESTAMP_UNAVAILABLE', T('时间戳日记读取组件未加载'));
                    return adapter.parseFiles(files, archiveHash, config);
                }
                if ([...files.keys()].some(name => name.split('/').pop() === 'source.json' && files.has(name.slice(0,-'source.json'.length)+'version'))) return parseYiben(files, archiveHash, config);
                for (const [name, value] of files) if (/\.json$/i.test(name) && !name.startsWith('__MACOSX/')) {
                    let parsed; try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value)); } catch (_) { continue; }
                    if (parsed && (Array.isArray(parsed.entries) || parsed.format === 'chronicle-complete-backup')) roots.push({ name, value: parsed });
                }
            } else {
                let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch (_) { fail('UNSUPPORTED_FORMAT', T('请提供 Day One 的 JSON 或包含原件的 ZIP 导出')); }
                roots.push({ name: config.filename || 'Journal.json', value });
            }
        }
        for (const [name, value] of Object.entries(config.files || {})) { if (!safePath(name)) fail('UNSAFE_PATH', T('附件路径无效')); files.set(name, await Attachments.readBytes(value)); }
        if (roots.length === 1 && roots[0].value && roots[0].value.format === 'chronicle-complete-backup') return {format:'chronicle-backup',bundle:roots[0].value,entries:[],fileCount:(roots[0].value.files||[]).length,extraFiles:[]};
        if (!roots.length || roots.some(r => !r.value || !Array.isArray(r.value.entries))) fail('UNSUPPORTED_FORMAT', T('备份格式未识别，请重新选择原始备份文件。'));
        const entries = [], missing = [], used = new Set(), ids = new Set();
        for (const root of roots) {
            const directory = root.name.includes('/') ? root.name.slice(0,root.name.lastIndexOf('/')+1) : '';
            const rootMetadata = clone(root.value); delete rootMetadata.entries;
            for (const record of root.value.entries) {
                if (!record || typeof record !== 'object' || typeof record.text !== 'string') fail('INVALID_ENTRY', T('日记正文结构无效，已停止导入'));
                const occurredAt = finiteDate(record.creationDate, T('记录日期', null, 'importField')), modifiedAt = record.modifiedDate ? finiteDate(record.modifiedDate, T('修改日期', null, 'importField')) : occurredAt;
                const rawId = typeof record.uuid === 'string' && record.uuid || await Media.hashBytes(new TextEncoder().encode(JSON.stringify(record)));
                const id = 'dayone_' + await Media.hashBytes(new TextEncoder().encode(rawId));
                if (ids.has(id)) fail('DUPLICATE_ENTRY', T('同一备份含重复日记标识，已停止导入')); ids.add(id);
                const media = [];
                for (const ref of mediaReferences(record)) {
                    const path = findMedia(ref, files, directory);
                    if (!path) { missing.push({ entryId: id, kind: ref.kind, reference: ref.record.md5 || ref.record.identifier || '' }); continue; }
                    used.add(path); const bytes = files.get(path);
                    media.push({ path, bytes, kind: ref.kind, mime: Attachments.detectMime(bytes, '', path), name: path.split('/').pop(), original: ref.record });
                }
                const normalizedTags = Array.isArray(record.tags) ? record.tags : [], tagNames = new Set();
                for (const tag of normalizedTags) { requireLosslessName(tag,20,T('标签', null, 'importField'),true); if (!tag || tagNames.has(tag.toLowerCase())) fail('UNSUPPORTED_TAGS',T('标签会被当前同步格式合并，已停止导入')); tagNames.add(tag.toLowerCase()); }
                const zone = timeZone(record.timeZone || 'UTC');
                entries.push({ id, date: Native.dateKeyForTimestamp(occurredAt, zone), title: '', content: record.text, tags: Array.isArray(record.tags) ? record.tags.map(String) : [], images: [], attachments: [], createdAt: occurredAt, updatedAt: modifiedAt,
                    details: Native.normalizeDetails({ occurredAt, recordedAt: occurredAt, modifiedAt, timeZone: zone, format: 'markdown', pinnedAt: record.isPinned || record.starred ? modifiedAt : 0,
                        location: record.location ? { ...clone(record.location), address: record.location.placeName || record.location.localityName || record.location.address || '', capturedAt: occurredAt } : null,
                        weather: record.weather ? { ...clone(record.weather), condition: record.weather.conditionsDescription || '', temperature: record.weather.temperatureCelsius ?? '', capturedAt: occurredAt } : null,
                        device: { name: record.creationDevice || '', platform: record.creationDeviceType || '', osVersion: record.creationOSVersion || '' },
                        compat: { dayone: { record: clone(record), archiveMetadata: rootMetadata } } }), media });
            }
        }
        if (missing.length) fail('MISSING_MEDIA', T('备份缺少 {n} 个原始附件。请从 Day One 重新导出并勾选包含媒体，已停止导入。', { n: missing.length }), missing);
        const extras = [...files.keys()].filter(name => !used.has(name) && !/\.json$/i.test(name) && !name.startsWith('__MACOSX/') && !name.endsWith('.DS_Store'));
        return { format: 'dayone', version: 1, entries, extraFiles: extras, fileCount: used.size, sources: roots.map(r=>r.name) };
    }
    async function apply(plan, options) {
        const config = options || {};
        if (!plan || !['dayone','yiben-v3','timestamp-v20'].includes(plan.format) || !Array.isArray(plan.entries) || !config.mediaStore) throw new Error(T('导入计划或附件存储无效'));
        if (plan.incomplete || plan.missingMedia?.length) fail('MISSING_MEDIA', T('图片原件尚未补齐，导入计划未写入数据'));
        const doc = clone(config.doc || Model.createEmptyDoc());
        if (!doc.diary) doc.diary = { entries: {}, categories: {} }; if (!doc.diary.entries) doc.diary.entries = {};
        if (!doc.diary.categories) doc.diary.categories = {};
        if (!doc.diary.tags) doc.diary.tags = {};
        const categoryIds = new Map();
        for(const category of plan.categories || []) {
            const existing = Object.entries(doc.diary.categories).find(([,c])=>!c.deleted&&c.name===category.name);
            const id = existing ? existing[0] : 'yiben_cat_' + (await Media.hashBytes(new TextEncoder().encode(category.name))).slice(0,24);
            categoryIds.set(category.name,id);
            if(!existing) Model.saveDiaryCategory(doc,{...category,id});
        }
        const registerTag = (name, order) => {
            if (typeof name !== 'string' || !name || Object.prototype.hasOwnProperty.call(doc.diary.tags,name)) return;
            const nextOrder = Object.values(doc.diary.tags).reduce((max,tag)=>Math.max(max,Number(tag?.order)||0),-1)+1;
            Object.defineProperty(doc.diary.tags,name,{value:{order:Number.isFinite(order)?order:nextOrder,updatedAt:Model.nextTimestamp()},enumerable:true,configurable:true,writable:true});
        };
        for(const tag of plan.tags || []) registerTag(tag.name,tag.order);
        let imported = 0, skipped = 0;
        for (const prepared of plan.entries) {
            if (doc.diary.entries[prepared.id]) { skipped++; continue; }
            const entry = clone({ ...prepared, media: undefined }); delete entry.media;
            if(entry.categoryName !== undefined){entry.category=categoryIds.get(entry.categoryName)||'';delete entry.categoryName;}
            const plannedAttachments = new Map((entry.attachments || []).map(asset => [asset.id, asset]));
            entry.attachments=[];
            Native.normalizeEntry(entry);
            for (const media of prepared.media) {
                const saved = await config.mediaStore.addAttachment(media.bytes, { name: media.name, mime: media.mime, createdAt: entry.createdAt, width: media.original.width, height: media.original.height, duration: media.original.duration });
                const attachment = { ...(plannedAttachments.get(saved.id) || {}), ...saved };
                const origin = plan.format === 'dayone' ? 'dayone' : plan.format === 'timestamp-v20' ? 'timestamp' : 'yiben';
                attachment.compat = { ...(plannedAttachments.get(saved.id)?.compat || {}), [origin]: clone(media.original), archivePath: media.path };
                entry.attachments.push(attachment);
            }
            entry.images = Attachments.imageIds(entry.attachments);
            doc.diary.entries[entry.id] = Native.normalizeEntry(entry); delete doc.diary.entries[entry.id].id;
            // Formats such as Timestamp and Day One have no separate tag catalog.
            // Register actual imported tags without changing entry timestamps.
            (doc.diary.entries[entry.id].tags || []).forEach(name => registerTag(name));
            imported++;
        }
        return { doc, imported, skipped, files: plan.fileCount, summary: plan.summary, warnings: plan.extraFiles.length ? [{ code: 'UNREFERENCED_FILES', count: plan.extraFiles.length, paths: plan.extraFiles }] : [] };
    }
    return { parse, parseDayOne: parse, apply, supportedFormats: ['dayone-json', 'dayone-zip','yiben-v3-zip','timestamp-v20-zip','chronicle-complete-backup'] };
});
