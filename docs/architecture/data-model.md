# FPS 点球训练器 · 数据模型 v0

依据 [`../requirements/index.md`](../requirements/index.md)（单模式点球、命中即刷新、60 秒、本地持久化）。本文是**实现契约**，字段名即代码字段名。

## 1. 实体总览

```mermaid
erDiagram
  SETTINGS ||--o{ ROUND : "snapshot 进局记录"
  ROUND ||--|{ HIT : "内嵌 hits[]"
  ROUND }o--|| PARAMS : "内嵌 params"
  ROUND }o--|| CANVAS : "内嵌 canvas"
```

四个实体，两个内嵌（`params`、`canvas`）——它们只属于一局，不独立查询，不单独建表。

| 实体 | 数量级 | 存储 |
|---|---|---|
| `Settings` | 1 条 | 单键 |
| `Round` | ≤ 200 条（封顶） | 逐条键 + 旧数组兼容读 |
| `Hit` | 每局 ~40–120 条 | 内嵌于 Round |
| `TargetSpec` | 每局 1–8 种 | 内嵌于 `Round.spawner.targets` |
| `Meta` | 1 条 | 单键 |

## 2. 类型定义（契约）

 ```ts
// 训练模式；v0 只有一种，字段为将来扩展预留
type Mode = "balls";

interface Settings {
  schemaVersion: 1;
  sensitivity: number;      // 0.05 – 5.00，步进 0.01
  dpi: number;              // 100 – 32000，整数
  yawPerCountDeg: number;   // 0.07（Valorant 档）/ 0.022（CS 档）
  invertY: boolean;
  calibration: Calibration | null; // 实测 pxPer360（runtime-model §2），null = 未校准
  crosshairId: string;      // → CrosshairPreset（runtime-model.md §1）
  crosshairScale?: number;
  preferences?: Preferences; // 完整定义见 src/model/types.ts；音乐/录制字段见 §3.1
  hitSoundPackId: string;   // → HitSoundPack（§6）
  hitFxId: string;          // → HitFx（§7）
  voicePackId: string | null; // → VoicePack（§5），null = 关闭
  audio: {
    masterVolume: number;   // 0 – 1
    hitVolume: number;      // 0 – 1，命中音量（界面 0–100% 线性缩放）；短时增强与命中音效包采用不同增益规则，见运行时模型 §6
    muted: boolean;         // 总静音
    hitMuted: boolean;      // 只关命中音
    musicMuted: boolean;    // 只关背景音乐
  };
  logSampleHz: 0 | 60 | 120;        // 0 = 不记录；新默认 120，旧显式 0/60/120 保留
}

interface RoundParams {
  durationSec: number;   // 训练设置 10–300 整数；Round 快照可为 1–900 整数（非 fixed 取整曲向上取整秒）
  radiusPx: number;      // 2 – 40，整数（训练设置校验、migrateTraining 夹取；默认与预设不变）
  areaW: number;         // 0.2 – 1.0，生成区域宽占画布比例
  areaH: number;         // 0.2 – 1.0
  refreshDelayMs: number;// 0 – 300，整数
  preset: "custom" | "casual" | "standard" | "competitive";
}

interface Hit {
  x: number;   // 0 – 1，相对画布宽度
  y: number;   // 0 – 1，相对画布高度
  rt: number;  // ms，目标出现 → 命中，整数
  beatOffsetMs?: number; // 跟拍命中时相对目标拍的有符号偏差，负早正晚
  targetId?: string;      // 运行时实例 id，与行为日志对齐
  targetSpecId?: string;  // 命中靶点属性 → TargetSpec.id
  tMs?: number;           // 局内时间戳，重放/热图排序用
}

interface Round {
  id: string;            // `${epochMs}-${4位随机base36}`，例 "1765475400000-1a2b"
  schemaVersion: 1;
  runId?: string;        // 连续训练共享运行标识；旧记录缺失
  mode: Mode;
  startedAt: string;     // 实际开局墙钟：倒计时结束进入 playing 的首帧；暂停/恢复不变，重开本局重取
  durationMs: number;    // 实际测得单局时长；非 fixed 音乐策略的轮次目标为精确整曲时长（可与 params 取整秒不同）
  params: RoundParams;
  canvas: { w: number; h: number; dpr: number };
  input: { sensitivity: number; dpi: number; yawPerCountDeg: number };  // 开局瞬间的快照
  calibration: Calibration | null;  // 开局时的实测映射，统计页据此判断可比性
  seed: number;          // 生成策略与重放共用的 PRNG 种子
  crosshairId: string;   // 本局使用的准星预设
  spawner: SpawnerConfig; // 内嵌快照，不引用可变预设
  hitSoundPackId: string;
  hitFxId: string;
  logId: string | null;  // IndexedDB.logs 的键；null = 关闭采样、写入失败或旧局无日志
  clicks: number;        // 总点击数（含空枪）
  misses?: number | null;// 到期漏球；旧局缺失时可能无法还原，null = 未知
  hits: Hit[];           // 按时间顺序
}

/** 靶点属性，内嵌在 Round.spawner.targets；完整语义见 runtime-model.md §4.1 */
interface TargetSpec {
  id: string;
  name: string;
  weight: number;                // > 0
  radiusPx: number;              // 2 – 200，覆盖 RoundParams.radiusPx
  sizeCurve?: { fromPx: number; toPx: number; overMs: number; easing: "linear" | "easeOut" }; // fromPx 2–400，toPx 1–400
  lifetimeMs: number | null;     // null = 直到命中
  countsAsMiss: boolean;
  armedMs: number;               // 出现后不可命中的保护期
  motion:
    | { kind: "static" }
    | { kind: "linear"; vxPxPerSec: number; vyPxPerSec: number; bounce: boolean }
    | { kind: "sine"; axis: "x" | "y"; amplitudePx: number; periodMs: number }
    | { kind: "path"; points: { x: number; y: number }[]; speedPxPerSec: number; loop: boolean };
  hitsRequired: number;          // 1 = 一击；>1 = 多段靶
  scoreWeight: number;
  visualId: string | null;
  spawnFxId: string | null;
  hitFxId: string | null;        // 覆盖全局
  hitSoundPackId: string | null; // 覆盖全局
}

interface Meta {
  schemaVersion: 1;
  installedAt: string;
  appVersion: string;    // 如 "0.1.0"
}
```

