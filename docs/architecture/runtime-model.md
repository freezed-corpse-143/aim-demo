# 准星与运行时模型 v0

对应需求第 1–8 项。与 [`data-model.md`](data-model.md) 互补：那份是**持久化的对局数据**，这份是**准星渲染、输入映射、生成策略、音画反馈与行为日志**的模型。

先给两处必须先解决的冲突，再逐项建模：

- **准星不是贴图，是参数**。Valorant 自定义准星由内线/外线/中心点/描边 + 移动误差/开火误差组成，误差项会让线**动态张开**。一张导入的 PNG 无法表达这种变化——所以模型分两层：**参数层**（可动画）与**精灵层**（静态导入图）。只做精灵层，等于放弃了 Valorant 准星的核心手感。
- **素材不能放 localStorage**。音效、语音、精灵图是二进制。`data-model.md` 里的「三键 localStorage」只覆盖元数据，素材本体必须进 IndexedDB blob store。

## 0. 时间与坐标约定（所有模型共用）

| 概念 | 约定 |
|---|---|
| 时间基准 | `performance.now()` 单调时钟；对局内一切时间戳是相对局起点的 ms，整数 |
| 重放 | 随机性一律走注入的 seeded PRNG（`mulberry32`），`seed` 随对局落库 |
| 设备坐标 | 指针事件 `clientX/Y`（CSS px），另存 `devicePixelRatio` |
| 归一化坐标 | `x/W`, `y/H` ∈ [0,1]，跨分辨率可还原 |
| 尺寸单位 | 长度用 `*Px` 后缀；物理量用 `cm`/`deg`/`count` 显式标注 |
| 参考分辨率 | 准星参数以 1080p 为基准，`scaleWithResolution` 决定是否随视口缩放 |

```mermaid
flowchart LR
  M[鼠标像素 dx,dy] --> C[counts = dx,dy × DPI 系数]
  C --> D[角度 Δdeg = counts × sens × yawPerCount]
  D --> P[屏幕位移 px = f(FOV, 视口) × tan Δdeg]
  P --> S[平滑/轨迹 FX]
  S --> R[准星渲染]
  P --> L[行为采样日志]
```

## 1. 准星贴图（参数 + 精灵）

```ts
interface CrosshairPreset {
  schemaVersion: 1;
  id: string;                       // "ch_01HX..."
  name: string;                     // "微十字 · 青"
  color: string;                    // "#RRGGBB"，不透明
  scaleWithResolution: boolean;     // 参考 1080p
  outline: { enabled: boolean; thicknessPx: number; opacity: number };  // 作用于全部元素
  dot: { visible: boolean; thicknessPx: number; opacity: number };
  inner: {
    visible: boolean;
    segments: 1 | 2 | 4;            // 4 = Valorant 十字；2 = 水平/垂直双线
    lengthPx: number;               // 1 – 40 @1080p
    thicknessPx: number;            // 1 – 10
    offsetPx: number;               // 0 – 40，距中心的间隙
    opacity: number;                // 0 – 1
    rotationDeg: 0 | 45;            // 支持斜十字
  };
  outer: {                          // 结构同 inner，可整体关闭
    visible: boolean;
    segments: 1 | 2 | 4;
    lengthPx: number;
    thicknessPx: number;
    offsetPx: number;
    opacity: number;
    rotationDeg: 0 | 45;
  };
  error: {
    movement: { enabled: boolean; multiplierPxPerPx: number };  // 0 – 10
    firing: { enabled: boolean; multiplierPxPerPx: number };    // 0 – 10
  };
  sprite?: {                        // 可选：导入的静态图，叠加在参数层之上或替代它
    assetId: string;
    sizePx: number;
    anchor: "center";
    replacesLines: boolean;         // true: 只画精灵 + 中心点
    opacity: number;
  };
}
```

渲染顺序与规则（`replacesLines=false` 时两者共存）：

1. 计算 `k`：`scaleWithResolution ? viewportH / 1080 : 1`。
2. 张开量 `spreadPx = moveSpeedPxPerSec * error.movement.multiplierPxPerPx + recoilPx * error.firing.multiplierPxPerPx`。
3. 内线绘制：从 `offsetPx + spreadPx` 到 `offsetPx + spreadPx + lengthPx`，四条（或两条）对称。
4. 外线同理，**不参与**张开（与 Valorant 一致：误差只推内线）。
5. 先画描边（`thickness + 2×outline.thicknessPx`），再画本体；所有元素乘各自 `opacity × outline.opacity`。
6. 精灵最后画，居中，不参与误差张开。

**Valorant 兼容**：导入主准星时忽略 ADS/狙击镜，无法表示的主准星参数会报错。零宽线隐藏，隐藏线的横纵长度可以不同。设置页按准星亮度选对比度更高的黑底或白底，按 1080p 基准自动放大预览（最高 12 倍）。预览底色和自动倍率不写入预设。训练使用用户选择的背景色或图片，按 `crosshairScale` 缩放准星并添加反差边缘。尚未实测游戏单位到 CSS px 的换算系数，**不宣称与游戏像素级一致**。

存储：`aim:v0:crosshairs` 旧数组只读兼容，当前写入 `aim:v0:crosshairs:<id>`（`{ order, value: CrosshairPreset }`）；精灵图在 IndexedDB `assets`。

## 2. 准星移动模型（DPI / 灵敏度 / 映射）

```ts
interface InputMapping {
  schemaVersion: 1;
  dpi: number;                    // 100 – 32000
  sensitivity: number;            // 0.05 – 5.00
  yawPerCountDeg: number;         // 默认 0.07（Valorant 档），CS 档 0.022
  mapping: "screen2d" | "camera3d";
  fovYDeg: number;                // camera3d / 2d 等效，默认 90
  acceleration: { enabled: boolean; exponent: number; capMultiplier: number };
  filter: { mode: "none" | "ema" | "critDamped"; tauMs: number };
  clamp: { maxPxPerFrame: number };  // 防跳帧超大位移，默认 400
}
```

派生量与公式（已核算，`dpi=800, sens=0.42, yaw=0.07, fovY=90, 1440×900`）：

| 量 | 公式 | 示例值 |
|---|---|---|
| 每 count 角度 | `sens × yawPerCountDeg` | 0.0294° |
| 360° 所需 count | `360 / (sens × yaw)` | 12 244.9 |
| 360° 所需 cm | `counts360 / dpi × 2.54` | 38.88 cm |
| 焦距 px | `(viewportH/2) / tan(fovY/2)` | 450 |
| 每 count 屏幕位移 | `f × tan(degPerCount)` | 0.231 px |

**浏览器限制（对第 2 节推导的修正）**：Pointer Lock 只提供 `movementX/Y`（CSS px，且可能已被 OS 指针加速处理），拿不到鼠标 counts。因此上表的 `pxPerCount` 是**理论估算**，真实映射只能实测：

```ts
interface Calibration {
  schemaVersion: 1;
  method: "swipe360" | "manual";
  pxPer360: number;                 // 实测：横划一圈累计的 movementX
  dpiDeclared: number | null;       // 用户手填，仅用于估算
  pxPerCountEstimate: number | null;
  cmPer360Estimate: number | null;  // 仅当 dpiDeclared 存在
  measuredAt: string;
  quality: { samples: number; spreadPct: number };  // spreadPct > 5 建议重测
}
```

