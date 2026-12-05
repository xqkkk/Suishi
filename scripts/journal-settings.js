/* Unified settings menu and privacy UI. Device preferences stay outside syncDoc. */
(function () {
    'use strict';
    const store = typeof appStorage !== 'undefined' ? appStorage : window.localStorage;
    const Model = window.CalendarSyncModel;
    const fonts = window.ChronicleFontSettings?.create({ storage: store, document });
    if (fonts) window.ChronicleFonts = fonts;
    const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = String(text); return node; };
    const button = (text, fn, className = 'jls-button') => { const node = el('button', className, text); node.type = 'button'; node.onclick = fn; return node; };
    const get = (key, fallback) => { try { const value = store.getItem(key); return value === null || value === undefined ? fallback : value; } catch (_) { return fallback; } };
    const set = (key, value) => store.setItem(key, String(value));
    const ipc = (() => { try { return window.require && window.require('electron').ipcRenderer; } catch (_) { return null; } })();
    let nativeDepth = 0, gate = null, status = null, unlockRequested = false, locking = null;
    let unlockWaiters = [], oldWorkspace = document.body.dataset.workspace || 'calendar';
    const showMessage = (node, value, isError = false) => { if (node) { node.textContent = String(value || ''); node.classList.toggle('is-error', isError); } };
    async function invoke(channel, data) {
        if (!ipc || typeof ipc.invoke !== 'function') throw new Error(T('该操作需要桌面版。'));
        nativeDepth++;
        try {
            const result = await ipc.invoke(channel, data);
            if (result && result.status === 'error') throw new Error(result.error || T('操作未完成，请重试。'));
            return result;
        } finally { nativeDepth--; }
    }
    const privacy = window.ChronicleDiaryLock && window.ChronicleDiaryLock.create({
        storage: store, authenticateSystem: () => invoke('journal-authenticate')
    });
    function localPreferences() {
        const auto = get('journalAutoContext', 'auto');
        const font = get('journalFontFamily', 'system');
        const savedSize = Number(get('journalFontSize', '14'));
        return { autoContext: ['prompt', 'auto', 'off'].includes(auto) ? auto : 'prompt',
            fontSize: Number.isFinite(savedSize) && savedSize >= 8 && savedSize <= 40 ? savedSize : 14,
            fontFamily: ['system', 'serif', 'mono'].includes(font) ? font : 'system',
            indent: get('journalFirstLineIndent', 'false') === 'true',
            template: get('journalDefaultTemplate', '') };
    }
    function applyPreferences() {
        const value = localPreferences();
        if (fonts) fonts.apply();
        else document.documentElement.style.setProperty('--diary-font-size', value.fontSize + 'px');
        document.documentElement.style.setProperty('--diary-font-family', {
            system: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
            serif: '"Songti SC", "Noto Serif CJK SC", SimSun, Georgia, serif',
            mono: '"SFMono-Regular", Consolas, "Liberation Mono", monospace'
        }[value.fontFamily]);
        document.documentElement.style.setProperty('--diary-first-line-indent', value.indent ? '2em' : '0');
    }
    function isLocked() { return Boolean(locking) || (privacy ? privacy.isLocked() : Boolean(get('journalPrivacyLock', ''))); }
    async function persistDraft() { if (window.ChronicleJournalDesktop?.persistDraft) await window.ChronicleJournalDesktop.persistDraft(); }
    function protectedView() {
        return ['journal', 'usage', 'review'].includes(document.body.dataset.workspace) ||
            document.getElementById('diaryEditorOverlay')?.style.display === 'flex' ||
            Boolean(document.querySelector('.journal-attachment-viewer'));
    }
    function patternInput(labelText) {
        const group = el('div', 'jls-pattern-field'), label = el('div', 'jls-field-label', labelText);
        const grid = el('div', 'jls-pattern'); grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', labelText);
        const points = [], nodes = []; let pointer = null;
        function add(point) { if (!points.includes(point)) { points.push(point); nodes[point].classList.add('selected'); nodes[point].setAttribute('aria-pressed', 'true'); } }
        for (let i = 0; i < 9; i++) {
            const node = button(String(i + 1), () => add(i), 'jls-pattern-point'); node.dataset.point = String(i);
            node.setAttribute('aria-label', T('第 {n} 点', { n: i + 1 })); node.setAttribute('aria-pressed', 'false'); nodes.push(node); grid.append(node);
        }
        grid.addEventListener('pointerdown', event => {
            const point = event.target.closest('[data-point]'); if (!point || event.button !== 0) return;
            event.preventDefault(); pointer = event.pointerId; add(Number(point.dataset.point)); grid.setPointerCapture?.(pointer);
        });
        grid.addEventListener('pointermove', event => {
            if (pointer !== event.pointerId) return;
            const point = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-point]');
            if (point && grid.contains(point)) add(Number(point.dataset.point));
        });
        const end = event => { if (pointer === event.pointerId) { if (grid.hasPointerCapture?.(pointer)) grid.releasePointerCapture(pointer); pointer = null; } };
        grid.addEventListener('pointerup', end); grid.addEventListener('pointercancel', end);
        const clear = () => { points.length = 0; nodes.forEach(node => { node.classList.remove('selected'); node.setAttribute('aria-pressed', 'false'); }); };
        group.append(label, grid, button(T('重新输入'), clear, 'jls-button quiet'));
        return { node: group, value: () => points.slice(), clear };
    }
    function secretInput(method, labelText) {
        if (method === 'pattern') return patternInput(labelText);
        const group = el('label', 'jls-field'), label = el('span', 'jls-field-label', labelText), input = el('input');
        input.type = 'password'; input.inputMode = 'numeric'; input.autocomplete = 'off'; input.maxLength = 12;
        input.setAttribute('aria-label', labelText); input.placeholder = T('4–12 位数字'); group.append(label, input);
        return { node: group, value: () => input.value, clear: () => { input.value = ''; }, focus: () => input.focus() };
    }
    function overlay(title, onClose, className = '') {
        const cover = el('div', 'jls-overlay ' + className), panel = el('section', 'jls-dialog');
        panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', title); panel.tabIndex = -1;
        const heading = el('header', 'jls-header'); heading.append(el('h2', '', title), button(T('关闭'), onClose, 'jls-button quiet'));
        const body = el('div', 'jls-body'), footer = el('footer', 'jls-footer'); panel.append(heading, body, footer); cover.append(panel);
        cover.addEventListener('pointerdown', event => { if (event.target === cover) onClose(); });
        panel.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
            if (event.key !== 'Tab') return;
            const focusable = [...panel.querySelectorAll('button,input,select,textarea,[tabindex]')].filter(node => !node.disabled && !node.hidden && node.getClientRects().length);
            if (!focusable.length) { event.preventDefault(); panel.focus(); return; }
            const first = focusable[0], last = focusable.at(-1);
            if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        });
        document.body.append(cover); panel.focus(); return { cover, panel, body, footer };
    }
    function section(parent, title, description) {
        const node = el('section', 'jls-section'); node.append(el('h3', '', title));
        if (description) node.append(el('p', 'jls-note', description)); parent.append(node); return node;
    }
    function select(parent, label, choices, value) {
        const row = el('label', 'jls-field'), text = el('span', 'jls-field-label', label), input = el('select'); input.setAttribute('aria-label', label);
        for (const [key, caption] of choices) { const option = el('option', '', caption); option.value = key; input.append(option); }
        input.value = value; row.append(text, input); parent.append(row); return input;
    }
    function checkbox(parent, label, checked) {
        const row = el('label', 'jls-check'), input = el('input'); input.type = 'checkbox'; input.checked = checked;
        row.append(input, el('span', '', label)); parent.append(row); return input;
    }
    async function mountSyncSettings() {
        const parent = document.getElementById('syncConnectionSettingsHost') || document.getElementById('menuPanelSync');
        if (!parent) return null;
        const group = section(parent, T('坚果云连接'), T('所有设备使用相同的账号和同步文件夹。'));
        group.id = 'desktopSyncSettings'; parent.prepend(group);
        const enabled = checkbox(group, T('启用自动同步'), false);
        const inputs = {}, captions = {};
        for (const [key, caption, hint] of [['baseUrl', T('WebDAV 服务器'), 'https://dav.jianguoyun.com/dav/'], ['folder', T('同步文件夹'), 'CalendarSync'], ['username', T('坚果云账号'), T('邮箱地址')], ['password', T('应用密码'), T('首次连接时填写应用密码')]]) {
            const row = el('label', 'jls-field'), input = el('input');
            input.type = key === 'password' ? 'password' : key === 'baseUrl' ? 'url' : 'text';
            input.autocomplete = key === 'password' ? 'new-password' : 'off'; input.spellcheck = false;
            input.setAttribute('aria-label', caption); input.placeholder = hint; input.id = 'desktopSync-' + key;
            captions[key] = el('span', 'jls-field-label', caption);
            row.append(captions[key], input); group.append(row); inputs[key] = input;
        }
        const passwordNote = el('p', 'jls-note', T('请在坚果云「账户信息 → 安全选项 → 第三方应用管理」中创建应用密码。已保存时可留空。'));
        group.append(passwordNote);
        // 表单文字随填写的服务器变化：坚果云写“坚果云账号”和创建应用密码的位置，其他 WebDAV 服务写通用说法。
        // 换了服务器就不再提示“留空保持不变”——已保存的密码不会送到新的服务器。
        function renderProvider() {
            const Plan = window.ChronicleSyncPlan, server = inputs.baseUrl.value.trim();
            const jianguoyun = !Plan || typeof Plan.appliesTo !== 'function' || Plan.appliesTo(server);
            const origin = value => { try { return new URL(value).origin; } catch (_) { return String(value || ''); } };
            const keepsPassword = Boolean(initial?.hasPassword) && origin(server) === origin(initial.baseUrl);
            group.querySelector('h3').textContent = jianguoyun ? T('坚果云连接') : T('同步连接');
            const set = (key, caption) => { captions[key].textContent = caption; inputs[key].setAttribute('aria-label', caption); };
            set('username', jianguoyun ? T('坚果云账号') : T('账号'));
            set('password', jianguoyun ? T('应用密码') : T('密码'));
            inputs.username.placeholder = jianguoyun ? T('邮箱地址') : T('用户名');
            inputs.password.placeholder = keepsPassword ? (jianguoyun ? T('已保存应用密码，留空保持不变') : T('已保存密码，留空保持不变')) : (jianguoyun ? T('填写坚果云应用密码') : T('填写密码或应用专用密码'));
            passwordNote.textContent = jianguoyun ? T('请在坚果云「账户信息 → 安全选项 → 第三方应用管理」中创建应用密码。已保存时可留空。') : T('填写这个服务的账号和密码；服务提供应用专用密码时建议用它。已保存时可留空。');
        }
        inputs.baseUrl.addEventListener('input', renderProvider);
        const actions = el('div', 'jls-actions'), feedback = el('p', 'jls-message'); feedback.setAttribute('role', 'status');
        group.append(actions, feedback);
        let initial = null, busy = false;
        const values = () => ({ enabled: enabled.checked, baseUrl: inputs.baseUrl.value, folder: inputs.folder.value, username: inputs.username.value, password: inputs.password.value });
        const changed = () => initial !== null && (inputs.password.value !== '' || ['enabled', 'baseUrl', 'folder', 'username'].some(key => values()[key] !== initial[key]));
        function fill(config) {
            initial = config; enabled.checked = config.enabled;
            for (const key of ['baseUrl', 'folder', 'username']) inputs[key].value = config[key] || '';
            inputs.password.value = ''; renderProvider();
        }
        async function run(save) {
            if (busy) throw new Error(T('正在检查同步连接，请稍候。'));
            busy = true; const requested = values();
            [enabled, ...Object.values(inputs), ...actions.querySelectorAll('button')].forEach(node => { node.disabled = true; });
            showMessage(feedback, save ? T('正在验证并保存连接…') : T('正在测试连接…'));
            try {
                const result = await invoke(save ? 'desktop-sync-save-settings' : 'desktop-sync-test-settings', requested);
                if (save) {
                    fill(result.config);
                    await window.ChronicleDesktopSync?.reload();
                    showMessage(feedback, result.config.enabled ? T('同步设置已保存并生效。') : T('同步设置已保存，自动同步已关闭。'));
                } else showMessage(feedback, result.message || T('连接成功。'));
                return result;
            } catch (error) { showMessage(feedback, error.message, true); throw error; }
            finally { requested.password = ''; busy = false; [enabled, ...Object.values(inputs), ...actions.querySelectorAll('button')].forEach(node => { node.disabled = false; }); }
        }
        actions.append(button(T('测试连接'), () => run(false).catch(() => {})), button(T('保存同步设置'), () => run(true).catch(() => {}), 'jls-button primary'));
        try { fill(await invoke('desktop-sync-get-settings')); }
        catch (_) { showMessage(feedback, T('无法读取同步设置，请重新打开岁时。'), true); [enabled, ...Object.values(inputs), ...actions.querySelectorAll('button')].forEach(node => { node.disabled = true; }); }
        return { changed, save: () => run(true) };
    }
    async function refreshLock() {
        status = privacy ? await privacy.status() : { configured: isLocked(), enabled: isLocked(), locked: isLocked(), error: 'LOCK_MODULE_UNAVAILABLE' };
        document.body.classList.toggle('journal-locked', Boolean(status.locked));
        document.dispatchEvent(new CustomEvent('chronicle-journal-lock-changed'));
        updateGate(); return status;
    }
    async function cancelUnlock() {
        await persistDraft();
        unlockRequested = false;
        const editor = document.getElementById('diaryEditorOverlay'); if (editor) editor.style.display = 'none';
        const image = document.getElementById('imageViewer'); if (image) image.style.display = 'none';
        const attachment = document.querySelector('.journal-attachment-viewer');
        if (attachment && typeof attachment.closeViewer === 'function') attachment.closeViewer();
        if (['journal', 'usage', 'review'].includes(document.body.dataset.workspace) && typeof switchWorkspace === 'function') switchWorkspace('calendar');
        const waiters = unlockWaiters.splice(0); waiters.forEach(resolve => resolve(false)); updateGate();
    }
    async function completeUnlock(secret, system = false) {
        const ok = system ? (await privacy.unlockWithSystem()).success : await privacy.unlock(secret);
        await refreshLock();
        if (ok) { unlockRequested = false; const waiters = unlockWaiters.splice(0); waiters.forEach(resolve => resolve(true)); updateGate(); }
        return ok;
    }
    function updateGate() {
        const show = Boolean(status && status.locked && (unlockRequested || protectedView()));
        if (!show) { gate?.cover.remove(); gate = null; return; }
        if (gate) return;
        const current = overlay(T('日记已锁定'), cancelUnlock, 'jls-lock-overlay'); gate = current;
        current.body.append(el('p', 'jls-note', T('验证后继续阅读日记与回顾。')));
        if (status.error) { current.body.append(el('p', 'jls-message is-error', T('隐私锁设置读取失败，请重试。'))); return; }
        const secret = secretInput(status.method, status.method === 'pattern' ? T('输入解锁手势') : T('输入解锁 PIN')); current.body.append(secret.node);
        const message = el('p', 'jls-message'); message.setAttribute('role', 'status'); current.body.append(message);
        const submit = button(T('解锁'), async () => {
            submit.disabled = true;
            try {
                if (!await completeUnlock(secret.value())) {
                    secret.clear(); showMessage(message, status.retryAfterMs > 0 ? T('请在 {n} 秒后重试。', { n: Math.ceil(status.retryAfterMs / 1000) }) : T('验证失败，请重新输入。'), true);
                }
            } catch (error) { showMessage(message, error.message || T('无法验证，请重试。'), true); }
            finally { submit.disabled = false; }
        }, 'jls-button primary');
        current.footer.append(button(T('返回日历'), cancelUnlock, 'jls-button quiet'), submit);
        secret.node.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.tagName === 'INPUT') { event.preventDefault(); submit.click(); } });
        if (status.useSystemAuth) current.footer.prepend(button(T('使用系统验证'), async () => {
            try { if (!await completeUnlock(null, true)) showMessage(message, T('系统验证未完成，请使用 PIN 或手势。'), true); }
            catch (error) { showMessage(message, error.message, true); }
        }));
        secret.focus?.();
    }
    async function requestUnlock() {
        if (locking) await locking;
        await refreshLock();
        if (!status.locked) return true;
        unlockRequested = true; updateGate();
        return new Promise(resolve => unlockWaiters.push(resolve));
    }
    async function lockNow() {
        if (!privacy) return;
        if (locking) return locking;
        const protectedNodes = [...document.querySelectorAll('#diaryOverlay,#reviewWorkspace,#diaryEditorOverlay,#imageViewer,.journal-attachment-viewer,#calendarDayJournals')];
        const previousInert = protectedNodes.map(node => node.inert);
        protectedNodes.forEach(node => { node.inert = true; });
        document.querySelectorAll('audio,video').forEach(media => media.pause());
        locking = (async () => {
            try {
                await window.ChronicleJournalDesktop?.onPrivacyLock?.();
                await persistDraft();
            } finally {
                // Even a draft I/O error must not leave a requested lock open.
                await privacy.lock(); await refreshLock();
            }
        })();
        document.dispatchEvent(new CustomEvent('chronicle-journal-lock-changed'));
        try { await locking; }
        finally { locking = null; protectedNodes.forEach((node, index) => { node.inert = previousInert[index]; }); }
    }
    async function authorizeChanges() {
        const current = await privacy.status();
        if (current.authorized) return true;
        return new Promise(resolve => {
            const done = value => { secret.clear(); view.cover.remove(); resolve(value); };
            const view = overlay(T('验证现有隐私锁'), () => done(false), 'jls-secret-overlay');
            const secret = secretInput(current.method, current.method === 'pattern' ? T('现有手势') : T('现有 PIN'));
            const message = el('p', 'jls-message'); view.body.append(secret.node, message);
            const submit = button(T('验证'), async () => {
                submit.disabled = true;
                try { if (await privacy.verify(secret.value())) done(true); else { secret.clear(); showMessage(message, T('验证失败，锁设置未改变。'), true); } }
                catch (error) { showMessage(message, error.message, true); }
                finally { submit.disabled = false; }
            }, 'jls-button primary');
            view.footer.append(button(T('取消'), () => done(false), 'jls-button quiet'), submit);
            if (current.useSystemAuth) view.footer.prepend(button(T('系统验证'), async () => {
                try { if ((await privacy.unlockWithSystem()).success) done(true); else showMessage(message, T('系统验证未完成。'), true); }
                catch (error) { showMessage(message, error.message, true); }
            }));
            secret.node.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.tagName === 'INPUT') submit.click(); }); secret.focus?.();
        });
    }
    async function configureLock() {
        if (!privacy) throw new Error(T('安全锁模块尚未加载。'));
        if (!await authorizeChanges()) return false;
        const current = await privacy.status();
        return new Promise(resolve => {
            let closed = false, first, confirm; const abort = new AbortController();
            const finish = value => { if (closed) return; closed = true; abort.abort(); first?.clear(); confirm?.clear(); view.cover.remove(); resolve(value); };
            const view = overlay(current.configured ? T('修改隐私锁') : T('设置隐私锁'), () => finish(false), 'jls-secret-overlay');
            const method = select(view.body, T('解锁方式'), [['pin', T('数字 PIN')], ['pattern', T('九点手势')]], current.method || 'pin');
            const fields = el('div', 'jls-secret-fields'); view.body.append(fields);
            function renderFields() { first?.clear(); confirm?.clear(); fields.replaceChildren(); first = secretInput(method.value, T('首次输入')); confirm = secretInput(method.value, T('再次确认')); fields.append(first.node, confirm.node); }
            method.onchange = renderFields; renderFields();
            const autoLock = checkbox(view.body, T('离开日记或切入后台时自动锁定'), current.autoLock);
            const system = checkbox(view.body, T('支持时允许系统身份验证（如 Touch ID）'), current.useSystemAuth);
            view.body.append(el('p', 'jls-note', T('使用 PIN 或手势解锁岁时。')));
            const message = el('p', 'jls-message'); view.body.append(message);
            const save = button(T('确认并启用'), async () => {
                save.disabled = true;
                try {
                    await privacy.configure({ method: method.value, secret: first.value(), confirmation: confirm.value(),
                        autoLock: autoLock.checked, useSystemAuth: system.checked, signal: abort.signal });
                    await refreshLock(); finish(true);
                } catch (error) { if (!closed) showMessage(message, error.message, true); }
                finally { save.disabled = false; }
            }, 'jls-button primary');
            view.footer.append(button(T('取消'), () => finish(false), 'jls-button quiet'), save);
        });
    }
    function parseDrafts(value) {
        if (value === undefined || value === null || value === '') return {};
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(T('草稿数据格式不正确，未合并。'));
        return parsed;
    }
    function mergeDrafts(current, incoming) {
        const merged = { ...current };
        const signature = value => { const copy = { ...value }; delete copy.id; return Model.stableStringify(copy); };
        for (const [id, draft] of Object.entries(incoming)) {
            if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error(T('备份包含无效草稿，未合并。'));
            let target = id;
            if (Object.hasOwn(merged, target)) {
                if (signature(merged[target]) === signature(draft)) continue;
                const text = signature(draft);
                const fingerprint = window.ChronicleDiaryNative ? window.ChronicleDiaryNative.checksum(text) : String(Number(draft.savedAt) || 0);
                const prefix = id + '_import_' + fingerprint; target = prefix; let index = 2;
                while (Object.hasOwn(merged, target) && signature(merged[target]) !== text) target = prefix + '_' + index++;
                if (Object.hasOwn(merged, target)) continue;
            }
            Object.defineProperty(merged, target, { value: { ...draft, id: target }, enumerable: true, writable: true, configurable: true });
        }
        return merged;
    }
    function mobileDrafts(value) {
        const result = {};
        for (const [key, encoded] of Object.entries(parseDrafts(value))) {
            const draft = typeof encoded === 'string' ? JSON.parse(encoded) : encoded;
            if (!draft || typeof draft !== 'object' || Array.isArray(draft) || !draft.editing || typeof draft.editing !== 'object') throw new Error(T('备份包含无效手机草稿，未合并。'));
            const editing = draft.editing, native = window.ChronicleDiaryNative;
            const original = typeof editing.originalContent === 'string' ? editing.originalContent : '';
            const details = editing.details || native.detailsForEntry({ content: original });
            const mapped = { id: 'mobile_' + encodeURIComponent(key), entryId: editing.id || null,
                date: draft.date || '', title: draft.title || '', body: draft.body || '', category: draft.category || '',
                tags: editing.tags || [], images: editing.images || [], originalContent: original,
                fields: { details, detailsBase: editing.detailsBase || details, mood: editing.mood || '', moodBase: editing.moodBase ?? editing.mood ?? '',
                    attachments: editing.attachments || [], attachmentsBase: editing.attachmentsBase || editing.attachments || [] },
                savedAt: draft.savedAt || 0, foreignDraft: { platform: 'android', key, record: draft } };
            Object.defineProperty(result, mapped.id, { value: mapped, enumerable: true, writable: true, configurable: true });
        }
        return result;
    }
    async function flushLocalChanges() {
        if (window.calendarSyncEngine?.flushLocal) return window.calendarSyncEngine.flushLocal();
        // Local-only installations also need a complete snapshot before backup.
        if (typeof tables !== 'undefined' && typeof customTags !== 'undefined') {
            const doc = loadDiaryDoc();
            if (Model.applyLegacyChanges(doc, tables, customTags, Number(get('pendingSyncTimestamp', '0')) || Model.nextTimestamp())) saveDiaryDoc();
        }
    }
    async function exportJournal(format) {
        if (!['complete', 'txt', 'pdf'].includes(format)) throw new Error(T('导出格式不正确。'));
        if (!await requestUnlock()) return { status: 'canceled' };
        await persistDraft(); await flushLocalChanges();
        return invoke('journal-export', { format });
    }
    async function importJournal() {
        if (!await requestUnlock()) return { status: 'canceled' };
        await persistDraft(); await flushLocalChanges();
        const result = await invoke('journal-import');
        if (!result || ['canceled', 'cancelled', 'cancel'].includes(result.status)) return result || { status: 'canceled' };
        if (!result.doc || typeof result.doc !== 'object' || Array.isArray(result.doc)) throw new Error(T('备份没有可合并的日记数据。'));
        await flushLocalChanges();
        // Read live state after the native picker returns; concurrent sync/edits
        // must be retained. Only drafts may be restored from device preferences.
        const currentDrafts = parseDrafts(get('chronicleDiaryDrafts', '{}'));
        const desktopDrafts = mergeDrafts(currentDrafts, parseDrafts(result.storageData?.chronicleDiaryDrafts));
        const drafts = mergeDrafts(desktopDrafts, mobileDrafts(result.storageData?.chronicleMobileDiaryDrafts));
        const merged = Model.mergeDocs([loadDiaryDoc(), result.doc]);
        setDiaryDoc(merged); saveDiaryDoc();
        if (Model.stableStringify(drafts) !== Model.stableStringify(currentDrafts)) set('chronicleDiaryDrafts', JSON.stringify(drafts));
        if (typeof renderDiaryList === 'function') renderDiaryList();
        if (typeof renderReviewWorkspace === 'function') renderReviewWorkspace();
        return result;
    }
    let menuMounting = null, refreshMenuTemplates = null;
    function mountMenu() {
        if (menuMounting) return menuMounting.then(result => { refreshMenuTemplates?.(); return result; });
        menuMounting = buildMenu().catch(error => { menuMounting = null; throw error; });
        return menuMounting;
    }
    async function open(section = 'record') {
        if (!await requestUnlock()) return false;
        await persistDraft(); await mountMenu();
        if (!document.getElementById('menuDropdown').classList.contains('show')) toggleMenu();
        selectMenuTab(section); return true;
    }
    async function buildMenu() {
        const cover = document.getElementById('menuDropdown'); if (!cover) return false;
        const close = () => closeMenu();
        const view = { cover, footer: document.getElementById('menuSettingsFooter') };
        const message = el('p', 'jls-message'); message.setAttribute('role', 'status');
        const prefs = localPreferences();
        const syncSettings = await mountSyncSettings();
        const usageSettings = await window.ChronicleUsageSettings?.mount();
        const writing = section(document.getElementById('menuRecordSettings'), T('记录习惯'), T('设置这台设备的记录习惯。'));
        const context = select(writing, T('自动记录位置与天气'), [['prompt', T('首次询问')], ['auto', T('当天日历和日记自动获取')], ['off', T('关闭自动获取')]], prefs.autoContext);
        const templateOptions = [['', T('不使用默认模板')]];
        for (const item of Model.listTemplates(loadDiaryDoc())) templateOptions.push([item.id, item.title || T('未命名模板')]);
        if (prefs.template && !templateOptions.some(option => option[0] === prefs.template)) templateOptions.push([prefs.template, T('原默认模板当前不可用')]);
        const template = select(writing, T('默认模板'), templateOptions, prefs.template);
        refreshMenuTemplates = () => {
            const selected = template.value;
            const options = [['', T('不使用默认模板')], ...Model.listTemplates(loadDiaryDoc()).map(item => [item.id, item.title || T('未命名模板')])];
            if (selected && !options.some(item => item[0] === selected)) options.push([selected, T('所选模板当前不可用')]);
            const signature = JSON.stringify(options);
            if (template.dataset.options === signature) return;
            template.replaceChildren(...options.map(([value, caption]) => { const option = el('option', '', caption); option.value = value; return option; }));
            template.value = selected; template.dataset.options = signature;
        };
        const reading = section(document.getElementById('menuAppearanceJournalSettings'), T('阅读样式'));
        const font = select(reading, T('字体样式'), [['system', T('系统字体')], ['serif', T('衬线字体')], ['mono', T('等宽字体')]], prefs.fontFamily);
        fonts?.mount(document.getElementById('menuFontSettings'));
        const indent = checkbox(reading, T('正文首行缩进'), prefs.indent);
        const reminder = section(document.getElementById('menuPrivacySettings'), T('每日提醒'), T('开启后，每天在设定时间提醒你。'));
        const enabled = checkbox(reminder, T('每天提醒我写日记'), false);
        const timeRow = el('label', 'jls-field'), time = el('input'); time.type = 'time'; time.value = '21:00'; time.setAttribute('aria-label', T('提醒时间')); timeRow.append(el('span', 'jls-field-label', T('提醒时间')), time); reminder.append(timeRow);
        const textRow = el('label', 'jls-field'), reminderText = el('input'); reminderText.type = 'text'; reminderText.maxLength = 200; reminderText.value = T('给今天留下一段记录。'); reminderText.setAttribute('aria-label', T('提醒内容')); textRow.append(el('span', 'jls-field-label', T('提醒内容')), reminderText); reminder.append(textRow);
        let reminderAvailable = false;
        try { const value = await invoke('journal-get-reminder'); if (value && typeof value.enabled === 'boolean') { reminderAvailable = true; enabled.checked = value.enabled; time.value = value.time || '21:00'; reminderText.value = value.message || T('给今天留下一段记录。'); } }
        catch (_) { reminder.append(el('p', 'jls-note', T('此运行环境暂不支持本机提醒。'))); }
        if (!view.cover.isConnected) return false;
        enabled.disabled = time.disabled = reminderText.disabled = !reminderAvailable;
        const security = section(document.getElementById('menuPrivacySettings'), T('隐私锁'), T('为日记、回顾和编辑页面设置访问锁。'));
        const lockLabel = el('p', 'jls-note'), actions = el('div', 'jls-actions'); security.append(lockLabel, actions);
        const options = el('div', 'jls-lock-options'); security.append(options);
        const autoLockOption = checkbox(options, T('离开日记或后台时自动锁定'), false);
        const systemOption = checkbox(options, T('允许系统身份验证（支持时）'), false);
        const saveLockOptions = button(T('应用锁选项'), async () => {
            try {
                const current = await privacy.status();
                if (current.autoLock === autoLockOption.checked && current.useSystemAuth === systemOption.checked) return;
                if (!await authorizeChanges()) return;
                await privacy.update({ autoLock: autoLockOption.checked, useSystemAuth: systemOption.checked });
                await refreshSecurity(); showMessage(message, T('本机锁选项已保存。'));
            } catch (error) { showMessage(message, error.message, true); }
        });
        options.append(saveLockOptions);
        const refreshSecurity = async () => {
            const current = await refreshLock();
            options.hidden = !current.configured;
            autoLockOption.checked = current.autoLock; systemOption.checked = current.useSystemAuth;
            saveLockOptions.disabled = !current.configured;
            lockLabel.textContent = current.enabled ? [T('已启用'), current.method === 'pattern' ? T('九点手势') : T('数字 PIN'), current.autoLock ? T('离开时自动锁定') : ''].filter(Boolean).join(' · ') : T('未启用');
            actions.replaceChildren();
            actions.append(button(current.configured ? T('修改 PIN / 手势') : T('设置隐私锁'), async () => {
                try { if (await configureLock()) { showMessage(message, T('隐私锁已保存。')); await refreshSecurity(); } }
                catch (error) { showMessage(message, error.message, true); }
            }));
            if (current.enabled) actions.append(button(T('立即锁定'), async () => { close(); await lockNow(); }), button(T('关闭隐私锁'), async () => {
                try { if (await authorizeChanges()) { await privacy.disable(); await refreshSecurity(); showMessage(message, T('已关闭本机隐私锁。')); } }
                catch (error) { showMessage(message, error.message, true); }
            }, 'jls-button quiet'));
            else if (current.configured) actions.append(button(T('重新启用'), async () => {
                try { if (await authorizeChanges()) { await privacy.update({ enabled: true }); await refreshSecurity(); showMessage(message, T('隐私锁已启用。')); } }
                catch (error) { showMessage(message, error.message, true); }
            }));
        };
        await refreshSecurity();
        const data = section(document.getElementById('menuDataSettings'), T('备份与导入'), T('完整备份包含日记与原始附件；TXT 和 PDF 用于阅读。导入会与当前记录合并。'));
        const dataActions = el('div', 'jls-actions'); data.append(dataActions);
        for (const [format, caption] of [['complete', T('导出完整备份')], ['txt', T('导出 TXT')], ['pdf', T('导出 PDF')]]) dataActions.append(button(caption, async () => {
            try { const result = await exportJournal(format); if (result && !['canceled', 'cancelled'].includes(result.status)) showMessage(message, result.filePath ? T('已导出：{path}', { path: result.filePath }) : T('导出完成。')); }
            catch (error) { showMessage(message, error.message, true); }
        }));
        dataActions.append(button(T('导入备份'), async () => {
            try { const result = await importJournal(); if (result && !['canceled', 'cancelled'].includes(result.status)) showMessage(message, T('导入完成，当前记录与冲突草稿均已保留。')); }
            catch (error) { showMessage(message, error.message, true); }
        }));
        view.footer.append(message);
        const save = button(T('保存设置'), async () => {
            save.disabled = true;
            try {
                if (syncSettings?.changed()) await syncSettings.save();
                if (usageSettings?.changed()) await usageSettings.save();
                if (reminderAvailable) {
                    if (enabled.checked && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time.value) || !reminderText.value.trim())) throw new Error(T('请填写有效的提醒时间和内容。'));
                    await invoke('journal-set-reminder', { enabled: enabled.checked, time: time.value || '21:00', message: reminderText.value });
                }
                const apply = () => { set('journalAutoContext', context.value); set('journalFirstLineIndent', indent.checked); set('journalFontFamily', font.value); set('journalDefaultTemplate', template.value); };
                if (store.batch) store.batch(apply); else apply();
                applyPreferences(); showMessage(message, T('本机设置已保存。'));
            } catch (error) { showMessage(message, error.message, true); }
            finally { save.disabled = false; }
        }, 'jls-button primary');
        view.footer.append(save);
        return true;
    }
    window.ChronicleJournalSettings = { open, mountMenu, export: exportJournal, import: importJournal, isLocked, requestUnlock, lock: lockNow, apply: applyPreferences, mergeDrafts };
    applyPreferences(); refreshLock();
    window.addEventListener('blur', () => { if (status?.enabled && status.autoLock && nativeDepth === 0) lockNow(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && status?.enabled && status.autoLock) lockNow(); });
    new MutationObserver(() => {
        const workspace = document.body.dataset.workspace || 'calendar';
        if (workspace !== oldWorkspace) {
            const shouldLock = ['journal', 'usage'].includes(oldWorkspace) && workspace !== oldWorkspace && status?.enabled && status.autoLock;
            oldWorkspace = workspace; if (shouldLock) { lockNow(); return; }
        }
        updateGate();
    }).observe(document.body, { attributes: true, attributeFilter: ['data-workspace', 'style'], childList: true, subtree: true });
})();