## 3. 存储布局

单机浏览器，元数据与二进制分开存放：

`localStorage`（元数据，KB 级）：

| 键 | 值 |
|---|---|
| `aim:v0:settings` | `Settings` |
| `aim:v0:training` | `RoundParams`（上次训练参数，Setup 与 Home 共用） |
| `aim:v0:rounds` | 旧版 `Round[]`，只读兼容；不再写入 |
| `aim:v0:rounds:<id>` | `{ order: number, value: Round }`；同 id 覆盖旧数组同名项，逻辑上封顶 200 条 |
| `aim:v0:meta` | `Meta` |
| `aim:v0:crosshairs` | 旧版 `CrosshairPreset[]`，只读兼容 |
| `aim:v0:crosshairs:<id>` | `{ order: number, value: CrosshairPreset }` |
| `aim:v0:spawners` | 旧版 `SpawnerConfig[]`，只读兼容 |
| `aim:v0:spawners:<id>` | `{ order: number, value: SpawnerConfig }` |
| `aim:v0:hitfx` | 旧版 `HitFx[]`，只读兼容 |
| `aim:v0:hitfx:<id>` | `{ order: number, value: HitFx }` |
| `aim:v0:hitsounds` | 旧版 `HitSoundPack[]`，只读兼容 |
| `aim:v0:hitsounds:<id>` | `{ order: number, value: HitSoundPack }`（素材本体在 IndexedDB `assets`，元数据不单独存） |
| `aim:v0:voicepacks` | `VoicePack[]`（预留，未实装） |
| `aim:v0:local-script` | `LocalScriptRecord`（schemaVersion=1/name/source/bytes/hash/consentedAt）；需用户明确同意，不进入导出配置或日志 |

