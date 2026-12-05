/**
 * 在电脑上运行手机端界面用于验证。窗口尺寸可通过环境变量切换，
 * 用来检查折叠屏展开（宽）与折叠（窄）两种布局。
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

const width = Number(process.env.TEST_WIDTH) || 412;
const height = Number(process.env.TEST_HEIGHT) || 900;

app.whenReady().then(() => {
    const win = new BrowserWindow({
        width: width,
        height: height,
        // 截图需要窗口处于可见状态，被别的窗口盖住就拿不到合成帧
        alwaysOnTop: true,
        show: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: false,
            // 预加载脚本要用 https / fs 来模拟原生插件，必须关掉沙箱
            sandbox: false,
            webSecurity: false
        }
    });
    win.loadFile(path.join(__dirname, '..', 'www', 'index.html'));

    // 测试脚本通过这个通道模拟折叠屏的展开与折叠
    ipcMain.handle('test:resize', async (event, nextWidth, nextHeight) => {
        const width = Math.round(nextWidth);
        const height = Math.round(nextHeight);

        // 窗口没显示出来时 Windows 不会真正应用尺寸，先确保它是可见的
        if (win.isMinimized()) win.restore();
        if (!win.isVisible()) win.show();
        win.setResizable(true);
        win.unmaximize();
        win.setBounds({ x: 60, y: 60, width: width, height: height });
        win.setContentSize(width, height);

        // 等一帧让渲染进程真正完成重排，再把实际值报回去
        await new Promise((resolve) => setTimeout(resolve, 250));
        const actual = win.getContentSize();
        console.log(`[test:resize] 请求 ${width}x${height}，实际 ${actual[0]}x${actual[1]}`);
        return { requested: [width, height], actual: actual };
    });
});

app.on('window-all-closed', () => app.quit());
