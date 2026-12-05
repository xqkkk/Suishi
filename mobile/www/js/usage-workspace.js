(function () {
    'use strict';
    let view, settingsBusy = false, settingsRequest = 0;
    const fields = new Map();
    function service() { return window.ChronicleUsageMobile; }
    function getView() {
        if (view) return view;
        const host = document.getElementById('mobileUsageContent');
        if (!host || !window.ChronicleUsageView) return null;
        view = window.ChronicleUsageView.create(host, {
            query: args => service()?.query(args) || Promise.resolve({ segments: [] }),
            icons: args => service()?.icons?.(args) || Promise.resolve({ icons: {} }),
            devices: () => service()?.devices() || Promise.resolve([]),
            status: () => service()?.status() || Promise.resolve({}),
            sync: args => service()?.syncNow(args)
        }, { foldCards: true, openDots: true, foldDetail: true });
        return view;
    }
    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }
    function isGranted(value) {
        return value.permission === 'granted' || value.usagePermission === 'granted' || value.usageAccessGranted === true;
    }
    function applySettings(value) {
        const supported = value.captureSupported !== false && service()?.native;
        const preferences = { ...value, ...value.settings };
        for (const [key, field] of fields) {
            field.checked = preferences[key] !== false;
            field.disabled = settingsBusy || !supported;
        }
        const status = document.getElementById('mobileUsageCaptureStatus');
        const button = document.getElementById('mobileUsagePermission');
        button.disabled = settingsBusy || !supported;
        button.textContent = isGranted(value) ? T('管理使用情况访问权限') : T('开启使用情况访问权限');
        if (value.captureState === 'plugin-unavailable') status.textContent = T('当前安装包缺少使用时间组件，请安装最新版岁时。');
        else if (!supported) status.textContent = T('当前环境可查看同步记录；本机采集需要 Android 安装版。');
        else if (!isGranted(value)) status.textContent = T('尚未授权。请在系统设置中允许“岁时”访问使用情况，授权后开始记录。');
        else if (preferences.enabled === false) status.textContent = T('本机记录已暂停，已有记录仍会保留。');
        else if (value.error || value.captureState === 'error') status.textContent = T('记录暂不可用，请检查系统使用情况访问权限后重试。');
        else status.textContent = T('已授权 · 正在记录本手机的应用与屏幕状态。');
        if (supported && isGranted(value) && preferences.enabled !== false) {
            if (preferences.recordApplications === false && preferences.recordScreenState === false) status.textContent = T('已授权 · 记录范围均已关闭。');
            else if (preferences.recordApplications === false) status.textContent = T('已授权 · 记录亮屏、熄屏和锁屏时间。');
            else if (preferences.recordScreenState === false) status.textContent = T('已授权 · 记录应用使用时间。');
        }
        const sync = document.getElementById('mobileUsageSyncStatus');
        sync.textContent = value.sync?.status === 'error' ? T('使用时间同步失败，请在菜单 → 同步中检查连接。')
            : value.sync?.status === 'disabled' ? T('使用时间云同步尚未开启，请同时在菜单 → 同步配置坚果云。')
            : T('使用菜单 → 同步中的账号自动同步；后台更新由 Android 调度。');
    }
    async function refreshSettings() {
        if (!document.getElementById('mobileUsageSettings')) return;
        const request = ++settingsRequest;
        try { const value = await service()?.status(); if (request === settingsRequest && !settingsBusy) applySettings(value || {}); }
        catch (_) { if (request === settingsRequest) document.getElementById('mobileUsageCaptureStatus').textContent = T('暂时无法读取使用时间设置，请稍后重试。'); }
    }
    async function saveSetting(key, checked) {
        if (settingsBusy) return;
        settingsBusy = true;
        for (const field of fields.values()) field.disabled = true;
        try { const value = await service().setSettings({ [key]: checked }); settingsBusy = false; applySettings(value || await service().status()); }
        catch (_) {
            settingsBusy = false;
            await refreshSettings();
            document.getElementById('mobileUsageCaptureStatus').textContent = T('设置保存失败，请重试。');
        }
    }
    function initializeSettings() {
        const host = document.getElementById('settingsRecordHost');
        if (!host || document.getElementById('mobileUsageSettings')) return;
        const section = make('section', 'mobile-usage-settings'); section.id = 'mobileUsageSettings';
        section.append(make('h3', '', T('时间轴记录')));
        const status = make('p', 'settings-hint', T('正在读取记录设置…')); status.id = 'mobileUsageCaptureStatus'; status.setAttribute('role', 'status'); section.append(status);
        const permission = make('button', 'ghost-btn', T('开启使用情况访问权限')); permission.type = 'button'; permission.id = 'mobileUsagePermission';
        permission.onclick = async () => { permission.disabled = true; try { await service()?.openUsageAccessSettings(); } catch (_) { status.textContent = T('无法打开系统设置，请在系统设置中搜索“使用情况访问权限”并选择“岁时”。'); } finally { permission.disabled = false; } };
        section.append(permission);
        for (const [key, label, description] of [
            ['enabled', T('记录本机使用时间'), T('关闭后暂停采集，保留已有记录')],
            ['recordApplications', T('记录应用前台时间'), T('记录应用名称、进入和离开的时间')],
            ['recordScreenState', T('记录屏幕与锁屏状态'), T('区分亮屏、熄屏和锁屏')],
            ['syncEnabled', T('同步使用时间到坚果云'), T('在 Mac 和手机查看各设备记录')]
        ]) {
            const row = make('label', 'feature-toggle'), caption = make('span'), input = make('input');
            input.type = 'checkbox'; input.id = 'mobileUsage-' + key; input.disabled = true;
            row.htmlFor = input.id; caption.append(make('strong', '', label), make('small', '', description));
            row.append(caption, input); section.append(row); fields.set(key, input);
            input.onchange = () => saveSetting(key, input.checked);
        }
        section.append(make('p', 'settings-hint', T('记录前台应用、亮屏和锁屏时间。')));
        const syncStatus = make('p', 'settings-hint'); syncStatus.id = 'mobileUsageSyncStatus'; section.append(syncStatus);
        section.append(make('p', 'settings-hint', T('在系统的电池设置中允许“岁时”后台运行，可持续补记和同步。')));
        host.append(section); refreshSettings();
    }
    window.MobileUsageWorkspace = {
        setVisible(visible) { if (visible) getView()?.setVisible(true); else view?.setVisible(false); },
        refresh() { view?.refresh(); }, refreshSettings
    };
    window.addEventListener('chronicle-usage-updated', () => { if (document.body.dataset.activePane === 'usage') view?.refresh(); refreshSettings(); });
    document.getElementById('settingsBtn')?.addEventListener('click', refreshSettings);
    document.getElementById('settingsTab-record')?.addEventListener('click', refreshSettings);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSettings(); });
    window.Capacitor?.Plugins?.App?.addListener('appStateChange', state => { if (state.isActive) refreshSettings(); });
    initializeSettings();
})();
