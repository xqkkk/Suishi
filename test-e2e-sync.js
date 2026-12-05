/**
 * 端到端验证：桌面端（Electron）与手机端（Capacitor 界面）通过坚果云真实双向同步。
 * 两端都是真实运行的程序，走真实网络，不做任何桩替换。
 *
 * 运行：node test-e2e-sync.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const WebDAV = require('./shared/webdav-client.js');
const Account = require('./shared/sync-account.js').ACCOUNT;

const FOLDER = 'CalendarE2E';
const CREDENTIALS = {
    username: Account.username,
    password: Account.password,
    folder: FOLDER
};

const ELECTRON = path.join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe');
const DESKTOP_PORT = 9555;
const MOBILE_PORT = 9556;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------
// CDP 小工具
// ---------------------------------------------------------------
function fetchJson(port, urlPath) {
    return new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
        });
        req.on('error', reject);
    });
}

async function attach(port, label) {
    for (let i = 0; i < 40; i++) {
        try {
            const pages = await fetchJson(port, '/json/list');
            const page = pages.find((t) => t.type === 'page');
            if (page) {
                const ws = new WebSocket(page.webSocketDebuggerUrl);
                await new Promise((resolve, reject) => {
                    ws.on('open', resolve);
                    ws.on('error', reject);
                });
                return { ws, label, nextId: 1 };
            }
        } catch (e) { /* 还没起来，继续等 */ }
        await wait(1000);
    }
    throw new Error(`${label} 在超时时间内没有启动`);
}

function evaluate(session, expression) {
    return new Promise((resolve, reject) => {
        const id = session.nextId++;
        const onMessage = (raw) => {
            const msg = JSON.parse(raw);
            if (msg.id !== id) return;
            session.ws.off('message', onMessage);
            if (msg.error) return reject(new Error(msg.error.message));
            if (msg.result.exceptionDetails) {
                return reject(new Error(`${session.label} 执行出错：${msg.result.exceptionDetails.text}`));
            }
            resolve(msg.result.result.value);
        };
        session.ws.on('message', onMessage);
        session.ws.send(JSON.stringify({
            id, method: 'Runtime.evaluate',
            params: { expression, returnByValue: true, awaitPromise: true }
        }));
    });
}

// ---------------------------------------------------------------
// 准备两端的配置
// ---------------------------------------------------------------
function prepareDesktop() {
    const configPath = path.join(__dirname, 'sync-config.json');
    const backup = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
    fs.writeFileSync(configPath, JSON.stringify({
        enabled: true,
        baseUrl: 'https://dav.jianguoyun.com/dav',
        folder: FOLDER,
        username: CREDENTIALS.username,
        password: CREDENTIALS.password,
        activeInterval: 5000,
        idleInterval: 20000
    }, null, 2), 'utf8');

    // 用干净的本地数据，避免历史数据干扰断言
    const storagePath = path.join(__dirname, 'calendar_storage.json');
    const storageBackup = fs.existsSync(storagePath) ? fs.readFileSync(storagePath, 'utf8') : null;
    if (fs.existsSync(storagePath)) fs.unlinkSync(storagePath);

    return () => {
        if (backup !== null) fs.writeFileSync(configPath, backup, 'utf8');
        if (storageBackup !== null) fs.writeFileSync(storagePath, storageBackup, 'utf8');
    };
}

function prepareMobile() {
    const storeFile = path.join(__dirname, 'mobile', 'test', '.test-store-e2e.json');
    fs.writeFileSync(storeFile, JSON.stringify({
        syncConfig: JSON.stringify({
            enabled: true,
            baseUrl: 'https://dav.jianguoyun.com/dav',
            folder: FOLDER,
            username: CREDENTIALS.username,
            password: CREDENTIALS.password,
            activeInterval: 5000,
            idleInterval: 20000
        })
    }), 'utf8');
    return storeFile;
}

async function client_list() {
    const client = WebDAV.create(Object.assign({
        transport: WebDAV.createNodeTransport(require)
    }, CREDENTIALS));
    const files = await client.list();
    const summary = [];
    for (const f of files) {
        const res = await client.get(f.name);
        let found = null;
        try {
            const doc = JSON.parse(res.content).doc;
            for (const [id, t] of Object.entries(doc.tables || {})) {
                if (t.days && t.days['2027-3-9']) found = id;
            }
        } catch (e) { found = '解析失败'; }
        summary.push({ 文件: f.name, 大小KB: (f.size / 1024).toFixed(1), 含目标条目: found });
    }
    return summary;
}

