'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('./playwright-i18n.cjs');
const ROOT = path.resolve(__dirname, '..');
let browser, directory, documentPath, menuCode, fixtureStyles;
function extractDiv(html, marker) {
    const start = html.indexOf(marker); assert.ok(start >= 0, '真实 index 必须保留统一菜单');
    const tags = /<\/?div\b[^>]*>/g; tags.lastIndex = start; let depth = 0, tag;
    while ((tag = tags.exec(html))) { depth += tag[0].startsWith('</') ? -1 : 1; if (!depth) return html.slice(start, tags.lastIndex); }
    throw Error('统一菜单 HTML 不完整');
}
async function selectTab(page, key) { await page.locator('[data-menu-tab="' + key + '"]').click(); await page.locator('[data-menu-panel="' + key + '"]').waitFor({ state: 'visible' }); }


test.before(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chronicle-settings-ui-'));
    documentPath = path.join(directory, 'test.html');
    const index = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
    const menu = extractDiv(index, '<div class="menu-dropdown"');
    fixtureStyles = Array.from(index.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g), match => match[1]);
    const iconStart = index.indexOf('<svg class="icon-definitions"');
    const icons = index.slice(iconStart, index.indexOf('</svg>', iconStart) + 6);
    const calendar = await fs.readFile(path.join(ROOT, 'scripts/calendar.js'), 'utf8');
    menuCode = calendar.slice(calendar.indexOf('function closeMenu()'), calendar.indexOf('function goToToday()')) + calendar.slice(calendar.indexOf('function fitOpenMenu()'), calendar.indexOf("window.addEventListener('resize', fitOpenMenu)"));
    await fs.writeFile(documentPath, '<!doctype html><html><head><meta charset="utf-8"></head><body data-workspace="journal" style="font-family:-apple-system,sans-serif">' + icons + '<div class="app-layout"><div id="diaryOverlay">Synthetic journal content</div><div id="reviewWorkspace" hidden>Synthetic review</div></div><div class="menu-anchor" style="position:fixed;right:20px;top:20px"><button id="menuToggleBtn" onclick="toggleMenu()" aria-label="打开偏好与工具" aria-expanded="false">菜单</button>' + menu + '</div><div id="diaryEditorOverlay" style="display:none"></div><div id="imageViewer" style="display:none"></div></body></html>');
    browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
test.after(async () => { await browser?.close(); if (directory) await fs.rm(directory, { recursive: true, force: true }); });

