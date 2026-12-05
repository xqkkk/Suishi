/* Shared desktop/Android event forms. All imported labels are plain text. */
(function (root) {
    'use strict';
    const E = () => root.ChronicleDiaryEvents, N = () => root.ChronicleDiaryNative;
    const I18N = () => globalThis.ChronicleI18n || require('./i18n.js');
    const T = (text, params, context) => I18N().t(text, params, context);
    const clone = value => JSON.parse(JSON.stringify(value));
    const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = String(text); return node; };
    const button = (text, run, cls = 'eui-button') => { const node = el('button', cls, text); node.type = 'button'; node.onclick = run; return node; };
    const names = () => ({ number: T('数值', null, 'event-kind'), counter: T('计数'), choice: T('选项', null, 'event-kind'), location: T('地点'), interval: T('起止时间'), text: T('文字'), composite: T('组合记录'), unknown: T('原有类型') });
    function field(host, label, name, value = '', type = 'text') {
        const row = el('label', 'eui-field'), input = el(type === 'textarea' ? 'textarea' : 'input');
        if (type !== 'textarea') input.type = type;
        input.dataset.eventField = name; input.setAttribute('aria-label', label); input.value = value == null ? '' : String(value);
        row.append(el('span', 'eui-label', label), input); host.append(row); return input;
    }
    function select(host, label, name, choices, value) {
        const row = el('label', 'eui-field'), input = el('select'); input.dataset.eventField = name; input.setAttribute('aria-label', label);
        for (const [id, text] of choices) { const option = el('option', '', text); option.value = id; input.append(option); }
        input.value = value; row.append(el('span', 'eui-label', label), input); host.append(row); return input;
    }
    function check(host, label, name, checked) {
        const row = el('label', 'eui-check'), input = el('input'); input.type = 'checkbox'; input.checked = Boolean(checked); input.dataset.eventField = name;
        input.setAttribute('aria-label', label); row.append(input, el('span', '', label)); host.append(row); return input;
    }
    function decimal(text, message, optional = false) {
        if (!text.trim() && optional) return null;
        if (!text.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()) || !Number.isFinite(Number(text))) throw new Error(message);
        return Number(text);
    }
    function timeText(value, zone) {
        const part = N().dateTimeParts(value, zone);
        return part ? part.inputDate + 'T' + part.time + ':' + String(part.second).padStart(2, '0') + '.' + String(part.millisecond).padStart(3, '0') : '';
    }
    function timeValue(text, zone, prior, optional) {
        if (!text && optional) return null;
        if (text === timeText(prior, zone)) return prior;
        const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(text);
        if (!match || Number(match[3] || 0) > 59) throw new Error(T('请填写有效的起止时间。'));
        return N().timestampForDateTime(match[1], match[2], zone, null) + Number(match[3] || 0) * 1000 + Number((match[4] || '').padEnd(3, '0'));
    }
    function mountEditor(host, options) {
        const config = options || {}, state = config.state || {}, entry = config.entry || {};
        const provided = state.event || state.details?.event || entry.details?.event || {};
        let base = E().normalizeEvent(provided), disposed = false;
        const initial = clone(base), zone = state.details?.timeZone || entry.details?.timeZone || 'Asia/Shanghai';
        const savedEntry = Boolean(entry.id || state.id || Object.hasOwn(entry, 'createdAt') || Object.hasOwn(entry, 'updatedAt'));
        const presetValue = typeof provided.kind === 'string' && Boolean(provided.kind) && provided.kind !== 'unknown' &&
            (base.value !== null || base.optionIds.length > 0 || base.startedAt !== null || base.endedAt !== null ||
                Boolean(typeof base.text === 'string' && base.text.trim()) || Boolean(base.location && (base.location.name || base.location.address || base.location.city ||
                    Number.isFinite(base.location.latitude) || Number.isFinite(base.location.longitude))));
        const originalTypeId = base.typeId || '';
        const shell = el('section', 'eui-editor'), controls = el('div', 'eui-grid'), error = el('p', 'eui-error'); error.setAttribute('role', 'status');
        const types = E().listEventTypes(config.doc, { includeArchived: true, includeHidden: true });
        const choices = [['', T('选择事件类型')]];
        for (const typeEntry of types) { const type = E().readEventType(typeEntry); if (!type.archived || typeEntry.id === base.typeId) choices.push([typeEntry.id, type.archived ? T('{name}（已归档）', { name: type.name }) : type.name]); }
        if (base.typeId && !choices.some(item => item[0] === base.typeId)) choices.push([base.typeId, T('原有事件类型')]);
        const typeSelect = select(shell, T('事件类型', null, 'event-field'), 'typeId', choices, base.typeId || '');
        shell.append(controls, error); host.replaceChildren(shell);
        let inputs = {}, activeType = null, rawDraft = base.rawDraft || {}, baselineValueText = '', activeId = base.typeId || '';
        const draftsByType = new Map();
        function semantics() {
            // A type definition may have changed since an old event was recorded.
            // Editing its note must not reinterpret an unchanged quantity/unit.
            const preserve = (savedEntry || presetValue) && activeId === originalTypeId;
            return { kind: preserve ? base.kind : activeType?.kind || base.kind,
                unit: preserve ? base.unit : activeType?.unit ?? base.unit };
        }
        function currentType() { const item = types.find(type => type.id === typeSelect.value); return item && E().readEventType(item); }
        function notify() { error.textContent = ''; if (!disposed && typeof config.onChange === 'function') config.onChange(read({ validate: false })); }
        function build() {
            controls.replaceChildren(); inputs = {}; activeType = currentType();
            const { kind, unit } = semantics();
            const value = (key, fallback) => rawDraft[key] === undefined ? fallback : rawDraft[key];
            if (['number', 'counter'].includes(kind)) {
                baselineValueText = base.valueText || (base.value === null ? '' : String(base.value));
                inputs.value = field(controls, unit ? T('数值（{unit}）', { unit }) : T('数值'), 'value', value('value', baselineValueText)); inputs.value.inputMode = 'decimal';
            } else if (kind === 'choice') {
                const group = el('fieldset', 'eui-options'); group.append(el('legend', 'eui-label', T('选择记录')));
                const options = [...(activeType?.options || [])], selected = rawDraft.optionIds || base.optionIds, unnamed = new Set();
                // 找不到名称的原有选项：界面上按当前语言显示，保存的名称仍是原来的“原有选项”。
                for (const [index, id] of base.optionIds.entries()) if (!options.some(option => String(option.id) === id)) { options.push({ id, label: base.optionLabels[index] || '原有选项' }); if (!base.optionLabels[index]) unnamed.add(id); }
                inputs.options = [];
                for (const option of options) if (!option.archived || selected.includes(String(option.id))) {
                    const input = check(group, unnamed.has(String(option.id)) ? T('原有选项') : option.label, 'optionIds', selected.includes(String(option.id))); input.value = String(option.id); input.dataset.optionLabel = option.label; inputs.options.push(input);
                }
                if (!inputs.options.length) group.append(el('p', 'eui-muted', T('该类型还没有可用选项。请先在事件类型中添加。')));
                controls.append(group);
            } else if (kind === 'location') {
                for (const [key,label] of [['name',T('地名')],['city',T('城市')],['address',T('地址')],['latitude',T('纬度')],['longitude',T('经度')]]) {
                    inputs[key] = field(controls, label, key, value(key, base.location?.[key] ?? ''));
                    if (['latitude','longitude'].includes(key)) inputs[key].inputMode = 'decimal';
                }
            } else if (kind === 'interval') {
                inputs.startedAt = field(controls, activeType?.startLabel || T('开始时间'), 'startedAt', value('startedAt', timeText(base.startedAt, zone)), 'datetime-local');
                inputs.endedAt = field(controls, activeType?.endLabel || T('结束时间（可稍后补充）'), 'endedAt', value('endedAt', timeText(base.endedAt, zone)), 'datetime-local');
                inputs.startedAt.step = inputs.endedAt.step = '0.001';
            } else if (kind === 'text') inputs.text = field(controls, T('记录内容'), 'text', value('text', base.text || ''), 'textarea');
            else controls.append(el('p', 'eui-muted', kind === 'composite' ? T('已保留原组合记录，可查看原有内容并编辑标题与备注。') : T('已保留原类型与记录，可编辑标题和备注。')));
            for (const node of controls.querySelectorAll('input,textarea,select')) { node.addEventListener('input', notify); node.addEventListener('change', notify); }
        }
        function capture() {
            const raw = { typeId: typeSelect.value };
            for (const [key,node] of Object.entries(inputs)) raw[key === 'options' ? 'optionIds' : key] = key === 'options' ? node.filter(input => input.checked).map(input => input.value) : node.value;
            return raw;
        }
        function read(options = {}) {
            const validate = options.validate !== false, raw = capture(), event = { ...clone(base), typeId: raw.typeId || null, ...semantics() };
            if (!validate) return { recordKind: 'event', event: { ...event, rawDraft: raw } };
            try {
                if (!event.typeId) throw new Error(T('请选择事件类型。'));
                if (['number', 'counter'].includes(event.kind)) {
                    const value = decimal(raw.value, T('请填写有效的数值。'));
                    event.value = base.typeId === event.typeId && raw.value === baselineValueText && base.value !== null ? base.value : value;
                    event.valueText = raw.value;
                } else if (event.kind === 'choice') {
                    if (!raw.optionIds.length) throw new Error(T('请选择至少一个选项。'));
                    event.optionIds = raw.optionIds;
                    event.optionLabels = raw.optionIds.map(id => { const prior = base.optionIds.indexOf(id); return prior >= 0 && base.optionLabels[prior] !== undefined ? base.optionLabels[prior] : inputs.options.find(node => node.value === id).dataset.optionLabel; });
                } else if (event.kind === 'location') {
                    const latitude = decimal(raw.latitude, T('请填写有效的纬度。'), true), longitude = decimal(raw.longitude, T('请填写有效的经度。'), true);
                    if ((latitude === null) !== (longitude === null) || latitude !== null && (Math.abs(latitude) > 90 || Math.abs(longitude) > 180)) throw new Error(T('请填写完整、有效的经纬度。'));
                    if (![raw.name,raw.city,raw.address].some(text => text.trim()) && latitude === null) throw new Error(T('请填写地点名称、地址或坐标。'));
                    event.location = { ...(base.location || {}), name: raw.name, city: raw.city, address: raw.address, latitude, longitude };
                } else if (event.kind === 'interval') {
                    event.startedAt = timeValue(raw.startedAt, zone, base.startedAt, false); event.endedAt = timeValue(raw.endedAt, zone, base.endedAt, true);
                    if (event.endedAt !== null && event.endedAt < event.startedAt) throw new Error(T('请检查起止时间顺序。'));
                } else if (event.kind === 'text') { if (!raw.text.trim()) throw new Error(T('请填写记录内容。')); event.text = raw.text; }
                delete event.rawDraft; error.textContent = ''; return { recordKind: 'event', event: E().normalizeEvent(event) };
            } catch (failure) { error.textContent = failure.message; throw failure; }
        }
        function hasData() {
            if (typeSelect.value) return true;
            return Object.values(capture()).some(value => Array.isArray(value) ? value.length : Boolean(value));
        }
        typeSelect.onchange = () => {
            const nextId = typeSelect.value; typeSelect.value = activeId;
            const draft = read({ validate: false }).event; draftsByType.set(activeId, draft);
            let prior = draft; try { prior = read().event; } catch (_) { /* Keep incomplete input for switching back. */ }
            typeSelect.value = nextId;
            const restored = draftsByType.get(nextId);
            base = { ...clone(restored || prior), typeId: nextId || null };
            rawDraft = restored?.rawDraft || {}; delete base.rawDraft; activeId = nextId; build(); notify();
        };
        build();
        return { read, hasData, dispose() { disposed = true; shell.remove(); }, initial };
    }
    function modal(title) {
        const cover = el('div', 'eui-modal'), panel = el('section', 'eui-dialog'), header = el('header', 'eui-dialog-header'), body = el('div', 'eui-dialog-body'), footer = el('footer', 'eui-dialog-footer');
        const previous = document.activeElement;
        const close = () => { cover.remove(); if (previous?.isConnected) previous.focus(); };
        panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', title); panel.tabIndex = -1;
        header.append(el('h2', '', title), button(T('关闭'), close)); panel.append(header,body,footer); cover.append(panel); document.body.append(cover);
        cover.addEventListener('pointerdown', event => { if (event.target === cover) close(); });
        panel.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
            if (event.key !== 'Tab') return;
            const nodes = [...panel.querySelectorAll('button,input,select,textarea')].filter(node => !node.disabled && node.getClientRects().length);
            if (!nodes.length) return; const first = nodes[0], last = nodes.at(-1);
            if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        });
        panel.focus(); return { cover, panel, body, footer, close };
    }
    function editType(config, entry, refresh) {
        const original = entry ? E().readEventType(entry) : E().normalizeEventType({ kind: 'number', period: 'none' }), view = modal(entry ? T('编辑事件类型') : T('新建事件类型'));
        const form = el('div', 'eui-grid'); view.body.append(form);
        const kindNames = names(), name = field(form, T('类型名称'), 'typeName', original.name), kindChoices = Object.entries(kindNames).filter(([key]) => !['unknown','composite'].includes(key));
        if (!kindChoices.some(item=>item[0]===original.kind)) kindChoices.push([original.kind, kindNames[original.kind] || T('原有类型')]);
        const kind = select(form, T('记录方式'), 'kind', kindChoices, original.kind), unit = field(form, T('单位'), 'unit', original.unit);
        const cumulative = check(form, T('统计时显示数值合计'), 'cumulative', original.cumulative);
        const periods = [['legacy',T('保留原周期')],['none',T('不限周期')],['day',T('每日')],['week',T('每周')],['month',T('每月')]];
        const period = select(form, T('统计周期'), 'period', periods, ['none','day','week','month'].includes(original.period) ? original.period : 'legacy');
        const startLabel = field(form, T('开始时间名称'), 'startLabel', original.startLabel), endLabel = field(form, T('结束时间名称'), 'endLabel', original.endLabel);
        const optionsBox = el('section', 'eui-type-options'); view.body.append(optionsBox);
        const optionRows = []; let newOption = 0;
        function addOption(option) {
            const row = el('div', 'eui-option-edit'), label = field(row, T('选项名称'), 'optionLabel', option.label), negative = check(row, T('负向'), 'optionNegative', option.negative);
            const state = { original: clone(option), row, label, negative, archived: Boolean(option.archived) };
            const toggle = button(state.archived ? T('恢复') : T('停用'), () => { state.archived = !state.archived; toggle.textContent = state.archived ? T('恢复') : T('停用'); row.classList.toggle('is-archived', state.archived); });
            row.classList.toggle('is-archived', state.archived); row.append(toggle); optionsBox.append(row); optionRows.push(state);
        }
        for (const option of original.options) addOption(option);
        const add = button(T('添加选项'), () => { addOption({ id: 'option_' + (root.crypto?.randomUUID ? root.crypto.randomUUID() : Date.now() + '_' + ++newOption + '_' + Math.random().toString(36).slice(2)), label: '' }); });
        optionsBox.append(add);
        function toggleKind() { optionsBox.hidden = kind.value !== 'choice'; startLabel.closest('label').hidden = endLabel.closest('label').hidden = kind.value !== 'interval'; unit.closest('label').hidden = cumulative.closest('label').hidden = !['number','counter'].includes(kind.value); }
        kind.onchange = toggleKind; toggleKind();
        const error = el('p','eui-error');error.setAttribute('role','status');view.body.append(error);
        const save = button(T('保存类型'), async () => {
            save.disabled = true;
            try {
                const eventType = { ...clone(original), name: name.value, kind: kind.value, unit: unit.value, cumulative: cumulative.checked,
                    period: period.value === 'legacy' ? original.period : period.value, startLabel: startLabel.value, endLabel: endLabel.value,
                    options: optionRows.map(item => {
                        const option = { ...item.original, label: item.label.value };
                        if (Object.hasOwn(item.original, 'negative') || item.negative.checked !== Boolean(item.original.negative)) option.negative = item.negative.checked;
                        if (Object.hasOwn(item.original, 'archived') || item.archived !== Boolean(item.original.archived)) option.archived = item.archived;
                        return option;
                    }) };
                if (eventType.kind === 'choice' && !eventType.options.some(option => !option.archived && option.label.trim())) throw new Error(T('请添加至少一个可用选项。'));
                if (eventType.options.some(option => !option.label.trim())) throw new Error(T('请填写选项名称。'));
                const doc = config.getDoc(), result = E().saveEventType(doc, { ...(entry ? { id: entry.id, detailsBase: entry.details } : {}), eventType });
                await config.onSave?.(doc, result); view.close(); refresh();
            } catch (failure) { error.textContent = failure.message; }
            finally { save.disabled = false; }
        },'eui-button primary');
        view.footer.append(button(T('取消'),view.close),save); name.focus(); return view;
    }
    function render(host, mode, options) {
        const config = options || {}; let disposed = false, searchText = '', from = '', to = '', dialogs = [];
        const shell = el('section', 'eui-workspace'); host.replaceChildren(shell);
        const format = value => Number.isFinite(value) ? new Intl.NumberFormat(I18N().locale(),{maximumFractionDigits:4}).format(value) : '—';
        const padded = date => { const p = String(date || '').split('-'); return p.length === 3 ? p[0]+'-'+p[1].padStart(2,'0')+'-'+p[2].padStart(2,'0') : ''; };
        function recordButton(entry, doc) { const node = button((entry.title || T('事件'))+' · '+E().summarizeEvent(entry,doc),()=>config.openEntry?.(entry.id),'eui-record-link');node.title=entry.date || '';return node; }
        function refresh() {
            if (disposed) return; const doc = config.getDoc(); shell.replaceChildren();
            const toolbar = el('div','eui-toolbar'), content = el('div','eui-content');shell.append(toolbar,content);
            const status = el('p','eui-error');status.setAttribute('role','status');shell.append(status);
            if (mode === 'event-types') {
                toolbar.append(el('p','eui-muted',T('定义常用的记录方式。归档后，已有记录仍然保留。')),button(T('新建类型'),()=>dialogs.push(editType(config,null,refresh)),'eui-button primary'));
                const types=E().listEventTypes(doc,{includeArchived:true}),kindNames=names();
                for(const entry of types){const type=E().readEventType(entry),row=el('article','eui-type-card'+(type.archived?' is-archived':'')),text=el('div','eui-card-text');
                    text.append(el('h3','',type.name),el('p','eui-muted',[kindNames[type.kind]||T('原有类型'),type.unit,type.archived?T('已归档'):''].filter(Boolean).join(' · ')));row.append(text);
                    const actions=el('div','eui-actions');if(!type.archived)actions.append(button(T('记录事件'),()=>config.onCreateEvent?.(entry.id)));
                    actions.append(button(T('编辑'),()=>dialogs.push(editType(config,entry,refresh))),button(type.archived?T('恢复'):T('归档'),async()=>{try{const live=config.getDoc(),result=E().archiveEventType(live,entry.id,!type.archived);await config.onSave?.(live,result);refresh();}catch(error){status.textContent=error.message;}}));row.append(actions);content.append(row);}
                if(!types.length)content.append(el('p','eui-empty',T('还没有事件类型。先创建一种记录方式。')));return;
            }
            let entries=E().listEvents(doc);
            const search=field(toolbar,T('搜索事件'),'search',searchText,'search');search.oninput=()=>{searchText=search.value;draw();};
            const fromInput=field(toolbar,T('从'),'from',from,'date'),toInput=field(toolbar,T('至'),'to',to,'date');
            fromInput.onchange=()=>{from=fromInput.value;draw();};toInput.onchange=()=>{to=toInput.value;draw();};
            function draw(){content.replaceChildren();const filtered=entries.filter(entry=>(!from||padded(entry.date)>=from)&&(!to||padded(entry.date)<=to)&&(!searchText||(entry.title+' '+E().summarizeEvent(entry,doc)).toLowerCase().includes(searchText.toLowerCase())));
                if(!filtered.length){content.append(el('p','eui-empty',T('此范围内没有事件记录。')));return;}
                if(mode==='event-stats'){
                    const groups=E().statistics(filtered,{doc});
                    for(const group of groups){const typeEntry=E().getEventType(doc,group.typeId),type=typeEntry&&E().readEventType(typeEntry),card=el('article','eui-stat-card');card.append(el('h3','',type?.name||T('事件记录')),el('p','eui-stat-count',T('{n} 条记录',{n:group.count})));
                        if(group.numericCount){const metrics=el('div','eui-metrics');if(type?.cumulative)metrics.append(el('span','',T('合计 {value}{unit}',{value:format(group.sum),unit:group.unit})));metrics.append(el('span','',T('平均 {value}{unit}',{value:format(group.mean),unit:group.unit})),el('span','',T('范围 {min}–{max}{unit}',{min:format(group.min),max:format(group.max),unit:group.unit})));card.append(metrics);}
                        if(group.intervalCount||group.ongoingCount)card.append(el('p','eui-muted',(group.intervalCount?T('已完成 {n} 次 · {minutes} 分钟',{n:group.intervalCount,minutes:format(group.durationMs/60000)}):'')+(group.ongoingCount?' · '+T('进行中 {n} 次',{n:group.ongoingCount}):'')));
                        if(group.choices.length){const max=Math.max(...group.choices.map(choice=>choice.count));for(const choice of group.choices){const row=el('div','eui-distribution');row.append(el('span','',choice.label||T('原有选项')));const bar=el('i');bar.style.width=(choice.count/max*100)+'%';const track=el('div','eui-distribution-track');track.append(bar);row.append(track,el('span','',T('{n} 次',{n:choice.count})));card.append(row);}}
                        const details=el('details','eui-records');details.append(el('summary','',T('查看原记录')));for(const entry of filtered.filter(entry=>{const event=E().readEvent(entry);return event.typeId===group.typeId&&event.kind===group.kind&&event.unit===group.unit;}))details.append(recordButton(entry,doc));card.append(details);content.append(card);}
                }else{for(const entry of filtered){const row=el('article','eui-event-row');row.append(el('time','eui-event-date',entry.date||''),recordButton(entry,doc));content.append(row);}}
            }
            draw();
        }
        refresh();return{refresh,dispose(){disposed=true;dialogs.forEach(view=>view.close());dialogs=[];shell.remove();}};
    }
    root.ChronicleDiaryEventUI={mountEditor,render};
})(typeof globalThis!=='undefined'?globalThis:this);
