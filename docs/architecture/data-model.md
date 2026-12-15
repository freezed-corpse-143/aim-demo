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
    hitVolume: number;      // 0 – 1，命中音量（界面 0–100% 线性缩放）；回声与回退音效包上限不同，见运行时模型 §6
    muted: boolean;         // 总静音
    hitMuted: boolean;      // 只关命中音
    musicMuted: boolean;    // 只关背景音乐
  };
  logSampleHz: 0 | 60 | 120;        // 0 = 不记录；设备实测 ~144 Hz 上限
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
  logId: string | null;  // IndexedDB.logs 的键；null = 未采样或写入失败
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

`IndexedDB`（二进制，见 [`runtime-model.md`](runtime-model.md)）：

| store | 键 | 值 |
|---|---|---|
| `assets` | `assetId` | `Blob`（wav/mp3/ogg、准星精灵） |
| `logs` | `roundId` | `ArrayBuffer`（SoA 采样列 + 事件），保留最近 50 局 |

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

进行策略也属于 `preferences`：`playPolicy` 为 `fixed | rounds | endless-single | endless-list`，默认 `fixed`；`playRounds` 为 1–50 整数，默认 3（仅 `rounds` 使用）。`durationSec` 仍属训练参数，为 10–300 整数，默认 60，仅 `fixed` 使用/显示；非 `fixed` 策略隐藏并忽略它，按当前曲目完整时长开局（`Round.durationMs` 精确 ms，`params.durationSec` 向上取整 1–900 秒，`validateRound` 接受 1–900，`migrateParams` 保留旧值；无尽列表每首用自身时长）。保存时非 `fixed` 策略要求已保存背景音乐 `musicId` 非空；`endless-list` 还要求本机曲库非空。

位置策略也属于 `preferences`：`position` 为 `uniform | center | circle | x | y | distance`（默认 `uniform`）；`positionRadiusPx` 为 0–10000 整数，默认 120；`positionThresholdPx` 为 0–10000 整数，默认 200；两项始终校验并随 `withFieldDefaults` 补默认值、由配置校验拒绝越界/非整数。`SpawnerConfig.placement` 快照：`strategy` 扩展为 `uniform | sequence | script | center | circle | x | y | distance`（迁移默认 `uniform`）；可选 `circleRadiusPx`/`maxDeltaXPx`/`maxDeltaYPx`/`maxDistancePx` 均为 0–10000 数值，`validateSpawner` 按策略要求对应字段必填（`circle→circleRadiusPx`、`x→maxDeltaXPx`、`y→maxDeltaYPx`、`distance→maxDistancePx`）；会话组装时由 `preferences` 写入对应字段，旧/缺省值在生成端按 0 处理。

录制训练开关也属于 `preferences`：`recordTraining: boolean`，默认 `false`；由设置页「数据与关于」分区（索引 7）的草稿、保存与恢复默认单独拥有，与其他分区互不覆盖。`defaultPreferences()` 与偏好迁移/`withFieldDefaults` 对缺失字段补 `false`，`validateSettings` 按布尔校验并拒绝非布尔值。它不改变任何 `Round` 字段；录像 Blob 的临时性见 §3。

命中音乐反馈策略也属于 `preferences`：`echoStrategy` 为 `slice | boost`（默认 `slice` 回声切片，重放最近拍点；`boost` 短时增强，命中瞬间放大背景音乐一段后恢复），`echoBoostDb` 为 0–12 整数（默认 6，请求增益 dB），`echoBoostMs` 为 50–400 整数（默认 150，总时长 ms）。三项缺失时由默认值补齐（迁移/配置读取）；`echoBoostDb`/`echoBoostMs` 即使策略为 `slice` 也始终校验。三项归设置页「音效」分区（索引 5）草稿与保存/恢复默认所有，与「背景」等其他分区互不覆盖；训练使用开局前保存的值快照，本局不改写。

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