async function fixture(t, preferences = {}, width = 1000) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, offline: true });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    await page.goto(pathToFileURL(documentPath).href);
    for (const file of ['diary-import-source.js', 'diary-native.js', 'sync-model.js', 'diary-lock.js', 'font-settings.js']) await page.addScriptTag({ path: path.join(ROOT, 'shared', file) });
    for (const style of fixtureStyles) await page.addStyleTag({ path: path.join(ROOT, style) });
    await page.evaluate(prefs => {
        window.__prefs = new Map(Object.entries(prefs)); window.__writes = []; window.__calls = []; window.__saveCount = 0; window.__draftFlushes = 0;
        window.appStorage = { getItem: key => __prefs.get(key) ?? null, setItem: (key, value) => { __prefs.set(key, value); __writes.push([key, value]); }, removeItem: key => __prefs.delete(key) };
        window.__doc = CalendarSyncModel.createEmptyDoc();
        CalendarSyncModel.saveDiaryEntry(__doc, { id: 'existing', date: '2026-10-1', title: 'Existing synthetic', content: 'Synthetic existing text' });
        CalendarSyncModel.saveTemplate(__doc, { id: 'tpl', date: '2026-10-1', title: '<img src=x onerror=window.injected=true>', content: 'Synthetic template' });
        window.loadDiaryDoc = () => __doc;
        window.setDiaryDoc = value => { __doc = value; };
        window.saveDiaryDoc = () => { __saveCount++; appStorage.setItem('syncDoc', JSON.stringify(__doc)); };
        window.renderDiaryList = () => {}; window.renderReviewWorkspace = () => {}; window.renderTableArchiveMenu = () => {}; window.renderUsagePanel = () => {};
        window.ChronicleJournalDesktop = { persistDraft: () => { __draftFlushes++; } };
        window.switchWorkspace = name => { document.body.dataset.workspace = name; };
        window.__importResponse = { status: 'canceled' };
        window.__syncSettings = { enabled: true, baseUrl: 'https://dav.example.invalid/dav/', folder: 'CalendarSync', username: 'synthetic@example.invalid', hasPassword: true };
        window.__usageSettings = {enabled:true,recordApplications:true,recordTitles:true,syncEnabled:true,idleThresholdSeconds:180,captureSupported:true,titlePermission:'denied',captureState:'running'};
        window.__syncReloads = 0;
        window.ChronicleDesktopSync = { reload: async () => { __syncReloads++; } };
        window.require = name => {
            if (name !== 'electron') throw new Error('Only mock IPC is available');
            return { ipcRenderer: { on: (channel, handler) => { (window.__ipcHandlers ||= {})[channel] = handler; }, invoke: async (channel, data) => {
                __calls.push([channel, data]);
                if (channel === 'usage-get-settings') return {...__usageSettings};
                if (channel === 'usage-set-settings') { __usageSettings={...__usageSettings,...data};return {...__usageSettings}; }
                if (channel === 'usage-request-title-permission') return {...__usageSettings};
                if (channel === 'usage-status') return {...__usageSettings};
                if (channel === 'usage-export') return {status:'canceled'};
                if (channel === 'desktop-sync-get-settings') return { ...__syncSettings };
                if (channel === 'desktop-sync-test-settings') return window.__syncFailure ? { status: 'error', error: '认证失败，原配置未改变。' } : { status: 'ok', message: '连接成功，已找到同步文件夹。' };
                if (channel === 'desktop-sync-save-settings') {
                    if (window.__syncFailure) return { status: 'error', error: '认证失败，原配置未改变。' };
                    __syncSettings = { enabled: data.enabled, baseUrl: data.baseUrl, folder: data.folder, username: data.username, hasPassword: true };
                    return { status: 'saved', config: { ...__syncSettings } };
                }
                if (channel === 'journal-get-reminder') return { enabled: false, time: '21:00', message: 'Synthetic reminder' };
                if (channel === 'journal-set-reminder') { window.__reminder = data; return { ...data }; }
                if (channel === 'journal-export') return { status: 'saved', filePath: '/tmp/synthetic-export.' + data.format };
                if (channel === 'journal-authenticate') return { available: true, success: false };
                if (channel === 'journal-import') return window.__waitImport ? new Promise(resolve => { window.__resolveImport = resolve; }) : window.__importResponse;
                throw new Error('Unexpected IPC channel');
            } } };
        };
    }, preferences);
    await page.addScriptTag({ content: menuCode });
    await page.addScriptTag({ path: path.join(ROOT, 'shared/app-theme.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'scripts/theme-desktop.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'scripts/usage-settings.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'scripts/journal-settings.js') });
    await page.evaluate(() => ChronicleJournalSettings.open());
    return page;
}

test('同步表单有账号入口但不回填应用密码；测试只探查，保存才切换连接，失败保留输入', async t => {
    const page = await fixture(t);
    await selectTab(page, 'sync');
    assert.equal(await page.getByLabel('坚果云账号', { exact: true }).inputValue(), 'synthetic@example.invalid');
    const password = page.getByLabel('应用密码', { exact: true });
    assert.equal(await password.getAttribute('type'), 'password'); assert.equal(await password.inputValue(), '');
    assert.match(await password.getAttribute('placeholder'), /留空保持/);
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#desktopSyncSettings .jls-message').textContent.includes('连接成功'));
    assert.equal(await page.evaluate(() => __syncReloads), 0);
    await page.getByLabel('同步文件夹', { exact: true }).fill('NewFolder');
    // 同步分区使用自己的“保存同步设置”，底部通用保存按钮在该分区隐藏。
    await page.locator('#desktopSyncSettings').getByRole('button', { name: '保存同步设置', exact: true }).click();
    await page.waitForFunction(() => __syncReloads === 1);
    assert.equal(await page.evaluate(() => __calls.filter(c => c[0] === 'desktop-sync-save-settings').at(-1)[1].password), '');
    assert.equal(await page.evaluate(() => __syncSettings.folder), 'NewFolder');
    await password.fill('SYNTHETIC_NEW_PASSWORD'); await page.evaluate(() => { __syncFailure = true; });
    await page.getByRole('button', { name: '保存同步设置', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#desktopSyncSettings .jls-message').textContent.includes('认证失败'));
    assert.equal(await page.evaluate(() => __syncReloads), 1); assert.equal(await password.inputValue(), 'SYNTHETIC_NEW_PASSWORD');
    assert.equal(await page.locator('#menuDropdown').innerText().then(value => value.includes('SYNTHETIC_NEW_PASSWORD')), false);
    await page.evaluate(() => { __syncFailure = false; }); await page.getByRole('button', { name: '保存同步设置', exact: true }).click();
    await page.waitForFunction(() => __syncReloads === 2); assert.equal(await password.inputValue(), '');
    assert.equal(await page.evaluate(() => __writes.some(([key]) => /syncConfig|password/i.test(key))), false);
});

test('后四设置页桌面和窄屏均保持统一左右内边距且表单不横向溢出', async t => {
    for (const width of [1000, 390]) {
        const page = await fixture(t, {}, width);
        for (const key of ['record', 'privacy', 'data', 'sync']) {
            await selectTab(page, key);
            const metrics = await page.locator('[data-menu-panel="' + key + '"]').evaluate(panel => {
                const style = getComputedStyle(panel), rect = panel.getBoundingClientRect();
                return { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight), overflow: panel.scrollWidth - panel.clientWidth,
                    escaped: [...panel.querySelectorAll('input:not([type="checkbox"]),select')].some(node => { const r = node.getBoundingClientRect(); return r.width > 0 && (r.left < rect.left + 16 || r.right > rect.right - 16); }) };
            });
            assert.ok(metrics.left >= 18 && metrics.right >= 18, key + ': padded edges'); assert.ok(metrics.overflow <= 1, key + ': no horizontal overflow'); assert.equal(metrics.escaped, false, key + ': fields within edges');
        }
    }
});

test('统一菜单六个面板可访问和滚动，默认自动环境记录但提醒关闭，关闭不写偏好', async t => {
    const page = await fixture(t, {}, 760);
    assert.equal(await page.getByLabel('自动记录位置与天气').inputValue(), 'auto');
    assert.equal(await page.getByLabel('日记字号').inputValue(), '16');
    assert.equal(await page.getByLabel('日记字号').getAttribute('min'), '10');
    assert.equal(await page.getByLabel('字体样式').inputValue(), 'system');
    assert.equal(await page.getByLabel('每天提醒我写日记').isChecked(), false);
    assert.equal(await page.locator('#menuDropdown img').count(), 0, '模板名必须按textContent处理');
    assert.equal(await page.getByRole('dialog', { name: '日记设置' }).count(), 0);
    assert.deepEqual(await page.locator('[data-menu-panel]').evaluateAll(nodes => nodes.map(n => n.dataset.menuPanel)), ['tools', 'appearance', 'record', 'privacy', 'data', 'sync']);
    await selectTab(page, 'appearance');
    const metrics = await page.locator('#menuDropdown').evaluate(node => ({ rect: node.getBoundingClientRect().toJSON(), bodyHeight: node.clientHeight, bodyScroll: node.scrollHeight }));
    assert.ok(metrics.rect.top >= 0 && metrics.rect.bottom <= 850);
    assert.ok(metrics.bodyScroll > metrics.bodyHeight);
    await page.getByRole('button', { name: '关闭菜单', exact: true }).click();
    assert.equal(await page.locator('#menuDropdown').isVisible(), false);
    assert.deepEqual(await page.evaluate(() => __writes), []);
    assert.equal(await page.evaluate(() => window.injected), undefined);
});

test('显式保存本机阅读/模板/定位与提醒偏好，日记文档不变', async t => {
    const page = await fixture(t);
    const before = await page.evaluate(() => JSON.stringify(__doc));
    await page.getByLabel('自动记录位置与天气').selectOption('off');
    await page.getByLabel('默认模板').selectOption('tpl');
    await selectTab(page, 'appearance');
    await page.locator('[data-theme-choice="ink"]').click();
    await page.getByLabel('日记字号').focus();
    for (let step = 0; step < 4; step++) await page.getByLabel('日记字号').press('ArrowRight');
    await page.getByLabel('字体样式').selectOption('serif');
    await page.getByLabel('正文首行缩进').check();
    await selectTab(page, 'privacy');
    await page.getByLabel('每天提醒我写日记').check();
    await page.getByLabel('提醒时间').fill('20:30');
    await page.getByLabel('提醒内容').fill('Synthetic custom reminder');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('本机设置已保存。', { exact: true }).waitFor();
    const result = await page.evaluate(() => ({ prefs: Object.fromEntries(__prefs), doc: JSON.stringify(__doc), reminder: __reminder,
        theme: document.documentElement.dataset.appTheme, size: document.documentElement.style.getPropertyValue('--diary-font-size'),
        font: document.documentElement.style.getPropertyValue('--diary-font-family') }));
    assert.equal(result.doc, before);
    assert.equal(result.prefs.journalAutoContext, 'off'); assert.equal(result.prefs.journalDefaultTemplate, 'tpl');
    assert.equal(result.prefs.journalFirstLineIndent, 'true'); assert.equal(result.theme, 'ink'); assert.equal(result.prefs.chronicleTheme, 'ink'); assert.equal(result.size, '20px');
    assert.equal(result.prefs.journalFontFamily, 'serif'); assert.match(result.font, /Songti SC/);
    assert.deepEqual(result.reminder, { enabled: true, time: '20:30', message: 'Synthetic custom reminder' });
});

test('取消PIN配置不保存，确认失败不保存，成功后锁定/解锁与切离自动锁可用', async t => {
    const page = await fixture(t);
    await selectTab(page, 'privacy');
    await page.getByRole('button', { name: '设置隐私锁', exact: true }).click();
    const setup = page.getByRole('dialog', { name: '设置隐私锁' });
    await setup.getByLabel('首次输入').fill('7391'); await setup.getByLabel('再次确认').fill('7392');
    await setup.getByRole('button', { name: '确认并启用' }).click();
    await setup.getByText('两次输入不一致，未保存。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => appStorage.getItem('journalPrivacyLock')), null);
    await setup.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => appStorage.getItem('journalPrivacyLock')), null);
    await page.getByRole('button', { name: '设置隐私锁', exact: true }).click();
    await setup.getByLabel('首次输入').fill('7391'); await setup.getByLabel('再次确认').fill('7391');
    await setup.getByLabel('离开日记或切入后台时自动锁定').check();
    await setup.getByRole('button', { name: '确认并启用' }).click();
    await page.getByText('隐私锁已保存。', { exact: true }).waitFor();
    const saved = await page.evaluate(() => JSON.parse(appStorage.getItem('journalPrivacyLock')));
    assert.equal(saved.enabled, true); assert.equal(saved.method, 'pin'); assert.equal(saved.autoLock, true);
    assert.equal(saved.secret, undefined); assert.equal(saved.pin, undefined);
    await page.evaluate(() => switchWorkspace('calendar'));
    await page.waitForFunction(() => ChronicleJournalSettings.isLocked());
    assert.equal(await page.locator('.jls-lock-overlay').count(), 0);
    await page.evaluate(() => switchWorkspace('journal'));
    const gate = page.getByRole('dialog', { name: '日记已锁定' }); await gate.waitFor();
    assert.equal(await page.locator('#diaryOverlay').evaluate(node => getComputedStyle(node).visibility), 'hidden');
    await gate.getByLabel('输入解锁 PIN').fill('wrong'); await gate.getByRole('button', { name: '解锁', exact: true }).click();
    await gate.getByText('验证失败，请重新输入。', { exact: true }).waitFor();
    await gate.getByLabel('输入解锁 PIN').fill('7391'); await gate.getByRole('button', { name: '解锁', exact: true }).click();
    await page.waitForFunction(() => !ChronicleJournalSettings.isLocked());
    assert.equal(await page.locator('.jls-lock-overlay').count(), 0);
    assert.equal(await page.evaluate(() => __calls.filter(x => x[0] === 'journal-authenticate').length), 0, '不能自动请求系统TouchID');
});

test('九点手势可确认配置且不存点序列明文', async t => {
    const page = await fixture(t);
    await selectTab(page, 'privacy');
    await page.getByRole('button', { name: '设置隐私锁', exact: true }).click();
    const setup = page.getByRole('dialog', { name: '设置隐私锁' });
    await setup.getByLabel('解锁方式').selectOption('pattern');
    for (const index of [0, 1]) for (const point of [1, 2, 5, 9]) {
        await setup.locator('.jls-pattern-field').nth(index).getByRole('button', { name: '第 ' + point + ' 点', exact: true }).click();
    }
    await setup.getByRole('button', { name: '确认并启用' }).click();
    await page.getByText('隐私锁已保存。', { exact: true }).waitFor();
    const saved = await page.evaluate(() => JSON.parse(appStorage.getItem('journalPrivacyLock')));
    assert.equal(saved.method, 'pattern'); assert.equal(saved.pattern, undefined); assert.equal(saved.secret, undefined);
});

test('取消导入不改变文档或偏好，导出仅调用指定格式与明确路径返回', async t => {
    const page = await fixture(t), before = await page.evaluate(() => ({ doc: JSON.stringify(__doc), prefs: Object.fromEntries(__prefs) }));
    const result = await page.evaluate(() => ChronicleJournalSettings.import());
    assert.equal(result.status, 'canceled');
    assert.deepEqual(await page.evaluate(() => ({ doc: JSON.stringify(__doc), prefs: Object.fromEntries(__prefs) })), before);
    const exported = await page.evaluate(() => ChronicleJournalSettings.export('complete'));
    assert.equal(exported.filePath, '/tmp/synthetic-export.complete');
    assert.deepEqual(await page.evaluate(() => __calls.find(x => x[0] === 'journal-export')), ['journal-export', { format: 'complete' }]);
});

test('导入合并live数据保留并发新增，冲突草稿留两份且不恢复PIN/定位权限', async t => {
    const page = await fixture(t, { journalAutoContext: 'off', chronicleDiaryDrafts: JSON.stringify({ d1: { id: 'd1', body: 'Current draft', savedAt: 200 } }) });
    await page.evaluate(() => {
        window.__waitImport = true; window.__operation = ChronicleJournalSettings.import();
    });
    await page.waitForFunction(() => typeof __resolveImport === 'function');
    await page.evaluate(() => {
        CalendarSyncModel.saveDiaryEntry(__doc, { id: 'concurrent', title: 'Concurrent', content: 'New local body', date: '2026-10-1' });
        appStorage.setItem('chronicleDiaryDrafts', JSON.stringify({ d1: { id: 'd1', body: 'Newest local draft', savedAt: 300 } }));
        const incoming = CalendarSyncModel.createEmptyDoc();
        CalendarSyncModel.saveDiaryEntry(incoming, { id: 'imported', title: 'Imported', content: 'Backup body', date: '2026-10-1' });
        window.__importResponse = { status: 'imported', doc: incoming, storageData: { chronicleDiaryDrafts: JSON.stringify({ d1: { id: 'd1', body: 'Backup draft', savedAt: 100 } }),
            journalAutoContext: 'auto', journalPrivacyLock: 'NEVER_RESTORE_THIS', syncConfig: 'NEVER_RESTORE_THIS' } };
        __resolveImport(__importResponse);
    });
    await page.evaluate(() => __operation);
    const result = await page.evaluate(() => ({ ids: Object.keys(__doc.diary.entries), drafts: JSON.parse(appStorage.getItem('chronicleDiaryDrafts')),
        context: appStorage.getItem('journalAutoContext'), lock: appStorage.getItem('journalPrivacyLock'), sync: appStorage.getItem('syncConfig') }));
    assert.ok(result.ids.includes('existing') && result.ids.includes('concurrent') && result.ids.includes('imported'));
    assert.equal(result.drafts.d1.body, 'Newest local draft'); assert.equal(Object.keys(result.drafts).length, 2);
    assert.ok(Object.values(result.drafts).some(draft => draft.body === 'Backup draft'));
    assert.equal(result.context, 'off'); assert.equal(result.lock, null); assert.equal(result.sync, null);
    await page.evaluate(async () => { __waitImport = false; await ChronicleJournalSettings.import(); });
    assert.equal(await page.evaluate(() => Object.keys(JSON.parse(appStorage.getItem('chronicleDiaryDrafts'))).length), 2);
});

test('已保存的阅读字号原样使用，默认主题不改变暖白纸面', async t => {
    const page = await fixture(t, { journalFontSize: '11' });
    assert.equal(await page.getByLabel('日记字号').inputValue(), '11');
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--diary-font-size')), '11px');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.appTheme), 'paper');
    assert.deepEqual(await page.evaluate(() => __writes), []);
});

test('字体只应用日记正文和预览，已保存的等宽字体恢复且不写云数据', async t => {
    const page = await fixture(t, { journalFontFamily: 'mono' });
    assert.equal(await page.getByLabel('字体样式').inputValue(), 'mono');
    const fonts = await page.evaluate(() => {
        const card = document.createElement('p'); card.className = 'diary-card-preview'; document.getElementById('diaryOverlay').append(card);
        const editor = document.createElement('textarea'); editor.className = 'diary-content-input'; document.getElementById('diaryEditorOverlay').append(editor);
        return { card: getComputedStyle(card).fontFamily, editor: getComputedStyle(editor).fontFamily,
            ui: getComputedStyle(document.querySelector('.menu-header h3')).fontFamily };
    });
    assert.match(fonts.card, /SFMono-Regular/); assert.match(fonts.editor, /SFMono-Regular/);
    assert.ok(!fonts.ui.includes('SFMono-Regular'));
    assert.deepEqual(await page.evaluate(() => __writes), []);
});

test('导入Android草稿可恢复全部编辑字段，原始未知字段保留且重复导入不复制', async t => {
    const page = await fixture(t);
    await page.evaluate(() => {
        const details = ChronicleDiaryNative.createDetails({ now: 1790871234321, device: { name: 'Synthetic Android' } });
        const draft = { date: '2026-10-02', title: 'Mobile draft', body: 'Synthetic mobile body', category: '', savedAt: 1790871234999,
            unknown: { retain: [false, 0] }, editing: { id: null, tags: ['mobile'], images: ['img_synthetic'], originalContent: 'Original source string',
                details, detailsBase: details, mood: '平静', moodBase: '', attachments: [{ id: 'aud_synthetic', kind: 'audio', mime: 'audio/mp4', name: 'record.m4a', size: 9 }], attachmentsBase: [] } };
        window.__mobileDraft = draft;
        window.__importResponse = { status: 'imported', doc: CalendarSyncModel.createEmptyDoc(), storageData: {
            chronicleMobileDiaryDrafts: JSON.stringify({ 'chronicle.draft.new': JSON.stringify(draft) }), journalPrivacyLock: 'NEVER_RESTORE' } };
    });
    await page.evaluate(() => ChronicleJournalSettings.import());
    const result = await page.evaluate(() => ({ drafts: JSON.parse(appStorage.getItem('chronicleDiaryDrafts')), original: __mobileDraft }));
    const drafts = Object.values(result.drafts); assert.equal(drafts.length, 1);
    assert.equal(drafts[0].body, result.original.body); assert.equal(drafts[0].date, result.original.date);
    assert.deepEqual(drafts[0].fields.details, result.original.editing.details);
    assert.deepEqual(drafts[0].fields.attachments, result.original.editing.attachments);
    assert.deepEqual(drafts[0].foreignDraft.record, result.original);
    await page.evaluate(() => ChronicleJournalSettings.import());
    assert.equal(await page.evaluate(() => Object.keys(JSON.parse(appStorage.getItem('chronicleDiaryDrafts'))).length), 1);
    assert.equal(await page.evaluate(() => appStorage.getItem('journalPrivacyLock')), null);
});

test('上锁等待录音清理后保存草稿，期间禁止新输入并暂停媒体保留来源', async t => {
    const page = await fixture(t);
    await page.evaluate(() => {
        window.__lockSteps = [];
        const audio = document.createElement('audio'); audio.src = 'file:///synthetic-original.m4a'; audio.pause = () => __lockSteps.push('pause'); document.body.append(audio);
        ChronicleJournalDesktop.onPrivacyLock = () => { __lockSteps.push('stop-recording'); return new Promise(resolve => { window.__finishRecording = () => { __lockSteps.push('recording-saved'); resolve(); }; }); };
        ChronicleJournalDesktop.persistDraft = () => __lockSteps.push('draft');
        window.__locking = ChronicleJournalSettings.lock();
    });
    await page.waitForFunction(() => typeof __finishRecording === 'function');
    assert.deepEqual(await page.evaluate(() => __lockSteps), ['pause', 'stop-recording']);
    assert.equal(await page.evaluate(() => document.getElementById('diaryEditorOverlay').inert), true);
    assert.equal(await page.evaluate(() => ChronicleJournalSettings.isLocked()), true);
    await page.evaluate(async () => { __finishRecording(); await __locking; });
    assert.deepEqual(await page.evaluate(() => __lockSteps), ['pause', 'stop-recording', 'recording-saved', 'draft']);
    assert.equal(await page.evaluate(() => document.getElementById('diaryEditorOverlay').inert), false);
    assert.equal(await page.locator('audio').getAttribute('src'), 'file:///synthetic-original.m4a');
});

test('统一菜单只挂载一次，六栏切换及关闭重开均保留未保存表单和日记草稿', async t => {
    const page = await fixture(t);
    await page.evaluate(() => {
        window.__contextField = document.querySelector('[aria-label="自动记录位置与天气"]');
        const editor = document.createElement('textarea'); editor.id = 'syntheticUnsavedDiary'; editor.value = 'Unsaved synthetic diary';
        document.getElementById('diaryEditorOverlay').append(editor);
    });
    const before = await page.evaluate(() => ({ doc: JSON.stringify(__doc), flushes: __draftFlushes }));
    await page.getByLabel('自动记录位置与天气').selectOption('off');
    await page.getByLabel('默认模板').selectOption('tpl');
    await selectTab(page, 'appearance'); await page.locator('[data-theme-choice="ink"]').click();
    await page.getByLabel('字体样式').selectOption('serif');
    await selectTab(page, 'privacy'); await page.getByLabel('每天提醒我写日记').check();
    await page.getByLabel('提醒时间').fill('19:45'); await page.getByLabel('提醒内容').fill('Unsaved reminder');
    for (let round = 0; round < 2; round++) for (const tab of ['tools', 'appearance', 'record', 'privacy', 'data', 'sync']) {
        await selectTab(page, tab);
        assert.equal(await page.locator('[data-menu-panel]:visible').count(), 1);
        assert.equal(await page.locator('[data-menu-tab][aria-selected="true"]').count(), 1);
    }
    assert.equal(await page.evaluate(() => __contextField === document.querySelector('[aria-label="自动记录位置与天气"]')), true);
    // 同步分区有自己的保存按钮，底部“保存设置”在该分区隐藏（sync-overview.css）；这里只核对它只挂载一次。
    assert.equal(await page.locator('#menuSettingsFooter button', { hasText: '保存设置' }).count(), 1);
    assert.deepEqual(await page.evaluate(() => __writes), [['chronicleTheme','ink']], '仅即时外观偏好写入；未保存表单不写入');
    assert.equal(await page.evaluate(() => __draftFlushes), before.flushes);
    await page.getByRole('button', { name: '关闭菜单', exact: true }).click();
    await page.evaluate(() => ChronicleJournalSettings.open('privacy'));
    assert.equal(await page.getByLabel('提醒时间').inputValue(), '19:45');
    assert.equal(await page.getByLabel('提醒内容').inputValue(), 'Unsaved reminder');
    assert.equal(await page.getByLabel('每天提醒我写日记').isChecked(), true);
    assert.equal(await page.evaluate(() => __calls.filter(x => x[0] === 'journal-get-reminder').length), 1);
    assert.equal(await page.getByLabel('自动记录位置与天气').inputValue(), 'off');
    assert.equal(await page.getByLabel('默认模板').inputValue(), 'tpl');
    assert.equal(await page.getByLabel('字体样式').inputValue(), 'serif');
    assert.equal(await page.locator('#syntheticUnsavedDiary').inputValue(), 'Unsaved synthetic diary');
    assert.equal(await page.evaluate(() => JSON.stringify(__doc)), before.doc);
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('本机设置已保存。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => __calls.filter(x => x[0] === 'journal-set-reminder').length), 1);
});

test('提醒校验失败不写偏好，数据栏真实按钮只导出所选格式且取消导入无写入', async t => {
    const page = await fixture(t), before = await page.evaluate(() => JSON.stringify(__doc));
    await selectTab(page, 'privacy'); await page.getByLabel('每天提醒我写日记').check();
    await page.getByLabel('提醒内容').fill('');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('请填写有效的提醒时间和内容。', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => __writes), []);
    assert.equal(await page.evaluate(() => __calls.filter(x => x[0] === 'journal-set-reminder').length), 0);
    await selectTab(page, 'data'); await page.getByRole('button', { name: '导出 PDF', exact: true }).click();
    await page.getByText('已导出：/tmp/synthetic-export.pdf', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => __calls.filter(x => x[0] === 'journal-export')), [['journal-export', { format: 'pdf' }]]);
    await page.getByRole('button', { name: '导入备份', exact: true }).click();
    await page.waitForFunction(() => __calls.some(x => x[0] === 'journal-import'));
    assert.equal(await page.evaluate(() => JSON.stringify(__doc)), before);
    assert.deepEqual(await page.evaluate(() => __writes), []);
});

test('菜单首次打开后新增或删除模板，重开刷新选项且保留尚未保存的选择', async t => {
    const page = await fixture(t);
    await page.getByLabel('默认模板').selectOption('tpl');
    await page.evaluate(() => CalendarSyncModel.saveTemplate(__doc, { id: 'later-template', date: '2026-10-2', title: 'Later template', content: 'Synthetic later body' }));
    await page.getByRole('button', { name: '关闭菜单', exact: true }).click();
    await page.evaluate(() => ChronicleJournalSettings.open('record'));
    assert.equal(await page.getByLabel('默认模板').inputValue(), 'tpl');
    assert.equal(await page.getByLabel('默认模板').locator('option[value="later-template"]').count(), 1, '新模板应在不重启的情况下可选');
    await page.getByLabel('默认模板').selectOption('later-template');
    await page.evaluate(() => CalendarSyncModel.deleteDiaryEntry(__doc, 'later-template'));
    await page.getByRole('button', { name: '关闭菜单', exact: true }).click();
    await page.evaluate(() => ChronicleJournalSettings.open('record'));
    assert.equal(await page.getByLabel('默认模板').inputValue(), 'later-template', '保留未保存的选择并显示不可用，而非静默清空');
    assert.match(await page.getByLabel('默认模板').locator('option[value="later-template"]').textContent(), /不可用/);
    assert.deepEqual(await page.evaluate(() => __writes), []);
});

test('统一菜单六栏合成截图，无独立日记设置弹层且各栏可访问', async t => {
    const page = await fixture(t), output = path.join(ROOT, '.mac-build/performance-audit/menu-screenshots');
    await fs.mkdir(output, { recursive: true });
    for (const tab of ['tools', 'appearance', 'record', 'privacy', 'data', 'sync']) {
        await selectTab(page, tab);
        await page.locator('#menuDropdown').evaluate(node => { node.scrollTop = 0; });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await page.getByRole('dialog', { name: '日记设置' }).count(), 0);
        assert.equal(await page.locator('[data-menu-panel]:visible').count(), 1);
        await page.locator('#menuDropdown').screenshot({ path: path.join(output, tab + '.png') });
        if (tab === 'appearance') { await page.locator('#menuDropdown').evaluate(node => { node.scrollTop = node.scrollHeight; }); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve))); await page.locator('#menuDropdown').screenshot({ path: path.join(output, 'appearance-reading.png') }); }
    }
    assert.deepEqual(await page.evaluate(() => __writes), []);
});