async function listMedia() {
    const client = WebDAV.create(Object.assign({
        transport: WebDAV.createNodeTransport(require)
    }, CREDENTIALS));
    try {
        const files = await client.list({ sub: 'media', all: true });
        return files.map((f) => f.name);
    } catch (e) {
        return [];
    }
}

async function cleanCloud() {
    const client = WebDAV.create(Object.assign({
        transport: WebDAV.createNodeTransport(require)
    }, CREDENTIALS));
    await client.ensureFolder();
    const files = await client.list({ all: true });
    for (const f of files) await client.removePath(f.name);
    // 图片在 media 子目录，扩展名不是 .json
    try {
        for (const f of await client.list({ sub: 'media', all: true })) {
            await client.removePath('media/' + f.name);
        }
    } catch (e) { /* 目录还不存在 */ }
    return files.length;
}

// ---------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------
let passed = 0;
let failed = 0;

function check(name, ok, detail) {
    if (ok) { passed++; console.log(`  通过  ${name}`); }
    else { failed++; console.log(`  失败  ${name}\n        ${JSON.stringify(detail)}`); }
}

/** 反复检查直到条件成立或超时，返回最后一次读到的值 */
async function waitFor(session, expression, predicate, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
        last = await evaluate(session, expression);
        if (predicate(last)) return { ok: true, value: last };
        await wait(1500);
    }
    return { ok: false, value: last, label };
}

