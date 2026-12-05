# 岁时应用图标

`chronicle.svg` 是唯一设计源（文件名沿用改名前的 Chronicle，构建脚本按这个名字找它）。

设计是“纸墨朱印”：宣纸底、墨笔写的“岁”、右下一方朱砂印“时”，合起来就是“岁时”。两个字的轮廓取自随软件附带的霞鹜文楷 Bold（LXGW WenKai，SIL Open Font License 1.1，见 `vendor/fonts/lxgw-wenkai`），已转成路径，生成图标时不需要字体文件；版式和配色是本项目自己设计的，不含其他第三方图标或图片。来源记录见 `provenance.json`。

执行 `node tools/generate-icons.cjs` 生成三端资源。需要 Node.js 与 `sharp`；生成器优先使用本地模块，也支持 `CHRONICLE_SHARP` 指向已有模块。生成后运行 `python3 tools/test_icon_resources.py`。`preview.png` 是给人看的总览，不进安装包。

- Mac：`chronicle.icns`，圆角方形占画布 824/1024 并带投影（系统图标的标准留白）。构建时复制为 `Contents/Resources/calendar.icns`，沿用原有签名步骤。
- Windows：`chronicle.ico`，16、32、48、256 像素；同一图形放大到接近满幅、不带投影。纯 Python 工具只在官方 Electron 的现有图标资源槽中替换，所以每个尺寸的 PNG 不能超过槽位大小（生成器会先检查）；容量不足、结构异常或已有 Authenticode 签名时拒绝修改。发布门禁从已固定校验值的官方归档独立构造预期 EXE，与发行 EXE 的完整哈希比较。`icon.png` 是窗口和 Windows 托盘用的同款 1024 像素图。
- Android：mdpi 至 xxxhdpi 的旧式方形、圆形图标与自适应图标前景；自适应图标是“纯色纸底 + 前景”，字和印缩在画布正中直径 66dp 的安全圆内，任何桌面形状都不会裁到。发布门禁从实际 APK 解析资源映射，校验全部 15 张图像的像素及 adaptive/manifest 引用。启动画面 `drawable*/splash.png`（11 张，纸底、字和印居中）也由生成器产出；启动主题的底色用同一个纸色。
- 小尺寸：出图后印的边长不到 17 像素时，印里的“时”看不清，自动换成一方不刻字的红印，并把字和印整体放大一点。

菜单栏图标（`styles/trayTemplate.png`）和安卓通知小图标（`ic_stat_chronicle.xml`）是单色的功能图标，不随这里生成。

`generated.json` 固定源图、生成器及全部输出的 SHA-256。任一文件失配时，构建及发布门禁失败；修改源图或生成器后须重新生成。