`IndexedDB`（二进制，见 [`runtime-model.md`](runtime-model.md)）：

| store | 键 | 值 |
|---|---|---|
| `assets` | `assetId` | `Blob`（wav/mp3/ogg、准星精灵） |
| `logs` | `roundId` | `ArrayBuffer`（RoundLog V2，列连续小端；V1 只读兼容），保留最近 50 局 |

理由：≤ 200 局 × ~3 KB ≈ 600 KB，远小于 5 MB 配额；同步读写，无异步状态机。

**训练录像不落库**：`recordTraining` 开启后生成的录像只是当前结算页内存中的临时 `Blob` 与 object URL，不写入 localStorage、IndexedDB（无新增 store/键）或 `Round` schema；结果页只消费展示模型 `ResultRecording`（`fileName`、`sizeLabel`、`durationLabel`、可选 `notice`），不保存字节。刷新、开始下一局、退出或 `pagehide` 后 Blob URL 被 revoke，录像不保留，须在结算页手动下载。

已实装的集合键统一为「集合键 + `:` + id」（`voicepacks` 仍为预留数组）。每条记录为 `{ order: number, value: T }`；`order` 由存储层生成，仅供稳定排序与淘汰，调用方只依赖 `list()`，不依赖数值方向或 `localStorage` 键枚举顺序。

旧数组键只参与读取合并：同 id 的逐条 `value` 覆盖旧数组项；删除或淘汰**旧数组来源**的 id 时写入 JSON `null` 墓碑，避免旧数组项重新出现。清空历史删除旧 `aim:v0:rounds` 键及所有 `aim:v0:rounds:` 前缀键。

容量上限：写入新局时若超过 200 条，按 `list()` 定义的顺序淘汰最旧一端；旧数组来源的 id 用 JSON `null` 墓碑删除，`durationMs` 未完成的局不写入。

> // 逐条键 + 旧数组只读兼容；封顶 200。升级信号：需要分页/超过 5 MB/多设备同步时换 IndexedDB（`rounds` 表 + `startedAt` 索引）。

### 3.1 M18 曲目与拍谱（共享契约）

[共享类型](../../src/model/types.ts)定义 `MusicRef`、`MusicTrack`、`MusicLibrary`、`MusicTimebase`、`BeatMap` 和 `RhythmSnapshot`。[纯校验](../../src/model/music-library.ts)只判断引用和数据是否合法，不访问磁盘或改变已保存的配置。服务接入时另验原始媒体；合法摘要不能证明文件可解码。`MusicTrack.format` 为 `mp3 | wav | ogg | m4a`；`GET /tracks/:id/audio` 对应 MIME 为 `audio/mpeg`、`audio/wav`、`audio/ogg`、`audio/mp4`；曲库原文件为 `source.<format>`（含 `source.m4a`）。

现有 `Settings.preferences` 使用 `musicId`、`musicName`、`musicVolume`（0–1）表示背景选择；`mode` 为 `afterHit | interval | music`，`beatStep` 为 1–8，`leadMs` 为 0（自动）或 1–2000（手动）。自动提前量只取 80–3000 ms 的有效反应时间，均值再钳制到 80–1000 ms；手动值原样使用。继续复用字段，不把播放器、路径或文件字节放入设置。

移动轨迹也属于 `preferences`：`trail` 为开关，`trailMode` 为 `hit | length | time`（每次命中重起笔 / 固定累计路径 / 固定局内时长），`trailLengthPx` 为 1–10000 整数，`trailLengthMs` 为 50–5000 整数；两项始终校验，未启用的策略也不能保存非法值。