- **`pxPer360` 是浏览器里唯一实测可比量**；`cm/360` 是基于用户手填 DPI 的估算值，UI 上必须标注「估算」。跨设备比较只在同一 `pxPer360` 下成立。
- `screen2d` 模式把实测 `pxPer360` 折算成 `pxPerCount`，不做逐帧积分。`camera3d` 模式把角度增量给相机，屏幕位移由相机姿态推出。
- 加速度**默认关闭**：开启会让 `cm/360` 失效，成绩不可比；开启时在记录里打标 `acceleration.enabled=true`，统计页对两类数据分组。
- 滤波会引入延迟（EMA `tau`），延迟计入反应时间统计，不允许静默加平滑。

实现备注（v0）：`#/calibration` 三次横划取均值；单次位移小于 200 px 作废；偏差 > 5% 只提示、不阻止保存。`pxPerCountEstimate` 暂未反推（保持 1），`cmPer360Estimate` 仅基于手填 DPI。划动累计走 `rawMove`，不要求 Pointer Lock 成功。若原始指针锁定被拒而普通锁定获批，先跳转强制校准；保存为 `method="manual"`，后续对局直接请求普通锁定，避免再次跳转校准。

## 3. 准星移动动效模型

```ts
interface MotionFx {
  schemaVersion: 1;
  id: string;
  trail: {
    enabled: boolean;
    mode: "hit" | "length" | "time"; // 存活策略，来自 Preferences.trailMode
    lengthPx: number;             // 1 – 10000，固定路径长度的累计上限（CSS px）
    lengthMs: number;             // 50 – 5000，固定时间的衰减窗口
    widthFromPx: number;
    widthToPx: number;            // 收窄（0 = 尖尾）
    opacityFrom: number;
    opacityTo: number;
    blend: "normal" | "additive";
    spline: "linear" | "catmullRom";
  };
  lag: { enabled: boolean; follow: number };   // 0–1，仅视觉跟随，不改变判定坐标
  kick: { enabled: boolean; pxPerHit: number; decayMs: number; axis: "random" | "up" };
}
```

不变量：

- **视觉效果永不回写判定**。`lag` 只影响绘制位置；命中判定用真实指针坐标，否则日志与手感对不上。
- 轨迹只描述准星经过的路径，跟随指针绘制位置；它不参与命中判定，也不改变采样日志。
- 存活由 `mode` 决定：`hit` 从开局位置起画，命中后从命中点重新开始，空点或漏球不会清除轨迹；`length` 保留最近一段移动路径，停下后不会消失；`time` 只保留最近一段时间的轨迹，停下后逐渐消失。设置值落在 `Preferences.trailMode`、`trailLengthPx`、`trailLengthMs`。
- `prefers-reduced-motion` 时强制 `trail.enabled=false, kick.enabled=false`（系统级覆盖，不可被预设绕过）。

## 4. 目标生成策略（可外置脚本）

```ts
interface SpawnerConfig {
  schemaVersion: 1;
  id: string;
  name: string;
  timing: {
    mode: "afterHit" | "interval" | "music" | "manual";  // manual 暂未实现
    beatsMs?: number[];          // 当局音乐鼓点时间轴
    beatStep?: number;           // 每 N 个鼓点生成一次
    leadMs?: number;             // 0 为自动；1–2000 手动且不再钳制
    initialLeadMs?: number;      // 自动模式的初始提前量（80–1000 ms，异常反应已剔除）
    delayMs: number;              // 0 – 1000
    jitterMs: number;             // ±
    intervalMs: number;           // interval 模式
    maxAlive: number;             // 1 – 5
  };
  lifetime: { ms: number | null; countsAsMiss: boolean };
  placement: {
    strategy: "uniform" | "center" | "sequence" | "script" | "circle" | "x" | "y" | "distance";
    region: { cx: number; cy: number; w: number; h: number };   // 归一化，w/h ≤ 1
    minDistancePx: number;        // 与上一目标的最近距离
    sequence?: { x: number; y: number }[];
    circleRadiusPx?: number;      // circle：中心圆半径（CSS px，0–10000），按区域半宽/半高收窄
    maxDeltaXPx?: number;         // x：相邻生成 |Δx| 上限（CSS px，0–10000）
    maxDeltaYPx?: number;         // y：相邻生成 |Δy| 上限（CSS px，0–10000）
    maxDistancePx?: number;       // distance：相邻生成欧氏距离上限（CSS px，0–10000）
  };
  size: { radiusPx: number; };
  drift?: { vxPxPerSec: number; vyPxPerSec: number; bounce: boolean };
  targetPick: "weighted" | "cycle";   // 从 targets 里抽取的规则
  targets: TargetSpec[];              // 靶点池，至少 1 个，id 唯一
  seed: number;                   // 与 Round.seed 同源
}
```

### 4.1 靶点属性（TargetSpec）

一局可以混用多种靶点。抽取在 spawn 时发生，把选中的 `specId` 写进目标实例，之后行为（运动、存活、命中反馈）全部由该 `TargetSpec` 决定。

```ts
type TargetMotion =
  | { kind: "static" }
  | { kind: "linear"; vxPxPerSec: number; vyPxPerSec: number; bounce: boolean }
  | { kind: "sine"; axis: "x" | "y"; amplitudePx: number; periodMs: number }
  | { kind: "path"; points: { x: number; y: number }[]; speedPxPerSec: number; loop: boolean };

interface TargetSizeCurve { fromPx: number; toPx: number; overMs: number; easing: "linear" | "easeOut" } // fromPx 2–400，toPx 1–400

interface TargetSpec {
  id: string;                     // 池内唯一，写入 Hit.targetSpecId
  name: string;
  weight: number;                 // > 0，targetPick = "weighted" 时使用
  radiusPx: number;               // 2 – 200，覆盖 RoundParams.radiusPx（训练参数 2–40）
  sizeCurve?: TargetSizeCurve;    // 存活期半径插值：缩小=难度递增
  lifetimeMs: number | null;      // null = 直到命中
  countsAsMiss: boolean;          // 到期待消失是否计入准确率分母
  armedMs: number;                // 出现后不可命中的保护期，防预瞄
  motion: TargetMotion;
  hitsRequired: number;           // 1 = 一击；>1 = 多段靶
  scoreWeight: number;            // 结算加权，1 = 标准
  visualId: string | null;        // 皮肤/素材；null = 默认外观
  spawnFxId: string | null;
  hitFxId: string | null;         // 覆盖全局 Settings.hitFxId
  hitSoundPackId: string | null;  // 覆盖全局 Settings.hitSoundPackId
}

interface TargetView {           // 运行时实例，SpawnerScript 拿到的是它
  id: string; specId: string; x: number; y: number;
  radiusPx: number; bornAtMs: number; hits: number;
}
```

判定与调度规则（缺一条，指标口径就会分叉）：

