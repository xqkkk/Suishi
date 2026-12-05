# 三端统一发布

在 macOS 构建主机的项目目录运行（Windows / Linux 会明确报错，且不执行单端替代发布）：

```sh
python3 tools/release.py
```

这一入口使用根目录 `package.json` 的版本，依次完整构建 macOS、Android 和 Windows，再核对三端资源、原生源码、实际运行时、分发包内容和正式名称。Windows 完整包验证通过后，更新本机便携程序文件（主程序 `Suishi.exe`），并保留被替换的程序备份；新程序就位并校验通过后，根目录里改名前的 `Chronicle.exe` 移入系统废纸篓（可恢复），其余文件一个不动；用户数据不参与这一过程。

全部检查通过后，`releases/<版本>/<发布编号>/` 保存 Mac ZIP、Android APK、Windows 完整 ZIP 和 `manifest.json`。清单记录版本、文件大小、SHA-256、运行时和验证结果。最后原子更新 `releases/latest.json`，它只指向完整、已验证的版本集合。旧版本集合只留 `manifest.json` 作为历史清单，安装包在发布完成后移入废纸篓（见下段）。

应用名（2026-11-23 起）：中文“岁时”，英文 Suishi。对外使用 `Suishi.app`、`Suishi.exe`、`Suishi-Android-<版本>.apk` 和 `Suishi-Windows-<版本>-x64.zip`（ZIP 顶层文件夹 `Suishi`）；快照里的 Mac 包是 `Suishi-macOS-<版本>-<架构>.zip`。文件名一律用 ASCII 的 Suishi，显示名称按系统语言本地化：Mac 的访达、程序坞和权限弹窗在中文系统显示“岁时”、其他语言 Suishi；Android 启动器默认“岁时”、英文系统 Suishi；Windows 程序属性、任务管理器与启动项显示“岁时 Suishi”（版本号与版权仍是 Electron 运行时原值）。名称常量集中在 `tools/release_resources.py`。包标识、AppUserModelId、`package.json` 的 `name` 以及数据、同步文件名都不随改名变化。

不再生成 `Chronicle-*`、`我的日历-安卓版.apk`、`我的日历.exe` 或 `Windows同步更新.zip`。`latest.json` 更新后，发布工具把项目根目录里更早版本的 `Suishi-Android-<版本>.apk`、`Suishi-Windows-<版本>-x64.zip`，不高于本次版本的改名前安装包 `Chronicle-Android-*.apk`、`Chronicle-Windows-*-x64.zip`、`Chronicle-macOS-*.zip`，以及其他快照里的 Mac ZIP、APK 和 Windows ZIP（新旧名称都算）移入系统废纸篓（可在访达里恢复，从不永久删除）。当前或更高版本的新名称安装包、`Chronicle.app` 等文件夹、符号链接、各快照的 `manifest.json` 和用户备份都不动；`latest.json` 与清单哈希对不上时不清理快照。清理失败只在结果的 `oldDistributions`、`oldSnapshots` 里说明，不影响已完成的发布；发布失败时旧安装包原样保留。

Mac 构建只生成 `Suishi.app`，从不替换或删除现有的 `Chronicle.app`；改用新版时请手动退出旧应用、打开 `Suishi.app`，确认无误后再自行处理旧应用（两者包标识相同，“辅助功能”等授权按标识保留；系统设置“登录项”里若仍留有旧的 Chronicle，可手动移除）。

Windows 更新时将完整 ZIP 解压到新目录，先退出新旧程序，再运行包内“导入旧版数据”（选旧版 `Chronicle.exe` 或 `Suishi.exe` 所在目录都可以），检查后启动 `Suishi.exe` 并调整旧快捷方式。`快速启动.bat` 仍用于源码开发启动；`简单打包.bat` 转交统一发布入口，并在不支持的系统上说明 macOS 构建要求。

若任何步骤失败，正式 `latest.json` 不变。各端构建器可能已经更新某个本机程序或单独安装包，因此这不是对所有本机文件的一次原子替换；不能把半途生成的包视为完整新版本。日志和未完成快照保留以便排查。

如三个完整包已经构建完成，可运行 `python3 tools/release.py --adopt-built`，仍执行同样的完整门禁、Windows 本机刷新和版本快照。只检查现状可用 `python3 tools/release.py --verify-only`。直接执行 `python3 tools/verify-release.py` 也可得到详细只读核验报告。

`verify-release.py --distributions-only` 仅供 Windows 本机运行时刷新前检查完整分发包，不代表正式发布通过。只包含 `app.asar` 的资源包、旧版启动程序、缺少官方 Electron 或采集程序的 ZIP 均不能通过完整门禁。

发布流程不会上传到网络，不会远程替用户手机或 Windows 电脑安装，也不会重启正在运行的 Mac 应用。构建核验、模拟器测试和真实设备运行验证应分别记录。