进行条件与音乐循环也属于 `preferences`，互相独立：`durationMode` 为 `fixed`（使用 `training.durationSec` 10–300 秒，默认 60）或 `track`（使用当前曲目完整时长，`Round.durationMs` 精确 ms、`Round.params.durationSec = ceil(ms/1000)` 1–900，`validateRound` 接受 1–900）；`rounds` 为 1–999 正整数或 `null`（手动退出）；`musicRepeat` 为 `single` 或 `list`（列表逐轮切换）。旧 `playPolicy/playRounds` 在读取/导入时迁移：`fixed→fixed/1/single`、`rounds→track/playRounds/single`、`endless-single→track/null/single`、`endless-list→track/null/list`，不覆盖已设值。`track` 或 `list` 要求已保存音乐 `musicId` 非空；`fixed + null + single` 可在无音乐时无限训练。

脚本字段也属于 `preferences`：`spawnScript: string | null`（`null`=内置默认无 Lua；内置精确文件名 `uniform.lua`/`center.lua`/`circle.lua`/`x.lua`/`y.lua`/`distance.lua`，或本地 `.lua` 文件名，本地名不得与内置同名/大小写冲突）与 `spawnParams: Record<string, unknown>`（纯 JSON，最大 16 KiB、深度 8、节点 4096）。旧 `position/positionRadiusPx/positionThresholdPx` 迁移：`uniform` 保持 `spawnScript:null`；`center/circle/x/y/distance` 映射到 `*.lua` 并把 `positionRadiusPx`/`positionThresholdPx` 移入 `spawnParams.radiusPx`/`thresholdPx`。旧 `SpawnerConfig.placement` 字段仍保留用于回退与历史快照。用户本地脚本源码单独保存在 `aim:v0:local-script`（`LocalScriptRecord`：`name, source, bytes, hash, consentedAt`），需明确同意，不进入导出配置、日志或设置对象。

录制训练开关也属于 `preferences`：`recordTraining: boolean`，默认 `false`；由「更多设置 → 数据与关于」的草稿、保存与恢复默认单独拥有，与其他分区互不覆盖。`defaultPreferences()` 与偏好迁移对缺失字段补 `false`，`validateSettings` 拒绝非布尔值。它不改变任何 `Round` 字段；录像 Blob 的临时性见 §3。

`preferences.echoBoostDb`（0–12 整数，默认 6）与 `echoBoostMs`（50–400 整数，默认 150）保留 v0 存储键名；基础界面不再直接显示这两项，在配置文件 JSON 的 `feedback.boostDb/boostMs` 调整。读入历史设置或导入配置时移除废弃的 `echoStrategy`，不丢已有参数；不改写旧日志。配置文件 v2 结构与可选行为字段（`training.preset/areaW/areaH/refreshDelayMs`、`spawn.mode/intervalMs/beatStep/leadMs/aliveMode`）见[训练核心 §2](training-core.md)及 requirements §4；导入预览不落库，应用时只提交草稿相对创建时改过的字段。

| 数据 | 归属与最小字段 | 约束 |
|---|---|---|
| 曲目引用 | 浏览器配置 `musicId` | 空串为未选；一期 `music_<UUID>` 读原来源 IndexedDB；二期 `library:<64 位小写十六进制 SHA-256>` 读本机库。`musicName` 仅为显示快照，不以文件名回退匹配。 |
| 曲目摘要 | 本机 `meta.json`：`id, displayName, format, sizeBytes, durationMs, importedAt` | `id` 只含哈希，`format` 为 `mp3 \| wav \| ogg \| m4a`（`m4a` 须为单一 AAC 音轨的 MP4/M4A 容器），`importedAt` 为带毫秒的 UTC ISO 字符串，非空显示名至多 512 个 UTF-16 码元。以实际内容为准，大小、时长及目录见 [技术选型 §1.1](tech-stack.md)。 |
| 曲库列表 | `MusicLibrary`：`location, tracks[]` | `location` 只用于展示。每首摘要附 `analysis`：`null` 待分析，或 `analyzerVersion` 与 `status`（`rhythm` 可跟拍、`background` 仅配乐）。状态从有效缓存派生，不回写 `meta.json`。 |
| 拍谱 | `beats-v1.json`：`schemaVersion: 1, trackId, analyzerVersion, timebase, segments[]` | `timebase` 为 `origin: "pcm-start"`、`sampleRate`（Hz）、`frames`（单遍帧数）。时间以可播放 PCM 第 0 帧为原点；浏览器复用前对照实际缓冲，不猜固定 MP3 偏移。 |
| 拍谱段 | `startMs, endMs, bpm, anchorIndex, beats[]`；每拍 `index, timeMs, strength, confidence` | 段有序不重叠，拍号为非负整数、段内严格递增，允许跳号；时间有限、严格递增且在 `[startMs,endMs)` 内。以 `(index − anchorIndex) mod beatStep = 0` 选拍，不以数组位置取模。强度和置信度按版本归一到 0–1，不等于实验门限。 |
| 对局快照 | `RhythmSnapshot`：`trackId, displayName, analyzerVersion, targetsShown, windowMs` | 阶段 5 随迁移、校验和回读一起接入可选 `Round.rhythm`，仅节奏局写入。策略、抽拍步长与初始提前量复用 `spawner.timing`。`targetsShown` 只统计真正显示过的靶。每次命中沿用 `Hit.beatOffsetMs`。曲库删除或缓存重建不改变历史。 |