- **抽取**：`weighted` 按 `weight` 累积抽样；`cycle` 按数组顺序循环。随机数只来自注入的 seeded RNG。
- **armed**：`[bornAtMs, bornAtMs + armedMs)` 内的点击不算命中，记 `earlyClick`；反应时间基准仍是 `bornAtMs`。
- **存活**：`lifetimeMs = null` 时一直存在；否则到期移除，`countsAsMiss = true` 把该次消失计入漏球（准确率分母 = 点击 + 到期漏球）；`Round.misses` 必须存储该数，旧局无法还原时不显示准确率。
- **多段靶**：每次有效命中 `hits += 1` 并记 `Hit`；`hits >= hitsRequired` 才移除。
- **尺寸**：有 `sizeCurve` 时 `radius(t) = lerp(fromPx, toPx, clamp(t / overMs))`；否则恒为 `radiusPx`。训练参数 `RoundParams.radiusPx` 与 `migrateTraining` 夹取为 2–40 px（默认/预设不变），`TargetSpec.radiusPx` 为 2–200，`sizeCurve.fromPx` 下限 2（`toPx` 仍为 1）。
- **覆盖优先级**：`TargetSpec.radiusPx` > `SpawnerConfig.size.radiusPx` > `RoundParams.radiusPx`；`hitFxId` / `hitSoundPackId` 同理优先于全局设置。
- **不变量**：`targets` 非空、`id` 唯一、`weight > 0`、`lifetimeMs >= armedMs`（由 `validateSpawner` 强制）。
- **生成规则**：静态靶点可在指定区域均匀随机出现或固定在画布中心。支持命中补靶、固定间隔、跟随音乐，后两者按时间替换未命中的靶并计漏球。未实现脚本和移动靶。
- **音乐训练**：先在「背景」从本机音乐库选择并保存，再到「生成策略」选择跟随音乐。当前曲目存本机曲库（`library:<sha256>`）；一期 `music_<UUID>` 仍从浏览器 IndexedDB 只读兼容，显式迁入前不写回。拍谱由 Worker 分块 STFT（常规 1024 点 Hann、512 hop；采样率 ≥ 88000 时 2048 点、1024 hop；`stft-2`）多频带正谱通量分析，经自相关周期与相位网格得到拍；缓存键含曲目哈希、算法版本与解码基准，不匹配才重算。音乐随训练暂停/恢复，短曲循环。自动提前量只取 80–3000 ms 的有效反应时间，最多最近 100 个样本求均值，结果钳制到 80–1000 ms；无有效历史用 280 ms。本局每次有效命中加入累计均值，供后续排定靶使用。单靶不抢在上一鼓点之前替换。`Hit.beatOffsetMs` 为命中相对鼓点的有符号偏差，负早正晚。

**音乐导入校验与格式（2026-12-16）**：设置页两处音乐文件入口接受 `.mp3,.ogg,.wav,.m4a`（背景面板）与 `.mp3,.wav,.ogg,.m4a`（曲库面板）。`MusicSelection` 校验扩展名 `mp3|wav|ogg|m4a` 或音频 MIME `audio/mpeg|mp3|wav|x-wav|ogg|mp4|x-m4a|m4a`，大小 1 B–64 MiB，不合法类型报「请选择 MP3、WAV、OGG 或 M4A 音乐」；提示文案「MP3、WAV、OGG、M4A · 单曲最多 64 MiB，最长 15 分钟」。服务端 `ffprobe/ffmpeg` 以 `-protocol_whitelist fd -format_whitelist mp3,wav,ogg,mov,mp4,m4a` 调用；ffprobe 的 `format_name` 为 `wav`/`mp3`/`ogg` 时原样入库，否则名称列表含 `mp4` 或 `m4a` 时归为 `m4a`。M4A 必须恰有 1 条 `aac` 音频流，多音轨、非 AAC（如 ALAC）与真实视频流均拒绝（`attached_pic` 封面图沿用既有豁免）；`ffmpeg` 全曲解码并计数校验时长约 0.2–900 秒。入库文件为 `<sha256>/source.m4a`，`meta.json` 的 `format` 为 `m4a`，`GET /tracks/:id/audio` 返回 `Content-Type: audio/mp4`；`isMusicTrack` 接受 `m4a`，服务不支持提示「仅支持 MP3、WAV、OGG 或 M4A 音乐」。客户端曲库列表对未保存的导入草稿补一行禁用「待保存 · 保存后入库」并计入总数，不显示空库提示；重选/重导已保存且当前生效的同一首不标脏、不拦截离开。分析与播放沿用既有路径：浏览器取回音频字节后用 `decodeAudioData` 解码/试听，拍谱由 Worker 从解码 PCM 计算，无按格式分叉。

#### M18 节奏训练二期（设计评审，未实现）

跨模块边界及异常处理以 [主程序接入设计](music-integration.md) 为准；本文定义节拍与调度语义。已采纳“整体听感优先，不追求逐拍完美”。一期能量检测与下述二期流程分开描述。

**分三步处理时间，不能直接每隔一个能量峰出靶。**

1. **候选起音**。以实际播放的解码 PCM 第 0 帧为零点，时间统一换算为毫秒。Worker 以 STFT 多频带正谱通量为主，左右声道功率合并以避免相消。初始沿用对照实验的 16 kHz 分析采样率、1024 点窗和 128 点步长（8 ms）；参考强度从本曲有效段估计。保留起音时间、强度、频带证据；人声起音不直接算一拍。
2. **节拍网格**。对起音强度序列分窗估计周期和相位，比较半速/倍速候选，以相邻窗连续性避免突然翻倍。初始试验窗 8 秒、步进 2 秒，离线双向平滑；在预测拍附近 ±50 ms 内吸附到可靠瞬态。输出拍序号、时间、强度与置信度。严格跟拍（已确认）：节拍网格只辅助选拍，不能单独触发出靶。没有可靠鼓点时音乐继续播放，不出靶、不计漏球、不补虚拟拍；重新锁定后从提前量充足的下一个可靠目标拍恢复。长段失锁、明显速度变化允许重新估计。不得将示例曲的 95 BPM 写死。
3. **训练选拍**。普通默认每 2 拍选 1 个，按网格拍号和固定相位抽取，不按检测到的峰数抽取。优先可信重拍；缺拍、密集填鼓、静音跳过时保持相位。无可靠拍时允许作为普通背景音乐，但不能宣称已生成可用节奏谱。保存原始音乐及拍谱，选拍、个人提前量和设备校正均在训练端计算。

**出靶和判定**（以下数值为待试打的起点，不是硬件实测）：

