/**
 * 电脑端图片存储：存成程序目录下 media/ 里的真实文件。
 * 这样和 calendar_storage.json 一样是"绿色"的——整个目录拷走就能用，
 * 不会藏在 Chromium 的配置文件夹里。
 */
(function () {
    'use strict';

    if (!window.require) return;   // 非 Electron 环境不提供

    const fs = window.require('fs');
    const path = window.require('path');
    const { ipcRenderer } = window.require('electron');

    function mediaDir() {
        const dir = ipcRenderer.sendSync('get-data-dir') || '.';
        const target = path.join(dir, 'media');
        if (!fs.existsSync(target)) {
            fs.mkdirSync(target, { recursive: true });
        }
        return target;
    }

    const storage = {
        has: function (name) {
            try {
                return Promise.resolve(fs.existsSync(path.join(mediaDir(), name)));
            } catch (error) {
                return Promise.resolve(false);
            }
        },
        write: function (name, bytes) {
            return new Promise(function (resolve, reject) {
                try {
                    fs.writeFileSync(path.join(mediaDir(), name), Buffer.from(bytes));
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
        },
        readBase64: function (name) {
            try {
                const file = path.join(mediaDir(), name);
                if (!fs.existsSync(file)) return Promise.resolve(null);
                return Promise.resolve(fs.readFileSync(file).toString('base64'));
            } catch (error) {
                return Promise.resolve(null);
            }
        },
        url: function (name) {
            // 本地文件直接用 file:// 给 <img src>
            const file = path.join(mediaDir(), name);
            return Promise.resolve(window.require('url').pathToFileURL(file).href);
        },
        list: function () {
            try {
                return Promise.resolve(fs.readdirSync(mediaDir()));
            } catch (error) {
                return Promise.resolve([]);
            }
        },
        remove: function (name) {
            try {
                const file = path.join(mediaDir(), name);
                if (fs.existsSync(file)) fs.unlinkSync(file);
            } catch (error) { /* 删不掉就算了，不影响使用 */ }
            return Promise.resolve();
        }
    };

    window.createDesktopMediaStore = function () {
        return window.CalendarMediaStore.create({
            storage: storage,
            // 同步引擎可能比日记界面晚就绪，所以每次现取
            getWebdav: function () { return window.calendarWebdav || null; },
            model: window.CalendarSyncModel,
            // 流量统计要跨设备汇总，所以记在同步文档里
            getSyncDoc: function () { return window.loadDiaryDoc ? loadDiaryDoc() : null; },
            // 图片专项预算只在同步到坚果云时生效；其他 WebDAV 服务不设上限。
            budgetApplies: function () {
                const Plan = window.ChronicleSyncPlan;
                return !Plan || typeof window.getSyncServerUrl !== 'function' || Plan.appliesTo(window.getSyncServerUrl());
            },
            onUploaded: function (bytes) {
                if (!window.loadDiaryDoc || !window.getSyncDeviceId) return;
                window.CalendarSyncModel.recordUpload(loadDiaryDoc(), getSyncDeviceId(), bytes);
                if (window.saveDiaryDoc) saveDiaryDoc();
            },
            log: function (message) { console.log('[图片]', message); }
        });
    };
})();