- 旧拍谱、算法参数或解码基准不符时，缓存失效，音乐仍可播放。无拍的合法结果用空 `segments`，区别于未分析、失败或取消。`beatStep`、用户提前量、设备偏移不参与单曲缓存键。
- 运行时的整局展开时间表不再随新局写入 `localStorage`；在组局时生成独立持久化快照，不修改会话对象。既有 `timing.beatsMs` 仍可读取，不能当作二期严格跟拍谱。逐靶诊断事件随可选行为日志保留，禁用日志也能计算核心指标。
- 配置 JSON 仅导出选择引用，不导出曲库、凭据和绝对路径。导入后重新检查引用是否可解析；不自动访问配置提供的 URL 或路径。旧局缺字段不推断曲名、目标数量或偏差；未知节奏指标显示 `—`。
- 二期合拍率 = `|beatOffsetMs| ≤ windowMs` 的命中数 ÷ `targetsShown`。无已显示靶或记录不完整时为 `—`；有靶而零命中为 `0%`。早晚中位数与绝对偏差 P90 仅取有偏差记录的命中。一次命中、空枪、漏球的空间统计仍按 §4。实现见 [rhythm.ts](../../src/model/rhythm.ts)：`windowMs` 目前固定 80 ms 并随快照保存，因此旧局永远按当时口径解读；这些派生量不入库。

### 3.2 命中音诊断字段（`RoundLog.events[hit].meta`）

`attachHitDiagnostics` 把混音和上下文快照附到命中事件 `meta`，随日志 JSON 往返。旧 `audio:"echo"`、片段能量、选拍与时间字段只读兼容，不再采集。

| 字段 | 单位 / 类型 | 写入方 | 含义 |
|---|---|---|---|
| `audio` | `boost` / `pack` / `click` / `silent` | 路由 | 增强、音效包、合成音或静音 |
| `gain` / `reason` | 线性增益 / 字符串 | 路由 | 实际目标增益；静音记录原因 |
| `boost` / `boostDb` | 倍数 / dB | 增强 | 实际倍数（两位小数）与请求分贝 |
| `durationMs` / `boostClipped` | ms / 0 或 1 | 增强 | 包络总时长与是否触及增益保护 |
| `syncDriftMs` | ms | 上下文 | 保持音源时 `((currentTime − started) × 1000 − elapsedMs)`；重启/换局/清理为 0 |
| `syncRestarts` | 整数 | 上下文 | 本局音源启动/重对齐次数；新局、回跳或清理归零 |
| `musicGain` | 线性增益 | 路由 | 命中瞬间音乐通道实际增益 `channelGain`（无源或上下文非 running 为 0） |
| `masterVolume` / `musicVolume` / `hitVolume` | 0–1 线性 | 路由 | 命中瞬间 `Settings.audio` / `preferences.musicVolume` 快照 |
| `muted` / `hitMuted` / `musicMuted` | 0 \| 1 | 路由 | 命中瞬间三个静音开关 |
| `contextState` | 字符串 | 上下文 | AudioContext 状态：`none` / `running` / `suspended` / `closed` 等 |
| `sampleRate` | Hz | 上下文 | 上下文采样率；无上下文为 0 |
| `baseLatencyMs` / `outputLatencyMs` | ms | 上下文 | `baseLatency` / `outputLatency × 1000`；不可用为 0 |
| `hasSource` | 0 \| 1 | 上下文 | 命中瞬间音乐音源是否存在 |
| `packId` / `sampleIndex` | 字符串 / 整数 | 路由 | 仅 pack/click：音效包 id 与 0 起始样本序号（click 的 `sampleIndex` 为 0） |

