# 技术选型 v0（ADR）

状态：已定 · 2026-12-11
关联：[`../requirements/index.md`](../requirements/index.md)、[`data-model.md`](data-model.md)、[`runtime-model.md`](runtime-model.md)

## 1. 决策

| 项 | 选择 | 理由 |
|---|---|---|
| 构建 | **Vite** | 零配置 TS/Worker 打包，热更新够快 |
| 语言 | **TypeScript（strict）** | 数据模型已写成接口，直接当契约用 |
| 渲染 | **Canvas 2D** | 一屏 ≤5 球、≤64 段轨迹、≤200 粒子，2D 上下文远未到瓶颈 |
| UI | **原生 DOM + 小模板函数** | 7 个静态屏 + 表单/表格；框架带来的状态复杂度大于收益 |
| 音频 | **Web Audio API** | 多声部、低延迟、`decodeAudioData`、总线 ducking |
| 存储 | **localStorage（元数据）+ IndexedDB（Blob/ArrayBuffer）** | 见 `data-model.md §3` |
| 生成脚本 | **Dedicated Worker** | 沙箱 + 超时；见 `runtime-model §4` |
| 测试 | **Vitest** | 纯逻辑单测（PRNG、指标、映射、校验） |
| 包管理 | **bun** | 本机已有；`bun install` / `bunx vite` |

运行时依赖：**零**（IndexedDB 用原生 API 的薄封装，不引 idb-keyval）。

## 2. 已被模型钉死的前提

这些不是偏好，换栈也必须满足：

1. **Pointer Lock + 相对位移 + 自绘准星**。系统光标不可用，`movementX/Y` 是唯一输入源。
2. **采样与渲染解耦**。渲染走 `requestAnimationFrame`；行为日志与轨迹采样挂 `pointerrawupdate` + `event.getCoalescedEvents()`，采样率由设备事件率决定，不受屏幕刷新率限制。
3. **音频必须 Web Audio**。`HTMLAudioElement` 无 polyphony、无逐声部增益、解码不可控。
4. **二进制必须 IndexedDB**。localStorage 只有 5 MB 且同步写会卡主线程。
5. **生成脚本必须 Worker**。主线程执行用户脚本既有超时风险也有 DOM 访问面。

## 3. 被否决的方案

| 方案 | 否决理由 |
|---|---|
| React / Vue | 7 个屏没有共享状态机；引入框架后 90% 代码仍是 canvas 与 audio |
| PixiJS / WebGL | 当前对象数在 Canvas2D 的舒适区；WebGL 增加上下文丢失、着色器调试成本 |
| Phaser / Godot Web | 自带输入抽象，拿不到原始指针事件与精确时间戳；包体与启动时间对原型过重 |
| 桌面外壳（Electron/Tauri）+ 原生输入 | 能拿真 counts，但 v0 目标是浏览器可跑；留作后续「精确模式」 |
| IndexedDB 封装库 | 用的表结构只有 2 个 store，原生 `openCursor`/`put` 足够 |

## 4. 目录结构

```
index.html
src/
  main.ts                 # 入口、屏幕路由
  game/
    loop.ts               # rAF 与固定步长
    input.ts              # Pointer Lock、raw 事件、合并事件、动量累积
    render.ts             # 画布、DPR、坐标变换
    crosshair.ts          # 参数化准星绘制 + 误差张开 + 精灵层
    targets.ts            # 目标状态与命中判定
    spawner.ts            # 内置策略 + Worker 桥
    audio.ts              # AudioContext、总线、polyphony、ducking
    log.ts                # 环形采样、事件、导出 ArrayBuffer
  model/
    types.ts              # 两份模型文档里的接口，唯一来源
    metrics.ts            # 准确率/反应时间/P90/行为指标
    mapping.ts            # px ↔ 角度 ↔ 增益
    prng.ts               # mulberry32
    validate.ts           # 不变量校验
  ui/
    dom.ts                # h() 与最小模板
    screens/{home,setup,playing,paused,result,stats,settings}.ts
  store/
    local.ts              # localStorage 键读写 + 版本迁移
    idb.ts                # assets / logs 两个 store
tests/
  metrics.test.ts  prng.test.ts  validate.test.ts  mapping.test.ts
```

## 5. 性能预算

| 项 | 预算 | 超出时的动作 |
|---|---|---|
| 单帧 CPU（渲染 + 逻辑） | ≤ 8 ms | 先降粒子数，再降轨迹采样点 |
| 输入事件处理 | ≤ 0.2 ms/事件 | 只累积与入环，不做分配 |
| 日志写入 | 1 s 批量一次 | 降低 `sampleHz` 或改为 Worker 里序列化 |
| 一局日志内存 | ≤ 128 KB | 超出说明采样率或时长配置有误 |
| 首帧到可交互 | ≤ 1 s | 音频解码与素材加载延后到开局前 |

## 6. 开发前必须做的三个 spike

按风险从高到低，各花 ≤1 小时，结论写回本节：

1. **指针原始增量是否被 OS 加速污染**。Pointer Lock 下连续 `movementX` 是否线性（同一物理位移多次重复，增量是否稳定）。若被加速，`pxPer360` 校准必须开机时做，且不能宣称与别的软件可比。
2. **音频延迟与多声部**。一次 8 声部同时触发，测 `AudioContext.baseLatency` 与主观延迟；确认 `decodeAudioData` 对 mp3/ogg 都可用。
3. **高报点率日志开销**。1000 Hz 鼠标下 `pointerrawupdate` 实测频率与单事件耗时，确认 120 Hz 采样不掉帧。