- 以可听播放位置为主时钟，将输入事件时间和呈现帧映射到同一时间轴。令 `B` 为拍谱时间，`C` 为剩余设备校正（默认 0，正值把目标时间推迟），`T = B + C`，`L` 为用户需要的瞄准提前量。理想可见出靶时间 `S = T − L`，误差 `e = 实际点击时间 − T`。若已补偿音频输出延迟，不能重复加入 C。提前渲染应按预计显示时间判断；不靠每帧重启音乐纠偏。
- 自动 L 用最近最多 100 个有效反应时间（80–3000 ms）的均值初始化，没有历史时用 280 ms；均值与初始值统一钳制到 80–1000 ms。本局每次有效命中加入累计均值，后续排定靶使用当前均值。手动模式固定 L，不做过滤或钳制。设备偏移通过独立节拍试听校准，不从同一批命中同时估算 C 和 L。
- 跟拍存活：到期由设置里的存活策略决定——固定时长（默认 1200 ms，从出现计）、保持数量（同屏 N 个，出靶时 FIFO 淘汰最老未命中靶）或一直存活（直到命中）。未配置策略时退回旧的「拍后 120 ms」单靶行为，此时下一靶若需在到期前出现就跳过该候选拍，不压缩提前量。首靶提前量不足、曲尾越界、失锁或卡顿造成来不及显示的靶均跳过，不计漏球。已出现但过期或被淘汰的未命中靶各计一次漏球。暂停冻结播放位置，恢复重建未到事件；循环按解码采样长度展开，不累加帧间误差。
- 命中立即给反馈，不延迟命中音来伪造合拍。空间命中与节奏分开：命中且 `|e| ≤ 80 ms` 记为合拍（容差随局快照保存，旧局按当时口径解读）。报告合拍数 / 实际出靶数、早晚偏差中位数及绝对偏差 P90，避免正负抵消；派生逻辑见 [rhythm.ts](../../src/model/rhythm.ts)。记录每靶目标拍、计划与实际显示时间、实际点击时间，以区分检测、调度和用户偏差。

**接入验收**：《Die For Free》分段抽听主歌、强鼓、过渡和后段，核对停鼓时是否乱出靶、恢复后是否挤靶。另用已知拍点音轨验证暂停恢复、循环和帧率变化前后的漂移。逐拍标注、精确率与召回率仅用于有争议片段或后续算法对照，不作为主程序接入前置条件。

**STFT + HPSS 选拍对照（2026-12-13，设计收敛）**

- 决策：二期首次接入选择 STFT 多频带正谱通量；HPSS 打击分量仅供离线诊断与试听，不以它单独否决弱鼓。严格跟拍要求有鼓的证据，不要求一定使用某种分离算法。
- 对照只检验「给定候选拍，能否区分打击与非打击」，不检验自动估速、离网鼓点或真人输入延迟。两组对同一 16 kHz 双声道信号做 1024 点 Hann 窗、128 点步长的 STFT，合并双声道幅值平方后开均方根。对照组用该幅度谱；实验组用时间轴 31 帧中值 H、频率轴 17 个频格中值 P，乘软掩码 `P² / (P² + H² + ε)`。试听用相同掩码作用于两声道复谱再逆变换、加窗重叠相加；分离结果不是录音室分轨。
- 共用评分：与两帧前的谱比较，取正增量，在 35–160、160–2000、2000–8000 Hz 三带内分别求二范数；以各分支各频带参考峰值 P90 归一化，取三带均值，在候选拍 ±50 ms 内选最高分。实曲以 71–91 秒作幅度参考，合成音轨各自归一化。0.25 仅为对照点，不是概率或正式阈值。另比较 0.20、0.30 和相同误报约束。
- 听标：先听原曲，不显示分组身份，按「有鼓 / 无鼓 / 不确定」记录网格内是否有适合命中的鼓点，再试听短音和打击分量。不确定项不当负例。两组不一致处先复核，也抽查共同拒绝和共同通过的拍，避免遗漏共同错误。真人时间戳验收需另标离网鼓点，不能用网格选择代替。
- 仅当将来考虑在产品中融合 HPSS 时，建议在独立标注音轨上，与 STFT 在相同召回率下比较误报；无鼓段误报应下降，且强鼓和弱鼓分组召回率均不应下降超过 5 个百分点。同步验证音量变化、不同速度、停顿重入。达不到则保留较简单的基线。选拍实验不改个人提前量或设备校正。

外置脚本契约（接口即模型的一部分）：

```ts
interface SpawnerScript {
  apiVersion: 1;
  init(ctx: { rng: () => number; region: Rect; config: SpawnerConfig }): void;
  tick(ctx: { tMs: number; alive: TargetView[]; lastHit: HitInfo | null }): SpawnAction[];
}
type SpawnAction =
  | { type: "spawn"; x: number; y: number; radiusPx?: number; id?: string;
      specId?: string; hits?: number; bornAtMs?: number }
  | { type: "remove"; id: string }
  | { type: "none" };
```

约束（缺了就是不可重放/可攻击的面）：

- 脚本在 **Web Worker** 中执行，每 tick ≤ 2 ms，超时直接终止并回退到 `uniform`；错误写入日志 `spawnerError`，不中断本局。
- 只拿到注入的 `rng`，禁用 `Math.random`、`Date.now`、DOM、网络；构建期用 lint/AST 检查，运行期用 CSP + 无 `window` 的 worker 环境兜底。
- 输出必须量化（x/y 保留 4 位小数、radius 整数），否则同一 seed 重放会漂移。
 - 放置采样（`uniform`/`circle`/`x`/`y`/`distance`）满足 `minDistancePx` 时同样最多重试 32 次后放宽；`distance` 约束不可行时的最近点回退不属于放宽 `minDistancePx`。脚本不可用/超时仍回退 `uniform`。

## 5. 背景语音模型

```ts
interface VoicePack {
  schemaVersion: 1;
  id: string;
  name: string;
  policy: {
    concurrency: 1;               // 语音永远单声道单条
    cooldownMs: number;           // 同类台词最短间隔
    duckDb: number;               // 播放时压其他总线，-12 典型
    noRepeatWindow: number;       // shuffle-bag 大小
  };
  lines: VoiceLine[];
}
interface VoiceLine {
  id: string;
  assetId: string;                // IndexedDB
  durationMs: number;
  subtitle: string;
  triggers: { on: "roundStart" | "roundEnd" | "streak" | "lowTime" | "missStreak"; threshold?: number }[];
  weight: number;                 // 抽取权重
  priority: number;               // 高者抢占当前语音
}
```

- 播放器是**单通道**：新语音按 `priority` 抢占，同优先级排队且受 `cooldownMs` 限制。
- 抽取用 shuffle-bag（`noRepeatWindow` 内不重复），不是纯随机，避免连播同一句。
- 语音触发与命中反馈**解耦**：命中音效走 SFX 总线，语音走 VO 总线，两者不互相阻塞。

## 6. 命中音效模型（支持导入）

```ts
interface SoundAsset {
  id: string;
  sha256: string;                 // 去重键
  mime: "audio/wav" | "audio/mpeg" | "audio/ogg";
  durationMs: number;
  sampleRate: number;
  channels: number;
  bytes: number;                  // 原始文件大小
  gainDb: number;                 // 归一化增益
}
interface HitSoundPack {
  schemaVersion: 1;
  id: string;
  name: string;
  hit: { assetId: string; gainDb: number; pitchJitterSemitones: number };
  sequence?: Array<{ assetId: string; gainDb: number }>; // 可选的五段成功命中循环
  streak?: { assetId: string; everyN: number };   // 另行叠加的连击层
  polyphony: number;              // 持久化兼容字段；运行时命中总线单声部接管，见混音规则
  retriggerMs: number;            // 最小重触发间隔，防糊
}
```

导入管线（每一步都可能失败，必须显式处理）：

1. 大小上限 3 MB；格式白名单 `wav/mp3/ogg`（按文件头嗅探，不信扩展名）。
2. `crypto.subtle.digest('SHA-256')` 去重；已存在直接复用。
3. `AudioContext.decodeAudioData` 解码验证，失败即拒。
4. 峰值归一化到 -1 dBFS，写入 `gainDb`；原始字节存 IndexedDB，不改写用户文件。
5. `AudioContext` 必须由用户手势创建/恢复（自动播放策略）；未解锁时静音并在设置页提示。