舍入与缺省：`boost`、`baseLatencyMs` / `outputLatencyMs` 保留 2 位小数；`syncDriftMs` 保留 1 位小数；`gain` / `boostDb` / `durationMs` / 音量与各诊断字段保持原始数值。`boostClipped` 仅短时增强成功时写入；短时增强静音只含 `audio/gain/reason` 及全路由诊断。`HitContextDiagnostics` 的可选字段缺失时不写入；当前 `TrainingMusic.contextDiagnostics` 始终提供 `syncDriftMs` / `syncRestarts`（无上下文或未同步时为 0），因此正常命中日志两项都存在；`hasSource` / `contextState` 仍区分无音乐上下文。历史日志里的回声字段只读兼容，缺字段不补算、不推断。

### 3.3 行为日志 V2 与导出（`.aimlog`）

`IndexedDB.logs` 与导出 `.aimlog` 共用同一编码，完整位布局与列定义见[训练核心 §4](training-core.md)；以下为应用侧落地约束：

- **文件**：`AIML` + `u16` 版本 2 + `u32` UTF-8 JSON 头长；头、准星列、靶点列、事件依次连续，小端无填充。准星列按列连续（`tUs:u32[n]`、`x:f32[n]`、`y:f32[n]`、`flags:u8[n]`，13 B/点）；靶点列按列连续（`targetId/spawnUs/endUs:u32[m]`、`x/y/radiusPx:f32[m]`、`specId:u16[m]`、`endReason:u8[m]`，27 B/行）。事件为 UTF-8 JSON 数组，字节数写 `header.eventBytes`。
- **头字段**：`schemaVersion, roundId, runId, durationUs, sampleHz, inputHz, canvas:{width,height,dpr}, coordinate:"normalized-top-left", timeUnit:"us", seed, scriptId, scriptHash, config, specs, sampleCount, targetCount, eventBytes, droppedSamples`。`runId` 在连续训练各轮共享并同步写入 `Round.runId`；`scriptId/scriptHash` 无脚本/内置默认训练为 `null`，可选 Lua 脚本记录脚本 id 与源码 SHA-256，不含源码。
- **有效配置快照**：`config` 中 `settings` 为白名单导出（排除未知历史键、路径、令牌、素材字节与脚本源码），连同 `training/spawner/durationMs/countdownMs/rhythm` 在开局冻结；可选 `scriptParams` 记录脚本参数纯 JSON 快照，不写源码。`specs` 为 `spawner.targets` 快照，靶点行的 `specId` 为其 0 基索引。
- **时间与采样**：数值单位为微秒，来自 120 Hz 固定步长逻辑时钟换算，不是墙钟/设备精度；暂停不推进。每次渲染最多采一个点，按 `1000/sampleHz` 网格计槽；同帧跨过的多余槽累加 `droppedSamples`，不补重复点。静止时位置重复合法，解码按时间与边界校验而非按位置去重。新默认采样 120 Hz，旧显式 0/60/120 保留，0 表示关闭日志（不采集）。
- **靶点与事件**：全部靶点各一行，ID 从 1 单调递增（u32，不取模），`endReason` 1 命中 / 2 到期 / 3 数量替换 / 4 结束截断；自然到期时间不晚于单轮结束记 2（同时刻算到期），仍在场记 4 且不计到期漏球。事件用 `tUs`，点击含 `x,y,targetId,hit`（空点 `targetId:null`），命中另记 `rtUs/meta`；相同时间保持发生顺序。
- **解码与兼容**：解析前核对版本、长度、列计数、时间非递减、靶点 ID 引用、有限数及边界，拒绝截断、尾随垃圾与未知版本。V1 旧格式仍按原布局只读解码（7 个连续列、ms/量化像素/字符串靶点 ID），不补造靶点、精度或时间；旧 `hit.meta` 原样保留往返。
- **导出**：仅用户点击设置页「数据与关于」的导出按钮时读取当前全部历史，逐局校验并打包 ZIP：`manifest.json`（范围、留存上限、各局状态与版本）加每局有效 `.aimlog`（旧 V1 保持原格式）。未记录/超过 50 局留存上限/读取失败计缺失，校验失败或 `roundId` 不一致计损坏并跳过；导出结果在页面状态区明示导出数、缺失数、损坏数与范围。不自动上传。

