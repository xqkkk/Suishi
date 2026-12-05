# 账号用量记录契约

本机 `account` 的旧余量快照字段 `remainingBytes/requiredBytes/capturedAt/observedAt/source/serverTimeKnown/limitBytes` 保留；`source` 仍为 `server-403`、`manual` 或 null。增加：`planTentative/planSource/planObservedAt`；`nextResetDate/resetSource/resetObservedAt`；`uploadUsed/downloadUsed/uploadLimit/downloadLimit` 各自的 `Bytes/Source/ObservedAt`；`uploadUsedResetDate/downloadUsedResetDate/remainingResetDate`。金额为非负安全整数字节或 null；日期为有效 `YYYY-MM-DD` 或 null；新增来源为 `manual-account`、`user-tentative` 或 null；时间为毫秒或 null。

`calibrateTraffic({endpoint,username,account:patch})` 和 JS `calibrate` 都是 partial patch：缺字段完全保留，显式 null 清空该值并记录对应来源/时间。先应用 `nextResetDate`，然后把本次实际修改的 used/remaining 绑定到当时已知日期。只改套餐、日期、used 或 limit 绝不能改旧余量的数值、来源、capturedAt、observedAt 或日期绑定。`plan` 或 `planTentative` 变化才更新套餐来源/时间；未确认套餐默认 tentative，标 `user-tentative`。只有显式修改 `remainingBytes` 才记录新的 manual 余量快照。新的 403 余量同样绑定当前已知日期。UI 只提交用户实际修改的字段，不回传所有预填值。

Native 与前台记录合并时按余量、套餐、日期、四个金额各自的 ObservedAt 分组择新，不能用 plan-only 的较新时间替换整 account。即使一侧本机传输 totals 不可用，另一侧有效账号记录仍须保留。到达已记录日期或 used/remaining 绑定了旧日期时，界面保留旧快照、注明可能过期/当前未知；绝不自动置零、滚下一月或按 30 天/图片 anchor 推算。仅有日期不能声称准确清零时刻已发生。

免费版上传 1 GB/月、下载 3 GB/月为官方参考，不自动变成精确 byte limit 或据余量反算精确 used。本周期已用量、精确上限和下次日期未提供时为未知。本机记录不进入业务同步文档、不上传云端。依据：[官方流量/清零说明](https://help.jianguoyun.com/?p=29)、[账户信息入口](https://help.jianguoyun.com/?p=32)。

`displaySnapshot` 单独保存账户截图的舍入显示值：严格 11 键为 `source:'account-screenshot'`、非负安全整数毫秒 `observedAt`、有效 `observedDate`、六个原样容量字符串 `uploadUsed/uploadLimit/uploadRemaining/downloadUsed/downloadLimit/downloadRemaining`、整数 `resetInDays`（0–366）、有效 `estimatedResetDate`。字符串最多 40 字符且只允许 1–12 位数字、可选 1–12 位小数、可选空格和 B/KB/MB/GB/TB 单位；不接受个人信息或其他键。预计日期必须是 observedDate 加 resetInDays 的日历估算，但绝不写入确切 nextResetDate。UI 标明截图四舍五入、预计日期与时刻待确认；精确用量未填时才展示原字符串，并展示截图下载余量。

只有显式提供 displaySnapshot 才替换该组，显式 null 清空。独立 `displaySnapshotObservedAt` 用于合并/清空：非 null 恒等于对象 observedAt，清空时取校准时刻。此组独立择新，绝不改服务器 remainingBytes（如 3277）、其原来源/时间、任何 exactBytes 或确切清零日期。