实现备注（v0）：素材按 SHA-256 前缀命名（`sa_<12>` / `hs_<12>`），原始字节存 IndexedDB `assets`；归一化增益写入 `HitSoundPack.hit.gainDb`，因为素材元数据没有独立存储。重复导入同一文件复用同一 id。

五段样板：用户本地选取文件名含 `Kill 1` … `Kill 5` 的五段 wav/mp3/ogg；逐段按上述导入规则校验、排序和去重，五段全部成功后才保存/选中。仅成功命中推进序号：第 `hits` 次取 `sequence[(hits - 1) % 5]`；空枪、到期漏球不推进，重开/新局从 Kill 1 开始，暂停恢复沿用本局序号。默认 `hs_gaia` 使用从 `%USERPROFILE%/AudioWork/aim-demo-gaia-hit-2026-12-13/source/1.wav` 至 `5.wav` 恢复的用户原始完整录音（仓库内 `public/audio/gaia/1.wav` 至 `5.wav`），保留已有选择，加载失败回退合成 click；发布前需确认素材再分发授权。该五段循环属于命中 SFX，不是语音/ducking/另行叠加的连击层。

2026-12-13 的降噪缩尾版已停用。应用直接读取仓库内的五段原录音，不依赖仓库外的备份或处理工具。

`retriggerMs` 仍是防「一局 90 次命中糊成噪音」的关键参数；`polyphony` 仅保留为持久化兼容字段，运行时不再多声叠放。

音乐回声与命中音效规则：不对音乐做 ducking。普通训练或严格跟拍中，本局音乐实际可听时，不使用所选命中音效包，而是立即在音乐所用的 AudioContext 内重放最近实际播放过的可用拍点（历史拍点起音）：按播放时钟（`currentTime` 与音源起点之差，不是硬件输出延迟测量）和本局实际播放历史定位；回溯最近 2.5 s 且最多 4 个已完整播放（拍点后至少已有 120 ms 历史）的拍点，按本局循环时间轴与拍谱中的实际拍点时间戳展开（含变速、跳拍和循环接缝），不按固定 1/4 拍或固定 BPM 估算。候选片段从拍点前 4 ms 预卷起，最长 120 ms，且不超过当前播放头与已播放历史；逐声道测量峰值，低于 0.004 的静音/近静音片段跳过。扫描全部候选：强拍点（峰值 ≥0.25）中选 120 ms 片段 RMS 最大者（严格大于才替换，平手保留较新的拍点）；无强拍点时保留最近的弱拍点；无可用拍点或首拍前回退到不超过 100 ms 的实际已播放历史（meta 不含 `beatMs`）。本局已播放历史跨暂停/恢复保留，重开新局、换曲或清理时清空。正常 120 ms 包络：0 起 1 ms 线性升到 `peakGain`，保持满幅到 8 ms，在 30 ms 处指数降到 0.30 × `peakGain`，再指数降到 1%（约 −40 dB，在 duration − 8 ms 处），最后 8 ms 线性收到 0；收尾段为 min(8 ms, 0.25 × duration)，短片段将前三个时间点按 `preScale = min(1, 0.8 × (duration − release) / 30 ms)` 等比压缩以保持包络单调。再次命中先以 4 ms 线性淡出旧回声再接替，不硬切也不长期叠放。回声直接连接 `destination`，使用自身包络与绝对线性增益，不经过音乐通道增益，不暂停、不重启、不压低也不改写音乐。

两个增益与回退：音乐通道增益取本局开局时的主音量 × 音乐音量（本局非静音音乐音量在局内保持不变）；回声与音效包增益由调用方按命中音量规则分别算成绝对值传入，互不覆盖。有可听音乐时回声使用 `echoHitGain`：`audibleMusic = clamp01(musicGain)`，`base = min(clamp01(masterVolume), audibleMusic)`，`ceiling = min(base, max(0, 1 − audibleMusic))`，增益 = `ceiling × clamp01(hitVolume)`；总静音、命中静音或 `audibleMusic = 0` 时为 0。回声以可听音乐通道为 0 dB 基准并受削波余量约束：基线主音量 0.8 × 音乐音量 0.6 × 命中音量 100% 时 `audibleMusic = 0.48`、回声增益 0.48（比旧 −9 dB 的 0.17031 高 9 dB）；保证回声样本峰值不超过传入增益，且最坏单位峰值音乐 + 回声 ≤1。界面命中音量 0–100% 线性缩放该增益。无选曲、音乐静音或音乐音量为 0（不可听/未播放）时回退所选命中音效包（内置盖亚为五段原录音，完整播放，五段循环按命中顺序推进、空枪不推进），其 `hitVolumeGain` 仍以主音量为基准、保持相对音乐通道 −9 dB 上限（线性约 0.355）；有可听音乐时即使回声因无历史等返回静音，也不改用外部音效包。弱片段（峰值 <0.25）最多提升 4 倍，但按输出采样峰值 × 实际调度增益 ≤ 传入绝对增益上限约束，弱片段归一化规则不变。静音实时同步（含跨标签、运行与暂停态）：`muted` / `hitMuted` / 命中音量为 0 时停止旧命中声与回声且后续无声；音乐静音（`musicMuted` 或总静音）立即把音乐音量置 0、淡出停止在飞回声，后续命中改走音效包；取消音乐静音后本局恢复原非静音音乐音量，后续命中改回回声。被抑制或拦截的触发不截断已有声或音乐。音效包单声总增益 = 基准 × 命中音量 × 上限，再乘样本归一化 `gainDb`。音效包新声成功触发后，仍在播的旧声在 12 ms（8–15 ms 内）线性淡出再 `stop`，只交叠这段淡出；总线 `stop` 与音乐 `stopEcho` 用于暂停/静音/退出时淡出在飞声部。训练以本局音乐通道起始增益为参考（跨标签改音乐音量或选曲不改变本局口径）。设置页「命中音试听」始终只预览所选音效包样本（随草稿，不用音乐回声），并检查选曲是否实际就绪。每次命中实际发声（`echo` / `pack` / `click` / `silent`）、增益与回声参数写入该命中的 `LogEvent.meta`（见 §8），不写 `console`，不新增持久化。

#### 命中短时增强（boost，2026-12-15）

设置 `preferences.echoStrategy` 默认为 `slice`（上方回声切片）；选 `boost` 时在命中瞬间对**已有音乐增益节点**做短促增益包络，不另起音源、不重放片段、不改底层音乐样本。