## 4. 派生值（不落库）

只存原始量，统计在读取时计算，避免存储值与原始数据漂移。

| 指标 | 计算 |
|---|---|
| 命中数 | `hits.length` |
| 空枪数 | `clicks - hits.length` |
| 准确率 | `hits.length / (clicks + misses)`；分母 0 → 0，旧局可能有到期漏球但计数未知 → `null`（UI 为 `—`） |
| 平均反应 | `mean(hits[].rt)`，0 样本 → `null` |
| 最快 / 最慢 | `min/max(hits[].rt)`，0 样本 → `null` |
| P90 反应 | 排序后第 `ceil(0.9·n)-1` 个 |
| 行为轨迹 | 读取日志时计算；V2 用归一化坐标按 `canvas.width/height` 还原 CSS px，按靶点行 `spawnUs/endUs` 取采样时在场目标；V1 继续读量化像素列 |
| 命中热图 | 直接使用 `hits[].x/y`，按 `canvas` 宽高比渲染 |
| 每局点击率 | `clicks / (durationMs/1000)` |

`null` 在 UI 上显示 `—`，不显示 `0`——0 ms 是合法但不可能的值，混淆会误导。

## 5. 不变量（可校验）

1. `0 ≤ hits[i].x ≤ 1`，`0 ≤ hits[i].y ≤ 1`
2. `hits[i].rt` 为整数且 `0 < rt ≤ 60000`
3. `0 ≤ hits.length ≤ clicks`；`misses` 有值时为非负整数
4. `durationMs > 0` 且 `durationMs ≤ (params.durationSec + 5) * 1000`
5. `startedAt` 为实际开局时刻且可被 `Date.parse` 解析；`id` 以 `startedAt` 的毫秒数开头
6. `params` 各字段落在第 2 节区间内
7. `hits[]` 保持发生顺序；有 `tMs` 时按局内时间戳非递减，`rt` 是每个目标独立计算的反应时间，不要求单调
8. 同一 `id` 在合并后的 `rounds` 逻辑集合中唯一（逐条键覆盖旧数组）
9. `spawner.targets` 非空、`id` 两两不同、`weight > 0`、`lifetimeMs >= armedMs`
10. `hits[i].targetSpecId` 若存在，必须能在 `spawner.targets[].id` 中找到

校验入口：写入前 `validateRound()` 返回错误列表；非法局拒绝写入并保留在内存中供调试，不污染历史。

## 6. 示例记录

