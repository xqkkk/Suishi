# 上传流量的口径

设置里的三组数字分别表示：

- **账号上传额度**：套餐未确认时只列官方参考。免费版官方标称上传 1 GB/月；专业版和高级版在正常使用时流量无限制。精确剩余量来自服务器已明确的流量不足响应，或用户按照账户信息手动校准，必须同时显示来源与时间。它不是当前余额的推算。
- **Chronicle 本机成功上传量**：从本机启用统计起，完整收到 HTTP 2xx 响应的 PUT 正文字节。包含日历、日记、待办、备忘录、使用时间、附件和可用的后台上传路径。重复成功 PUT 再次计入实际传输。非 PUT、失败、412、已存在而跳过的图片及响应丢失不计入，因此这是已确认的下限，不是账号的历史总已用。
- **图片专项预算**：原有 800 MB 应用预算，使用自定的 30 天周期。它不是坚果云账号上限或官方账期。

官方依据：[套餐说明](https://www.jianguoyun.com/s/pricing)、[查看账户流量与空间](https://help.jianguoyun.com/?p=32)。WebDAV 存储空间 quota 不能当作月上传流量余额；本功能不通过该属性推算流量。

## 本机存储与三端接线

`shared/sync-traffic.js` 提供纯统计、scope、字节测量与串行 store。scope 为 SHA-256：规范化 WebDAV 根地址、换行、去两端空白但保留大小写的用户名。根地址包含协议、主机、非默认端口及基础路径，去掉查询、片段、userinfo 和尾部斜杠；密码与业务子目录不参与 scope。同一账号的 calendar/memos/usage/media 汇总，账号或服务端改变则隔离。

每个 scope 保存一个 `sync-traffic-v1/<hash>.json`，只含版本、scope hash、统计开始/更新时间、累计 `totals`、最多 400 个 UTC 日桶、分类计数、账号校准快照与低估提示。不保存用户名、密码、地址、文件名、文档正文，也不放进 syncDoc 或上传到云端。日桶截断不改变自启用累计量。

桌面主进程 `shared/desktop-sync-traffic.js` 是前台/后台共用的唯一写入者，通过临时文件、fsync 和 rename 保存。renderer 通过 `traffic-read/record/quota/calibrate` 调用。Android 网络统计由 Native 管理，JS 向网络桥传 `trafficEndpoint/trafficUsername/trafficSource`；返回 `trafficRecorded:true` 表示 Native 负责统计，JS 跳过以免双计。设置读取 `CalendarWidget.readTrafficReport` 与 `calibrateTraffic`。无 Native 桥的浏览器回退只统计前台，界面明确说明覆盖范围。

读到截断/非法统计文件时保留原文件，不造历史零值。统计失败不反转业务同步成功，低估提示在后续成功持久化时继续保留。账号切换清空上个账号的未保存校准草稿；迟到读取不覆盖新 scope。

## 隔离验证

`tools/sync-traffic.test.js` 验证 scope、并发/重启、400 日边界、失败/损坏恢复、官方已确认 403 格式、计数独立、Node/fetch/Capacitor 响应完整性和 Native 防重复标记。`tools/sync-traffic-ui.test.cjs` 使用真实共享 UI 与合成 Native 桥，全部网络拦截，验证账号切换、迟到读取、校准失败与小屏/大字控件。

本轮 JS 证据位于 `.mac-build/traffic-20261009/`。合成 Native 桥证明 UI/接线行为，不作为 Android 实际后台网络验证；后者由独立原生测试确认。
