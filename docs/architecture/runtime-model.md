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

**Valorant 兼容**：其 UI 的长度/粗细/间隙是分辨率相关单位，不是 px。导入时按其 UI 值 × `unitPx` 换算（`unitPx` 随分辨率标定），模型侧只认 px。该换算系数需按目标游戏实测校准，**不在此臆断**。

存储：`aim:v0:crosshairs`（`CrosshairPreset[]`）；精灵图在 IndexedDB `assets`。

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
    lengthMs: number;             // 40 – 500
    samples: number;              // 4 – 64，环形缓冲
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
- 轨迹用环形缓冲，当前实现以 x/y/time 三列 Float64Array 预分配，内存固定 `samples × 24B`，不按帧扩容。
- 采样点按 `age / lengthMs` 衰减透明度，线性或 `easeOut`；`samples` 超上限截断。
- `prefers-reduced-motion` 时强制 `trail.enabled=false, kick.enabled=false`（系统级覆盖，不可被预设绕过）。

## 4. 目标生成策略（可外置脚本）

```ts
interface SpawnerConfig {
  schemaVersion: 1;
  id: string;
  name: string;
  timing: {
    mode: "afterHit" | "interval" | "manual";  // manual = 脚本决定
    delayMs: number;              // 0 – 1000
    jitterMs: number;             // ±
    intervalMs: number;           // interval 模式
    maxAlive: number;             // 1 – 5
  };
  lifetime: { ms: number | null; countsAsMiss: boolean };
  placement: {
    strategy: "uniform" | "sequence" | "script";
    region: { cx: number; cy: number; w: number; h: number };   // 归一化，w/h ≤ 1
    minDistancePx: number;        // 与上一目标的最近距离
    sequence?: { x: number; y: number }[];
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

interface TargetSizeCurve { fromPx: number; toPx: number; overMs: number; easing: "linear" | "easeOut" }

interface TargetSpec {
  id: string;                     // 池内唯一，写入 Hit.targetSpecId
  name: string;
  weight: number;                 // > 0，targetPick = "weighted" 时使用
  radiusPx: number;               // 覆盖 RoundParams.radiusPx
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
- **尺寸**：有 `sizeCurve` 时 `radius(t) = lerp(fromPx, toPx, clamp(t / overMs))`；否则恒为 `radiusPx`。
- **覆盖优先级**：`TargetSpec.radiusPx` > `SpawnerConfig.size.radiusPx` > `RoundParams.radiusPx`；`hitFxId` / `hitSoundPackId` 同理优先于全局设置。
- **不变量**：`targets` 非空、`id` 唯一、`weight > 0`、`lifetimeMs >= armedMs`（由 `validateSpawner` 强制）。
- **v0 限制**：会话只实现 `timing.mode = afterHit`、`placement.strategy = uniform`、`motion.kind = static`；其他配置在 `createSession` 直接报错，不做静默降级。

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
- `uniform` 放置用拒绝采样满足 `minDistancePx`；重试上限 32 次后放宽约束并记 `placementRelaxed` 事件。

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
  streak?: { assetId: string; everyN: number };   // 连击层
  polyphony: number;              // 1 – 8，同时最大声部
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

`polyphony` + `retriggerMs` 是防「一局 90 次命中糊成噪音」的关键参数，模型里必须有，不能靠渲染层临时判断。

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

容量（60 s @120 Hz，1 目标在场）：

| 项 | 字节 |
|---|---|
| 每采样 | 4 + 2 + 2 + 2 + 2 + 1 + 1 = 14 B |
| 一局采样 | 7 200 × 14 ≈ 100 KB |
| 采样 + 事件 + 头 | ≈ 105 KB |

存储：`IndexedDB.logs`，二进制 `ArrayBuffer`（4 B 头长 + JSON 头 + 列连续），**不**写 JSON；保留最近 50 局，按写入序号 `seq` 淘汰最旧。`sampleHz` 在设置里可关（0）。

派生行为指标（读取时计算，不落库）：轨迹总长、平均/峰值速度、空闲占比、方向反转次数、抖动（每步位移标准差）、平均距靶（`model/behavior.ts`）。过冲量与首次命中时间尚未实现。

**隐私**：只记指针位置与目标状态，不记键盘、不记窗口标题、不记录本机原始鼠标 counts。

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