命中事件 `meta` 是自由键值对象，随既有 [行为日志](runtime-model.md#8-playing-行为日志模型) 的 JSON 头编码/解码往返；**不新增 `Round` 字段、日志列或 schema 字段**。`attachHitDiagnostics`（`src/audio/hit-gain.ts`）把混音/上下文快照附到全部命中音路由（echo / boost / pack / click / silent），原字段优先保留；回声成功与回声静音字段由 `TrainingMusic.playHitEcho` 写入，短时增强字段由 `TrainingMusic.playHitBoost` 写入。字段含义与归因判读见 [运行时模型 §6](runtime-model.md#命中诊断与归因2026-12-15)。

| 字段 | 单位 / 类型 | 写入方 | 含义 |
|---|---|---|---|
| `audio` | `echo \| boost \| pack \| click \| silent` | 路由 | 本次实际命中的音源路径（`boost` 仅 `echoStrategy=boost` 且音乐通道可听时） |
| `gain` | 线性增益 | 路由 | 实际调度增益/目标：回声为 `peakGain`，短时增强为音乐通道目标增益 `target`（≤0.98 且 ≥基准），pack/click 为最终增益，silent 为 0 |
| `reason` | 字符串 | 路由/回声/调用方 | 仅 `audio: "silent"`：回声路径 `no-buffer` / `suspended` / `no-source` / `muted` / `gain` / `no-history` / `silent` / `start-failed`，短时增强路径 `no-buffer` / `suspended` / `no-source` / `muted` / `gain`（增益倍数 ≤1 或时长无效时由调用方/播放器判 silent），包/总线/调用方 `unavailable` / `blocked` / `muted` / `failed` 等 |
| `echoBase` | 线性增益 | 回声 | 回声路径传入的绝对增益上限 `echoHitGain`；仅有限值时写入，silent 保留 |
| `boost` | 倍数 | 回声 / 短时增强 | 回声：`gain / echoBase`（弱片段最多 4 倍，并受 `echoBase / peak` 限制）；短时增强：实际生效倍数 `target / 基准增益`（受 0.98 上限与请求倍数约束，保留 2 位小数） |
| `boostDb` | dB | 短时增强 | 请求增益设置值（0–12）；仅 `audio = "boost"` 写入 |
| `boostClipped` | 0 \| 1 | 短时增强 | 请求目标超过音乐通道上限 0.98 被截断时为 1，否则 0；仅 `audio = "boost"` 写入 |
| `peak` | 线性幅度 | 回声 | 选中片段（多声道合并）采样峰值；候选跳过阈值 0.004，弱/强分界 0.25 |
| `rms` | 线性幅度 | 回声 | 选中片段 120 ms 窗口 RMS；强拍按此值最大选取 |
| `outputPeakEstimate` | 线性幅度 | 回声 | `peak × gain` 估计输出峰值 |
| `offsetMs` | ms | 回声 | 片段在曲目缓冲内起点，含 4 ms 预卷，跨循环按曲长取模 |
| `durationMs` | ms | 回声 / 短时增强 | 回声：实际片段时长（≤120 ms，受已播放历史限制）；短时增强：请求总时长（50–400 ms） |
| `beatMs` | ms | 回声 | 原曲拍点时间戳；仅历史拍点候选带，回退片段不写 |
| `chosenType` | `strong \| weak \| fallback` | 回声 | 选中片段的来源：强拍 / 弱拍 / 无拍点回退 |
| `candidateCount` | 整数 | 回声 | 评估的完整历史拍点候选数（≤4；含被静音阈值跳过的） |
| `playheadMs` | ms | 回声 | 命中瞬间本局播放位置（`(currentTime − started) × 1000`） |
| `playedStartMs` | ms | 回声 | 本局播放历史起点（最近一次新局/回跳） |
| `chosenOccurrenceMs` | ms | 回声 | 选中拍点在本局循环时间轴上的发生时间；回退时为片段起点 |
| `chosenAgeMs` | ms | 回声 | `playheadMs − chosenOccurrenceMs`（拍点已播放多久） |
| `analysisBpm` | BPM | 回声 | 当前拍谱分析 BPM；无分析为 0 |
| `beatCount` | 整数 | 回声 | 本曲 `beatsMs` 拍点总数 |
| `beatCached` | 0 \| 1 | 回声 | 拍谱是否来自已缓存拍谱（1）或本次分析（0） |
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

舍入与缺省：`peak` / `rms` / `outputPeakEstimate` 保留 6 位有效数字；`playheadMs` / `playedStartMs` / `chosenOccurrenceMs` / `chosenAgeMs` / `syncDriftMs` 保留 1 位小数；`boost`、`baseLatencyMs` / `outputLatencyMs` 保留 2 位小数；`gain` / `echoBase` / `offsetMs` / `durationMs` / `boostDb` / `beatMs` / 音量等保持原始数值。`boostClipped` 仅短时增强成功时写入；短时增强静音只含 `audio/gain/reason` 及全路由诊断。`HitContextDiagnostics` 的可选字段缺失时不写入；当前 `TrainingMusic.contextDiagnostics` 始终提供 `syncDriftMs` / `syncRestarts`（无上下文或未同步时为 0），因此正常命中日志两项都存在；`hasSource` / `contextState` 仍区分无音乐上下文。旧日志缺字段不补算、不推断。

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
