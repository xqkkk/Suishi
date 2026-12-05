# 使用时间：存储与同步契约（v1）

此模块独立于日历/日记 `syncDoc`。不保存截图、键盘内容或应用正文。

## Node 存储

`require('../shared/desktop-usage-store').create(options)`：

- `dataDir`, `deviceId`（1–100 位英文/数字/下划线/连字符）必填。
- `deviceName`, `timeZone` 可选；时区默认本机 IANA 时区。
- `readOnly: true` 用作其它平台的云端缓存，不产生本机使用记录。
- `recordTitles` 默认 false，由产品明确传入用户设置。
- `idleThresholdSeconds` 默认 180；`flushIntervalMs` 默认 15000。
- `onError(error)` 用于后台持久化失败提示。

生命周期：`await init()`；采样 `await observe(sample)`；退出 `await close()`。

`sample` 接受 `{at, monotonicMs?, state, appName?, bundleId?, title?}`，时间单位毫秒。也兼容原生 `{timestamp, app:{name,bundleId}, idleSeconds, displayState, systemState, locked, windowTitle}`，按 sleep > locked > display-off > idle > active 推导状态。root 可先 `UsageModel.snapshotState` 后按隐私设置剥离应用/标题，再传显式 state。

`setOptions({recordTitles, idleThresholdSeconds})` 仅影响以后采集；不会删改历史。

`query({date:'YYYY-MM-DD', deviceId?})` 返回：

```js
{
  date, timeZone,
  devices: [{id, name, timeZone}],
  segments: [{id, deviceId, start, end, state, timeZone, appName?, bundleId?, title?, reason?, locked?, displayState?, systemState?}],
  summary: {activeMs, idleMs, totalMs, byState: {active, idle, locked, 'display-off', sleep, paused, unknown},
            apps: [{appName, bundleId, deviceId, durationMs}]}
}
```

日期指记录设备的本地日；明细保留绝对毫秒时间和设备时区。区间跨当地午夜切分，支持 DST。相同设备、相同状态重复区间的统计取并集；总时长不重复计数，但发生向后调时导致状态互相重叠时，原始区间仍保留，UI 不应强行抹去。

`locked`（boolean）、`displayState`（on/off/unknown）、`systemState`（awake/sleeping）保留原生观察，任一变化都会分段，即使主 state 仍为 locked，也能保留后续熄屏时间。主 state 仍互斥用于汇总，不因多个状态标记重复计时。旧记录缺少这些字段时保持缺失，不推断补齐。

`listDays()` 返回 `{date,deviceId,deviceName,timeZone,count,hash,uploadedHash,updatedAt,...}`。`exportData()` 返回完整 `{version:1, exportedAt, shards}`。`flush()` 是异步强制落盘。

本地 `<dataDir>/usage-v1/` 原子写入、文件权限 0600。最多缓存四个日文件；正常采样 O(1) 延长现有区间，应用/标题切换也不即时重写整日。15 秒批量落盘，sleep/paused 立即 flush，正常退出 close。异常断电最多损失最后一次 checkpoint 后约 15 秒未落盘观察，恢复至下次采样标为 unknown，不虚构 active。连续两次观察相隔 >30 秒而没有明确 sleep/paused 时也标 unknown。启动用 size/mtime 索引检查，只重新解析变动或未索引分片；损坏文件会报错并保留，不覆盖为“空”。

## 通用 WebDAV 同步

浏览器全局 `ChronicleUsageSync`；Node `require('../shared/usage-sync')`。浏览器须先加载 `webdav-client.js`、`usage-model.js`。

`create({store,getConfig,transport,onStatus,readOnly?})`：

- `getConfig()` 返回既有 `{enabled,baseUrl,folder,username,password}`，不在渲染器新增储存密码。
- `transport` 使用现有 WebDAV Node / Android 原生桥。
- `start()` 默认 10 秒后首轮，随后 5 分钟；失败指数退避至最多 1 小时。
- `stop()` 取消后续定时并立即让当前同步 generation 失效；不等待网络超时，只给已经发起的本地 I/O 最多 250ms 收尾。之后迟到的网络响应不会再写 store 或发串联请求；可以 `await stop()` 再 `store.close()`。正在等待的 `syncNow/ensureDay` 返回 `{status:'canceled'}`。未调用 start、以及 stop 后，显式 `syncNow()` 仍可用。
- `syncNow({date?,deviceId?})` 手动同步；默认读取今天，写入 dirty 的本机日分片（最多 12 个/轮，积压后 30 秒再续）。
- `ensureDay({date,deviceId?})` 按需下载指定日，返回 `{status:'ok',downloaded}` 或 `{status:'error',message}`。manifest 超过 5 分钟才重查。
- `remoteDays()` 返回云端 manifest 日期/设备列表，不触发下载。
- `getStatus()` 返回 `{status,message?,lastSyncedAt?,uploaded?,downloaded?,pending?}`；onStatus 不回传凭据。

推荐 UI：立即显示 `store.query` 缓存；后台 `ensureDay`，仅 downloaded > 0 时重新刷新。日期/设备列表由本机 `listDays` 与 `remoteDays` 合并。安卓缓存 adapter 只需实现 async `getSyncState/setSyncState/listDays/getShard/importShard/markUploaded` 和字段 `deviceId/deviceName/timeZone`，传 `readOnly:true`，不采集安卓使用信息。

远端：`<同步文件夹>/usage-v1/manifest-<deviceId>.json`；日分片在 `usage-v1/days/day-<deviceId>-YYYY-MM-DD.json`。manifest 包含设备名、当前时区和 `{date:{hash,count,updatedAt,timeZone}}`，历史日期优先使用该日时区。正常轮询只列根目录里的小 manifest，比对 ETag，有改变才读取；历史日文件仅 UI 请求时下载，不默认拉取全部历史。

上传先读取同名日分片并按区间 ID 合并，以 If-Match / If-None-Match 条件 PUT 防覆盖，412 重新读取合并。上传日文件后再发布 manifest；若中途断线，下次根据持久化 pendingManifest 补 manifest。上传哈希按同步目标隔离，切换账号/目录会重新上传日文件，不误用旧目标的“已上传”状态。每日分片和大响应上限 24 MiB，异常不会覆盖已有本地文件。云端文件不直接接受任意路径，日期/设备号/字段均校验。

## 验证

`node --test tools/usage-data.test.js` 使用临时目录与内存 WebDAV，不访问用户数据或真实云。

`node tools/usage-performance.js` 是 5000 个既有区间 + 8 小时/2 秒间隔的加速存储基准；不代表整机全天 CPU、原生采集、网络或实际电量消耗。