### 6.1 已测结果（2026-12-11）

环境：ego lite 内置 Chromium 158.0.8127.89 / Node 26 / Windows，`spikes/harness.html`（本地 `python -m http.server 8123`）。

**Spike 2 · 音频：通过**

| 指标 | 实测 |
|---|---|
| 采样率 | 48 000 Hz |
| `baseLatency` | 10 ms |
| `outputLatency` | 32 ms（系统默认输出，合计约 42 ms） |
| 8 声部调度耗时 | 0.1 ms，8/8 正常结束 |
| `decodeAudioData` | wav 6.9 ms / mp3 5.8 ms / ogg 7.7 ms（60 ms 单声道） |

结论：Web Audio 满足多声部与导入需求。**自动播放策略命中**：无用户手势时 `AudioContext.state === "suspended"`、`onended` 不触发；必须由点击创建/恢复。

**Spike 3 · 事件与日志开销：通过（真实报点率待 Spike 1）**

| 指标 | 实测 |
|---|---|
| 环形缓冲记账 | 5 ns/事件（合成循环，不含浏览器派发） |
| 7200 样本 SoA 填充 | 0.9 ms |
| `structuredClone` 转移 | 0.2 ms |
| 单样本体积 | 14 B（与模型一致） |
| 一局日志 | 100 800 B（≈98 KB） |

结论：主线程 1 秒批量填充与转移开销可忽略；真实 `pointerrawupdate` 频率需 Spike 1 的鼠标实测补齐。

**用户机复测（Chrome 158，`devicePixelRatio = 1.5`）**：`baseLatency` 10 ms、`outputLatency` 40 ms、8 声部 0.2 ms 全部结束、解码 5.2–7.8 ms；记账 6 ns/事件、填充 0.7 ms、克隆 0.3 ms。与内置 Chromium 一致，`dpr = 1.5` 说明样式 px 与设备 px 不是 1:1，日志量化按 CSS px 存（1/8 px）仍然安全。

**Spike 1 · 指针：通过**

两轮用户实测（Chrome 158，`dpr = 1.5`，Pointer Lock 下）：

| 指标 | 实测 |
|---|---|
| `pointerrawupdate` | 支持 |
| `unadjustedMovement` | **granted**（Promise 未 reject，即原始增量直通） |
| 事件率 | 平均 **~108 Hz**，持续 **100–115 Hz** |
| 合并事件（`getCoalescedEvents`）额外数 | 0 |
| 240 Hz 采样 | **不可达** |

结论：

- **OS 加速问题关闭**：`unadjustedMovement` 获批意味着浏览器绕过系统指针加速，`movementX` 即原始增量。等幅划动复测不再必要（第二轮的 4 段里有两段是手搭在鼠标上的抖动，9–24 px/s，不是划动）。
- **回报率上限约 120 Hz**，与模型里 240 Hz 的假设冲突：`RoundLog.sampleHz` 改为 `0 | 60 | 120`，新增实测 `inputHz`，默认 **60 Hz**（轨迹指标 16.7 ms 精度已够，120 只作为可选）。
- 仍需处理 `unadjustedMovement` 不可用的平台：回退路径必须**强制进入校准**，否则 `pxPer360` 失去意义（见 §7 风险表）。
- 每会话 `pxPer360` 校准保留，用于吸收设备与缩放差异。

## 7. 风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| `unadjustedMovement` 被拒或平台不支持 | `movementX` 含系统加速，`px/360` 不可比 | 检测 Promise reject，回退后强制进入校准并标记本局 `calibration.method = "manual"` |
| Pointer Lock 被浏览器/系统撤销 | 训练中断 | 立即暂停；恢复需用户手势 |
| 高刷新屏下 rAF 与采样错位 | 轨迹看起来「卡」或抖动 | 渲染用采样插值，不用最后一帧位置 |
| Safari 音频策略与 Worker 差异 | 部分设备无声/脚本失败 | 目标浏览器先锁 Chromium；失败降级并提示 |
| 后台标签节流 | 计时与采样漂移 | `visibilitychange` 暂停并冻结计时 |

## 8. 验证方式

- 单元：`metrics`（0 命中/0 点击边界）、`prng`（同 seed 同序列）、`validate`（每条不变量各有反例）、`mapping`（数值对拍）。
- 集成：伪造 `PointerEvent` 序列驱动 `input.ts`，断言累积量与合并事件顺序。
- 手动清单：指针锁定进入/退出、失焦暂停、音频解锁、准星在 1080p/4K 下尺寸一致。

## 9. 校准（v0 纳入）

浏览器拿不到鼠标 counts，只有 OS 加速后的 CSS px 位移。因此：

- 设置页提供 **360° 横扫校准**：进入校准态，用户水平划一圈，记录累计 `movementX` 得 `pxPer360`。
- `cm/360` 只在用户手填 DPI 时给估算值，标注「估算」。
- 校准结果写入 `Settings.calibration`，并随 `Round` 快照进历史局（见 `data-model.md`）。