(async () => {
    console.log('清理云端测试目录…');
    const removed = await cleanCloud();
    console.log(`  已删除 ${removed} 个旧文件\n`);

    const restoreDesktop = prepareDesktop();
    prepareMobile();

    const children = [];
    const launch = (args, cwd, env) => {
        const child = spawn(ELECTRON, args, {
            cwd, env: Object.assign({}, process.env, env || {}),
            stdio: 'ignore', windowsHide: true
        });
        children.push(child);
        return child;
    };

    try {
        console.log('启动桌面端与手机端…');
        launch(['.', `--remote-debugging-port=${DESKTOP_PORT}`], __dirname);
        launch(['test/electron-main.js', `--remote-debugging-port=${MOBILE_PORT}`],
            path.join(__dirname, 'mobile'), { TEST_DEVICE: 'e2e' });

        const desktop = await attach(DESKTOP_PORT, '桌面端');
        const mobile = await attach(MOBILE_PORT, '手机端');
        await wait(9000);   // 等两端各自完成首轮同步

        console.log('\n两端启动状态');
        const desktopStatus = await evaluate(desktop, `window.calendarSyncEngine.status().state`);
        const mobileStatus = await evaluate(mobile, `document.getElementById('syncChip').textContent.trim()`);
        check('桌面端同步已就绪', desktopStatus === 'ok' || desktopStatus === 'syncing', desktopStatus);
        check('手机端同步已就绪', /已同步|同步中/.test(mobileStatus), mobileStatus);

        // ---------- 桌面 -> 手机 ----------
        console.log('\n桌面端改动应传到手机端');
        const stamp = Date.now();
        await evaluate(desktop, `(() => {
            const table = tables[currentTableId];
            table.data['2027-3-9'] = { color: 'blue', text: '来自电脑 ${stamp}' };
            dayData = table.data;
            saveData();
            return true;
        })()`);

        // 2027 年 3 月不在当前显示的月份里，所以直接查数据而不是查界面
        const phoneData = await waitFor(mobile,
            `(async () => {
                const prefs = window.Capacitor.Plugins.Preferences;
                const raw = (await prefs.get({ key: 'legacyData' })).value;
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                for (const t of Object.values(parsed.tables || {})) {
                    if (t.data && t.data['2027-3-9']) return t.data['2027-3-9'].text;
                }
                return null;
            })()`,
            (v) => v === `来自电脑 ${stamp}`, 45000);
        check('手机端收到了电脑的改动', phoneData.ok, phoneData.value);

        if (!phoneData.ok) {
            console.log('  --- 失败诊断 ---');
            console.log('  桌面端：', JSON.stringify(await evaluate(desktop, `(() => {
                const doc = JSON.parse(appStorage.getItem('syncDoc') || '{}');
                let found = null;
                for (const [id, t] of Object.entries(doc.tables || {})) {
                    if (t.days && t.days['2027-3-9']) found = id;
                }
                return { 文档里有: found, 引擎: window.calendarSyncEngine.status() };
            })()`)));

            const cloudFiles = await client_list();
            console.log('  云端：', JSON.stringify(cloudFiles));

            console.log('  手机端：', JSON.stringify(await evaluate(mobile, `(async () => {
                const prefs = window.Capacitor.Plugins.Preferences;
                const rawDoc = (await prefs.get({ key: 'syncDoc' })).value;
                const doc = rawDoc ? JSON.parse(rawDoc) : null;
                let inDoc = null;
                if (doc) for (const [id, t] of Object.entries(doc.tables || {})) {
                    if (t.days && t.days['2027-3-9']) inDoc = id;
                }
                const rawLegacy = (await prefs.get({ key: 'legacyData' })).value;
                return {
                    同步文档里有: inDoc,
                    有legacyData: !!rawLegacy,
                    legacy表数: rawLegacy ? Object.keys(JSON.parse(rawLegacy).tables || {}).length : 0,
                    内存表数: Object.keys((window.__debugTables && window.__debugTables()) || {}).length,
                    编辑面板开着: document.getElementById('editorMask').classList.contains('show'),
                    状态: document.getElementById('syncChip').textContent.trim()
                };
            })()`)));
        }

        // ---------- 手机 -> 桌面 ----------
        console.log('\n手机端改动应传到桌面端');
        const stamp2 = Date.now();
        await evaluate(mobile, `(() => {
            const cells = document.querySelectorAll('.days .day:not(.empty)');
            cells[4].click();
            document.getElementById('editorText').value = '来自手机 ${stamp2}';
            document.querySelector('#colorRow .color-dot[data-color="green"]').click();
            document.getElementById('editorSaveBtn').click();
            return true;
        })()`);

        const desktopGot = await waitFor(desktop,
            `(() => {
                for (const t of Object.values(tables)) {
                    for (const [k, v] of Object.entries(t.data || {})) {
                        if (v && v.text === '来自手机 ${stamp2}') return k;
                    }
                }
                return null;
            })()`,
            (v) => typeof v === 'string' && v.length > 0, 45000);
        check('桌面端收到了手机的改动', desktopGot.ok, desktopGot.value);

        // ---------- 待办双向 ----------
        console.log('\n待办事项双向同步');
        const todoText = '手机待办 ' + Date.now();
        await evaluate(mobile, `(() => {
            document.getElementById('todoInput').value = ${JSON.stringify(todoText)};
            document.getElementById('todoAddBtn').click();
            return true;
        })()`);

        const desktopTodo = await waitFor(desktop,
            `(() => {
                for (const t of Object.values(tables)) {
                    if ((t.todos || []).some((x) => x.text === ${JSON.stringify(todoText)})) return true;
                }
                return false;
            })()`,
            (v) => v === true, 45000);
        check('桌面端收到了手机添加的待办', desktopTodo.ok, desktopTodo.value);

        // ---------- 紧急 / 重要标记 ----------
        console.log('\n紧急 / 重要标记双向同步');
        await evaluate(mobile, `(() => {
            const row = Array.from(document.querySelectorAll('#todoList .todo-item'))
                .find((el) => el.textContent.indexOf(${JSON.stringify(todoText)}) >= 0);
            row.querySelector('.flag-btn.urgent').click();
            return true;
        })()`);

        const desktopFlag = await waitFor(desktop,
            `(() => {
                for (const t of Object.values(tables)) {
                    const hit = (t.todos || []).find((x) => x.text === ${JSON.stringify(todoText)});
                    if (hit) return Boolean(hit.urgent);
                }
                return null;
            })()`,
            (v) => v === true, 45000);
        check('手机标的「紧急」传到了电脑', desktopFlag.ok, desktopFlag.value);

        // 电脑上再加「重要」，手机应同时看到两个标记。
        // 界面只操作当前表格，所以先切到这条待办所在的表格，和用户实际操作一致。
        const desktopToggle = await evaluate(desktop, `(() => {
            for (const [id, t] of Object.entries(tables)) {
                const hit = (t.todos || []).find((x) => x.text === ${JSON.stringify(todoText)});
                if (!hit) continue;
                if (currentTableId !== id) switchTable(id);
                toggleTodoFlag(hit.id, 'important');
                const after = (tables[id].todos || []).find((x) => x.id === hit.id);
                return { 找到: true, 紧急: Boolean(after.urgent), 重要: Boolean(after.important) };
            }
            return { 找到: false };
        })()`);
        check('电脑上成功标记了「重要」', desktopToggle.找到 && desktopToggle.重要 && desktopToggle.紧急, desktopToggle);

        const phoneFlags = await waitFor(mobile,
            `(async () => {
                const prefs = window.Capacitor.Plugins.Preferences;
                const raw = (await prefs.get({ key: 'legacyData' })).value;
                if (!raw) return null;
                for (const t of Object.values(JSON.parse(raw).tables || {})) {
                    const hit = (t.todos || []).find((x) => x.text === ${JSON.stringify(todoText)});
                    if (hit) return [Boolean(hit.urgent), Boolean(hit.important)];
                }
                return null;
            })()`,
            (v) => Array.isArray(v) && v[0] === true && v[1] === true, 45000);
        check('两端各标一个，手机上两个标记都在', phoneFlags.ok, phoneFlags.value);

        // ---------- 删除传播 ----------
        console.log('\n删除操作应传播且不被复活');
        await evaluate(desktop, `(() => {
            for (const t of Object.values(tables)) {
                const i = (t.todos || []).findIndex((x) => x.text === ${JSON.stringify(todoText)});
                if (i >= 0) { t.todos.splice(i, 1); saveTables(); return true; }
            }
            return false;
        })()`);

        const phoneDeleted = await waitFor(mobile,
            `(() => Array.from(document.querySelectorAll('#todoList .todo-text'))
                .every((el) => el.textContent.indexOf(${JSON.stringify(todoText)}) < 0))()`,
            (v) => v === true, 45000);
        check('手机端上待办已被删除', phoneDeleted.ok, phoneDeleted.value);

        await wait(12000);   // 再等几轮，确认不会被旧副本复活
        const stillDeleted = await evaluate(mobile,
            `Array.from(document.querySelectorAll('#todoList .todo-text')).every((el) => el.textContent.indexOf(${JSON.stringify(todoText)}) < 0)`);
        check('多轮同步后仍然保持删除', stillDeleted === true, stillDeleted);

        // ---------- 日记 ----------
        console.log('\n日记双向同步');
        const diaryTitle = '电脑写的日记 ' + Date.now();
        await evaluate(desktop, `(() => {
            openDiaryEditor(null, '2026-9-9');
            document.getElementById('diaryTitle').value = ${JSON.stringify(diaryTitle)};
            document.getElementById('diaryContent').value = '这是在电脑上写的正文，包含关键词紫金山。';
            document.getElementById('diaryNewTag').value = '测试标签';
            addDiaryTagFromInput();
            saveCurrentDiary();
            return true;
        })()`);

        const phoneDiary = await waitFor(mobile,
            `(() => {
                if (!window.MobileDiary) return null;
                const cards = Array.from(document.querySelectorAll('#diaryList .diary-card-title'));
                return cards.some((c) => c.textContent === ${JSON.stringify(diaryTitle)});
            })()`,
            (v) => v === true, 45000);
        check('手机端收到了电脑写的日记', phoneDiary.ok, phoneDiary.value);

        const phoneSearch = await evaluate(mobile, `(async () => {
            const input = document.getElementById('diarySearch');
            input.value = '紫金山';
            input.dispatchEvent(new Event('input'));
            await new Promise((r) => setTimeout(r, 500));
            const titles = Array.from(document.querySelectorAll('#diaryList .diary-card-title')).map((e) => e.textContent);
            input.value = '';
            input.dispatchEvent(new Event('input'));
            await new Promise((r) => setTimeout(r, 400));
            return titles;
        })()`);
        check('手机上能搜到电脑写的日记正文', phoneSearch.indexOf(diaryTitle) >= 0, phoneSearch);

        // 手机写日记 -> 电脑
        const phoneDiaryTitle = '手机写的日记 ' + Date.now();
        await evaluate(mobile, `(async () => {
            window.MobileDiary.openEditor(null, '2026-9-10');
            document.getElementById('diaryTitle').value = ${JSON.stringify(phoneDiaryTitle)};
            document.getElementById('diaryContent').value = '手机端正文';
            document.getElementById('diarySaveBtn').click();
            await new Promise((r) => setTimeout(r, 300));
            return true;
        })()`);

        const desktopDiary = await waitFor(desktop,
            `(() => {
                const doc = JSON.parse(appStorage.getItem('syncDoc') || '{}');
                const list = Object.values((doc.diary && doc.diary.entries) || {});
                return list.some((e) => e && e.title === ${JSON.stringify(phoneDiaryTitle)});
            })()`,
            (v) => v === true, 45000);
        check('电脑端收到了手机写的日记', desktopDiary.ok, desktopDiary.value);

        // ---------- 图片 ----------
        console.log('\n日记图片同步');
        const imageId = await evaluate(desktop, `(async () => {
            const canvas = document.createElement('canvas');
            canvas.width = 900; canvas.height = 600;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#4c8bf5'; ctx.fillRect(0, 0, 900, 600);
            ctx.fillStyle = '#fff'; ctx.font = '60px sans-serif';
            ctx.fillText('E2E-${Date.now()}', 60, 300);
            const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
            const file = new File([blob], 'e2e.png', { type: 'image/png' });

            const media = window.createDesktopMediaStore();
            const added = await media.addImage(file);

            openDiaryEditor(null, '2026-9-11');
            document.getElementById('diaryTitle').value = '带图片的日记';
            document.getElementById('diaryContent').value = '附了一张图';
            diaryEditing.images = [added.id];
            saveCurrentDiary();
            await media.flushUploads();
            return added.id;
        })()`);
        check('电脑端生成了图片并上传', /^img_[0-9a-f]{16}$/.test(imageId), imageId);

        const phoneImage = await waitFor(mobile,
            `(async () => {
                const prefs = window.Capacitor.Plugins.Preferences;
                const raw = (await prefs.get({ key: 'syncDoc' })).value;
                if (!raw) return null;
                const doc = JSON.parse(raw);
                const list = Object.values((doc.diary && doc.diary.entries) || {});
                const hit = list.find((e) => e && e.images && e.images.indexOf(${JSON.stringify(imageId)}) >= 0);
                return hit ? true : false;
            })()`,
            (v) => v === true, 45000);
        check('手机端收到了带图片的日记', phoneImage.ok, phoneImage.value);

        const phoneDownload = await evaluate(mobile, `(async () => {
            const raw = (await window.Capacitor.Plugins.Preferences.get({ key: 'syncDoc' })).value;
            window.MobileDiary.setDoc(JSON.parse(raw));
            const downloaded = await window.MobileDiary.prefetchImages();
            // 再取一次显示地址，能拿到就说明本地确实有这张图了
            const url = await new Promise((resolve) => {
                const img = document.createElement('img');
                img.onload = () => resolve(img.src);
                img.onerror = () => resolve('');
                const box = document.querySelector('#diaryList .diary-card-images img');
                setTimeout(() => resolve(box ? box.src : ''), 1500);
            });
            return { 本次新下载: downloaded, 能显示: Boolean(url), 图片地址: String(url).slice(0, 30) };
        })()`).catch((e) => ({ 错误: e.message }));
        // 同步时 setDoc 已经自动预取过了，所以这里通常是 0 张新下载，
        // 真正要确认的是图片在本地可用、能显示出来
        check('手机端能显示从电脑同步过来的图片', phoneDownload.能显示 === true, phoneDownload);

        // 云端应该有 media 子目录，且原图和缩略图各一份
        const mediaFiles = await listMedia();
        check('云端 media 目录里有图片', mediaFiles.length >= 1, mediaFiles);
        check('原图文件名就是内容哈希', mediaFiles.some((n) => n === imageId + '.b64'), mediaFiles);
        check('缩略图也一起上传了', mediaFiles.some((n) => n === imageId + '_t.b64'), mediaFiles);

        const 缩略图更小 = await evaluate(desktop, `(async () => {
            const fs = window.require('fs'), path = window.require('path');
            const { ipcRenderer } = window.require('electron');
            const dir = path.join(ipcRenderer.sendSync('get-data-dir'), 'media');
            const full = fs.statSync(path.join(dir, ${JSON.stringify(imageId)} + '.jpg')).size;
            const thumb = fs.statSync(path.join(dir, ${JSON.stringify(imageId)} + '_t.jpg')).size;
            return { 原图: full, 缩略图: thumb };
        })()`);
        check('缩略图明显小于原图', 缩略图更小.缩略图 < 缩略图更小.原图, 缩略图更小);

        // ---------- 云端文件检查 ----------
        console.log('\n云端文件');
        const client = WebDAV.create(Object.assign({ transport: WebDAV.createNodeTransport(require) }, CREDENTIALS));
        const files = await client.list();
        console.log('  ' + files.map((f) => `${f.name} (${(f.size / 1024).toFixed(1)}KB)`).join('\n  '));
        check('每端各自一个文件', files.length === 2, files.map((f) => f.name));

    } finally {
        children.forEach((c) => { try { c.kill(); } catch (e) {} });
        await wait(1500);
        restoreDesktop();
        console.log('\n清理云端测试目录…');
        await cleanCloud();
    }

    console.log(`\n${passed}/${passed + failed} 项通过`);
    process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('测试异常终止：', e); process.exit(1); });