test('导出先无网络落盘本地待同步改动，失败时不生成不完整备份', async t => {
    const page = await fixture(t);
    await page.evaluate(() => { window.calendarSyncEngine = { flushLocal: async () => { __calls.push(['flush-local']); } }; });
    await page.evaluate(() => ChronicleJournalSettings.export('complete'));
    const calls = await page.evaluate(() => __calls.map(item => item[0]));
    assert.ok(calls.indexOf('flush-local') < calls.indexOf('journal-export'));
    const result = await page.evaluate(async () => {
        const before = __calls.filter(item => item[0] === 'journal-export').length;
        calendarSyncEngine.flushLocal = async () => { throw Error('Synthetic disk failure'); };
        let rejected = false; try { await ChronicleJournalSettings.export('complete'); } catch (_) { rejected = true; }
        return { rejected, exports: __calls.filter(item => item[0] === 'journal-export').length - before };
    });
    assert.deepEqual(result, { rejected: true, exports: 0 });
});

test('本地模式立即备份也包含刚编辑的日历与待办', async t => {
    const page = await fixture(t);
    await page.evaluate(() => {
        window.tables = { local: { name: 'Synthetic local', data: { '2026-10-2': { text: 'Just edited', color: '', tags: [] } }, todoData: {}, todos: [{ id: 'pending-task', text: 'New task', done: false, createdAt: 100 }] } };
        window.customTags = [];
    });
    await page.evaluate(() => ChronicleJournalSettings.export('complete'));
    const result = await page.evaluate(() => CalendarSyncModel.docToLegacy(__doc));
    assert.equal(result.tables.local.data['2026-10-2'].text, 'Just edited');
    assert.equal(result.tables.local.todos[0].text, 'New task');
});