- **路由**：每帧快照 `music.channelGain`（有音源且 AudioContext `running` 时为开局固化的主音量×音乐音量，否则 0）。`channelGain > 0` 且策略为 `boost` 时：`boostFactor = hitBoostFactor(audio, echoBoostDb)`，`> 1` 调 `music.playHitBoost({ boostDb: echoBoostDb, boostFactor, durationMs: echoBoostMs })`，否则记 `{ audio: "silent", gain: 0, reason: "gain" }`（不再回退音效包）；`channelGain > 0` 且策略为 `slice` 走 `playHitEcho`（上方不变）；`channelGain = 0`（无音乐/音乐静音/音量为 0）仍回退选中命中音效包或 click，全部失败为 `silent/unavailable`。所有路由最终经 `attachHitDiagnostics` 补齐混音/上下文快照。
- **请求倍数与命中音量**：`hitBoostFactor` 返回 `1 + (10^(echoBoostDb/20) − 1) × clamp01(hitVolume)`；`muted`、`hitMuted`、`hitVolume ≤ 0`、`boostDb ≤ 0` 或非有限值返回 1（不增强，路由记 `silent/gain`）。命中音量因此线性缩放增强幅度而非开关。
- **削波上限**：`capMusicBoost(base, factor)`：`target = max(base, min(base × factor, BOOST_GAIN_CEILING))`，`BOOST_GAIN_CEILING = 0.98`，实际倍数 `target / base`，`clipped = base × factor > 0.98`。绝不压低已有增益；`base ≤ 0` 或 `factor ≤ 1` 时不增强（`music.playHitBoost` 对无效倍数/时长返回 `silent/gain`）。
- **包络**：`playHitBoost` 先校验上下文/缓冲/增益节点/音源/音乐音量（缺失依次返回 `no-buffer` / `suspended` / `no-source` / `muted`）。`attack = min(5 ms, 0.2 × duration)`，`holdEnd = min(attack + 25 ms, 0.6 × duration)`，`end = now + duration`；在 `this.gain.gain` 上 `cancelScheduledValues(now)` → 从当前保持值 `setValueAtTime` → 线性升至 `target`（`attack`）→ 保持至 `holdEnd` → 指数回落到 `base`（`end`）。重触发时先按上一包络（起音线性、保持 `target`、衰减指数插值）计算 `now` 时刻的保持值，从该值连续衔接，不跳回基准；新包络从最近一次命中重新计时并延长。短时长按比例压缩起音/保持，保持包络单调。
- **取消与恢复**：`stopEcho`（暂停、静音、换局/重对齐等）、`stopHitBoost`、`setVolume`（含局内音量变更）及 `clear` 都会取消未完成包络并把音乐增益立即落回当前基准音量；`sync` 重启音源前调用 `stopEcho`，因此暂停/重对齐后不会残留增强；`boostState` 在包络自然结束后按当前时刻取基准值，不重复增强。
- **meta 与归因**：成功路由写 `{ audio: "boost", gain: target, boost: round2(target / base), boostDb, durationMs: echoBoostMs, boostClipped: 0 | 1 }`，再由 `attachHitDiagnostics` 补全 `musicGain`、`masterVolume`、`musicVolume`、`hitVolume`、静音开关、`contextState`、`hasSource` 等字段；静音只写 `audio/gain/reason` 加全路由诊断。判读：`musicGain` 为命中瞬间 `channelGain`；`gain` 是目标音乐增益而非线性回声增益，`boost` 为实际生效倍数（受 0.98 上限截断时小于 `10^(boostDb/20)` 的命中音量缩放值），`boostClipped=1` 表示请求目标超过 0.98，`hitVolume` 或静音开关解释为何 `boost=1`/静音。历史旧日志无 `boost` 路由字段按旧口径解读，不补算。

#### 命中诊断与归因（2026-12-15）

