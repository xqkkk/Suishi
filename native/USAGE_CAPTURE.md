# Mac 使用时间采集

`usage-capture.mm` 是独立编写的 AppKit/CoreGraphics/Accessibility 采集程序，由 Electron 主进程通过 `shared/desktop-usage-capture.js` 管理。没有浏览器服务、截图、键盘内容采集或独立数据库。

## 接口与边界

- `startMacUsageCapture({ helperPath, powerMonitor, captureTitles, idleThreshold, onSample, onStatus })`。
- 返回 `configure({captureTitles, idleThreshold})`、`requestTitlePermission()`、`stop(): Promise<void>`。
- `onSample`：`timestamp`（UTC 毫秒）、`monotonicMs`（适配器统一的单调时钟）、`reason`、`app:{name,bundleId,pid}`、`idleSeconds`、`displayState:on/off/unknown`、`systemState:awake/sleeping`、`locked`、`lockStateKnown`、`titlePermission`，以及可选 `windowTitle`。
- `onStatus`：`state:starting/running/error/interrupted/stopped`、`titlePermission:granted/denied/not-requested`、`captureTitles`。`interrupted` 含时间，存储端应结束已知区间，不能将重启间隔算作使用。
- 原生程序只输出 JSONL。输入命令：`configure`、`request-title-permission`、`sample`、`stop`。stdin 关闭会退出，避免遗留采集进程。
- 2 秒低成本采样（允许 150ms timer tolerance），应用切换立即通知。窗口标题最多每 5 秒读取一次，应用切换时立即读取，AX 请求超时 150ms。
- `idleSeconds` 仅表示没有键鼠输入，不表示熄屏。屏幕电源状态优先用公开的 CoreGraphics 显示状态接口，IOKit 为尽力回退；不能识别时保留上一次的值（启动时为 `unknown`）。**每次采样都重新查询**（2.46.1）：实测这个后台采集程序收不到 NSWorkspace 的显示睡眠/唤醒通知，只在启动时查一次会让状态一直停在启动那一刻——熄屏时启动就整天记成“熄屏”。通知仍保留，收到时立即更新。
- 存储端判定状态时，熄屏读数若与“近一分钟内有键鼠输入”矛盾，按亮屏处理（`usage-model.js` 的 `snapshotState`），作为采集读数陈旧时的后备。
- 锁屏由 Electron `powerMonitor` 的初始状态和 `lock-screen/unlock-screen` 事件确定；不把切换用户等同于锁屏。系统睡眠/唤醒同时有 Electron 和 NSWorkspace 事件。
- 标题记录由产品显式配置；采集器本身默认关闭，不会在配置时请求权限。只有用户点击授权按钮调用 `requestTitlePermission()` 才请求辅助功能权限。拒绝标题权限时仍记录应用及使用状态。标题在空闲、锁屏、熄屏和系统睡眠期间不读取或输出。
- 主程序应先等待 `stop()`，再落盘并退出。崩溃或强制结束后的缺口由存储模型标为未记录，不补猜。

## 参考来源与许可

2026-10-04 查阅了下列代码与许可证，用于理解分段采集、空闲/睡眠的区别和权限边界；本模块没有复制、修改或分发这些项目的实现文件。只读参考副本位于开发缓存 `.mac-build/usage-source-reference/`，不进入发行资源。

1. [Tockler](https://github.com/MayGo/tockler)，查阅提交 `96b6d49e5dde127a2ca62aa931284a5a38c145a8` 的 `electron/src/background/watchStates/watchForIdleState.ts` 与 `watchForIdleState.utils.ts`。项目 [LICENCE.txt](https://github.com/MayGo/tockler/blob/master/LICENCE.txt) 为 GPL-2.0；参考其空闲判断与睡眠停止采样的产品语义。
2. [ActivityWatch aw-watcher-window](https://github.com/ActivityWatch/aw-watcher-window)，查阅提交 `23d13b27374761c3c5b77edd38c5aeb5abbfb052` 的 `aw_watcher_window/macos.swift`；[LICENSE.txt](https://github.com/ActivityWatch/aw-watcher-window/blob/master/LICENSE.txt) 为 MPL-2.0。参考前台应用和可选窗口标题的区分及 AX 类型检查需求。
3. [ActivityWatch aw-watcher-afk](https://github.com/ActivityWatch/aw-watcher-afk)，查阅提交 `5aaab7429f7d6cc1604e3e23188dcc356d5b818c` 的 `aw_watcher_afk/macos.py`；[LICENSE.txt](https://github.com/ActivityWatch/aw-watcher-afk/blob/master/LICENSE.txt) 为 MPL-2.0。参考键鼠空闲与锁屏独立记录；本实现没有使用其私有 `CGSSessionScreenIsLocked` 字典键。

公开 API 依据：Apple SDK 的 `NSWorkspace.h`（前台应用/显示睡眠/系统睡眠通知）、`CGDisplayConfiguration.h`（`CGDisplayIsActive`/`CGDisplayIsAsleep`）、`CGEventSource.h`（空闲秒数）、Accessibility AX 接口；[Electron powerMonitor 文档](https://www.electronjs.org/docs/latest/api/power-monitor)。

## 验证

`tools/desktop-usage-capture.test.js` 覆盖状态分离、显式权限请求、禁用标题、UTF-8 分块解析、结束最后一段与监听器清理。本机只读测试不触发锁屏、熄屏或休眠，不记录窗口标题，不写生产数据。`.mac-build/usage-native-smoke.json` 留存仅含数量和资源开销的观察结果。实际资源占用受系统与前台程序影响，不用短时结果保证长期上限。