```json
{
  "id": "1797021060000-1a2b",
  "schemaVersion": 1,
  "mode": "balls",
  "startedAt": "2026-12-11T20:31:00.000Z",
  "durationMs": 60034,
  "params": {
    "durationSec": 60,
    "radiusPx": 16,
    "areaW": 0.6,
    "areaH": 0.6,
    "refreshDelayMs": 0,
    "preset": "standard"
  },
  "canvas": { "w": 1440, "h": 900, "dpr": 1 },
  "input": { "sensitivity": 0.42, "dpi": 800, "yawPerCountDeg": 0.07 },
  "calibration": { "schemaVersion": 1, "method": "swipe360", "pxPer360": 12252, "dpiDeclared": 800, "pxPerCountEstimate": 1, "cmPer360Estimate": 38.9, "measuredAt": "2026-12-11T20:05:00.000Z", "quality": { "samples": 3, "spreadPct": 1.8 } },
  "seed": 20731,
  "crosshairId": "ch_standard_cyan",
  "spawner": {
    "schemaVersion": 1,
    "id": "sp_default",
    "name": "默认 · 命中即刷",
    "timing": { "mode": "afterHit", "delayMs": 0, "jitterMs": 0, "intervalMs": 0, "maxAlive": 1 },
    "lifetime": { "ms": null, "countsAsMiss": false },
    "placement": {
      "strategy": "uniform",
      "region": { "cx": 0.5, "cy": 0.5, "w": 0.6, "h": 0.6 },
      "minDistancePx": 120
    },
    "size": { "radiusPx": 16 },
    "targetPick": "weighted",
    "targets": [
      {
        "id": "t_standard",
        "name": "标准 · 静态",
        "weight": 1,
        "radiusPx": 16,
        "lifetimeMs": null,
        "countsAsMiss": false,
        "armedMs": 0,
        "motion": { "kind": "static" },
        "hitsRequired": 1,
        "scoreWeight": 1,
        "visualId": null,
        "spawnFxId": null,
        "hitFxId": null,
        "hitSoundPackId": null
      }
    ],
    "seed": 20731
  },
  "hitSoundPackId": "hs_click",
  "hitFxId": "fx_standard",
  "logId": "1797021060000-1a2b",
  "clicks": 97,
  "misses": 0,
  "hits": [
    { "x": 0.426, "y": 0.338, "rt": 312 },
    { "x": 0.611, "y": 0.502, "rt": 288 },
    { "x": 0.372, "y": 0.615, "rt": 401 }
  ]
}
```

## 7. 生命周期

```mermaid
stateDiagram-v2
  [*] --> Draft: 点击开始（倒计时结束）
  Draft --> Draft: 记录 hit / click
  Draft --> Validating: 时间到
  Draft --> [*]: 中途退出（丢弃，不写库）
  Validating --> Persisted: 校验通过
  Validating --> Rejected: 校验失败（不写库，控制台告警）
  Persisted --> [*]: 写入后裁剪到 200 条
```

## 8. 迁移

- 对现有 schemaVersion 1 记录补充可选 `misses`：有有效数字则保留；旧局不可能产生到期漏球则补 0；旧局靶点配置可能产生到期漏球但未记录数量则保留 `null`，历史准确率显示 `—`。不捏造漏球值。
- `schemaVersion` 整数，逐版本递增。
- 读取时若版本低于当前：就地迁移对象后写回；高于当前：只读展示并标记「需更新应用」，不覆盖。
- 迁移函数集中在 `migrations.ts`，每个版本一个纯函数 `(old) => new`，不依赖 DOM。

## 9. 已否决的方案

| 方案 | 否决理由 |
|---|---|
| 只保留整数组键、不做逐条键 | 双标签整数组读改写会互相覆盖；逐条键配合旧数组只读合并可避免 |
| 把准确率/平均反应**存进** Round | 与 `hits[]` 双写，一旦口径变更产生静默不一致 |
| `hits[]` 存绝对像素坐标 | 换分辨率/窗口尺寸后热图失真；归一化坐标 + `canvas` 快照可还原 |
| 存每球出现/命中的绝对时间戳 | 多两倍存储，v0 只需要相对 `rt`；需要时间轴回放时再加 |
| 对局记录用 IndexedDB | 200 局量级用不上，异步事务只会增加状态机（日志与素材是二进制，另计） |

## 10. 待定

- 中途退出是否保留「未完成局」（当前：丢弃）。
- 是否需要 `mode` 之外的训练类型扩展（追踪、闪现）——字段已预留。
- 多设备同步/导出：需要时以 `Round[]` 为交换格式。