字段全集、单位与舍入见 [数据模型 §3.2](data-model.md#32-命中音诊断字段-roundlogeventshitmeta)；不新增日志列或持久化 schema。成功回声的 `meta` 由 `playHitEcho` 写入回声字段，随后 `attachHitDiagnostics` 为所有路由（echo/pack/click/silent）补齐混音与上下文快照；原字段优先保留。回声静音只有 `audio/gain/reason/echoBase?/contextState`，其余字段不写入。

| 要查什么 | 先看字段 | 判读（沿用上文公式/阈值） |
|---|---|---|
| 音量 / 静音 | `audio`, `reason`, `muted`/`hitMuted`/`musicMuted`, `masterVolume`, `musicVolume`, `hitVolume`, `musicGain`, `hasSource`, `contextState`, `echoBase`, `gain`, `boost`, `outputPeakEstimate` | `musicGain` = 命中瞬间 `channelGain`（有音源且 `contextState="running"` 时为本局起始主音量×音乐音量，否则 0）。`musicGain>0` 决定走回声；`echoBase = echoHitGain`：`audibleMusic=clamp01(musicGain)`，`min(min(clamp01(master), audibleMusic), max(0, 1−audibleMusic)) × clamp01(hitVolume)`；总静音、命中静音或 `audibleMusic=0` 时为 0。`gain=echoScheduledGain`：弱拍（`peak<0.25`）取 `min(4×echoBase, echoBase/peak)`，否者为 `echoBase`；`boost=gain/echoBase`（≤4）；`outputPeakEstimate=peak×gain≤echoBase`。有可听音乐但回声静音（`audio="silent"`）不会回退 pack；只有 `musicGain=0` 才走 pack/click，其增益仍为相对音乐通道 −9 dB 的 `hitVolumeGain`。`reason` 区分 `no-buffer`/`suspended`/`no-source`/`muted`/`gain`/`no-history`/`silent`/`start-failed` 与调用方 `unavailable` 等。 |
| 时间 / 同步漂移 | `syncDriftMs`, `syncRestarts`, `playheadMs`, `playedStartMs`, `baseLatencyMs`, `outputLatencyMs` | `sync()` 在保持源且 `|now−started−offset|<65 ms` 时记 `syncDriftMs=((now−started)×1000−elapsedMs)`（正值=音频领先逻辑时间），不重启；超出 65 ms 或暂停后恢复会重启源，drift 归 0、`syncRestarts` 加 1；新局、明显回跳或 `clear()` 重置两者。`playheadMs=(currentTime−started)×1000` 是 Web Audio 播放时钟，不是硬件发声时刻；`baseLatencyMs`/`outputLatencyMs` 为上下文回报值（不可用为 0）。 |
| 鼓点检测 / 选拍 | `analysisBpm`, `beatCount`, `beatCached`, `candidateCount`, `chosenType`, `beatMs`, `chosenOccurrenceMs`, `chosenAgeMs` | `beatCount` 为基础拍点数，`analysisBpm` 为分析 BPM，`beatCached=1` 表示来自缓存拍谱。`candidateCount` 为最近 2.5 s 内、拍点后已播放 ≥120 ms、最多 4 个完整拍点（按循环时间轴展开，含因 `peak<0.004` 被跳过的）。`chosenType`：`strong`=候选 `peak≥0.25` 中 120 ms RMS 最大（严格大于才替换，平手取较新）；`weak`=无强拍时最近的弱拍；`fallback`=无可用拍点，取最近 ≤100 ms 已播放历史（无 `beatMs`）。`chosenAgeMs=playheadMs−chosenOccurrenceMs`。`beatCount=0` 或 `analysisBpm=0` 且 `beatCached=0` 指向无拍谱/仅背景。 |
| 回声构造 / 片段 | `offsetMs`, `durationMs`, `beatMs`, `peak`, `rms`, `boost`, `gain`, `echoBase`, `outputPeakEstimate` | `offsetMs` 为缓冲内起点（拍点/回退起点前 4 ms 预卷，按曲长取模），`durationMs=min(120 ms, 已播放历史长度)`；`beatMs` 仅历史拍点候选带，回退不带。`peak`/`rms` 为选中片段多声道合并后的线性峰值与 RMS；`outputPeakEstimate=peak×gain`，与 `echoBase` 对照可确认削波余量。 |
| 短时增强（2026-12-15） | `audio`, `reason`, `gain`, `boost`, `boostDb`, `durationMs`, `boostClipped`, `musicGain`, `hitVolume` | `audio="boost"` 时 `gain=target=capMusicBoost(base, 1+(10^(boostDb/20)−1)×clamp01(hitVolume)).target`，`base=musicGain`，上限 0.98；`boost=target/base`（2 位小数）；`durationMs` 为请求包络总时长（实际 5 ms 起音 / 25 ms 保持 / 余下指数回落，短时长按比例压缩）。`boostClipped=1` 表示请求超过 0.98；`audio="silent", reason="gain"` 表示请求倍数 ≤1（静音、命中静音或命中音量 0）。 |

## 7. 命中动画模型

```ts
interface HitFx {
  schemaVersion: 1;
  id: string;
  marker: {                        // 准星上的命中标记
    enabled: boolean;
    color: string;
    scaleFrom: number; scaleTo: number;
    rotateDeg: number;
    durationMs: number;            // 60 – 300
    easing: "linear" | "easeOut" | "easeOutBack";
    style: "cross" | "x" | "dot";
  };
  ring: { enabled: boolean; fromScale: number; toScale: number; widthPx: number; durationMs: number; easing: string };
  burst: { enabled: boolean; count: number; speedPxPerSec: number; spreadDeg: number; gravityPxPerSec2: number; lifetimeMs: number; sizePx: number };
  freezeMs: number;                // 命中瞬间短暂停帧，0 = 关闭
  shakePx: number;                 // 屏幕抖动幅度
}
```

- 闪光频率硬上限 **3 Hz**（WCAG 2.3.1），命中密集时按 `retrigger` 合并而不是叠加。
- `prefers-reduced-motion` → `burst/freeze/shake` 强制关闭。
- 所有动画是**由 `tMs` 求值的纯函数**，不持有跨帧状态，便于暂停/恢复与日志重放。
- 粒子池预分配 `count` 个，不按命中分配对象。

## 8. Playing 行为日志模型

```ts
interface RoundLog {
  schemaVersion: 1;
  roundId: string;
  sampleHz: 0 | 60 | 120;         // 默认 60；实测设备回报率 ~100–115 Hz，240 无意义
  inputHz: number;                // 本局峰值输入事件率（1 秒桶）；0 = 未测量
  durationMs: number;
  columns: {                      // SoA：每列一条 TypedArray，紧凑且可分块写入
    t: Int32Array;                // 相对局起点 ms
    px: Int16Array;               // 指针 x，量化 1/8 CSS px
    py: Int16Array;
    tx: Int16Array;               // 当前目标中心，量化同上；无目标 = -1
    ty: Int16Array;
    targetId: Uint8Array;         // 0 = 无
    flags: Uint8Array;            // bit0 暂停, bit1 失焦, bit2 已按下（v0 写 bit1/bit2）
  };
  events: LogEvent[];             // spawn/hit/click/miss/pause/resume/focus/spawnerError
  dropped: number;                // 掉帧丢弃的采样数（诚实计数，不插值补）
}
type LogEvent = { t: number; type: string; targetId?: number; x?: number; y?: number; rtMs?: number; meta?: Record<string, number | string> };
```

命中事件 `meta` 记录本次实际发声结果与诊断快照（随既有 `RoundLog.events` 头 JSON 保存，不写 `console`，不新增持久化）：

- 路由字段：音乐回声 `{ audio: "echo", gain, offsetMs, durationMs, beatMs? }`（`gain` 为最终调度线性增益，`offsetMs` 含 4 ms 预卷并按曲长取模，`beatMs` 仅历史拍点带）；音效包/click `{ audio: "pack" | "click", gain, sampleIndex, packId? }`（`sampleIndex` 为 0 起始，click 为 0）；静音 `{ audio: "silent", gain: 0, reason }`（回声路径 `no-buffer` / `suspended` / `no-source` / `muted` / `gain` / `no-history` / `silent` / `start-failed`，包/总线/调用方 `unavailable` / `blocked` / `muted` / `failed`）。`click` 事件仍使用 `{ hit: 0 | 1 }`。
- 回声诊断：成功回声附 `echoBase, chosenType, candidateCount, peak, rms, boost, playheadMs, playedStartMs, chosenOccurrenceMs, chosenAgeMs, outputPeakEstimate, analysisBpm, beatCount, beatCached, syncDriftMs, syncRestarts`；回声静音附 `echoBase?` 与 `contextState`。
- 全路由诊断：`attachHitDiagnostics` 为所有路由补 `musicGain, masterVolume, musicVolume, hitVolume, muted, hitMuted, musicMuted, contextState, sampleRate, baseLatencyMs, outputLatencyMs, hasSource`，并附 `syncDriftMs, syncRestarts`（`HitContextDiagnostics` 的可选字段缺失时不写入；当前 `TrainingMusic.contextDiagnostics` 始终提供二者，无上下文或未同步时为 0，`hasSource`/`contextState` 仍区分无音乐上下文）。字段字典、单位、舍入与持久化见 [数据模型 §3.2](data-model.md#32-命中音诊断字段-roundlogeventshitmeta)，归因判读见 §6「命中诊断与归因」。

- 短时增强：`{ audio: "boost", gain, boost, boostDb, durationMs, boostClipped }`（`gain` 为目标音乐通道增益、`boost` 实际倍数、`boostClipped` 0|1；静音为 `{ audio: "silent", gain: 0, reason }`）；同样附全路由诊断与 [数据模型 §3.2](data-model.md#32-命中音诊断字段-roundlogeventshitmeta) 字段字典。

容量（60 s @120 Hz，1 目标在场）：

| 项 | 字节 |
|---|---|
| 每采样 | 4 + 2 + 2 + 2 + 2 + 1 + 1 = 14 B |
| 一局采样 | 7 200 × 14 ≈ 100 KB |
| 采样 + 事件 + 头 | ≈ 105 KB |

存储：`IndexedDB.logs`，二进制 `ArrayBuffer`（4 B 头长 + JSON 头 + 列连续），**不**写 JSON；保留最近 50 局，按写入序号 `seq` 淘汰最旧。`sampleHz` 在设置里可关（0）。

派生行为指标（读取时计算，不落库）：轨迹总长、平均/峰值速度、空闲占比、方向反转次数、抖动（每步位移标准差）、平均距靶（`model/behavior.ts`）。过冲量与首次命中时间尚未实现。

**隐私**：只记指针位置与目标状态，不记键盘、不记窗口标题、不记录本机原始鼠标 counts。

## 9. 会话生命周期与连续训练

- 会话从已保存配置构建独立快照，设置修改只在下一会话生效。首轮 3 s 倒数；策略为 `fixed` 单轮、`rounds` 同曲 `playRounds` 轮、`endless-single` 同曲无限轮、`endless-list` 本机曲库顺序循环轮换。`fixed` 用 `training.durationSec * 1000`；非 `fixed` 隐藏并忽略已保存的 `training.durationSec`，`prepareRound` 要求当前曲目已加载，按 `roundDurationMs(policy, fixedMs, music.durationMs) = max(1, Math.round(music.durationMs))` 取完整曲目精确毫秒，`endless-list` 每首各用自身时长。首轮后自动进入下一轮不倒计时；活动 canvas、input、renderer 复用，不重建会话外壳。
- 同一首曲连续轮次使用累计 `baseMs`（按精确轮长推进），严格跟拍通过 `TrainingMusic.timelineWindow(baseMs, durationMs)` 取该轮时间窗内拍点，保持跨轮拍点对齐；切换曲目时加载新曲并重置对应历史。无尽列表从已保存的库内曲目开始（否则第一首），按列表顺序每首一轮并回绕，跳过加载失败或拍谱不可用的曲目且尝试有界；全部失败进入结算并提示，结束/退出恢复已保存背景选择。
- 每完成一轮正常落库（独立 `Round` 与行为日志）；非 `fixed` 轮次 `Round.durationMs` 为精确曲目毫秒，`Round.params.durationSec = ceil(ms / 1000)`（1–900 整数；`validateRound` 放宽到 1–900，训练设置校验/默认仍 10–300，`migrateParams` 保留）；`SessionConfig.durationMs` 由组局精确传入。中间轮次不显示结算页，仅最终轮/结束/全部失败后显示结算。暂停冻结当前轮，重开当前轮重置其状态与音乐历史，退出本局（Esc 暂停 → 退出本局确认）仅丢弃当前未完成轮次，已保存轮次保留；离开路由/退出清理会话并停止音乐。策略与字段校验见需求与数据模型。

## 10. 训练录制（2026-12-15）

- **开关**：设置页「数据与关于」（分区索引 7）`Preferences.recordTraining`（默认 `false`），随本分区草稿保存/恢复默认；开局使用本局保存的偏好快照，局内修改下一局生效。
- **起止**：仅当本局保存的 `recordTraining=true` 时，在 play run 的首个 `playing` 帧（3-2-1 倒数结束）启动，倒数不入镜；每个 play run 只录一份，跨连续轮次（`rounds` / `endless-*`）持续录制，直到整次会话结束、`finalizePlayRun` 先 `await recording.stop()` 再进入结算页。
- **画面**：`canvas.play-canvas.captureStream(60)`，录制实际训练画布（靶点、准星、背景、轨迹、命中动效），不含 DOM 顶部计数 HUD。
- **声音**：启动时二选一，录制期间不切换音源：`music.channelGain > 0` 时取 `TrainingMusic`（`MediaStreamAudioDestinationNode` 抽头 `gain` 节点，含短时增强 boost 包络与 echo 声部）；否则取 `AudioBus`（命中音效包/合成 click，同法抽头）。`TrainingMusic` 与 `AudioBus` 各新增 `createRecordingTrack()` / `stopRecordingCapture()`，只在输出端并联录制目的节点并在结束/丢弃时断开、停止该轨；不改原播放图、增益、调度或既有音频行为。
- **编码**：原生 `MediaRecorder`；MIME 依次尝试 `video/webm;codecs=vp9,opus` → `video/webm;codecs=vp8,opus` → `video/webm` → `video/mp4`，无候选时回退浏览器默认并按 webm 命名。扩展名仅 `video/mp4` 用 `mp4`，其余 `webm`。
- **暂停/恢复**：Esc、失锁/失焦触发的暂停同步 `recorder.pause()`，恢复同步 `resume()`；暂停时段不计入录像时长。
- **5 分钟上限**：`MAX_RECORDING_MS = 300_000`，到时自动停止，保留已录分片并附提示「已达到 5 分钟录制上限，已停止录制。」。
- **丢弃**：开始新局 / replay / restart / quit / 离开路由 / `pagehide` 一律 `discard()`：停止录制与轨道、释放音频抽头并 revoke 已生成的 Blob URL；新一局开始时清空上一局结果。
- **结果与下载**：成功时结算页显示 `data-hook="recording"` 卡片（文件名、大小、时长）与「下载录像」按钮（`data-action="download-recording"`）；点击用该结果的 `Blob` object URL 下载，文件名 `aim-recording-YYYYMMDD-HHmmss.webm`（mp4 时为 `.mp4`）。
- **不持久化**：录像不写 IndexedDB / localStorage，也不进入 `Round` schema；只是当前结算页内存中的 Blob + object URL，刷新、开始下一局或退出后不保留，须手动下载保存。
- **失败/降级提示**（`data-hook="recording-notice"`，不阻断结算）：不支持（`MediaRecorder` 缺失/构造失败：`当前浏览器不支持训练录制，未能保存录像。`；`captureStream` 缺失或失败：`无法捕获训练画面，未能保存录像。`）、录制失败（`录制失败，未能保存录像。`）、空数据（`录制未产生有效数据，未能保存录像。`）、无音轨（`未捕获到声音输出，已仅保存画面。`，画面仍保留）。
- **限制**：画面只含画布；音轨只含启动时选中的单一音频源（有可听音乐时不含命中音效包/click）；可用性取决于浏览器对 `captureStream` / `MediaRecorder` / 编码的支持；最长 5 分钟；仅在当前结算页可下载；跨轮连续录制中途暂停的等待不计入时长。

## 需求里没提、但缺了会返工的

| 缺口 | 后果 | 处理 |
|---|---|---|
| 时间基准与重放种子 | 生成策略与日志无法复现，问题查不出 | §0：单调时钟 + seeded PRNG + `Round.seed` |
| 素材存储位置 | 音效/精灵塞进 localStorage 会爆 5 MB 配额并卡死主线程 | 元数据 localStorage，二进制 IndexedDB |
| 单位与参考分辨率 | 1080p 调好的准星在 4K 上粗细翻倍或腰斩 | §1 `scaleWithResolution` + px 基准 |
| 光敏与减少动效 | 密集命中闪烁可能诱发不适，也可能是无障碍缺陷 | §7 3 Hz 上限 + `prefers-reduced-motion` |
| 自动播放策略 | 首次进入无声，用户以为坏 | §6 用户手势解锁 + 提示 |
| 脚本沙箱 | 外置生成脚本可读写页面、拉网络 | §4 Worker + 超时 + 能力白名单 |
| 每帧预算 | 轨迹 + 粒子 + 重绘在 144 Hz 下掉帧 | 固定缓冲、池化、粒子计数上限 |
| 预设导入导出 | 用户配置只在本机、换机即丢 | 所有 `*Preset` 定义 `export()` 交换格式（JSON + 素材 zip） |

## 与 `data-model.md` 的接缝

`Round` 需要新增快照，否则历史局的准星、生成器、音效都无法复现：

```ts
interface Round { /* 原字段不变 */
  seed: number;
  crosshairId: string;
  spawner: SpawnerConfig;     // 内嵌快照，不引用可变预设
  mapping: { dpi: number; sensitivity: number; yawPerCountDeg: number };
  hitSoundPackId: string;
  hitFxId: string;
  logId: string | null;       // IndexedDB.logs 的键
}
```

`Settings.crosshair` 由对象改为 `crosshairId`，`audio` 改为引用各 pack 的 id——预设可切换、可多套保存。