test('授权生效后清掉“去系统设置授权”的过时指引，不与“已获得权限”同时出现', async t => {
    const page=await fixture(t);
    await page.getByRole('button',{name:'关闭菜单',exact:true}).click();
    await page.getByRole('button',{name:'打开偏好与工具',exact:true}).click();
    await selectTab(page,'record');
    const slot=page.locator('#usageSettingsSlot');
    await page.getByRole('button',{name:'授权读取窗口标题',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#usageSettingsSlot .jls-message').textContent.includes('辅助功能中允许'));
    assert.match(await slot.textContent(),/在 macOS「辅助功能」中授权后/);
    // 用户在系统设置里授权后，采集程序推送状态更新。
    await page.evaluate(()=>{__usageSettings.titlePermission='granted';__ipcHandlers['usage-updated']();});
    await page.waitForFunction(()=>document.querySelector('#usageSettingsSlot').textContent.includes('已获得窗口标题读取权限'));
    assert.doesNotMatch(await slot.textContent(),/辅助功能中允许/);
    // 已授权时再点按钮，直接显示已授权，不再给出指引；其他消息不受影响。
    await page.getByRole('button',{name:'授权读取窗口标题',exact:true}).click();
    await page.waitForFunction(()=>__calls.filter(c=>c[0]==='usage-request-title-permission').length===2);
    assert.doesNotMatch(await slot.textContent(),/辅助功能中允许/);
    await page.getByRole('button',{name:'导出使用时间',exact:true}).click();
    await page.evaluate(()=>{__ipcHandlers['usage-updated']();});
    assert.equal(await page.locator('#usageSettingsSlot .jls-message').textContent(),'');
});

test('使用时间在统一记录菜单中保存，标题权限只由明确授权按钮请求', async t => {
    const page=await fixture(t);
    await page.getByRole('button',{name:'关闭菜单',exact:true}).click();
    await page.getByRole('button',{name:'打开偏好与工具',exact:true}).click();
    await selectTab(page,'record');
    assert.equal(await page.locator('#usageSettingsSlot').count(),1);
    assert.equal(await page.locator('#usageSettingsSlot').isVisible(),true);
    for(const id of ['enabled','recordApplications','recordTitles','syncEnabled'])assert.equal(await page.locator('#usage-'+id).isChecked(),true);
    assert.equal(await page.evaluate(()=>__calls.filter(c=>c[0]==='usage-request-title-permission').length),0);
    await page.getByRole('button',{name:'授权读取窗口标题',exact:true}).click();
    assert.equal(await page.evaluate(()=>__calls.filter(c=>c[0]==='usage-request-title-permission').length),1);
    await page.locator('#usage-recordApplications').uncheck();
    assert.equal(await page.locator('#usage-recordTitles').isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'授权读取窗口标题',exact:true}).isDisabled(),true);
    await page.locator('#usage-syncEnabled').uncheck();
    await page.getByLabel('使用时间空闲判定').selectOption('600');
    await page.getByRole('button',{name:'保存设置',exact:true}).click();
    const saved=await page.evaluate(()=>__calls.filter(c=>c[0]==='usage-set-settings').at(-1)[1]);
    assert.deepEqual(saved,{enabled:true,recordApplications:false,recordTitles:true,syncEnabled:false,idleThresholdSeconds:600});
    assert.equal(await page.evaluate(()=>__saveCount),0,'usage preferences never rewrite diary');
});
