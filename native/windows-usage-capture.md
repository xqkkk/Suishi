# Windows 使用时间采集

`usage-capture-windows.exe` 是 Chronicle 自行实现的 Windows 10/11 x64 辅助进程，正式发行包置于 `resources/native/`。无服务、无自动提权、无 PowerShell、无额外运行时安装。

- `SetWinEventHook(EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT)` 接收应用切换事件，不注入应用进程。
- 隐藏的顶层系统消息窗口接收本用户会话的 WTS 锁屏/解锁/断开通知，以及睡眠/唤醒、`GUID_SESSION_DISPLAY_STATUS` 熄屏/亮屏通知。仅收到真实通知才标记显示状态；未知状态不猜测。
- 5 秒心跳读取 `GetLastInputInfo`，并刷新前台顶层窗口标题。无键鼠内容监听、无截图、无正文/控件树读取。标题开关关闭、锁屏、熄屏、睡眠或空闲时不读取标题。
- 只输出应用友好名称、可执行文件 basename 或 Store 应用标识；不输出完整安装路径、用户名或进程命令行。受系统保护的窗口可能没有可读标题或应用名称；断开的会话标记为未知。
- 输出为与 Mac 同协议的 JSONL。写管道放在独立线程，有界队列最多 256 项；拥堵退出，由主进程记录中断并退避重启。输入每行上限 4096 字节、最多 32 条待处理命令；父进程管道关闭后退出。
- 写盘/同步复用 `desktop-usage-store.js` 与 `usage-sync.js`。新设备 `win-*`，旧设备 ID 保持不变，记录包含 `platform: win32`。本地与坚果云文件按设备/日期隔离，不写入日记同步文档。

## 构建与校验

`python3 tools/build-windows-capture.py` 使用 LLVM-MinGW 20260922。工具链版本、官方下载 URL、归档 SHA-256、源码摘要与 EXE 摘要记录于 `usage-capture-windows.build.json`。通过 `CHRONICLE_WINDOWS_CXX` 可指定编译器。

`python3 tools/build-windows-capture.py --verify-only` 检查 EXE PE/x64 格式、摘要及源码对应关系。编译采用静态 C++ 运行库、ASLR、DEP、Control Flow Guard，仅引用 Windows 系统 DLL。依赖许可随包保存在 `windows-runtime-licenses/`。

`usage-capture-windows.exe --self-test` 在读取任何真实使用数据之前运行纯合成协议/状态自检，成功输出 `{"protocol":1,"platform":"win32","selfTest":true}` 并返回 0。

本轮在 macOS 上完成交叉编译、可移植 C++ 核心测试、JS 接口/存储/同步与设置界面测试；不等于 Windows 真机已验证。Windows 验收需实际检查应用切换、标题关闭、锁屏、熄屏、睡眠/唤醒、退出后无孤儿进程。

## 官方 API 依据

- https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook
- https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo
- https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindowtextw
- https://learn.microsoft.com/en-us/windows/win32/api/wtsapi32/nf-wtsapi32-wtsregistersessionnotification
- https://learn.microsoft.com/en-us/windows/win32/power/power-setting-guids
- https://github.com/mstorsjo/llvm-mingw/releases/tag/20260922
