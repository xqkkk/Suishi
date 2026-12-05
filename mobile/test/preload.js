/**
 * 测试用桥接层：在电脑上模拟 Capacitor 运行环境，
 * 让 mobile/www 里的界面和同步逻辑可以对着真实的坚果云跑起来验证。
 * 只用于开发验证，不会打进 APK。
 */
const https = require('https');
const { URL } = require('url');
const fs = require('fs');
const path = require('path');

const storeFile = path.join(__dirname, `.test-store-${process.env.TEST_DEVICE || 'a'}.json`);

let data = {};
try {
    if (fs.existsSync(storeFile)) data = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
} catch (e) { data = {}; }

const persist = () => fs.writeFileSync(storeFile, JSON.stringify(data), 'utf8');

const Preferences = {
    async get({ key }) { return { value: data[key] !== undefined ? data[key] : null }; },
    async set({ key, value }) { data[key] = value; persist(); return {}; },
    async remove({ key }) { delete data[key]; persist(); return {}; }
};

const CapacitorHttp = {
    request(options) {
        return new Promise((resolve, reject) => {
            const parsed = new URL(options.url);
            const payload = options.data ? Buffer.from(String(options.data), 'utf8') : null;
            const headers = Object.assign({}, options.headers);
            if (payload) headers['Content-Length'] = payload.length;

            const req = https.request({
                host: parsed.hostname,
                path: parsed.pathname + parsed.search,
                method: options.method,
                headers: headers
            }, (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    data: Buffer.concat(chunks).toString('utf8')
                }));
            });
            req.on('error', reject);
            if (payload) req.write(payload);
            req.end();
        });
    }
};

const listeners = {};

window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    Plugins: {
        Preferences: Preferences,
        CapacitorHttp: CapacitorHttp,
        App: {
            addListener(event, handler) {
                listeners[event] = handler;
                return Promise.resolve({ remove() { delete listeners[event]; } });
            }
        }
        // 故意不提供 CalendarWidget，验证缺插件时不会报错
    }
};

window.__testStoreFile = storeFile;

// 测试用：改变真实窗口尺寸，模拟折叠屏展开 / 折叠
const { ipcRenderer } = require('electron');
window.__setWindowSize = (width, height) => ipcRenderer.invoke('test:resize', width, height);
