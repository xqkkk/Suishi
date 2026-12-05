/** Portable Chronicle archive: complete sync document, all original media, integrity manifest. */
(function (root, factory) {
    const node = typeof module === 'object' && module.exports;
    const api = factory(node ? require('./media-store') : root.CalendarMediaStore, node ? require('./diary-attachments') : root.ChronicleDiaryAttachments,
        node ? require('./sync-model') : root.CalendarSyncModel, node ? require('./diary-import-source') : root.ChronicleDiarySource, node ? require('./diary-native') : root.ChronicleDiaryNative);
    if (node) module.exports = api;
    if (root) root.ChronicleDiaryBackup = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Media, Attachments, Model, Source, Native) {
    'use strict';
    // 界面文字：按当前界面语言查 i18n.js 的译文；没有 i18n.js 的环境（vm 测试、导出 PDF 的预览窗口）原样用中文。
    const i18n = () => { let api = globalThis.ChronicleI18n; if (!api && typeof require === 'function') { try { api = require('./i18n.js'); } catch (_) { api = null; } } return api; };
    const T = (text, params, context) => { const api = i18n(); return api ? api.t(text, params, context) : String(text).replace(/\{(\w+)\}/g, (whole, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key] ?? '') : whole); };
    // 心情存的是原值（预设心情是中文），导出时按当前语言显示；拿不到心情模块就原样写。
    const weatherLabel = text => { let context = typeof globalThis !== 'undefined' ? globalThis.ChronicleDiaryContext : null; if (!context && typeof require === 'function') { try { context = require('./diary-context.js'); } catch (_) { context = null; } } return context && typeof context.weatherLabel === 'function' ? context.weatherLabel(text) : text; };
    const moodLabel = mood => { let picker = typeof globalThis !== 'undefined' ? globalThis.ChronicleMoodPicker : null; if (!picker && typeof require === 'function') { try { picker = require('./mood-picker.js'); } catch (_) { picker = null; } } return picker && typeof picker.label === 'function' ? picker.label(mood) : mood; };
    const english = () => { const api = i18n(); return Boolean(api && api.isEnglish && api.isEnglish()); };
    const FORMAT = 'chronicle-complete-backup', VERSION = 1;
    const clone = value => JSON.parse(JSON.stringify(value));
    const encode = value => new TextEncoder().encode(JSON.stringify(value));
    function safeName(name) { return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,220}$/.test(name) && !name.includes('..'); }
    function entries(doc) { return Object.entries(doc && doc.diary && doc.diary.entries || {}).map(([id, value]) => Object.assign({ id }, value)); }
    const DRAFT_STORAGE_KEYS = ['chronicleDiaryDrafts', 'chronicleMobileDiaryDrafts'];
    function draftEntries(storageData) {
        const all = [];
        for (const key of DRAFT_STORAGE_KEYS) {
            const raw = storageData && storageData[key];
            if (raw === undefined || raw === null || raw === '') continue;
            let drafts;
            try { drafts = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { throw new Error(T('本机草稿格式损坏，请修复草稿后重试')); }
            if (!drafts || typeof drafts !== 'object') throw new Error(T('本机草稿格式无效'));
            for (const rawValue of Object.values(drafts)) {
                let value = rawValue;
                if (typeof value === 'string') { try { value = JSON.parse(value); } catch (_) { throw new Error(T('本机草稿内容损坏，请修复草稿后重试')); } }
                if (!value || typeof value !== 'object') continue;
                all.push(value);
                const fields = value.fields || value.editing || {};
                all.push({ images: fields.images || [], attachments: [...(fields.attachments || []), ...(fields.attachmentsBase || [])] });
                if (value.originalContent || fields.originalContent) all.push({ content: value.originalContent || fields.originalContent });
            }
        }
        return all;
    }
    function references(doc, storageData) {
        const refs = new Map();
        for (const entry of entries(doc).concat(Model.collectCellSourceEntries?.(doc) || [], draftEntries(storageData))) for (const attachment of Attachments.list(Object.assign({}, entry, Native && Native.normalizeEntry(entry) || {}))) {
            const a = clone(attachment), original = a.original || {};
            const name = original.path || Media.fileName(a.id);
            if (!safeName(name)) throw new Error(T('备份包含不安全的附件路径'));
            if (refs.has(name) && refs.get(name).sha256 && a.sha256 && refs.get(name).sha256 !== a.sha256) throw new Error(T('附件引用校验值冲突'));
            const previous = refs.get(name);
            refs.set(name, { name, id: a.id, attachmentId: a.id, role: 'original', mime: a.mime || previous?.mime || '', sha256: original.sha256 || a.sha256 || previous?.sha256 || '', attachment: a.sha256 || !previous?.attachment ? a : previous.attachment, required: true });
            const preview = a.preview || {}, previewId = preview.id || Media.thumbId(a.id), previewName = preview.path || Media.fileName(previewId);
            if (a.kind === 'image' || a.kind === 'video' || a.preview) {
                if (!safeName(previewName)) throw new Error(T('备份包含不安全的预览路径'));
                refs.set(previewName, { name: previewName, id: previewId, attachmentId: a.id, role: 'preview', mime: preview.mime || 'image/jpeg', sha256: preview.sha256 || '', required: Boolean(a.preview) });
            }
        }
        return Array.from(refs.values());
    }
    function checksumPayload(bundle) { return { format: bundle.format, version: bundle.version, createdAt: bundle.createdAt, doc: bundle.doc, storageData: bundle.storageData, files: bundle.files.map(f => ({ name: f.name, id: f.id, role: f.role, attachmentId: f.attachmentId, size: f.size, sha256: f.sha256, mime: f.mime })) }; }
    async function createBundle(options) {
        const config = options || {}, doc = clone(config.doc), mediaStore = config.mediaStore;
        if (!doc || !doc.diary || !mediaStore) throw new Error(T('完整备份需要日记数据和附件存储'));
        await mediaStore.ready();
        const files = [], missing = [];
        for (const ref of references(doc, config.storageData)) {
            let data = await mediaStore.readFile(ref.name);
            if (data === null && config.fetchMissing !== false) {
                await mediaStore.ensureLocal(ref.id, { path: ref.name, sha256: ref.sha256 });
                data = await mediaStore.readFile(ref.name);
            }
            if (data === null) { if (ref.required) missing.push(ref.name); continue; }
            const sha256 = await Media.hashBytes(data);
            if (ref.sha256 && sha256 !== ref.sha256) throw new Error(T('备份附件校验失败：{name}', { name: ref.name }));
            files.push({ name: ref.name, id: ref.id, role: ref.role, attachmentId: ref.attachmentId, size: data.length, sha256, mime: ref.mime || Attachments.detectMime(data), data: Media.bytesToBase64(data) });
        }
        if (missing.length) { const error = new Error(T('还有 {n} 个附件未下载，无法生成完整备份', { n: missing.length })); error.code = 'MISSING_MEDIA'; error.missing = missing; throw error; }
        const bundle = { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), doc, storageData: clone(config.storageData || {}), files };
        bundle.sha256 = await Media.hashBytes(encode(checksumPayload(bundle)));
        await validateBundle(bundle);
        return bundle;
    }
    async function validateBundle(input) {
        const bundle = typeof input === 'string' ? JSON.parse(input) : input;
        if (!bundle || bundle.format !== FORMAT || bundle.version !== VERSION || !bundle.doc || !bundle.doc.diary || !Array.isArray(bundle.files)) throw new Error(T('请选择岁时完整备份文件'));
        if (typeof bundle.sha256 !== 'string' || await Media.hashBytes(encode(checksumPayload(bundle))) !== bundle.sha256) throw new Error(T('备份文件校验失败，请重新导出'));
        const seen = new Set(), decoded = new Map();
        for (const file of bundle.files) {
            if (!safeName(file.name) || seen.has(file.name) || !Attachments.validId(file.id)) throw new Error(T('备份附件路径或标识无效'));
            seen.add(file.name);
            const data = Media.base64ToBytes(file.data);
            if (data.length !== file.size || await Media.hashBytes(data) !== file.sha256) throw new Error(T('备份附件内容损坏：{name}', { name: file.name }));
            decoded.set(file.name, data);
        }
        const filesByName = new Map(bundle.files.map(f => [f.name, f]));
        for (const ref of references(bundle.doc, bundle.storageData)) {
            const file = filesByName.get(ref.name);
            if (ref.required && !file) throw new Error(T('备份缺少原件：{name}', { name: ref.name }));
            if (file && ref.sha256 && file.sha256 !== ref.sha256) throw new Error(T('日记与附件校验值不一致'));
        }
        return { bundle, decoded, entryCount: entries(bundle.doc).length, fileCount: bundle.files.length, totalBytes: bundle.files.reduce((sum, f) => sum + f.size, 0) };
    }
    async function restoreBundle(input, options) {
        const config = options || {}, validated = await validateBundle(input), bundle = validated.bundle;
        if (!config.mediaStore || typeof config.writeDoc !== 'function') throw new Error(T('恢复接口不完整'));
        // Validate every byte before writing anything. Publish the merged document only after originals are safe.
        const currentDoc = typeof config.getCurrentDoc === 'function' ? await config.getCurrentDoc() : config.currentDoc;
        const doc = currentDoc ? Model.mergeDocs([clone(currentDoc), clone(bundle.doc)]) : clone(bundle.doc);
        for (const file of bundle.files) await config.mediaStore.importFile(file.name, validated.decoded.get(file.name), { id: file.id, sha256: file.sha256 });
        for (const ref of references(bundle.doc, bundle.storageData)) if (ref.attachment) await config.mediaStore.registerAttachment(ref.attachment);
        const freshDoc = typeof config.getCurrentDoc === 'function' ? await config.getCurrentDoc() : null;
        const latest = freshDoc ? Model.mergeDocs([clone(freshDoc), doc]) : doc;
        await config.writeDoc(latest, clone(bundle.storageData || {}));
        return { doc: latest, entries: validated.entryCount, files: validated.fileCount, bytes: validated.totalBytes };
    }
    function bodyOf(entry) { if (Native && Native.visibleBody) return Native.visibleBody(entry.content || ''); return Source && Source.unpack ? Source.unpack(entry.content || '').body : String(entry.content || ''); }
    function readableEntries(doc, options) {
        const config = options || {};
        return entries(doc).map(e => Object.assign({}, e, Native && Native.normalizeEntry(e) || {})).filter(e => !e.deleted && (!e.details || !e.details.revisionOf && e.details.recordKind !== 'event-type') && (config.includeHidden || !(e.trashed || e.hidden || e.details && (e.details.hidden || e.details.trashedAt || e.details.draft || e.details.template)))).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }
    function metadataRows(entry, doc) {
        const d = entry.details || {}, rows = [];
        const en = english(), stamp = value => { try { return new Intl.DateTimeFormat(en ? 'en-US' : 'zh-CN', Object.assign({ timeZone: d.timeZone || 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium' }, en ? { hourCycle: 'h23' } : {})).format(new Date(value)); } catch (_) { return String(value); } };
        if (Number.isFinite(d.occurredAt)) rows.push([T('发生时间', null, 'exportMeta'), stamp(d.occurredAt)]);
        if (Number.isFinite(d.recordedAt)) rows.push([T('创建时间', null, 'exportMeta'), stamp(d.recordedAt)]);
        if (Number.isFinite(d.modifiedAt)) rows.push([T('修改时间', null, 'exportMeta'), stamp(d.modifiedAt)]);
        if (d.timeZone) rows.push([T('时区', null, 'exportMeta'), d.timeZone]);
        if (d.recordKind === 'event' && d.event) {
            const event = d.event, typeEntry = doc && doc.diary && doc.diary.entries && doc.diary.entries[event.typeId];
            const typeDetails = typeEntry && (Native && Native.detailsForEntry ? Native.detailsForEntry(typeEntry) : typeEntry.details);
            const type = typeDetails && typeDetails.eventType;
            if (type && type.name) rows.push([T('事件类型', null, 'exportMeta'), type.name]);
            if (event.value !== null && event.value !== undefined && Number.isFinite(event.value)) rows.push([T('数值', null, 'exportMeta'), String(event.valueText || event.value) + (event.unit ? ' ' + event.unit : '')]);
            if (event.optionLabels && event.optionLabels.length) rows.push([T('选项', null, 'exportMeta'), event.optionLabels.join(T('、'))]);
            if (Number.isFinite(event.startedAt)) rows.push([type && type.startLabel || T('开始时间', null, 'exportMeta'), stamp(event.startedAt)]);
            if (Number.isFinite(event.endedAt)) rows.push([type && type.endLabel || T('结束时间', null, 'exportMeta'), stamp(event.endedAt)]);
            if (event.location) {
                const location = event.location, address = location.address || location.name || location.placeName || '';
                if (address) rows.push([T('事件地点', null, 'exportMeta'), address]);
                if (Number.isFinite(location.latitude) && Number.isFinite(location.longitude)) rows.push([T('事件坐标', null, 'exportMeta'), location.latitude + ', ' + location.longitude]);
            }
            if (event.linkedDiaryId) {
                const linked = doc && doc.diary && doc.diary.entries && doc.diary.entries[event.linkedDiaryId];
                rows.push([T('关联日记', null, 'exportMeta'), linked ? [linked.date, linked.title].filter(Boolean).join(' · ') || event.linkedDiaryId : event.linkedDiaryId]);
            }
        }
        if (entry.mood) rows.push([T('心情', null, 'exportMeta'), moodLabel(entry.mood)]);
        const category = doc && doc.diary && doc.diary.categories && doc.diary.categories[entry.category];
        if (entry.category) rows.push([T('日记本', null, 'exportMeta'), category && category.name || entry.category]);
        if (entry.tags && entry.tags.length) rows.push([T('标签', null, 'exportMeta'), entry.tags.join(T('、'))]);
        if (d.location) {
            const l = d.location, address = l.address || l.name || l.placeName || '';
            if (address) rows.push([T('地点', null, 'exportMeta'), address]);
            if (Number.isFinite(l.latitude) && Number.isFinite(l.longitude)) rows.push([T('坐标', null, 'exportMeta'), l.latitude + ', ' + l.longitude]);
        }
        if (d.weather) { const w = d.weather, temperature = w.temperature !== '' && w.temperature !== undefined && w.temperature !== null ? String(w.temperature) : '', parts = [weatherLabel(w.condition || w.description || w.text || ''), temperature ? temperature + (/^[+-]?[\d.]+$/.test(temperature.trim()) ? ' °C' : '') : ''].filter(Boolean); if (parts.length) rows.push([T('天气', null, 'exportMeta'), parts.join(' · ')]); }
        if (d.device && d.device.name) rows.push([T('设备', null, 'exportMeta'), d.device.name]);
        if (d.pinnedAt) rows.push([T('置顶', null, 'exportMeta'), T('是', null, 'exportMeta')]);
        return rows;
    }
    function exportText(doc, options) {
        return readableEntries(doc, options).map(entry => {
            const meta = metadataRows(entry, doc).map(row => T('{label}：{value}', { label: row[0], value: row[1] })), attachments = Attachments.list(entry);
            if (attachments.length) meta.push(T('附件：{names}', { names: attachments.map(a => a.name || a.id).join(T('、')) }));
            // 正文里的图片在纯文字导出里写作“[图片]”，原图另见附件。
            return [entry.date || '', entry.title || '', meta.join('\n'), bodyOf(entry).replace(/!\[(?:[^\]\\\n]|\\.)*\]\(chronicle-asset:[A-Za-z0-9][A-Za-z0-9_-]{0,180}\)/g, '[图片]')].filter(Boolean).join('\n');
        }).join('\n\n' + '—'.repeat(36) + '\n\n') + '\n';
    }
    function escapeHtml(text) { return String(text === undefined ? '' : text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
    async function exportHTML(doc, options) {
        const config = options || {}, sections = [];
        for (const entry of readableEntries(doc, config)) {
            const media = [];
            for (const attachment of Attachments.list(entry)) {
                const name = attachment.original && attachment.original.path || Media.fileName(attachment.id);
                const bytes = config.mediaStore ? await config.mediaStore.readFile(name) : null;
                const label = escapeHtml(attachment.name || attachment.id);
                if (bytes && attachment.kind === 'image') media.push('<figure data-attachment-id="' + escapeHtml(attachment.id) + '" data-name="' + label + '"><img src="data:' + escapeHtml(Attachments.detectMime(bytes, attachment.mime)) + ';base64,' + Media.bytesToBase64(bytes) + '" alt="' + label + '"><figcaption>' + escapeHtml(attachment.caption || attachment.name || attachment.id) + '</figcaption></figure>');
                else media.push('<p class="attachment">' + T('附件：{name}（{kind}）', { name: label, kind: escapeHtml(attachment.kind) }) + '</p>');
            }
            const metadata = metadataRows(entry, doc).map(row => '<div><dt>' + escapeHtml(row[0]) + '</dt><dd>' + escapeHtml(row[1]) + '</dd></div>').join('');
            sections.push('<article><header><time>' + escapeHtml(entry.date) + '</time><h2>' + escapeHtml(entry.title) + '</h2></header><dl class="metadata">' + metadata + '</dl><div class="body" data-format="' + (Native && Native.detailsForEntry(entry).format === 'markdown' ? 'markdown' : 'plain') + '">' + escapeHtml(bodyOf(entry)) + '</div>' + media.join('') + '</article>');
        }
        const en = english();
        return '<!doctype html><html lang="' + (en ? 'en' : 'zh-CN') + '"><meta charset="utf-8"><title>' + escapeHtml(T('岁时日记')) + '</title><style>body{font:15px/1.8 system-ui,sans-serif;color:#20332f;margin:36px}article{break-inside:auto;page-break-after:always;max-width:900px;margin:auto}article:last-child{page-break-after:auto}time,figcaption,.attachment{color:#64706b}h2{font-size:24px;margin:8px 0 20px}.body{white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:100%;max-height:650px;object-fit:contain}figure{break-inside:avoid;margin:24px 0}.metadata{font-size:12px;color:#64706b;margin:0 0 24px}.metadata div{display:flex;gap:12px}.metadata dt{width:' + (en ? '96px' : '66px') + ';flex:none}.metadata dd{margin:0}</style><body>' + sections.join('') + '</body></html>';
    }
    return { FORMAT, VERSION, references, create: createBundle, createBundle, validate: validateBundle, validateBundle, restore: restoreBundle, restoreBundle, exportText, exportHTML, escapeHtml };
});
